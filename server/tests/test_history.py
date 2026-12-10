import io

import pytest
from fastapi.testclient import TestClient

from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


def test_conversation_list_and_messages(agent, fake_llm):
    att = agent.files.save(io.BytesIO(b"conteudo"), "nota.txt", "text/plain")
    fake_llm.script = lambda s, h, m, t: (t["mostrar_opcoes"](["A", "B"]), f"eco: {m}")[1]
    first = agent.chat("primeira conversa sobre café", None, [att["id"]])
    agent.feedback(first.message_id, 1)
    fake_llm.script = None
    second = agent.chat("outra conversa " + "muito longa " * 10)

    convs = agent.conversations()
    assert [c["id"] for c in convs] == [second.conversation_id, first.conversation_id]
    assert convs[1]["titulo"] == "primeira conversa sobre café"
    assert len(convs[0]["titulo"]) <= 60 and convs[0]["titulo"].endswith("…")

    msgs = agent.conversation(first.conversation_id)
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert msgs[0]["attachments"] == [{"id": att["id"], "name": "nota.txt", "mime": "text/plain"}]
    assert msgs[1]["id"] == first.message_id and msgs[1]["rating"] == 1
    assert msgs[1]["options"] == {"pergunta": "", "opcoes": ["A", "B"], "multipla": False}
    with pytest.raises(KeyError):
        agent.conversation("naoexiste")


def test_retry_replaces_only_the_last_answer(agent, fake_llm):
    answers = iter(["resposta 1", "resposta 2", "resposta 3"])
    fake_llm.script = lambda s, h, m, t: next(answers)
    first = agent.chat("pergunta A")
    second = agent.chat("pergunta B", first.conversation_id)

    with pytest.raises(ValueError):
        agent.chat("", None, None, retry_of=first.message_id)  # não é a última

    redo = agent.chat("", None, None, retry_of=second.message_id)
    assert redo.reply == "resposta 3" and redo.conversation_id == first.conversation_id
    assert fake_llm.calls[-1]["message"] == "pergunta B"
    # a resposta refeita não vê a resposta antiga no histórico
    assert [t.text for t in fake_llm.calls[-1]["history"]] == ["pergunta A", "resposta 1"]
    texts = [m["text"] for m in agent.conversation(first.conversation_id)]
    assert texts == ["pergunta A", "resposta 1", "pergunta B", "resposta 3"]


def test_failed_retry_keeps_the_old_answer(agent, fake_llm):
    from airon.llm import LLMUnavailable

    first = agent.chat("pergunta")

    def fail(*_):
        raise LLMUnavailable("cota")

    fake_llm.script = fail
    with pytest.raises(LLMUnavailable):
        agent.chat("", None, None, retry_of=first.message_id)
    assert [m["text"] for m in agent.conversation(first.conversation_id)] == ["pergunta", "eco: pergunta"]


def test_history_api(agent):
    client = TestClient(create_app(agent, "segredo"))
    r = client.post("/chat", headers=AUTH, json={"message": "olá"}).json()
    convs = client.get("/conversations", headers=AUTH).json()
    assert convs[0]["id"] == r["conversation_id"] and convs[0]["titulo"] == "olá"
    msgs = client.get(f"/conversations/{r['conversation_id']}/messages", headers=AUTH).json()
    assert msgs[-1]["text"] == "eco: olá"
    assert client.get("/conversations/nada/messages", headers=AUTH).status_code == 404
    assert client.get("/conversations", headers={"Authorization": "Bearer x"}).status_code == 401
    redo = client.post("/chat", headers=AUTH, json={"retry_of": r["message_id"]})
    assert redo.status_code == 200 and redo.json()["conversation_id"] == r["conversation_id"]
    assert client.post("/chat", headers=AUTH, json={"retry_of": r["message_id"]}).status_code == 404
