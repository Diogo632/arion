from fastapi.testclient import TestClient

from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}


def batch(conv="c1"):
    return {
        "device": "celular",
        "messages": [
            {"id": "u1", "conversation_id": conv, "role": "user", "text": "quanto custa o café?", "created_at": "2026-11-20T09:15:00-03:00",
             "meta": {"attachments": ["a1"]}},
            {"id": "r1", "conversation_id": conv, "role": "assistant", "text": "R$ 18,90.", "created_at": "2026-11-20T09:15:05-03:00",
             "meta": {"sources": [{"title": "Mercado", "url": "https://mercado.example/cafe"}]}},
        ],
        "memories": [{"id": "m1", "title": "Toma café", "text": "O usuário toma café sem açúcar.", "kind": "preferencia",
                      "created_at": "2026-11-20T09:15:05-03:00"}],
    }


def test_sync_imports_into_db_and_obsidian_once(agent, cfg):
    client = TestClient(create_app(agent, "segredo"))
    r = client.post("/sync/attachments", headers=AUTH, data={"id": "a1", "filename": "panfleto.txt"},
                    files={"file": ("x.bin", b"cafe 18,90", "text/plain")})
    assert r.status_code == 200 and r.json()["novo"] is True
    assert client.post("/sync/attachments", headers=AUTH, data={"id": "a1"}, files={"file": ("x", b"y")}).json()["novo"] is False

    agent.memory.add("O usuário mora em Lisboa.", "fato", "Mora em Lisboa", source="conversa")
    r = client.post("/sync", headers=AUTH, json=batch())
    assert r.status_code == 200
    body = r.json()
    assert body["mensagens_novas"] == 2 and body["memorias_novas"] == 1
    # o celular recebe as memórias do PC, mas não as que ele mesmo mandou
    titles = [m["title"] for m in body["memorias_pc"]]
    assert "Mora em Lisboa" in titles and "Toma café" not in titles

    # conversa aparece no histórico do PC
    assert [m["text"] for m in agent.conversation("c1")] == ["quanto custa o café?", "R$ 18,90."]
    # e no Obsidian, no dia certo, marcada como vinda do celular, com anexo e fonte
    log = (cfg.vault / "Conversas" / "2026-11-20.md").read_text(encoding="utf-8")
    assert "· 📱 celular" in log and "quanto custa o café?" in log
    assert "Anexos: [panfleto.txt](../Anexos/" in log and "[Mercado](https://mercado.example/cafe)" in log
    memory_files = [p.name for p in (cfg.vault / "Memorias").glob("*.md")]
    assert any("toma-cafe" in n for n in memory_files)

    # reenviar o mesmo lote (ex.: o celular não recebeu a confirmação) não duplica nada
    again = client.post("/sync", headers=AUTH, json=batch()).json()
    assert again["mensagens_novas"] == 0 and again["memorias_novas"] == 0
    assert log.count("quanto custa o café?") == (cfg.vault / "Conversas" / "2026-11-20.md").read_text(encoding="utf-8").count("quanto custa o café?")


def test_sync_requires_token_and_validates(agent):
    client = TestClient(create_app(agent, "segredo"))
    assert client.post("/sync", json=batch()).status_code == 401
    bad = batch()
    bad["messages"][0]["role"] = "sistema"
    assert client.post("/sync", headers=AUTH, json=bad).status_code == 422
