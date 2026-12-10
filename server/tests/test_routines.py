"""Rotinas: tarefas em horários marcados, feitas pelo PC (ou pelo celular, se o PC estiver desligado), com o
resultado no histórico, numa nota do Obsidian e no resumo do dia."""
from __future__ import annotations

import datetime as dt
import time

import pytest
from fastapi.testclient import TestClient

from airon.routines import RoutineError, clean_agenda, describe, last_slot, next_slot, run_id, slots_on
from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}
SAT = dt.date(2026, 11, 21)  # um sábado
MON = dt.date(2026, 11, 23)  # uma segunda


def at(day: dt.date, hm: str) -> dt.datetime:
    h, m = hm.split(":")
    return dt.datetime.combine(day, dt.time(int(h), int(m)))


def test_agenda_days_interval_and_texts():
    daily = clean_agenda({"tipo": "dias", "hora": "16:00"})
    assert daily == {"tipo": "dias", "hora": "16:00", "dias": [0, 1, 2, 3, 4, 5, 6]} and describe(daily) == "todo dia às 16:00"
    weekdays = clean_agenda({"tipo": "dias", "hora": "8:05", "dias": [1, 2, 3, 4, 5]})
    assert weekdays["hora"] == "08:05" and describe(weekdays) == "de segunda a sexta às 08:05"
    assert slots_on(weekdays, SAT) == [] and slots_on(weekdays, MON) == [at(MON, "08:05")]
    every = clean_agenda({"tipo": "intervalo", "hora": "08:00", "horas": 6})
    assert slots_on(every, MON) == [at(MON, "08:00"), at(MON, "14:00"), at(MON, "20:00")]
    assert describe(every) == "todo dia, a cada 6 h a partir das 08:00"
    assert last_slot(every, at(MON, "15:30")) == at(MON, "14:00") and last_slot(every, at(MON, "07:59")) is None
    assert next_slot(weekdays, at(SAT, "10:00")) == at(MON, "08:05")  # pula o fim de semana
    for bad in ({"hora": "25:00"}, {"hora": "16:00", "dias": []}, {"tipo": "intervalo", "hora": "08:00", "horas": 0}):
        with pytest.raises(RoutineError):
            clean_agenda(bad)


def test_create_edit_list_and_delete_by_api(agent):
    api = TestClient(create_app(agent, "segredo"))
    body = {"nome": "Preço do notebook", "instrucoes": "Veja o preço do notebook X no site Y.", "agenda": {"tipo": "dias", "hora": "16:00"}}
    created = api.post("/rotinas", json=body, headers=AUTH).json()
    assert created["agenda_texto"] == "todo dia às 16:00" and created["ativa"] and created["proxima"]
    rid = created["id"]
    edited = api.put(f"/rotinas/{rid}", json={**body, "ativa": False, "agenda": {"tipo": "dias", "hora": "09:30", "dias": [1]}}, headers=AUTH).json()
    assert edited["agenda_texto"] == "seg às 09:30" and edited["proxima"] is None  # desligada: sem próximo horário
    assert [r["id"] for r in api.get("/rotinas", headers=AUTH).json()] == [rid]
    bad = api.post("/rotinas", json={**body, "agenda": {"hora": "99:00"}}, headers=AUTH)
    assert bad.status_code == 422 and "Horário" in bad.json()["detail"]
    assert api.delete(f"/rotinas/{rid}", headers=AUTH).status_code == 200
    assert api.get("/rotinas", headers=AUTH).json() == []
    assert api.delete(f"/rotinas/{rid}", headers=AUTH).status_code == 404


def test_run_writes_history_note_and_compares_with_last_time(agent, fake_llm, cfg):
    routine = agent.routines.save(
        {"nome": "Preço do notebook", "instrucoes": "Veja o preço do notebook X.", "agenda": {"tipo": "dias", "hora": "16:00"}}
    )
    prompts = []

    def script(system, history, message, tools):
        prompts.append(message)
        return "Hoje: R$ 3.990 (ontem R$ 4.200)." if "Resultado da última vez" in message else "Hoje: R$ 4.200."

    fake_llm.script = script
    first = agent.routine_runner.run(routine, "2026-11-21T16:00")
    assert first["status"] == "ok" and first["resultado"] == "Hoje: R$ 4.200." and first["executor"] == "pc"
    assert agent.routine_runner.run(routine, "2026-11-21T16:00") is None  # o mesmo horário nunca roda duas vezes
    second = agent.routine_runner.run(routine, "2026-11-22T16:00")
    assert "Resultado da última vez" in prompts[-1] and "R$ 4.200" in prompts[-1]
    assert second["resultado"].startswith("Hoje: R$ 3.990")
    note = (cfg.vault / "Rotinas" / "Preço do notebook.md").read_text(encoding="utf-8")
    assert note.index("R$ 3.990") < note.index("Hoje: R$ 4.200.")  # a mais nova no topo
    assert "Veja o preço do notebook X." in note
    history = agent.routines.runs(routine["id"])
    assert [r["id"] for r in history] == [run_id(routine["id"], "2026-11-22T16:00"), run_id(routine["id"], "2026-11-21T16:00")]


