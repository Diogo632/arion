"""Acesso ao Gemini (camada gratuita) com troca automática de modelo quando a cota de um acaba.

As cotas gratuitas são por modelo, então quando um modelo devolve 429 (cota) ou 5xx (instável),
a mesma pergunta vai para o próximo da lista AIRON_MODELS.
"""
from __future__ import annotations

import functools
import logging
import queue
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from .thinking import THINK_HARD
from typing import Literal, NamedTuple, Protocol

from google import genai
from google.genai import errors, types
from pydantic import BaseModel, Field

THINK_FIRST_TEXT_S = 60  # "Pensar mais": prazo para o primeiro texto e para cada ida ao Gemini
log = logging.getLogger("airon.llm")

RETRYABLE = {404, 429, 500, 502, 503, 504}
UNSTABLE = {500, 502, 503, 504}
UNSTABLE_REST_S = 15 * 60  # travou (5xx ou demora): fica de lado 15 min, em vez de fazer esperar de novo a cada pergunta


class LLMError(RuntimeError):
    """O Gemini recusou o pedido (chave inválida, pedido inválido...)."""


class LLMUnavailable(LLMError):
    """Nenhum modelo da lista respondeu (cota gratuita esgotada ou serviço fora do ar)."""


class MediaNeedsGemini(LLMUnavailable):
    """O Gemini não respondeu e a mensagem tem imagem, áudio, vídeo ou PDF, que o modelo reserva não lê."""


# resposta vazia (o modelo parou sem escrever): o agente tenta uma rodada final sem ferramentas antes de mostrar isto
EMPTY_REPLY = "Não consegui gerar uma resposta agora. Pode reformular a pergunta?"
# idas às ferramentas por resposta: navegar num site (abrir, clicar, rolar, ver) pede mais passos que pesquisar
MAX_TOOL_CALLS = 14


class ContentBlocked(LLMUnavailable):
    """O filtro de segurança do Gemini bloqueou o pedido, às vezes por engano (em 21/11/2026 bloqueava "a história do
    violão"). Os outros modelos do Gemini usam o mesmo filtro; o roteador passa direto para o Groq."""


# motivos de fim de resposta que significam "o filtro barrou" (sem texto nenhum)
BLOCKED_FINISH = {"SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY", "RECITATION"}


def _name(value: object) -> str:
    return str(getattr(value, "name", value) or "")


def block_reason(response: object) -> str | None:
    """Por que o Gemini barrou a resposta (ou None): bloqueio do pedido ou fim por segurança."""
    reason = _name(getattr(getattr(response, "prompt_feedback", None), "block_reason", None))
    if reason and reason != "BLOCKED_REASON_UNSPECIFIED":
        return reason
    try:
        finish = _name(response.candidates[0].finish_reason)  # type: ignore[attr-defined]
    except (AttributeError, IndexError, TypeError):
        return None
    return finish if finish in BLOCKED_FINISH else None


class FirstTextTimeout(Exception):
    """O modelo ficou tempo demais sem começar a responder (o nome tem "Timeout": conta como demora)."""


class ExtractedMemory(BaseModel):
    titulo: str = Field(description="título curto da memória, até 8 palavras")
    texto: str = Field(description="a memória em uma ou duas frases, em terceira pessoa ('O usuário ...')")
    tipo: Literal["fato", "preferencia", "licao"] = Field(
        description="fato = algo sobre a vida do usuário; preferencia = do que ele gosta ou como quer as coisas; "
        "licao = como o A.RION deve se comportar"
    )


@dataclass(frozen=True)
class FilePart:
    """Um arquivo anexado, pronto para ir ao Gemini: como texto extraído, como arquivo enviado
    (uri da Files API), como bytes (inline_path) ou só descrito (tipo que não dá para ler)."""

    name: str
    description: str
    text: str | None = None
    uri: str | None = None
    mime: str | None = None
    inline_path: str | None = None

    @property
    def is_media(self) -> bool:
        return bool(self.uri or self.inline_path)

    def described_only(self) -> "FilePart":
        return FilePart(self.name, self.description, text=self.text)


