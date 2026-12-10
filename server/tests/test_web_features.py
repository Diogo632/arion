"""Recursos da versão web: resposta em tempo real, gerenciar conversas, anexos e tela de memórias."""
import io
import json
import threading

from fastapi.testclient import TestClient

from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


def stream_events(client, body):
    with client.stream("POST", "/chat/stream", headers=AUTH, json=body) as r:
        assert r.status_code == 200 and r.headers["content-type"].startswith("application/x-ndjson")
        return [json.loads(line) for line in r.iter_lines() if line]


def test_stream_sends_start_status_deltas_and_done(agent, fake_llm):
    fake_llm.script = lambda s, h, m, t: (t["buscar_memoria"]("café"), "Você toma café sem açúcar.")[1]
    client = TestClient(create_app(agent, "segredo"))
    events = stream_events(client, {"message": "do que eu gosto?"})
    kinds = [e["type"] for e in events]
    assert kinds[0] == "start" and kinds[-1] == "done"
    assert {"type": "status", "text": "Buscando nas memórias…"} in events
    assert "".join(e["text"] for e in events if e["type"] == "delta") == "Você toma café sem açúcar."
    done = events[-1]
    assert done["reply"] == "Você toma café sem açúcar." and done["message_id"] == events[0]["message_id"]
    assert done["interrupted"] is False
    # a conversa fica salva como numa resposta normal
    assert agent.conversation(done["conversation_id"])[-1]["text"] == "Você toma café sem açúcar."


def test_stream_reports_errors_as_events(agent, fake_llm):
    from airon.llm import LLMUnavailable

    def fail(*_):
        raise LLMUnavailable("cota")

    fake_llm.script = fail
    events = stream_events(TestClient(create_app(agent, "segredo")), {"message": "oi"})
    assert events[-1]["type"] == "error" and events[-1]["status"] == 503 and "cota" in events[-1]["detail"]


def test_stop_keeps_what_was_written(agent, fake_llm):
    fake_llm.script = lambda *_: "um dois três quatro cinco seis"
    cancel = threading.Event()
    fake_llm.on_piece = lambda n: cancel.set() if n == 2 else None  # "Parar" depois de duas palavras
    events = []
    result = agent.chat("conta até seis", on_event=events.append, cancel=cancel)
    assert result.interrupted and result.reply.startswith("um dois") and "(resposta interrompida)" in result.reply
    saved = agent.conversation(result.conversation_id)[-1]
    assert saved["interrupted"] is True and "três" not in saved["text"]


def test_rename_delete_and_search_conversations(agent):
    client = TestClient(create_app(agent, "segredo"))
    a = agent.chat("receita de pão de queijo")
    b = agent.chat("plano de estudos de violão")
    assert client.patch(f"/conversations/{a.conversation_id}", headers=AUTH, json={"titulo": "Receitas  mineiras"}).status_code == 200
    titles = {c["id"]: c["titulo"] for c in client.get("/conversations", headers=AUTH).json()}
    assert titles[a.conversation_id] == "Receitas mineiras"
    # busca no texto das mensagens e no título, sem diferenciar acentos e maiúsculas
    assert [c["id"] for c in client.get("/conversations", headers=AUTH, params={"q": "VIOLAO"}).json()] == [b.conversation_id]
    assert [c["id"] for c in client.get("/conversations", headers=AUTH, params={"q": "mineiras"}).json()] == [a.conversation_id]
    assert client.delete(f"/conversations/{b.conversation_id}", headers=AUTH).status_code == 200
    assert client.get(f"/conversations/{b.conversation_id}/messages", headers=AUTH).status_code == 404
    assert client.delete(f"/conversations/{b.conversation_id}", headers=AUTH).status_code == 404
    assert client.patch("/conversations/nada", headers=AUTH, json={"titulo": "x"}).status_code == 404


def test_attachment_file_is_served_with_token(agent):
    client = TestClient(create_app(agent, "segredo"))
    att = agent.files.save(io.BytesIO(b"conteudo do arquivo"), "nota.txt", "text/plain")
    r = client.get(f"/attachments/{att['id']}", headers=AUTH)
    assert r.status_code == 200 and r.content == b"conteudo do arquivo"
    # o que não é imagem vai como download e sem poder rodar nada (proteção contra HTML/SVG malicioso)
    assert r.headers["content-type"] == "application/octet-stream"
    assert r.headers["content-disposition"].startswith("attachment")
    assert "sandbox" in r.headers["content-security-policy"]
    assert client.get(f"/attachments/{att['id']}").status_code == 401
    assert client.get("/attachments/naoexiste", headers=AUTH).status_code == 404
    first = agent.chat("veja", None, [att["id"]])
    assert agent.conversation(first.conversation_id)[0]["attachments"][0]["id"] == att["id"]


def test_memory_panel_api(agent, cfg):
    client = TestClient(create_app(agent, "segredo"))
    created = client.post("/memories", headers=AUTH, json={"title": "Time do coração", "text": "O usuário torce para o Atlético.", "kind": "fato"})
    assert created.status_code == 200
    mem = created.json()
    assert mem["fonte"] == "app" and mem["kind"] == "fato"
    dup = client.post("/memories", headers=AUTH, json={"title": "Time do coração", "text": "O usuário torce para o Atlético.", "kind": "fato"})
    assert dup.status_code == 409

    listed = client.get("/memories/all", headers=AUTH).json()
    assert [m["id"] for m in listed] == [mem["id"]]

    edited = client.put(f"/memories/{mem['id']}", headers=AUTH, json={"title": "Time", "text": "O usuário torce para o Cruzeiro.", "kind": "preferencia"}).json()
    assert edited["title"] == "Time" and edited["kind"] == "preferencia" and "Cruzeiro" in edited["text"]
    raw = (cfg.vault / "Memorias" / mem["id"]).read_text(encoding="utf-8")
    assert "tipo: preferencia" in raw and "Related: [Conversas de" in raw and "Atlético" not in raw
    assert "[Time](" in (cfg.vault / "Memorias" / "INDEX.md").read_text(encoding="utf-8")

    assert client.delete(f"/memories/{mem['id']}", headers=AUTH).status_code == 200
    assert client.get("/memories/all", headers=AUTH).json() == []
    assert (cfg.vault / ".trash" / mem["id"]).exists()  # dá para recuperar pela lixeira do Obsidian
    assert client.delete("/memories/..%2Fsegredo.md", headers=AUTH).status_code == 404
    assert client.put("/memories/INDEX.md", headers=AUTH, json={"title": "x", "text": "y", "kind": "fato"}).status_code == 404
