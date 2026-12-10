"""Treino de idiomas: cartões, revisão espaçada, correção tolerante, cartões novos da IA e sincronização."""
from __future__ import annotations

import datetime as dt
import json

from fastapi.testclient import TestClient

from airon.server import create_app
from airon.study import NEW_PER_DAY, grade, norm

AUTH = {"Authorization": "Bearer segredo"}
NEW = "2099-01-01T10:00:00.000Z"
D0 = dt.date(2026, 11, 30)


def test_grading_is_tolerant():
    assert norm("Straße!") == "strasse"
    assert grade("der hund", "der Hund") == "certo"
    assert grade("Hund", "der Hund") == "certo"  # artigo opcional
    assert grade("go", "to go") == "certo"
    assert grade("Fahrad", "das Fahrrad") == "quase"  # um errinho
    assert grade("Katze", "der Hund") == "errado"
    assert grade("bicicleta", "o carro / a bicicleta") == "certo"  # qualquer das opções
    assert grade("", "der Hund") == "errado"


def test_spaced_repetition_session_and_streak(agent):
    st = agent.study
    added = st.add("de", [{"frente": f"palavra {i}", "verso": f"Wort {i}"} for i in range(8)])
    assert len(added) == 8 and st.add("de", [{"frente": "x", "verso": "wort 0"}]) == []  # não repete
    s = st.session("de", D0)
    assert len(s["cartoes"]) == NEW_PER_DAY and s["novos"] == 8 and s["voz"].startswith("de-DE")
    first = s["cartoes"][0]
    ok = st.answer(first["id"], True, D0)
    assert ok["caixa"] == 1 and ok["proxima"] == (D0 + dt.timedelta(days=1)).isoformat() and ok["estreia"] == D0.isoformat()
    bad = st.answer(s["cartoes"][1]["id"], False, D0)
    assert bad["caixa"] == 0 and bad["proxima"] == D0.isoformat()  # errou: volta hoje
    s2 = st.session("de", D0)
    assert bad["id"] in [c["id"] for c in s2["cartoes"]] and first["id"] not in [c["id"] for c in s2["cartoes"]]
    assert sum(1 for c in s2["cartoes"] if c.get("nova")) == NEW_PER_DAY - 2  # 2 novos já vistos hoje
    assert s2["hoje"] == {"revisados": 2, "acertos": 1} and s2["sequencia"] == 1
    # amanhã: o acertado volta; sequência continua se estudar
    tomorrow = D0 + dt.timedelta(days=1)
    s3 = st.session("de", tomorrow)
    assert first["id"] in [c["id"] for c in s3["cartoes"]] and s3["sequencia"] == 1
    st.answer(first["id"], True, tomorrow)
    assert st.stats("de", tomorrow)["sequencia"] == 2
    assert st.get(first["id"])["proxima"] == (tomorrow + dt.timedelta(days=2)).isoformat()


def test_ai_generates_new_cards_without_repeating(agent, fake_llm):
    agent.study.add("en", [{"frente": "cachorro", "verso": "dog"}])
    seen = {}

    def script(system, history, message, tools):
        seen["prompt"] = message
        return 'Claro! ```json\n[{"frente": "gato", "verso": "cat", "dica": "The cat sleeps (O gato dorme)"}, {"frente": "cachorro", "verso": "dog"}]\n```'

    fake_llm.script = script
    added = agent.study.generate("en", 10)
    assert [c["verso"] for c in added] == ["cat"] and "dog" in seen["prompt"]  # o que já existe vai no pedido e não duplica
    assert added[0]["dica"].startswith("The cat")


def test_api_tool_and_sync(agent, fake_llm):
    api = TestClient(create_app(agent, "segredo"))
    r = api.post("/estudo/de/cartoes", json={"cartoes": [{"frente": "a bicicleta", "verso": "das Fahrrad"}]}, headers=AUTH).json()
    cid = r["novos"][0]["id"]
    fake_llm.script = lambda *a: "[]"  # sem cartões novos da IA neste teste
    s = api.get("/estudo/de", headers=AUTH).json()
    assert [c["verso"] for c in s["cartoes"]] == ["das Fahrrad"]
    assert api.post("/estudo/de/responder", json={"id": cid, "acertou": True}, headers=AUTH).json()["caixa"] == 1
    assert api.get("/estudo/xx", headers=AUTH).status_code == 422

    out = {}

    def tool_script(system, history, message, tools):
        out["r"] = tools["adicionar_cartoes"](idioma="de", itens="der Hund = o cachorro; laufen = correr")
        return "ok"

    fake_llm.script = tool_script
    agent.chat("anota der Hund e laufen pra eu estudar")
    assert "Anotei 2" in out["r"]

    # sincronização: cartão e registro do dia vêm do celular e voltam do PC
    card = {"id": "c1", "idioma": "en", "frente": "maçã", "verso": "apple", "dica": "", "caixa": 2, "proxima": "2026-12-01", "acertos": 2,
            "erros": 0, "nova": False, "criada_em": "2026-11-28T10:00:00", "ultima": None}
    log = {"id": "en|2026-11-28", "idioma": "en", "dia": "2026-11-28", "revisados": 7, "acertos": 5}
    r = api.post("/sync/v2", json={"device": "celular", "since": 0, "changes": [
        {"entity": "study_card", "id": "c1", "op": "upsert", "at": NEW, "data": card},
        {"entity": "study_log", "id": "en|2026-11-28", "op": "upsert", "at": NEW, "data": log},
    ]}, headers=AUTH).json()
    assert agent.study.get("c1")["caixa"] == 2 and agent.study.get_log("en|2026-11-28")["revisados"] == 7
    entities = {(c["entity"], c["id"]) for c in r["alteracoes"]}
    assert ("study_card", cid) in entities and ("study_card", "c1") not in entities  # do celular não volta
    assert json.loads(json.dumps(agent.study.stats("en", dt.date(2026, 11, 28))))["sequencia"] == 1
