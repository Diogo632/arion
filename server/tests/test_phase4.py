"""Fase 4: editar mensagem enviada, fixar conversas, projetos (com instruções) e exportar em Markdown."""
from __future__ import annotations

from fastapi.testclient import TestClient

from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


def test_editing_a_message_replaces_it_and_everything_after(agent, fake_llm):
    first = agent.chat("meu cachorro se chama Rex")
    second = agent.chat("e ele tem 3 anos", first.conversation_id)
    msgs = agent.conversation(first.conversation_id)
    first_user = msgs[0]["id"]
    edited = agent.chat("meu cachorro se chama Thor", first.conversation_id, edit_of=first_user)
    assert edited.conversation_id == first.conversation_id
    texts = [m["text"] for m in agent.conversation(first.conversation_id)]
    assert texts == ["meu cachorro se chama Thor", "eco: meu cachorro se chama Thor"]
    assert fake_llm.calls[-1]["history"] == []  # nada do que veio depois da mensagem editada
    assert second.message_id not in [m["id"] for m in agent.conversation(first.conversation_id)]


def test_editing_keeps_the_attachments_and_rejects_assistant_ids(agent):
    import io

    import pytest

    att = agent.files.save(io.BytesIO(b"lista: arroz"), "compras.txt", "text/plain")
    r = agent.chat("resuma", attachment_ids=[att["id"]])
    user_id = agent.conversation(r.conversation_id)[0]["id"]
    agent.chat("resuma em uma frase", r.conversation_id, edit_of=user_id)
    msgs = agent.conversation(r.conversation_id)
    assert msgs[0]["attachments"][0]["name"] == "compras.txt"
    with pytest.raises(KeyError):
        agent.chat("x", r.conversation_id, edit_of=msgs[1]["id"])


def test_pin_and_projects_with_instructions(agent, fake_llm):
    api = TestClient(create_app(agent, "segredo"))
    old = agent.chat("conversa antiga")
    for i in range(3):
        agent.chat(f"conversa {i}")
    assert api.patch(f"/conversations/{old.conversation_id}", json={"fixada": True}, headers=AUTH).json()["ok"]
    listed = api.get("/conversations", headers=AUTH).json()
    assert listed[0]["id"] == old.conversation_id and listed[0]["fixada"] is True

    api.patch(f"/conversations/{old.conversation_id}", json={"projeto": "Reforma"}, headers=AUTH)
    saved = api.put("/projetos/Reforma", json={"instrucoes": "Sempre em reais."}, headers=AUTH).json()
    assert saved == {"nome": "Reforma", "instrucoes": "Sempre em reais.", "conversas": 1}
    agent.chat("quanto custa o piso?", old.conversation_id)
    assert 'projeto "Reforma"' in fake_llm.calls[-1]["system"] and "Sempre em reais." in fake_llm.calls[-1]["system"]

    # conversa nova já dentro de um projeto
    new = api.post("/chat", json={"message": "oi", "projeto": "Reforma"}, headers=AUTH).json()
    assert "Sempre em reais." in fake_llm.calls[-1]["system"]
    assert {c["id"]: c["projeto"] for c in api.get("/conversations", headers=AUTH).json()}[new["conversation_id"]] == "Reforma"

    renamed = api.put("/projetos/Reforma", json={"novo_nome": "Apartamento"}, headers=AUTH).json()
    assert renamed["nome"] == "Apartamento" and renamed["conversas"] == 2
    assert api.delete("/projetos/Apartamento", headers=AUTH).json()["ok"]
    assert api.get("/projetos", headers=AUTH).json() == []
    assert all(c["projeto"] is None for c in api.get("/conversations", headers=AUTH).json())
    assert api.delete("/projetos/Nada", headers=AUTH).status_code == 404

    # tirar do projeto e renomear continuam funcionando juntos
    api.patch(f"/conversations/{old.conversation_id}", json={"projeto": "X", "titulo": "Piso"}, headers=AUTH)
    api.patch(f"/conversations/{old.conversation_id}", json={"projeto": ""}, headers=AUTH)
    item = next(c for c in api.get("/conversations", headers=AUTH).json() if c["id"] == old.conversation_id)
    assert item["titulo"] == "Piso" and item["projeto"] is None


def test_export_markdown(agent):
    api = TestClient(create_app(agent, "segredo"))
    r = agent.chat("Qual é a capital da França?")
    agent.rename_conversation(r.conversation_id, "Capital da França")
    res = api.get(f"/conversations/{r.conversation_id}/export", headers=AUTH)
    assert res.status_code == 200 and res.headers["content-type"].startswith("text/markdown")
    assert "capital-da-franca.md" in res.headers["content-disposition"]
    text = res.text
    assert text.startswith("# Capital da França") and "## Você ·" in text and "## A.RION ·" in text
    assert "eco: Qual é a capital da França?" in text
    assert api.get("/conversations/naoexiste/export", headers=AUTH).status_code == 404
