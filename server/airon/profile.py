"""Personalidade do A.RION, ajustável nas Configurações do app: como chamar você, tom, tamanho das respostas,
sua cidade (clima e resumo do dia) e instruções livres. Fica em data/perfil.json."""
from __future__ import annotations

import json
import threading
from dataclasses import asdict, dataclass
from pathlib import Path

TONES = {
    "amigavel": "Fale com naturalidade, simpatia e leveza, sem enrolar. Seja paciente: mesmo quando o usuário repete "
    "algo, testa você ou só chama seu nome, responda com gentileza, nunca de forma ríspida ou irônica.",
    "direto": "Seja direto e objetivo: vá ao ponto, sem rodeios nem floreios, mas sempre educado e paciente.",
    "divertido": "Seja descontraído e bem-humorado, com leveza e uma piada de vez em quando, sem perder a utilidade "
    "nem ser inconveniente.",
    "formal": "Use um tom profissional e cordial, com linguagem cuidada, sem gírias.",
}
SIZES = {
    "curta": "Respostas curtas: no máximo 2 ou 3 frases, a não ser que o usuário peça detalhes.",
    "media": "Respostas de tamanho médio: completas, mas sem se estender.",
    "longa": "Respostas detalhadas e completas, com exemplos quando ajudar.",
}


@dataclass
class Profile:
    como_chamar: str = ""  # vazio = "seu usuário"
    tom: str = "amigavel"
    tamanho: str = "auto"  # auto = o estilo aprendido com o seu 👍/👎
    cidade: str = ""
    instrucoes: str = ""

    def tone_text(self) -> str:
        return TONES.get(self.tom, TONES["amigavel"])

    def size_text(self) -> str | None:
        return SIZES.get(self.tamanho)


class ProfileStore:
    def __init__(self, path: Path, on_change=None):
        self.path = Path(path)
        self._lock = threading.Lock()
        self.on_change = on_change  # anota a alteração para a sincronização com o celular

    def get(self) -> Profile:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return Profile()
        known = {k: v for k, v in data.items() if k in Profile.__dataclass_fields__ and isinstance(v, str)}
        return Profile(**known)

    def update(self, changes: dict, notify: bool = True) -> Profile:
        """notify=False: a mudança veio do celular (quem sincroniza anota a alteração com a origem certa)."""
        with self._lock:
            profile = asdict(self.get())
            for key, value in changes.items():
                if key in profile and isinstance(value, str):
                    profile[key] = value.strip()[:2000]
            if profile["tom"] not in TONES:
                profile["tom"] = "amigavel"
            if profile["tamanho"] not in (*SIZES, "auto"):
                profile["tamanho"] = "auto"
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps(profile, ensure_ascii=False, indent=1), encoding="utf-8")
            if self.on_change and notify:
                self.on_change()
            return Profile(**profile)
