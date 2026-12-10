"""Perguntas simples começam pelos modelos rápidos; o resto, pelo mais forte."""
from __future__ import annotations

import pytest

from airon.routing import is_simple
from airon.router import RoutedLLM
from tests.test_groq import FakeProvider


@pytest.mark.parametrize(
    "message",
    ["oi", "Tudo bem?", "obrigado!", "Qual seu nome?", "Bom dia, Arion", "E você, como está?", "Sim, pode ser", "Quanto é 7 vezes 8?"],
)
def test_simple_messages(message):
    assert is_simple(message)


@pytest.mark.parametrize(
    "message",
    [
        "Pesquise as notícias de hoje",
        "Me explica como funciona a fotossíntese",
        "Qual a previsão do tempo para amanhã?",
        "Escreve um e-mail para o meu chefe",
        "Por que o céu é azul?",
        "Tem um erro no meu código python",
        "Compara o iPhone com o Galaxy",
        "Eu queria saber se você consegue me ajudar a organizar a minha semana inteira com as tarefas do trabalho",
        "Abre esse link https://exemplo.com",
    ],
)
def test_heavy_or_long_messages_are_normal(message):
    assert not is_simple(message)


def test_attachments_are_never_simple():
    assert not is_simple("o que é isso?", has_files=True)


def test_agent_sends_simple_questions_to_the_fast_list(agent, fake_llm):
    agent.chat("oi, tudo bem?")
    assert fake_llm.calls[-1]["models"] == agent.cfg.simple_models
    agent.chat("Pesquise o preço do dólar hoje")
    assert fake_llm.calls[-1]["models"] is None  # ordem normal (AIRON_MODELS)


def test_reply_records_route_and_time(agent):
    result = agent.chat("oi")
    meta_row = agent.db.get_message(result.message_id)
    import json

    meta = json.loads(meta_row["meta"])
    assert meta["rota"] == "simples" and meta["tempo"] >= 0 and result.seconds is not None


def test_router_uses_the_order_given_for_the_question():
    gemini, groq = FakeProvider("gemini"), FakeProvider("groq")
    router = RoutedLLM(gemini, groq, ["g-forte", "groq:x"], [])  # type: ignore[arg-type]
    assert router.generate("s", [], "oi", [], models=["groq:rapido", "g-leve"]) == ("resposta do groq", "groq:rapido")
    assert router.generate("s", [], "explica algo", []) == ("resposta do gemini", "g-forte")
