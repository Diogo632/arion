"""Sincronização v2: alterações nos dois sentidos, valendo a mais recente, sem eco e sem duplicar."""
from __future__ import annotations

import io

from fastapi.testclient import TestClient

from airon.server import create_app
from airon.vault import parse_note

AUTH = {"Authorization": "Bearer segredo"}
OLD = "2020-01-01T10:00:00.000Z"
NEW = "2099-01-01T10:00:00.000Z"


def push(api, changes, since=0, device="celular"):
    r = api.post("/sync/v2", json={"device": device, "since": since, "changes": changes}, headers=AUTH)
    assert r.status_code == 200, r.text
    return r.json()


def pull_all(api, since=0, device="celular"):
    out, cursor = [], since
    while True:
        r = push(api, [], cursor, device)
        out += r["alteracoes"]
        cursor = r["cursor"]
        if not r["mais"]:
            return out, cursor


def by_key(changes):
    return {(c["entity"], c["id"]): c for c in changes}


def phone_conversation():
    return [
        {"entity": "conversation", "id": "c-cel", "at": NEW, "data": {"id": "c-cel", "title": "Do celular", "pinned": True}},
        {"entity": "message", "id": "m-u", "at": NEW, "parent": "c-cel",
         "data": {"id": "m-u", "conversation_id": "c-cel", "role": "user", "text": "lembra que meu gato é o Mingau", "created_at": "2026-11-21T15:00:00Z"}},
        {"entity": "message", "id": "m-a", "at": NEW, "parent": "c-cel",
         "data": {"id": "m-a", "conversation_id": "c-cel", "role": "assistant", "text": "Guardei!", "created_at": "2026-11-21T15:00:02Z", "meta": {"model": "gemini"}}},
        {"entity": "memory", "id": "mem-cel", "at": NEW,
         "data": {"id": "mem-cel", "title": "Gato Mingau", "text": "O usuário tem um gato chamado Mingau.", "kind": "fato", "date": "2026-11-21"}},
    ]


def test_phone_changes_reach_the_pc_without_echo_or_duplicates(agent, cfg):
    api = TestClient(create_app(agent, "segredo"))
    first = push(api, phone_conversation())
    assert first["aplicadas"] == 4 and first["erros"] == []
    assert [m["text"] for m in agent.conversation("c-cel")] == ["lembra que meu gato é o Mingau", "Guardei!"]
    item = next(c for c in agent.conversations() if c["id"] == "c-cel")
    assert item["titulo"] == "Do celular" and item["fixada"] is True
    path = agent.vault.memory_by_id("mem-cel")
    assert path is not None and parse_note(path).title == "Gato Mingau"
    log = next((cfg.vault / "Conversas").glob("2*.md")).read_text(encoding="utf-8")
    assert "📱 celular" in log and "Mingau" in log
    # nada do que veio desse celular volta para ele
    assert not {("message", "m-u"), ("memory", "mem-cel"), ("conversation", "c-cel")} & set(by_key(first["alteracoes"]))
    # reenviar o mesmo lote não duplica
    push(api, phone_conversation())
    assert len(agent.conversation("c-cel")) == 2 and agent.memory.count() == 1
    # um segundo aparelho recebe o que veio do primeiro
    other, _ = pull_all(api, device="tablet")
    assert {("message", "m-u"), ("memory", "mem-cel"), ("conversation", "c-cel")} <= set(by_key(other))


def test_pc_changes_reach_the_phone_and_the_cursor_moves(agent):
    api = TestClient(create_app(agent, "segredo"))
    _, cursor = pull_all(api)
    r = agent.chat("qual a capital do Peru?")
    agent.memory.add("O usuário mora em Curitiba.", "fato", "Mora em Curitiba", source="teste")
    news, cursor2 = pull_all(api, cursor)
    got = by_key(news)
    assert got[("message", r.message_id)]["data"]["text"].startswith("eco:")
    assert got[("message", r.message_id)]["parent"] == r.conversation_id
    memory = next(c for c in news if c["entity"] == "memory")
    assert memory["data"]["title"] == "Mora em Curitiba" and memory["data"]["kind"] == "fato"
    assert cursor2 > cursor and pull_all(api, cursor2)[0] == []


def test_latest_change_wins(agent):
    api = TestClient(create_app(agent, "segredo"))
    path = agent.vault.write_memory("Time", "O time do usuário é o Grêmio.", "fato")
    memory_id = parse_note(path).id
    agent.reconcile_memories()
    stale = {"entity": "memory", "id": memory_id, "at": OLD, "data": {"id": memory_id, "title": "Time", "text": "O time do usuário é o Inter.", "kind": "fato"}}
    assert push(api, [stale])["ignoradas"] == 1
    assert "Grêmio" in parse_note(path).body
    fresh = dict(stale, at=NEW)
    assert push(api, [fresh])["aplicadas"] == 1
    assert "Inter" in parse_note(path).body
    # edição feita depois direto no Obsidian volta para o celular como alteração do PC
    _, cursor = pull_all(api)
    path.write_text(path.read_text(encoding="utf-8").replace("Inter", "Juventude"), encoding="utf-8")
    news, _ = pull_all(api, cursor)
    assert by_key(news)[("memory", memory_id)]["data"]["text"] == "O time do usuário é o Juventude."


