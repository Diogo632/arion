"""Backup diário do banco e dos modelos de ML."""
from __future__ import annotations

import os
import sqlite3
import time
import zipfile

from airon.backup import INTERVAL_S, Backup


def make_data(tmp_path):
    data = tmp_path / "data"
    data.mkdir()
    db = sqlite3.connect(data / "airon.db")
    db.execute("CREATE TABLE messages (id TEXT, text TEXT)")
    db.execute("INSERT INTO messages VALUES ('1', 'oi')")
    db.commit()  # conexão continua aberta, como no servidor
    (data / "style_policy.joblib").write_bytes(b"modelo")
    return data, db


def test_backup_has_a_consistent_copy_of_the_database(tmp_path):
    data, db = make_data(tmp_path)
    backup = Backup(data, tmp_path / "cofre" / ".arion-backup")
    assert backup.due() and backup.last() is None
    target = backup.run()
    with zipfile.ZipFile(target) as zf:
        assert set(zf.namelist()) == {"airon.db", "style_policy.joblib"}
        zf.extract("airon.db", tmp_path / "restaurado")
    restored = sqlite3.connect(tmp_path / "restaurado" / "airon.db")
    assert restored.execute("SELECT text FROM messages").fetchone() == ("oi",)
    assert not backup.due() and backup.last()["copias"] == 1
    db.close()


def test_keeps_only_the_last_copies_and_runs_again_after_a_day(tmp_path):
    data, db = make_data(tmp_path)
    backup = Backup(data, tmp_path / "bkp", keep=3)
    for i in range(5):
        path = backup.dest / f"airon-2026010{i}-000000.zip"
        backup.dest.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"velho")
        os.utime(path, (time.time() - INTERVAL_S - 100, time.time() - INTERVAL_S - 100))
    assert backup.due()
    backup.run_if_due()
    names = [p.name for p in backup.files()]
    assert len(names) == 3 and names[-1].startswith("airon-2026") and "airon-20260100-000000.zip" not in names
    db.close()
