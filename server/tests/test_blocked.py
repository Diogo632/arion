"""Filtro de segurança do Gemini que bloqueia por engano: a resposta vai para o Groq em vez de vir vazia."""
from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from airon.llm import ContentBlocked, GeminiLLM, LLMUnavailable, block_reason
from airon.router import RoutedLLM
from airon.server import create_app


def blocked_chunk(reason: str = "PROHIBITED_CONTENT"):
    # como o Gemini responde a "a história do violão" (21/11/2026): só o motivo, sem candidatos
    return SimpleNamespace(prompt_feedback=SimpleNamespace(block_reason=SimpleNamespace(name=reason)), candidates=None)


def text_chunk(text: str):
    part = SimpleNamespace(text=text, thought=False)
    return SimpleNamespace(prompt_feedback=None, candidates=[SimpleNamespace(content=SimpleNamespace(parts=[part]), finish_reason=None)])


def gemini_with(chunks_for) -> GeminiLLM:
    llm = GeminiLLM.__new__(GeminiLLM)
    llm.models = ["a", "b"]
    llm.reflect_models = ["a"]
    llm.http_options = None
    llm._resting = {}
    llm.first_text_timeout = 5.0
    llm.calls = []

    def generate_content_stream(model, contents, config):
        llm.calls.append(model)
        yield from chunks_for(model)

    def generate_content(model, contents, config):
        llm.calls.append(model)
        chunks = list(chunks_for(model))
        return SimpleNamespace(text="".join(c.candidates[0].content.parts[0].text for c in chunks if c.candidates), **vars(chunks[-1]))

    llm.client = SimpleNamespace(models=SimpleNamespace(generate_content_stream=generate_content_stream, generate_content=generate_content))
    return llm


def test_block_reason_reads_prompt_and_finish():
    assert block_reason(blocked_chunk()) == "PROHIBITED_CONTENT"
    finish = SimpleNamespace(prompt_feedback=None, candidates=[SimpleNamespace(finish_reason=SimpleNamespace(name="SAFETY"))])
    assert block_reason(finish) == "SAFETY"
    assert block_reason(text_chunk("oi")) is None


def test_streaming_block_is_not_an_empty_answer():
    llm = gemini_with(lambda model: [blocked_chunk()])
    with pytest.raises(ContentBlocked):
        llm.generate("s", [], "a história do violão", [], on_delta=lambda t: None)
    assert llm.calls == ["a"]  # o outro Gemini usa o mesmo filtro: nem tenta


def test_non_streaming_block_is_not_an_empty_answer():
    llm = gemini_with(lambda model: [blocked_chunk()])
    with pytest.raises(ContentBlocked):
        llm.generate("s", [], "a história do violão", [])


def test_normal_answer_still_streams():
    llm = gemini_with(lambda model: [text_chunk("O violão "), text_chunk("surgiu na Espanha.")])
    pieces: list[str] = []
    assert llm.generate("s", [], "oi", [], on_delta=pieces.append) == ("O violão surgiu na Espanha.", "a")


class Provider:
    def __init__(self, name, error=None):
        self.name, self.error, self.calls = name, error, []

    def generate(self, system, history, message, tools, files=(), on_delta=None, cancel=None, models=None, on_reset=None):
        self.calls.append(models)
        if self.error:
            raise self.error
        return f"resposta do {self.name}", models[0]


def test_router_sends_blocked_questions_to_groq_and_skips_other_gemini():
    gemini, groq = Provider("gemini", ContentBlocked("bloqueou")), Provider("groq")
    router = RoutedLLM(gemini, groq, ["g1", "g2", "groq:x", "g3"], [])  # type: ignore[arg-type]
    assert router.generate("s", [], "a história do violão", []) == ("resposta do groq", "groq:x")
    assert gemini.calls == [["g1", "g2"]]


def test_router_explains_the_block_when_nobody_answers():
    gemini, groq = Provider("gemini", ContentBlocked("bloqueou")), Provider("groq", LLMUnavailable("sem cota"))
    router = RoutedLLM(gemini, groq, ["g1", "groq:x", "g3"], [])  # type: ignore[arg-type]
    with pytest.raises(ContentBlocked):
        router.generate("s", [], "a história do violão", [])
    assert gemini.calls == [["g1"]]  # o g3 não foi tentado: mesmo filtro


def test_app_message_for_a_block(agent, fake_llm):
    def fail(*_):
        raise ContentBlocked("bloqueou")

    fake_llm.script = fail
    response = TestClient(create_app(agent, "segredo")).post(
        "/chat", json={"message": "a história do violão"}, headers={"Authorization": "Bearer segredo"}
    )
    assert response.status_code == 422 and "filtro de segurança" in response.json()["detail"]
