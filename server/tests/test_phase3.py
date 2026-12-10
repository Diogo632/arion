"""Fase 3: busca em conversas antigas, cofre inteiro em trechos (com PDFs), busca híbrida, arrumação noturna,
nota Sobre mim e memórias usadas em cada resposta."""
from __future__ import annotations

import io
import json

from fastapi.testclient import TestClient

from airon.knowledge import BM25, split_text, tokens
from airon.server import create_app
from airon.vault import SOBRE_MIM

AUTH = {"Authorization": "Bearer segredo"}


def make_pdf(text: str) -> bytes:
    """PDF mínimo de uma página com o texto (Helvetica), suficiente para o pypdf extrair."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objects, 1):
        offsets.append(out.tell())
        out.write(b"%d 0 obj\n" % i + body + b"\nendobj\n")
    xref = out.tell()
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1))
    for off in offsets:
        out.write(b"%010d 00000 n \n" % off)
    out.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref))
    return out.getvalue()


# ---------------- trechos e busca por palavras ----------------
def test_split_text_keeps_short_texts_and_cuts_long_ones_with_overlap():
    assert split_text("curto") == ["curto"]
    long = "\n\n".join(f"Parágrafo {i}: " + "palavra " * 40 for i in range(12))
    pieces = split_text(long, size=500, overlap=80)
    assert len(pieces) > 4 and all(len(p) <= 600 for p in pieces)
    assert pieces[1].split()[0] != "Parágrafo"  # começa com o fim do trecho anterior (sobreposição)


def test_bm25_finds_exact_codes_and_measures_coverage():
    docs = [tokens(t) for t in ["A placa do carro é ABC1D23", "Receita de bolo de cenoura", "Carro na oficina"]]
    scores, coverage = BM25(docs).scores(tokens("qual a placa do meu carro?"))
    assert scores.argmax() == 0 and coverage[0] == 1.0 and coverage[1] == 0.0
    assert 0 < coverage[2] < 1  # só "carro"
    assert tokens("Cachorros CAFÉ") == ["cachorro", "cafe"]


# ---------------- conversas antigas ----------------
def test_old_conversations_are_searchable_but_not_the_current_one(agent, fake_llm):
    old = agent.chat("meu carro é um Gol prata, placa ABC1D23")
    agent.chat("bom dia")  # outra conversa qualquer
    hits = agent.memory.search("qual a placa do meu carro?")
    assert hits and hits[0].chunk.source == "conversa" and hits[0].chunk.ref == old.conversation_id
    assert "ABC1D23" in hits[0].line() and "conversa de" in hits[0].line()
    assert agent.memory.search("placa do carro ABC1D23", exclude_conversation=old.conversation_id) == []
    # numa conversa nova, o trecho antigo vai junto da mensagem para o modelo
    new = agent.chat("qual era mesmo a placa do carro?")
    assert "ABC1D23" in fake_llm.calls[-1]["system"]
    assert any(m["origem"] == "conversa" and m["ref"] == old.conversation_id for m in new.memory_info)
    # e na mesma conversa ele não repete a própria conversa como "memória"
    agent.chat("e a cor do carro?", old.conversation_id)
    assert "conversa de" not in fake_llm.calls[-1]["system"]


def test_memory_tool_searches_everything(agent, fake_llm, cfg):
    agent.chat("o wifi da casa da praia é PraiaNet")
    (cfg.vault / "Projetos").mkdir()
    (cfg.vault / "Projetos" / "viagem.md").write_text("# Viagem\n\nPassagem para Recife comprada.\n", encoding="utf-8")
    out = {}

    def script(system, history, message, tools):
        out["conversa"] = tools["buscar_memoria"]("wifi da casa da praia")
        out["nota"] = tools["buscar_memoria"]("passagem para Recife")
        return "ok"

    fake_llm.script = script
    agent.chat("procura aí")
    assert "PraiaNet" in out["conversa"] and "Recife" in out["nota"]


# ---------------- cofre inteiro em trechos ----------------
def test_long_notes_are_split_and_the_right_section_is_found(agent, cfg):
    filler = "\n\n".join("Texto sem relação nenhuma com o assunto, só para encher a nota. " * 6 for _ in range(8))
    note = f"# Caderno\n\n{filler}\n\n## Bicicleta\n\nA corrente da bicicleta precisa de óleo a cada 200 km.\n\n{filler}"
    (cfg.vault / "caderno.md").write_text(note, encoding="utf-8")
    hits = agent.memory.search("de quanto em quanto tempo lubrificar a corrente da bicicleta")
    assert hits and hits[0].rel == "caderno.md" and "200 km" in hits[0].chunk.text
    assert len(hits[0].chunk.text) < 1200  # trecho, não a nota inteira
    assert "200 km" in hits[0].info()["trecho"]  # o app mostra a parte que interessa, não o começo do trecho
    status = agent.memory.index_status()
    assert status["fontes"]["nota"]["trechos"] > 3 and status["fontes"]["nota"]["itens"] == 1


def test_pdfs_in_the_vault_are_read_and_searchable(agent, cfg):
    (cfg.vault / "Anexos" / "contrato.pdf").write_bytes(make_pdf("Contrato de aluguel vence em marco de 2027"))
    assert agent.memory.search("quando vence o contrato de aluguel") == []  # ainda não lido
    agent.memory.index_pending()
    hits = agent.memory.search("quando vence o contrato de aluguel")
    assert hits and hits[0].chunk.source == "pdf" and "2027" in hits[0].chunk.text
    assert hits[0].chunk.title == "contrato.pdf"


def test_text_attachments_are_searchable(agent):
    att = agent.files.save(io.BytesIO("Lista de convidados: Ana, Bruno e Carla Mendonça.".encode()), "festa.txt", "text/plain")
    hits = agent.memory.search("quem são os convidados da festa")
    assert hits and hits[0].chunk.source == "anexo" and hits[0].chunk.ref == att["id"]
    assert hits[0].chunk.title == "festa.txt"


def test_background_index_embeds_pending_chunks_and_respects_quota(agent, fake_llm):
    for i in range(3):
        agent.chat(f"assunto número {i} sobre jardinagem")
    before = agent.memory.index_status()
    assert before["fontes"]["conversa"]["trechos"] == 3 and before["fontes"]["conversa"]["com_vetor"] == 0
    assert agent.memory.index_pending(budget=2) == 2
    assert agent.memory.index_pending() == 1
    assert agent.memory.index_pending() == 0
    assert agent.memory.index_status()["pendentes"] == 0
    agent.chat("mais um")
    fake_llm.embed_fails = True
    try:
        agent.memory.index_pending()
        raise AssertionError("deveria pausar")
    except Exception as exc:
        assert type(exc).__name__ == "IndexPaused"


def test_hybrid_search_still_works_without_embeddings(agent, fake_llm):
    agent.chat("minha senha do portão é 4471")
    fake_llm.embed_fails = True
    hits = agent.memory.search("senha do portão")
    assert hits and "4471" in hits[0].chunk.text


# ---------------- arrumação noturna ----------------
def merge_script(decision):
    def script(system, history, message, tools):
        if "Memórias (da mais antiga" in message:
            return json.dumps(decision)
        if "Sobre mim" in message:
            return "## Resumo\nAlex gosta de café sem açúcar e mora em Curitiba.\n\n## Gostos e preferências\n- Café sem açúcar"
        return "ok"

    return script


def test_housekeeper_merges_duplicates_and_moves_old_ones_to_trash(agent, fake_llm, cfg):
    a = agent.vault.write_memory("Café", "O usuário gosta de café.", "preferencia")
    b = agent.vault.write_memory("Café", "O usuário gosta de café quente.", "preferencia")
    agent.vault.write_memory("Cachorro", "O usuário tem um cachorro chamado Thor.", "fato")
    agent.db.bump_memory(agent.vault.rel(a), used=3, helpful=2)
    fake_llm.script = merge_script({"acao": "juntar", "titulo": "Café sem açúcar", "texto": "O usuário gosta de café sem açúcar."})
    report = agent.housekeeper.run()
    assert len(report["juntadas"]) == 1 and report["juntadas"][0]["para"] == "Café sem açúcar"
    assert not a.exists() and not b.exists()
    assert len(list((cfg.vault / ".trash").glob("*.md"))) == 2
    titles = sorted(m["title"] for m in agent.memories_list())
    assert titles == ["Cachorro", "Café sem açúcar"]
    new = next(m for m in agent.memories_list() if m["title"] == "Café sem açúcar")
    assert agent.db.memory_stats(f"Memorias/{new['id']}")[:2] == (3, 2)  # o histórico passou para a nova


def test_housekeeper_remembers_groups_that_should_stay_apart(agent, fake_llm):
    agent.vault.write_memory("Violão", "O usuário toca violão.", "fato")
    agent.vault.write_memory("Violão", "O usuário toca violão.", "fato")
    fake_llm.script = merge_script({"acao": "manter"})
    agent.housekeeper.run()
    asked = [c for c in fake_llm.calls if "Memórias (da mais antiga" in c["message"]]
    agent.housekeeper.run()
    assert len([c for c in fake_llm.calls if "Memórias (da mais antiga" in c["message"]]) == len(asked) == 1
    assert agent.memory.count() == 2


def test_about_note_is_written_used_in_chats_and_respected_when_edited(agent, fake_llm, cfg):
    agent.vault.write_memory("Café", "O usuário gosta de café sem açúcar.", "preferencia")
    fake_llm.script = merge_script({"acao": "manter"})
    report = agent.housekeeper.run()
    about = cfg.vault / SOBRE_MIM
    assert report["sobre_mim"] and about.exists()
    assert "](Sobre-mim.md)" in (cfg.vault / "INDEX.md").read_text(encoding="utf-8")
    assert agent.housekeeper.about_summary().startswith("Alex gosta de café")
    agent.chat("oi")
    assert "Alex gosta de café sem açúcar" in fake_llm.calls[-1]["system"]
    # o Sobre mim não aparece como "memória" repetida na busca
    assert all(h.rel != SOBRE_MIM for h in agent.memory.search("café sem açúcar"))
    # nada mudou: não chama a IA de novo
    calls = len(fake_llm.calls)
    assert agent.housekeeper.run()["sobre_mim"] is False and len(fake_llm.calls) == calls
    # você tirou a marcação e reescreveu: o A.RION só lê
    about.write_text("# Sobre mim\n\n## Resumo\nEu, Alex, escrevi isto.\n", encoding="utf-8")
    agent.vault.write_memory("Chá", "O usuário também gosta de chá.", "preferencia")
    assert agent.housekeeper.run()["sobre_mim"] is False
    assert "escrevi isto" in about.read_text(encoding="utf-8")
    assert agent.housekeeper.about_summary() == "Eu, Alex, escrevi isto."


# ---------------- memórias usadas, na API ----------------
def test_api_returns_used_memories_index_status_and_tidy(agent, fake_llm):
    api = TestClient(create_app(agent, "segredo"))
    agent.memory.add("O usuário mora em Curitiba.", "fato", "Mora em Curitiba", source="teste")
    out = api.post("/chat", json={"message": "onde eu moro?"}, headers=AUTH).json()
    used = out["memorias_usadas"]
    assert used and used[0]["titulo"] == "Mora em Curitiba" and used[0]["origem"] == "memoria"
    assert set(used[0]) == {"titulo", "origem", "tipo", "ref", "trecho", "id", "usada", "irrelevante"}
    assert "features" not in used[0]  # os números internos do ranking não vão para o app
    messages = api.get(f"/conversations/{out['conversation_id']}/messages", headers=AUTH).json()
    assert messages[-1]["memories"][0]["titulo"] == "Mora em Curitiba"
    index = api.get("/memorias/indice", headers=AUTH).json()
    assert index["trechos"] >= 2 and "conversa" in index["fontes"] and index["arrumacao"] is None
    fake_llm.script = merge_script({"acao": "manter"})
    report = api.post("/memorias/arrumar", headers=AUTH).json()
    assert report["sobre_mim"] is True
    assert api.get("/memorias/indice", headers=AUTH).json()["arrumacao"]["quando"] == report["quando"]
    hits = api.get("/memories", params={"q": "Curitiba"}, headers=AUTH).json()
    assert hits[0]["origem"] in ("memoria", "conversa")
