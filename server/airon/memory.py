"""Memória de longo prazo: busca híbrida em tudo o que o A.RION sabe e gravação de novas memórias.

O que é pesquisado (veja knowledge.py): memórias, notas do cofre, PDFs, arquivos enviados e conversas antigas,
cortados em trechos.

Como a busca funciona (híbrida):
1. por significado: embeddings do Gemini (vetores guardados no SQLite e calculados uma vez por trecho);
2. por palavras: BM25, que acha nomes, números e códigos exatos;
3. as duas notas se juntam e o MemoryRanker (que aprende com seu 👍/👎) dá a ordem final.
Se a cota de embeddings acabar, a parte por significado vira TF-IDF local (scikit-learn), que funciona offline.

Os vetores dos trechos novos são calculados aos poucos, em segundo plano (index_pending), para não gastar
a cota de uma vez; enquanto um trecho não tem vetor, ele ainda é achado pelas palavras.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import logging
import re
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import linear_kernel

from .db import Database
from .knowledge import BM25, CHUNK_CHARS, Chunk, plain, read_pdf, split_text, tokens
from .learning import MemoryRanker, memory_features
from .vault import MEMORIAS, Note, Vault, parse_note

log = logging.getLogger("airon.memory")

# Limiares medidos em 19/11/2026 com gemini-embedding-2 (768 dimensões):
# - nota x nota: mesma ideia com outras palavras deu 0.934-0.990; ideias diferentes parecidas
#   (violão/piano, Lisboa/Porto, café/chá) deram 0.830-0.910. Duplicata a partir de 0.925.
# - pergunta x nota: memórias relacionadas deram 0.67-0.80; sem relação, 0.53-0.66 (MIN_SIM no .env).
DUPLICATE_SIM = 0.925
DUPLICATE_TFIDF = 0.80
TFIDF_MIN_SIM = 0.10
RELATIVE_GAP = 0.10  # descarta trechos muito piores que o melhor encontrado
LEX_COVERAGE = 0.6  # por palavras, o trecho precisa ter pelo menos 60% do "peso" das palavras da pergunta
LEX_BOOST = 0.08  # quanto achar as palavras da pergunta ajuda na nota final
LEX_MARGIN = 0.08  # quanto abaixo do piso de sentido um trecho achado pelas palavras ainda pode estar
CONVERSATION_PENALTY = 0.03  # memórias (já resumidas) vêm antes de trechos de conversa
MAX_PER_SOURCE = 2  # no máximo 2 trechos do mesmo arquivo/conversa por resposta
INLINE_EMBED = 24  # até quantos trechos novos de notas/arquivos a busca vetoriza na hora (uma chamada só)
SOURCE_PRIORITY = {"memoria": 0, "nota": 1, "pdf": 2, "anexo": 2, "conversa": 3}


class IndexPaused(RuntimeError):
    """O serviço de embeddings recusou (cota, rede): o índice tenta de novo mais tarde."""


@dataclass
class MemoryHit:
    chunk: Chunk
    similarity: float
    score: float
    features: list[float]
    coverage: float = 0.0
    terms: list[str] = field(default_factory=list)  # palavras da pergunta (mais raras primeiro), para o trecho

    @property
    def rel(self) -> str:
        return self.chunk.rel

    @property
    def note(self) -> Note | None:
        return self.chunk.note

    def snippet(self, limit: int) -> str:
        """O trecho cortado em `limit` caracteres; num trecho longo, a janela começa perto das palavras da pergunta."""
        text = re.sub(r"\s+", " ", self.chunk.text.replace("Related:", "")).strip()
        if len(text) <= limit:
            return text
        flat = plain(text)  # mesmo tamanho do original para letras acentuadas
        hits = [m.start() for t in self.terms if (m := re.search(rf"\b{re.escape(t)}", flat))]
        start = 0
        if hits and len(flat) == len(text):
            start = max(0, min(hits[0] - limit // 4, len(text) - limit))
            start = text.rfind(" ", 0, start) + 1 if start else 0
        piece = text[start : start + limit - 3].rstrip()
        return ("..." if start else "") + piece + ("..." if start + len(piece) < len(text) else "")

    def line(self) -> str:
        c = self.chunk
        if c.source == "memoria":
            return f"- [{c.kind} · {c.date:%Y-%m-%d}] {c.title}: {self.snippet(400)} (arquivo: {c.ref})"
        if c.source == "conversa":
            return f"- [conversa de {c.date:%d/%m/%Y} · \"{c.title}\"] {self.snippet(500)}"
        return f"- [{c.label} · {c.date:%Y-%m-%d}] {c.title}: {self.snippet(600)} ({c.label}: {c.rel})"

    def info(self) -> dict:
        """Para o app mostrar quais memórias ajudaram na resposta."""
        c = self.chunk
        return {"titulo": c.title, "origem": c.source, "tipo": c.kind, "ref": c.ref, "trecho": self.snippet(220)}


def _doc_format(title: str, body: str) -> str:
    # linhas de navegação (Related:, Up:) são iguais em todas as notas e deixariam memórias diferentes parecidas
    lines = [l for l in body.splitlines() if not l.strip().startswith(("Related:", "Up:", "<!--"))]
    return f"title: {title} | text: {chr(10).join(lines).strip()[:3000]}"


def _doc_text(note: Note) -> str:
    return _doc_format(note.title, note.body)


def _clean_body(body: str) -> str:
    return "\n".join(l for l in body.splitlines() if not l.strip().startswith(("Related:", "Up:", "<!--"))).strip()


class Embedder:
    """Embeddings com cache. Devolve None quando o serviço falha, para a busca cair no TF-IDF."""

    def __init__(self, llm, db: Database, model: str):
        self.llm = llm
        self.db = db
        self.model = model

    def key(self, text: str) -> str:
        return hashlib.sha1(f"{self.model}\n{text}".encode()).hexdigest()

    _key = key

    def cached(self, text: str) -> np.ndarray | None:
        return self.db.get_embedding(self.key(text))

    def embed(self, texts: list[str], raise_errors: bool = False) -> list[np.ndarray] | None:
        keys = [self.key(t) for t in texts]
        out: list[np.ndarray | None] = [self.db.get_embedding(k) for k in keys]
        missing = [i for i, v in enumerate(out) if v is None]
        if missing:
            try:
                vectors = self.llm.embed([texts[i] for i in missing])
            except Exception as exc:  # cota, rede, modelo: a busca segue com TF-IDF
                if raise_errors:
                    raise IndexPaused(str(exc)[:200]) from exc
                log.warning("Embeddings indisponíveis (%s); usando TF-IDF", str(exc)[:200])
                return None
            for i, vec in zip(missing, vectors):
                arr = np.asarray(vec, dtype=np.float32)
                if arr.size == 0:
                    if raise_errors:
                        raise IndexPaused("o serviço devolveu um vetor vazio")
                    return None
                self.db.put_embedding(keys[i], arr)
                out[i] = arr
        return [np.asarray(v, dtype=np.float32) for v in out]  # type: ignore[arg-type]


def _cosine(query: np.ndarray, matrix: np.ndarray) -> np.ndarray:
    qn = query / (np.linalg.norm(query) or 1.0)
    mn = matrix / np.clip(np.linalg.norm(matrix, axis=1, keepdims=True), 1e-9, None)
    return mn @ qn


def _tfidf(query: str, docs: list[str]) -> np.ndarray:
    vectorizer = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), strip_accents="unicode", lowercase=True)
    try:
        matrix = vectorizer.fit_transform(docs + [query])
    except ValueError:  # vocabulário vazio
        return np.zeros(len(docs))
    return linear_kernel(matrix[-1], matrix[:-1]).ravel()


def _parse_date(value: str | None) -> dt.date:
    try:
        return dt.date.fromisoformat((value or "")[:10])
    except ValueError:
        return dt.date.today()


class MemoryStore:
    def __init__(self, vault: Vault, db: Database, embedder: Embedder, ranker: MemoryRanker, min_sim: float = 0.66):
        self.vault = vault
        self.db = db
        self.embedder = embedder
        self.ranker = ranker
        self.min_sim = min_sim
        self.lock = threading.RLock()
        self._notes: dict[Path, tuple[float, Note]] = {}
        self._signature: tuple | None = None
        self._chunks: list[Chunk] = []
        self._bm25: BM25 | None = None
        self._tfidf_cache: tuple[TfidfVectorizer, object] | None = None
        self._vecs: dict[str, np.ndarray] = {}  # vetores já lidos do banco (chave = hash do texto)
        self._pdf_version = 0
        self.index_error: str | None = None
        self.index_last: float | None = None

    # ---------------- fontes ----------------
    def _load(self) -> list[Note]:
        """Relê só as notas que mudaram desde a última busca (inclusive as que você editar no Obsidian)."""
        with self.lock:
            current: dict[Path, tuple[float, Note]] = {}
            for path in self.vault.iter_note_paths():
                try:
                    mtime = path.stat().st_mtime
                    cached = self._notes.get(path)
                    current[path] = cached if cached and cached[0] == mtime else (mtime, parse_note(path))
                except OSError:
                    continue
            self._notes = current
            return [note for _, note in current.values() if note.body or note.title]

    def _pdf_paths(self) -> list[tuple[Path, float, int]]:
        out = []
        for path in self.vault.iter_paths((".pdf",)):
            try:
                st = path.stat()
            except OSError:
                continue
            out.append((path, st.st_mtime, st.st_size))
        return out

    def _note_chunks(self, note: Note) -> list[Chunk]:
        rel = self.vault.rel(note.path)
        if note.path.parent.name == MEMORIAS and note.path.parent.parent == self.vault.root:
            return [
                Chunk(rel, rel, "memoria", note.title, _clean_body(note.body), note.kind, note.date,
                      note.path.name, note, _doc_text(note))
            ]
        body = _clean_body(note.body)
        if len(body) <= CHUNK_CHARS * 1.5:  # nota curta: um trecho só (mesmo vetor de antes, já no cache)
            return [Chunk(rel, rel, "nota", note.title, body, note.kind, note.date, note.path.name, note, _doc_text(note))]
        return [
            Chunk(f"{rel}#{i}", rel, "nota", note.title, piece, note.kind, note.date, note.path.name, note,
                  _doc_format(note.title, piece))
            for i, piece in enumerate(split_text(body))
        ]

    def _pdf_chunks(self, pdfs: list[tuple[Path, float, int]], names: dict[str, str]) -> list[Chunk]:
        texts = self.db.doc_texts()
        out = []
        for path, mtime, size in pdfs:
            rel = self.vault.rel(path)
            cached = texts.get(rel)
            if not cached or cached[0] != mtime or cached[1] != size or not cached[2].strip():
                continue  # ainda não lido (o índice em segundo plano lê) ou PDF sem texto (escaneado)
            title = names.get(rel) or path.name
            date = dt.date.fromtimestamp(mtime)
            for i, piece in enumerate(split_text(cached[2])):
                out.append(Chunk(f"{rel}#{i}", rel, "pdf", title, piece, "nota", date, path.name, None,
                                 _doc_format(title, piece)))
        return out

    def _attachment_chunks(self) -> list[Chunk]:
        rows = self.db.query("SELECT id, name, path, text, created_at FROM attachments WHERE kind = 'texto' AND text IS NOT NULL")
        out = []
        for r in rows:
            if r["path"].lower().endswith(".md"):
                continue  # .md enviado já é uma nota do cofre
            date = _parse_date(r["created_at"])
            for i, piece in enumerate(split_text(r["text"])):
                out.append(Chunk(f"{r['path']}#{i}", r["path"], "anexo", r["name"], piece, "nota", date, r["id"], None,
                                 _doc_format(r["name"], piece)))
        return out

    def _conversation_chunks(self) -> list[Chunk]:
        """Uma troca (pergunta + resposta) por trecho. Trocas que a faxina tirou da busca (repetidas ou
        desatualizadas) ficam de fora; conversa antiga resumida entra como um trecho só com o resumo (mais o que
        veio depois dele)."""
        titles = {r["conversation_id"]: r["title"] for r in self.db.query("SELECT conversation_id, title FROM conversation_meta")}
        rows = self.db.query(
            "SELECT rowid, id, conversation_id, role, text, created_at FROM messages ORDER BY conversation_id, rowid"
        )
        hidden = self.db.hidden_messages()
        summaries = self.db.summaries()
        out: list[Chunk] = []
        first: dict[str, str] = {}
        question: dict[str, str] = {}
        summarized: set[str] = set()
        for r in rows:
            cid = r["conversation_id"]
            if r["role"] == "user":
                question[cid] = r["text"]
                first.setdefault(cid, r["text"])
                continue
            asked = question.pop(cid, "")
            if cid in summaries and r["rowid"] <= summaries[cid][1]:
                if cid not in summarized:  # o resumo entra no lugar das trocas que ele cobre
                    summarized.add(cid)
                    title = re.sub(r"\s+", " ", titles.get(cid) or first.get(cid) or "Conversa").strip()[:60]
                    text = f"Resumo da conversa: {summaries[cid][0]}"
                    out.append(Chunk(f"conversa:{cid}:resumo", f"conversa:{cid}", "conversa", title, text, "nota",
                                     _parse_date(r["created_at"]), cid, None, _doc_format(title, text)))
                continue
            if r["id"] in hidden or (not asked.strip() and not r["text"].strip()):
                continue
            title = re.sub(r"\s+", " ", titles.get(cid) or first.get(cid) or "Conversa").strip()[:60]
            asked_short = re.sub(r"\s+", " ", asked).strip()[:300]
            reply = r["text"].replace("(resposta interrompida)", "").strip()
            for i, piece in enumerate(split_text(reply, 700, 100) or [""]):
                text = f"Você: {asked_short}\nA.RION: {piece}"
                out.append(Chunk(f"conversa:{cid}:{r['id']}#{i}", f"conversa:{cid}", "conversa", title, text, "nota",
                                 _parse_date(r["created_at"]), cid, None, _doc_format(title, text)))
        return out

    def _corpus(self) -> tuple[list[Chunk], BM25]:
        """Todos os trechos e o índice por palavras; só refaz quando algo mudou."""
        with self.lock:
            notes = self._load()
            pdfs = self._pdf_paths()
            signature = (
                tuple(sorted((str(p), m) for p, (m, _) in self._notes.items())),
                tuple(sorted((str(p), m, s) for p, m, s in pdfs)),
                self.db.corpus_signature(),
                self._pdf_version,
            )
            if signature == self._signature and self._bm25 is not None:
                return self._chunks, self._bm25
            names = {r["path"]: r["name"] for r in self.db.query("SELECT path, name FROM attachments")}
            chunks: list[Chunk] = []
            for note in notes:
                chunks += self._note_chunks(note)
            chunks += self._pdf_chunks(pdfs, names)
            chunks += self._attachment_chunks()
            chunks += self._conversation_chunks()
            for c in chunks:
                c.words = tokens(f"{c.title} {c.text}")
            self._chunks, self._bm25, self._signature, self._tfidf_cache = chunks, BM25([c.words for c in chunks]), signature, None
            return chunks, self._bm25

    # ---------------- vetores ----------------
    def _vector(self, chunk: Chunk) -> np.ndarray | None:
        key = self.embedder.key(chunk.embed_text)
        vec = self._vecs.get(key)
        if vec is None:
            vec = self.db.get_embedding(key)
            if vec is not None:
                self._vecs[key] = vec
        return vec

    def _embed_now(self, chunks: list[Chunk]) -> bool:
        """Calcula já os vetores que faltam (só para poucos trechos, como memórias novas). False se falhou."""
        missing = [c for c in chunks if self._vector(c) is None]
        if not missing:
            return True
        vecs = self.embedder.embed([c.embed_text for c in missing])
        if vecs is None:
            return False
        for c, v in zip(missing, vecs):
            self._vecs[self.embedder.key(c.embed_text)] = v
        return True

    def _tfidf_scores(self, query: str, chunks: list[Chunk]) -> np.ndarray:
        if self._tfidf_cache is None:
            vectorizer = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), strip_accents="unicode", lowercase=True)
            try:
                matrix = vectorizer.fit_transform([f"{c.title} {c.text}" for c in chunks])
            except ValueError:
                return np.zeros(len(chunks))
            self._tfidf_cache = (vectorizer, matrix)
        vectorizer, matrix = self._tfidf_cache
        return linear_kernel(vectorizer.transform([query]), matrix).ravel()

    # ---------------- busca ----------------
    def search(
        self,
        query: str,
        k: int = 5,
        sources: set[str] | None = None,
        exclude_conversation: str | None = None,
    ) -> list[MemoryHit]:
        """Busca híbrida. sources limita as fontes (ex.: {"memoria"}); exclude_conversation tira a conversa atual
        (ela já está no histórico)."""
        if not query.strip():
            return []
        with self.lock:
            chunks, bm25 = self._corpus()
            skip = f"conversa:{exclude_conversation}" if exclude_conversation else None
            pool = [i for i, c in enumerate(chunks) if (sources is None or c.source in sources) and c.rel != skip]
            if not pool:
                return []
            query_terms = tokens(query)
            bm_scores, coverage = bm25.scores(query_terms)
            rare_first = sorted(set(query_terms), key=lambda t: -bm25.idf.get(t, 0.0))
            # memórias sempre têm vetor na hora; poucas notas/arquivos novos também; o resto (ex.: um cofre
            # inteiro na primeira vez, ou as conversas) vem do índice em segundo plano
            now = [chunks[i] for i in pool if chunks[i].source == "memoria"]
            fresh = [chunks[i] for i in pool if chunks[i].source in ("nota", "pdf", "anexo") and self._vector(chunks[i]) is None]
            semantic = self._embed_now(now + (fresh if len(fresh) <= INLINE_EMBED else []))
            sims = np.full(len(chunks), np.nan, dtype=np.float32)
            if semantic:
                qvec = self.embedder.embed([f"task: search result | query: {query}"])
                semantic = qvec is not None
            if semantic:
                have = [(i, v) for i in pool if (v := self._vector(chunks[i])) is not None]
                if have:
                    idx = np.array([i for i, _ in have])
                    sims[idx] = _cosine(qvec[0], np.vstack([v for _, v in have]))
                known = sims[pool][~np.isnan(sims[pool])]
                floor = max(self.min_sim, float(known.max()) - RELATIVE_GAP) if known.size else 1.0
            else:
                tf = self._tfidf_scores(query, chunks)
                sims[pool] = tf[pool]
                floor = TFIDF_MIN_SIM
            # candidatos: parecidos no sentido OU com as palavras da pergunta
            # (um trecho que tem as palavras mas cujo sentido é claramente outro fica de fora)
            lexical = [
                i for i in pool
                if coverage[i] >= LEX_COVERAGE and bm_scores[i] > 0
                and not (semantic and not np.isnan(sims[i]) and sims[i] < floor - LEX_MARGIN)
            ]
            lexical = sorted(lexical, key=lambda i: -bm_scores[i])[:20]
            by_meaning = [i for i in pool if not np.isnan(sims[i]) and sims[i] >= floor]
            by_meaning = sorted(by_meaning, key=lambda i: -sims[i])[: max(k * 4, 20)]
            candidates = list(dict.fromkeys(by_meaning + lexical))
            if not candidates:
                return []
            today = dt.date.today()
            feats, extras = [], []
            for i in candidates:
                c = chunks[i]
                sim = float(sims[i]) if not np.isnan(sims[i]) else self.min_sim if semantic else TFIDF_MIN_SIM
                used, helpful, unhelpful = self.db.memory_stats(c.rel)
                feats.append(memory_features(sim, float(coverage[i]), (today - c.date).days, used, helpful, unhelpful, c.kind))
                extras.append(LEX_BOOST * float(coverage[i]) - (CONVERSATION_PENALTY if c.source == "conversa" else 0.0))
            scores = self.ranker.score(feats)
            hits = [
                MemoryHit(chunks[i], f[0], float(s) + e, f, float(coverage[i]), [t for t in rare_first if t in chunks[i].words])
                for i, s, e, f in zip(candidates, scores, extras, feats)
            ]
            hits.sort(key=lambda h: h.score, reverse=True)
            out, per_source = [], {}
            for h in hits:
                if per_source.get(h.rel, 0) >= MAX_PER_SOURCE:
                    continue
                per_source[h.rel] = per_source.get(h.rel, 0) + 1
                out.append(h)
                if len(out) >= k:
                    break
            return out

    def usage(self, hit: MemoryHit, reply: str) -> float:
        """Quanto da memória aparece na resposta (0 a 1): a parte das palavras mais raras dela que a resposta
        repete. Serve para dar o crédito de um 👍 só às memórias que a resposta realmente usou."""
        words = set(tokens(reply))
        bm25 = self._bm25
        idf = bm25.idf if bm25 else {}
        top = bm25.max_idf if bm25 else 1.0
        terms = sorted(set(hit.chunk.words), key=lambda t: -idf.get(t, top))[:12]
        total = sum(idf.get(t, top) for t in terms)
        if not total:
            return 0.0
        return sum(idf.get(t, top) for t in terms if t in words) / total

    # ---------------- índice em segundo plano ----------------
    def _read_new_pdfs(self, max_files: int = 3) -> int:
        texts = self.db.doc_texts()
        done = 0
        for path, mtime, size in self._pdf_paths():
            rel = self.vault.rel(path)
            cached = texts.get(rel)
            if cached and cached[0] == mtime and cached[1] == size:
                continue
            if done >= max_files:
                break
            try:
                text = read_pdf(path)
            except Exception as exc:  # protegido por senha, corrompido...
                log.warning("Não consegui ler o PDF %s: %s", rel, exc)
                text = ""
            self.db.put_doc_text(rel, mtime, size, text)
            done += 1
        if done:
            with self.lock:
                self._pdf_version += 1
        return done

    def index_pending(self, budget: int = 40) -> int:
        """Lê PDFs novos e calcula os vetores que faltam (no máximo `budget` por vez). Devolve quantos calculou."""
        self._read_new_pdfs()
        with self.lock:
            chunks, _ = self._corpus()
            missing = [c for c in chunks if self._vector(c) is None]
        if not missing:
            return 0
        missing.sort(key=lambda c: (SOURCE_PRIORITY.get(c.source, 9), -c.date.toordinal()))
        batch = list({self.embedder.key(c.embed_text): c for c in missing[:budget]}.values())
        vecs = self.embedder.embed([c.embed_text for c in batch], raise_errors=True)
        with self.lock:
            for c, v in zip(batch, vecs or []):
                self._vecs[self.embedder.key(c.embed_text)] = v
        return len(batch)

    def live_embedding_keys(self) -> set[str]:
        """Vetores que ainda servem: os dos trechos atuais (memórias, notas, PDFs, arquivos, conversas)."""
        with self.lock:
            chunks, _ = self._corpus()
            return {self.embedder.key(c.embed_text) for c in chunks}

    def clean_orphan_vectors(self) -> int:
        """Apaga vetores que não pertencem mais a nenhum trecho: notas que mudaram, conversas apagadas, trocas
        escondidas ou resumidas, perguntas antigas (o cache de cada busca). Devolve quantos apagou."""
        live = self.live_embedding_keys()
        orphans = self.db.embedding_keys() - live
        removed = self.db.delete_embeddings(orphans)
        with self.lock:
            for key in orphans:
                self._vecs.pop(key, None)
        return removed

    def conversation_vectors(self) -> list[tuple[Chunk, np.ndarray]]:
        """O primeiro trecho de cada troca de conversa que já tem vetor (para a faxina achar trocas parecidas)."""
        with self.lock:
            chunks, _ = self._corpus()
            out = []
            for c in chunks:
                if c.source != "conversa" or not c.key.endswith("#0"):
                    continue
                vec = self._vector(c)
                if vec is not None:
                    out.append((c, vec))
            return out

    def index_status(self) -> dict:
        with self.lock:
            chunks, _ = self._corpus()
            by_source: dict[str, dict[str, int]] = {}
            files: dict[str, set[str]] = {}
            for c in chunks:
                item = by_source.setdefault(c.source, {"trechos": 0, "com_vetor": 0})
                item["trechos"] += 1
                item["com_vetor"] += int(self._vector(c) is not None)
                files.setdefault(c.source, set()).add(c.rel)
            for source, item in by_source.items():
                item["itens"] = len(files[source])
            total = len(chunks)
            ready = sum(i["com_vetor"] for i in by_source.values())
        return {
            "trechos": total,
            "com_vetor": ready,
            "pendentes": total - ready,
            "fontes": by_source,
            "erro": self.index_error,
            "ultimo": self.index_last,
        }

    def start_indexer(self, every_s: int = 60, budget: int = 40, daily_cap: int = 1000) -> None:
        """Calcula aos poucos os vetores dos trechos novos, respeitando um limite por dia (cota gratuita)."""

        def loop() -> None:
            time.sleep(20)  # deixa o servidor terminar de subir
            while True:
                wait = every_s
                try:
                    today = dt.date.today().isoformat()
                    day, _, count = self.db.get_state("indice:dia", "").partition(":")
                    used = int(count) if day == today and count.isdigit() else 0
                    if used >= daily_cap:
                        wait = 1800
                    else:
                        n = self.index_pending(min(budget, daily_cap - used))
                        self.db.set_state("indice:dia", f"{today}:{used + n}")
                        self.index_error = None
                        self.index_last = time.time()
                        wait = every_s if n else 180
                except IndexPaused as exc:
                    self.index_error = f"Embeddings pausados: {exc}"
                    log.info("Índice da memória pausado (%s); tento de novo em 10 min", exc)
                    wait = 600
                except Exception as exc:  # índice com problema não pode derrubar o servidor
                    self.index_error = str(exc)[:200]
                    log.exception("Falha no índice da memória")
                    wait = 600
                time.sleep(wait)

        threading.Thread(target=loop, name="arion-indice", daemon=True).start()

    # ---------------- memórias ----------------
    def _similarities(self, probe: str, notes: list[Note], as_document: bool = False) -> tuple[np.ndarray, bool]:
        """Similaridade de cada nota com uma pergunta (busca) ou com outra nota (as_document, para duplicatas)."""
        docs = [_doc_text(n) for n in notes]
        text = probe if as_document else f"task: search result | query: {probe}"
        vectors = self.embedder.embed(docs + [text])
        if vectors is not None:
            return _cosine(vectors[-1], np.vstack(vectors[:-1])), True
        return _tfidf(probe, docs), False

    def memory_vectors(self, notes: list[Note]) -> np.ndarray | None:
        """Vetores de várias memórias (para a arrumação noturna achar parecidas). None se a cota acabou."""
        vectors = self.embedder.embed([_doc_text(n) for n in notes])
        return np.vstack(vectors) if vectors else None

    def find_duplicate(self, text: str, title: str = "") -> MemoryHit | None:
        notes = [n for n in self._load() if n.path.parent.name == MEMORIAS]
        if not notes:
            return None
        sims, semantic = self._similarities(_doc_format(title, text), notes, as_document=True)
        best = int(np.argmax(sims))
        threshold = DUPLICATE_SIM if semantic else DUPLICATE_TFIDF
        if float(sims[best]) >= threshold:
            note = notes[best]
            rel = self.vault.rel(note.path)
            chunk = Chunk(rel, rel, "memoria", note.title, _clean_body(note.body), note.kind, note.date, note.path.name, note)
            return MemoryHit(chunk, float(sims[best]), float(sims[best]), [])
        return None

    def add(
        self,
        text: str,
        kind: str,
        title: str,
        source: str,
        tags: list[str] | None = None,
        related: list[tuple[Path, str]] | None = None,
    ) -> Path | None:
        """Grava uma memória nova. Devolve None se já existir uma memória com o mesmo sentido."""
        text = text.strip()
        if not text:
            return None
        with self.lock:
            if self.find_duplicate(text, title):
                return None
            path = self.vault.write_memory(title or text[:60], text, kind, tags=tags, source=source, related=related)
            self._notes.pop(path, None)
            return path

    def lessons(self, limit: int = 8) -> list[str]:
        notes = [n for n in self.vault.memory_notes() if n.kind == "licao"]
        notes.sort(key=lambda n: (n.date, n.path.name), reverse=True)
        return [f"- {n.title}: {n.summary}" for n in notes[:limit]]

    def preferences(self, limit: int = 12) -> list[str]:
        """Preferências explícitas do usuário: vão sempre no prompt (antes dependiam da busca e às vezes não vinham)."""
        notes = [n for n in self.vault.memory_notes() if n.kind == "preferencia"]
        notes.sort(key=lambda n: (n.date, n.path.name), reverse=True)
        return [f"- {n.title}: {_full_text(n)}" for n in notes[:limit]]

    def count(self) -> int:
        return len(self.vault.memory_notes())


def _full_text(note, limit: int = 400) -> str:
    """O texto da nota sem o corte de 90 caracteres do resumo (uma preferência cortada perde o essencial)."""
    lines = [
        line.strip()
        for line in note.body.splitlines()
        if line.strip() and not line.strip().startswith(("#", "Related:", "Up:", "<!--"))
    ]
    text = " ".join(lines)
    return text if len(text) <= limit else text[: limit - 3].rstrip() + "..."
