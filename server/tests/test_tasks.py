"""Tarefas com cobrança (feito / não deu), lembretes que repetem, editar e apagar vários."""
from __future__ import annotations

import datetime as dt

import pytest
from fastapi.testclient import TestClient

from airon.reminders import next_due
from airon.server import create_app
from airon.tasks import TaskError, days_text, occurs_on, parse_days

AUTH = {"Authorization": "Bearer segredo"}
OLD = "2020-01-01T10:00:00.000Z"
NEW = "2099-01-01T10:00:00.000Z"
MON = dt.date(2026, 11, 23)  # uma segunda


def test_days_parsing_and_texts():
    assert parse_days("todos os dias") == list(range(7)) and days_text(list(range(7))) == "todo dia"
    assert parse_days("seg a sex") == [1, 2, 3, 4, 5] == parse_days("dias úteis") == parse_days("segunda-feira a sexta")
    assert parse_days("fim de semana") == [0, 6] and days_text([0, 6]) == "fim de semana"
    assert parse_days("seg, qua e sex") == [1, 3, 5] and days_text([1, 3, 5]) == "seg, qua, sex"
    assert parse_days("sex a seg") == [0, 1, 5, 6]  # passa pelo fim de semana
    assert parse_days([3, 1, 1]) == [1, 3] and parse_days("") is None and parse_days("não") is None
    with pytest.raises(TaskError):
        parse_days("quando der")
    with pytest.raises(TaskError):
        parse_days([9])


def test_task_day_checks_overdue_and_alerts(agent):
    tasks = agent.tasks
    gym = tasks.save({"titulo": "Academia", "hora": "5:00", "dias": "seg a sex", "criada_em": "2026-11-01T10:00:00"})
    study = tasks.save({"titulo": "Estudar alemão", "hora": "18:00", "data": MON.isoformat()})
    read = tasks.save({"titulo": "Ler 10 páginas", "dias": "todos os dias", "criada_em": "2026-11-01T10:00:00"})
    assert gym["quando_texto"] == "seg a sex às 05:00" and gym["repete"] and not study["repete"]
    assert occurs_on(gym, MON) and not occurs_on(gym, MON + dt.timedelta(days=5))  # sábado
    assert not occurs_on(study, MON + dt.timedelta(days=1))

    now = dt.datetime.combine(MON, dt.time(7, 30))
    day = tasks.day(MON, now)
    assert [t["titulo"] for t in day] == ["Academia", "Estudar alemão", "Ler 10 páginas"]  # sem hora vai no fim
    assert day[0]["atrasada"] and not day[1]["atrasada"] and not day[2]["atrasada"]  # sem hora: cobra às 20h

    # avisos: na hora (até 1 h depois) e a cobrança 2 h depois; cada um uma vez só
    assert [a["tipo"] for a in tasks.due_alerts(dt.datetime.combine(MON, dt.time(5, 10)))] == ["hora"]
    assert tasks.due_alerts(dt.datetime.combine(MON, dt.time(5, 20))) == []
    late = tasks.due_alerts(dt.datetime.combine(MON, dt.time(7, 5)))
    assert [(a["titulo"], a["tipo"]) for a in late] == [("Academia", "cobranca")]
    assert tasks.due_alerts(dt.datetime.combine(MON, dt.time(7, 6))) == []

    tasks.check(gym["id"], MON, "feito")
    tasks.check(study["id"], MON, "nao_deu", "reunião até tarde")
    day = tasks.day(MON, dt.datetime.combine(MON, dt.time(21, 0)))
    assert [t["status"] for t in day] == ["feito", "nao_deu", "pendente"] and day[1]["motivo"] == "reunião até tarde"
    assert [a["titulo"] for a in tasks.due_alerts(dt.datetime.combine(MON, dt.time(21, 0)))] == ["Ler 10 páginas"]  # marcadas não cobram

    # no dia seguinte: a de ontem sem resposta aparece para cobrar (na conversa e no resumo)
    tomorrow = dt.datetime.combine(MON + dt.timedelta(days=1), dt.time(6, 0))
    overdue = tasks.overdue(tomorrow)
    assert [(t["titulo"], t["dia"]) for t in overdue] == [("Ler 10 páginas", MON.isoformat()), ("Academia", tomorrow.date().isoformat())]
    block = tasks.prompt_block(tomorrow)
    assert "Tarefas de ontem sem resposta" in block and "Ler 10 páginas" in block and f"(id {gym['id']})" in block

    tasks.uncheck(gym["id"], MON)
    assert tasks.day(MON)[0]["status"] == "pendente"
    with pytest.raises(TaskError):
        tasks.check(gym["id"], MON, "talvez")


