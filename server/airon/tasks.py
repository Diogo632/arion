"""Tarefas com cobrança: coisas que o usuário PRECISA fazer ("academia às 5h, de segunda a sexta").

Diferente do lembrete (que só avisa), a tarefa espera uma resposta: em cada dia em que ela cai, o usuário marca
"feito" ou "não deu" (com o motivo, se quiser). O A.RION cobra:
- na hora da tarefa (aviso no app e no celular);
- de novo, umas horas depois, se ela ainda não foi marcada (a "cobrança");
- no resumo do dia e nas conversas (as de hoje que passaram da hora e as de ontem sem resposta).

Cada tarefa tem título, notas, hora (opcional), e os dias: uma data só ("unica") ou dias da semana ("repetir").
Cada resposta é um "check" com o ID "tarefa|AAAA-MM-DD"; feitos dos dois lados (PC e celular), viram um só na
sincronização. A nota Tarefas.md no Obsidian mostra o dia de hoje e o histórico recente.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import threading
import unicodedata
import uuid
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_checks (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    day TEXT NOT NULL,
    data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_checks_day ON task_checks(day);
CREATE TABLE IF NOT EXISTS task_alerts (
    key TEXT PRIMARY KEY,
    at TEXT NOT NULL
);
"""

MAX_TASKS = 60
FOLLOWUP_MIN = 120  # a cobrança vem 2 h depois da hora, se a tarefa não foi marcada
ANYTIME_AT = "20:00"  # tarefa sem hora: cobra às 20h
ALERT_WINDOW_MIN = 60  # o aviso "na hora" só aparece até 1 h depois (o app estava fechado? fica a cobrança)
WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"]  # 0 = domingo (igual ao app)
SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"]
STATUS = ("feito", "nao_deu")
FOLDER_NOTE = "Tarefas.md"
WEEK_FOLDER = "Tarefas"  # Tarefas/Semana de 23-11 a 29-11.md
SNOOZE_MIN = 30  # "Adiar 30 min" nos avisos
STREAK_LOOKBACK = 120  # dias olhados para trás na sequência


class TaskError(ValueError):
    """Tarefa inválida (mensagem pronta para o app e para a IA)."""


def _plain(text: str) -> str:
    return unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()


def weekday(d: dt.date) -> int:
    return (d.weekday() + 1) % 7  # Python: segunda = 0; aqui: domingo = 0


_DAY_NAMES = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"]


def _day_index(word: str) -> int | None:
    """"seg", "segunda", "sex"... (o começo do nome do dia, com 3 letras ou mais; "quando" não é quarta)."""
    w = _plain(word).strip()
    if len(w) < 3:
        return None
    for i, name in enumerate(_DAY_NAMES):
        if name.startswith(w):
            return i
    return None


def parse_days(value) -> list[int] | None:
    """Dias da semana (0 = domingo) a partir de uma lista de números ou de um texto: "todos os dias", "dias úteis",
    "seg a sex", "fim de semana", "seg, qua e sex". Vazio = None (não repete)."""
    if value is None:
        return None
    if isinstance(value, (list, tuple)):
        try:
            days = sorted({int(v) for v in value})
        except (TypeError, ValueError) as exc:
            raise TaskError("Dias inválidos: use números de 0 (domingo) a 6 (sábado).") from exc
        if any(d < 0 or d > 6 for d in days):
            raise TaskError("Dias inválidos: use números de 0 (domingo) a 6 (sábado).")
        return days or None
    text = _plain(str(value)).strip()
    if not text or text in ("nao", "nenhum", "unica", "uma vez"):
        return None
    if re.search(r"\b(todo|todos|diari|sempre)", text):
        return list(range(7))
    if re.search(r"\b(uteis|util)\b", text):
        return [1, 2, 3, 4, 5]
    if "fim de semana" in text or "fins de semana" in text:
        return [0, 6]
    days: set[int] = set()
    for a, b in re.findall(r"([a-z]+)(?:-feira)?\s*(?:a|ate|-)\s*([a-z]+)", text):
        ia, ib = _day_index(a), _day_index(b)
        if ia is not None and ib is not None:
            i = ia
            while True:
                days.add(i)
                if i == ib:
                    break
                i = (i + 1) % 7
    for word in re.findall(r"[a-z]+", text):
        if (i := _day_index(word)) is not None:
            days.add(i)
    if not days:
        raise TaskError(f"Não entendi os dias '{value}'. Use, por exemplo: \"seg a sex\", \"todos os dias\" ou \"seg, qua, sex\".")
    return sorted(days)


