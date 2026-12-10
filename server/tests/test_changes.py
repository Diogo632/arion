"""Registro de alterações (base da sincronização nos dois sentidos com o celular)."""
from __future__ import annotations

import shutil
import time

from airon.vault import parse_note


def changes(agent, entity=None):
    out = {(c["entity"], c["entity_id"]): c for c in agent.db.changes_since(0)}
    return {k: v for k, v in out.items() if entity is None or k[0] == entity}


def test_messages_and_conversations_are_recorded(agent):
    r = agent.chat("oi")
    msgs = agent.conversation(r.conversation_id)
    got = changes(agent, "message")
    assert {m["id"] for m in msgs} <= {k[1] for k in got}
    agent.rename_conversation(r.conversation_id, "Saudação")
    agent.organize_conversation(r.conversation_id, pinned=True)
    assert changes(agent, "conversation")[("conversation", r.conversation_id)]["op"] == "upsert"
    retry = agent.chat("", retry_of=r.message_id)
    assert changes(agent, "message")[("message", r.message_id)]["op"] == "delete"
    assert ("message", retry.message_id) in changes(agent, "message")
    agent.delete_conversation(r.conversation_id)
    assert changes(agent, "conversation")[("conversation", r.conversation_id)]["op"] == "delete"


def test_latest_change_wins_and_cursor_only_returns_newer(agent):
    agent.db.record_change("teste", "x")
    first = agent.db.changes_since(0)
    cursor = max(c["seq"] for c in first)
    assert agent.db.changes_since(cursor) == []
    agent.db.record_change("teste", "x", "delete", origin="celular")
    newer = agent.db.changes_since(cursor)
    assert len(newer) == 1 and newer[0]["op"] == "delete"
    assert len([c for c in agent.db.changes_since(0) if c["entity"] == "teste"]) == 1  # só a última de cada item
    assert agent.db.changes_since(cursor, exclude_origin="celular") == []  # não devolve ao celular o que veio dele


def test_projects_reminders_profile_feedback_and_signals(agent):
    r = agent.chat("me ajuda com a reforma")
    agent.organize_conversation(r.conversation_id, project="Reforma")
    assert changes(agent, "project")[("project", "Reforma")]["op"] == "upsert"
    agent.save_project("Reforma", new_name="Apartamento")
    got = changes(agent, "project")
    assert got[("project", "Reforma")]["op"] == "delete" and got[("project", "Apartamento")]["op"] == "upsert"
    agent.delete_project("Apartamento")
    assert changes(agent, "project")[("project", "Apartamento")]["op"] == "delete"

    item = agent.reminders.add("Pagar a luz", "2099-01-01T09:00")
    assert ("reminder", item["id"]) in changes(agent, "reminder")
    agent.reminders.complete(item["id"])
    agent.reminders.delete(item["id"])
    assert changes(agent, "reminder")[("reminder", item["id"])]["op"] == "delete"

    agent.profile.update({"cidade": "Curitiba"})
    assert ("profile", "perfil") in changes(agent, "profile")

    agent.feedback(r.message_id, 1)
    assert ("feedback", r.message_id) in changes(agent, "feedback")
    assert (f"signal", f"{r.message_id}|gostei") in changes(agent, "signal")


def test_memories_edited_or_deleted_in_obsidian_are_noticed(agent, cfg):
    path = agent.vault.write_memory("Cachorro", "O usuário tem um cachorro chamado Thor.", "fato")
    memory_id = parse_note(path).id
    assert agent.reconcile_memories() == 1
    assert agent.reconcile_memories() == 0  # nada mudou
    seq = changes(agent, "memory")[("memory", memory_id)]["seq"]

    time.sleep(0.01)
    path.write_text(path.read_text(encoding="utf-8").replace("Thor", "Rex"), encoding="utf-8")  # editado no Obsidian
    assert agent.reconcile_memories() == 1
    assert changes(agent, "memory")[("memory", memory_id)]["seq"] > seq

    copy = path.with_name("copia.md")
    shutil.copy(path, copy)  # cópia feita no Obsidian: fica com o mesmo ID
    assert agent.reconcile_memories() == 1
    assert parse_note(copy).id != memory_id and parse_note(path).id == memory_id

    agent.memory_delete(path.name)  # vai para a lixeira
    agent.reconcile_memories()
    assert changes(agent, "memory")[("memory", memory_id)]["op"] == "delete"