def test_task_edit_keeps_fields_and_switches_between_once_and_repeat(agent):
    t = agent.tasks.save({"titulo": "Correr", "hora": "06:00", "dias": "seg, qua, sex", "notas": "5 km"})
    t2 = agent.tasks.save({"id": t["id"], "hora": "06:30"})
    assert t2["dias"] == [1, 3, 5] and t2["notas"] == "5 km" and t2["hora"] == "06:30" and t2["criada_em"] == t["criada_em"]
    once = agent.tasks.save({"id": t["id"], "data": "2026-12-01"})
    assert once["dias"] is None and once["data"] == "2026-12-01"
    again = agent.tasks.save({"id": t["id"], "dias": "todos os dias"})
    assert again["dias"] == list(range(7)) and again["data"] is None
    paused = agent.tasks.save({"id": t["id"], "ativa": False})
    assert not occurs_on(paused, MON)
    note = (agent.vault.root / "Tarefas.md").read_text(encoding="utf-8")
    assert "Correr" in note and "(pausada)" in note


def test_tasks_api(agent):
    api = TestClient(create_app(agent, "segredo"))
    created = api.post("/tarefas", json={"titulo": "Academia", "hora": "05:00", "dias": [1, 2, 3, 4, 5]}, headers=AUTH).json()
    tid = created["id"]
    assert created["quando_texto"] == "seg a sex às 05:00"
    edited = api.put(f"/tarefas/{tid}", json={"titulo": "Academia", "hora": "05:30", "dias": [], "data": "2099-01-05"}, headers=AUTH).json()
    assert edited["data"] == "2099-01-05" and edited["dias"] is None
    r = api.post(f"/tarefas/{tid}/marcar", json={"status": "nao_deu", "motivo": "chuva", "dia": "2099-01-05"}, headers=AUTH)
    assert r.status_code == 200 and r.json()["status"] == "nao_deu"
    assert api.get("/tarefas/dia?dia=2099-01-05", headers=AUTH).json()[0]["motivo"] == "chuva"
    assert api.post(f"/tarefas/{tid}/marcar", json={"status": "talvez"}, headers=AUTH).status_code == 422
    assert api.delete(f"/tarefas/{tid}/marcar?dia=2099-01-05", headers=AUTH).status_code == 200
    assert api.get("/tarefas/dia?dia=2099-01-05", headers=AUTH).json()[0]["status"] == "pendente"
    assert api.get("/tarefas/avisar", headers=AUTH).status_code == 200
    assert api.delete(f"/tarefas/{tid}", headers=AUTH).status_code == 200
    assert api.get("/tarefas", headers=AUTH).json() == []
    assert api.delete(f"/tarefas/{tid}", headers=AUTH).status_code == 404


def test_recurring_reminders_edit_and_bulk_delete(agent):
    rem = agent.reminders
    assert next_due(dt.datetime(2026, 11, 23, 5, 0), [1, 2, 3, 4, 5], dt.datetime(2026, 11, 27, 6, 0)) == dt.datetime(2026, 11, 30, 5, 0)
    past = (dt.datetime.now() - dt.timedelta(hours=1)).replace(second=0, microsecond=0)
    daily = rem.add("Beber água", past.isoformat(timespec="minutes"), "todos os dias")  # a hora passou: começa amanhã
    assert daily["repetir"] == list(range(7)) and "repete todo dia" in daily["quando_texto"]
    assert dt.datetime.fromisoformat(daily["quando"]) == past + dt.timedelta(days=1)
    # avisou: passa para a próxima vez em vez de acabar
    agent.db.execute("UPDATE reminders SET due_at = ? WHERE id = ?", (past.isoformat(timespec="minutes"), daily["id"]))
    claimed = rem.claim_due()
    assert [c["id"] for c in claimed] == [daily["id"]]
    after = rem.get(daily["id"])
    assert not after["avisado"] and not after["concluido"] and dt.datetime.fromisoformat(after["quando"]) > dt.datetime.now()
    # concluir num que repete = feito desta vez
    done = rem.complete(daily["id"])
    assert not done["concluido"] and dt.datetime.fromisoformat(done["quando"]) > dt.datetime.fromisoformat(after["quando"])
    # editar: muda a hora e deixa de repetir
    future = (dt.datetime.now() + dt.timedelta(days=2)).replace(hour=7, minute=0, second=0, microsecond=0)
    edited = rem.update(daily["id"], "Beber 2 copos de água", future.isoformat(timespec="minutes"), [])
    assert edited["texto"] == "Beber 2 copos de água" and edited["repetir"] is None and edited["quando"] == future.isoformat(timespec="minutes")
    other = rem.add("Ligar para a mãe", future.isoformat(timespec="minutes"))
    gone, missing = rem.delete_many([daily["id"], other["id"], "nao-existe"])
    assert {g["id"] for g in gone} == {daily["id"], other["id"]} and missing == ["nao-existe"] and rem.list() == []

    api = TestClient(create_app(agent, "segredo"))
    r = api.post("/lembretes", json={"texto": "Academia", "quando": future.isoformat(timespec="minutes"), "repetir": [1, 2, 3, 4, 5]}, headers=AUTH).json()
    assert r["repetir"] == [1, 2, 3, 4, 5]
    r2 = api.put(f"/lembretes/{r['id']}", json={"texto": "Academia cedo"}, headers=AUTH).json()
    assert r2["texto"] == "Academia cedo" and r2["repetir"] == [1, 2, 3, 4, 5]
    assert api.post("/lembretes/apagar", json={"ids": [r["id"]]}, headers=AUTH).json()["apagados"] == [r["id"]]


