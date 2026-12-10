"""Testes sem rede e sem chave: um Gemini falso e um cofre temporário."""
from __future__ import annotations

import datetime as dt
import hashlib
import re
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from airon.agent import Agent  # noqa: E402
from airon.config import Config  # noqa: E402

PREFIX_WORDS = {"title", "text", "task", "search", "result", "query"}


def bag_of_words(text: str, dim: int = 256) -> list[float]:
    vec = np.zeros(dim)
    for word in re.findall(r"\w{3,}", text.lower()):
        if word not in PREFIX_WORDS:
            vec[int(hashlib.md5(word.encode()).hexdigest(), 16) % dim] += 1
    return vec.tolist()


class FakeLLM:
    def __init__(self):
        self.calls: list[dict] = []
        self.script = None  # função (system, history, message, tools_por_nome) -> resposta
        self.extracted: list = []
        self.embed_fails = False
        self.upload_fails = False
        self.uploads: list[tuple[str, str]] = []
        self.reject_media = False  # simula o Gemini recusando um tipo de mídia
        self.on_piece = None  # chamado a cada pedaço do streaming (para simular o botão Parar)

    def generate(self, system, history, message, tools, files=(), on_delta=None, cancel=None, on_reset=None, models=None):
        tools_by_name = {t.__name__: t for t in tools}
        self.calls.append(
            {"system": system, "history": history, "message": message, "tools": list(tools_by_name), "files": files, "models": models}
        )
        if self.reject_media and any(f.is_media for f in files):
            from airon.llm import LLMError

            raise LLMError("400 INVALID_ARGUMENT: tipo de arquivo não suportado")
        reply = self.script(system, history, message, tools_by_name) if self.script else f"eco: {message}"
        if on_delta is None:
            return reply, "modelo-falso"
        sent = []
        for word in reply.split(" "):  # streaming em pedaços, como o Gemini
            if cancel is not None and cancel.is_set():
                break
            piece = word if not sent else " " + word
            sent.append(piece)
            on_delta(piece)
            if self.on_piece:
                self.on_piece(len(sent))
        return "".join(sent), "modelo-falso"

    def upload_file(self, path, mime, display_name):
        if self.upload_fails:
            raise RuntimeError("Files API fora do ar")
        self.uploads.append((display_name, mime))
        expires = dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=48)
        return {"uri": f"https://fake/files/{display_name}", "mime": mime, "name": "files/x", "expires_at": expires.isoformat()}

    def extract_memories(self, prompt):
        self.reflect_prompt = prompt
        return self.extracted

    def embed(self, texts):
        if self.embed_fails:
            raise RuntimeError("cota esgotada")
        return [bag_of_words(t) for t in texts]


@pytest.fixture
def fake_llm() -> FakeLLM:
    return FakeLLM()


@pytest.fixture
def cfg(tmp_path: Path) -> Config:
    vault = tmp_path / "vault"
    vault.mkdir()
    return Config(
        gemini_api_key="falsa",
        vault=vault,
        token="segredo",
        data_dir=tmp_path / "data",
        reflect_every=2,
        explore_rate=0.0,
        memory_min_sim=0.0,  # os vetores falsos (contagem de palavras) têm outra escala de similaridade
    )


@pytest.fixture
def agent(cfg: Config, fake_llm: FakeLLM) -> Agent:
    return Agent.from_config(cfg, fake_llm)
