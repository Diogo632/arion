"""Arquivos enviados pelo app para o A.RION analisar.

Cada arquivo é guardado na pasta Anexos do cofre e preparado de um destes jeitos:
- texto: Word, Excel, PowerPoint, ZIP, código, CSV, JSON, Markdown... (lidos aqui no PC);
- mídia: imagens, PDF, áudio e vídeo vão para a Files API do Gemini, que enxerga e ouve o conteúdo
  (GIF, BMP e TIFF viram PNG antes). Se o envio falhar, arquivos pequenos vão junto da mensagem;
- binário: tipos que não dá para ler (executáveis etc.): o A.RION recebe só nome, tipo e tamanho.
"""
from __future__ import annotations

import datetime as dt
import logging
import mimetypes
import uuid
import zipfile
from pathlib import Path
from typing import BinaryIO

from .db import Database, now_iso
from .llm import LLM, FilePart
from .vault import Vault

log = logging.getLogger("airon.files")

TEXT_LIMIT = 150_000  # caracteres de texto extraído por arquivo
READ_LIMIT = 8_000_000  # bytes lidos de um arquivo de texto
INLINE_LIMIT = 15 * 1024 * 1024  # maior arquivo enviado junto da mensagem quando a Files API falha
GEMINI_IMAGES = {"image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"}
CONVERT_IMAGES = {"image/gif", "image/bmp", "image/x-ms-bmp", "image/tiff", "image/x-icon", "image/vnd.microsoft.icon"}
EXTRA_MIME = {
    ".md": "text/markdown",
    ".ts": "text/plain",
    ".tsx": "text/plain",
    ".jsx": "text/plain",
    ".webp": "image/webp",
    ".heic": "image/heic",
    ".heif": "image/heif",
    ".m4a": "audio/mp4",
    ".opus": "audio/ogg",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


class UploadTooLarge(ValueError):
    pass


class UnknownAttachment(KeyError):
    pass


def human_size(n: int) -> str:
    if n < 1024:
        return f"{n} bytes"
    for unit in ("KB", "MB", "GB"):
        n /= 1024
        if n < 1024 or unit == "GB":
            return f"{n:.1f} {unit}".replace(".", ",")
    return f"{n} bytes"


def guess_mime(name: str, declared: str | None) -> str:
    ext = Path(name).suffix.lower()
    if ext in EXTRA_MIME:
        return EXTRA_MIME[ext]
    declared = (declared or "").split(";")[0].strip().lower()
    if declared and declared != "application/octet-stream":
        return declared
    return mimetypes.guess_type(name)[0] or "application/octet-stream"


def decode_text(data: bytes) -> str | None:
    if b"\x00" in data[:8192]:
        return None
    for encoding in ("utf-8", "cp1252"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return None


def _truncate(text: str) -> str:
    return text if len(text) <= TEXT_LIMIT else text[:TEXT_LIMIT] + "\n[... arquivo cortado: grande demais ...]"


# ---------- leitores de formatos ----------
def read_docx(path: Path) -> str:
    import docx

    document = docx.Document(str(path))
    parts = [p.text for p in document.paragraphs if p.text.strip()]
    for table in document.tables:
        for row in table.rows:
            parts.append(" | ".join(cell.text.strip() for cell in row.cells))
    return "\n".join(parts)


def read_xlsx(path: Path) -> str:
    from openpyxl import load_workbook

    workbook = load_workbook(str(path), read_only=True, data_only=True)
    out = []
    for sheet in workbook.worksheets:
        out.append(f"## Planilha: {sheet.title}")
        for i, row in enumerate(sheet.iter_rows(values_only=True)):
            if i >= 2000:
                out.append("[... mais linhas ...]")
                break
            if any(v is not None for v in row):
                out.append("\t".join("" if v is None else str(v) for v in row))
    workbook.close()
    return "\n".join(out)


def read_pptx(path: Path) -> str:
    from pptx import Presentation

    presentation = Presentation(str(path))
    out = []
    for i, slide in enumerate(presentation.slides, 1):
        out.append(f"## Slide {i}")
        for shape in slide.shapes:
            if shape.has_text_frame and shape.text_frame.text.strip():
                out.append(shape.text_frame.text.strip())
        if slide.has_notes_slide:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                out.append(f"(notas do apresentador) {notes}")
    return "\n".join(out)


def read_zip(path: Path) -> str:
    with zipfile.ZipFile(path) as archive:
        infos = archive.infolist()
        lines = [f"Arquivo compactado com {len(infos)} itens:"]
        lines += [f"- {i.filename} ({human_size(i.file_size)})" for i in infos[:300]]
        budget = TEXT_LIMIT
        for info in infos:
            if info.is_dir() or info.file_size > 500_000 or budget <= 0:
                continue
            with archive.open(info) as fh:
                text = decode_text(fh.read(500_001))  # lê no máximo 500 KB, mesmo se o cabeçalho mentir
            if text:
                chunk = f"\n--- {info.filename} ---\n{text[:budget]}"
                lines.append(chunk)
                budget -= len(chunk)
    return "\n".join(lines)


READERS = {".docx": read_docx, ".xlsx": read_xlsx, ".xlsm": read_xlsx, ".pptx": read_pptx, ".zip": read_zip}


def is_media(mime: str) -> bool:
    return mime in GEMINI_IMAGES or mime in CONVERT_IMAGES or mime == "application/pdf" or mime.startswith(("audio/", "video/"))


class FileStore:
    def __init__(self, vault: Vault, db: Database, llm: LLM, data_dir: Path, max_bytes: int):
        self.vault = vault
        self.db = db
        self.llm = llm
        self.tmp_dir = data_dir / "uploads"
        self.cache_dir = data_dir / "cache"
        self.max_bytes = max_bytes

    # ---------- recebimento ----------
    def save(
        self,
        stream: BinaryIO,
        filename: str | None,
        declared_mime: str | None,
        attachment_id: str | None = None,
        upload: bool = True,
        origin: str = "pc",
    ) -> dict:
        """Guarda um arquivo no cofre. upload=False (arquivos que vêm da sincronização do celular) não envia
        a mídia ao Gemini agora; se ela for usada numa conversa no PC, vai junto da mensagem."""
        name = (Path(filename or "arquivo").name or "arquivo")[:150]
        self.tmp_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.tmp_dir / uuid.uuid4().hex
        size = 0
        try:
            with tmp.open("wb") as out:
                while chunk := stream.read(1024 * 1024):
                    size += len(chunk)
                    if size > self.max_bytes:
                        raise UploadTooLarge(f"O limite é {human_size(self.max_bytes)} por arquivo.")
                    out.write(chunk)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
        mime = guess_mime(name, declared_mime)
        path = self.vault.store_attachment(tmp, name)
        att = {
            "id": attachment_id or uuid.uuid4().hex,
            "name": name,
            "mime": mime,
            "size": size,
            "path": self.vault.rel(path),
            "kind": "binario",
            "created_at": now_iso(),
        }
        self._prepare(att, path, upload)
        self.db.add_attachment(att, origin)
        return att

    def _prepare(self, att: dict, path: Path, upload: bool = True) -> None:
        ext = Path(att["name"]).suffix.lower()
        if ext in READERS:
            try:
                att["text"] = _truncate(READERS[ext](path))
                att["kind"] = "texto"
                return
            except Exception as exc:
                log.warning("Não consegui ler %s como %s: %s", att["name"], ext, exc)
        if is_media(att["mime"]):
            att["kind"] = "midia"
            if upload:
                self._upload(att, path)
            return
        with path.open("rb") as fh:
            text = decode_text(fh.read(READ_LIMIT))
        if text is not None:
            att["text"] = _truncate(text)
            att["kind"] = "texto"

    def _media_source(self, att: dict, path: Path) -> tuple[Path, str]:
        if att["mime"] not in CONVERT_IMAGES:
            return path, att["mime"]
        from PIL import Image

        self.cache_dir.mkdir(parents=True, exist_ok=True)
        png = self.cache_dir / f"{att['id']}.png"
        if not png.exists():
            with Image.open(path) as image:
                image.convert("RGBA").save(png, "PNG")
        return png, "image/png"

    def _upload(self, att: dict, path: Path) -> None:
        try:
            src, mime = self._media_source(att, path)
        except Exception as exc:
            log.warning("Não consegui converter a imagem %s: %s", att["name"], exc)
            att["kind"] = "binario"
            return
        att["gemini_mime"] = mime
        try:
            info = self.llm.upload_file(src, mime, att["name"])
            att.update(gemini_uri=info["uri"], gemini_mime=info["mime"], gemini_name=info["name"], expires_at=info["expires_at"])
        except Exception as exc:
            log.warning("Envio de %s para o Gemini falhou (%s); vai junto da mensagem se couber", att["name"], exc)
            if src.stat().st_size > INLINE_LIMIT:
                att["kind"] = "binario"

    # ---------- uso na conversa ----------
    def get(self, attachment_id: str) -> dict:
        att = self.db.get_attachment(attachment_id)
        if att is None:
            raise UnknownAttachment(attachment_id)
        return att

    def _expired(self, att: dict) -> bool:
        if not att.get("expires_at"):
            return False
        try:
            expires = dt.datetime.fromisoformat(att["expires_at"])
        except ValueError:
            return True
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=dt.timezone.utc)
        return expires - dt.timedelta(hours=1) < dt.datetime.now(dt.timezone.utc)

    def part(self, att: dict) -> FilePart:
        description = f"{att['name']} ({att['mime']}, {human_size(att['size'])})"
        if att["kind"] == "texto":
            return FilePart(att["name"], description, text=att["text"])
        if att["kind"] == "midia":
            path = self.vault.root / att["path"]
            if att.get("gemini_uri") and self._expired(att) and path.exists():
                att = self._reupload(att, path)  # a Files API apaga depois de 48 h; o original está no cofre
            if att.get("gemini_uri") and not self._expired(att):
                return FilePart(att["name"], description, uri=att["gemini_uri"], mime=att["gemini_mime"])
            if path.exists():
                src, mime = self._media_source(att, path)
                if src.stat().st_size <= INLINE_LIMIT:
                    return FilePart(att["name"], description, mime=mime, inline_path=str(src))
        return FilePart(att["name"], description)

    def _reupload(self, att: dict, path: Path) -> dict:
        att = dict(att, gemini_uri=None, expires_at=None)
        self._upload(att, path)
        self.db.update_attachment(
            att["id"], gemini_uri=att.get("gemini_uri"), gemini_mime=att.get("gemini_mime"),
            gemini_name=att.get("gemini_name"), expires_at=att.get("expires_at"), kind=att["kind"],
        )
        return att

    def summary(self, att: dict) -> str:
        kind = {"texto": "lido como texto", "midia": "enviado ao Gemini", "binario": "só nome e tipo"}[att["kind"]]
        return f"{human_size(att['size'])} · {kind}"
