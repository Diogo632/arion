"""Lembretes de verdade: "me lembra de pagar a luz sexta às 9h" vira um lembrete com data e hora.
Na hora, o app avisa (notificação do navegador, aviso na tela e voz). A lista também fica no Obsidian,
na nota Lembretes.md (pendentes com caixinha, e os concluídos).

Lembrete que repete ("todo dia às 5h", "seg a sex às 18h") guarda os dias da semana em `repeat` (0 = domingo):
depois de avisar (ou de ser concluído), ele passa para a próxima vez em vez de acabar."""
from __future__ import annotations

import datetime as dt
import json
import re
import threading
import uuid
from pathlib import Path

from .tasks import TaskError, days_text, parse_days, weekday

SCHEMA = """
CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    due_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    notified_at TEXT,
    done_at TEXT,
    repeat TEXT
);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(due_at);
"""
STALE_MIN = 120  # passou disso sem ninguém avisar (PC e app fechados): não toca mais, fica como atrasado na lista
WEEKDAYS = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]


class ReminderError(ValueError):
    pass


def clean_repeat(value) -> list[int] | None:
    try:
        return parse_days(value)
    except TaskError as exc:
        raise ReminderError(str(exc)) from exc


def next_due(due: dt.datetime, days: list[int], after: dt.datetime) -> dt.datetime:
    """A próxima vez (mesma hora) num dos dias da semana, depois de `after` (e nunca antes de `due`)."""
    start = max(due.date(), after.date())
    for i in range(8):
        day = start + dt.timedelta(days=i)
        cand = dt.datetime.combine(day, due.time())
        if weekday(day) in days and cand > after and cand >= due:
            return cand
    return due + dt.timedelta(days=7)


def parse_when(value: str, now: dt.datetime | None = None) -> dt.datetime:
    """Aceita "2026-11-21T15:00", "2026-11-21 15:00" ou "21/11/2026 15:00" (o modelo calcula a data a partir de
    "sexta às 9h" com a data de hoje, que está nas instruções dele)."""
    now = now or dt.datetime.now()
    text = value.strip().replace("h", ":").rstrip(":")
    text = re.sub(r"\s+", " ", text)
    for fmt in ("%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S", "%d/%m/%Y %H:%M", "%d/%m %H:%M", "%Y-%m-%d"):
        try:
            when = dt.datetime.strptime(text, fmt)
        except ValueError:
            continue
        if fmt == "%d/%m %H:%M":
            when = when.replace(year=now.year)
        if fmt == "%Y-%m-%d":
            when = when.replace(hour=9)  # só a data: avisa às 9h
        return when
    raise ReminderError(f"Data/hora inválida: '{value}'. Use o formato AAAA-MM-DDTHH:MM.")


def describe(when: dt.datetime, now: dt.datetime | None = None) -> str:
    now = now or dt.datetime.now()
    days = (when.date() - now.date()).days
    day = "hoje" if days == 0 else "amanhã" if days == 1 else "ontem" if days == -1 else (
        f"{WEEKDAYS[when.weekday()]} ({when:%d/%m})" if 1 < days < 7 else f"{when:%d/%m/%Y}"
    )
    return f"{day} às {when:%H:%M}"


