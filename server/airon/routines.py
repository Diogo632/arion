"""Rotinas: tarefas que o A.RION faz sozinho em horários marcados ("todo dia às 16h, entre no site X e veja Y").

Cada rotina tem nome, instruções (o pedido, com detalhes), agenda (dias da semana e horário, ou "a cada N horas" a
partir de um horário) e, opcionalmente, um projeto (cujas instruções ela segue).

Quem roda (automático, sem rodar duas vezes):
- o PC roda na hora marcada, se estiver ligado (com todas as ferramentas, inclusive o navegador);
- se o PC estiver desligado no horário, o celular roda no lugar (sem o navegador), quando o Android deixar.
Cada execução tem o ID "rotina|horário": a mesma execução feita dos dois lados vira uma só na sincronização.

Para onde vai o resultado:
- uma nota no Obsidian por rotina (Rotinas/<nome>.md), com uma seção por execução (a mais nova no topo);
- a tela da rotina no app (histórico), o resumo do dia ("Rotinas de hoje") e um aviso no app quando termina.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Callable

log = logging.getLogger("airon.routines")

SCHEMA = """
CREATE TABLE IF NOT EXISTS routines (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS routine_runs (
    id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL,
    slot TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_routine_runs ON routine_runs(routine_id, finished_at);
"""

MAX_ROUTINES = 12
MIN_HOURS, MAX_HOURS = 1, 12
WINDOW_MIN = 10  # o PC roda um horário até 10 min depois dele (ex.: o servidor estava reiniciando)
WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"]  # 0 = domingo (igual ao app)
SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"]
FOLDER = "Rotinas"


class RoutineError(ValueError):
    """Rotina inválida (mensagem pronta para o app)."""


def _now() -> dt.datetime:
    return dt.datetime.now().replace(second=0, microsecond=0)


def _weekday(d: dt.date) -> int:
    return (d.weekday() + 1) % 7  # Python: segunda = 0; aqui: domingo = 0


def clean_agenda(agenda: dict) -> dict:
    """Valida e normaliza a agenda: {"tipo": "dias", "hora": "16:00", "dias": [1, 2, 3, 4, 5]} ou
    {"tipo": "intervalo", "hora": "08:00", "horas": 2, "dias": [...]}. Sem dias = todos."""
    tipo = agenda.get("tipo") if agenda.get("tipo") in ("dias", "intervalo") else "dias"
    hora = str(agenda.get("hora") or "").strip()
    if not re.fullmatch(r"([01]?\d|2[0-3]):[0-5]\d", hora):
        raise RoutineError("Horário inválido. Use HH:MM (ex.: 16:00).")
    hora = f"{int(hora.split(':')[0]):02d}:{hora.split(':')[1]}"
    raw = agenda.get("dias")
    dias = sorted({int(d) for d in (range(7) if raw is None else raw) if str(d).isdigit() and 0 <= int(d) <= 6})
    if not dias:
        raise RoutineError("Escolha pelo menos um dia da semana.")
    out = {"tipo": tipo, "hora": hora, "dias": dias}
    if tipo == "intervalo":
        try:
            horas = int(agenda.get("horas") or 0)
        except (TypeError, ValueError):
            horas = 0
        if not MIN_HOURS <= horas <= MAX_HOURS:
            raise RoutineError(f"O intervalo vai de {MIN_HOURS} a {MAX_HOURS} horas.")
        out["horas"] = horas
    return out


def slots_on(agenda: dict, day: dt.date) -> list[dt.datetime]:
    """Os horários da rotina num dia (vazio se o dia não está na agenda)."""
    if _weekday(day) not in agenda.get("dias", range(7)):
        return []
    h, m = (int(x) for x in agenda["hora"].split(":"))
    first = dt.datetime.combine(day, dt.time(h, m))
    if agenda.get("tipo") != "intervalo":
        return [first]
    out, t = [], first
    while t.date() == day:
        out.append(t)
        t += dt.timedelta(hours=agenda["horas"])
    return out


def last_slot(agenda: dict, now: dt.datetime | None = None) -> dt.datetime | None:
    """O horário mais recente que já chegou hoje (ou None)."""
    now = now or _now()
    past = [s for s in slots_on(agenda, now.date()) if s <= now]
    return past[-1] if past else None


def next_slot(agenda: dict, now: dt.datetime | None = None) -> dt.datetime | None:
    now = now or _now()
    for offset in range(8):
        for s in slots_on(agenda, now.date() + dt.timedelta(days=offset)):
            if s > now:
                return s
    return None


def describe(agenda: dict) -> str:
    dias = agenda.get("dias") or list(range(7))
    if len(dias) == 7:
        when = "todo dia"
    elif dias == [1, 2, 3, 4, 5]:
        when = "de segunda a sexta"
    elif dias == [0, 6]:
        when = "nos fins de semana"
    else:
        names = [SHORT[d] for d in dias]
        when = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " e " + names[-1]
    if agenda.get("tipo") == "intervalo":
        return f"{when}, a cada {agenda['horas']} h a partir das {agenda['hora']}"
    return f"{when} às {agenda['hora']}"


def slot_key(slot: dt.datetime | str) -> str:
    return slot if isinstance(slot, str) else slot.strftime("%Y-%m-%dT%H:%M")


def run_id(routine_id: str, slot: dt.datetime | str) -> str:
    return f"{routine_id}|{slot_key(slot)}"


def _safe_name(name: str) -> str:
    return re.sub(r'[\\/:*?"<>|#^\[\]]+', " ", name).strip()[:80] or "Rotina"


class Routines:
    def __init__(self, db, vault_root: Path | None = None):
        self.db = db
        self.vault_root = Path(vault_root) if vault_root else None
        self._lock = threading.Lock()
        with db.lock:
            db.conn.executescript(SCHEMA)

    def _changed(self, entity: str, item_id: str, op: str = "upsert", origin: str = "pc", at: str | None = None) -> None:
        record = getattr(self.db, "record_change", None)
        if record:
            record(entity, item_id, op, origin, at)

    # ---------------- rotinas ----------------
    def view(self, routine: dict) -> dict:
        """A rotina como o app mostra: com a agenda em texto, o próximo horário e a última execução."""
        last = self.runs(routine["id"], limit=1)
        nxt = next_slot(routine["agenda"]) if routine.get("ativa", True) else None
        return {
            **routine,
            "agenda_texto": describe(routine["agenda"]),
            "proxima": slot_key(nxt) if nxt else None,
            "ultima": last[0] if last else None,
        }

    def list(self) -> list[dict]:
        rows = self.db.query("SELECT data FROM routines")
        items = [json.loads(r["data"]) for r in rows]
        return [self.view(r) for r in sorted(items, key=lambda r: r.get("nome", "").lower())]

    def get(self, routine_id: str) -> dict:
        rows = self.db.query("SELECT data FROM routines WHERE id = ?", (routine_id,))
        if not rows:
            raise KeyError(routine_id)
        return json.loads(rows[0]["data"])

    def save(self, data: dict, origin: str = "pc", at: str | None = None) -> dict:
        """Cria (sem id) ou atualiza uma rotina."""
        nome = re.sub(r"\s+", " ", str(data.get("nome") or "")).strip()[:80]
        instrucoes = str(data.get("instrucoes") or "").strip()[:4000]
        if not nome:
            raise RoutineError("Dê um nome à rotina.")
        if len(instrucoes) < 5:
            raise RoutineError("Escreva o que o A.RION deve fazer.")
        routine_id = str(data.get("id") or "").strip() or uuid.uuid4().hex
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", routine_id):
            raise RoutineError("ID de rotina inválido.")
        exists = bool(self.db.query("SELECT 1 FROM routines WHERE id = ?", (routine_id,)))
        if not exists and len(self.db.query("SELECT id FROM routines")) >= MAX_ROUTINES:
            raise RoutineError(f"No máximo {MAX_ROUTINES} rotinas (cada execução gasta cota das IAs).")
        old = self.get(routine_id) if exists else {}
        routine = {
            "id": routine_id,
            "nome": nome,
            "instrucoes": instrucoes,
            "agenda": clean_agenda(data.get("agenda") or {}),
            "projeto": (re.sub(r"\s+", " ", str(data.get("projeto") or "")).strip()[:60] or None),
            "ativa": bool(data.get("ativa", True)),
            "criada_em": old.get("criada_em") or str(data.get("criada_em") or "") or _now().isoformat(timespec="seconds"),
        }
        self.db.execute(
            "INSERT OR REPLACE INTO routines (id, data, updated_at) VALUES (?, ?, ?)",
            (routine_id, json.dumps(routine, ensure_ascii=False), _now().isoformat(timespec="seconds")),
        )
        self._changed("routine", routine_id, origin=origin, at=at)
        return routine

    def delete(self, routine_id: str, origin: str = "pc", at: str | None = None) -> None:
        self.get(routine_id)
        self.db.execute("DELETE FROM routines WHERE id = ?", (routine_id,))
        self._changed("routine", routine_id, "delete", origin, at)  # o histórico (e a nota no Obsidian) fica

    # ---------------- execuções ----------------
    def runs(self, routine_id: str | None = None, limit: int = 30, since: str | None = None) -> list[dict]:
        where, params = [], []
        if routine_id:
            where.append("routine_id = ?")
            params.append(routine_id)
        if since:
            where.append("finished_at > ?")
            params.append(since)
        sql = "SELECT data FROM routine_runs" + (" WHERE " + " AND ".join(where) if where else "")
        rows = self.db.query(sql + " ORDER BY finished_at DESC LIMIT ?", (*params, limit))
        return [json.loads(r["data"]) for r in rows]

    def runs_today(self) -> list[dict]:
        today = dt.date.today().isoformat()
        return [r for r in self.runs(limit=60) if str(r.get("fim", "")).startswith(today)]

    def has_run(self, item_id: str) -> bool:
        return bool(self.db.query("SELECT 1 FROM routine_runs WHERE id = ?", (item_id,)))

    def add_run(self, run: dict, origin: str = "pc", at: str | None = None) -> bool:
        """Guarda uma execução (do PC ou vinda do celular) e escreve na nota do Obsidian. False se já existia."""
        with self._lock:
            if self.has_run(run["id"]):
                return False
            finished = str(run.get("fim") or _now().isoformat(timespec="seconds"))
            self.db.execute(
                "INSERT INTO routine_runs (id, routine_id, slot, finished_at, data) VALUES (?, ?, ?, ?, ?)",
                (run["id"], run["rotina_id"], run.get("slot", ""), finished, json.dumps(run, ensure_ascii=False)),
            )
        self._changed("routine_run", run["id"], origin=origin, at=at)
        self._write_note(run)
        return True

    def note_path(self, name: str) -> Path | None:
        return self.vault_root / FOLDER / f"{_safe_name(name)}.md" if self.vault_root else None

    def _write_note(self, run: dict) -> None:
        """Nota da rotina no Obsidian: uma seção por execução, a mais nova logo abaixo do cabeçalho."""
        path = self.note_path(run.get("rotina_nome") or "Rotina")
        if path is None:
            return
        try:
            path.parent.mkdir(exist_ok=True)
            when = dt.datetime.fromisoformat(str(run.get("fim"))[:19])
            where = "📱 celular" if run.get("executor") == "celular" else "PC"
            status = "" if run.get("status") == "ok" else " · ⚠️ não terminou"
            sources = "".join(f"\n- [{s.get('title') or s.get('url')}]({s.get('url')})" for s in run.get("fontes") or [] if s.get("url"))
            section = (
                f"## {when:%d/%m/%Y %H:%M} · {where}{status}\n\n{str(run.get('resultado') or '').strip()}\n"
                + (f"\nFontes:{sources}\n" if sources else "")
            )
            if path.exists():
                text = path.read_text(encoding="utf-8")
                marker = "\n## "
                cut = text.find(marker)
                text = (text[:cut] + "\n" + section + text[cut:]) if cut >= 0 else (text.rstrip() + "\n\n" + section)
            else:
                text = (
                    f"---\ntitle: \"Rotina: {run.get('rotina_nome')}\"\ntags: [arion, rotina]\n---\n"
                    "<!-- gerado pelo A.RION: cada execução da rotina entra aqui, a mais nova no topo -->\n"
                    f"# Rotina: {run.get('rotina_nome')}\n\n{run.get('instrucoes', '').strip()}\n\n{section}"
                )
            path.write_text(text, encoding="utf-8")
        except (OSError, ValueError) as exc:
            log.warning("Não consegui escrever a nota da rotina: %s", exc)

    # ---------------- agenda do PC ----------------
    def due(self, now: dt.datetime | None = None) -> list[tuple[dict, dt.datetime]]:
        """Rotinas cujo horário chegou agora (nos últimos WINDOW_MIN minutos) e ainda não rodaram."""
        now = now or _now()
        out = []
        for row in self.db.query("SELECT data FROM routines"):
            routine = json.loads(row["data"])
            if not routine.get("ativa", True):
                continue
            slot = last_slot(routine["agenda"], now)
            if slot and now - slot <= dt.timedelta(minutes=WINDOW_MIN) and not self.has_run(run_id(routine["id"], slot)):
                out.append((routine, slot))
        return out


class RoutineRunner:
    """Confere a agenda a cada 30 s e roda as rotinas do horário, uma de cada vez, numa thread própria."""

    def __init__(self, routines: Routines, execute: Callable[[dict, str, str], dict], interval_s: float = 30):
        self.routines = routines
        self.execute = execute  # (rotina, slot, executor) -> execução
        self.interval_s = interval_s
        self._running: set[str] = set()
        self._lock = threading.Lock()

    def start(self) -> None:
        threading.Thread(target=self._loop, name="airon-rotinas", daemon=True).start()

    def _loop(self) -> None:
        while True:
            try:
                for routine, slot in self.routines.due():
                    self.run(routine, slot_key(slot))
            except Exception:  # noqa: BLE001 - a agenda não pode parar por causa de uma rotina
                log.exception("Erro na agenda das rotinas")
            time.sleep(self.interval_s)

    def run(self, routine: dict, slot: str, executor: str = "pc") -> dict | None:
        key = run_id(routine["id"], slot)
        with self._lock:
            if key in self._running or self.routines.has_run(key):
                return None
            self._running.add(key)
        try:
            log.info("Rodando a rotina %r (%s)", routine["nome"], slot)
            return self.execute(routine, slot, executor)
        finally:
            with self._lock:
                self._running.discard(key)

    def run_now(self, routine_id: str, slot: str | None = None) -> str:
        """Roda já, em segundo plano. Sem slot: botão "Rodar agora". Com slot (um horário de hoje que ninguém rodou,
        ex.: o PC foi ligado depois da hora): o celular pede ao PC, que tem o navegador. Devolve o slot usado."""
        routine = self.routines.get(routine_id)
        if slot and not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}", slot):
            raise RoutineError("Horário inválido.")
        slot = slot or dt.datetime.now().strftime("%Y-%m-%dT%H:%M:%S")  # com segundos: não colide com o horário marcado
        threading.Thread(target=self.run, args=(routine, slot), name="airon-rotina-agora", daemon=True).start()
        return slot