class Turn(NamedTuple):
    role: str
    text: str
    files: tuple[FilePart, ...] = ()


class LLM(Protocol):
    def generate(
        self,
        system: str,
        history: list[Turn],
        message: str,
        tools: list[Callable],
        files: tuple[FilePart, ...] = (),
        on_delta: Callable[[str], None] | None = None,
        cancel: threading.Event | None = None,
        on_reset: Callable[[], None] | None = None,
    ) -> tuple[str, str]: ...

    def extract_memories(self, prompt: str) -> list[ExtractedMemory]: ...

    def embed(self, texts: list[str]) -> list[list[float]]: ...

    def upload_file(self, path: Path, mime: str, display_name: str) -> dict: ...


def _chunk_text(chunk: types.GenerateContentResponse) -> str:
    """Texto de um pedaço do streaming, sem os "pensamentos" do modelo e sem chamadas de ferramenta."""
    try:
        parts = chunk.candidates[0].content.parts or []
    except (AttributeError, IndexError, TypeError):
        return ""
    return "".join(p.text for p in parts if getattr(p, "text", None) and not getattr(p, "thought", False))


def _file_parts(files: tuple[FilePart, ...]) -> list[types.Part]:
    parts: list[types.Part] = []
    for f in files:
        parts.append(types.Part.from_text(text=f"[Arquivo anexado: {f.description}]"))
        if f.text is not None:
            parts.append(types.Part.from_text(text=f"--- conteúdo de {f.name} ---\n{f.text}\n--- fim de {f.name} ---"))
        elif f.uri:
            parts.append(types.Part.from_uri(file_uri=f.uri, mime_type=f.mime))
        elif f.inline_path and f.mime:
            parts.append(types.Part.from_bytes(data=Path(f.inline_path).read_bytes(), mime_type=f.mime))
        else:
            parts.append(types.Part.from_text(text="(O conteúdo deste tipo de arquivo não pôde ser lido; só o nome e o tipo.)"))
    return parts


def _is_timeout(exc: Exception) -> bool:
    return "timeout" in type(exc).__name__.lower()


def _retryable(exc: Exception) -> bool:
    """Erro em que vale tentar outro modelo: cota (429), instabilidade (5xx), modelo sumido (404) ou demora."""
    return (isinstance(exc, errors.APIError) and exc.code in RETRYABLE) or _is_timeout(exc)


def short_error(exc: Exception) -> str:
    """Erro do Gemini em uma linha legível (o original traz um JSON enorme, que fica só no log)."""
    if isinstance(exc, errors.APIError):
        if exc.code == 429:
            return "cota gratuita esgotada (429)"
        first = re.split(r"(?<=\.)\s|\n", str(exc.message or ""), maxsplit=1)[0]
        return f"{exc.code} {exc.status or ''}: {first[:160]}".strip()
    return str(exc)[:200]


def retry_delay(exc: Exception) -> float | None:
    """Segundos até a cota voltar, que o Gemini informa no erro 429 (retryDelay ou "Please retry in 14h20m5s")."""
    text = str(exc)
    match = re.search(r"retryDelay['\"]?\s*:\s*['\"](\d+(?:\.\d+)?)s", text)
    if match:
        return float(match.group(1))
    match = re.search(r"retry in (?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s", text)
    if match:
        hours, minutes, seconds = match.groups()
        return int(hours or 0) * 3600 + int(minutes or 0) * 60 + float(seconds)
    return None


