"""Backup diário do que não está no Obsidian: o banco (conversas, anexos registrados, aprendizado das memórias),
os modelos de ML (estilo e ranking) e a voz escolhida. Vai para uma pasta oculta dentro do cofre (.arion-backup),
que o OneDrive já sincroniza; o Obsidian ignora pastas que começam com ponto. Ficam as últimas 7 cópias.
"""
from __future__ import annotations

import logging
import sqlite3
import tempfile
import threading
import time
import zipfile
from pathlib import Path

log = logging.getLogger("airon.backup")

EXTRA_FILES = ("estilo.joblib", "style_policy.joblib", "memory_ranker.joblib", "voz.json", "perfil.json")
INTERVAL_S = 20 * 3600  # "diário": se o último tem mais de 20 h (o PC pode estar desligado na hora certa)


class Backup:
    def __init__(self, data_dir: Path, dest: Path, keep: int = 7):
        self.data_dir = Path(data_dir)
        self.dest = Path(dest)
        self.keep = keep
        self._lock = threading.Lock()
        self.last_error: str | None = None

    def files(self) -> list[Path]:
        return sorted(self.dest.glob("airon-*.zip"))

    def last(self) -> dict | None:
        files = self.files()
        if not files:
            return None
        newest = files[-1]
        stat = newest.stat()
        return {"arquivo": newest.name, "quando": stat.st_mtime, "tamanho": stat.st_size, "copias": len(files)}

    def due(self) -> bool:
        last = self.last()
        return last is None or time.time() - last["quando"] >= INTERVAL_S

    def run(self) -> Path:
        """Faz o backup agora. O banco é copiado pela API de backup do SQLite (cópia consistente mesmo em uso)."""
        with self._lock:
            self.dest.mkdir(parents=True, exist_ok=True)
            target = self.dest / f"airon-{time.strftime('%Y%m%d-%H%M%S')}.zip"
            with tempfile.TemporaryDirectory() as tmp:
                db_copy = Path(tmp) / "airon.db"
                source = self.data_dir / "airon.db"
                if source.exists():
                    src = sqlite3.connect(f"file:{source.as_posix()}?mode=ro", uri=True)
                    dst = sqlite3.connect(db_copy)
                    try:
                        src.backup(dst)
                    finally:
                        dst.close()
                        src.close()
                with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                    if db_copy.exists():
                        zf.write(db_copy, "airon.db")
                    for name in EXTRA_FILES:
                        path = self.data_dir / name
                        if path.exists():
                            zf.write(path, name)
            for old in self.files()[: -self.keep]:
                old.unlink(missing_ok=True)
            self.last_error = None
            log.info("Backup salvo em %s", target)
            return target

    def run_if_due(self) -> None:
        if not self.due():
            return
        try:
            self.run()
        except Exception as exc:  # backup com problema não pode derrubar o servidor
            self.last_error = str(exc)
            log.warning("Backup falhou: %s", exc)

    def start_daily(self) -> None:
        """Confere de hora em hora (e logo ao iniciar) se já passou um dia desde o último backup."""

        def loop() -> None:
            time.sleep(60)  # deixa o servidor terminar de subir
            while True:
                self.run_if_due()
                time.sleep(3600)

        threading.Thread(target=loop, name="arion-backup", daemon=True).start()
