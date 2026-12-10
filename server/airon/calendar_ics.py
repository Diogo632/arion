"""Agenda do Google (só leitura), pelo "endereço secreto no formato iCal" do próprio Google Agenda.

Esse endereço só permite LER a agenda: o A.RION não consegue criar, mudar nem apagar nada lá. Ele fica guardado em
data/agenda.json (é como uma senha: quem tiver o link vê a agenda) e nunca aparece no app nem nos logs.

A cada 30 min o PC baixa a agenda, expande os eventos que se repetem (RRULE) e guarda os dos próximos 14 dias. Essa
lista vai para o celular na sincronização (item "agenda/proximos"), então o celular também a usa com o PC desligado.
Os eventos entram no resumo do dia, nas instruções da IA ("agenda de hoje") e geram um aviso 15 min antes.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import re
import threading
import time
from pathlib import Path

import httpx

log = logging.getLogger("airon.agenda")

DAYS_AHEAD = 14
REFRESH_S = 30 * 60
ALERT_MIN = 15
WEEKDAYS = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]


class AgendaError(ValueError):
    pass


def valid_url(url: str) -> bool:
    u = (url or "").strip()
    return u.startswith("https://") and (".ics" in u or "calendar.google.com" in u) and len(u) < 600


def parse_ics(data: bytes | str, start: dt.datetime, end: dt.datetime) -> list[dict]:
    """Eventos entre start e end (hora local), com os que se repetem já expandidos."""
    import icalendar
    import recurring_ical_events

    cal = icalendar.Calendar.from_ical(data)
    out = []
    for ev in recurring_ical_events.of(cal).between(start, end):
        begin = ev.get("DTSTART").dt
        finish = ev.get("DTEND").dt if ev.get("DTEND") else None
        all_day = not isinstance(begin, dt.datetime)
        if all_day:
            b = dt.datetime.combine(begin, dt.time(0, 0))
            f = dt.datetime.combine(finish, dt.time(0, 0)) if finish else b + dt.timedelta(days=1)
        else:
            b = begin.astimezone().replace(tzinfo=None) if begin.tzinfo else begin
            f = (finish.astimezone().replace(tzinfo=None) if finish.tzinfo else finish) if isinstance(finish, dt.datetime) else b + dt.timedelta(hours=1)
        title = re.sub(r"\s+", " ", str(ev.get("SUMMARY") or "(sem título)")).strip()[:160]
        out.append({
            "id": f"{ev.get('UID', title)}|{b.isoformat(timespec='minutes')}",
            "titulo": title,
            "inicio": b.isoformat(timespec="minutes"),
            "fim": f.isoformat(timespec="minutes"),
            "dia_todo": all_day,
            "local": re.sub(r"\s+", " ", str(ev.get("LOCATION") or "")).strip()[:160],
        })
    out.sort(key=lambda e: e["inicio"])
    return out


def event_line(e: dict) -> str:
    when = "dia todo" if e["dia_todo"] else f"{e['inicio'][11:16]}–{e['fim'][11:16]}"
    return f"- {when} {e['titulo']}" + (f" ({e['local']})" if e.get("local") else "")


class Agenda:
    def __init__(self, db, config_path: Path, http: httpx.Client | None = None):
        self.db = db
        self.config_path = Path(config_path)
        self.http = http or httpx.Client(timeout=20, follow_redirects=True, headers={"User-Agent": "A.RION"})
        self._lock = threading.Lock()

    # ---------------- configuração ----------------
    def _url(self) -> str:
        try:
            return json.loads(self.config_path.read_text(encoding="utf-8")).get("url", "")
        except (OSError, ValueError):
            return ""

    def configured(self) -> bool:
        return bool(self._url())

    def set_url(self, url: str) -> dict:
        url = (url or "").strip()
        if not valid_url(url):
            raise AgendaError("Endereço inválido. Use o \"Endereço secreto no formato iCal\" do Google Agenda (começa com https:// e termina em .ics).")
        if "calendar.google.com" in url and "/public/" in url:
            raise AgendaError("Esse é o endereço PÚBLICO (só funciona se a agenda for pública). Copie o de baixo, \"Endereço secreto em formato iCal\" (tem /private- no meio).")
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        self.config_path.write_text(json.dumps({"url": url}), encoding="utf-8")
        return self.refresh(force=True)

    def clear(self) -> None:
        self.config_path.unlink(missing_ok=True)
        self.db.set_state("agenda:eventos", "")
        self._changed()

    def status(self) -> dict:
        state = self._state()
        return {"configurada": self.configured(), "atualizada_em": state.get("atualizada_em"), "erro": state.get("erro"),
                "eventos": len(state.get("eventos", []))}

    # ---------------- eventos ----------------
    def _state(self) -> dict:
        try:
            return json.loads(self.db.get_state("agenda:eventos", "") or "{}")
        except ValueError:
            return {}

    def _changed(self) -> None:
        record = getattr(self.db, "record_change", None)
        if record:
            record("agenda", "proximos")

    def payload(self) -> dict:
        """O que vai para o celular: os eventos dos próximos 14 dias."""
        state = self._state()
        return {"id": "proximos", "eventos": state.get("eventos", []), "atualizada_em": state.get("atualizada_em")}

    def refresh(self, force: bool = False) -> dict:
        url = self._url()
        if not url:
            return self.status()
        with self._lock:
            state = self._state()
            fresh = state.get("ts", 0) and time.time() - state["ts"] < REFRESH_S
            if fresh and not force:
                return self.status()
            now = dt.datetime.now()
            try:
                resp = self.http.get(url)
                resp.raise_for_status()
                events = parse_ics(resp.content, now - dt.timedelta(days=1), now + dt.timedelta(days=DAYS_AHEAD))
            except Exception as exc:
                code = getattr(getattr(exc, "response", None), "status_code", None)
                msg = (
                    "O Google não achou essa agenda (404): confira se colou o \"Endereço secreto em formato iCal\"." if code == 404
                    else f"Não consegui ler a agenda ({code or type(exc).__name__})"
                )  # sem o endereço: ele é secreto
                log.warning("Agenda: %s", msg)
                self.db.set_state("agenda:eventos", json.dumps({**state, "erro": msg, "ts": time.time()}, ensure_ascii=False))
                return self.status()
            new = {"eventos": events, "atualizada_em": now.isoformat(timespec="seconds"), "ts": time.time(), "erro": None}
            changed = [e["id"] for e in events] != [e["id"] for e in state.get("eventos", [])] or events != state.get("eventos")
            self.db.set_state("agenda:eventos", json.dumps(new, ensure_ascii=False))
            if changed:
                self._changed()
            log.info("Agenda: %d eventos nos próximos %d dias", len(events), DAYS_AHEAD)
            return self.status()

    def events(self, days: int = 7, now: dt.datetime | None = None) -> list[dict]:
        now = now or dt.datetime.now()
        start = now.date().isoformat()
        end = (now.date() + dt.timedelta(days=days)).isoformat()
        return [e for e in self._state().get("eventos", []) if start <= e["inicio"][:10] < end or (e["inicio"][:10] < start < e["fim"][:10])]

    def day(self, day: dt.date) -> list[dict]:
        d = day.isoformat()
        return [e for e in self._state().get("eventos", []) if e["inicio"][:10] == d or (e["dia_todo"] and e["inicio"][:10] <= d < e["fim"][:10])]

    def prompt_block(self, now: dt.datetime | None = None) -> str:
        now = now or dt.datetime.now()
        if not self.configured():
            return ""
        today = [e for e in self.day(now.date()) if e["dia_todo"] or e["fim"] > now.isoformat(timespec="minutes")]
        tomorrow = self.day(now.date() + dt.timedelta(days=1))
        if not today and not tomorrow:
            return "Agenda do Google: nada hoje nem amanhã."
        parts = ["Agenda do Google de hoje (só leitura):"] + ([event_line(e) for e in today] or ["(nada mais hoje)"])
        if tomorrow:
            parts += ["Amanhã:"] + [event_line(e) for e in tomorrow]
        return "\n".join(parts)

    def due_alerts(self, now: dt.datetime | None = None) -> list[dict]:
        """Eventos que começam nos próximos 15 min e este PC ainda não avisou."""
        now = now or dt.datetime.now()
        soon = (now + dt.timedelta(minutes=ALERT_MIN)).isoformat(timespec="minutes")
        cur = now.isoformat(timespec="minutes")
        try:
            done = set(json.loads(self.db.get_state("agenda:avisados", "[]") or "[]"))
        except ValueError:
            done = set()
        out = [e for e in self._state().get("eventos", []) if not e["dia_todo"] and cur <= e["inicio"] <= soon and e["id"] not in done]
        if out:
            self.db.set_state("agenda:avisados", json.dumps([*list(done)[-300:], *(e["id"] for e in out)]))
        return out

    def start(self) -> None:
        def loop() -> None:
            time.sleep(60)
            while True:
                try:
                    self.refresh()
                except Exception:
                    log.exception("Falha ao atualizar a agenda")
                time.sleep(REFRESH_S)

        threading.Thread(target=loop, name="arion-agenda", daemon=True).start()