class GeminiLLM:
    def __init__(
        self,
        api_key: str,
        models: list[str],
        reflect_models: list[str],
        embed_model: str,
        embed_dim: int = 768,
        timeout_s: float = 40.0,
        first_text_timeout: float = 20.0,
    ):
        self.client = genai.Client(api_key=api_key)
        self.first_text_timeout = first_text_timeout
        self.models = models
        self.reflect_models = reflect_models or models
        self.embed_model = embed_model
        self.embed_dim = embed_dim
        # Cada ida ao Gemini tem um prazo; se estourar, a pergunta vai para o próximo modelo.
        # As tentativas automáticas do SDK ficam desligadas porque a troca de modelo já faz esse papel.
        self.http_options = types.HttpOptions(
            timeout=int(timeout_s * 1000), retry_options=types.HttpRetryOptions(attempts=1)
        )
        # Modelo sem cota fica de molho até a cota voltar (o 429 diz quando): não gasta tempo tentando de novo.
        # Ex.: o gemini-3.6-flash tem só 20 pedidos por dia na camada gratuita (20/11/2026).
        self._resting: dict[str, float] = {}
        # Modelo instável (504 depois de esperar o prazo todo, ou parado sem responder) também descansa um pouco:
        # em 25/11 o gemini-3.6-flash deu 504 três vezes seguidas, cada uma custando 40 s antes de ir para o próximo.
        self._unstable: dict[str, float] = {}

    def _think_http_options(self) -> types.HttpOptions:
        timeout = self.http_options.timeout or 30000
        return types.HttpOptions(timeout=max(timeout, THINK_FIRST_TEXT_S * 1000), retry_options=types.HttpRetryOptions(attempts=1))

    def _rest(self, model: str, exc: Exception) -> None:
        delay = retry_delay(exc)
        if delay:
            self._resting[model] = time.time() + min(delay, 24 * 3600)
            log.warning("Modelo %s sem cota; volto a usar em %s", model, time.strftime("%d/%m %H:%M", time.localtime(self._resting[model])))

    def _set_unstable(self, model: str, reason: str) -> None:
        until = self.__dict__.setdefault("_unstable", {})[model] = time.time() + UNSTABLE_REST_S
        log.warning("Modelo %s instável (%s); fica de lado até %s", model, reason, time.strftime("%H:%M", time.localtime(until)))

    def resting_until(self, model: str) -> tuple[str, float] | None:
        """("sem cota" | "instável", até quando) se o modelo está de lado agora; senão None (para o painel de saúde)."""
        now = time.time()
        if self._resting.get(model, 0) > now:
            return "sem cota", self._resting[model]
        unstable = self.__dict__.get("_unstable", {})
        if unstable.get(model, 0) > now:
            return "instável", unstable[model]
        return None

    def _try_models(self, models: list[str], call: Callable[[str], object]) -> tuple[object, str]:
        last: Exception | None = None
        now = time.time()
        unstable = self.__dict__.setdefault("_unstable", {})
        # No "Pensar mais" o usuário aceita esperar: um modelo só instável (não sem cota) é tentado de novo.
        think = THINK_HARD.get()
        ready = [m for m in models if self._resting.get(m, 0) <= now and (think or unstable.get(m, 0) <= now)]
        if not ready:
            raise LLMUnavailable(f"Modelos sem cota ou instáveis agora: {', '.join(models)}")
        for model in ready:
            try:
                return call(model), model
            except errors.APIError as exc:
                if exc.code in RETRYABLE:
                    log.warning("Modelo %s indisponível (%s); tentando o próximo", model, short_error(exc))
                    if exc.code == 429:
                        self._rest(model, exc)
                    elif exc.code in UNSTABLE:
                        self._set_unstable(model, short_error(exc))
                    last = exc
                    continue
                log.warning("Gemini recusou o pedido: %s", exc)
                raise LLMError(short_error(exc)) from exc
            except Exception as exc:
                if _is_timeout(exc):
                    log.warning("Modelo %s demorou demais (%s); tentando o próximo", model, exc)
                    self._set_unstable(model, "demorou demais")
                    last = exc
                    continue
                raise
        raise LLMUnavailable(f"Nenhum modelo respondeu. Último erro: {short_error(last) if last else '?'}")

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
        """Gera a resposta. Com on_delta, a resposta chega em pedaços (streaming) e cada pedaço é repassado;
        cancel interrompe no meio, devolvendo o que já foi escrito. models troca a lista de modelos a tentar.

        Se a cota de um modelo acabar no meio da resposta (com parte do texto já na tela), on_reset avisa
        para apagar esse começo e a resposta recomeça no próximo modelo. Sem on_reset, vira erro."""
        contents = [
            types.Content(
                role="user" if turn.role == "user" else "model",
                parts=[*_file_parts(turn.files), types.Part.from_text(text=turn.text)],
            )
            for turn in history
        ]
        contents.append(types.Content(role="user", parts=[*_file_parts(files), types.Part.from_text(text=message)]))

        def config_with(tool_list: list[Callable]) -> types.GenerateContentConfig:
            return types.GenerateContentConfig(
                system_instruction=system,
                tools=tool_list or None,
                # "Pensar mais": raciocínio alto nesta resposta (aceito pelos Gemini 3.x; testado em 28/11/2026)
                thinking_config=types.ThinkingConfig(thinking_level="high") if THINK_HARD.get() else None,
                automatic_function_calling=types.AutomaticFunctionCallingConfig(maximum_remote_calls=MAX_TOOL_CALLS),
                http_options=self._think_http_options() if THINK_HARD.get() else self.http_options,
            )

        def call(model: str) -> str:
            if on_delta is None:
                response = self.client.models.generate_content(model=model, contents=contents, config=config_with(list(tools)))
                text = (response.text or "").strip()
                if not text and (reason := block_reason(response)):
                    raise ContentBlocked(f"o filtro do Gemini bloqueou ({reason})")
                return text
            return self._stream(model, contents, config_with, list(tools), on_delta, cancel, on_reset)

        text, model = self._try_models(models or self.models, call)
        if cancel is not None and cancel.is_set():
            return text, model
        return (text or EMPTY_REPLY), model

    def _stream(
        self,
        model: str,
        contents: list,
        config_with: Callable[[list[Callable]], types.GenerateContentConfig],
        tools: list[Callable],
        on_delta: Callable[[str], None],
        cancel: threading.Event | None,
        on_reset: Callable[[], None] | None,
    ) -> str:
        """Resposta em tempo real com um vigia: o pedido roda numa thread e, se o modelo passar
        first_text_timeout segundos sem escrever nada nem usar uma ferramenta, ele é abandonado e a
        pergunta vai para o próximo modelo (no plano grátis o Gemini às vezes fica quase 1 minuto parado)."""
        events: queue.Queue = queue.Queue()
        abandoned = threading.Event()

        def guard(fn: Callable) -> Callable:
            @functools.wraps(fn)
            def wrapper(*args, **kwargs):
                if abandoned.is_set():  # um pedido abandonado não pode mais mexer em nada
                    return "Cancelado: a resposta seguiu em outro modelo."
                events.put(("progress", fn.__name__))
                return fn(*args, **kwargs)

            return wrapper

        config = config_with([guard(fn) for fn in tools])

        def worker() -> None:
            try:
                for chunk in self.client.models.generate_content_stream(model=model, contents=contents, config=config):
                    if abandoned.is_set():
                        return
                    text = _chunk_text(chunk)
                    if text:
                        events.put(("text", text))
                    elif reason := block_reason(chunk):
                        events.put(("blocked", reason))
                events.put(("end", None))
            except Exception as exc:
                events.put(("error", exc))

        threading.Thread(target=worker, name=f"gemini-{model}", daemon=True).start()
        limit = getattr(self, "first_text_timeout", 20.0)
        if THINK_HARD.get():
            limit = max(limit, THINK_FIRST_TEXT_S)  # raciocínio alto demora para começar a escrever
        pieces: list[str] = []
        blocked: str | None = None
        last_progress = time.monotonic()
        while True:
            if cancel is not None and cancel.is_set():
                abandoned.set()
                break
            try:
                kind, value = events.get(timeout=0.25)
            except queue.Empty:
                if not pieces and time.monotonic() - last_progress > limit:
                    abandoned.set()
                    raise FirstTextTimeout(f"{model} ficou {limit:.0f} s sem começar a responder")
                continue
            if kind == "text":
                pieces.append(value)
                on_delta(value)
            elif kind == "progress":
                last_progress = time.monotonic()  # usar uma ferramenta conta como andamento
            elif kind == "blocked":
                blocked = value
            elif kind == "end":
                if blocked and not "".join(pieces).strip():
                    raise ContentBlocked(f"o filtro do Gemini bloqueou ({blocked})")
                break
            else:  # erro
                exc = value
                if pieces:  # parte da resposta já apareceu na tela
                    if on_reset is not None and _retryable(exc):
                        log.warning("%s parou no meio da resposta (%s); recomeçando no próximo modelo", model, short_error(exc))
                        on_reset()
                        raise exc  # o _try_models passa para o próximo modelo
                    raise LLMError(f"A resposta foi interrompida: {short_error(exc)}") from exc
                raise exc
        return "".join(pieces).strip()

    def extract_memories(self, prompt: str, models: list[str] | None = None) -> list[ExtractedMemory]:
        config = types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=list[ExtractedMemory],
            http_options=self.http_options,
        )

        def call(model: str) -> list[ExtractedMemory]:
            response = self.client.models.generate_content(model=model, contents=prompt, config=config)
            parsed = response.parsed or []
            return [m if isinstance(m, ExtractedMemory) else ExtractedMemory.model_validate(m) for m in parsed]

        result, _ = self._try_models(models or self.reflect_models, call)
        return result  # type: ignore[return-value]

    def transcribe(self, data: bytes, mime: str) -> tuple[str, str]:
        """Transcreve um áudio curto (reserva do Whisper do Groq). Usa os modelos da reflexão, que são os leves."""
        contents = [
            types.Part.from_bytes(data=data, mime_type=mime),
            "Transcreva exatamente o que é falado neste áudio, em português do Brasil. Responda só com a "
            "transcrição, sem aspas nem comentários. Se não houver fala, responda com uma linha vazia.",
        ]
        config = types.GenerateContentConfig(http_options=self.http_options)

        def call(model: str) -> str:
            response = self.client.models.generate_content(model=model, contents=contents, config=config)
            return (response.text or "").strip()

        text, model = self._try_models(self.reflect_models, call)
        return text, model  # type: ignore[return-value]

    def embed(self, texts: list[str]) -> list[list[float]]:
        cfg = types.EmbedContentConfig(output_dimensionality=self.embed_dim)
        vectors: list[list[float]] = []
        for start in range(0, len(texts), 50):
            batch = texts[start : start + 50]
            response = self.client.models.embed_content(model=self.embed_model, contents=batch, config=cfg)
            embeddings = response.embeddings or []
            if len(embeddings) != len(batch):  # modelo juntou o lote num vetor só: um por vez
                embeddings = []
                for text in batch:
                    one = self.client.models.embed_content(model=self.embed_model, contents=text, config=cfg)
                    embeddings.append((one.embeddings or [None])[0])
            vectors.extend(list(e.values or []) for e in embeddings)
        return vectors

    def upload_file(self, path: Path, mime: str, display_name: str) -> dict:
        """Envia um arquivo para a Files API do Gemini (fica lá 48 h) e espera ele ficar pronto."""
        f = self.client.files.upload(
            file=str(path), config=types.UploadFileConfig(mime_type=mime, display_name=display_name[:120])
        )
        deadline = time.time() + 300
        while f.state is not None and f.state.name == "PROCESSING" and time.time() < deadline:
            time.sleep(2)
            f = self.client.files.get(name=f.name)
        state = f.state.name if f.state is not None else "ACTIVE"
        if state != "ACTIVE":
            raise LLMError(f"O Gemini não conseguiu processar o arquivo (estado {state}).")
        return {
            "uri": f.uri,
            "mime": f.mime_type or mime,
            "name": f.name,
            "expires_at": f.expiration_time.isoformat() if f.expiration_time else None,
        }

    def list_models(self) -> list[str]:
        return sorted(m.name.removeprefix("models/") for m in self.client.models.list() if m.name)
