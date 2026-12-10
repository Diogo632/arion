"""Cota que acaba no meio da resposta: a resposta recomeça no próximo modelo, e modelos sem cota descansam."""
from __future__ import annotations

import json
import time
from types import SimpleNamespace

import httpx
import pytest
from google.genai import errors

from airon.agent import Agent
from airon.groq import BASE_URL, GroqLLM
from airon.llm import GeminiLLM, LLMError, LLMUnavailable, retry_delay, short_error
from tests.conftest import FakeLLM

QUOTA_BODY = {
    "error": {
        "code": 429,
        "message": "You exceeded your current quota, please check your plan and billing details. Please retry in 14h20m5.11s.",
        "status": "RESOURCE_EXHAUSTED",
        "details": [{"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "51605s"}],
    }
}


def quota_error() -> errors.ClientError:
    return errors.ClientError(429, QUOTA_BODY)


def chunk(text: str):
    part = SimpleNamespace(text=text, thought=False)
    return SimpleNamespace(candidates=[SimpleNamespace(content=SimpleNamespace(parts=[part]))])


def gemini_with(stream_for) -> GeminiLLM:
    """GeminiLLM sem rede: stream_for(modelo) devolve os pedaços (e pode levantar erro no meio)."""
    llm = GeminiLLM.__new__(GeminiLLM)
    llm.models = ["a", "b"]
    llm.reflect_models = ["a"]
    llm.http_options = None
    llm._resting = {}
    llm.calls = []

    def generate_content_stream(model, contents, config):
        llm.calls.append(model)
        yield from stream_for(model)

    llm.client = SimpleNamespace(models=SimpleNamespace(generate_content_stream=generate_content_stream))
    return llm


def test_retry_delay_and_short_error():
    assert retry_delay(quota_error()) == 51605
    assert retry_delay(Exception("Please retry in 1h2m3.5s.")) == 3723.5
    assert retry_delay(Exception("sem prazo")) is None
    assert short_error(quota_error()) == "cota gratuita esgotada (429)"
    bad = errors.ClientError(400, {"error": {"code": 400, "message": "Pedido inválido. Mais detalhes...", "status": "INVALID_ARGUMENT"}})
    assert short_error(bad) == "400 INVALID_ARGUMENT: Pedido inválido."


def test_quota_mid_answer_restarts_on_next_model():
    def stream_for(model):
        if model == "a":
            yield chunk("Oi! Vou pesquisar")
            raise quota_error()  # a 2ª ida (depois da ferramenta) estourou a cota do dia
        yield chunk("Tudo ótimo,")
        yield chunk(" e você?")

    llm = gemini_with(stream_for)
    pieces, resets = [], []
    text, model = llm.generate("s", [], "tudo bom?", [], on_delta=pieces.append, on_reset=lambda: resets.append(1))
    assert (text, model) == ("Tudo ótimo, e você?", "b")
    assert resets == [1]
    assert pieces == ["Oi! Vou pesquisar", "Tudo ótimo,", " e você?"]


def test_without_reset_a_mid_answer_failure_is_a_short_error():
    def stream_for(model):
        yield chunk("Oi")
        raise quota_error()

    with pytest.raises(LLMError) as info:
        gemini_with(stream_for).generate("s", [], "oi", [], on_delta=lambda _: None)
    assert str(info.value) == "A resposta foi interrompida: cota gratuita esgotada (429)"


def test_model_without_quota_rests_until_it_comes_back():
    def stream_for(model):
        if model == "a":
            raise quota_error()
        yield chunk("ok")

    llm = gemini_with(stream_for)
    llm.generate("s", [], "oi", [], on_delta=lambda _: None)
    llm.generate("s", [], "oi de novo", [], on_delta=lambda _: None)
    assert llm.calls == ["a", "b", "b"]  # o "a" não foi tentado de novo
    assert 51000 < llm._resting["a"] - time.time() <= 51605
    llm._resting["a"] = time.time() - 1  # o prazo passou: o "a" volta a ser tentado
    llm.generate("s", [], "e agora?", [], on_delta=lambda _: None)
    assert llm.calls[-2:] == ["a", "b"]


def test_all_models_resting_fails_fast():
    llm = gemini_with(lambda model: iter([chunk("nunca")]))
    llm._resting = {"a": time.time() + 600, "b": time.time() + 600}
    with pytest.raises(LLMUnavailable):
        llm.generate("s", [], "oi", [], on_delta=lambda _: None)
    assert llm.calls == []


def test_silent_model_is_abandoned_and_next_one_answers():
    def stream_for(model):
        if model == "a":
            time.sleep(1.5)  # travado, sem mandar nada
            yield chunk("tarde demais")
            return
        yield chunk("rápido")

    llm = gemini_with(stream_for)
    llm.first_text_timeout = 0.5
    pieces = []
    started = time.monotonic()
    text, model = llm.generate("s", [], "oi", [], on_delta=pieces.append)
    assert (text, model) == ("rápido", "b")
    assert time.monotonic() - started < 1.4
    time.sleep(1.3)  # o pedido abandonado termina em segundo plano e não aparece
    assert pieces == ["rápido"]


def test_tool_use_counts_as_progress_and_abandoned_calls_cannot_use_tools():
    calls = []

    def lembrar(texto: str) -> str:
        """Guarda algo.

        Args:
            texto: o quê.
        """
        calls.append(texto)
        return "ok"

    def stream_for(model):
        # simula o SDK: chama a ferramenta (devagar) antes de escrever
        tool = model_tools[0]
        for _ in range(3):
            time.sleep(0.3)
            tool(texto=f"{model}")
        yield chunk(f"feito por {model}")

    llm = gemini_with(stream_for)
    llm.first_text_timeout = 0.5
    model_tools: list = []
    real_stream = llm.client.models.generate_content_stream

    def capture(model, contents, config):
        model_tools[:] = config.tools  # as ferramentas já vêm protegidas pelo vigia
        yield from real_stream(model=model, contents=contents, config=config)

    llm.client.models.generate_content_stream = capture
    text, model = llm.generate("s", [], "oi", [lembrar], on_delta=lambda _: None)
    assert (text, model) == ("feito por a", "a")  # 0,9 s no total, mas com andamento a cada 0,3 s
    assert calls == ["a", "a", "a"]
    assert model_tools[0].__name__ == "lembrar" and "Args:" in (model_tools[0].__doc__ or "")


def test_groq_resets_when_all_its_models_run_out_mid_answer():
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if not any(m["role"] == "tool" for m in body["messages"]):
            call = {"index": 0, "id": "c1", "function": {"name": "buscar", "arguments": '{"consulta": "x"}'}}
            lines = [{"choices": [{"delta": {"content": "Vou ver."}}]}, {"choices": [{"delta": {"tool_calls": [call]}}]}]
            content = "".join(f"data: {json.dumps(c)}\n\n" for c in lines) + "data: [DONE]\n\n"
            return httpx.Response(200, content=content.encode())
        return httpx.Response(503, json={"error": {"message": "fora do ar"}})

    def buscar(consulta: str) -> str:
        """Busca.

        Args:
            consulta: o quê.
        """
        return "achei"

    client = httpx.Client(transport=httpx.MockTransport(handler), base_url=BASE_URL)
    groq = GroqLLM("k", ["m1", "m2"], client=client)
    resets = []
    with pytest.raises(LLMUnavailable):
        groq.generate("s", [], "oi", [buscar], on_delta=lambda _: None, on_reset=lambda: resets.append(1))
    assert resets == [1]


class RestartingLLM(FakeLLM):
    def generate(self, system, history, message, tools, files=(), on_delta=None, cancel=None, on_reset=None, models=None):
        on_delta("Começo que vai sumir")
        on_reset()
        on_delta("Resposta certa.")
        return "Resposta certa.", "modelo-b"


def test_agent_sends_reset_event_and_keeps_only_the_new_answer(cfg):
    agent = Agent.from_config(cfg, RestartingLLM())
    events = []
    result = agent.chat("oi", on_event=events.append)
    kinds = [e["type"] for e in events if e["type"] in ("delta", "reset")]
    assert kinds == ["delta", "reset", "delta"]
    assert result.reply == "Resposta certa." and result.model == "modelo-b"
    assert agent.conversation(result.conversation_id)[-1]["text"] == "Resposta certa."


def test_unstable_model_rests_for_a_while():
    """504 (ou demora) tira o modelo da fila por 15 min: a próxima pergunta não espera o prazo todo de novo."""
    def stream_for(model):
        if model == "a":
            raise errors.ServerError(504, {"error": {"code": 504, "message": "Deadline expired.", "status": "DEADLINE_EXCEEDED"}})
        yield chunk("ok")

    llm = gemini_with(stream_for)
    assert llm.generate("s", [], "oi", [], on_delta=lambda _: None)[1] == "b"
    assert llm.generate("s", [], "oi de novo", [], on_delta=lambda _: None)[1] == "b"
    assert llm.calls == ["a", "b", "b"]  # na segunda pergunta nem tentou o "a"
    state, until = llm.resting_until("a")
    assert state == "instável" and 14 * 60 < until - time.time() <= 15 * 60
    assert llm.resting_until("b") is None
