"""Aprendizado de máquina local: dois modelos que aprendem online com o que você faz.

1. StylePolicy: um "bandido contextual" (contextual bandit) com amostragem de Thompson. Para cada
   mensagem escolhe um estilo de resposta (curta/média/longa x texto/tópicos). Uma regressão linear
   bayesiana estima, para cada estilo em cada situação, quanto você costuma aprovar, e também o quanto
   ela ainda NÃO sabe: ela sorteia dessa incerteza, então testa mais o que é incerto e cada vez menos
   conforme ganha confiança (em vez de sortear um estilo aleatório numa porcentagem fixa das vezes).
   A situação (contexto) inclui: é pergunta? longa? tipo de pedido (código, conselho, papo, planejamento,
   explicação), falada no microfone, celular ou PC, de noite, dentro de um projeto.
   Avaliações antigas pesam menos com o tempo (o gosto muda).
2. MemoryRanker: regressão logística que aprende quais memórias ajudam de verdade. Só as memórias que a
   resposta realmente usou ganham o crédito de um 👍; as que foram buscadas mas ignoradas perdem um pouco.

Os dois aprendem de sinais com peso: 👍/👎 valem mais; sinais automáticos (copiar, refazer, "valeu",
"não foi isso"...) valem menos. Ficam salvos em server/data/*.joblib.
"""
from __future__ import annotations

import datetime as dt
import math
import random
import re
import threading
import unicodedata
from dataclasses import dataclass
from pathlib import Path

import joblib
import numpy as np
from sklearn.linear_model import SGDClassifier

MEMORY_KINDS = ["fato", "preferencia", "licao", "pesquisa", "nota"]

LENGTHS = {
    "curta": "Responda de forma curta e direta (até 3 frases), a menos que peçam detalhes.",
    "media": "Responda com tamanho médio: completo, mas sem rodeios.",
    "longa": "Responda de forma detalhada, explicando o raciocínio e dando exemplos.",
}
FORMATS = {
    "texto": "Escreva em parágrafos corridos.",
    "topicos": "Organize a resposta em tópicos curtos quando fizer sentido.",
}
STYLES = [(length, fmt) for length in LENGTHS for fmt in FORMATS]
DEFAULT_STYLE = ("media", "texto")
TECH_WORDS = re.compile(
    r"\b(codigo|python|erro|bug|script|programa|instalar|config|api|sql|planilha|excel|calcul|formula)", re.I
)


class OnlineLogistic:
    """Regressão logística treinada exemplo a exemplo e salva em disco."""

    def __init__(self, path: Path, n_features: int, min_samples: int = 6):
        self.path = path
        self.n_features = n_features
        self.min_samples = min_samples
        self.lock = threading.Lock()
        state = None
        if path.exists():
            try:
                state = joblib.load(path)
            except Exception:  # arquivo corrompido ou de versão antiga: recomeça
                state = None
        if state and state.get("n_features") == n_features:
            self.model, self.n_seen, self.labels = state["model"], state["n_seen"], set(state["labels"])
        else:
            self.model = SGDClassifier(loss="log_loss", alpha=1e-3, learning_rate="optimal", random_state=0)
            self.n_seen, self.labels = 0, set()

    @property
    def ready(self) -> bool:
        return self.n_seen >= self.min_samples and self.labels == {0, 1}

    def predict(self, X: np.ndarray) -> np.ndarray | None:
        if not self.ready:
            return None
        with self.lock:
            return self.model.predict_proba(np.asarray(X, dtype=float))[:, 1]

    def learn(self, X: list[list[float]], y: list[int], weights: list[float] | None = None) -> None:
        if not X:
            return
        with self.lock:
            self.model.partial_fit(
                np.asarray(X, dtype=float),
                np.asarray(y),
                classes=np.array([0, 1]),
                sample_weight=np.asarray(weights, dtype=float) if weights is not None else None,
            )
            self.n_seen += len(y)
            self.labels.update(int(v) for v in y)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            joblib.dump(
                {"model": self.model, "n_seen": self.n_seen, "labels": sorted(self.labels), "n_features": self.n_features},
                self.path,
            )


# ---------------- estilo de resposta ----------------
def _plain(text: str) -> str:
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii").lower()