def test_tools_create_mark_edit_and_delete(agent, fake_llm):
    out = {}

    def script(system, history, message, tools):
        if message.startswith("cria"):
            out["c"] = tools["criar_tarefa"](titulo="Academia", hora="05:00", dias="seg a sex")
            out["l"] = tools["criar_lembrete"](texto="Tomar remédio", quando="2099-01-05T08:00", repetir="todos os dias")
        elif message.startswith("fiz"):
            tid = agent.tasks.list()[0]["id"]
            out["m"] = tools["marcar_tarefa"](id=tid, status="não deu", motivo="dormi demais", dia="2099-01-05")
            out["e"] = tools["editar_tarefa"](id=tid, hora="06:00", cobrar="nao")
            rid = agent.reminders.list()[0]["id"]
            out["er"] = tools["editar_lembrete"](id=rid, repetir="nao")
            out["ar"] = tools["apagar_lembretes"](ids=f"{rid}, xyz")
            out["at"] = tools["apagar_tarefas"](ids=tid)
        return "ok"

    fake_llm.script = script
    agent.chat("cria a tarefa da academia e o lembrete do remédio")
    assert "Tarefa criada: Academia — seg a sex às 05:00" in out["c"] and "repete todo dia" in out["l"]
    agent.chat("fiz nada hoje, não deu a academia")
    assert "não deu: dormi demais" in out["m"]
    assert "06:00" in out["e"] and "(sem cobrança)" in out["e"]
    assert "repete" not in out["er"] and "Apagados" in out["ar"] and "Não achei: xyz" in out["ar"]
    assert "Tarefas apagadas: Academia" in out["at"] and agent.tasks.list() == []
    # o prompt traz as tarefas de hoje para a IA poder cobrar
    agent.tasks.save({"titulo": "Ler", "dias": "todos os dias", "criada_em": "2026-01-01T00:00:00"})
    agent.chat("oi")
    assert "Tarefas de hoje:" in fake_llm.calls[-1]["system"] and "Ler" in fake_llm.calls[-1]["system"]


def test_tasks_and_checks_sync_both_ways(agent):
    api = TestClient(create_app(agent, "segredo"))

    def push(changes, since=0):
        r = api.post("/sync/v2", json={"device": "celular", "since": since, "changes": changes}, headers=AUTH)
        assert r.status_code == 200, r.text
        return r.json()

    task = {"id": "t1", "titulo": "Academia", "hora": "05:00", "dias": [1, 2, 3, 4, 5], "data": None, "notas": "", "cobrar": True,
            "ativa": True, "criada_em": "2026-11-01T10:00:00"}
    check = {"id": "t1|2026-11-23", "tarefa_id": "t1", "titulo": "Academia", "dia": "2026-11-23", "status": "feito", "motivo": "", "em": "2026-11-23T06:10:00"}
    reminder = {"id": "r1", "texto": "Água", "quando": "2099-01-05T08:00", "criado_em": "2026-11-23T10:00:00", "avisado_em": None,
                "concluido_em": None, "repetir": [0, 6]}
    push([
        {"entity": "task", "id": "t1", "op": "upsert", "at": NEW, "data": task},
        {"entity": "task_check", "id": "t1|2026-11-23", "op": "upsert", "at": NEW, "data": check},
        {"entity": "reminder", "id": "r1", "op": "upsert", "at": NEW, "data": reminder},
    ])
    assert agent.tasks.get("t1")["dias"] == [1, 2, 3, 4, 5]
    assert agent.tasks.day(MON)[0]["status"] == "feito"
    assert agent.reminders.get("r1")["repetir"] == [0, 6]
    # do PC para o celular
    agent.tasks.check("t1", "2026-11-24", "nao_deu", "chuva")
    agent.tasks.save({"id": "t1", "hora": "05:30"})
    changes = {(c["entity"], c["id"]): c for c in push([], 0)["alteracoes"]}
    assert changes[("task", "t1")]["data"]["hora"] == "05:30"
    assert changes[("task_check", "t1|2026-11-24")]["data"]["motivo"] == "chuva"
    assert ("task_check", "t1|2026-11-23") not in changes  # veio do celular: não volta
    # desmarcar e apagar vão como exclusão
    push([{"entity": "task_check", "id": "t1|2026-11-24", "op": "delete", "at": NEW},
          {"entity": "task", "id": "t1", "op": "delete", "at": NEW}])
    assert agent.tasks.get_check("t1|2026-11-24") is None and agent.tasks.list() == []


