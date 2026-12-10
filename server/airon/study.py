"""Treino de idiomas (alemão e inglês): cartões com revisão espaçada.

Cada cartão tem a frente em português, o verso no idioma (palavra ou frase curta) e uma dica (exemplo de uso).
Revisão espaçada no estilo Leitner: acertou, o cartão sobe de caixa e volta daqui a mais dias (1, 2, 4, 7, 15, 30,
60); errou, volta para a caixa 0 e aparece de novo na mesma sessão. Por dia: as revisões que venceram e até 5
cartões novos. Quando faltam cartões novos, a IA cria mais, no nível do usuário, sem repetir os que já existem.

Os cartões e o registro de cada dia ("idioma|AAAA-MM-DD": quantos revisou e acertou) sincronizam com o celular;
os dias seguidos de estudo viram a sequência 🔥.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import re
import unicodedata
import uuid
from difflib import SequenceMatcher

log = logging.getLogger("airon.estudo")

SCHEMA = """
CREATE TABLE IF NOT EXISTS study_cards (
    id TEXT PRIMARY KEY,
    lang TEXT NOT NULL,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_study_cards_lang ON study_cards(lang);
CREATE TABLE IF NOT EXISTS study_log (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL
);
"""

LANGS = {"de": "alemão", "en": "inglês"}
LEVELS = {"de": "iniciante (A1): palavras e frases do dia a dia", "en": "básico indo para o intermediário (A2/B1)"}
VOICES = {"de": "de-DE-KatjaNeural", "en": "en-US-JennyNeural"}  # voz do Edge que lê o verso
INTERVALS = [0, 1, 2, 4, 7, 15, 30, 60]  # dias até a próxima revisão, por caixa
NEW_PER_DAY = 5
SESSION_MAX = 20
LEARNED_BOX = 4  # da caixa 4 para cima conta como "aprendido"


class StudyError(ValueError):
    pass


def norm(text: str) -> str:
    """Para comparar respostas: minúsculas, sem acentos, sem pontuação, ß = ss."""
    t = (text or "").lower().replace("ß", "ss")
    t = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode("ascii")
    t = re.sub(r"[^\w\s]", " ", t)
    return " ".join(t.split())


def grade(answer: str, expected: str) -> str:
    """'certo', 'quase' (um errinho de digitação) ou 'errado'. Aceita qualquer uma das opções separadas por / ou ;."""
    a = norm(answer)
    if not a:
        return "errado"
    best = 0.0
    for option in re.split(r"[/;]| ou ", expected):
        e = norm(option)
        if not e:
            continue
        # artigo opcional no alemão e no inglês ("der Hund" = "Hund", "to go" = "go")
        variants = {e, re.sub(r"^(der|die|das|to|the|a|an) ", "", e)}
        for v in variants:
            if a == v or re.sub(r"^(der|die|das|to|the|a|an) ", "", a) == v:
                return "certo"
            best = max(best, SequenceMatcher(None, a, v).ratio())
    return "quase" if best >= 0.8 else "errado"


def _today() -> dt.date:
    return dt.date.today()


class Study:
    def __init__(self, db, llm=None, models: list[str] | None = None):
        self.db = db
        self.llm = llm
        self.models = models
        with db.lock:
            db.conn.executescript(SCHEMA)

    def _changed(self, entity: str, item_id: str, op: str = "upsert", origin: str = "pc", at: str | None = None) -> None:
        record = getattr(self.db, "record_change", None)
        if record:
            record(entity, item_id, op, origin, at)

    @staticmethod
    def _lang(lang: str) -> str:
        if lang not in LANGS:
            raise StudyError('Idioma inválido: use "de" (alemão) ou "en" (inglês).')
        return lang

    # ---------------- cartões ----------------
    def cards(self, lang: str) -> list[dict]:
        rows = self.db.query("SELECT data FROM study_cards WHERE lang = ?", (self._lang(lang),))
        return [json.loads(r["data"]) for r in rows]

    def get(self, card_id: str) -> dict:
        rows = self.db.query("SELECT data FROM study_cards WHERE id = ?", (card_id,))
        if not rows:
            raise KeyError(card_id)
        return json.loads(rows[0]["data"])

    def _put(self, card: dict, origin: str = "pc", at: str | None = None) -> dict:
        self.db.execute(
            "INSERT OR REPLACE INTO study_cards (id, lang, data, updated_at) VALUES (?, ?, ?, ?)",
            (card["id"], card["idioma"], json.dumps(card, ensure_ascii=False), dt.datetime.now().isoformat(timespec="seconds")),
        )
        self._changed("study_card", card["id"], origin=origin, at=at)
        return card

    def store(self, card: dict, origin: str, at: str | None) -> bool:
        """Cartão vindo do celular."""
        if card.get("idioma") not in LANGS or not card.get("frente") or not card.get("verso"):
            return False
        self._put(card, origin, at)
        return True

    def add(self, lang: str, items: list[dict], origem: str = "usuario") -> list[dict]:
        """Acrescenta cartões ({frente, verso, dica}); ignora os que já existem (mesmo verso)."""
        lang = self._lang(lang)
        have = {norm(c["verso"]) for c in self.cards(lang)}
        out = []
        for it in items:
            frente = re.sub(r"\s+", " ", str(it.get("frente") or "")).strip()[:200]
            verso = re.sub(r"\s+", " ", str(it.get("verso") or "")).strip()[:200]
            if not frente or not verso or norm(verso) in have:
                continue
            have.add(norm(verso))
            card = {
                "id": uuid.uuid4().hex[:12], "idioma": lang, "frente": frente, "verso": verso,
                "dica": re.sub(r"\s+", " ", str(it.get("dica") or "")).strip()[:300], "caixa": 0, "proxima": _today().isoformat(),
                "acertos": 0, "erros": 0, "nova": True, "origem": origem, "criada_em": dt.datetime.now().isoformat(timespec="seconds"),
                "ultima": None,
            }
            out.append(self._put(card))
        return out

    def delete(self, card_id: str, origin: str = "pc", at: str | None = None) -> None:
        self.get(card_id)
        self.db.execute("DELETE FROM study_cards WHERE id = ?", (card_id,))
        self._changed("study_card", card_id, "delete", origin, at)

    # ---------------- sessão ----------------
    def session(self, lang: str, today: dt.date | None = None) -> dict:
        """Os cartões de hoje (revisões vencidas + até 5 novos) e os números do idioma."""
        today = today or _today()
        cards = self.cards(lang)
        due = sorted((c for c in cards if not c.get("nova") and c["proxima"] <= today.isoformat()), key=lambda c: (c["caixa"], c["proxima"]))
        started_today = sum(1 for c in cards if c.get("estreia") == today.isoformat())  # novos já vistos hoje
        fresh = [c for c in cards if c.get("nova")][: max(0, NEW_PER_DAY - started_today)]
        items = (due + fresh)[:SESSION_MAX]
        return {"idioma": lang, "nome": LANGS[lang], "voz": VOICES[lang], "cartoes": items, **self.stats(lang, today, cards)}

    def stats(self, lang: str, today: dt.date | None = None, cards: list[dict] | None = None) -> dict:
        today = today or _today()
        cards = cards if cards is not None else self.cards(lang)
        logs = {r["id"]: json.loads(r["data"]) for r in self.db.query("SELECT id, data FROM study_log WHERE id LIKE ?", (f"{lang}|%",))}
        streak = 0
        day = today
        if f"{lang}|{day.isoformat()}" not in logs:
            day -= dt.timedelta(days=1)  # hoje ainda não estudou: a sequência vem de ontem
        while f"{lang}|{day.isoformat()}" in logs:
            streak += 1
            day -= dt.timedelta(days=1)
        today_log = logs.get(f"{lang}|{today.isoformat()}", {})
        return {
            "total": len(cards),
            "para_hoje": sum(1 for c in cards if not c.get("nova") and c["proxima"] <= today.isoformat()),
            "novos": sum(1 for c in cards if c.get("nova")),
            "aprendidos": sum(1 for c in cards if c.get("caixa", 0) >= LEARNED_BOX),
            "sequencia": streak,
            "hoje": {"revisados": today_log.get("revisados", 0), "acertos": today_log.get("acertos", 0)},
        }

    def answer(self, card_id: str, correct: bool, today: dt.date | None = None) -> dict:
        today = today or _today()
        card = self.get(card_id)
        if correct:
            card["caixa"] = min(card.get("caixa", 0) + 1, len(INTERVALS) - 1)
            card["acertos"] = card.get("acertos", 0) + 1
        else:
            card["caixa"] = 0
            card["erros"] = card.get("erros", 0) + 1
        card["proxima"] = (today + dt.timedelta(days=INTERVALS[card["caixa"]])).isoformat()
        if card.get("nova"):
            card["estreia"] = today.isoformat()
        card["nova"] = False
        card["ultima"] = dt.datetime.now().isoformat(timespec="seconds")
        self._put(card)
        self._log(card["idioma"], today, correct)
        return card

    def _log(self, lang: str, day: dt.date, correct: bool) -> None:
        lid = f"{lang}|{day.isoformat()}"
        rows = self.db.query("SELECT data FROM study_log WHERE id = ?", (lid,))
        data = json.loads(rows[0]["data"]) if rows else {"id": lid, "idioma": lang, "dia": day.isoformat(), "revisados": 0, "acertos": 0}
        data["revisados"] += 1
        data["acertos"] += 1 if correct else 0
        self.db.execute("INSERT OR REPLACE INTO study_log (id, data) VALUES (?, ?)", (lid, json.dumps(data, ensure_ascii=False)))
        self._changed("study_log", lid)

    def get_log(self, lid: str) -> dict | None:
        rows = self.db.query("SELECT data FROM study_log WHERE id = ?", (lid,))
        return json.loads(rows[0]["data"]) if rows else None

    def store_log(self, item: dict, origin: str, at: str | None) -> bool:
        """Registro do dia vindo do celular: vale o maior número (os dois lados contam o mesmo dia)."""
        lid = str(item.get("id") or "")
        if "|" not in lid or lid.split("|")[0] not in LANGS:
            return False
        mine = self.get_log(lid) or {}
        merged = {**item, "revisados": max(int(item.get("revisados") or 0), int(mine.get("revisados") or 0)),
                  "acertos": max(int(item.get("acertos") or 0), int(mine.get("acertos") or 0))}
        self.db.execute("INSERT OR REPLACE INTO study_log (id, data) VALUES (?, ?)", (lid, json.dumps(merged, ensure_ascii=False)))
        self._changed("study_log", lid, origin=origin, at=at)
        return True

    # ---------------- cartões novos pela IA ----------------
    def generate(self, lang: str, n: int = 10, theme: str = "") -> list[dict]:
        lang = self._lang(lang)
        if self.llm is None:
            raise StudyError("A IA não está disponível agora.")
        existing = [c["verso"] for c in self.cards(lang)][-150:]
        prompt = (
            f"Crie {n} cartões de estudo de {LANGS[lang]} para um brasileiro de nível {LEVELS[lang]}"
            + (f", sobre: {theme}" if theme else ", com palavras e expressões muito usadas no dia a dia, no trabalho com tecnologia e em viagem")
            + ". Cada cartão: \"frente\" (em português), \"verso\" (no idioma; no alemão, substantivos com o artigo, ex.: \"der Hund\") "
            "e \"dica\" (uma frase curta de exemplo no idioma, com a tradução entre parênteses). Varie: palavras, verbos e frases curtas. "
            "Não repita nenhum destes: " + (", ".join(existing) or "(nenhum ainda)") + ".\n"
            'Responda só com JSON, sem comentários: [{"frente": "...", "verso": "...", "dica": "..."}]'
        )
        text, _model = self.llm.generate("Você cria material de estudo de idiomas. Responda só com JSON.", [], prompt, [], models=self.models)
        match = re.search(r"\[.*\]", text or "", re.S)
        try:
            items = json.loads(match.group(0)) if match else []
        except ValueError:
            items = []
        if not isinstance(items, list):
            items = []
        added = self.add(lang, [i for i in items if isinstance(i, dict)], origem="ia")
        log.info("Estudo (%s): %d cartões novos da IA", lang, len(added))
        return added

    def ensure_new(self, lang: str, minimum: int = NEW_PER_DAY) -> int:
        """Garante cartões novos para a sessão de hoje (cria com a IA quando faltam)."""
        fresh = sum(1 for c in self.cards(lang) if c.get("nova"))
        if fresh >= minimum or self.llm is None:
            return 0
        try:
            return len(self.generate(lang, 10))
        except Exception as exc:
            log.warning("Estudo (%s): não consegui criar cartões novos (%s)", lang, exc)
            return 0
