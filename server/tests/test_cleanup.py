"""Faxina noturna do histórico: trocas repetidas/desatualizadas fora da busca, resumo de conversas antigas,
vetores que sobraram e compactação do banco. Nada do histórico é apagado."""
from __future__ import annotations

import json

from fastapi.testclient import TestClient

from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


def script_for(decision: str = "repetida", calls: list | None = None):
    def script(system, history, message, tools):
        if calls is not None:
            calls.append(message)
        if "Trocas:" in message:
            return json.dumps({"decisoes": [{"n": 1, "acao": decision}]})
        if "Resuma esta conversa" in message:
            return "O usuário planejou uma viagem para Gramado em julho, com orçamento de R$ 3 mil."
        if "Memórias (da mais antiga" in message:
            return json.dumps({"acao": "manter"})
        if "Sobre mim" in message:
            return "## Resumo\nAlex."
        return f"eco: {message}"

    return script


def test_repeated_exchanges_leave_search_but_stay_in_history(agent, fake_llm):
    old = agent.chat("qual a senha do wifi da casa da praia?")
    new = agent.chat("qual a senha do wifi da casa da praia?")
    agent.memory.index_pending()
    fake_llm.script = script_for("repetida")
    report = agent.housekeeper.run()
    hidden = report["faxina"]["escondidas"]
    assert len(hidden) == 1 and hidden[0]["motivo"] == "repetida" and "wifi" in hidden[0]["pergunta"]
    refs = {h.chunk.ref for h in agent.memory.search("senha do wifi da casa da praia", sources={"conversa"})}
    assert refs == {new.conversation_id}  # só a mais recente aparece na busca
    assert len(agent.conversation(old.conversation_id)) == 2  # o histórico continua inteiro


def test_different_exchanges_are_kept_and_not_asked_again(agent, fake_llm):
    agent.chat("qual a senha do wifi da casa da praia?")
    agent.chat("qual a senha do wifi da casa da praia?")
    agent.memory.index_pending()
    calls: list = []
    fake_llm.script = script_for("manter", calls)
    assert agent.housekeeper.run()["faxina"]["escondidas"] == []
    asked = sum("Trocas:" in c for c in calls)
    agent.housekeeper.run()
    assert asked == 1 and sum("Trocas:" in c for c in calls) == 1  # a IA já disse que são diferentes


def test_old_conversations_become_a_summary_in_search(agent, fake_llm):
    trip = agent.chat("quero viajar para Gramado em julho")
    agent.chat("meu orçamento é 3 mil reais", trip.conversation_id)
    agent.db.execute("UPDATE messages SET created_at = '2026-01-10T10:00:00' WHERE conversation_id = ?", (trip.conversation_id,))
    agent.chat("bom dia")  # conversa recente: não é resumida
    fake_llm.script = script_for()
    report = agent.housekeeper.run()
    assert report["faxina"]["resumidas"] == 1
    chunks = [h.chunk for h in agent.memory.search("viagem para Gramado", sources={"conversa"})]
    assert chunks and chunks[0].key.endswith(":resumo") and "orçamento de R$ 3 mil" in chunks[0].text
    keys = {c.key for c in agent.memory._corpus()[0] if c.ref == trip.conversation_id}
    assert keys == {f"conversa:{trip.conversation_id}:resumo"}  # as trocas antigas saíram, o resumo entrou
    assert len(agent.conversation(trip.conversation_id)) == 4  # histórico intacto
    # mensagem nova numa conversa resumida: entra junto do resumo
    agent.chat("e hotel perto do lago negro?", trip.conversation_id)
    keys = {c.key for c in agent.memory._corpus()[0] if c.ref == trip.conversation_id}
    assert len(keys) == 2 and f"conversa:{trip.conversation_id}:resumo" in keys
    assert agent.housekeeper.run()["faxina"]["resumidas"] == 0  # conversa voltou a ser recente


def test_orphan_vectors_are_removed_and_db_compacted_weekly(agent, cfg, fake_llm):
    note = cfg.vault / "receita.md"
    note.write_text("# Receita\n\nBolo de cenoura com cobertura de chocolate.\n", encoding="utf-8")
    agent.memory.search("bolo de cenoura")  # vetoriza a nota (e a pergunta, que fica no cache)
    note.write_text("# Receita\n\nBolo de laranja sem glúten.\n", encoding="utf-8")
    agent.memory.search("bolo de laranja")
    live = agent.memory.live_embedding_keys()
    assert agent.db.embedding_keys() - live  # sobraram vetores da versão antiga da nota e das perguntas
    fake_llm.script = script_for()
    first = agent.housekeeper.run()["faxina"]
    assert first["vetores_apagados"] >= 2 and first["compactou"] is True
    assert agent.db.embedding_keys() <= live | agent.memory.live_embedding_keys()
    assert agent.memory.search("bolo de laranja")[0].rel == "receita.md"  # a busca continua funcionando
    assert agent.housekeeper.run()["faxina"]["compactou"] is False  # compacta uma vez por semana


def test_report_reaches_the_app(agent, fake_llm):
    api = TestClient(create_app(agent, "segredo"))
    fake_llm.script = script_for()
    report = api.post("/memorias/arrumar", headers=AUTH).json()
    assert set(report["faxina"]) == {"escondidas", "resumidas", "vetores_apagados", "liberado", "compactou"}
    assert api.get("/memorias/indice", headers=AUTH).json()["arrumacao"]["faxina"] == report["faxina"]



def test_daily_housekeeping_runs_once_a_day_whenever_the_pc_is_on(agent):
    """O PC dorme de madrugada: a arrumação roda uma vez por dia, quando ele estiver ligado."""
    import datetime as dt
    import json

    hk = agent.housekeeper
    assert hk.daily_due()  # nunca rodou
    def ran_at(when: dt.datetime) -> None:
        agent.db.set_state("arrumacao:ultima", json.dumps({"ts": when.timestamp()}))
    day = dt.datetime(2026, 11, 27, 19, 38)
    ran_at(day)
    assert not hk.daily_due(day.replace(hour=22))  # já rodou hoje
    assert hk.daily_due(day + dt.timedelta(days=1))  # no dia seguinte, à noite, roda de novo
    ran_at(day.replace(hour=23, minute=50))
    assert not hk.daily_due(dt.datetime(2026, 11, 28, 0, 30))  # virou o dia, mas faz só 40 min
    assert hk.daily_due(dt.datetime(2026, 11, 28, 18, 0))
