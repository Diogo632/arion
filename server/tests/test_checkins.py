"""Check-in da noite: humor do dia, ferramenta, API, sincronização e o resumo semanal cruzando com as tarefas."""
from __future__ import annotations

import datetime as dt

import pytest
from fastapi.testclient import TestClient

from airon.checkins import CheckinError
from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


def test_save_week_text_tool_api_and_sync(agent, fake_llm):
    ck = agent.checkins
    ck.save(4, "treino bom", "2026-11-23")
    ck.save(2, "dormi mal", "2026-11-24")
    with pytest.raises(CheckinError):
        ck.save(9)
    text = ck.week_text(dt.date(2026, 11, 23))
    assert "seg 4/5 (bom): treino bom" in text and "ter 2/5 (ruim)" in text and "média 3.0/5" in text

    out = {}

    def script(system, history, message, tools):
        out["r"] = tools["registrar_checkin"](humor=5, nota="dia ótimo, consegui tudo")
        return "ok"

    fake_llm.script = script
    agent.chat("hoje foi um dia ótimo, consegui fazer tudo")
    assert "ótimo (5/5)" in out["r"] and ck.get()["humor"] == 5

    api = TestClient(create_app(agent, "segredo"))
    assert api.get("/checkin/hoje", headers=AUTH).json()["checkin"]["humor"] == 5
    assert api.post("/checkin", json={"humor": 3, "nota": "ok", "dia": "2026-11-25"}, headers=AUTH).json()["humor"] == 3
    assert api.post("/checkin", json={"humor": 0}, headers=AUTH).status_code == 422
    r = api.post("/sync/v2", json={"device": "celular", "since": 0, "changes": [
        {"entity": "checkin", "id": "2026-11-26", "op": "upsert", "at": "2099-01-01T10:00:00.000Z",
         "data": {"id": "2026-11-26", "dia": "2026-11-26", "humor": 1, "nota": "gripado", "em": "2026-11-26T22:05:00"}},
    ]}, headers=AUTH).json()
    assert ck.get("2026-11-26")["nota"] == "gripado"
    assert ("checkin", "2026-11-25") in {(c["entity"], c["id"]) for c in r["alteracoes"]}


def test_weekly_summary_crosses_mood_with_tasks(agent, fake_llm):
    gym = agent.tasks.save({"titulo": "Academia", "hora": "05:00", "dias": [1, 2, 3, 4, 5], "criada_em": "2026-11-01T00:00:00"})
    agent.tasks.check(gym["id"], dt.date(2026, 11, 24), "nao_deu", "cansado")
    agent.checkins.save(2, "dormi tarde", "2026-11-24")
    seen = {}
    fake_llm.script = lambda system, history, message, tools: seen.setdefault("prompt", message) and "ok"
    agent.weekly_summary(dt.date(2026, 11, 23), force=True)
    assert "Humor por dia" in seen["prompt"] and "ter 2/5" in seen["prompt"] and "cruze com as tarefas" in seen["prompt"]
