import random
from pathlib import Path

from airon.learning import MemoryRanker, StylePolicy, memory_features

MESSAGES = ["oi, tudo bem?", "me explica a fotossíntese?", "como corrijo esse erro no python?", "conta uma curiosidade"]


def test_style_policy_learns_user_prefers_short_answers(tmp_path: Path):
    policy = StylePolicy(tmp_path / "style.joblib", explore_rate=0.3, rng=random.Random(1))
    for i in range(150):
        choice = policy.choose(MESSAGES[i % len(MESSAGES)])
        policy.learn(choice.features, liked=choice.length == "curta")
    assert policy.model.ready
    policy.explore_rate = 0.0
    assert all(policy.choose(m).length == "curta" for m in MESSAGES)
    # o modelo fica salvo em disco e é recarregado
    again = StylePolicy(tmp_path / "style.joblib", explore_rate=0.0)
    assert again.model.ready and again.choose("oi").length == "curta"


def test_style_policy_uses_default_before_learning(tmp_path: Path):
    policy = StylePolicy(tmp_path / "style.joblib", explore_rate=0.0, rng=random.Random(0))
    choices = [policy.choose("oi") for _ in range(50)]
    assert sum(c.name == "media/texto" for c in choices) > 25


def test_memory_ranker_learns_which_kind_helps(tmp_path: Path):
    ranker = MemoryRanker(tmp_path / "ranker.joblib")
    lesson = memory_features(0.6, 0.1, 5, 1, 0, 0, "licao")
    research = memory_features(0.6, 0.1, 5, 1, 0, 0, "pesquisa")
    for _ in range(30):
        ranker.learn([lesson], liked=True)
        ranker.learn([research], liked=False)
    assert ranker.model.ready
    s_lesson, s_research = ranker.score([lesson, research])
    assert s_lesson > s_research
