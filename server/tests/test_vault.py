from pathlib import Path

from airon.vault import GENERATED, Vault, md_link, parse_note


def test_creates_folders_and_indexes(tmp_path: Path):
    Vault(tmp_path)
    root = (tmp_path / "INDEX.md").read_text(encoding="utf-8")
    assert "[Memórias](Memorias/INDEX.md)" in root
    assert "[Conversas](Conversas/INDEX.md)" in root
    assert GENERATED in (tmp_path / "Memorias" / "INDEX.md").read_text(encoding="utf-8")
    assert (tmp_path / "Conversas" / "INDEX.md").exists()


def test_write_memory_has_frontmatter_and_is_indexed(tmp_path: Path):
    vault = Vault(tmp_path)
    path = vault.write_memory("Gosta de café", "O usuário gosta de café sem açúcar.", "preferencia", tags=["Bebidas Quentes"])
    assert path.name.endswith("-gosta-de-cafe.md")
    note = parse_note(path)
    assert note.title == "Gosta de café"
    assert note.kind == "preferencia"
    assert note.meta["tags"] == ["arion", "memoria", "preferencia", "bebidas-quentes"]
    index = (tmp_path / "Memorias" / "INDEX.md").read_text(encoding="utf-8")
    assert f"[Gosta de café]({path.name}): O usuário gosta de café sem açúcar." in index
    assert "[[" not in index


def test_same_title_gets_unique_file(tmp_path: Path):
    vault = Vault(tmp_path)
    a = vault.write_memory("Nota", "um", "fato")
    b = vault.write_memory("Nota", "dois", "fato")
    assert a != b and b.stem.endswith("-2")


def test_conversation_log_appends_and_encodes_links(tmp_path: Path):
    vault = Vault(tmp_path)
    p1 = vault.append_conversation("oi", "olá!")
    p2 = vault.append_conversation("e aí?\nsegunda linha", "tudo certo", sources=[("Página", "https://x.com/a b")])
    assert p1 == p2
    text = p1.read_text(encoding="utf-8")
    assert text.count("**Você:**") == 2
    assert "> segunda linha" in text
    assert "[Página](https://x.com/a%20b)" in text
    assert p1.name in (tmp_path / "Conversas" / "INDEX.md").read_text(encoding="utf-8")


def test_user_written_index_is_never_overwritten(tmp_path: Path):
    (tmp_path / "Memorias").mkdir()
    (tmp_path / "Memorias" / "INDEX.md").write_text("# Meu índice\n", encoding="utf-8")
    vault = Vault(tmp_path)
    vault.write_memory("X", "y", "fato")
    assert (tmp_path / "Memorias" / "INDEX.md").read_text(encoding="utf-8") == "# Meu índice\n"


def test_md_link_is_relative_and_encoded():
    assert md_link(Path("v/Memorias/INDEX.md"), Path("v/Memorias/b c.md"), "B") == "[B](b%20c.md)"
    assert md_link(Path("v/Memorias/x.md"), Path("v/Conversas/2026-11-19.md"), "Dia") == "[Dia](../Conversas/2026-11-19.md)"
