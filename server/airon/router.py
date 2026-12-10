"""Uma lista só de modelos, de provedores diferentes, em ordem de preferência.

Em AIRON_MODELS, nomes com o prefixo "groq:" vão para o Groq e os demais para o Gemini, por exemplo
"gemini-3.6-flash,gemini-3.5-flash-lite,groq:openai/gpt-oss-120b". Modelos seguidos do mesmo provedor
são tentados juntos por ele (com a troca automática que cada um já faz); se nenhum responder, passa
para o próximo trecho da lista.

Embeddings e envio de arquivos continuam sempre no Gemini (o Groq não tem os dois na camada gratuita).
"""
from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from pathlib import Path

from .groq import GroqLLM
from .llm import ContentBlocked, ExtractedMemory, FilePart, GeminiLLM, LLMUnavailable, MediaNeedsGemini, Turn

log = logging.getLogger("airon.router")

GROQ_PREFIX = "groq:"


def segments(models: list[str], groq_enabled: bool) -> list[tuple[str, list[str]]]:
    """Agrupa a lista em trechos seguidos do mesmo provedor: [("gemini", [...]), ("groq", [...]), ...]."""
    out: list[tuple[str, list[str]]] = []
    for name in models:
        provider = "groq" if name.startswith(GROQ_PREFIX) else "gemini"
        if provider == "groq":
            if not groq_enabled:
                continue
            name = name.removeprefix(GROQ_PREFIX)
        if out and out[-1][0] == provider:
            out[-1][1].append(name)
        else:
            out.append((provider, [name]))
    return out


class RoutedLLM:
    def __init__(self, gemini: GeminiLLM, groq: GroqLLM | None, models: list[str], reflect_models: list[str]):
        self.gemini = gemini
        self.groq = groq
        self.models = models
        self.reflect_models = reflect_models or models
        if groq is None and any(m.startswith(GROQ_PREFIX) for m in [*models, *self.reflect_models]):
            log.info("Modelos do Groq na lista, mas sem GROQ_API_KEY no .env: usando só o Gemini")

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
        models: list[str] | None = None,  # outra ordem só para esta pergunta (ex.: perguntas simples)
    ) -> tuple[str, str]:
        media_now = any(f.is_media for f in files)
        skipped_groq = False
        last: LLMUnavailable | None = None
        blocked: ContentBlocked | None = None
        for provider, names in segments(models or self.models, self.groq is not None):
            try:
                if provider == "gemini":
                    if blocked is not None:
                        continue  # os outros modelos do Gemini usam o mesmo filtro
                    return self.gemini.generate(
                        system, history, message, tools, files, on_delta, cancel, models=names, on_reset=on_reset
                    )
                if media_now:
                    # a pergunta é sobre uma imagem/áudio/PDF que o Groq não vê: melhor esperar o Gemini
                    log.info("Pulando o Groq: a mensagem tem mídia que ele não lê")
                    skipped_groq = True
                    continue
                assert self.groq is not None
                text, model = self.groq.generate(
                    system, history, message, tools, files, on_delta, cancel, models=names, on_reset=on_reset
                )
                log.info("Resposta pelo modelo reserva groq:%s", model)
                return text, GROQ_PREFIX + model
            except ContentBlocked as exc:
                log.warning("%s; tentando o Groq", exc)
                blocked = exc
                last = exc
            except LLMUnavailable as exc:
                log.warning("%s", exc)
                last = exc
        if blocked is not None and not media_now:
            raise blocked
        if skipped_groq:
            raise MediaNeedsGemini(f"O Gemini não respondeu e a mensagem tem mídia. Último erro: {last}")
        raise LLMUnavailable(f"Nenhum modelo respondeu. Último erro: {last}")

    def extract_memories(self, prompt: str) -> list[ExtractedMemory]:
        last: LLMUnavailable | None = None
        for provider, names in segments(self.reflect_models, self.groq is not None):
            try:
                if provider == "gemini":
                    return self.gemini.extract_memories(prompt, models=names)
                assert self.groq is not None
                return self.groq.extract_memories(prompt, models=names)
            except LLMUnavailable as exc:
                last = exc
        raise LLMUnavailable(f"Nenhum modelo conseguiu reler a conversa. Último erro: {last}")

    def embed(self, texts: list[str]) -> list[list[float]]:
        return self.gemini.embed(texts)

    def upload_file(self, path: Path, mime: str, display_name: str) -> dict:
        return self.gemini.upload_file(path, mime, display_name)

    def list_models(self) -> list[str]:
        return self.gemini.list_models()
