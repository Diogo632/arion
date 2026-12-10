"""Groq como reserva do Gemini: API compatível com a da OpenAI, gratuita, muito rápida e só de texto.

Entra quando os modelos do Gemini que vêm antes dele na lista AIRON_MODELS não respondem (cota gratuita
esgotada, fora do ar ou lentos demais). As ferramentas do A.RION (memória, pesquisa, páginas, botões)
funcionam igual: o esquema de cada uma é montado a partir da assinatura e da docstring da função Python,
e o vaivém de chamadas de ferramenta é feito aqui (o SDK do Gemini faz isso sozinho, a API do Groq não).

A camada gratuita do Groq tem poucos tokens por minuto (8.000 por modelo em 20/11/2026, contando o que
vai e o que volta), e uma resposta com ferramentas faz várias idas. Por isso:
- a conversa enviada é mais enxuta (menos mensagens antigas, textos longos cortados);
- cada modelo tem a sua cota, então quando um estoura no meio da resposta o próximo continua a mesma
  conversa de onde parou (com os resultados das ferramentas), em vez de recomeçar;
- se todos estouraram e a cota volta em poucos segundos, espera e tenta de novo.
"""
from __future__ import annotations

import inspect
import json
import logging
import re
import threading
import time
import types as pytypes
import typing
from collections.abc import Callable

from .thinking import THINK_HARD

import httpx
from pydantic import ValidationError

from .llm import EMPTY_REPLY, ExtractedMemory, FilePart, LLMError, LLMUnavailable, Turn

log = logging.getLogger("airon.groq")

BASE_URL = "https://api.groq.com/openai/v1"
# 413 = pedido maior que o limite de tokens por minuto do modelo; 400 tool_use_failed = o modelo
# montou mal uma chamada de ferramenta. Nos dois casos vale tentar o próximo modelo.
RETRYABLE = {404, 408, 409, 413, 429, 498, 500, 502, 503, 504}
MAX_TOOL_ROUNDS = 5  # depois disso a resposta sai sem mais ferramentas (o Gemini vai até MAX_TOOL_CALLS)
# Os modelos do Groq tendem a pesquisar de novo e de novo; com 8.000 tokens/min isso esgota a cota.
FRUGAL_HINT = (
    "\n\n# Modo reserva\nVocê está num modelo reserva com pouca cota: use no máximo 2 pesquisas e 1 página por "
    "resposta, chame várias ferramentas de uma vez quando der e responda assim que tiver o suficiente."
)
HISTORY_TURNS = 8  # mensagens antigas enviadas ao Groq (o Gemini recebe mais)
HISTORY_CHARS = 6000  # e no máximo este tanto de texto antigo, das mais novas para as mais velhas
MAX_MESSAGE_CHARS = 2000
MAX_FILE_CHARS = 6000
MAX_TOOL_CHARS = 4000
MAX_WAIT_S = 20.0  # espera no máximo isto pela cota de tokens por minuto voltar
THINK = re.compile(r"<think>.*?</think>\s*", re.S)
RETRY_IN = re.compile(r"try again in (?:(\d+)m)?([\d.]+)s", re.I)


def _model_params(model: str) -> dict:
    """Ajustes por família: gpt-oss pensa menos (gasta menos cota e responde antes); Qwen esconde o raciocínio."""
    if "gpt-oss" in model:
        return {"reasoning_effort": "high" if THINK_HARD.get() else "low"}  # "Pensar mais" pede raciocínio alto
    if "qwen" in model:
        return {"reasoning_format": "hidden"}
    return {}

_PY_TO_JSON = {str: "string", bool: "boolean", int: "integer", float: "number"}


class GroqHTTPError(Exception):
    def __init__(self, status: int, message: str, code: str = "", retry_after: float | None = None):
        super().__init__(f"{status} {code}: {message}".strip())
        self.status = status
        self.code = code
        self.message = message
        self.retry_after = retry_after  # segundos até a cota voltar (só nos 429)

    @property
    def retryable(self) -> bool:
        return self.status in RETRYABLE or self.code == "tool_use_failed"


def _json_type(annotation) -> dict:
    origin = typing.get_origin(annotation)
    if origin in (list, tuple, set):
        args = typing.get_args(annotation)
        return {"type": "array", "items": _json_type(args[0]) if args else {"type": "string"}}
    if origin is typing.Union or origin is pytypes.UnionType:  # str | None
        args = [a for a in typing.get_args(annotation) if a is not type(None)]
        return _json_type(args[0]) if args else {"type": "string"}
    return {"type": _PY_TO_JSON.get(annotation, "string")}