class Reminders:
    def __init__(self, db, vault_root: Path | None = None):
        self.db = db
        self.vault_root = Path(vault_root) if vault_root else None
        self._lock = threading.Lock()
        with db.lock:
            db.conn.executescript(SCHEMA)
            cols = {r[1] for r in db.conn.execute("PRAGMA table_info(reminders)")}
            if "repeat" not in cols:  # bancos de antes dos lembretes que repetem
                db.conn.execute("ALTER TABLE reminders ADD COLUMN repeat TEXT")
                db.conn.commit()

    @staticmethod
    def _repeat(row) -> list[int] | None:
        try:
            value = row["repeat"]
        except (IndexError, KeyError):
            return None
        return json.loads(value) if value else None

    @classmethod
    def _item(cls, row, now: dt.datetime | None = None) -> dict:
        when = dt.datetime.fromisoformat(row["due_at"])
        repeat = cls._repeat(row)
        return {
            "id": row["id"],
            "texto": row["text"],
            "quando": row["due_at"],
            "quando_texto": describe(when, now) + (f" (repete {days_text(repeat)})" if repeat else ""),
            "repetir": repeat,
            "concluido": bool(row["done_at"]),
            "avisado": bool(row["notified_at"]),
            "atrasado": not row["done_at"] and when < (now or dt.datetime.now()),
        }

    def add(self, text: str, when: dt.datetime | str, repeat=None) -> dict:
        text = " ".join(text.split())
        if not text:
            raise ReminderError("O lembrete precisa de um texto.")
        due = parse_when(when) if isinstance(when, str) else when
        days = clean_repeat(repeat)
        now_dt = dt.datetime.now()
        if days:
            # repete: começa na primeira vez que ainda não passou
            due = next_due(due, days, max(now_dt - dt.timedelta(minutes=5), due - dt.timedelta(seconds=1)))
        elif due < now_dt - dt.timedelta(minutes=5):
            raise ReminderError(f"Essa hora já passou ({due:%d/%m/%Y %H:%M}). Confira a data.")
        rid = uuid.uuid4().hex[:8]
        now = now_dt.isoformat(timespec="seconds")
        self.db.execute(
            "INSERT INTO reminders (id, text, due_at, created_at, repeat) VALUES (?, ?, ?, ?, ?)",
            (rid, text, due.isoformat(timespec="minutes"), now, json.dumps(days) if days else None),
        )
        self._changed(rid)
        self.export()
        return self.get(rid)

    def _changed(self, rid: str, op: str = "upsert") -> None:
        record = getattr(self.db, "record_change", None)
        if record:
            record("reminder", rid, op)

    def _row(self, rid: str):
        rows = self.db.query("SELECT * FROM reminders WHERE id = ?", (rid,))
        if not rows:
            raise KeyError(rid)
        return rows[0]

    def get(self, rid: str) -> dict:
        return self._item(self._row(rid))

    def update(self, rid: str, text: str | None = None, when: str | None = None, repeat=None) -> dict:
        """Muda texto, data/hora e/ou a repetição ("" ou [] em repeat = deixa de repetir)."""
        row = self._row(rid)
        new_text = " ".join((text or "").split()) or row["text"]
        due = parse_when(when) if when and when.strip() else dt.datetime.fromisoformat(row["due_at"])
        days = self._repeat(row) if repeat is None else clean_repeat(repeat)
        now = dt.datetime.now()
        if days:
            due = next_due(due, days, max(now - dt.timedelta(minutes=5), due - dt.timedelta(seconds=1)))
        elif when and due < now - dt.timedelta(minutes=5):
            raise ReminderError(f"Essa hora já passou ({due:%d/%m/%Y %H:%M}). Confira a data.")
        self.db.execute(
            "UPDATE reminders SET text = ?, due_at = ?, repeat = ?, notified_at = NULL, done_at = NULL WHERE id = ?",
            (new_text, due.isoformat(timespec="minutes"), json.dumps(days) if days else None, rid),
        )
        self._changed(rid)
        self.export()
        return self.get(rid)

    def delete_many(self, ids: list[str]) -> tuple[list[dict], list[str]]:
        """Apaga vários de uma vez; devolve (apagados, ids não encontrados)."""
        done, missing = [], []
        for rid in dict.fromkeys(i.strip() for i in ids if i and i.strip()):
            try:
                item = self.get(rid)
            except KeyError:
                missing.append(rid)
                continue
            self.db.execute("DELETE FROM reminders WHERE id = ?", (rid,))
            self._changed(rid, "delete")
            done.append(item)
        if done:
            self.export()
        return done, missing

    def list(self, include_done: bool = False, limit: int = 100) -> list[dict]:
        where = "" if include_done else "WHERE done_at IS NULL"
        rows = self.db.query(f"SELECT * FROM reminders {where} ORDER BY done_at IS NOT NULL, due_at LIMIT ?", (limit,))
        now = dt.datetime.now()
        return [self._item(r, now) for r in rows]

    def claim_due(self) -> list[dict]:
        """Lembretes que chegaram na hora e ainda não foram avisados; já marca como avisados (um aparelho avisa).
        Os que passaram há mais de 2 h (ninguém estava com o app aberto) não tocam: viram "atrasado" em silêncio,
        em vez de dispararem todos juntos quando o app abre dias depois."""
        with self._lock:
            now = dt.datetime.now()
            rows = self.db.query(
                "SELECT * FROM reminders WHERE done_at IS NULL AND notified_at IS NULL AND due_at <= ? ORDER BY due_at",
                (now.isoformat(timespec="minutes"),),
            )
            out = []
            stale = now - dt.timedelta(minutes=STALE_MIN)
            for r in rows:
                if dt.datetime.fromisoformat(r["due_at"]) >= stale:
                    out.append(self._item(r, now))
                if days := self._repeat(r):
                    # repete: já fica pronto para a próxima vez
                    nxt = next_due(dt.datetime.fromisoformat(r["due_at"]), days, now)
                    self.db.execute("UPDATE reminders SET due_at = ?, notified_at = NULL WHERE id = ?", (nxt.isoformat(timespec="minutes"), r["id"]))
                else:
                    self.db.execute("UPDATE reminders SET notified_at = ? WHERE id = ?", (now.isoformat(timespec="seconds"), r["id"]))
                self._changed(r["id"])  # o celular fica sabendo que já foi avisado
            if any(self._repeat(r) for r in rows):
                self.export()
            return out

    def complete(self, rid: str) -> dict:
        row = self._row(rid)
        if days := self._repeat(row):
            # repete: "feito" vale para esta vez; o lembrete segue para a próxima (para parar de vez, apague)
            due = dt.datetime.fromisoformat(row["due_at"])
            nxt = next_due(due, days, max(dt.datetime.now(), due))
            self.db.execute("UPDATE reminders SET due_at = ?, notified_at = NULL WHERE id = ?", (nxt.isoformat(timespec="minutes"), rid))
        else:
            self.db.execute("UPDATE reminders SET done_at = ? WHERE id = ?", (dt.datetime.now().isoformat(timespec="seconds"), rid))
        self._changed(rid)
        self.export()
        return self.get(rid)

    def delete(self, rid: str) -> None:
        self.get(rid)
        self.db.execute("DELETE FROM reminders WHERE id = ?", (rid,))
        self._changed(rid, "delete")
        self.export()

    def today(self) -> list[dict]:
        end = (dt.date.today() + dt.timedelta(days=1)).isoformat()
        rows = self.db.query("SELECT * FROM reminders WHERE done_at IS NULL AND due_at < ? ORDER BY due_at", (end,))
        return [self._item(r) for r in rows]

    def export(self) -> None:
        """Nota Lembretes.md no cofre (reescrita a cada mudança)."""
        if not self.vault_root:
            return
        pending = self.list()
        done = [r for r in self.list(include_done=True, limit=200) if r["concluido"]][:30]
        lines = [
            "---", "title: Lembretes", "tags: [arion, lembretes]", "---",
            "<!-- gerado pelo A.RION: editar aqui não muda os lembretes; use o app ou peça ao A.RION -->",
            "# Lembretes", "", "## Pendentes", "",
        ]
        lines += [
            f"- [ ] {r['texto']} — {r['quando'].replace('T', ' ')}" + (f" (repete {days_text(r['repetir'])})" if r["repetir"] else "")
            for r in pending
        ] or ["(nenhum)"]
        lines += ["", "## Concluídos", ""]
        lines += [f"- [x] {r['texto']} — {r['quando'].replace('T', ' ')}" for r in done] or ["(nenhum)"]
        lines += ["", "Up: [A.RION](INDEX.md)", ""]
        try:
            (self.vault_root / "Lembretes.md").write_text("\n".join(lines), encoding="utf-8")
        except OSError:
            pass
