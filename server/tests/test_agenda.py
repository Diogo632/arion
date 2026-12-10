"""Agenda do Google (só leitura, iCal): leitura com repetições, configuração, avisos, prompt e sincronização."""
from __future__ import annotations

import datetime as dt
from types import SimpleNamespace

from fastapi.testclient import TestClient

from airon.calendar_ics import Agenda, parse_ics
from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}
NOW = dt.datetime.now().replace(second=0, microsecond=0)
D = NOW.date()


def ics() -> str:
    day = D.strftime("%Y%m%d")
    tomorrow = (D + dt.timedelta(days=1)).strftime("%Y%m%d")
    soon = (NOW + dt.timedelta(minutes=10)).strftime("%H%M00")
    soon_end = (NOW + dt.timedelta(minutes=70)).strftime("%H%M00")
    return f"""BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Teste//PT
BEGIN:VEVENT
UID:reuniao@teste
DTSTART:{day}T{soon}
DTEND:{day}T{soon_end}
SUMMARY:Reunião com o cliente
LOCATION:Google Meet
END:VEVENT
BEGIN:VEVENT
UID:aula@teste
DTSTART:{day}T190000
DTEND:{day}T200000
RRULE:FREQ=DAILY;COUNT=5
SUMMARY:Aula da faculdade
END:VEVENT
BEGIN:VEVENT
UID:feriado@teste
DTSTART;VALUE=DATE:{tomorrow}
DTEND;VALUE=DATE:{(D + dt.timedelta(days=2)).strftime('%Y%m%d')}
SUMMARY:Aniversário da mãe
END:VEVENT
END:VCALENDAR
"""


class FakeHttp:
    calls = 0

    def get(self, url):
        FakeHttp.calls += 1
        return SimpleNamespace(content=ics().encode(), raise_for_status=lambda: None)


def test_parse_expands_recurring_and_all_day():
    events = parse_ics(ics(), NOW - dt.timedelta(days=1), NOW + dt.timedelta(days=14))
    titles = [e["titulo"] for e in events]
    assert titles.count("Aula da faculdade") == 5 and "Reunião com o cliente" in titles
    bday = next(e for e in events if e["titulo"] == "Aniversário da mãe")
    assert bday["dia_todo"] and bday["inicio"][:10] == (D + dt.timedelta(days=1)).isoformat()


def test_config_prompt_alerts_api_tool_and_sync(agent, fake_llm, tmp_path):
    agent.agenda = Agenda(agent.db, tmp_path / "agenda.json", FakeHttp())
    api = TestClient(create_app(agent, "segredo"))
    assert api.get("/agenda/config", headers=AUTH).json()["configurada"] is False
    assert api.put("/agenda/config", json={"url": "http://inseguro.com/x.ics"}, headers=AUTH).status_code == 422
    pub = api.put("/agenda/config", json={"url": "https://calendar.google.com/calendar/ical/x%40gmail.com/public/basic.ics"}, headers=AUTH)
    assert pub.status_code == 422 and "PÚBLICO" in pub.json()["detail"]
    st = api.put("/agenda/config", json={"url": "https://calendar.google.com/calendar/ical/x%40gmail.com/private-abc/basic.ics"}, headers=AUTH).json()
    assert st["configurada"] and st["eventos"] >= 6
    assert "private-abc" not in str(api.get("/agenda/config", headers=AUTH).json())  # o endereço secreto não volta

    block = agent.agenda.prompt_block(NOW)
    assert "Reunião com o cliente (Google Meet)" in block and "Amanhã:" in block and "Aniversário da mãe" in block
    alerts = api.get("/agenda/avisar", headers=AUTH).json()
    assert [a["titulo"] for a in alerts] == ["Reunião com o cliente"]
    assert api.get("/agenda/avisar", headers=AUTH).json() == []  # avisa uma vez

    out = {}

    def script(system, history, message, tools):
        out["system"] = system
        out["r"] = tools["ver_agenda"](dias=3)
        return "ok"

    fake_llm.script = script
    agent.chat("o que tenho na agenda?")
    assert "Agenda do Google de hoje" in out["system"] and "Aula da faculdade" in out["r"] and "só leitura" in out["r"]

    changes = api.post("/sync/v2", json={"device": "celular", "since": 0, "changes": []}, headers=AUTH).json()["alteracoes"]
    agenda = next(c for c in changes if c["entity"] == "agenda")
    assert agenda["id"] == "proximos" and len(agenda["data"]["eventos"]) >= 6

    calls = FakeHttp.calls
    agent.agenda.refresh()  # menos de 30 min: não baixa de novo
    assert FakeHttp.calls == calls
    api.delete("/agenda/config", headers=AUTH)
    assert agent.agenda.prompt_block(NOW) == ""