def tool_schema(fn: Callable) -> dict:
    """Esquema de ferramenta no formato da OpenAI a partir da função (tipos e docstring no estilo Google)."""
    signature = inspect.signature(fn)
    try:
        hints = typing.get_type_hints(fn)
    except Exception:
        hints = {}
    doc = inspect.getdoc(fn) or ""
    summary, _, args_block = doc.partition("Args:")
    descriptions: dict[str, str] = {}
    current = None
    for line in args_block.splitlines():
        match = re.match(r"\s*(\w+):\s*(.*)", line)
        if match and match.group(1) in signature.parameters:
            current = match.group(1)
            descriptions[current] = match.group(2).strip()
        elif current and line.strip():
            descriptions[current] += " " + line.strip()
    properties: dict[str, dict] = {}
    required: list[str] = []
    for name, param in signature.parameters.items():
        schema = _json_type(hints.get(name, str))
        if name in descriptions:
            schema["description"] = descriptions[name]
        properties[name] = schema
        if param.default is inspect.Parameter.empty:
            required.append(name)
    return {
        "type": "function",
        "function": {
            "name": fn.__name__,
            "description": " ".join(summary.split()),
            "parameters": {"type": "object", "properties": properties, "required": required},
        },
    }


def _cut(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit] + "\n[… cortado para caber no modelo reserva]"


def _files_text(files: tuple[FilePart, ...]) -> str:
    lines = []
    for f in files:
        lines.append(f"[Arquivo anexado: {f.description}]")
        if f.text is not None:
            lines.append(f"--- conteúdo de {f.name} ---\n{_cut(f.text, MAX_FILE_CHARS)}\n--- fim de {f.name} ---")
        else:
            lines.append("(O modelo reserva só lê texto: o conteúdo deste arquivo não está disponível para ele.)")
    return "\n".join(lines)


def _with_files(text: str, files: tuple[FilePart, ...]) -> str:
    return f"{_files_text(files)}\n\n{text}" if files else text


