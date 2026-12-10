"""Modo "Pensar mais": vale só durante uma resposta (botão 🧠 no app ou mensagem começando com "pense bem:").

Nessa resposta a pergunta pula os modelos rápidos e vai direto ao mais forte, o Gemini usa o raciocínio alto
(thinking_level="high") e o modelo reserva do Groq (gpt-oss) usa reasoning_effort="high" em vez de "low".
Fica num ContextVar para não ter que passar o parâmetro por todas as camadas (agente → roteador → provedores).
"""
from __future__ import annotations

import contextvars
import re

THINK_HARD: contextvars.ContextVar[bool] = contextvars.ContextVar("think_hard", default=False)

# "pense bem: ...", "pensa com calma, ...", "/pensar ..." no começo da mensagem
PREFIX = re.compile(r"^\s*(?:/pensar\b|pens[ea] (?:bem|com calma|com cuidado|profundamente))\s*[:,.\-–]?\s*", re.I)


def split_prefix(message: str) -> tuple[str, bool]:
    """(mensagem sem o gatilho, se pediu para pensar mais)."""
    m = PREFIX.match(message or "")
    if not m or not message[m.end():].strip():
        return message, False
    return message[m.end():], True
