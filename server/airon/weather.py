"""Clima pelo Open-Meteo (gratuito, sem chave): mais rápido e certeiro que pesquisar na web.
Primeiro acha a cidade (geocodificação), depois pega a previsão no fuso da cidade."""
from __future__ import annotations

import time

import httpx

GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"

# Códigos de tempo da OMM usados pelo Open-Meteo
WMO = {
    0: "céu limpo", 1: "predominantemente limpo", 2: "parcialmente nublado", 3: "nublado",
    45: "neblina", 48: "neblina com geada", 51: "garoa fraca", 53: "garoa", 55: "garoa forte",
    56: "garoa congelante", 57: "garoa congelante forte", 61: "chuva fraca", 63: "chuva", 65: "chuva forte",
    66: "chuva congelante", 67: "chuva congelante forte", 71: "neve fraca", 73: "neve", 75: "neve forte",
    77: "grãos de neve", 80: "pancadas de chuva fracas", 81: "pancadas de chuva", 82: "pancadas de chuva fortes",
    85: "pancadas de neve", 86: "pancadas de neve fortes", 95: "trovoadas", 96: "trovoadas com granizo",
    99: "trovoadas com granizo forte",
}
DAY_NAMES = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]


class WeatherError(RuntimeError):
    pass


class Weather:
    def __init__(self, client: httpx.Client | None = None):
        self.client = client or httpx.Client(timeout=httpx.Timeout(15.0, connect=8.0))
        self._places: dict[str, dict] = {}
        self._cache: dict[tuple, tuple[float, str]] = {}

    def place(self, city: str) -> dict:
        key = city.strip().lower()
        if key in self._places:
            return self._places[key]
        name = city.split(",")[0].strip()
        r = self.client.get(GEOCODE_URL, params={"name": name, "count": 5, "language": "pt", "format": "json"})
        r.raise_for_status()
        results = r.json().get("results") or []
        if not results:
            raise WeatherError(f"Não encontrei a cidade '{city}'.")
        # "Porto Alegre, RS" / "Campinas, Brasil": prefere o resultado que bate com o resto do texto, senão o Brasil
        hint = city.lower()
        best = next(
            (p for p in results if any(str(p.get(k, "")).lower() in hint for k in ("admin1", "country") if p.get(k)) and "," in city),
            next((p for p in results if p.get("country_code") == "BR"), results[0]),
        )
        self._places[key] = best
        return best

    def forecast(self, city: str, days: int = 2) -> str:
        days = max(1, min(7, days))
        cache_key = (city.strip().lower(), days)
        cached = self._cache.get(cache_key)
        if cached and time.time() - cached[0] < 900:  # 15 min
            return cached[1]
        p = self.place(city)
        r = self.client.get(
            FORECAST_URL,
            params={
                "latitude": p["latitude"],
                "longitude": p["longitude"],
                "current": "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m",
                "daily": "weather_code,temperature_2m_min,temperature_2m_max,precipitation_probability_max,precipitation_sum",
                "timezone": "auto",
                "forecast_days": days,
            },
        )
        r.raise_for_status()
        data = r.json()
        where = ", ".join(x for x in (p.get("name"), p.get("admin1"), p.get("country")) if x)
        cur = data.get("current") or {}
        lines = [
            f"{where} — agora: {cur.get('temperature_2m')} °C (sensação {cur.get('apparent_temperature')} °C), "
            f"{WMO.get(cur.get('weather_code'), 'tempo indefinido')}, umidade {cur.get('relative_humidity_2m')}%, "
            f"vento {cur.get('wind_speed_10m')} km/h."
        ]
        daily = data.get("daily") or {}
        for i, day in enumerate(daily.get("time", [])):
            label = "Hoje" if i == 0 else "Amanhã" if i == 1 else DAY_NAMES[time.strptime(day, "%Y-%m-%d").tm_wday]
            lines.append(
                f"{label} ({day[8:10]}/{day[5:7]}): {WMO.get(daily['weather_code'][i], 'tempo indefinido')}, "
                f"mín {daily['temperature_2m_min'][i]} °C, máx {daily['temperature_2m_max'][i]} °C, "
                f"chance de chuva {daily['precipitation_probability_max'][i]}% ({daily['precipitation_sum'][i]} mm)."
            )
        text = "\n".join(lines)
        self._cache[cache_key] = (time.time(), text)
        return text
