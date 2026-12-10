"""Leitura e escrita do cofre do Obsidian que é a memória de longo prazo do A.RION.

Regras de escrita (para o cofre funcionar no Obsidian, no GitHub e no VS Code):
- links markdown relativos e codificados, nunca [[wikilinks]];
- frontmatter com title, date, tags (lista) e tipo;
- nomes de arquivo únicos e sem espaços (data + slug);
- um INDEX.md por pasta; índices gerados levam o marcador GENERATED e só eles são reescritos.
"""
from __future__ import annotations

import datetime as dt
import os
import re
import shutil
import threading
import unicodedata
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

import yaml

MEMORIAS = "Memorias"
CONVERSAS = "Conversas"
ANEXOS = "Anexos"
INDEX = "INDEX.md"
ROOT_LINKS = [
    ("Memórias", f"{MEMORIAS}/{INDEX}", "fatos, preferências e lições que o A.RION guardou sobre você"),
    ("Conversas", f"{CONVERSAS}/{INDEX}", "registro diário de tudo o que vocês conversaram"),
    ("Anexos", f"{ANEXOS}/{INDEX}", "arquivos que você mandou para o A.RION analisar"),
]
GENERATED = "<!-- gerado pelo A.RION: se apagar esta linha, o A.RION para de reescrever este índice -->"
SOBRE_MIM = "Sobre-mim.md"
# notas na raiz que o próprio A.RION escreve a partir de outras fontes: ficam fora da busca para não repetir
GENERATED_NOTES = {SOBRE_MIM, "Lembretes.md"}
KIND_LABELS = {
    "licao": "Lições aprendidas",
    "preferencia": "Preferências",
    "fato": "Fatos",
    "pesquisa": "Pesquisas",
    "nota": "Outras notas",
}


def new_id() -> str:
    return uuid.uuid4().hex


def slugify(text: str, max_len: int = 60) -> str:
    norm = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", norm).strip("-").lower()
    return slug[:max_len].rstrip("-") or "nota"


def clean_title(title: str) -> str:
    title = re.sub(r"\s+", " ", title.replace("[", "(").replace("]", ")")).strip()
    return title[:120] or "Sem título"


def md_link(from_file: Path, to_file: Path, title: str) -> str:
    rel = os.path.relpath(to_file, from_file.parent).replace(os.sep, "/")
    return f"[{clean_title(title)}]({quote(rel, safe='/._-~')})"


def url_link(title: str, url: str) -> str:
    return f"[{clean_title(title)}]({quote(url, safe=':/?&=#%+@,;~.-_!$')})"


def frontmatter(meta: dict) -> str:
    dumped = yaml.safe_dump(meta, allow_unicode=True, sort_keys=False, default_flow_style=None, width=1000)
    return f"---\n{dumped}---\n"


@dataclass
class Note:
    path: Path
    title: str
    body: str
    meta: dict
    mtime: float

    @property
    def id(self) -> str:
        """ID único da memória (frontmatter `id`); igual no PC e no celular."""
        return str(self.meta.get("id") or "").strip()

    @property
    def kind(self) -> str:
        kind = str(self.meta.get("tipo", "nota"))
        return kind if kind in KIND_LABELS else "nota"

    @property
    def date(self) -> dt.date:
        value = self.meta.get("date")
        if isinstance(value, dt.datetime):
            return value.date()
        if isinstance(value, dt.date):
            return value
        if isinstance(value, str):
            try:
                return dt.date.fromisoformat(value[:10])
            except ValueError:
                pass
        return dt.date.fromtimestamp(self.mtime)

    @property
    def summary(self) -> str:
        for line in self.body.splitlines():
            line = line.strip()
            if line and not line.startswith(("#", "Related:", "Up:", "<!--")):
                return line if len(line) <= 90 else line[:87].rstrip() + "..."
        return self.title


_FM = re.compile(r"^---\r?\n(.*?)\r?\n---\r?\n?(.*)$", re.S)


def parse_note(path: Path) -> Note:
    text = path.read_text(encoding="utf-8", errors="replace")
    meta: dict = {}
    body = text
    match = _FM.match(text)
    if match:
        try:
            loaded = yaml.safe_load(match.group(1)) or {}
        except yaml.YAMLError:
            loaded = {}
        meta = loaded if isinstance(loaded, dict) else {}
        body = match.group(2)
    title = str(meta.get("title") or "").strip()
    lines = body.splitlines()
    for i, line in enumerate(lines):
        if line.strip():
            if line.startswith("# "):
                title = title or line[2:].strip()
                body = "\n".join(lines[i + 1 :])
            break
    return Note(path=path, title=title or path.stem, body=body.strip(), meta=meta, mtime=path.stat().st_mtime)