ADVICE = re.compile(r"\b(devo|deveria|vale a pena|o que (voce )?acha|recomend|indica|qual (e )?(o |a )?melhor|compensa)")
CASUAL = re.compile(r"^(oi|ola|opa|e ai|eai|bom dia|boa tarde|boa noite|tudo bem|beleza|valeu|obrigad)")
PLANNING = re.compile(r"\b(organiz|planej|plano|roteiro|cronograma|passo a passo|checklist|lista de|agenda)")
EXPLAIN = re.compile(r"\b(o que (e|sao|significa)|como funciona|por que|porque|explic|qual a diferenca)")

CONTEXT_NAMES = [
    "base", "pergunta", "longa", "codigo", "conselho", "papo", "planejamento", "explicacao",
    "voz", "celular", "noite", "projeto",
]


def message_context(
    message: str, via_voz: bool = False, device: str | None = None, hour: int | None = None, project: bool = False
) -> list[float]:
    """A situação da mensagem, como números de 0 a 1 (veja CONTEXT_NAMES)."""
    plain = _plain(message)
    words = len(plain.split())
    hour = dt.datetime.now().hour if hour is None else hour
    return [
        1.0,  # base: a preferência geral por cada estilo
        1.0 if "?" in message else 0.0,
        1.0 if len(message) > 200 else 0.0,
        1.0 if TECH_WORDS.search(plain) else 0.0,
        1.0 if ADVICE.search(plain) else 0.0,
        1.0 if words <= 6 and CASUAL.search(plain) else 0.0,
        1.0 if PLANNING.search(plain) else 0.0,
        1.0 if EXPLAIN.search(plain) else 0.0,
        1.0 if via_voz else 0.0,
        1.0 if device == "celular" else 0.0,
        1.0 if hour >= 22 or hour < 6 else 0.0,
        1.0 if project else 0.0,
    ]


def style_features(style: tuple[str, str], context: list[float]) -> list[float]:
    """Estilo cruzado com a situação: cada estilo tem um peso próprio para cada característica do contexto."""
    return [1.0 * c if style == s else 0.0 for s in STYLES for c in context]


N_STYLE_FEATURES = len(STYLES) * len(CONTEXT_NAMES)


class LinearTS:
    """Regressão linear bayesiana com amostragem de Thompson e esquecimento gradual.

    A (precisão) e b guardam o que foi visto; a média A⁻¹b é a nota esperada e A⁻¹ é a incerteza.
    Cada atualização multiplica o passado por `decay`: avaliações antigas vão pesando menos."""

    def __init__(self, path: Path, dim: int, lam: float = 1.0, decay: float = 0.997, min_samples: int = 6):
        self.path = path
        self.dim = dim
        self.lam = lam
        self.decay = decay
        self.min_samples = min_samples
        self.lock = threading.Lock()
        state = None
        if path.exists():
            try:
                state = joblib.load(path)
            except Exception:
                state = None
        if state and state.get("dim") == dim:
            self.A, self.b, self.n_seen = state["A"], state["b"], state["n_seen"]
        else:
            self.A, self.b, self.n_seen = np.eye(dim) * lam, np.zeros(dim), 0

    @property
    def ready(self) -> bool:
        return self.n_seen >= self.min_samples

    def mean(self) -> np.ndarray:
        return np.linalg.solve(self.A, self.b)

    def sample(self, rng: np.random.Generator, scale: float) -> np.ndarray:
        mean = self.mean()
        if scale <= 0:
            return mean
        cov = np.linalg.inv(self.A) * scale**2
        cov = (cov + cov.T) / 2
        return rng.multivariate_normal(mean, cov, method="cholesky")

    def update(self, x: list[float], reward: float, weight: float = 1.0, count: bool = True) -> None:
        v = np.asarray(x, dtype=float)
        if v.shape[0] != self.dim:
            return
        with self.lock:
            self.A = self.decay * self.A + (1 - self.decay) * self.lam * np.eye(self.dim) + weight * np.outer(v, v)
            self.b = self.decay * self.b + weight * reward * v
            if count:
                self.n_seen += 1
            self.path.parent.mkdir(parents=True, exist_ok=True)
            joblib.dump({"A": self.A, "b": self.b, "n_seen": self.n_seen, "dim": self.dim}, self.path)


@dataclass
class StyleChoice:
    length: str
    fmt: str
    features: list[float]
    explored: bool
    probability: float | None

    @property
    def name(self) -> str:
        return f"{self.length}/{self.fmt}"

    @property
    def hint(self) -> str:
        return f"{LENGTHS[self.length]} {FORMATS[self.fmt]}"