def test_stale_reminders_do_not_fire_all_at_once(agent):
    rem = agent.reminders
    fresh = rem.add("Agora", (dt.datetime.now() + dt.timedelta(minutes=1)).isoformat(timespec="minutes"))
    old = rem.add("Velho", (dt.datetime.now() + dt.timedelta(minutes=1)).isoformat(timespec="minutes"))
    agent.db.execute("UPDATE reminders SET due_at = ? WHERE id = ?", ((dt.datetime.now() - dt.timedelta(minutes=10)).isoformat(timespec="minutes"), fresh["id"]))
    agent.db.execute("UPDATE reminders SET due_at = ? WHERE id = ?", ((dt.datetime.now() - dt.timedelta(days=3)).isoformat(timespec="minutes"), old["id"]))
    assert [r["texto"] for r in rem.claim_due()] == ["Agora"]  # o de 3 dias atrás não toca
    assert rem.claim_due() == []  # e não fica para depois
    assert rem.get(old["id"])["atrasado"] and not rem.get(old["id"])["concluido"]  # continua na lista, como atrasado


def test_task_created_late_does_not_count_today(agent):
    late = {"titulo": "Inglês", "hora": "21:00", "dias": list(range(7)), "ativa": True, "criada_em": f"{MON.isoformat()}T23:30:00"}
    assert not occurs_on(late, MON) and occurs_on(late, MON + dt.timedelta(days=1))
    early = {**late, "criada_em": f"{MON.isoformat()}T10:00:00"}
    assert occurs_on(early, MON)


def test_streak_week_snooze_and_weekly_note(agent, fake_llm):
    tasks = agent.tasks
    gym = tasks.save({"titulo": "Academia", "hora": "05:00", "dias": [1, 2, 3, 4, 5], "criada_em": "2026-11-01T00:00:00"})
    sun = dt.date(2026, 11, 29)  # domingo
    for d, st in [(23, "feito"), (24, "nao_deu"), (25, "feito"), (26, "feito"), (27, "feito")]:
        tasks.check(gym["id"], dt.date(2026, 11, d), st, "chuva" if st == "nao_deu" else "")
    now = dt.datetime.combine(sun, dt.time(20, 0))
    week = tasks.week(dt.date(2026, 11, 23), now)
    item = week["tarefas"][0]
    assert (item["vezes"], item["feitas"], item["nao_deu"], item["motivos"], item["sequencia"]) == (5, 4, 1, ["chuva"], 3)
    assert week["percentual"] == 80 and "4/5" in tasks.week_text(week) and "sequência de 3" in tasks.week_text(week)
    # segunda: a de hoje ainda no prazo não quebra a sequência
    mon = dt.datetime(2026, 11, 30, 5, 30)
    assert [t["sequencia"] for t in tasks.day(mon.date(), mon)] == [3]

    # adiar: o aviso some e volta 30 min depois
    t0 = dt.datetime(2026, 11, 30, 5, 5)
    assert [a["tipo"] for a in tasks.due_alerts(t0)] == ["hora"]
    tasks.snooze(gym["id"], "2026-11-30", 30, now=t0)
    assert tasks.due_alerts(t0 + dt.timedelta(minutes=10)) == []
    assert [a["tipo"] for a in tasks.due_alerts(t0 + dt.timedelta(minutes=31))] == ["cobranca"]
    assert tasks.due_alerts(t0 + dt.timedelta(minutes=32)) == []

    fake_llm.script = lambda *a: "Semana boa! A academia de terça é a que mais falha (chuva)."
    out = agent.weekly_summary(dt.date(2026, 11, 23))
    assert out["feitas"] == 4 and "terça" in out["comentario"]
    note = (agent.vault.root / "Tarefas" / "Semana de 23-11 a 29-11.md").read_text(encoding="utf-8")
    assert "4 de 5 feitas" in note and "chuva" in note
    assert agent.weekly_summary(dt.date(2026, 11, 23)) is None  # uma vez por semana

    api = TestClient(create_app(agent, "segredo"))
    assert api.get("/tarefas/semana?inicio=2026-11-23", headers=AUTH).json()["vezes"] == 5
    assert "volta_em" in api.post(f"/tarefas/{gym['id']}/adiar", headers=AUTH).json()
