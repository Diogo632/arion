"""Check-in da noite: às 22h o A.RION pergunta como foi o dia (humor de 1 a 5 e uma nota opcional).

Um check-in por dia (ID "AAAA-MM-DD"); sincroniza com o celular. O resumo semanal das tarefas cruza o humor com as
tarefas (ex.: "nos dias com humor baixo, a academia não deu").
"""
from __future__ import annotations

import datetime as dt
import json
import re

SCHEMA = """
CREATE TABLE IF NOT EXISTS checkins (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL
);
"""
HOUR = "22:00"  # hora da pergunta
MOODS = {1: "péssimo", 2: "ruim", 3: "mais ou menos", 4: "bom", 5: "ótimo"}
EMOJI = {1: "😫", 2: "😕", 3: "😐", 4: "🙂", 5: "😄"}
WEEKDAY_SHORT = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"]


class CheckinError(ValueError):
    pass


class Checkins:
    def __init__(self, db):
        self.db = db
        with db.lock:
            db.conn.executescript(SCHEMA)

    def _changed(self, item_id: str, op: str = "upsert", origin: str = "pc", at: str | None = None) -> None:
        record = getattr(self.db, "record_change", None)
        if record:
            record("checkin", item_id, op, origin, at)

    def get(self, day: dt.date | str | None = None) -> dict | None:
        day_s = day if isinstance(day, str) else (day or dt.date.today()).isoformat()
        rows = self.db.query("SELECT data FROM checkins WHERE id = ?", (day_s[:10],))
        return json.loads(rows[0]["data"]) if rows else None

    def save(self, humor: int, nota: str = "", day: dt.date | str | None = None, origin: str = "pc", at: str | None = None) -> dict:
        try:
            humor = int(humor)
        except (TypeError, ValueError) as exc:
            raise CheckinError("Humor inválido: use de 1 (péssimo) a 5 (ótimo).") from exc
        if humor not in MOODS:
            raise CheckinError("Humor inválido: use de 1 (péssimo) a 5 (ótimo).")
        day_s = (day if isinstance(day, str) else (day or dt.date.today()).isoformat())[:10]
        item = {"id": day_s, "dia": day_s, "humor": humor, "nota": re.sub(r"\s+", " ", nota or "").strip()[:500],
                "em": dt.datetime.now().isoformat(timespec="seconds")}
        self.db.execute("INSERT OR REPLACE INTO checkins (id, data) VALUES (?, ?)", (day_s, json.dumps(item, ensure_ascii=False)))
        self._changed(day_s, origin=origin, at=at)
        return item

    def store(self, item: dict, origin: str, at: str | None) -> bool:
        """Check-in vindo do celular."""
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(item.get("id", ""))) or item.get("humor") not in MOODS:
            return False
        self.db.execute("INSERT OR REPLACE INTO checkins (id, data) VALUES (?, ?)", (item["id"], json.dumps(item, ensure_ascii=False)))
        self._changed(item["id"], origin=origin, at=at)
        return True

    def between(self, start: dt.date, end: dt.date) -> list[dict]:
        rows = self.db.query("SELECT data FROM checkins WHERE id >= ? AND id <= ? ORDER BY id", (start.isoformat(), end.isoformat()))
        return [json.loads(r["data"]) for r in rows]

    def week_text(self, start: dt.date) -> str:
        """Humor da semana em uma linha (para o resumo semanal)."""
        items = self.between(start, start + dt.timedelta(days=6))
        if not items:
            return ""
        parts = []
        for c in items:
            d = dt.date.fromisoformat(c["dia"])
            parts.append(f"{WEEKDAY_SHORT[d.weekday()]} {c['humor']}/5 ({MOODS[c['humor']]})" + (f": {c['nota'][:80]}" if c.get("nota") else ""))
        avg = sum(c["humor"] for c in items) / len(items)
        return f"Humor por dia (check-in da noite, média {avg:.1f}/5): " + "; ".join(parts)
