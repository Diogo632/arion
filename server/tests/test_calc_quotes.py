"""Ferramentas calcular e cotacao (teste de qualidade de 28/11/2026: contas erradas e dólar chutado)."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import httpx
import pytest

from airon.calc import CalcError, calculate, evaluate, format_br
from airon.quotes import Quotes, _codes


def test_brazilian_numbers_and_percent():
    assert evaluate("(539,35 + 360) / 4") == Decimal("224.8375")
    assert evaluate("3.470 × 0,18") == Decimal("624.60")
    assert evaluate("1.234,56 * 27%") == Decimal("333.3312")
    assert evaluate("2^10") == 1024
    assert evaluate("round(10/3, 2)") == Decimal("3.33")
    assert evaluate("0.1 + 0.2") == Decimal("0.3")  # sem erro de float
    assert format_br(Decimal("1234567.5")) == "1.234.567,5"


def test_only_arithmetic_runs():
    for bad in ("import os", "__import__('os')", "open('x')", "(1).__class__", "9**99999", "1/0"):
        with pytest.raises(CalcError):
            evaluate(bad)


def test_several_expressions():
    out = calculate("(539,35 + 360) / 4; 10 ÷ 4\nabc")
    assert "= 224,8375" in out and "= 2,5" in out and "erro" in out


def test_currency_codes():
    assert _codes("dólar, euro") == ["USD", "EUR"]
    assert _codes("USD-BRL") == ["USD"]
    assert _codes("") == ["USD"]


def test_quote_has_exact_values_source_and_time():
    def handler(request: httpx.Request) -> httpx.Response:
        if "awesomeapi" in request.url.host:
            return httpx.Response(200, json=[
                {"name": "Dólar Americano/Real Brasileiro", "bid": "5.5569", "ask": "5.5579", "high": "5.6525",
                 "low": "5.4833", "pctChange": "-1.67", "timestamp": "1795815307"},
                {"bid": "5.6513", "timestamp": "1795730936"},
            ])
        return httpx.Response(200, json={"value": [
            {"cotacaoCompra": 5.5424, "cotacaoVenda": 5.543, "dataHoraCotacao": "2026-11-27 13:21:50.5", "tipoBoletim": "Fechamento"},
        ]})

    q = Quotes(httpx.Client(transport=httpx.MockTransport(handler)))
    out = q.quote("dólar", now=dt.datetime(2026, 11, 28, 20, 0))
    assert "venda R$ 5,5579" in out and "AwesomeAPI" in out
    assert "PTAX USD oficial do Banco Central (fechamento de 27/11/2026 às 13:21)" in out and "R$ 5,5430" in out
    assert "variação -1,67%" in out


def test_quote_survives_one_source_down():
    def handler(request: httpx.Request) -> httpx.Response:
        if "awesomeapi" in request.url.host:
            return httpx.Response(500)
        return httpx.Response(200, json={"value": [
            {"cotacaoCompra": 5.54, "cotacaoVenda": 5.543, "dataHoraCotacao": "2026-11-27 13:21:50", "tipoBoletim": "Fechamento"},
        ]})

    out = Quotes(httpx.Client(transport=httpx.MockTransport(handler))).quote("USD")
    assert "AwesomeAPI fora do ar" in out and "R$ 5,5430" in out


def test_agent_has_tools_and_preferences_in_prompt(agent, cfg):
    note = cfg.vault / "Memorias" / "2026-11-20-pref.md"
    note.parent.mkdir(parents=True, exist_ok=True)
    long_text = "Ao traduzir inglês: primeiro o significado de cada palavra, depois a frase inteira no contexto, com expressões."
    note.write_text(f"---\ntitle: Tradução\ntipo: preferencia\ndate: 2026-11-20\n---\n# Tradução\n\n{long_text}\n", encoding="utf-8")
    prefs = agent.memory.preferences()
    assert any(long_text in p for p in prefs)  # inteira, sem o corte de 90 caracteres
    system = agent._system_prompt(dt.datetime(2026, 11, 28, 20, 0), "curto", [])
    assert long_text in system and "calcular" in system and "cotacao" in system and "LaTeX" in system


def test_huge_and_infinite_numbers_are_errors():
    for bad in ("1e400", "1e400 - 1e400", "((10**999)**999)**999", "9.9e999999 * 10"):
        with pytest.raises(CalcError):
            evaluate(bad)
    assert "erro" in calculate("1e400")
