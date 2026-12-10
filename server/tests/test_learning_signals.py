"""Aprendizado: exploração por amostragem de Thompson com contexto rico, sinais automáticos e crédito por memória."""
from __future__ import annotations

import random
from pathlib import Path

from fastapi.testclient import TestClient

from airon.agent import Agent, followup_signal
from airon.learning import StylePolicy, message_context
from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


# ---------------- amostragem de Thompson e contexto ----------------
def test_policy_learns_different_styles_for_different_situations(tmp_path: Path):
    policy = StylePolicy(tmp_path / "estilo.joblib", explore_rate=0.15, rng=random.Random(3))
    casual, explain = "oi, tudo bem?", "me explica como funciona a fotossíntese?"
    early = late = 0
    for i in range(300):
        msg = casual if i % 2 else explain
        choice = policy.choose(msg)
        want = "curta" if msg == casual else "longa"
        policy.learn(choice.features, liked=choice.length == want)
        if i < 60:
            early += choice.explored
        elif i >= 240:
            late += choice.explored
    assert late < early  # explora cada vez menos conforme ganha confiança
    policy.explore_rate = 0.0
    assert policy.choose(casual).length == "curta"
    assert policy.choose(explain).length == "longa"
    again = StylePolicy(tmp_path / "estilo.joblib", explore_rate=0.0)  # salvo em disco
    assert again.choose(casual).length == "curta"


def test_fixed_size_in_settings_limits_the_choice(tmp_path: Path):
    policy = StylePolicy(tmp_path / "estilo.joblib", explore_rate=0.5, rng=random.Random(1))
    assert all(policy.choose("oi", lengths={"curta"}).length == "curta" for _ in range(30))


def test_context_has_the_new_signals():
    ctx = message_context("como corrijo esse erro no python?", via_voz=True, device="celular", hour=23, project=True)
    names = ["base", "pergunta", "longa", "codigo", "conselho", "papo", "planejamento", "explicacao", "voz", "celular", "noite", "projeto"]
    on = {n for n, v in zip(names, ctx) if v}
    assert on == {"base", "pergunta", "codigo", "voz", "celular", "noite", "projeto"}
    assert dict(zip(names, message_context("oi, tudo bem", hour=10)))["papo"] == 1.0
    assert dict(zip(names, message_context("vale a pena comprar um carro elétrico?", hour=10)))["conselho"] == 1.0


# ---------------- sinais automáticos ----------------
def test_followup_classification():
    assert followup_signal("valeu, ajudou muito") == "agradeceu"
    assert followup_signal("Não foi isso que eu perguntei") == "corrigiu"
    assert followup_signal("valeu, mas não foi isso") == "corrigiu"
    assert followup_signal("pode resumir?") == "mais_curto"
    assert followup_signal("explica melhor essa parte") == "mais_detalhe"
    assert followup_signal("Quero a versão resumida", ["Quero a versão resumida", "Outra"]) == "opcao"
    assert followup_signal("e amanhã, vai chover?") is None


def signals(agent: Agent, message_id: str) -> set[str]:
    return {r["kind"] for r in agent.db.query("SELECT kind FROM signals WHERE message_id = ?", (message_id,))}


def test_next_message_teaches_about_the_previous_answer(agent):
    first = agent.chat("me fala sobre vulcões")
    seen = agent.style.model.n_seen
    agent.chat("valeu!", first.conversation_id)
    assert signals(agent, first.message_id) == {"agradeceu"} and agent.style.model.n_seen == seen + 1
    second = agent.chat("e terremotos?", first.conversation_id)
    agent.chat("não foi isso que perguntei", first.conversation_id)
    assert signals(agent, second.message_id) == {"corrigiu"}


def test_too_long_also_teaches_which_style_would_be_better(agent):
    first = agent.chat("me explica a história do Brasil")
    style = agent.conversation(first.conversation_id)[-1]
    agent.chat("muito longo, resume", first.conversation_id)
    assert "mais_curto" in signals(agent, first.message_id)
    assert style  # a resposta e a sugestão de estilo mais curto entram no modelo sem erro


def test_choosing_an_option_button_is_a_good_sign(agent, fake_llm):
    fake_llm.script = lambda s, h, m, tools: tools["mostrar_opcoes"](["Versão curta", "Versão longa"]) and "Qual?"
    first = agent.chat("me ajuda com um texto")
    fake_llm.script = None
    agent.chat("Versão curta", first.conversation_id)
    assert signals(agent, first.message_id) == {"opcao"}