def days_text(days: list[int] | None) -> str:
    if not days:
        return ""
    s = sorted(set(days))
    if s == list(range(7)):
        return "todo dia"
    if s == [1, 2, 3, 4, 5]:
        return "seg a sex"
    if s == [0, 6]:
        return "fim de semana"
    if s == [1, 2, 3, 4, 5, 6]:
        return "seg a sáb"
    return ", ".join(SHORT[d] for d in s)


def clean_hour(value) -> str | None:
    text = str(value or "").strip().lower().replace("h", ":").rstrip(":")
    if not text:
        return None
    m = re.fullmatch(r"(\d{1,2})(?::(\d{2}))?", text)
    if not m or int(m.group(1)) > 23 or int(m.group(2) or 0) > 59:
        raise TaskError(f"Hora inválida: '{value}'. Use HH:MM (ex.: 07:30).")
    return f"{int(m.group(1)):02d}:{int(m.group(2) or 0):02d}"


def clean_date(value) -> str | None:
    text = str(value or "").strip()
    if not text:
        return None
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%Y-%m-%dT%H:%M"):
        try:
            return dt.datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    raise TaskError(f"Data inválida: '{value}'. Use AAAA-MM-DD.")


def occurs_on(task: dict, day: dt.date) -> bool:
    if not task.get("ativa", True):
        return False
    if task.get("data"):
        return task["data"] == day.isoformat()
    days = task.get("dias") or []
    created = str(task.get("criada_em") or "")
    start = created[:10]
    if weekday(day) not in days or (start and day.isoformat() < start):
        return False
    # no dia em que foi criada, só vale se a hora (ou a cobrança das 20h) ainda não tinha passado:
    # criar a agenda à noite não pode virar um monte de tarefas "atrasadas" na hora
    return not (day.isoformat() == start and created[11:16] > (task.get("hora") or ANYTIME_AT))


def when_text(task: dict) -> str:
    hour = task.get("hora")
    if task.get("data"):
        d = dt.date.fromisoformat(task["data"])
        today = dt.date.today()
        delta = (d - today).days
        day = "hoje" if delta == 0 else "amanhã" if delta == 1 else "ontem" if delta == -1 else f"{d:%d/%m}"
    else:
        day = days_text(task.get("dias"))
    return f"{day} às {hour}" if hour else day


def check_id(task_id: str, day: dt.date | str) -> str:
    return f"{task_id}|{day if isinstance(day, str) else day.isoformat()}"


def _at(day: dt.date, hour: str) -> dt.datetime:
    h, m = hour.split(":")
    return dt.datetime.combine(day, dt.time(int(h), int(m)))


def week_start(day: dt.date) -> dt.date:
    return day - dt.timedelta(days=(day.weekday()))  # segunda-feira


def streak(task: dict, by_day: dict[str, str], now: dt.datetime) -> int:
    """Quantas vezes seguidas a tarefa foi feita (só as que repetem), contando de hoje para trás. A de hoje ainda
    pendente e no prazo não quebra a sequência; um "não deu" ou um dia sem resposta quebra."""
    if not task.get("dias"):
        return 0
    count = 0
    for back in range(STREAK_LOOKBACK):
        day = now.date() - dt.timedelta(days=back)
        if not occurs_on(task, day):
            continue
        status = by_day.get(day.isoformat())
        if status == "feito":
            count += 1
            continue
        if back == 0 and status is None and now < _at(day, task.get("hora") or ANYTIME_AT) + dt.timedelta(minutes=FOLLOWUP_MIN):
            continue  # hoje ainda dá tempo
        break
    return count


