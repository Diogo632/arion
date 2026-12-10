"""Tudo o que o A.RION sabe, cortado em trechos pesquisáveis.

Fontes:
- memoria: cada nota de Memorias/ é um trecho só (são curtas);
- nota: qualquer outra nota do cofre (as que você escreve no Obsidian), cortada por seções/parágrafos;
- pdf: PDFs guardados no cofre (inclusive os que você mandou pelo app), lidos aqui no PC com pypdf;
- anexo: arquivos de texto que você mandou (Word, Excel, PowerPoint, código...), já lidos no envio;
- conversa: o histórico do app, uma troca (sua pergunta + resposta) por trecho.

A busca por palavras é um BM25 (o mesmo princípio dos buscadores): palavras raras pesam mais que palavras
comuns, e não importa acento nem maiúscula. Ele acha nomes, placas, códigos e números que a busca por
significado (embeddings) às vezes deixa passar.
"""
from __future__ import annotations

import datetime as dt
import logging
import math
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .vault import Note

log = logging.getLogger("airon.knowledge")

CHUNK_CHARS = 900
CHUNK_OVERLAP = 150
PDF_PAGES = 300  # páginas lidas por PDF
PDF_CHARS = 400_000

SOURCE_LABELS = {"memoria": "memória", "nota": "nota", "pdf": "PDF", "anexo": "arquivo", "conversa": "conversa"}

# palavras que aparecem em quase toda frase e não ajudam a achar nada
STOPWORDS = set(
    """
    a o e de da do das dos em no na nos nas um uma uns umas para pra pro por com sem que se ao aos as os
    eu tu ele ela nos vos eles elas me te lhe mim meu minha meus minhas seu sua seus suas nosso nossa
    isso isto esse essa este esta aquilo aquele aquela ai la aqui ali
    qual quais quando onde como quem porque pq oque sobre mais menos muito muita bem ja nao sim
    foi era ser ter tem tinha vai vou esta estou sao fazer faz fiz tenho estava pode posso quero queria
    voce voces vc arion lembra lembrar sabe falei falamos disse conversamos
    era eram mesmo mesma entao tambem ainda agora cade dessa desse disso nisso nesse nessa daquele daquela
    coisa coisas algo alguma algum tudo todo toda vez quanto quanta quantos quantas tipo acho preciso favor
    pode podia poderia seria tava ta tah ne aquilo dele dela deles delas pelo pela pelos pelas num numa
    """.split()
)


def plain(text: str) -> str:
    return unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()


def tokens(text: str) -> list[str]:
    """Palavras sem acento, sem as muito comuns, e com plural simples tirado ("cachorros" = "cachorro")."""
    out = []
    for word in re.findall(r"[a-z0-9]+", plain(text)):
        if word in STOPWORDS or (len(word) < 3 and not word.isdigit()):
            continue
        if len(word) > 4 and word.endswith("s") and not word.isdigit():
            word = word[:-1]
        out.append(word)
    return out


@dataclass
class Chunk:
    key: str  # único por trecho (ex.: "Projetos/horta.md#2", "conversa:<id>:<msg>")
    rel: str  # agrupa os trechos de uma mesma fonte (estatísticas e "memórias usadas")
    source: str  # memoria | nota | pdf | anexo | conversa
    title: str
    text: str
    kind: str  # fato, preferencia, licao, pesquisa, nota (para o ranking aprendido)
    date: dt.date
    ref: str = ""  # nome do arquivo, id da conversa ou do anexo
    note: Note | None = None
    embed_text: str = ""  # o texto que vira vetor (o das memórias é igual ao de antes: o cache continua valendo)
    words: list[str] = field(default_factory=list)

    @property
    def label(self) -> str:
        return SOURCE_LABELS.get(self.source, self.source)


def split_text(text: str, size: int = CHUNK_CHARS, overlap: int = CHUNK_OVERLAP) -> list[str]:
    """Corta um texto em trechos de ~size caracteres, de preferência entre parágrafos, com um pouco de
    sobreposição para uma frase na divisa não ficar sem contexto."""
    text = re.sub(r"\n{3,}", "\n\n", text.strip())
    if len(text) <= size:
        return [text] if text else []
    pieces: list[str] = []
    for block in re.split(r"\n(?=#{1,6} )|\n\s*\n", text):
        block = block.strip()
        if not block:
            continue
        while len(block) > size:  # parágrafo enorme: corta em frases
            cut = max(block.rfind(". ", 0, size), block.rfind("\n", 0, size))
            cut = cut + 1 if cut > size // 3 else size
            pieces.append(block[:cut].strip())
            block = block[cut:].strip()
        if block:
            pieces.append(block)
    chunks: list[str] = []
    current = ""
    for piece in pieces:
        if current and len(current) + len(piece) + 2 > size:
            chunks.append(current)
            tail = current[-overlap:]
            tail = tail[tail.find(" ") + 1 :] if " " in tail else tail
            current = f"{tail} {piece}" if overlap else piece
        else:
            current = f"{current}\n\n{piece}" if current else piece
    if current:
        chunks.append(current)
    return chunks


def read_pdf(path: Path) -> str:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    parts, total = [], 0
    for i, page in enumerate(reader.pages):
        if i >= PDF_PAGES or total >= PDF_CHARS:
            break
        try:
            text = page.extract_text() or ""
        except Exception:  # página com fonte estranha: pula
            continue
        text = re.sub(r"[ \t]+", " ", text).strip()
        if text:
            parts.append(f"[página {i + 1}] {text}")
            total += len(text)
    return "\n\n".join(parts)[:PDF_CHARS]


class BM25:
    """Busca por palavras-chave (Okapi BM25) sobre os trechos."""

    def __init__(self, docs: list[list[str]], k1: float = 1.4, b: float = 0.75):
        self.k1, self.b = k1, b
        self.n = len(docs)
        self.lengths = np.array([len(d) for d in docs], dtype=np.float32)
        self.avg = float(self.lengths.mean()) if self.n else 0.0
        self.postings: dict[str, list[tuple[int, int]]] = {}
        for i, doc in enumerate(docs):
            for word, count in Counter(doc).items():
                self.postings.setdefault(word, []).append((i, count))
        self.idf = {w: math.log(1 + (self.n - len(p) + 0.5) / (len(p) + 0.5)) for w, p in self.postings.items()}
        self.max_idf = math.log(1 + (self.n + 0.5) / 0.5) if self.n else 1.0

    def scores(self, query: list[str]) -> tuple[np.ndarray, np.ndarray]:
        """Nota BM25 de cada trecho e a cobertura (0 a 1): quanto do "peso" das palavras da pergunta o trecho
        contém. Palavras da pergunta que não existem em lugar nenhum contam como faltando (com peso máximo)."""
        score = np.zeros(self.n, dtype=np.float32)
        covered = np.zeros(self.n, dtype=np.float32)
        terms = list(dict.fromkeys(query))
        total = sum(self.idf.get(t, self.max_idf) for t in terms)
        if not terms or not self.n or total <= 0:
            return score, covered
        for term in terms:
            idf = self.idf.get(term)
            if idf is None:
                continue
            for i, tf in self.postings[term]:
                norm = tf * (self.k1 + 1) / (tf + self.k1 * (1 - self.b + self.b * self.lengths[i] / (self.avg or 1)))
                score[i] += idf * norm
                covered[i] += idf
        return score, covered / total
