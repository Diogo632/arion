"""Cotação de moedas por APIs públicas (ferramenta cotacao), em vez de pesquisa na web.

No teste de 28/11/2026 o agente pesquisou o dólar na web e devolveu uma faixa ("R$ 5,54 a R$ 5,98") atribuída ao
Banco Central, sem horário. Aqui os números vêm com a fonte e a hora exatas:
- AwesomeAPI (economia.awesomeapi.com.br): cotação de mercado mais recente e o fechamento dos últimos dias;
- PTAX do Banco Central (olinda.bcb.gov.br): a taxa oficial, com a hora de cada boletim.
Nenhuma das duas pede chave.
"""
from __future__ import annotations

import datetime as dt
import logging
import re
import time

import httpx

log = logging.getLogger("airon.quotes")

AWESOME = "https://economia.awesomeapi.com.br/json"
PTAX = (
    "https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/"
    "CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)"
)
ALIASES = {
    "DOLAR": "USD", "DÓLAR": "USD", "DOLLAR": "USD", "EURO": "EUR", "LIBRA": "GBP", "IENE": "JPY",
    "PESO": "ARS", "BITCOIN": "BTC", "FRANCO": "CHF", "DOLAR CANADENSE": "CAD", "DÓLAR CANADENSE": "CAD",
}
PTAX_CODES = {"USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "DKK", "NOK", "SEK"}
CACHE_S = 60


def _money(value: float, places: int | None = None) -> str:
    places = (2 if value >= 100 else 4) if places is None else places
    return f"R$ {value:,.{places}f}".replace(",", "X").replace(".", ",").replace("X", ".")


def _pct(value: float) -> str:
    return f"{value:+.2f}%".replace(".", ",")


def _codes(text: str) -> list[str]:
    out = []
    for raw in re.split(r"[,;/ ]+(?=[A-Za-zÀ-ú])", text or "USD"):
        word = raw.strip().upper()
        if not word:
            continue
        code = ALIASES.get(word, word)
        code = code.split("-")[0][:4]
        if re.fullmatch(r"[A-Z]{3,4}", code) and code not in out:
            out.append(code)
    return out[:4] or ["USD"]


class Quotes:
    def __init__(self, client: httpx.Client | None = None):
        self.client = client or httpx.Client(timeout=15, headers={"User-Agent": "A.RION/1.0"})
        self._cache: dict[str, tuple[float, str]] = {}

    def _awesome(self, code: str) -> list[str]:
        lines: list[str] = []
        r = self.client.get(f"{AWESOME}/daily/{code}-BRL/6")
        if r.status_code == 404:
            return [f"{code}: moeda não encontrada na AwesomeAPI."]
        r.raise_for_status()
        days = r.json()
        if not days:
            return lines
        last = days[0]
        when = dt.datetime.fromtimestamp(int(last["timestamp"])).strftime("%d/%m/%Y %H:%M")
        lines.append(
            f"{last.get('name') or code}: mercado (AwesomeAPI), última atualização {when} (horário de Brasília): "
            f"compra {_money(float(last['bid']))}, venda {_money(float(last['ask']))}; "
            f"máxima do dia {_money(float(last['high']))}, mínima {_money(float(last['low']))}, "
            f"variação {_pct(float(last.get('pctChange') or 0))}."
        )
        closes = []
        for day in days[1:]:
            d = dt.datetime.fromtimestamp(int(day["timestamp"])).strftime("%d/%m")
            closes.append(f"{d}: {_money(float(day['bid']))}")
        if closes:
            lines.append("Últimos valores diários (compra, AwesomeAPI): " + "; ".join(closes) + ".")
        return lines

    def _ptax(self, code: str, today: dt.date) -> list[str]:
        start = today - dt.timedelta(days=7)
        params = {
            "@moeda": f"'{code}'",
            "@dataInicial": f"'{start:%m-%d-%Y}'",
            "@dataFinalCotacao": f"'{today:%m-%d-%Y}'",
            "$format": "json",
        }
        r = self.client.get(PTAX, params=params)
        r.raise_for_status()
        rows = r.json().get("value", [])
        closes = [x for x in rows if x.get("tipoBoletim") == "Fechamento"]
        lines = []
        if closes:
            last = closes[-1]
            when = dt.datetime.fromisoformat(last["dataHoraCotacao"][:19]).strftime("%d/%m/%Y às %H:%M")
            lines.append(
                f"PTAX {code} oficial do Banco Central (fechamento de {when}): compra {_money(last['cotacaoCompra'])}, "
                f"venda {_money(last['cotacaoVenda'])}."
            )
            older = [
                f"{dt.datetime.fromisoformat(x['dataHoraCotacao'][:10]).strftime('%d/%m')}: {_money(x['cotacaoVenda'])}"
                for x in closes[-6:-1]
            ]
            if older:
                lines.append(f"PTAX {code} venda nos dias anteriores: " + "; ".join(older) + ".")
        if rows and rows[-1].get("tipoBoletim") != "Fechamento":
            x = rows[-1]
            when = dt.datetime.fromisoformat(x["dataHoraCotacao"][:19]).strftime("%d/%m/%Y às %H:%M")
            lines.append(f"Boletim PTAX mais recente ({x['tipoBoletim'].lower()}, {when}): venda {_money(x['cotacaoVenda'])}.")
        return lines

    def quote(self, moedas: str = "USD", now: dt.datetime | None = None) -> str:
        now = now or dt.datetime.now()
        parts: list[str] = []
        for code in _codes(moedas):
            hit = self._cache.get(code)
            if hit and time.time() - hit[0] < CACHE_S:
                parts.append(hit[1])
                continue
            lines: list[str] = []
            try:
                lines += self._awesome(code)
            except Exception as exc:  # a outra fonte ainda pode responder
                log.warning("AwesomeAPI %s: %s", code, exc)
                lines.append(f"{code}: AwesomeAPI fora do ar agora.")
            if code in PTAX_CODES:
                try:
                    lines += self._ptax(code, now.date())
                except Exception as exc:
                    log.warning("PTAX %s: %s", code, exc)
                    lines.append(f"PTAX {code}: Banco Central fora do ar agora.")
            text = "\n".join(lines)
            self._cache[code] = (time.time(), text)
            parts.append(text)
        return (
            f"Consultado em {now:%d/%m/%Y %H:%M}.\n" + "\n\n".join(parts)
            + "\n\nResponda com o valor exato, a fonte e a data/hora acima (sem faixa de valores). Fim de semana e "
            "feriado não têm cotação nova: o último valor é o do último dia útil."
        )
