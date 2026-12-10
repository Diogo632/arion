"""Painel de saúde (/saude), backup pelo app (/backup) e modelo/tempo em cada resposta."""
from __future__ import annotations

import time
from types import SimpleNamespace

from fastapi.testclient import TestClient

from airon.backup import Backup
from airon.health import Health
from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


def test_health_counts_todays_replies_and_shows_times(agent):
    api = TestClient(create_app(agent, "segredo"))
    api.post("/chat", json={"message": "oi"}, headers=AUTH)
    api.post("/chat", json={"message": "Pesquise as notícias de hoje"}, headers=AUTH)
    body = api.get("/saude", headers=AUTH).json()
    assert body["hoje"]["respostas"] == 2 and body["hoje"]["simples"] == 1
    assert body["hoje"]["tempo_medio"] is not None
    assert body["backup"]["ativo"] is False and body["app_web"]["app_web"] is False
    assert api.get("/saude").status_code == 401


def test_model_states_resting_gemini_and_groq_quota(agent):
    agent.cfg.models = ["gemini-a", "groq:openai/gpt-oss-120b"]
    agent.cfg.simple_models = ["groq:openai/gpt-oss-120b", "gemini-b"]
    gemini = SimpleNamespace(_resting={"gemini-a": time.time() + 3600})
    groq = SimpleNamespace(limits_seen={"openai/gpt-oss-120b": {"remaining-requests": "987", "limit-requests": "1000"}})
    models = {m["nome"]: m for m in Health(agent, SimpleNamespace(gemini=gemini, groq=groq)).snapshot()["modelos"]}
    assert models["gemini-a"]["estado"] == "sem cota" and models["gemini-a"]["volta_em"] > time.time()
    assert models["gemini-b"]["estado"] == "pronto"
    assert models["openai/gpt-oss-120b"]["pedidos_restantes"] == "987/1000"
    no_groq = {m["nome"]: m for m in Health(agent, SimpleNamespace(gemini=gemini, groq=None)).snapshot()["modelos"]}
    assert no_groq["openai/gpt-oss-120b"]["estado"] == "desligado"


def test_backup_now_from_the_app(agent, tmp_path):
    backup = Backup(agent.cfg.data_dir, tmp_path / "bkp")
    api = TestClient(create_app(agent, "segredo", backup=backup))
    done = api.post("/backup", headers=AUTH).json()
    assert done["arquivo"].startswith("airon-") and done["copias"] == 1
    assert api.get("/saude", headers=AUTH).json()["backup"]["arquivo"] == done["arquivo"]
    assert TestClient(create_app(agent, "segredo")).post("/backup", headers=AUTH).status_code == 503


def test_each_reply_carries_model_and_time(agent):
    api = TestClient(create_app(agent, "segredo"))
    out = api.post("/chat", json={"message": "oi"}, headers=AUTH).json()
    assert out["model"] == "modelo-falso" and out["seconds"] is not None
    history = agent.conversation(out["conversation_id"])
    assert history[-1]["model"] == "modelo-falso" and history[-1]["seconds"] is not None


def test_log_stats_reads_answers_failures_and_fallbacks(tmp_path):
    import datetime as dt

    from airon.health import log_stats

    log = tmp_path / "airon.log"
    log.write_text(
        "2026-11-27 19:38:04,817 INFO airon.agent: Resposta: groq:openai/gpt-oss-120b em 2.0s (primeiro texto 1.5s), rota simples, ferramentas -\n"
        "2026-11-27 19:40:04,817 INFO airon.agent: Resposta: gemini-3.5-flash-lite em 32.0s (primeiro texto -), rota normal, ferramentas pesquisar_web\n"
        "2026-11-27 19:41:00,000 WARNING airon.llm: Modelo gemini-3.6-flash indisponível (504 DEADLINE_EXCEEDED: Deadline expired.); tentando o próximo\n"
        "2026-11-27 19:42:00,000 WARNING airon.llm: Modelo gemini-3.6-flash indisponível (cota gratuita esgotada (429)); tentando o próximo\n"
        "2026-11-27 19:42:00,001 WARNING airon.llm: Modelo gemini-3.6-flash sem cota; volto a usar em 28/11 10:00\n"
        "2026-11-27 19:43:00,000 INFO airon.router: Resposta pelo modelo reserva groq:openai/gpt-oss-120b\n"
        "2026-11-10 10:00:00,000 INFO airon.agent: Resposta: velho em 9.0s (primeiro texto 1.0s), rota simples, ferramentas -\n",
        encoding="utf-8",
    )
    s = log_stats(tmp_path, now=dt.datetime(2026, 11, 28, 12, 0))
    assert s["respostas"] == 2 and s["tempo_medio"] == 17.0 and s["primeiro_texto_medio"] == 1.5 and s["reserva"] == 1
    flash = next(m for m in s["modelos"] if m["modelo"] == "gemini-3.6-flash")
    assert flash["falhas"] == 2 and flash["tipos"] == {"demorou (504)": 1, "sem cota": 1}
    assert s["ultimas_falhas"][0]["tipo"] == "sem cota"
    assert log_stats(tmp_path / "nao-existe") is None
