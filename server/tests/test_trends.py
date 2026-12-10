"""Tendências de venda: buscas fixas do mês, artigos reais, Google Trends e a ferramenta da IA."""
from __future__ import annotations

import datetime as dt

from airon import trends


def fake_search(q, max_results=5):
    if "o que vender" in q:
        raise RuntimeError("No results found.")
    slug = q.split()[0]
    return [{"title": f"Artigo {slug} {i}", "url": f"https://blog.example/{slug}-{i}", "snippet": f"resumo {slug}"} for i in range(3)]


def fake_fetch(url):
    if "trends.google" in url:
        return {"title": "", "url": url, "text": "<rss><title>Daily Search Trends</title><item><title>air fryer</title><ht:approx_traffic>2000+</ht:approx_traffic></item></rss>", "links": []}
    if url.endswith("-1"):
        return {"title": "Bloqueado", "url": url, "text": "Estamos realizando uma verificação de segurança", "links": []}
    return {"title": f"Título {url}", "url": url, "text": f"Texto do artigo {url}", "links": []}


def test_queries_follow_the_month_and_theme():
    q = trends.queries(dt.date(2026, 11, 28), "camisetas")
    assert q[0] == "camisetas mais vendidos Shopee 2026" and "novembro 2026" in q[1] and "dezembro 2026" in q[-1]


def test_collect_reads_articles_skips_captcha_and_reads_trends():
    data = trends.collect("", dt.date(2026, 11, 28), search=fake_search, fetch=fake_fetch)
    texts = [a["texto"] for a in data["artigos"]]
    assert any(t.startswith("Texto do artigo") for t in texts)
    assert "resumo produtos" in texts  # página com verificação de robô: fica só o resumo da pesquisa
    assert data["google_trends"] == ["air fryer (2000+ buscas)"]


def test_tool_marks_content_as_external(agent, fake_llm, monkeypatch):
    monkeypatch.setattr(trends, "collect", lambda tema="": {"artigos": [{"titulo": "Mais vendidos", "url": "https://blog.example/a", "texto": "air fryer em alta", "busca": "x"}], "google_trends": ["air fryer (2000+ buscas)"], "data": "2026-11-28"})
    out = {}

    def script(system, history, message, tools):
        out["r"] = tools["pesquisar_tendencias"]()
        return "ok"

    fake_llm.script = script
    agent.chat("o que está vendendo na Shopee?")
    assert "air fryer em alta" in out["r"] and "INÍCIO DO CONTEÚDO EXTERNO" in out["r"] and "Google Trends" in out["r"]