class Tasks:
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

    # ---------------- tarefas ----------------
    def view(self, task: dict) -> dict:
        return {**task, "quando_texto": when_text(task), "repete": bool(task.get("dias"))}

    def list(self, include_inactive: bool = True) -> list[dict]:
        rows = self.db.query("SELECT data FROM tasks")
        items = [json.loads(r["data"]) for r in rows]
        items = [t for t in items if include_inactive or t.get("ativa", True)]
        items.sort(key=lambda t: (not t.get("ativa", True), t.get("hora") or "99", t.get("titulo", "").lower()))
        return [self.view(t) for t in items]

    def get(self, task_id: str) -> dict:
        rows = self.db.query("SELECT data FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            raise KeyError(task_id)
        return json.loads(rows[0]["data"])

    def save(self, data: dict, origin: str = "pc", at: str | None = None) -> dict:
        """Cria (sem id) ou atualiza uma tarefa (campos ausentes mantêm o valor antigo)."""
        task_id = str(data.get("id") or "").strip() or uuid.uuid4().hex[:10]
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", task_id):
            raise TaskError("ID de tarefa inválido.")
        try:
            old = self.get(task_id)
        except KeyError:
            old = {}
            if len(self.db.query("SELECT id FROM tasks")) >= MAX_TASKS:
                raise TaskError(f"No máximo {MAX_TASKS} tarefas.")
        merged = {**old, **{k: v for k, v in data.items() if v is not None}}
        titulo = re.sub(r"\s+", " ", str(merged.get("titulo") or "")).strip()[:120]
        if not titulo:
            raise TaskError("A tarefa precisa de um título.")
        # repetir (dias da semana) OU uma data só; o que veio agora vale mais que o que já estava
        new_days = parse_days(data.get("dias")) if data.get("dias") not in (None, "", []) else None
        new_date = clean_date(data.get("data"))
        if new_days:
            dias, data_unica = new_days, None
        elif new_date:
            dias, data_unica = None, new_date
        elif "dias" in data and data.get("dias") in ("", []):
            dias, data_unica = None, old.get("data") or dt.date.today().isoformat()  # deixou de repetir
        else:
            dias, data_unica = old.get("dias"), old.get("data")
        if not dias and not data_unica:
            data_unica = dt.date.today().isoformat()
        task = {
            "id": task_id,
            "titulo": titulo,
            "notas": str(merged.get("notas") or "").strip()[:1000],
            "hora": clean_hour(merged.get("hora")),
            "dias": dias or None,
            "data": None if dias else data_unica,
            "cobrar": bool(merged.get("cobrar", True)),
            "ativa": bool(merged.get("ativa", True)),
            "criada_em": old.get("criada_em") or str(data.get("criada_em") or "") or dt.datetime.now().isoformat(timespec="seconds"),
        }
        self.db.execute(
            "INSERT OR REPLACE INTO tasks (id, data, updated_at) VALUES (?, ?, ?)",
            (task_id, json.dumps(task, ensure_ascii=False), dt.datetime.now().isoformat(timespec="seconds")),
        )
        self._changed("task", task_id, origin=origin, at=at)
        self.export()
        return self.view(task)

    def delete(self, task_id: str, origin: str = "pc", at: str | None = None) -> None:
        self.get(task_id)
        self.db.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
        self._changed("task", task_id, "delete", origin, at)  # o histórico de checks fica
        self.export()

    # ---------------- checks (feito / não deu) ----------------
    def check(self, task_id: str, day: dt.date | str | None = None, status: str = "feito", motivo: str = "",
              origin: str = "pc", at: str | None = None, when: str | None = None) -> dict:
        if status not in STATUS:
            raise TaskError('Status inválido: use "feito" ou "nao_deu".')
        task = self.get(task_id)
        day_s = (day if isinstance(day, str) else (day or dt.date.today()).isoformat())[:10]
        clean_date(day_s)
        cid = check_id(task_id, day_s)
        item = {
            "id": cid, "tarefa_id": task_id, "titulo": task["titulo"], "dia": day_s, "status": status,
            "motivo": re.sub(r"\s+", " ", motivo or "").strip()[:300],
            "em": when or dt.datetime.now().isoformat(timespec="seconds"),
        }
        self.db.execute(
            "INSERT OR REPLACE INTO task_checks (id, task_id, day, data) VALUES (?, ?, ?, ?)",
            (cid, task_id, day_s, json.dumps(item, ensure_ascii=False)),
        )
        self._changed("task_check", cid, origin=origin, at=at)
        self.export()
        return item

    def store_check(self, item: dict, origin: str, at: str | None) -> bool:
        """Check vindo do celular (sem exigir que a tarefa ainda exista)."""
        task_id, day = item.get("tarefa_id"), str(item.get("dia") or "")[:10]
        if not task_id or not day or item.get("status") not in STATUS:
            return False
        cid = check_id(task_id, day)
        self.db.execute(
            "INSERT OR REPLACE INTO task_checks (id, task_id, day, data) VALUES (?, ?, ?, ?)",
            (cid, task_id, day, json.dumps({**item, "id": cid, "dia": day}, ensure_ascii=False)),
        )
        self._changed("task_check", cid, origin=origin, at=at)
        self.export()
        return True

    def uncheck(self, task_id: str, day: dt.date | str | None = None, origin: str = "pc", at: str | None = None) -> None:
        day_s = (day if isinstance(day, str) else (day or dt.date.today()).isoformat())[:10]
        cid = check_id(task_id, day_s)
        self.db.execute("DELETE FROM task_checks WHERE id = ?", (cid,))
        self._changed("task_check", cid, "delete", origin, at)
        self.export()

    def checks(self, since: dt.date | None = None, task_id: str | None = None, limit: int = 200) -> list[dict]:
        where, params = [], []
        if since:
            where.append("day >= ?")
            params.append(since.isoformat())
        if task_id:
            where.append("task_id = ?")
            params.append(task_id)
        sql = "SELECT data FROM task_checks" + (f" WHERE {' AND '.join(where)}" if where else "") + " ORDER BY day DESC LIMIT ?"
        return [json.loads(r["data"]) for r in self.db.query(sql, (*params, limit))]

    def get_check(self, cid: str) -> dict | None:
        rows = self.db.query("SELECT data FROM task_checks WHERE id = ?", (cid,))
        return json.loads(rows[0]["data"]) if rows else None

    # ---------------- o dia ----------------
    def day(self, day: dt.date | None = None, now: dt.datetime | None = None) -> list[dict]:
        """As tarefas de um dia, com a resposta (feito / não deu / pendente) e se já passou da hora."""
        now = now or dt.datetime.now()
        day = day or now.date()
        checks = {c["tarefa_id"]: c for c in self.checks(since=day) if c["dia"] == day.isoformat()}
        history = self._history_by_task(now.date() - dt.timedelta(days=STREAK_LOOKBACK))
        out = []
        for t in self.list(include_inactive=False):
            if not occurs_on(t, day):
                continue
            c = checks.get(t["id"])
            due = _at(day, t.get("hora") or ANYTIME_AT)
            out.append({
                "tarefa_id": t["id"], "titulo": t["titulo"], "notas": t.get("notas", ""), "hora": t.get("hora"),
                "dia": day.isoformat(), "status": c["status"] if c else "pendente", "motivo": c.get("motivo", "") if c else "",
                "atrasada": not c and now >= due, "cobrar": t.get("cobrar", True), "repete": bool(t.get("dias")),
                "sequencia": streak(t, history.get(t["id"], {}), now),
            })
        out.sort(key=lambda x: x["hora"] or "99")
        return out

    def _history_by_task(self, since: dt.date) -> dict[str, dict[str, str]]:
        out: dict[str, dict[str, str]] = {}
        for c in self.checks(since=since, limit=5000):
            out.setdefault(c["tarefa_id"], {})[c["dia"]] = c["status"]
        return out

    # ---------------- a semana ----------------
    def week(self, start: dt.date | None = None, now: dt.datetime | None = None) -> dict:
        """Como foi a semana (segunda a domingo): por tarefa, quantas vezes caiu (até agora), feitas, não deu, sem
        resposta, os motivos e a sequência atual."""
        now = now or dt.datetime.now()
        start = start or week_start(now.date())
        end = start + dt.timedelta(days=6)
        history = self._history_by_task(min(start, now.date()) - dt.timedelta(days=STREAK_LOOKBACK))
        reasons: dict[str, list[str]] = {}
        for c in self.checks(since=start, limit=5000):
            if c["dia"] <= end.isoformat() and c["status"] == "nao_deu" and c.get("motivo"):
                reasons.setdefault(c["tarefa_id"], []).append(c["motivo"])
        items = []
        for t in self.list(include_inactive=False):
            done = failed = missing = total = 0
            for i in range(7):
                day = start + dt.timedelta(days=i)
                if day > now.date() or not occurs_on(t, day):
                    continue
                status = history.get(t["id"], {}).get(day.isoformat())
                if day == now.date() and status is None and now < _at(day, t.get("hora") or ANYTIME_AT):
                    continue  # ainda não chegou a hora
                total += 1
                if status == "feito":
                    done += 1
                elif status == "nao_deu":
                    failed += 1
                else:
                    missing += 1
            if total:
                items.append({
                    "tarefa_id": t["id"], "titulo": t["titulo"], "hora": t.get("hora"), "vezes": total, "feitas": done,
                    "nao_deu": failed, "sem_resposta": missing, "motivos": reasons.get(t["id"], []),
                    "sequencia": streak(t, history.get(t["id"], {}), now),
                })
        items.sort(key=lambda x: (x["hora"] or "99", x["titulo"]))
        total = sum(i["vezes"] for i in items)
        done = sum(i["feitas"] for i in items)
        return {
            "inicio": start.isoformat(), "fim": end.isoformat(), "tarefas": items, "vezes": total, "feitas": done,
            "percentual": round(100 * done / total) if total else None,
        }

    def week_text(self, week: dict) -> str:
        """A semana em texto (para a IA, a nota do Obsidian e o resumo do dia)."""
        lines = [f"Semana de {week['inicio'][8:10]}/{week['inicio'][5:7]} a {week['fim'][8:10]}/{week['fim'][5:7]}: "
                 f"{week['feitas']} de {week['vezes']} feitas" + (f" ({week['percentual']}%)" if week["percentual"] is not None else "")]
        for i in week["tarefas"]:
            extra = []
            if i["nao_deu"]:
                extra.append(f"{i['nao_deu']} não deu")
            if i["sem_resposta"]:
                extra.append(f"{i['sem_resposta']} sem resposta")
            if i["sequencia"] >= 2:
                extra.append(f"sequência de {i['sequencia']}")
            if i["motivos"]:
                extra.append("motivos: " + "; ".join(i["motivos"][:4]))
            lines.append(f"- {i['titulo']}: {i['feitas']}/{i['vezes']}" + (f" ({', '.join(extra)})" if extra else ""))
        return "\n".join(lines)

    def write_week_note(self, week: dict, comment: str) -> Path | None:
        if not self.vault_root:
            return None
        folder = self.vault_root / WEEK_FOLDER
        folder.mkdir(exist_ok=True)
        name = f"Semana de {week['inicio'][8:10]}-{week['inicio'][5:7]} a {week['fim'][8:10]}-{week['fim'][5:7]}.md"
        rows = ["| Tarefa | Feitas | Não deu | Sem resposta | 🔥 |", "|---|---|---|---|---|"]
        rows += [f"| {i['titulo']} | {i['feitas']}/{i['vezes']} | {i['nao_deu']} | {i['sem_resposta']} | {i['sequencia'] or ''} |" for i in week["tarefas"]]
        reasons = [f"- {i['titulo']}: {m}" for i in week["tarefas"] for m in i["motivos"]]
        text = "\n".join([
            "---", f"title: Tarefas da semana {week['inicio']}", f"date: {week['fim']}", "tags: [arion, tarefas, semana]", "---",
            f"# Tarefas: semana de {week['inicio'][8:10]}/{week['inicio'][5:7]} a {week['fim'][8:10]}/{week['fim'][5:7]}", "",
            f"**{week['feitas']} de {week['vezes']} feitas**" + (f" ({week['percentual']}%)" if week["percentual"] is not None else ""), "",
            comment.strip(), "", *rows, "", "## Motivos do \"não deu\"", "", *(reasons or ["(nenhum)"]), "",
            "Up: [Tarefas](../Tarefas.md)", "",
        ])
        path = folder / name
        try:
            path.write_text(text, encoding="utf-8")
        except OSError:
            return None
        return path

    def overdue(self, now: dt.datetime | None = None) -> list[dict]:
        """Sem resposta: as de hoje que já passaram da hora e as de ontem."""
        now = now or dt.datetime.now()
        yesterday = [t for t in self.day(now.date() - dt.timedelta(days=1), now) if t["status"] == "pendente"]
        today = [t for t in self.day(now.date(), now) if t["atrasada"]]
        return yesterday + today

    def prompt_block(self, now: dt.datetime | None = None) -> str:
        """Para as instruções da IA: as tarefas de hoje e as de ontem sem resposta."""
        now = now or dt.datetime.now()
        today = self.day(now.date(), now)
        yesterday = [t for t in self.day(now.date() - dt.timedelta(days=1), now) if t["status"] == "pendente"]
        if not today and not yesterday:
            return ""
        label = {"feito": "feito", "nao_deu": "não deu", "pendente": "pendente"}

        def line(t: dict) -> str:
            extra = f" — motivo: {t['motivo']}" if t["motivo"] else ""
            late = " (passou da hora, sem resposta)" if t["atrasada"] else ""
            return f"- {t['titulo']}{' às ' + t['hora'] if t['hora'] else ''}: {label[t['status']]}{late}{extra} (id {t['tarefa_id']})"

        parts = ["Tarefas de hoje:"] + ([line(t) for t in today] or ["(nenhuma)"])
        if yesterday:
            parts += ["Tarefas de ontem sem resposta (dia " + yesterday[0]["dia"] + "):"] + [line(t) for t in yesterday]
        return "\n".join(parts)

    # ---------------- adiar ----------------
    def snooze(self, task_id: str, day: dt.date | str | None = None, minutes: int = SNOOZE_MIN, now: dt.datetime | None = None) -> str:
        """"Adiar 30 min": o aviso volta depois (neste PC). Devolve a hora em que volta."""
        self.get(task_id)
        now = now or dt.datetime.now()
        day_s = (day if isinstance(day, str) else (day or now.date()).isoformat())[:10]
        when = (now + dt.timedelta(minutes=minutes)).isoformat(timespec="seconds")
        self.db.execute("INSERT OR REPLACE INTO task_alerts (key, at) VALUES (?, ?)", (f"{task_id}|{day_s}|adiar", when))
        return when

    # ---------------- avisos (cobrança) ----------------
    def due_alerts(self, now: dt.datetime | None = None) -> list[dict]:
        """Avisos que chegaram na hora e este PC ainda não mostrou: "hora" (na hora da tarefa) e "cobranca"
        (2 h depois, se não foi marcada). Já marca como mostrados."""
        now = now or dt.datetime.now()
        out = []
        with self._lock:
            for t in self.day(now.date(), now):
                if not t["cobrar"] or t["status"] != "pendente":
                    continue
                at = _at(now.date(), t["hora"] or ANYTIME_AT)
                kinds = []
                if t["hora"] and at <= now < at + dt.timedelta(minutes=ALERT_WINDOW_MIN):
                    kinds.append("hora")
                if now >= at + dt.timedelta(minutes=FOLLOWUP_MIN if t["hora"] else 0):
                    kinds.append("cobranca")
                snoozed = self.db.query("SELECT at FROM task_alerts WHERE key = ?", (f"{t['tarefa_id']}|{t['dia']}|adiar",))
                if snoozed:
                    if snoozed[0]["at"] > now.isoformat(timespec="seconds"):
                        continue  # adiada: ainda não é hora
                    self.db.execute("DELETE FROM task_alerts WHERE key = ?", (f"{t['tarefa_id']}|{t['dia']}|adiar",))
                    out.append({**t, "tipo": "cobranca"})
                    continue
                for kind in kinds:
                    key = f"{t['tarefa_id']}|{t['dia']}|{kind}"
                    if self.db.query("SELECT 1 FROM task_alerts WHERE key = ?", (key,)):
                        continue
                    self.db.execute("INSERT OR IGNORE INTO task_alerts (key, at) VALUES (?, ?)", (key, now.isoformat(timespec="seconds")))
                    out.append({**t, "tipo": kind})
            old = (now.date() - dt.timedelta(days=7)).isoformat()
            self.db.execute("DELETE FROM task_alerts WHERE at < ?", (old,))
        return out

    # ---------------- Obsidian ----------------
    def export(self) -> None:
        if not self.vault_root:
            return
        today = dt.date.today()
        mark = {"feito": "x", "nao_deu": "-", "pendente": " "}
        lines = [
            "---", "title: Tarefas", "tags: [arion, tarefas]", "---",
            "<!-- gerado pelo A.RION: editar aqui não muda as tarefas; use o app ou peça ao A.RION -->",
            "# Tarefas", "", f"## Hoje ({today:%d/%m})", "",
        ]
        for t in self.day(today):
            extra = " — não deu" + (f": {t['motivo']}" if t["motivo"] else "") if t["status"] == "nao_deu" else ""
            lines.append(f"- [{mark[t['status']]}] {(t['hora'] + ' ') if t['hora'] else ''}{t['titulo']}{extra}")
        if lines[-1] == "":
            lines.append("(nenhuma)")
        lines += ["", "## Todas as tarefas", ""]
        lines += [f"- {t['titulo']} — {t['quando_texto']}{'' if t.get('ativa', True) else ' (pausada)'}" for t in self.list()] or ["(nenhuma)"]
        lines += ["", "## Últimos 14 dias", ""]
        for c in self.checks(since=today - dt.timedelta(days=14), limit=300):
            if c["dia"] == today.isoformat():
                continue
            extra = f" ({c['motivo']})" if c.get("motivo") else ""
            lines.append(f"- [{mark[c['status']]}] {c['dia'][8:10]}/{c['dia'][5:7]} {c.get('titulo', '')}{' — não deu' + extra if c['status'] == 'nao_deu' else ''}")
        lines += ["", "Up: [A.RION](INDEX.md)", ""]
        try:
            (self.vault_root / FOLDER_NOTE).write_text("\n".join(lines), encoding="utf-8")
        except OSError:
            pass