class GroqLLM:
    def __init__(self, api_key: str, models: list[str] | None = None, timeout_s: float = 40.0, client: httpx.Client | None = None):
        self.models = models or []
        self.limits_seen: dict[str, dict[str, str]] = {}  # cota restante por modelo (cabeçalhos do Groq)
        self.headers = {"Authorization": f"Bearer {api_key}"}
        self.client = client or httpx.Client(base_url=BASE_URL, timeout=httpx.Timeout(timeout_s, connect=10.0))

    # ---------------- HTTP ----------------
    @staticmethod
    def _error(response: httpx.Response) -> GroqHTTPError:
        try:
            err = response.json().get("error") or {}
        except Exception:
            err = {}
        message = str(err.get("message") or response.text[:300])
        retry_after = None
        if response.status_code == 429:
            match = RETRY_IN.search(message)
            if match:
                retry_after = int(match.group(1) or 0) * 60 + float(match.group(2))
            else:
                try:
                    retry_after = float(response.headers.get("retry-after", ""))
                except ValueError:
                    retry_after = None
        return GroqHTTPError(response.status_code, message, str(err.get("code") or ""), retry_after)

    def _note_limits(self, model: str, response: httpx.Response) -> None:
        limits = {k.removeprefix("x-ratelimit-"): v for k, v in response.headers.items() if k.startswith("x-ratelimit-")}
        if limits and model:
            self.limits_seen[model] = limits

    def _post(self, body: dict) -> dict:
        response = self.client.post("/chat/completions", json=body, headers=self.headers)
        self._note_limits(str(body.get("model", "")), response)
        if response.status_code >= 400:
            raise self._error(response)
        return response.json()

    def _complete(
        self,
        body: dict,
        on_text: Callable[[str], None] | None,
        cancel: threading.Event | None,
    ) -> tuple[str, list[dict]]:
        """Uma ida ao modelo. Devolve o texto e as chamadas de ferramenta que ele pediu."""
        if on_text is None:
            message = self._post(body)["choices"][0]["message"]
            return THINK.sub("", message.get("content") or ""), list(message.get("tool_calls") or [])
        text: list[str] = []
        calls: dict[int, dict] = {}
        with self.client.stream("POST", "/chat/completions", json={**body, "stream": True}, headers=self.headers) as response:
            self._note_limits(str(body.get("model", "")), response)
            if response.status_code >= 400:
                response.read()
                raise self._error(response)
            for line in response.iter_lines():
                if cancel is not None and cancel.is_set():
                    break
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                chunk = json.loads(data)
                if chunk.get("error"):
                    err = chunk["error"]
                    raise GroqHTTPError(500, str(err.get("message") or err), str(err.get("code") or ""))
                for choice in chunk.get("choices") or []:
                    delta = choice.get("delta") or {}
                    piece = delta.get("content")
                    if piece:
                        text.append(piece)
                        on_text(piece)
                    for call in delta.get("tool_calls") or []:
                        slot = calls.setdefault(call.get("index", 0), {"id": "", "name": "", "arguments": ""})
                        slot["id"] = call.get("id") or slot["id"]
                        fn = call.get("function") or {}
                        slot["name"] = fn.get("name") or slot["name"]
                        slot["arguments"] += fn.get("arguments") or ""
        tool_calls = [
            {"id": c["id"] or f"call_{i}", "type": "function", "function": {"name": c["name"], "arguments": c["arguments"]}}
            for i, c in sorted(calls.items())
        ]
        return "".join(text), tool_calls

    def _try_models(self, models: list[str], call: Callable[[str], object]) -> tuple[object, str]:
        last: Exception | None = None
        for model in models:
            try:
                return call(model), model
            except GroqHTTPError as exc:
                if exc.retryable:
                    log.warning("Groq %s indisponível (%s); tentando o próximo", model, exc)
                    last = exc
                    continue
                raise self._fatal(exc) from exc
            except httpx.TimeoutException as exc:
                log.warning("Groq %s demorou demais; tentando o próximo", model)
                last = exc
            except httpx.TransportError as exc:
                log.warning("Sem conexão com o Groq (%s)", exc)
                last = exc
                break  # sem internet não adianta trocar de modelo
        raise LLMUnavailable(f"Nenhum modelo do Groq respondeu. Último erro: {last}")

    @staticmethod
    def _fatal(exc: GroqHTTPError) -> LLMError:
        if exc.status in (401, 403):
            return LLMError(f"A chave do Groq foi recusada ({exc.status}). Confira GROQ_API_KEY no server/.env.")
        return LLMError(f"O Groq recusou o pedido: {exc}")

    def _round(
        self,
        models: list[str],
        start: int,
        body: dict,
        on_text: Callable[[str], None] | None,
        cancel: threading.Event | None,
    ) -> tuple[str, list[dict], int]:
        """Uma ida da conversa, começando pelo modelo `start` e passando pelos outros se a cota dele acabou.
        Se todos estouraram a cota por minuto e ela volta logo, espera. Devolve texto, ferramentas e o modelo usado."""
        waited = 0.0
        while True:
            failures: list[GroqHTTPError | Exception] = []
            for step in range(len(models)):
                index = (start + step) % len(models)
                model = models[index]
                try:
                    text, calls = self._complete({**body, "model": model, **_model_params(model)}, on_text, cancel)
                    return text, calls, index
                except GroqHTTPError as exc:
                    if not exc.retryable:
                        raise self._fatal(exc) from exc
                    log.warning("Groq %s: %s", model, exc.message[:160])
                    failures.append(exc)
                except httpx.TimeoutException as exc:
                    log.warning("Groq %s demorou demais", model)
                    failures.append(exc)
                except httpx.TransportError as exc:
                    raise LLMUnavailable(f"Sem conexão com o Groq: {exc}") from exc
            waits = [f.retry_after for f in failures if isinstance(f, GroqHTTPError) and f.retry_after is not None]
            pause = (min(waits) + 0.5) if waits and len(waits) == len(failures) else None
            if pause is None or waited + pause > MAX_WAIT_S:
                raise LLMUnavailable(f"Nenhum modelo do Groq respondeu. Último erro: {failures[-1]}")
            log.info("Cota por minuto do Groq esgotada nos %d modelos; esperando %.0f s", len(models), pause)
            if cancel is not None:
                if cancel.wait(pause):
                    return "", [], start
            else:
                time.sleep(pause)
            waited += pause

    # ---------------- conversa ----------------
    @staticmethod
    def _run_tool(by_name: dict[str, Callable], call: dict) -> str:
        fn_info = call.get("function") or {}
        fn = by_name.get(fn_info.get("name", ""))
        if fn is None:
            return f"Ferramenta desconhecida: {fn_info.get('name')}."
        try:
            args = json.loads(fn_info.get("arguments") or "{}")
            if not isinstance(args, dict):
                raise ValueError("os argumentos precisam ser um objeto JSON")
        except (json.JSONDecodeError, ValueError) as exc:
            return f"Argumentos inválidos para {fn.__name__}: {exc}. Tente de novo."
        accepted = inspect.signature(fn).parameters
        try:
            result = fn(**{k: v for k, v in args.items() if k in accepted})
        except TypeError as exc:
            return f"Argumentos inválidos para {fn.__name__}: {exc}. Tente de novo."
        except Exception as exc:  # uma ferramenta com problema não derruba a resposta
            log.exception("Ferramenta %s falhou", fn.__name__)
            return f"A ferramenta {fn.__name__} falhou: {exc}"
        return _cut(str(result), MAX_TOOL_CHARS)

    def generate(
        self,
        system: str,
        history: list[Turn],
        message: str,
        tools: list[Callable],
        files: tuple[FilePart, ...] = (),
        on_delta: Callable[[str], None] | None = None,
        cancel: threading.Event | None = None,
        models: list[str] | None = None,
        on_reset: Callable[[], None] | None = None,
    ) -> tuple[str, str]:
        """Mesmo contrato do GeminiLLM.generate. Imagens, áudio, vídeo e PDF não são lidos: entram só nome e tipo."""
        order = list(models or self.models)
        if not order:
            raise LLMUnavailable("Nenhum modelo do Groq configurado.")
        convo: list[dict] = [{"role": "system", "content": system + (FRUGAL_HINT if tools else "")}]
        old: list[dict] = []
        budget = HISTORY_CHARS
        for turn in reversed(history[-HISTORY_TURNS:]):  # das mais novas para as mais velhas, até o limite de texto
            content = _cut(_with_files(turn.text, turn.files), MAX_MESSAGE_CHARS)
            if len(content) > budget:
                break
            budget -= len(content)
            old.append({"role": "user" if turn.role == "user" else "assistant", "content": content})
        convo.extend(reversed(old))
        convo.append({"role": "user", "content": _with_files(message, files)})
        by_name = {fn.__name__: fn for fn in tools}
        schemas = [tool_schema(fn) for fn in tools]
        said: list[str] = []
        streamed = False
        current = 0

        def emit(piece: str) -> None:
            nonlocal streamed
            if not streamed and said and not "".join(said).endswith("\n"):
                on_delta("\n\n")  # texto de antes de uma ferramenta + texto de depois: separa em parágrafos
                said.append("\n\n")
            streamed = True
            said.append(piece)
            on_delta(piece)

        try:
            for round_ in range(MAX_TOOL_ROUNDS + 1):
                body: dict = {"messages": convo}
                if schemas and round_ < MAX_TOOL_ROUNDS:
                    body["tools"] = schemas
                    body["tool_choice"] = "auto"
                streamed = False
                # a conversa (com os resultados das ferramentas) continua no modelo que tiver cota
                text, tool_calls, current = self._round(order, current, body, emit if on_delta else None, cancel)
                if on_delta is None and text.strip():
                    said.append(("\n\n" if said else "") + text.strip())
                if (cancel is not None and cancel.is_set()) or not tool_calls:
                    break
                convo.append({"role": "assistant", "content": text or None, "tool_calls": tool_calls})
                for tool_call in tool_calls:
                    convo.append(
                        {"role": "tool", "tool_call_id": tool_call["id"], "content": self._run_tool(by_name, tool_call)}
                    )
        except Exception as exc:
            if on_delta is not None and said:  # parte da resposta já apareceu na tela
                if on_reset is not None and isinstance(exc, LLMUnavailable):
                    on_reset()  # apaga o começo; o próximo provedor da lista recomeça a resposta
                    raise
                raise LLMError(f"A resposta foi interrompida: {exc}") from exc
            raise
        text = THINK.sub("", "".join(said)).strip()
        model = order[current]
        if cancel is not None and cancel.is_set():
            return text, model
        return (text or EMPTY_REPLY), model

    def extract_memories(self, prompt: str, models: list[str] | None = None) -> list[ExtractedMemory]:
        instructions = (
            'Responda só com um objeto JSON no formato {"memorias": [{"titulo": "...", "texto": "...", '
            '"tipo": "fato" | "preferencia" | "licao"}]}. Use uma lista vazia se nada valer a pena guardar.'
        )

        def call(model: str) -> list[ExtractedMemory]:
            body = {
                "model": model,
                "messages": [{"role": "system", "content": instructions}, {"role": "user", "content": prompt}],
                "response_format": {"type": "json_object"},
                **_model_params(model),
            }
            content = THINK.sub("", self._post(body)["choices"][0]["message"].get("content") or "{}")
            data = json.loads(content)
            items = data.get("memorias", []) if isinstance(data, dict) else data
            memories = []
            for item in items if isinstance(items, list) else []:
                try:
                    memories.append(ExtractedMemory.model_validate(item))
                except ValidationError:
                    continue
            return memories

        result, _ = self._try_models(models or self.models, call)
        return result  # type: ignore[return-value]

    def list_models(self) -> list[str]:
        response = self.client.get("/models", headers=self.headers)
        if response.status_code >= 400:
            raise self._error(response)
        return sorted(m["id"] for m in response.json().get("data", []) if m.get("id"))

    def limits(self, model: str) -> dict[str, str]:
        """Limites gratuitos reais da conta (vêm nos cabeçalhos de uma resposta mínima)."""
        response = self.client.post(
            "/chat/completions",
            json={"model": model, "messages": [{"role": "user", "content": "oi"}], "max_completion_tokens": 1},
            headers=self.headers,
        )
        if response.status_code >= 400:
            raise self._error(response)
        return {k.removeprefix("x-ratelimit-"): v for k, v in response.headers.items() if k.startswith("x-ratelimit-")}