def _unique_path(folder: Path, base: str) -> Path:
    path = folder / f"{base}.md"
    n = 2
    while path.exists():
        path = folder / f"{base}-{n}.md"
        n += 1
    return path


class Vault:
    def __init__(self, root: Path):
        self.root = Path(root)
        if not self.root.is_dir():
            raise FileNotFoundError(f"Cofre não encontrado: {self.root}")
        self.lock = threading.RLock()
        for folder in (MEMORIAS, CONVERSAS, ANEXOS):
            (self.root / folder).mkdir(exist_ok=True)
        self.ensure_memory_ids()
        self.rebuild_indexes()

    def renew_memory_id(self, path: Path) -> str:
        """Troca o ID de uma memória (quando uma nota copiada no Obsidian ficou com o ID de outra)."""
        with self.lock:
            text = path.read_text(encoding="utf-8", errors="replace")
            match = _FM.match(text)
            meta = (yaml.safe_load(match.group(1)) or {}) if match else {}
            body = match.group(2) if match else text
            meta["id"] = new_id()
            path.write_text(frontmatter(meta) + body.lstrip("\n"), encoding="utf-8")
            return meta["id"]

    def ensure_memory_ids(self) -> int:
        """Dá um ID único (campo `id` no frontmatter) às memórias que ainda não têm, inclusive as que você criar
        à mão no Obsidian. O texto da nota não muda. É o que impede a sincronização de duplicar memórias."""
        count = 0
        with self.lock:
            for path in sorted((self.root / MEMORIAS).glob("*.md")):
                if path.name == INDEX:
                    continue
                text = path.read_text(encoding="utf-8", errors="replace")
                match = _FM.match(text)
                meta: dict = {}
                body = text
                if match:
                    try:
                        loaded = yaml.safe_load(match.group(1)) or {}
                    except yaml.YAMLError:
                        continue  # frontmatter quebrado: não mexe na nota
                    if not isinstance(loaded, dict):
                        continue
                    meta, body = loaded, match.group(2)
                if str(meta.get("id") or "").strip():
                    continue
                meta["id"] = new_id()
                path.write_text(frontmatter(meta) + body.lstrip("\n"), encoding="utf-8")
                count += 1
        return count

    # ---------- leitura ----------
    def iter_note_paths(self, include_conversations: bool = False) -> Iterator[Path]:
        """Notas que servem de conhecimento: as memórias e qualquer nota que você escrever no cofre."""
        for path in self.iter_paths((".md",), include_conversations):
            yield path

    def iter_paths(self, suffixes: tuple[str, ...], include_conversations: bool = False) -> Iterator[Path]:
        """Arquivos do cofre com essas extensões, sem pastas ocultas (.trash, .obsidian), índices e notas geradas."""
        for path in self.root.rglob("*"):
            if path.suffix.lower() not in suffixes or not path.is_file():
                continue
            rel = path.relative_to(self.root)
            if any(part.startswith(".") for part in rel.parts) or path.name == INDEX:
                continue
            if len(rel.parts) == 1 and path.name in GENERATED_NOTES:
                continue
            if not include_conversations and rel.parts[0] == CONVERSAS:
                continue
            yield path

    def memory_notes(self) -> list[Note]:
        folder = self.root / MEMORIAS
        return [parse_note(p) for p in sorted(folder.glob("*.md")) if p.name != INDEX]

    def rel(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    # ---------- escrita ----------
    def write_memory(
        self,
        title: str,
        text: str,
        kind: str,
        tags: list[str] | None = None,
        source: str | None = None,
        related: list[tuple[Path, str]] | None = None,
        when: dt.datetime | None = None,
        memory_id: str | None = None,
    ) -> Path:
        """memory_id: o ID único da memória (o celular manda o dele; sem ele, um novo é criado)."""
        kind = kind if kind in KIND_LABELS else "nota"
        title = clean_title(title)
        when = when or dt.datetime.now()
        with self.lock:
            path = _unique_path(self.root / MEMORIAS, f"{when:%Y-%m-%d}-{slugify(title)}")
            extra = [slugify(t, 30) for t in tags or [] if slugify(t, 30) != "nota"]
            meta = {
                "title": title,
                "date": when.date(),
                "tags": list(dict.fromkeys(["arion", "memoria", kind, *extra])),
                "tipo": kind,
            }
            if source:
                meta["fonte"] = source
            meta["id"] = memory_id or new_id()
            content = frontmatter(meta) + f"# {title}\n\n{text.strip()}\n"
            links = [md_link(path, p, t) for p, t in related or [] if p.exists()]
            if links:
                content += "\nRelated: " + ", ".join(links) + "\n"
            path.write_text(content, encoding="utf-8")
            self.rebuild_memory_index()
            return path

    def conversation_file(self, day: dt.date) -> tuple[Path, str]:
        """Arquivo de conversas do dia (criado se faltar, para que links para ele nunca quebrem)."""
        title = f"Conversas de {day:%d/%m/%Y}"
        path = self.root / CONVERSAS / f"{day:%Y-%m-%d}.md"
        with self.lock:
            if not path.exists():
                meta = {"title": title, "date": day, "tags": ["arion", "conversa"]}
                path.write_text(frontmatter(meta) + f"# {title}\n", encoding="utf-8")
                self.rebuild_conversation_index()
        return path, title

    def memory_by_id(self, memory_id: str) -> Path | None:
        """A nota da memória com esse ID (o mesmo no PC e no celular), ou None."""
        for note in self.memory_notes():
            if note.id == memory_id:
                return note.path
        return None

    def memory_path(self, name: str) -> Path:
        """Caminho de uma memória pelo nome do arquivo (sem pastas, para não sair de Memorias/)."""
        if not re.fullmatch(r"[A-Za-z0-9._-]+\.md", name) or name == INDEX:
            raise KeyError(name)
        path = self.root / MEMORIAS / name
        if not path.is_file():
            raise KeyError(name)
        return path

    def update_memory(self, path: Path, title: str, text: str, kind: str) -> Path:
        """Reescreve título, texto e tipo de uma memória, mantendo data, origem e links."""
        with self.lock:
            note = parse_note(path)
            kind = kind if kind in KIND_LABELS else note.kind
            title = clean_title(title)
            meta = dict(note.meta)
            old_tags = [t for t in meta.get("tags", []) if isinstance(t, str) and t not in KIND_LABELS and t not in ("arion", "memoria")]
            meta.update(title=title, tipo=kind, tags=list(dict.fromkeys(["arion", "memoria", kind, *old_tags])))
            related = [l for l in note.body.splitlines() if l.strip().startswith("Related:")]
            content = frontmatter(meta) + f"# {title}\n\n{text.strip()}\n"
            if related:
                content += "\n" + "\n".join(related) + "\n"
            path.write_text(content, encoding="utf-8")
            self.rebuild_memory_index()
            return path

    def trash_memory(self, path: Path) -> Path:
        """Move a memória para a lixeira do Obsidian (.trash), de onde dá para recuperar."""
        with self.lock:
            trash = self.root / ".trash"
            trash.mkdir(exist_ok=True)
            dest = _unique_path(trash, path.stem)
            shutil.move(str(path), dest)
            self.rebuild_memory_index()
            return dest

    def store_attachment(self, src: Path, original_name: str, when: dt.datetime | None = None) -> Path:
        """Move um arquivo enviado para a pasta Anexos do cofre, com nome único e sem espaços."""
        when = when or dt.datetime.now()
        stem, ext = Path(original_name).stem, Path(original_name).suffix.lower()
        ext = ext if re.fullmatch(r"\.[a-z0-9]{1,10}", ext) else ""
        with self.lock:
            base = f"{when:%Y-%m-%d}-{slugify(stem)}"
            dest = self.root / ANEXOS / f"{base}{ext}"
            n = 2
            while dest.exists():
                dest = self.root / ANEXOS / f"{base}-{n}{ext}"
                n += 1
            shutil.move(str(src), dest)
            self.rebuild_attachment_index()
            return dest

    def append_conversation(
        self,
        user_text: str,
        reply: str,
        when: dt.datetime | None = None,
        sources: list[tuple[str, str]] | None = None,
        attachments: list[tuple[str, Path]] | None = None,
        origin: str | None = None,
    ) -> Path:
        when = when or dt.datetime.now()
        with self.lock:
            path, _ = self.conversation_file(when.date())
            quoted = "\n".join(f"> {line}" if line else ">" for line in user_text.strip().splitlines())
            files = ""
            if attachments:
                files = "\n\nAnexos: " + ", ".join(md_link(path, p, name) for name, p in attachments)
            heading = f"{when:%H:%M}" + (f" · 📱 {origin}" if origin else "")
            chunk = f"\n## {heading}\n\n**Você:**\n\n{quoted}{files}\n\n**A.RION:**\n\n{reply.strip()}\n"
            if sources:
                chunk += "\nFontes: " + ", ".join(url_link(t, u) for t, u in sources) + "\n"
            with path.open("a", encoding="utf-8") as fh:
                fh.write(chunk)
            return path

    # ---------- índices (mapas de conteúdo) ----------
    def _writable_index(self, path: Path) -> bool:
        return not path.exists() or GENERATED in path.read_text(encoding="utf-8", errors="replace")

    def rebuild_indexes(self) -> None:
        with self.lock:
            self._write_root_index()
            self.rebuild_memory_index()
            self.rebuild_conversation_index()
            self.rebuild_attachment_index()

    def _write_root_index(self) -> None:
        """Cria o índice raiz. Se ele já existe (é seu), só acrescenta links de pastas que faltarem."""
        path = self.root / INDEX
        if path.exists():
            text = path.read_text(encoding="utf-8", errors="replace")
            missing = [f"- [{t}]({target}): {why}" for t, target, why in ROOT_LINKS if f"]({target})" not in text]
            if missing:
                path.write_text(text.rstrip("\n") + "\n" + "\n".join(missing) + "\n", encoding="utf-8")
            return
        content = (
            frontmatter({"title": "A.RION", "tags": ["arion", "index"]})
            + "# A.RION\n\n"
            + "Memória de longo prazo do assistente A.RION. Notas que você criar aqui também viram conhecimento dele.\n\n"
            + "".join(f"- [{t}]({target}): {why}\n" for t, target, why in ROOT_LINKS)
        )
        path.write_text(content, encoding="utf-8")

    def rebuild_attachment_index(self) -> None:
        path = self.root / ANEXOS / INDEX
        with self.lock:
            if not self._writable_index(path):
                return
            files = sorted((p for p in (self.root / ANEXOS).iterdir() if p.is_file() and p.name != INDEX), reverse=True)
            lines = [
                frontmatter({"title": "Anexos", "tags": ["arion", "index"]}).rstrip("\n"),
                GENERATED,
                "# Anexos",
                "",
                "Arquivos que você mandou para o A.RION analisar, do mais recente ao mais antigo.",
                "",
            ]
            for f in files:
                size = f.stat().st_size
                human = f"{size / 1048576:.1f} MB" if size >= 1048576 else f"{max(size // 1024, 1)} KB"
                lines.append(f"- {md_link(path, f, f.name)}: {f.suffix.lstrip('.').upper() or 'arquivo'}, {human}")
            lines += ["", "Up: [A.RION](../INDEX.md)"]
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    def rebuild_memory_index(self) -> None:
        path = self.root / MEMORIAS / INDEX
        with self.lock:
            if not self._writable_index(path):
                return
            groups: dict[str, list[Note]] = {k: [] for k in KIND_LABELS}
            for note in self.memory_notes():
                groups[note.kind].append(note)
            lines = [
                frontmatter({"title": "Memórias", "tags": ["arion", "index"]}).rstrip("\n"),
                GENERATED,
                "# Memórias",
                "",
                "O que o A.RION aprendeu com você. Cada nota é uma memória: edite ou apague à vontade.",
                "",
            ]
            for kind, label in KIND_LABELS.items():
                notes = sorted(groups[kind], key=lambda n: (n.date, n.path.name), reverse=True)
                if not notes:
                    continue
                lines += [f"## {label}", ""]
                lines += [f"- {md_link(path, n.path, n.title)}: {n.summary}" for n in notes]
                lines.append("")
            lines.append("Up: [A.RION](../INDEX.md)")
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    def rebuild_conversation_index(self) -> None:
        path = self.root / CONVERSAS / INDEX
        with self.lock:
            if not self._writable_index(path):
                return
            days = sorted((p for p in (self.root / CONVERSAS).glob("*.md") if p.name != INDEX), reverse=True)
            lines = [
                frontmatter({"title": "Conversas", "tags": ["arion", "index"]}).rstrip("\n"),
                GENERATED,
                "# Conversas",
                "",
                "Um arquivo por dia com tudo o que você e o A.RION conversaram, do mais recente ao mais antigo.",
                "",
            ]
            for day in days:
                try:
                    label = dt.date.fromisoformat(day.stem).strftime("%d/%m/%Y")
                except ValueError:
                    label = day.stem
                lines.append(f"- {md_link(path, day, label)}: conversas do dia {label}")
            lines += ["", "Up: [A.RION](../INDEX.md)"]
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")
