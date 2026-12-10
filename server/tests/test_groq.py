"""Groq como reserva do Gemini, sem rede: o HTTP do Groq é simulado com httpx.MockTransport."""
from __future__ import annotations

import json
import threading

import httpx
import pytest
from fastapi.testclient import TestClient

from airon.groq import BASE_URL, GroqLLM, tool_schema
from airon.llm import FilePart, LLMError, LLMUnavailable, MediaNeedsGemini, Turn
from airon.router import RoutedLLM, segments
from airon.server import create_app


def groq_with(handler) -> tuple[GroqLLM, list[dict]]:
    """GroqLLM cujo HTTP é a função handler(corpo_do_pedido) -> httpx.Response. Guarda os pedidos feitos."""
    requests: list[dict] = []

    def transport(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else {}
        requests.append(body)
        return handler(body)

    client = httpx.Client(transport=httpx.MockTransport(transport), base_url=BASE_URL)
    return GroqLLM("chave-falsa", ["modelo-a"], client=client), requests


def answer(content: str = "", tool_calls: list | None = None) -> httpx.Response:
    message = {"role": "assistant", "content": content}
    if tool_calls:
        message["tool_calls"] = tool_calls
    return httpx.Response(200, json={"choices": [{"message": message, "finish_reason": "stop"}]})


def sse(*chunks: dict) -> httpx.Response:
    lines = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"
    return httpx.Response(200, content=lines.encode(), headers={"content-type": "text/event-stream"})


def delta(**fields) -> dict:
    return {"choices": [{"index": 0, "delta": fields}]}


def buscar(consulta: str, limite: int = 3, tags: list[str] | None = None, exata: bool = False) -> str:
    """Busca coisas nas memórias.

    Args:
        consulta: o que procurar,
            em linguagem natural.
        limite: quantos resultados.
        tags: filtros opcionais.
        exata: só frases exatas.
    """
    return f"achei {consulta} ({limite})"


def test_tool_schema_from_signature_and_docstring():
    schema = tool_schema(buscar)["function"]
    assert schema["name"] == "buscar"
    assert schema["description"] == "Busca coisas nas memórias."
    props = schema["parameters"]["properties"]
    assert props["consulta"] == {"type": "string", "description": "o que procurar, em linguagem natural."}
    assert props["limite"]["type"] == "integer"
    assert props["tags"]["type"] == "array" and props["tags"]["items"] == {"type": "string"}
    assert props["exata"]["type"] == "boolean"
    assert schema["parameters"]["required"] == ["consulta"]


def test_tool_loop_runs_the_python_function():
    def handler(body):
        if not any(m["role"] == "tool" for m in body["messages"]):
            call = {"id": "c1", "type": "function", "function": {"name": "buscar", "arguments": '{"consulta": "time"}'}}
            return answer("", [call])
        return answer("Seu time é o Grêmio.")

    groq, requests = groq_with(handler)
    text, model = groq.generate("sistema", [], "qual meu time?", [buscar])
    assert (text, model) == ("Seu time é o Grêmio.", "modelo-a")
    assert requests[0]["tools"][0]["function"]["name"] == "buscar"
    tool_msg = [m for m in requests[1]["messages"] if m["role"] == "tool"][0]
    assert tool_msg == {"role": "tool", "tool_call_id": "c1", "content": "achei time (3)"}


def test_streaming_with_split_tool_call_arguments():
    def handler(body):
        assert body["stream"] is True
        if not any(m["role"] == "tool" for m in body["messages"]):
            return sse(
                delta(content="Vou ver."),
                delta(tool_calls=[{"index": 0, "id": "c1", "function": {"name": "buscar", "arguments": '{"cons'}}]),
                delta(tool_calls=[{"index": 0, "function": {"arguments": 'ulta": "gremio"}'}}]),
            )
        return sse(delta(content="É o"), delta(content=" Grêmio."), {"choices": [], "x_groq": {"usage": {}}})

    groq, requests = groq_with(handler)
    pieces: list[str] = []
    text, _ = groq.generate("sistema", [], "qual meu time?", [buscar], on_delta=pieces.append)
    assert "".join(pieces) == "Vou ver.\n\nÉ o Grêmio."
    assert text == "Vou ver.\n\nÉ o Grêmio."
    assert [m for m in requests[1]["messages"] if m["role"] == "tool"][0]["content"] == "achei gremio (3)"


def test_cancel_stops_streaming():
    cancel = threading.Event()
    groq, _ = groq_with(lambda body: sse(delta(content="um"), delta(content=" dois"), delta(content=" três")))
    pieces: list[str] = []

    def on_delta(piece):
        pieces.append(piece)
        cancel.set()

    text, _ = groq.generate("s", [], "conta", [], on_delta=on_delta, cancel=cancel)
    assert text == "um" and pieces == ["um"]


def test_quota_error_tries_next_model():
    def handler(body):
        if body["model"] == "modelo-a":
            return httpx.Response(429, json={"error": {"message": "Rate limit reached", "code": "rate_limit_exceeded"}})
        return answer("oi do b")

    groq, _ = groq_with(handler)
    assert groq.generate("s", [], "oi", [], models=["modelo-a", "modelo-b"]) == ("oi do b", "modelo-b")


def test_bad_tool_call_tries_next_model():
    def handler(body):
        if body["model"] == "modelo-a":
            return httpx.Response(400, json={"error": {"message": "Failed to call a function", "code": "tool_use_failed"}})
        return answer("ok")

    groq, _ = groq_with(handler)
    assert groq.generate("s", [], "oi", [buscar], models=["modelo-a", "modelo-b"])[1] == "modelo-b"


def test_quota_mid_answer_continues_on_next_model_without_starting_over():
    def handler(body):
        has_tool_result = any(m["role"] == "tool" for m in body["messages"])
        if not has_tool_result:  # 1ª ida: o modelo A pede a ferramenta
            assert body["model"] == "modelo-a"
            call = {"id": "c1", "type": "function", "function": {"name": "buscar", "arguments": '{"consulta": "x"}'}}
            return answer("", [call])
        if body["model"] == "modelo-a":  # 2ª ida: a cota por minuto do A acabou
            return httpx.Response(429, json={"error": {"message": "Rate limit reached... try again in 40s", "code": "rate_limit_exceeded"}})
        return answer("resposta do B com o resultado")

    groq, requests = groq_with(handler)
    text, model = groq.generate("s", [], "oi", [buscar], models=["modelo-a", "modelo-b"])
    assert (text, model) == ("resposta do B com o resultado", "modelo-b")
    assert [r["model"] for r in requests] == ["modelo-a", "modelo-a", "modelo-b"]
    assert any(m["role"] == "tool" for m in requests[-1]["messages"])  # o B recebeu o que a ferramenta achou


def test_waits_when_every_model_is_out_for_a_few_seconds():
    attempts = {"n": 0}

    def handler(body):
        attempts["n"] += 1
        if attempts["n"] <= 2:  # os dois modelos sem cota; volta em 0,05 s
            return httpx.Response(429, json={"error": {"message": "Please try again in 0.05s.", "code": "rate_limit_exceeded"}})
        return answer("voltou")

    groq, _ = groq_with(handler)
    assert groq.generate("s", [], "oi", [], models=["modelo-a", "modelo-b"]) == ("voltou", "modelo-a")


def test_does_not_wait_long_for_quota():
    groq, requests = groq_with(
        lambda body: httpx.Response(429, json={"error": {"message": "Please try again in 1m30s.", "code": "rate_limit_exceeded"}})
    )
    with pytest.raises(LLMUnavailable):
        groq.generate("s", [], "oi", [], models=["modelo-a", "modelo-b"])
    assert len(requests) == 2


def test_model_specific_params():
    groq, requests = groq_with(lambda body: answer("ok"))
    groq.generate("s", [], "oi", [], models=["openai/gpt-oss-120b"])
    groq.generate("s", [], "oi", [], models=["qwen/qwen3.8-27b"])
    assert requests[0]["reasoning_effort"] == "low" and "reasoning_format" not in requests[0]
    assert requests[1]["reasoning_format"] == "hidden" and "reasoning_effort" not in requests[1]


def test_wrong_key_is_an_error_not_a_fallback():
    groq, _ = groq_with(lambda body: httpx.Response(401, json={"error": {"message": "Invalid API Key"}}))
    with pytest.raises(LLMError) as info:
        groq.generate("s", [], "oi", [])
    assert not isinstance(info.value, LLMUnavailable)
    assert "GROQ_API_KEY" in str(info.value)


def test_all_models_failing_is_unavailable():
    groq, _ = groq_with(lambda body: httpx.Response(503, json={"error": {"message": "fora do ar"}}))
    with pytest.raises(LLMUnavailable):
        groq.generate("s", [], "oi", [], models=["a", "b"])


def test_media_becomes_a_note_and_history_is_trimmed():
    groq, requests = groq_with(lambda body: answer("ok"))
    photo = FilePart("foto.png", "foto.png (imagem PNG)", uri="https://fake/foto", mime="image/png")
    sheet = FilePart("conta.csv", "conta.csv (CSV)", text="a,b\n1,2")
    history = [Turn("user" if i % 2 == 0 else "assistant", f"mensagem {i}") for i in range(20)]
    history.append(Turn("user", "olha a foto", (photo,)))
    groq.generate("s", history, "e a planilha?", [], files=(sheet,))
    messages = requests[0]["messages"]
    assert messages[0] == {"role": "system", "content": "s"}
    assert len(messages) == 1 + 8 + 1  # sistema + 8 mensagens antigas + a atual
    assert "não está disponível" in messages[-2]["content"] and "olha a foto" in messages[-2]["content"]
    assert "a,b\n1,2" in messages[-1]["content"] and messages[-1]["content"].endswith("e a planilha?")


def test_extract_memories_from_json():
    payload = {"memorias": [{"titulo": "Time", "texto": "O usuário torce pro Grêmio.", "tipo": "preferencia"}, {"texto": "sem tipo"}]}
    groq, requests = groq_with(lambda body: answer(json.dumps(payload)))
    memories = groq.extract_memories("conversa...")
    assert [m.titulo for m in memories] == ["Time"]
    assert requests[0]["response_format"] == {"type": "json_object"}


# ---------------- roteamento Gemini → Groq ----------------
class FakeProvider:
    def __init__(self, name, fail=False):
        self.name = name
        self.fail = fail
        self.calls: list[list[str]] = []

    def generate(self, system, history, message, tools, files=(), on_delta=None, cancel=None, models=None, on_reset=None):
        self.calls.append(models)
        if self.fail:
            raise LLMUnavailable(f"{self.name} sem cota")
        return f"resposta do {self.name}", models[0]

    def extract_memories(self, prompt, models=None):
        self.calls.append(models)
        if self.fail:
            raise LLMUnavailable("sem cota")
        return []


def test_segments_group_consecutive_providers():
    models = ["g1", "g2", "groq:x", "groq:y", "g3"]
    assert segments(models, True) == [("gemini", ["g1", "g2"]), ("groq", ["x", "y"]), ("gemini", ["g3"])]
    assert segments(models, False) == [("gemini", ["g1", "g2", "g3"])]


def test_router_uses_groq_when_gemini_is_out():
    gemini, groq = FakeProvider("gemini", fail=True), FakeProvider("groq")
    router = RoutedLLM(gemini, groq, ["g1", "groq:x", "g3"], [])  # type: ignore[arg-type]
    assert router.generate("s", [], "oi", []) == ("resposta do groq", "groq:x")
    assert gemini.calls == [["g1"]]  # o g3 nem foi tentado: o Groq respondeu antes


def test_router_prefers_gemini_when_it_works():
    gemini, groq = FakeProvider("gemini"), FakeProvider("groq")
    router = RoutedLLM(gemini, groq, ["g1", "groq:x"], [])  # type: ignore[arg-type]
    assert router.generate("s", [], "oi", []) == ("resposta do gemini", "g1")
    assert groq.calls == []


def test_router_skips_groq_for_media_questions():
    gemini, groq = FakeProvider("gemini", fail=True), FakeProvider("groq")
    router = RoutedLLM(gemini, groq, ["g1", "groq:x", "g3"], [])  # type: ignore[arg-type]
    photo = FilePart("foto.png", "foto", uri="https://fake/foto", mime="image/png")
    with pytest.raises(MediaNeedsGemini):
        router.generate("s", [], "o que tem na foto?", [], files=(photo,))
    assert groq.calls == [] and gemini.calls == [["g1"], ["g3"]]


def test_router_without_groq_key_uses_only_gemini():
    gemini = FakeProvider("gemini", fail=True)
    router = RoutedLLM(gemini, None, ["g1", "groq:x"], [])  # type: ignore[arg-type]
    with pytest.raises(LLMUnavailable):
        router.generate("s", [], "oi", [])


def test_reflection_falls_back_to_groq():
    gemini, groq = FakeProvider("gemini", fail=True), FakeProvider("groq")
    router = RoutedLLM(gemini, groq, [], ["g1", "groq:x"])  # type: ignore[arg-type]
    assert router.extract_memories("conversa") == []
    assert groq.calls == [["x"]]


def test_media_error_message_for_the_app(agent, fake_llm):
    def fail(*_):
        raise MediaNeedsGemini("sem cota")

    fake_llm.script = fail
    response = TestClient(create_app(agent, "segredo")).post(
        "/chat", json={"message": "oi"}, headers={"Authorization": "Bearer segredo"}
    )
    assert response.status_code == 503 and "não lê imagens" in response.json()["detail"]


def test_config_adds_groq_when_key_exists(tmp_path, monkeypatch):
    from airon.config import load_config

    env = tmp_path / ".env"
    env.write_text(
        f"GEMINI_API_KEY=x\nAIRON_VAULT={tmp_path}\nAIRON_TOKEN=t\nAIRON_MODELS=gemini-a\nGROQ_API_KEY=gsk_teste\n",
        encoding="utf-8",
    )
    for name in ("GEMINI_API_KEY", "AIRON_VAULT", "AIRON_TOKEN", "AIRON_MODELS", "GROQ_API_KEY"):
        monkeypatch.setenv(name, "")  # o load_dotenv sobrescreve; no fim do teste o monkeypatch restaura
    cfg = load_config(env)
    assert cfg.groq_api_key == "gsk_teste"
    assert cfg.models[0] == "gemini-a" and any(m.startswith("groq:") for m in cfg.models)
