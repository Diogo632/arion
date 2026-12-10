"""Radar de vagas: busca vagas reais direto das fontes (sem depender da IA navegar), para a IA só escolher e resumir.

Fontes (testadas em 28/11/2026):
- Gupy (portal.gupy.io/job-search): a página monta a lista com JavaScript, então abre no navegador próprio;
  cada vaga é um link .../job/... com "empresa, cargo, cidade, modalidade" no texto.
- Remotar (remotar.com.br/search/jobs): também pelo navegador; links /job/<id>/<empresa>/<cargo>.
- Arbeitnow (arbeitnow.com/api/job-board-api): lista pública em JSON, vagas na Alemanha (muitas em inglês).
O LinkedIn e o Indeed bloqueiam acesso automático (429/403) e ficam de fora.

As vagas já mostradas ficam guardadas (estado "vagas:vistas"): cada busca marca quais são novas.
"""
from __future__ import annotations

import json
import logging
import re
from urllib.parse import quote

import httpx

log = logging.getLogger("airon.vagas")

GUPY = "https://portal.gupy.io/job-search/term={q}"
REMOTAR = "https://remotar.com.br/search/jobs?q={q}"
ARBEITNOW = "https://www.arbeitnow.com/api/job-board-api"
TERMS_BR = ["analista de dados", "engenheiro de dados", "analista de bi", "automação"]
TERMS_REMOTAR = ["dados", "automação", "bi"]
DE_TITLE = re.compile(r"\b(data|analyst|analytics|business intelligence|bi|automation|machine learning|ai\b|python)", re.I)
SENIOR = re.compile(r"\b(s[eê]nior|sr\.?|especialista|specialist|lead|l[ií]der|coordenador|gerente|head|principal|staff|manager)\b", re.I)
FIELD = re.compile(r"\b(dados|data|bi\b|analytics|automa|python|intelig[eê]ncia artificial|\bia\b|machine learning|power bi|sql)", re.I)
MAX_SEEN = 3000


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def from_page_elements(source: str, elements: list[dict], url_part: str) -> list[dict]:
    out, seen = [], set()
    for e in elements:
        href = e.get("href") or ""
        label = _clean(e.get("label", ""))
        if url_part not in href or not label or href in seen:
            continue
        seen.add(href)
        out.append({"fonte": source, "texto": label[:200], "url": href.split("?jobBoardSource")[0] if "gupy.io" in href else href})
    return out


def from_arbeitnow(payload: dict) -> list[dict]:
    out = []
    for j in payload.get("data", []) or []:
        title = _clean(j.get("title", ""))
        if not DE_TITLE.search(title):
            continue
        where = "remoto" if j.get("remote") else _clean(j.get("location", ""))
        out.append({"fonte": "Arbeitnow (Alemanha)", "texto": f"{_clean(j.get('company_name', ''))} — {title} — {where}"[:200],
                    "url": j.get("url") or f"https://www.arbeitnow.com/jobs/{j.get('slug', '')}"})
    return out


def keep(job: dict) -> bool:
    """Combina com o perfil: área de dados/IA/automação e não é vaga sênior/liderança."""
    return bool(FIELD.search(job["texto"])) and not SENIOR.search(job["texto"])


class JobRadar:
    def __init__(self, db, browser=None, http: httpx.Client | None = None):
        self.db = db
        self.browser = browser
        self.http = http or httpx.Client(timeout=20, follow_redirects=True, headers={"User-Agent": "Mozilla/5.0"})

    def _seen(self) -> list[str]:
        try:
            return json.loads(self.db.get_state("vagas:vistas", "[]") or "[]")
        except ValueError:
            return []

    def collect(self, terms: list[str] | None = None, mark_seen: bool = True) -> list[dict]:
        jobs: list[dict] = []
        errors: list[str] = []
        browser_terms = terms or TERMS_BR
        if self.browser is not None and getattr(self.browser, "available", False):
            for term in browser_terms:
                try:
                    view = self.browser.open("radar-de-vagas", GUPY.format(q=quote(term)))
                    jobs += from_page_elements("Gupy", view.elements, "/job/")
                except Exception as exc:  # um site fora do ar não para a busca
                    errors.append(f"Gupy ({term}): {exc}")
            for term in (terms or TERMS_REMOTAR):
                try:
                    view = self.browser.open("radar-de-vagas", REMOTAR.format(q=quote(term)))
                    jobs += from_page_elements("Remotar (remoto)", view.elements, "remotar.com.br/job/")
                except Exception as exc:
                    errors.append(f"Remotar ({term}): {exc}")
        try:
            jobs += from_arbeitnow(self.http.get(ARBEITNOW).json())
        except Exception as exc:
            errors.append(f"Arbeitnow: {exc}")
        unique: dict[str, dict] = {}
        for j in jobs:
            if keep(j):
                unique.setdefault(j["url"], j)
        seen = set(self._seen())
        out = [{**j, "nova": j["url"] not in seen} for j in unique.values()]
        if mark_seen and out:
            merged = list(dict.fromkeys([*self._seen(), *(j["url"] for j in out)]))[-MAX_SEEN:]
            self.db.set_state("vagas:vistas", json.dumps(merged))
        if errors:
            log.info("Radar de vagas: %s", "; ".join(e[:120] for e in errors))
        log.info("Radar de vagas: %d vagas (%d novas)", len(out), sum(1 for j in out if j["nova"]))
        return out
