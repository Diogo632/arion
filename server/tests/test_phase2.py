"""Fase 2: personalidade, lembretes, clima, esquecer/corrigir memórias e resumo do dia."""
from __future__ import annotations

import datetime as dt

import pytest
from fastapi.testclient import TestClient

from airon import agent as agent_module
from airon.reminders import ReminderError, parse_when
from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


def future(minutes=60):
    return (dt.datetime.now() + dt.timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M")


class FakeWeather:
    def __init__(self):
        self.calls = []

    def forecast(self, city, days=2):
        self.calls.append((city, days))
        return f"{city} — agora: 24 °C, céu limpo."


# ---------------- personalidade ----------------
def test_profile_goes_into_the_instructions(agent, fake_llm):
    api = TestClient(create_app(agent, "segredo"))
    assert api.get("/perfil", headers=AUTH).json()["tom"] == "amigavel"
    saved = api.put(
        "/perfil",
        json={"como_chamar": "Di", "tom": "direto", "tamanho": "curta", "cidade": "Curitiba", "instrucoes": "Me chame de chefe."},
        headers=AUTH,
    ).json()
    assert saved["tom"] == "direto" and saved["cidade"] == "Curitiba"
    agent.chat("oi")
    system = fake_llm.calls[-1]["system"]
    assert "assistente pessoal de IA de Di" in system and "direto e objetivo" in system
    assert "no máximo 2 ou 3 frases" in system and "Me chame de chefe." in system and "Curitiba" in system
    assert api.put("/perfil", json={"tom": "inventado"}, headers=AUTH).json()["tom"] == "amigavel"


def test_default_tone_is_patient(agent, fake_llm):
    agent.chat("A.RION.")
    assert "nunca de forma ríspida" in fake_llm.calls[-1]["system"]


# ---------------- lembretes ----------------
def test_parse_when_formats():
    now = dt.datetime(2026, 11, 21, 10, 0)
    assert parse_when("2026-11-27T09:00", now) == dt.datetime(2026, 11, 27, 9, 0)
    assert parse_when("27/11/2026 18:30", now) == dt.datetime(2026, 11, 27, 18, 30)
    assert parse_when("2026-11-27", now) == dt.datetime(2026, 11, 27, 9, 0)
    with pytest.raises(ReminderError):
        parse_when("sexta que vem", now)


def test_reminder_lifecycle_and_obsidian_note(agent):
    r = agent.reminders.add("Pagar a luz", future(120))
    assert agent.reminders.list()[0]["texto"] == "Pagar a luz"
    note = (agent.vault.root / "Lembretes.md").read_text(encoding="utf-8")
    assert "- [ ] Pagar a luz" in note
    with pytest.raises(ReminderError):
        agent.reminders.add("Passado", "2020-01-01T10:00")
    agent.reminders.complete(r["id"])
    assert agent.reminders.list() == [] and "- [x] Pagar a luz" in (agent.vault.root / "Lembretes.md").read_text(encoding="utf-8")


def test_due_reminders_are_announced_once(agent):
    api = TestClient(create_app(agent, "segredo"))
    agent.reminders.add("Agora mesmo", (dt.datetime.now() - dt.timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M"))
    agent.reminders.add("Mais tarde", future(180))
    due = api.get("/lembretes/avisar", headers=AUTH).json()
    assert [d["texto"] for d in due] == ["Agora mesmo"]
    assert api.get("/lembretes/avisar", headers=AUTH).json() == []  # outro aparelho não avisa de novo


def test_reminder_endpoints(agent):
    api = TestClient(create_app(agent, "segredo"))
    created = api.post("/lembretes", json={"texto": "Ligar pro dentista", "quando": future(90)}, headers=AUTH).json()
    assert created["texto"] == "Ligar pro dentista" and "às" in created["quando_texto"]
    assert api.post("/lembretes", json={"texto": "x", "quando": "ontem de manhã"}, headers=AUTH).status_code == 422
    assert len(api.get("/lembretes", headers=AUTH).json()) == 1
    api.post(f"/lembretes/{created['id']}/concluir", headers=AUTH)
    assert api.get("/lembretes", headers=AUTH).json() == [] and len(api.get("/lembretes?todos=true", headers=AUTH).json()) == 1
    assert api.delete(f"/lembretes/{created['id']}", headers=AUTH).json() == {"status": "ok"}
    assert api.delete("/lembretes/naoexiste", headers=AUTH).status_code == 404


def test_model_creates_and_lists_reminders_with_tools(agent, fake_llm):
    when = future(30)

    def script(system, history, message, tools):
        out = tools["criar_lembrete"]("Tirar a roupa da máquina", when)
        return out + " | " + tools["listar_lembretes"]()

    fake_llm.script = script
    result = agent.chat("me lembra daqui a meia hora de tirar a roupa da máquina")
    assert "Lembrete criado" in result.reply and "Tirar a roupa da máquina" in result.reply
    assert "formato para lembretes" in fake_llm.calls[-1]["system"]


# ---------------- clima ----------------
def test_weather_tool_uses_profile_city(agent, fake_llm):
    agent.weather = FakeWeather()
    fake_llm.script = lambda s, h, m, tools: tools["ver_clima"]()
    assert "Não sei a cidade" in agent.chat("vai chover?").reply
    agent.profile.update({"cidade": "Porto Alegre"})
    assert "Porto Alegre — agora: 24 °C" in agent.chat("vai chover?").reply
    fake_llm.script = lambda s, h, m, tools: tools["ver_clima"]("Gramado", 3)
    agent.chat("e em Gramado?")
    assert agent.weather.calls[-1] == ("Gramado", 3)


# ---------------- esquecer e corrigir ----------------
def test_forget_and_correct_memories_by_chat(agent, fake_llm):
    item = agent.memory_create("Time", "O usuário torce pro Grêmio.", "preferencia")
    assert f"(arquivo: {item['id']})" in "\n".join(h.line() for h in agent.memory.search("time do usuário"))
    fake_llm.script = lambda s, h, m, tools: tools["corrigir_memoria"](item["id"], "O usuário torce pro Inter.")
    assert "corrigida" in agent.chat("não, meu time é o Inter").reply
    assert agent.memories_list()[0]["text"].startswith("O usuário torce pro Inter")
    fake_llm.script = lambda s, h, m, tools: tools["apagar_memoria"](item["id"])
    assert "apagada" in agent.chat("esquece meu time").reply
    assert agent.memories_list() == []
    fake_llm.script = lambda s, h, m, tools: tools["apagar_memoria"]("nao-existe.md")
    assert "Não achei" in agent.chat("esquece isso").reply


# ---------------- resumo do dia ----------------
def test_daily_briefing_is_cached_for_the_day(agent, fake_llm, monkeypatch):
    agent.weather = FakeWeather()
    agent.profile.update({"cidade": "Curitiba", "como_chamar": "Alex"})
    agent.reminders.add("Reunião", (dt.datetime.now() + dt.timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M"))
    monkeypatch.setattr(agent_module, "search_web", lambda q, max_results=6: [{"title": "Notícia A", "snippet": "algo", "url": "u"}])
    fake_llm.script = lambda s, h, m, tools: "Bom dia, Alex! " + ("Curitiba" if "Curitiba" in m else "") + (" Reunião" if "Reunião" in m else "")
    api = TestClient(create_app(agent, "segredo"))
    first = api.get("/resumo-do-dia", headers=AUTH).json()
    assert "Curitiba" in first["texto"] and "Reunião" in first["texto"] and first["data"] == dt.date.today().isoformat()
    calls = len(fake_llm.calls)
    api.get("/resumo-do-dia", headers=AUTH)
    assert len(fake_llm.calls) == calls  # veio do cache
    api.get("/resumo-do-dia?atualizar=true", headers=AUTH)
    assert len(fake_llm.calls) == calls + 1


def test_briefing_has_no_news_and_news_come_on_request(agent, fake_llm, monkeypatch):
    searched: list[str] = []

    def search(q, max_results=6):
        searched.append(q)
        return [{"title": "Notícia A", "snippet": "algo importante", "url": "https://exemplo.com/a"}]

    monkeypatch.setattr(agent_module, "search_web", search)
    monkeypatch.setattr(agent_module, "top_news", lambda n=10: (_ for _ in ()).throw(OSError("sem rede")))  # feed fora: usa a pesquisa
    fake_llm.script = lambda s, h, m, tools: ("• Notícia A, algo importante." if "Notícia A" in m else "Bom dia!")
    api = TestClient(create_app(agent, "segredo"))
    briefing = api.get("/resumo-do-dia", headers=AUTH).json()
    assert briefing["texto"] == "Bom dia!" and searched == []  # o resumo não busca notícias
    news = api.get("/noticias-de-hoje", headers=AUTH).json()
    assert "Notícia A" in news["texto"] and news["fontes"][0]["url"] == "https://exemplo.com/a"
    calls = len(fake_llm.calls)
    api.get("/noticias-de-hoje", headers=AUTH)
    assert len(fake_llm.calls) == calls  # cache do dia
    monkeypatch.setattr(agent_module, "search_web", lambda q, max_results=6: [])
    response = api.get("/noticias-de-hoje?atualizar=true", headers=AUTH)
    assert response.status_code == 503 and "notícias" in response.json()["detail"]


def test_news_prefer_the_news_feed(agent, fake_llm, monkeypatch):
    monkeypatch.setattr(agent_module, "top_news", lambda n=10: [{"title": "Manchete do feed", "url": "https://news.google.com/x", "snippet": "O GLOBO"}])
    monkeypatch.setattr(agent_module, "search_web", lambda q, max_results=6: (_ for _ in ()).throw(AssertionError("não devia pesquisar")))
    fake_llm.script = lambda s, h, m, tools: "• " + ("Manchete do feed" if "Manchete do feed (O GLOBO)" in m else "?")
    news = TestClient(create_app(agent, "segredo")).get("/noticias-de-hoje", headers=AUTH).json()
    assert news["texto"] == "• Manchete do feed" and news["fontes"][0]["url"] == "https://news.google.com/x"