def test_due_only_inside_the_window_and_once(agent, fake_llm):
    routine = agent.routines.save({"nome": "R", "instrucoes": "Faça algo útil.", "agenda": {"tipo": "dias", "hora": "16:00"}})
    off = agent.routines.save({"nome": "Off", "instrucoes": "Faça algo útil.", "agenda": {"tipo": "dias", "hora": "16:00"}, "ativa": False})
    assert agent.routines.due(at(MON, "15:59")) == []
    due = agent.routines.due(at(MON, "16:04"))
    assert [(r["id"], s) for r, s in due] == [(routine["id"], at(MON, "16:00"))]  # a desligada não entra
    assert agent.routines.due(at(MON, "16:30")) == []  # passou a janela: quem cobre é o celular
    fake_llm.script = lambda s, h, m, tools: "feito"
    agent.routine_runner.run(routine, "2026-11-23T16:00")
    assert agent.routines.due(at(MON, "16:05")) == [] and off["id"]


def test_run_now_and_runs_endpoints(agent, fake_llm):
    fake_llm.script = lambda s, h, m, tools: "Resultado de agora."
    api = TestClient(create_app(agent, "segredo"))
    rid = api.post(
        "/rotinas", json={"nome": "Agora", "instrucoes": "Faça já.", "agenda": {"tipo": "dias", "hora": "06:00"}}, headers=AUTH
    ).json()["id"]
    before = dt.datetime.now().isoformat(timespec="seconds")
    time.sleep(1.1)
    assert "slot" in api.post(f"/rotinas/{rid}/rodar", headers=AUTH).json()
    for _ in range(50):
        if api.get(f"/rotinas/{rid}/execucoes", headers=AUTH).json():
            break
        time.sleep(0.1)
    runs = api.get(f"/rotinas/{rid}/execucoes", headers=AUTH).json()
    assert runs[0]["resultado"] == "Resultado de agora."
    assert [r["id"] for r in api.get(f"/rotinas/execucoes?desde={before}", headers=AUTH).json()] == [runs[0]["id"]]
    assert api.get("/rotinas/hoje", headers=AUTH).json()[0]["rotina_nome"] == "Agora"
    assert api.get("/rotinas/lista-que-nao-existe/execucoes", headers=AUTH).json() == []


def test_routines_and_phone_runs_sync_both_ways(agent, cfg):
    api = TestClient(create_app(agent, "segredo"))
    now = "2099-01-01T10:00:00.000Z"
    routine = {"id": "rot1", "nome": "Do celular", "instrucoes": "Veja o clima.", "agenda": {"tipo": "dias", "hora": "07:00"}, "ativa": True}
    run = {
        "id": "rot1|2026-11-21T07:00", "rotina_id": "rot1", "rotina_nome": "Do celular", "instrucoes": "Veja o clima.",
        "slot": "2026-11-21T07:00", "executor": "celular", "status": "ok", "inicio": "2026-11-21T07:12:00",
        "fim": "2026-11-21T07:13:00", "resultado": "Sol e 28 °C.", "fontes": [], "telas": [],
    }
    r = api.post("/sync/v2", json={"device": "celular", "since": 0, "changes": [
        {"entity": "routine", "id": "rot1", "op": "upsert", "at": now, "data": routine},
        {"entity": "routine_run", "id": run["id"], "op": "upsert", "at": now, "data": run},
    ]}, headers=AUTH).json()
    assert r["aplicadas"] == 2
    assert agent.routines.get("rot1")["nome"] == "Do celular"
    assert agent.routines.runs("rot1")[0]["executor"] == "celular"
    assert "📱 celular" in (cfg.vault / "Rotinas" / "Do celular.md").read_text(encoding="utf-8")
    # rotina criada no PC vai para o celular
    agent.routines.save({"nome": "Do PC", "instrucoes": "Veja as notícias.", "agenda": {"tipo": "dias", "hora": "18:00"}})
    out = api.post("/sync/v2", json={"device": "celular", "since": r["cursor"], "changes": []}, headers=AUTH).json()["alteracoes"]
    assert any(c["entity"] == "routine" and c["data"]["nome"] == "Do PC" for c in out)
    assert not any(c["entity"] == "routine" and c["id"] == "rot1" for c in out)  # sem eco
