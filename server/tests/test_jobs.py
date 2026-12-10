"""Radar de vagas: lê as fontes, filtra pelo perfil e marca o que é novo."""
from __future__ import annotations

from types import SimpleNamespace

from airon.jobs import JobRadar, from_arbeitnow, from_page_elements, keep


class FakeHttp:
    def get(self, url):
        return SimpleNamespace(json=lambda: {"data": [
            {"slug": "a", "company_name": "Acme", "title": "Junior Data Analyst (English)", "remote": True, "url": "https://www.arbeitnow.com/jobs/a"},
            {"slug": "b", "company_name": "Beta", "title": "Pathologist", "remote": False, "location": "Hamburg", "url": "https://www.arbeitnow.com/jobs/b"},
        ]})


class FakeBrowser:
    available = True

    def open(self, key, url):
        if "gupy" in url:
            els = [
                {"label": "Mercantil Analista de Dados Júnior Belo Horizonte - MG Híbrido", "href": "https://mercantil.gupy.io/job/X1?jobBoardSource=gupy_portal"},
                {"label": "Omie Analista de Dados Sr. - Growth São Paulo", "href": "https://omie.gupy.io/job/X2?jobBoardSource=gupy_portal"},
                {"label": "Empresas", "href": "https://portal.gupy.io/empresas"},
            ]
        else:
            els = [{"label": "Analista de Automação com Python", "href": "https://remotar.com.br/job/1/acme/automacao"}]
        return SimpleNamespace(elements=els)


def test_parsing_filters_and_new_marks(agent):
    assert from_page_elements("Gupy", [{"label": "x", "href": "https://a.gupy.io/job/1?jobBoardSource=gupy_portal"}], "/job/")[0]["url"] == "https://a.gupy.io/job/1"
    assert [j["texto"] for j in from_arbeitnow(FakeHttp().get("").json())] == ["Acme — Junior Data Analyst (English) — remoto"]
    assert keep({"texto": "Analista de Dados Júnior"}) and not keep({"texto": "Analista de Dados Sr."}) and not keep({"texto": "Vendedor"})
    radar = JobRadar(agent.db, FakeBrowser(), FakeHttp())
    jobs = radar.collect(["analista de dados"])
    urls = {j["url"] for j in jobs}
    assert urls == {"https://mercantil.gupy.io/job/X1", "https://remotar.com.br/job/1/acme/automacao", "https://www.arbeitnow.com/jobs/a"}
    assert all(j["nova"] for j in jobs)
    assert not any(j["nova"] for j in radar.collect(["analista de dados"]))  # já vistas


def test_tool_returns_real_links_marked_as_external(agent, fake_llm):
    agent.browser = FakeBrowser()
    agent.jobs = JobRadar(agent.db, agent.browser, FakeHttp())
    out = {}

    def script(system, history, message, tools):
        out["r"] = tools["buscar_vagas"]()
        return "ok"

    fake_llm.script = script
    agent.chat("procura vagas de dados pra mim")
    assert "[nova] Gupy | Mercantil Analista de Dados Júnior" in out["r"] and "https://mercantil.gupy.io/job/X1" in out["r"]
    assert "INÍCIO DO CONTEÚDO EXTERNO" in out["r"]
