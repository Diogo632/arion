"""Saúde do A.RION para o painel nas Configurações: quais modelos estão prontos ou sem cota (e até quando),
quanto cada um respondeu hoje, tempo médio de resposta, último backup, voz e app web.
Os números vêm do próprio banco (sobrevivem a reinícios); o estado das cotas vem dos provedores.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import time
from pathlib import Path

from . import __version__
from .webapp import web_info


def _provider(name: str) -> str:
    return "groq" if name.startswith("groq:") else "gemini"


# linhas do log (server/data/logs/airon.log*) que o painel lê para os últimos 7 dias
_STAMP = r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}):\d{2},\d+ \w+ [\w.]+: "
_ANSWER_RE = re.compile(_STAMP + r"Resposta: (?P<model>\S+) em (?P<total>[\d.]+)s \(primeiro texto (?P<first>[\d.]+s|-)\)")
_FAIL_RE = re.compile(_STAMP + r"Modelo (?P<model>\S+) (?:indisponível \((?P<why>[^)]*)\)|(?P<slow>demorou demais)|(?P<unstable>instável) \((?P<why2>[^)]*)\))")
_FALLBACK_RE = re.compile(_STAMP + r"Resposta pelo modelo reserva (?P<model>\S+)")


def _fail_kind(why: str) -> str:
    w = why.lower()
    if "429" in w or "cota" in w:
        return "sem cota"
    if "504" in w or "deadline" in w or "demor" in w:
        return "demorou (504)"
    if "503" in w or "unavailable" in w or "500" in w or "502" in w:
        return "fora do ar (5xx)"
    if "404" in w:
        return "modelo não encontrado"
    return "outro erro"


def log_stats(log_dir: Path | None, days: int = 7, now: dt.datetime | None = None) -> dict | None:
    """Os últimos `days` dias do log: respostas e tempos, falhas por modelo e quantas vezes caiu no reserva."""
    if not log_dir or not log_dir.exists():
        return None
    now = now or dt.datetime.now()
    since = (now - dt.timedelta(days=days)).strftime("%Y-%m-%d %H:%M")
    totals: list[float] = []
    firsts: list[float] = []
    per_model: dict[str, dict] = {}
    fallbacks = 0
    recent_fails: list[dict] = []
    for path in sorted(log_dir.glob("airon.log*")):
        try:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for line in lines:
            if line[:16] < since:
                continue
            if m := _ANSWER_RE.match(line):
                totals.append(float(m["total"]))
                if m["first"] != "-":
                    firsts.append(float(m["first"].rstrip("s")))
                per_model.setdefault(m["model"], {"respostas": 0, "falhas": {}})["respostas"] += 1
            elif m := _FAIL_RE.match(line):
                kind = "demorou (504)" if m["slow"] else _fail_kind(m["why"] or m["why2"] or "sem cota")
                info = per_model.setdefault(m["model"], {"respostas": 0, "falhas": {}})
                info["falhas"][kind] = info["falhas"].get(kind, 0) + 1
                recent_fails.append({"quando": m.group(1), "modelo": m["model"], "tipo": kind})
            elif _FALLBACK_RE.match(line):
                fallbacks += 1
    models = [
        {"modelo": name.removeprefix("groq:"), "respostas": v["respostas"], "falhas": sum(v["falhas"].values()), "tipos": v["falhas"]}
        for name, v in sorted(per_model.items(), key=lambda kv: (-kv[1]["respostas"], kv[0]))
    ]
    totals_sorted = sorted(totals)
    return {
        "dias": days,
        "respostas": len(totals),
        "tempo_medio": round(sum(totals) / len(totals), 1) if totals else None,
        "tempo_p90": round(totals_sorted[int(0.9 * (len(totals_sorted) - 1))], 1) if totals_sorted else None,
        "primeiro_texto_medio": round(sum(firsts) / len(firsts), 1) if firsts else None,
        "reserva": fallbacks,
        "modelos": models,
        "ultimas_falhas": recent_fails[-3:][::-1],
    }


class Health:
    def __init__(self, agent, llm=None, voice=None, backup=None, web_dir: Path | None = None):
        self.agent = agent
        self.llm = llm  # RoutedLLM (gemini + groq); None nos testes
        self.voice = voice
        self.backup = backup
        self.web_dir = web_dir
        self.started = time.time()

    def _replies_today(self) -> list[dict]:
        start = dt.date.today().isoformat()
        rows = self.agent.db.query(
            "SELECT meta FROM messages WHERE role = 'assistant' AND created_at >= ? ORDER BY created_at", (start,)
        )
        out = []
        for row in rows:
            try:
                out.append(json.loads(row["meta"] or "{}"))
            except ValueError:
                continue
        return out

    def _model_state(self, name: str) -> tuple[str, float | None, dict]:
        """(estado, volta_em, limites): 'pronto', 'sem cota' ou 'desligado' (provedor sem chave)."""
        llm = self.llm
        if llm is None:
            return "pronto", None, {}
        if _provider(name) == "groq":
            groq = getattr(llm, "groq", None)
            if groq is None:
                return "desligado", None, {}
            limits = getattr(groq, "limits_seen", {}).get(name.removeprefix("groq:"), {})
            return "pronto", None, limits
        gemini = getattr(llm, "gemini", None)
        if gemini is not None and hasattr(gemini, "resting_until"):
            if rest := gemini.resting_until(name):
                return rest[0], rest[1], {}  # "sem cota" ou "instável" (travou há pouco)
            return "pronto", None, {}
        resting = getattr(gemini, "_resting", {}) or {}
        until = resting.get(name, 0)
        if until > time.time():
            return "sem cota", until, {}
        return "pronto", None, {}

    def snapshot(self) -> dict:
        cfg = self.agent.cfg
        replies = self._replies_today()
        uses: dict[str, int] = {}
        for meta in replies:
            model = str(meta.get("model") or "")
            if model:
                uses[model] = uses.get(model, 0) + 1
        names = list(dict.fromkeys([*cfg.models, *getattr(cfg, "simple_models", [])]))
        models = []
        for name in names:
            state, until, limits = self._model_state(name)
            short = name.removeprefix("groq:")
            item = {
                "nome": short,
                "provedor": _provider(name),
                "estado": state,
                "volta_em": until,
                "respostas_hoje": uses.get(name, 0) + (uses.get(short, 0) if name.startswith("groq:") else 0),
            }
            if limits.get("remaining-requests") and limits.get("limit-requests"):
                item["pedidos_restantes"] = f"{limits['remaining-requests']}/{limits['limit-requests']}"
            models.append(item)
        recent = [m for m in replies if isinstance(m.get("tempo"), (int, float))][-20:]
        firsts = [m["primeiro_texto"] for m in recent if isinstance(m.get("primeiro_texto"), (int, float))]
        routes = [m.get("rota") for m in replies]
        voice = self.voice
        return {
            "servidor": {"versao": __version__, "no_ar_desde": self.started},
            "modelos": models,
            "hoje": {
                "respostas": len(replies),
                "simples": routes.count("simples"),
                "tempo_medio": round(sum(m["tempo"] for m in recent) / len(recent), 1) if recent else None,
                "primeiro_texto_medio": round(sum(firsts) / len(firsts), 1) if firsts else None,
            },
            "voz": {
                "ouvir": bool(voice and voice.transcriber and voice.transcriber.available),
                "falar": bool(voice and voice.can_speak),
                "voz": voice.current() if voice else None,
            },
            "backup": {
                **((self.backup.last() or {}) if self.backup else {}),
                "erro": self.backup.last_error if self.backup else None,
                "ativo": self.backup is not None,
            },
            "app_web": web_info(self.web_dir),
            "semana": log_stats(getattr(self.agent.cfg, "data_dir", None) and self.agent.cfg.data_dir / "logs"),
            "memorias": self.agent.memory.count(),
            "indice": self._index(),
        }

    def _index(self) -> dict | None:
        try:
            status = self.agent.memory.index_status()
        except Exception:  # o painel não pode cair por causa do índice
            return None
        return {k: status[k] for k in ("trechos", "com_vetor", "pendentes", "erro")}
