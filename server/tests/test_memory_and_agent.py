import pytest

from airon.llm import ExtractedMemory


def test_memory_add_search_and_dedupe(agent):
    path = agent.memory.add("O usuário tem um cachorro chamado Thor.", "fato", "Cachorro Thor", source="teste")
    assert path is not None
    agent.memory.add("O usuário trabalha com design gráfico.", "fato", "Trabalho", source="teste")
    hits = agent.memory.search("qual o nome do meu cachorro?")
    assert hits[0].note.title == "Cachorro Thor"
    assert agent.memory.add("O usuário tem um cachorro chamado Thor.", "fato", "Cachorro Thor", source="teste") is None


def test_unrelated_memories_stay_out_of_the_answer(agent):
    agent.memory.add("O usuário tem um cachorro chamado Thor.", "fato", "Cachorro Thor", source="teste")
    agent.memory.min_sim = 0.3
    assert agent.memory.search("qual é a capital da Austrália?") == []
    assert agent.memory.search("cachorro chamado Thor")[0].note.title == "Cachorro Thor"


def test_search_falls_back_to_tfidf_when_embeddings_fail(agent, fake_llm):
    agent.memory.add("O usuário mora em Lisboa, Portugal.", "fato", "Mora em Lisboa", source="teste")
    fake_llm.embed_fails = True
    hits = agent.memory.search("onde fica Lisboa")
    assert hits and hits[0].note.title == "Mora em Lisboa"


def test_notes_written_by_hand_in_obsidian_are_searchable(agent, cfg):
    (cfg.vault / "Projetos").mkdir()
    (cfg.vault / "Projetos" / "horta.md").write_text("# Horta\n\nPlantar tomates na varanda em março.\n", encoding="utf-8")
    hits = agent.memory.search("quando plantar tomates")
    assert hits[0].rel == "Projetos/horta.md"


def test_chat_logs_conversation_and_injects_memories(agent, fake_llm, cfg):
    agent.memory.add("O usuário mora em Lisboa.", "fato", "Mora em Lisboa", source="teste")
    result = agent.chat("onde eu moro?")
    assert result.reply == "eco: onde eu moro?"
    assert "Mora em Lisboa" in fake_llm.calls[-1]["system"]
    assert result.memories and result.memories[0].startswith("Memorias/")
    logs = list((cfg.vault / "Conversas").glob("2*.md"))
    assert len(logs) == 1 and "onde eu moro?" in logs[0].read_text(encoding="utf-8")
    second = agent.chat("e meu trabalho?", result.conversation_id)
    assert [(t.role, t.text) for t in fake_llm.calls[-1]["history"]] == [
        ("user", "onde eu moro?"),
        ("assistant", "eco: onde eu moro?"),
    ]
    assert second.conversation_id == result.conversation_id


def test_model_can_save_memory_through_tool(agent, fake_llm, cfg):
    def script(system, history, message, tools):
        return tools["salvar_memoria"]("O usuário faz aniversário em 3 de maio.", "fato", "Aniversário")

    fake_llm.script = script
    result = agent.chat("lembra que meu aniversário é 3 de maio")
    assert result.saved and (cfg.vault / result.saved[0]).exists()
    assert "Related: [Conversas de" in (cfg.vault / result.saved[0]).read_text(encoding="utf-8")


def test_read_page_only_opens_allowed_and_public_urls(agent, fake_llm):
    outputs = {}

    def script(system, history, message, tools):
        outputs["not_allowed"] = tools["ler_pagina"]("https://example.com/segredo?dados=x")
        outputs["internal"] = tools["ler_pagina"]("http://127.0.0.1:8000/stats")
        return "ok"

    fake_llm.script = script
    agent.chat("abre http://127.0.0.1:8000/stats")
    assert outputs["not_allowed"].startswith("Só posso abrir links")
    assert outputs["internal"].startswith("Endereço bloqueado")


def test_feedback_trains_models_and_comment_becomes_lesson(agent, fake_llm):
    result = agent.chat("me explica juros compostos")
    out = agent.feedback(result.message_id, -1, "Use exemplos com números reais")
    assert out["aprendido"] and out["licao"].startswith("Memorias/")
    assert agent.style.model.n_seen == 1
    agent.chat("e juros simples?")
    assert "Use exemplos com números reais" in fake_llm.calls[-1]["system"]
    # avaliar de novo com a mesma nota não treina duas vezes
    assert agent.feedback(result.message_id, -1)["aprendido"] is False
    with pytest.raises(KeyError):
        agent.feedback("nao-existe", 1)


def test_reflection_extracts_memories_every_n_messages(agent, fake_llm):
    fake_llm.extracted = [ExtractedMemory(titulo="Trabalha com design", texto="O usuário trabalha com design gráfico.", tipo="fato")]
    first = agent.chat("trabalho com design gráfico")
    assert agent.reflect(first.conversation_id) == []  # 1 mensagem; o limite do teste é 2
    agent.chat("e adoro tipografia", first.conversation_id)
    saved = agent.reflect(first.conversation_id)
    assert len(saved) == 1 and "trabalho com design" in fake_llm.reflect_prompt
    assert agent.reflect(first.conversation_id, force=True) == []  # nada novo para analisar
