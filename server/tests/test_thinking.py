"""Modo "Pensar mais": modelo forte, raciocínio alto no Gemini e no Groq, só durante a resposta."""
from __future__ import annotations

from fastapi.testclient import TestClient

from airon.groq import _model_params
from airon.server import create_app
from airon.thinking import THINK_HARD, split_prefix

AUTH = {"Authorization": "Bearer segredo"}


def test_prefix_is_detected_and_removed():
    assert split_prefix("pense bem: qual o melhor plano?") == ("qual o melhor plano?", True)
    assert split_prefix("Pensa com calma, me ajuda nisso") == ("me ajuda nisso", True)
    assert split_prefix("/pensar compare as opções") == ("compare as opções", True)
    assert split_prefix("eu penso bem sobre isso") == ("eu penso bem sobre isso", False)
    assert split_prefix("pense bem:") == ("pense bem:", False)  # só o gatilho, sem pergunta


def test_groq_reasoning_follows_the_mode():
    assert _model_params("openai/gpt-oss-120b") == {"reasoning_effort": "low"}
    token = THINK_HARD.set(True)
    try:
        assert _model_params("openai/gpt-oss-120b") == {"reasoning_effort": "high"}
    finally:
        THINK_HARD.reset(token)


def test_think_mode_skips_fast_models_and_is_scoped(agent, fake_llm):
    seen = []

    def script(system, history, message, tools):
        seen.append(THINK_HARD.get())
        return "ok"

    fake_llm.script = script
    agent.chat("oi")  # simples: modelos rápidos
    assert fake_llm.calls[-1]["models"] == agent.cfg.simple_models and seen[-1] is False
    r = agent.chat("pense bem: oi")
    assert fake_llm.calls[-1]["models"] == agent.cfg.think_models and seen[-1] is True  # modelos fortes, raciocínio alto
    assert fake_llm.calls[-1]["message"].startswith("oi")
    assert THINK_HARD.get() is False  # só durante a resposta
    msgs = agent.conversation(r.conversation_id)
    assert msgs[0]["text"] == "oi"  # a conversa guarda sem o gatilho

    api = TestClient(create_app(agent, "segredo"))
    api.post("/chat", json={"message": "oi", "pensar": True}, headers=AUTH)
    assert seen[-1] is True


def test_think_models_put_flash_lite_last():
    from airon.config import DEFAULT_THINK_MODELS, _split

    models = _split(DEFAULT_THINK_MODELS)
    assert models[0] == "gemini-3.6-flash"
    assert models.index("gemini-3.5-flash-lite") > models.index("groq:openai/gpt-oss-120b")


def test_think_mode_retries_an_unstable_model():
    import time

    from airon.llm import GeminiLLM

    llm = GeminiLLM.__new__(GeminiLLM)
    llm._resting = {"sem-cota": time.time() + 999}
    llm._unstable = {"instavel": time.time() + 999}
    tried = []

    def call(model):
        tried.append(model)
        return "ok"

    llm._try_models(["instavel", "outro"], call)
    assert tried == ["outro"]  # normal: o instável fica de lado
    tried.clear()
    token = THINK_HARD.set(True)
    try:
        llm._try_models(["sem-cota", "instavel", "outro"], call)
    finally:
        THINK_HARD.reset(token)
    assert tried == ["instavel"]  # pensar mais: tenta o instável, mas nunca o sem cota
