"""IDs únicos nas memórias (base da sincronização sem duplicar)."""
from __future__ import annotations

from airon.vault import Vault, parse_note


def test_new_memories_get_unique_ids_that_survive_edits(agent):
    a = agent.vault.write_memory("Café", "O usuário gosta de café.", "preferencia")
    b = agent.vault.write_memory("Chá", "O usuário gosta de chá.", "preferencia")
    ida, idb = parse_note(a).id, parse_note(b).id
    assert len(ida) == 32 and ida != idb
    agent.vault.update_memory(a, "Café forte", "O usuário gosta de café forte.", "preferencia")
    assert parse_note(a).id == ida
    given = agent.vault.write_memory("Do celular", "Veio do celular.", "fato", memory_id="abc123")
    assert parse_note(given).id == "abc123"


def test_notes_written_by_hand_get_an_id_without_changing_the_text(cfg):
    folder = cfg.vault / "Memorias"
    folder.mkdir(parents=True, exist_ok=True)
    bare = folder / "sem-frontmatter.md"
    bare.write_text("# Bicicleta\n\nTenho uma bicicleta azul.\n", encoding="utf-8")
    with_fm = folder / "com-frontmatter.md"
    with_fm.write_text("---\ntitle: Carro\ntipo: fato\n---\n# Carro\n\nMeu carro é um Gol.\n", encoding="utf-8")
    broken = folder / "quebrada.md"
    broken.write_text("---\ntitle: [sem fechar\n---\ntexto\n", encoding="utf-8")
    vault = Vault(cfg.vault)
    n1, n2 = parse_note(bare), parse_note(with_fm)
    assert n1.id and n2.id and n1.id != n2.id
    assert n1.body == "Tenho uma bicicleta azul." and n1.title == "Bicicleta"
    assert n2.body == "Meu carro é um Gol." and n2.meta["tipo"] == "fato"
    assert broken.read_text(encoding="utf-8").startswith("---\ntitle: [sem fechar")  # não mexe no que não entende
    assert vault.ensure_memory_ids() == 0  # já têm: não reescreve
    assert Vault(cfg.vault) and parse_note(bare).id == n1.id