def test_retry_edit_and_stop_are_bad_signs(agent, fake_llm):
    first = agent.chat("conta uma piada")
    agent.chat("", retry_of=first.message_id)
    assert signals(agent, first.message_id) == {"refez"}
    second = agent.chat("conta outra")
    user_id = agent.conversation(second.conversation_id)[0]["id"]
    agent.chat("conta uma de gato", second.conversation_id, edit_of=user_id)
    assert signals(agent, second.message_id) == {"editou"}

    import threading

    cancel = threading.Event()
    fake_llm.script = lambda s, h, m, t: "um dois três quatro cinco seis"
    fake_llm.on_piece = lambda n: cancel.set() if n == 2 else None
    stopped = agent.chat("fala bastante", on_event=lambda e: None, cancel=cancel)
    assert stopped.interrupted and signals(agent, stopped.message_id) == {"parou"}


def test_app_signals_copy_and_listen_count_once(agent):
    api = TestClient(create_app(agent, "segredo"))
    r = agent.chat("me dá uma receita de bolo")
    assert api.post("/sinais", json={"message_id": r.message_id, "tipo": "copiou"}, headers=AUTH).json() == {"aprendido": True}
    assert api.post("/sinais", json={"message_id": r.message_id, "tipo": "copiou"}, headers=AUTH).json() == {"aprendido": False}
    assert api.post("/sinais", json={"message_id": r.message_id, "tipo": "ouviu"}, headers=AUTH).json() == {"aprendido": True}
    assert api.post("/sinais", json={"message_id": r.message_id, "tipo": "hackear"}, headers=AUTH).status_code == 422
    assert api.post("/sinais", json={"message_id": "naoexiste", "tipo": "copiou"}, headers=AUTH).status_code == 404
    assert agent.stats()["sinais"] == {"copiou": 1, "ouviu": 1}


# ---------------- crédito por memória ----------------
def test_only_memories_the_answer_used_get_the_credit(agent, fake_llm, monkeypatch):
    from airon import memory as memory_module

    agent.memory.add("O cachorro do usuário se chama Thor.", "fato", "Cachorro Thor", source="teste")
    agent.memory.add("O usuário mora em Curitiba, no bairro Centro.", "fato", "Mora em Curitiba", source="teste")
    agent.memory.min_sim = -1.0  # as duas aparecem na busca
    monkeypatch.setattr(memory_module, "RELATIVE_GAP", 10.0)
    fake_llm.script = lambda s, h, m, t: "Seu cachorro se chama Thor."
    r = agent.chat("qual o nome do meu cachorro? e onde eu moro?")
    used = {m["titulo"]: m["usada"] for m in r.memory_info}
    assert used["Cachorro Thor"] is True and used["Mora em Curitiba"] is False
    agent.feedback(r.message_id, 1)
    thor = next(m for m in r.memory_info if m["titulo"] == "Cachorro Thor")["id"]
    curitiba = next(m for m in r.memory_info if m["titulo"] == "Mora em Curitiba")["id"]
    assert agent.db.memory_stats(thor)[1] == 1 and agent.db.memory_stats(curitiba)[1] == 0


def test_not_related_button_teaches_the_ranker(agent, fake_llm):
    api = TestClient(create_app(agent, "segredo"))
    agent.memory.add("O usuário gosta de jazz.", "preferencia", "Gosta de jazz", source="teste")
    agent.memory.min_sim = -1.0
    r = agent.chat("qual a capital do Peru?")
    memory_id = r.memory_info[0]["id"]
    seen = agent.memory.ranker.model.n_seen
    body = {"message_id": r.message_id, "memoria": memory_id}
    assert api.post("/memorias/irrelevante", json=body, headers=AUTH).json() == {"aprendido": True}
    assert api.post("/memorias/irrelevante", json=body, headers=AUTH).json() == {"aprendido": False}
    assert agent.memory.ranker.model.n_seen == seen + 1 and agent.db.memory_stats(memory_id)[2] == 1
    assert agent.conversation(r.conversation_id)[-1]["memories"][0]["irrelevante"] is True
    bad = {"message_id": r.message_id, "memoria": "Memorias/outra.md"}
    assert api.post("/memorias/irrelevante", json=bad, headers=AUTH).status_code == 404


# ---------------- histórico ----------------
def test_history_is_reused_once_by_the_new_model(cfg, fake_llm):
    old = Agent.from_config(cfg, fake_llm)
    a = old.chat("me conta sobre Marte")
    old.chat("perfeito, obrigado", a.conversation_id)
    old.db.set_feedback(a.message_id, 1, None)  # um 👍 dado antes da mudança (sem passar pelo modelo novo)
    old.db.execute("DELETE FROM signals")
    old.db.execute("DELETE FROM state WHERE key = 'aprendizado:v2'")
    (cfg.data_dir / "estilo.joblib").unlink(missing_ok=True)
    fresh = Agent.from_config(cfg, fake_llm)  # ao subir, reaproveita o histórico
    assert signals(fresh, a.message_id) == {"gostei", "agradeceu"} and fresh.style.model.n_seen == 2
    assert fresh.backfill_learning() == 0  # só uma vez
