"""Arrumação noturna da memória.

1. Junta memórias repetidas ou que se completam: memórias do mesmo tipo com sentido muito parecido vão para a IA,
   que decide se viram uma só (quando uma corrige a outra, vale a mais recente). As antigas vão para a lixeira do
   Obsidian (.trash), de onde dá para recuperar, e o histórico de uso/👍 delas passa para a nova.
2. Reescreve a nota "Sobre mim" (Sobre-mim.md na raiz do cofre): um retrato do usuário feito só a partir das
   memórias. O resumo do começo vai junto de toda conversa. Se você apagar a linha de marcação da nota, o A.RION
   para de reescrevê-la (e continua lendo o seu texto).

3. Faxina do histórico de conversas (nada do histórico é apagado; só a BUSCA fica mais limpa):
   - trocas parecidas (pergunta + resposta) vão para a IA: as antigas que são "repetidas" ou "desatualizadas"
     (uma mais nova corrige o que elas dizem) saem da busca; a conversa continua inteira no histórico e no
     Obsidian;
   - conversas paradas há mais de 90 dias ganham um resumo, que entra na busca no lugar das trocas;
   - vetores que sobraram (de notas que mudaram, conversas apagadas, trocas escondidas ou resumidas) são
     apagados, e uma vez por semana o banco é compactado.

Roda uma vez por dia, 30 min depois que o servidor sobe (o PC fica suspenso de madrugada, então esperar a
madrugada fazia ela rodar só a cada 2 dias), e pelo botão "Arrumar agora" na tela de Memórias.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import re
import threading
import time
from pathlib import Path

import numpy as np

from .db import Database
from .memory import MemoryStore
from .profile import ProfileStore
from .vault import INDEX, SOBRE_MIM, Note, Vault, frontmatter, parse_note

log = logging.getLogger("airon.arrumacao")

MERGE_SIM = 0.86  # a partir daqui a IA olha o par (ideias diferentes parecidas ficam entre 0.83 e 0.91)
MAX_GROUP = 6
MAX_GROUPS = 8  # grupos analisados por noite (cada um é uma chamada à IA)
INTERVAL_S = 20 * 3600  # "Arrumar agora" e a sincronização usam isto para saber se já está em dia
STARTUP_WAIT_S = 30 * 60  # depois que o PC liga, espera 30 min (não disputa a IA com as primeiras conversas)
MIN_GAP_S = 12 * 3600  # nunca duas vezes em menos de 12 h (ex.: 23h50 e 0h30)
ABOUT_MARKER = "<!-- gerado pelo A.RION toda noite a partir das memórias: se apagar esta linha, ele para de reescrever esta nota -->"
ABOUT_LIMIT = 700  # caracteres do resumo que vão em toda conversa

MERGE_PROMPT = """Você organiza a memória de longo prazo do assistente A.RION. As memórias abaixo parecem falar \
da mesma coisa. Decida:
- "juntar": se dizem a mesma coisa, se uma completa a outra ou se uma corrige ou contradiz a outra (aí vale só a \
mais recente: não mantenha o que ela desmente);
- "manter": se são assuntos diferentes que só se parecem.
Se for juntar, escreva UMA memória com tudo o que ainda vale, em uma a três frases, em terceira pessoa \
("O usuário..."), sem inventar nada, e um título curto (até 8 palavras).
Responda só com JSON, sem comentários: {{"acao": "juntar" ou "manter", "titulo": "...", "texto": "..."}}

Memórias (da mais antiga para a mais recente):
{items}
"""

DUP_CONV_SIM = 0.90  # trocas de conversas diferentes que podem dizer o mesmo
SAME_CONV_SIM = 0.95  # na mesma conversa o título é igual e infla a semelhança: exige mais
MAX_CONV_GROUPS = 8  # grupos de trocas analisados por noite (cada um é uma chamada à IA)
MAX_SUMMARIES = 10  # conversas antigas resumidas por noite
VACUUM_EVERY_S = 7 * 24 * 3600

CONV_PROMPT = """Você organiza o histórico de conversas do assistente A.RION para a busca dele. Abaixo há trocas \
(pergunta do usuário + resposta) parecidas, da mais antiga para a mais recente. Para cada troca que NÃO é a última, \
decida:
- "repetida": diz praticamente o mesmo que uma troca mais recente (mesma pergunta e mesma resposta, com outras palavras);
- "desatualizada": uma troca mais recente corrige, atualiza ou contradiz o que ela diz (ex.: mudou de endereço);
- "manter": tem informação diferente que ainda vale.
Na dúvida, "manter". Responda só com JSON: {{"decisoes": [{{"n": 1, "acao": "repetida"}}]}}