def test_deletes_go_both_ways(agent, cfg):
    api = TestClient(create_app(agent, "segredo"))
    push(api, phone_conversation())
    _, cursor = pull_all(api)
    push(api, [{"entity": "conversation", "id": "c-cel", "op": "delete", "at": "2099-01-01T11:00:00Z"}], cursor)
    assert agent.conversations() == []
    push(api, [{"entity": "memory", "id": "mem-cel", "op": "delete", "at": "2099-01-02T00:00:00Z"}], cursor)
    assert agent.vault.memory_by_id("mem-cel") is None and list((cfg.vault / ".trash").glob("*.md"))
    # apagado no PC chega ao celular como exclusão
    path = agent.vault.write_memory("Café", "O usuário gosta de café.", "preferencia")
    memory_id = parse_note(path).id
    agent.reconcile_memories()
    _, cursor = pull_all(api)
    agent.memory_delete(path.name)
    news, _ = pull_all(api, cursor)
    assert by_key(news)[("memory", memory_id)]["op"] == "delete"


def test_projects_reminders_profile_feedback_and_signals(agent):
    api = TestClient(create_app(agent, "segredo"))
    push(api, phone_conversation())
    r = push(api, [
        {"entity": "project", "id": "Reforma", "at": NEW, "data": {"id": "Reforma", "nome": "Reforma", "instrucoes": "Sempre em reais."}},
        {"entity": "conversation", "id": "c-cel", "at": "2099-01-01T10:00:01Z", "data": {"id": "c-cel", "project": "Reforma", "pinned": True}},
        {"entity": "reminder", "id": "lem1", "at": NEW, "data": {"id": "lem1", "texto": "Pagar a luz", "quando": "2099-12-05T09:00"}},
        {"entity": "profile", "id": "perfil", "at": NEW, "data": {"id": "perfil", "cidade": "Curitiba", "tom": "direto"}},
        {"entity": "feedback", "id": "m-a", "at": NEW, "data": {"id": "m-a", "rating": 1, "comment": None}},
        {"entity": "signal", "id": "m-a|copiou", "at": NEW, "data": {"id": "m-a|copiou", "message_id": "m-a", "kind": "copiou", "value": 0.5}},
    ])
    assert r["aplicadas"] == 6, r
    assert agent.projects()[0] == {"nome": "Reforma", "instrucoes": "Sempre em reais.", "conversas": 1}
    assert agent.reminders.get("lem1")["texto"] == "Pagar a luz"
    assert agent.profile.get().cidade == "Curitiba" and agent.profile.get().tom == "direto"
    assert agent.db.get_feedback("m-a")["rating"] == 1
    assert agent.stats()["sinais"]["copiou"] == 1 and agent.stats()["sinais"]["gostei"] == 1  # o PC aprendeu junto
    # nada disso volta ao celular; o lembrete concluído no PC volta
    _, cursor = pull_all(api)
    agent.reminders.complete("lem1")
    news, _ = pull_all(api, cursor)
    assert by_key(news)[("reminder", "lem1")]["data"]["concluido_em"]


def test_paging_and_attachments(agent):
    api = TestClient(create_app(agent, "segredo"))
    for i in range(7):
        agent.db.record_change("teste", f"x{i}")
    from airon import sync as sync_module

    page = sync_module.SyncService(agent).exchange("celular", 0, [], limit=3)
    assert page["mais"] is True and page["cursor"] == 3
    # anexo: o arquivo vai antes, depois a alteração
    up = api.post("/sync/attachments", files={"file": ("nota.txt", io.BytesIO(b"lista de compras"), "text/plain")},
                  data={"id": "anexo1", "filename": "nota.txt"}, headers=AUTH)
    assert up.json() == {"id": "anexo1", "novo": True}
    r = push(api, [{"entity": "attachment", "id": "anexo1", "at": NEW, "data": {"id": "anexo1", "name": "nota.txt"}}])
    assert r["aplicadas"] == 1 and ("attachment", "anexo1") not in by_key(r["alteracoes"])
    other, _ = pull_all(api, device="tablet")
    assert by_key(other)[("attachment", "anexo1")]["data"]["text"] == "lista de compras"


def test_old_history_is_seeded_once_and_keys_need_the_token(agent, cfg, fake_llm):
    from airon.agent import Agent

    agent.chat("conversa antiga")
    agent.db.execute("DELETE FROM changes")
    agent.db.execute("DELETE FROM state WHERE key = 'sync:semeado'")
    fresh = Agent.from_config(cfg, fake_llm)
    api = TestClient(create_app(fresh, "segredo"))
    news, _ = pull_all(api)
    assert len([c for c in news if c["entity"] == "message"]) == 2
    assert fresh.seed_changes() == 0
    assert api.get("/sync/chaves").status_code == 401
    keys = api.get("/sync/chaves", headers=AUTH).json()
    assert keys == {"gemini": cfg.gemini_api_key, "groq": cfg.groq_api_key}
