"""Tendências de venda para o projeto "Vendas na Shopee": junta material real e atual para a IA resumir.

A Shopee e o Mercado Livre bloqueiam acesso automático (verificação de robô / API só com login; testado em
28/11/2026) e o A.RION não tenta contornar isso. Então a busca usa o que é público:
- pesquisas na web (DuckDuckGo) com termos fixos do mês: produtos mais vendidos e tendências na Shopee, o que vender,
  datas comemorativas que estão chegando; abre os primeiros artigos e pega o texto principal;
- Google Trends do Brasil (feed público do dia): o que as pessoas estão buscando agora.
"""
from __future__ import annotations

import datetime as dt
import logging
import re
import time

from .web import fetch_page, search_web

log = logging.getLogger("airon.tendencias")

MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"]
TRENDS_RSS = "https://trends.google.com/trending/rss?geo=BR"
ARTICLE_CHARS = 2200
MAX_ARTICLES = 8
BLOCKED = re.compile(r"verifica[çc][aã]o de seguran[çc]a|recaptcha|captcha|verify/traffic", re.I)


def queries(now: dt.date, theme: str = "") -> list[str]:
    month = MONTHS[now.month - 1]
    nxt = MONTHS[now.month % 12]
    year = now.year
    base = [
        f"produtos mais vendidos Shopee {month} {year}",
        f"o que vender na Shopee em {year}",
        f"datas comemorativas vendas e-commerce {nxt} {year}",
    ]
    if theme.strip():
        base.insert(0, f"{theme.strip()} mais vendidos Shopee {year}")
    return base


def google_trends(text: str, limit: int = 12) -> list[str]:
    titles = re.findall(r"<title>(.*?)</title>", text)[1:]  # o primeiro é o nome do feed
    traffic = re.findall(r"<ht:approx_traffic>(.*?)</ht:approx_traffic>", text)
    return [f"{t} ({traffic[i]} buscas)" if i < len(traffic) else t for i, t in enumerate(titles[:limit])]


def collect(theme: str = "", now: dt.date | None = None, search=search_web, fetch=fetch_page) -> dict:
    now = now or dt.date.today()
    articles: list[dict] = []
    seen: set[str] = set()
    for q in queries(now, theme):
        results = []
        for attempt in range(2):  # o buscador às vezes devolve "sem resultados" por excesso de pedidos seguidos
            try:
                results = search(q, max_results=5)
                break
            except Exception as exc:
                log.info("Tendências: pesquisa falhou (%s): %s", q, exc)
                time.sleep(2 if search is search_web else 0)
        if not results:
            continue
        for r in results[:2]:
            url = r.get("url") or ""
            if not url or url in seen or len(articles) >= MAX_ARTICLES:
                continue
            seen.add(url)
            try:
                page = fetch(url)
                text = page["text"] if isinstance(page, dict) else page.text
                title = (page["title"] if isinstance(page, dict) else page.title) or r.get("title") or url
            except Exception:
                text, title = r.get("snippet", ""), r.get("title") or url
            if not text or BLOCKED.search(text[:400]):
                text = r.get("snippet", "")
            if text:
                articles.append({"titulo": re.sub(r"\s+", " ", title)[:150], "url": url, "texto": re.sub(r"\s+", " ", text)[:ARTICLE_CHARS], "busca": q})
    trends: list[str] = []
    try:
        page = fetch(TRENDS_RSS)
        trends = google_trends(page["text"] if isinstance(page, dict) else page.text)
    except Exception as exc:
        log.info("Tendências: Google Trends falhou: %s", exc)
    log.info("Tendências: %d artigos, %d buscas em alta", len(articles), len(trends))
    return {"artigos": articles, "google_trends": trends, "data": now.isoformat()}