Trocas:
{items}
"""

SUMMARY_PROMPT = """Resuma esta conversa entre o usuário e o assistente A.RION para servir de memória de busca no \
futuro. Em até 5 frases (no máximo 600 caracteres), diga os assuntos, as decisões, os fatos sobre o usuário e as \
conclusões. Não invente nada. Sem títulos nem listas.

Conversa (de {date}):
{transcript}
"""

ABOUT_PROMPT = """Escreva a nota "Sobre mim" de {name} para o Obsidian usando SÓ as memórias abaixo (não invente \
nada). Use Markdown com estas seções, nesta ordem, pulando as que ficarem vazias:

## Resumo
(um parágrafo de no máximo 400 caracteres com o mais importante para um assistente saber sobre {name})

## Quem é
## Trabalho e projetos
## Pessoas próximas
## Gostos e preferências
## Como quer ser atendido

Nas seções, use tópicos curtos. Se uma memória contradiz outra, vale a mais recente. Não escreva título principal, \
frontmatter nem cercas de código.

Memórias (data · tipo · título: texto):
{items}
"""


def _json_object(text: str) -> dict | None:
    match = re.search(r"\{.*\}", text or "", re.S)
    if not match:
        return None
    try:
        value = json.loads(match.group(0))
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def _message_id(chunk) -> str:
    """Id da resposta de um trecho de conversa ("conversa:<conversa>:<resposta>#<n>")."""
    return chunk.key.split(":", 2)[2].split("#", 1)[0]


def _memory_text(note: Note) -> str:
    lines = [l for l in note.body.splitlines() if not l.strip().startswith(("Related:", "Up:", "<!--"))]
    return re.sub(r"\s+", " ", " ".join(lines)).strip()


def _groups(notes: list[Note], vectors: np.ndarray) -> list[list[int]]:
    """Grupos de memórias do mesmo tipo ligadas por similaridade alta (componentes conexos)."""
    norm = vectors / np.clip(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9, None)
    sims = norm @ norm.T
    parent = list(range(len(notes)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(len(notes)):
        for j in range(i + 1, len(notes)):
            if notes[i].kind == notes[j].kind and sims[i, j] >= MERGE_SIM:
                parent[find(i)] = find(j)
    clusters: dict[int, list[int]] = {}
    for i in range(len(notes)):
        clusters.setdefault(find(i), []).append(i)
    groups = [sorted(g, key=lambda i: (notes[i].date, notes[i].path.name))[-MAX_GROUP:] for g in clusters.values() if len(g) > 1]
    groups.sort(key=lambda g: -max(float(sims[a, b]) for a in g for b in g if a != b))
    return groups


class Housekeeper:
    def __init__(
        self,
        memory: MemoryStore,
        vault: Vault,
        db: Database,
        llm,
        profile: ProfileStore,
        models: list[str] | None = None,
        cheap_models: list[str] | None = None,  # resumos e comparações de conversas: modelos rápidos, com muita cota
        summary_days: int = 90,
    ):
        self.memory = memory
        self.vault = vault
        self.db = db
        self.llm = llm
        self.profile = profile
        self.models = models
        self.cheap_models = cheap_models or models
        self.summary_days = summary_days
        self._lock = threading.Lock()
        self._about_cache: tuple[float, str] | None = None

    @property
    def about_path(self) -> Path:
        return self.vault.root / SOBRE_MIM

    # ---------------- resumo para as conversas ----------------
    def about_summary(self) -> str:
        """A seção Resumo da nota Sobre mim (ou o primeiro parágrafo, se você reescreveu a nota do seu jeito)."""
        path = self.about_path
        try:
            mtime = path.stat().st_mtime
        except OSError:
            return ""
        if self._about_cache and self._about_cache[0] == mtime:
            return self._about_cache[1]
        body = parse_note(path).body
        match = re.search(r"^##\s*Resumo\s*$(.*?)(?=^##\s|\Z)", body, re.S | re.M | re.I)
        text = match.group(1) if match else next((p for p in re.split(r"\n\s*\n", body) if p.strip() and not p.strip().startswith(("<!--", "#"))), "")
        text = re.sub(r"\s+", " ", text).strip()
        if len(text) > ABOUT_LIMIT:
            text = text[: ABOUT_LIMIT - 3].rstrip() + "..."
        self._about_cache = (mtime, text)
        return text

    # ---------------- arrumação ----------------
    def last(self) -> dict | None:
        try:
            return json.loads(self.db.get_state("arrumacao:ultima", "")) or None
        except ValueError:
            return None

    def due(self) -> bool:
        last = self.last()
        return last is None or time.time() - float(last.get("ts", 0)) >= INTERVAL_S

    def run(self) -> dict:
        with self._lock:
            report: dict = {"quando": dt.datetime.now().isoformat(timespec="seconds"), "ts": time.time(), "juntadas": [], "sobre_mim": False, "erros": []}
            try:
                report["juntadas"] = self._merge()
            except Exception as exc:
                log.warning("Arrumação: não deu para juntar memórias (%s)", exc)
                report["erros"].append(f"Juntar memórias: {str(exc)[:160]}")
            try:
                report["sobre_mim"] = self._write_about()
            except Exception as exc:
                log.warning("Arrumação: não deu para escrever o Sobre mim (%s)", exc)
                report["erros"].append(f"Sobre mim: {str(exc)[:160]}")
            report["faxina"] = self._tidy_history(report["erros"])
            self.db.set_state("arrumacao:ultima", json.dumps(report, ensure_ascii=False))
            f = report["faxina"]
            if report["juntadas"] or report["sobre_mim"] or f["escondidas"] or f["resumidas"] or f["vetores_apagados"]:
                log.info(
                    "Arrumação: %d grupos juntados, Sobre mim %s, %d trocas fora da busca, %d conversas resumidas, "
                    "%d vetores que sobraram apagados",
                    len(report["juntadas"]), "atualizado" if report["sobre_mim"] else "igual", len(f["escondidas"]),
                    f["resumidas"], f["vetores_apagados"],
                )
            return report

    def _kept(self) -> set[str]:
        try:
            return set(json.loads(self.db.get_state("arrumacao:manter", "[]")))
        except ValueError:
            return set()

    def _merge(self) -> list[dict]:
        notes = self.vault.memory_notes()
        if len(notes) < 2:
            return []
        vectors = self.memory.memory_vectors(notes)
        if vectors is None:
            raise RuntimeError("embeddings indisponíveis agora (cota); tento na próxima noite")
        kept = self._kept()
        merged: list[dict] = []
        asked = 0
        for group in _groups(notes, vectors):
            members = [notes[i] for i in group]
            signature = "|".join(sorted(n.path.name for n in members))
            if signature in kept:
                continue  # a IA já disse que são coisas diferentes
            if asked >= MAX_GROUPS:
                break
            asked += 1
            items = "\n".join(f"- {n.date:%Y-%m-%d} · {n.title}: {_memory_text(n)[:500]}" for n in members)
            text, _ = self.llm.generate(
                "Você organiza memórias. Responda só com JSON.", [], MERGE_PROMPT.format(items=items), [], models=self.models
            )
            answer = _json_object(text) or {}
            new_text = str(answer.get("texto", "")).strip()
            if str(answer.get("acao", "")).lower() != "juntar" or not new_text:
                kept.add(signature)
                continue
            title = str(answer.get("titulo", "")).strip() or members[-1].title
            tags = sorted({t for n in members for t in n.meta.get("tags", []) if isinstance(t, str)} - {"arion", "memoria", members[0].kind})
            path = self.vault.write_memory(title, new_text, members[0].kind, tags=tags, source="arrumacao")
            new_rel = self.vault.rel(path)
            for n in members:
                used, helpful, unhelpful = self.db.memory_stats(self.vault.rel(n.path))
                if used or helpful or unhelpful:
                    self.db.bump_memory(new_rel, used=used, helpful=helpful, unhelpful=unhelpful)
                self.vault.trash_memory(n.path)
            merged.append({"de": [n.title for n in members], "para": title, "arquivo": path.name})
        self.db.set_state("arrumacao:manter", json.dumps(sorted(kept)[-500:], ensure_ascii=False))
        return merged

    def _write_about(self) -> bool:
        path = self.about_path
        if path.exists() and ABOUT_MARKER not in path.read_text(encoding="utf-8", errors="replace"):
            return False  # você assumiu a nota: o A.RION só lê
        notes = [n for n in self.vault.memory_notes() if n.kind in ("fato", "preferencia", "licao")]
        if not notes:
            return False
        notes.sort(key=lambda n: (n.date, n.path.name))
        notes = notes[-150:]
        name = self.profile.get().como_chamar or "o usuário"
        fingerprint = hashlib.sha1(
            (name + "\n" + "\n".join(f"{n.path.name}:{n.mtime}" for n in notes)).encode()
        ).hexdigest()
        if path.exists() and self.db.get_state("arrumacao:sobre_mim") == fingerprint:
            return False  # nenhuma memória mudou desde a última vez
        items = "\n".join(f"- {n.date:%Y-%m-%d} · {n.kind} · {n.title}: {_memory_text(n)[:300]}" for n in notes)
        text, _ = self.llm.generate(
            "Você escreve notas pessoais claras em português do Brasil.", [], ABOUT_PROMPT.format(name=name, items=items), [],
            models=self.models,
        )
        body = re.sub(r"^```\w*\s*|\s*```$", "", (text or "").strip())
        body = re.sub(r"^#\s+.*\n+", "", body).strip()
        if "## " not in body:
            raise RuntimeError("a IA não devolveu a nota no formato esperado")
        meta = {"title": "Sobre mim", "date": dt.date.today(), "tags": ["arion", "perfil"]}
        content = (
            frontmatter(meta)
            + f"{ABOUT_MARKER}\n# Sobre mim\n\n"
            + "O que o A.RION sabe sobre você, montado a partir das [memórias](Memorias/INDEX.md). "
            + "Para mudar algo, corrija a memória (ou peça na conversa).\n\n"
            + body
            + "\n\nUp: [A.RION](INDEX.md)\n"
        )
        path.write_text(content, encoding="utf-8")
        self.db.set_state("arrumacao:sobre_mim", fingerprint)
        self._link_from_root()
        return True

    # ---------------- faxina do histórico ----------------
    def _tidy_history(self, errors: list[str]) -> dict:
        out = {"escondidas": [], "resumidas": 0, "vetores_apagados": 0, "liberado": 0, "compactou": False}
        before = self.db.file_size()
        steps = (
            ("Conversas repetidas", lambda: out.__setitem__("escondidas", self._hide_repeated())),
            ("Resumos", lambda: out.__setitem__("resumidas", self._summarize_old())),
            ("Vetores", lambda: out.__setitem__("vetores_apagados", self.memory.clean_orphan_vectors())),
        )
        for label, step in steps:
            try:
                step()
            except Exception as exc:
                log.warning("Faxina: %s falhou (%s)", label, exc)
                errors.append(f"{label}: {str(exc)[:160]}")
        out["liberado"] = max(0, before - self.db.file_size())
        try:
            last = float(self.db.get_state("faxina:compactado", "0") or 0)
            if time.time() - last >= VACUUM_EVERY_S:
                out["liberado"] += self.db.vacuum()
                out["compactou"] = True
                self.db.set_state("faxina:compactado", str(time.time()))
        except Exception as exc:
            errors.append(f"Compactar o banco: {str(exc)[:160]}")
        return out

    def _hide_repeated(self) -> list[dict]:
        """Trocas parecidas vão para a IA; as antigas repetidas ou desatualizadas saem da busca."""
        items = self.memory.conversation_vectors()
        if len(items) < 2:
            return []
        hidden_now = self.db.hidden_messages()
        items = [(c, v) for c, v in items if _message_id(c) not in hidden_now]
        order = {r["id"]: r["rowid"] for r in self.db.query("SELECT rowid, id FROM messages WHERE role = 'assistant'")}
        items = [(c, v) for c, v in items if _message_id(c) in order]
        items.sort(key=lambda cv: order[_message_id(cv[0])])
        if len(items) < 2:
            return []
        vectors = np.vstack([v for _, v in items])
        norm = vectors / np.clip(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9, None)
        sims = norm @ norm.T
        parent = list(range(len(items)))

        def find(i: int) -> int:
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        for i in range(len(items)):
            for j in range(i + 1, len(items)):
                same = items[i][0].ref == items[j][0].ref
                if sims[i, j] >= (SAME_CONV_SIM if same else DUP_CONV_SIM):
                    parent[find(i)] = find(j)
        clusters: dict[int, list[int]] = {}
        for i in range(len(items)):
            clusters.setdefault(find(i), []).append(i)
        groups = [sorted(g)[-MAX_GROUP:] for g in clusters.values() if len(g) > 1]
        kept = set(json.loads(self.db.get_state("faxina:manter", "[]") or "[]"))
        hidden: list[dict] = []
        asked = 0
        for group in groups:
            chunks = [items[i][0] for i in group]
            signature = "|".join(sorted(_message_id(c) for c in chunks))
            if signature in kept:
                continue
            if asked >= MAX_CONV_GROUPS:
                break
            asked += 1
            listing = "\n\n".join(f"{n}. ({c.date:%d/%m/%Y}) {c.text[:600]}" for n, c in enumerate(chunks, 1))
            text, _ = self.llm.generate(
                "Você organiza históricos de conversa. Responda só com JSON.", [], CONV_PROMPT.format(items=listing), [],
                models=self.cheap_models,
            )
            decisions = (_json_object(text) or {}).get("decisoes") or []
            newest = _message_id(chunks[-1])
            changed = False
            for d in decisions:
                try:
                    n = int(d.get("n"))
                except (TypeError, ValueError, AttributeError):
                    continue
                action = str(d.get("acao", "")).lower()
                if 1 <= n < len(chunks) and action in ("repetida", "desatualizada"):
                    c = chunks[n - 1]
                    self.db.hide_from_search(_message_id(c), action, newest)
                    question = c.text.split("\n", 1)[0].removeprefix("Você: ")
                    hidden.append({"pergunta": question[:120], "motivo": action, "data": c.date.isoformat()})
                    changed = True
            if not changed:
                kept.add(signature)
        self.db.set_state("faxina:manter", json.dumps(sorted(kept)[-1000:]))
        return hidden

    def _summarize_old(self) -> int:
        """Conversas paradas há mais de summary_days ganham um resumo, que entra na busca no lugar das trocas."""
        limit = (dt.datetime.now() - dt.timedelta(days=self.summary_days)).isoformat(timespec="seconds")
        summaries = self.db.summaries()
        rows = self.db.query(
            "SELECT conversation_id, MAX(created_at) AS last_at, MAX(rowid) AS last_rowid, MIN(created_at) AS first_at "
            "FROM messages GROUP BY conversation_id HAVING last_at < ? ORDER BY last_at",
            (limit,),
        )
        done = 0
        for r in rows:
            cid = r["conversation_id"]
            if cid in summaries and summaries[cid][1] >= r["last_rowid"]:
                continue
            if done >= MAX_SUMMARIES:
                break
            messages = self.db.messages(cid)
            transcript, size = [], 0
            for m in messages:
                piece = f"{'Usuário' if m['role'] == 'user' else 'A.RION'}: {m['text'][:800 if m['role'] == 'user' else 600]}"
                if size + len(piece) > 8000:
                    transcript.append("[...]")
                    break
                transcript.append(piece)
                size += len(piece)
            text, _ = self.llm.generate(
                "Você resume conversas em português do Brasil, sem inventar nada.", [],
                SUMMARY_PROMPT.format(date=r["first_at"][:10], transcript="\n".join(transcript)), [],
                models=self.cheap_models,
            )
            summary = re.sub(r"\s+", " ", (text or "")).strip()
            if not summary:
                continue
            self.db.put_summary(cid, summary[:800], r["last_rowid"])
            done += 1
        return done

    def _link_from_root(self) -> None:
        index = self.vault.root / INDEX
        try:
            text = index.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return
        if f"]({SOBRE_MIM})" not in text:
            line = f"- [Sobre mim]({SOBRE_MIM}): o que o A.RION sabe sobre você (refeito toda noite a partir das memórias)"
            index.write_text(text.rstrip("\n") + "\n" + line + "\n", encoding="utf-8")

    # ---------------- agenda ----------------
    def daily_due(self, now: dt.datetime | None = None) -> bool:
        """Ainda não rodou hoje (e a última foi há pelo menos 12 h)?"""
        now = now or dt.datetime.now()
        last = self.last()
        if not last:
            return True
        ran = dt.datetime.fromtimestamp(float(last.get("ts", 0)))
        return ran.date() < now.date() and (now - ran).total_seconds() >= MIN_GAP_S

    def start_nightly(self) -> None:
        """Uma vez por dia: 30 min depois que o servidor sobe e, se o PC ficar ligado, confere de novo a cada hora
        (o PC dorme de madrugada; com o horário fixo de 1h às 6h ela quase nunca rodava)."""

        def loop() -> None:
            time.sleep(STARTUP_WAIT_S)
            while True:
                try:
                    if self.daily_due():
                        self.run()
                except Exception:  # arrumação com problema não pode derrubar o servidor
                    log.exception("Falha na arrumação diária")
                time.sleep(3600)

        threading.Thread(target=loop, name="arion-arrumacao", daemon=True).start()
