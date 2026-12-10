"""Configuração lida do arquivo .env (veja .env.example)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

SERVER_DIR = Path(__file__).resolve().parent.parent

# Ordem medida em 19/11/2026 na camada gratuita: 3.6-flash responde em 4-7 s e usa bem as ferramentas;
# 3.5-flash-lite em ~1,5 s; 3.8-flash levava 40-60 s mesmo para uma frase, então fica por último.
# Nomes com "groq:" vão para o Groq (reserva rápida, só texto); são ignorados se não houver GROQ_API_KEY.
# Cada modelo do Groq tem a sua cota (8.000 tokens/min e 1.000 pedidos/dia na camada gratuita, em 20/11/2026).
DEFAULT_GROQ_MODELS = "groq:openai/gpt-oss-120b,groq:openai/gpt-oss-20b,groq:qwen/qwen3.8-27b"
DEFAULT_MODELS = f"gemini-3.6-flash,gemini-3.5-flash-lite,{DEFAULT_GROQ_MODELS},gemini-3.8-flash"
DEFAULT_REFLECT_MODELS = "gemini-3.5-flash-lite,gemini-3.6-flash,groq:openai/gpt-oss-20b"
# Perguntas simples (curtas, sem anexo, sem pedir pesquisa/explicação/código) começam por modelos rápidos e com
# muita cota: o Groq responde em 1-2 s e tem 1.000 pedidos/dia; o gemini-3.6-flash fica de último recurso.
DEFAULT_SIMPLE_MODELS = "groq:openai/gpt-oss-120b,gemini-3.5-flash-lite,groq:openai/gpt-oss-20b,gemini-3.6-flash"
# "Pensar mais" (botão 🧠): os modelos fortes primeiro e o Flash-Lite só no fim. No teste de 28/11/2026 o
# gemini-3.6-flash estava instável e o modo pensar caiu sempre no Flash-Lite, que errou as mesmas coisas.
DEFAULT_THINK_MODELS = (
    "gemini-3.6-flash,groq:openai/gpt-oss-120b,gemini-3.8-flash,gemini-3.5-flash-lite,groq:openai/gpt-oss-20b"
)


def _split(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


@dataclass
class Config:
    gemini_api_key: str
    vault: Path
    token: str
    models: list[str] = field(default_factory=lambda: _split(DEFAULT_MODELS))
    reflect_models: list[str] = field(default_factory=lambda: _split(DEFAULT_REFLECT_MODELS))
    simple_models: list[str] = field(default_factory=lambda: _split(DEFAULT_SIMPLE_MODELS))
    think_models: list[str] = field(default_factory=lambda: _split(DEFAULT_THINK_MODELS))
    claude_path: str | None = None  # Claude Code (vazio = acha sozinho: PATH ou o que vem com o app Claude)
    claude_model: str | None = None  # vazio = o modelo padrão do Claude Code (ex.: "opus", "sonnet")
    embed_model: str = "gemini-embedding-2"
    embed_dim: int = 768
    data_dir: Path = SERVER_DIR / "data"
    host: str = "127.0.0.1"
    port: int = 8000
    reflect_every: int = 4
    history_limit: int = 20
    memory_k: int = 5
    explore_rate: float = 0.15
    model_timeout: float = 30.0  # era 40: o Gemini travado só devolvia 504 no fim do prazo
    first_text_timeout: float = 20.0  # sem escrever nem usar ferramenta por esse tempo: passa para o próximo modelo
    memory_min_sim: float = 0.66
    index_per_day: int = 1000  # trechos (notas, PDFs, conversas) vetorizados por dia, para caber na cota grátis
    summary_days: int = 90  # conversa parada há mais que isso vira um resumo na busca (o histórico continua inteiro)
    max_upload_mb: float = 50.0
    web_dir: Path | None = None  # app web pronto (mobile/dist), entregue pelo próprio servidor
    backup_dir: Path | None = None  # backup diário (padrão: <cofre>/.arion-backup, sincronizado pelo OneDrive)
    groq_api_key: str = ""
    stt_model: str = "whisper-large-v3"  # o turbo fica de reserva (cada um tem a sua cota)
    tts_voice: str = "pt_BR-faber-medium"  # Piper (reserva, no PC)
    tts_speed: float = 1.0
    edge_tts: bool = True  # vozes do Edge (online); False = só o Piper, nada sai do PC
    edge_voice: str = "pt-BR-AntonioNeural"  # voz padrão até você escolher outra no app
    voice_debug: bool = False  # guarda as últimas falas em data/voz-diagnostico (só para diagnóstico)


def _with_groq(models: list[str], groq_key: str) -> list[str]:
    """Com chave do Groq e nenhum modelo dele na lista, ele entra no fim como reserva."""
    if groq_key and not any(m.startswith("groq:") for m in models):
        return [*models, *_split(DEFAULT_GROQ_MODELS)]
    return models


def load_config(env_file: Path | None = None) -> Config:
    """Lê o .env do servidor e devolve a configuração. Falha com mensagem clara se faltar algo.

    O .env tem prioridade sobre variáveis do Windows com o mesmo nome (por exemplo uma GEMINI_API_KEY
    antiga de outro projeto). Para usar outro arquivo, defina AIRON_ENV_FILE.
    """
    load_dotenv(env_file or os.getenv("AIRON_ENV_FILE") or SERVER_DIR / ".env", override=True)
    missing = [name for name in ("GEMINI_API_KEY", "AIRON_VAULT", "AIRON_TOKEN") if not os.getenv(name)]
    if missing:
        raise SystemExit(
            "Faltam variáveis no server/.env: " + ", ".join(missing) + ". Copie .env.example para .env e preencha."
        )
    vault = Path(os.environ["AIRON_VAULT"]).expanduser()
    if not vault.is_dir():
        raise SystemExit(f"AIRON_VAULT não existe: {vault}")
    data_dir = Path(os.getenv("AIRON_DATA_DIR") or SERVER_DIR / "data")
    groq_key = os.getenv("GROQ_API_KEY", "").strip()
    return Config(
        gemini_api_key=os.environ["GEMINI_API_KEY"],
        vault=vault,
        token=os.environ["AIRON_TOKEN"],
        groq_api_key=groq_key,
        models=_with_groq(_split(os.getenv("AIRON_MODELS", DEFAULT_MODELS)), groq_key),
        reflect_models=_split(os.getenv("AIRON_REFLECT_MODELS", DEFAULT_REFLECT_MODELS)),
        simple_models=_split(os.getenv("AIRON_SIMPLE_MODELS", DEFAULT_SIMPLE_MODELS)),
        think_models=_split(os.getenv("AIRON_THINK_MODELS", DEFAULT_THINK_MODELS)),
        claude_path=os.getenv("AIRON_CLAUDE_PATH") or None,
        claude_model=os.getenv("AIRON_CLAUDE_MODEL") or None,
        embed_model=os.getenv("AIRON_EMBED_MODEL", "gemini-embedding-2"),
        embed_dim=int(os.getenv("AIRON_EMBED_DIM", "768")),
        data_dir=data_dir,
        host=os.getenv("AIRON_HOST", "127.0.0.1"),
        port=int(os.getenv("AIRON_PORT", "8000")),
        reflect_every=int(os.getenv("AIRON_REFLECT_EVERY", "4")),
        history_limit=int(os.getenv("AIRON_HISTORY_LIMIT", "20")),
        memory_k=int(os.getenv("AIRON_MEMORY_K", "5")),
        explore_rate=float(os.getenv("AIRON_EXPLORE_RATE", "0.15")),
        model_timeout=float(os.getenv("AIRON_MODEL_TIMEOUT", "30")),
        first_text_timeout=float(os.getenv("AIRON_FIRST_TEXT_TIMEOUT", "20")),
        memory_min_sim=float(os.getenv("AIRON_MEMORY_MIN_SIM", "0.66")),
        index_per_day=int(os.getenv("AIRON_INDEX_PER_DAY", "1000")),
        summary_days=int(os.getenv("AIRON_SUMMARY_DAYS", "90")),
        max_upload_mb=float(os.getenv("AIRON_MAX_UPLOAD_MB", "50")),
        web_dir=Path(os.getenv("AIRON_WEB_DIR") or SERVER_DIR.parent / "mobile" / "dist"),
        backup_dir=Path(os.getenv("AIRON_BACKUP_DIR") or vault / ".arion-backup"),
        stt_model=os.getenv("AIRON_STT_MODEL", "whisper-large-v3"),
        tts_voice=os.getenv("AIRON_TTS_VOICE", "pt_BR-faber-medium"),
        tts_speed=float(os.getenv("AIRON_TTS_SPEED", "1.0")),
        edge_tts=os.getenv("AIRON_EDGE_TTS", "1").strip().lower() not in ("0", "false", "nao", "não", "off"),
        edge_voice=os.getenv("AIRON_EDGE_VOICE", "pt-BR-AntonioNeural"),
        voice_debug=os.getenv("AIRON_VOICE_DEBUG", "0").strip().lower() in ("1", "true", "sim", "on"),
    )