DEFAULT_PRIOR = 0.25  # antes de aprender, o estilo padrão começa com uma pequena vantagem


class StylePolicy:
    """explore_rate controla o quanto ele arrisca: 0 = sempre o melhor estimado (sem sortear)."""

    def __init__(self, path: Path, explore_rate: float = 0.15, rng: random.Random | None = None):
        self.model = LinearTS(path, N_STYLE_FEATURES)
        self.explore_rate = explore_rate
        self.rng = np.random.default_rng((rng or random.Random()).randrange(2**32))
        if self.model.n_seen == 0 and not self.model.b.any():
            base = [1.0] + [0.0] * (len(CONTEXT_NAMES) - 1)
            self.model.b += DEFAULT_PRIOR * np.asarray(style_features(DEFAULT_STYLE, base))

    def choose(self, message: str, context: list[float] | None = None, lengths: set[str] | None = None) -> StyleChoice:
        """lengths limita os tamanhos (quando você fixou o tamanho nas Configurações, só o formato é aprendido)."""
        context = context or message_context(message)
        options = [s for s in STYLES if not lengths or s[0] in lengths] or STYLES
        candidates = [style_features(s, context) for s in options]
        X = np.array(candidates)
        mean = X @ self.model.mean()
        sampled = X @ self.model.sample(self.rng, scale=self.explore_rate * 2)
        idx = int(np.argmax(sampled))
        best = int(np.argmax(mean))
        chance = float(np.clip((mean[idx] + 1) / 2, 0, 1)) if self.model.ready else None
        return StyleChoice(*options[idx], candidates[idx], idx != best, chance)

    def learn(self, features: list[float], liked: bool | None = None, reward: float | None = None, weight: float = 1.0) -> None:
        """reward de -1 (detestou) a 1 (adorou); liked é o atalho para ±1."""
        r = reward if reward is not None else (1.0 if liked else -1.0)
        self.model.update(features, r, weight)

    def preferences(self) -> dict:
        """Estilo preferido (previsto) para cada tipo de mensagem, para mostrar no app."""
        cases = {"conversa": "oi, tudo bem", "pergunta": "o que é isso?", "tecnica": "como corrijo esse erro no python?"}
        out = {}
        mean = self.model.mean()
        for label, message in cases.items():
            if not self.model.ready:
                out[label] = None
                continue
            context = message_context(message, hour=12)
            scores = np.array([style_features(s, context) for s in STYLES]) @ mean
            best = int(np.argmax(scores))
            out[label] = {"estilo": "/".join(STYLES[best]), "chance_de_gostar": round(float(np.clip((scores[best] + 1) / 2, 0, 1)), 2)}
        return out


def shorter(length: str) -> str | None:
    order = list(LENGTHS)
    i = order.index(length)
    return order[i - 1] if i > 0 else None


def longer(length: str) -> str | None:
    order = list(LENGTHS)
    i = order.index(length)
    return order[i + 1] if i < len(order) - 1 else None


# ---------------- ranking de memórias ----------------
def memory_features(
    similarity: float, lexical: float, age_days: float, used: int, helpful: int, unhelpful: int, kind: str
) -> list[float]:
    kind_onehot = [1.0 if kind == k else 0.0 for k in MEMORY_KINDS]
    return [
        similarity,
        lexical,
        math.exp(-max(age_days, 0.0) / 60.0),
        math.log1p(used),
        (helpful + 1.0) / (helpful + unhelpful + 2.0),
        *kind_onehot,
    ]


N_MEMORY_FEATURES = 5 + len(MEMORY_KINDS)


class MemoryRanker:
    def __init__(self, path: Path):
        self.model = OnlineLogistic(path, n_features=N_MEMORY_FEATURES, min_samples=10)

    def score(self, features: list[list[float]]) -> list[float]:
        X = np.array(features, dtype=float)
        sims = X[:, 0]
        probs = self.model.predict(X)
        if probs is None:  # sem dados: similaridade + leve preferência por recentes e por lições/preferências
            bonus = 0.03 * X[:, 2] + 0.03 * (X[:, 5 + MEMORY_KINDS.index("licao")] + X[:, 5 + MEMORY_KINDS.index("preferencia")])
            return list(sims + bonus)
        return list(0.6 * sims + 0.4 * probs)

    def learn(self, features: list[list[float]], liked: bool, weight: float = 1.0) -> None:
        self.model.learn(features, [1 if liked else 0] * len(features), [weight] * len(features))
