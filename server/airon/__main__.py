"""Linha de comando do A.RION.

    python -m airon          inicia o servidor
    python -m airon check    testa a chave do Gemini, os modelos, o cofre e a pesquisa na internet
"""
from __future__ import annotations

import argparse
import logging
import sys


def _build(cfg):
    from .agent import Agent
    from .groq import GroqLLM
    from .llm import GeminiLLM
    from .router import RoutedLLM

    gemini = GeminiLLM(
        cfg.gemini_api_key,
        cfg.models,
        cfg.reflect_models,
        cfg.embed_model,
        cfg.embed_dim,
        cfg.model_timeout,
        cfg.first_text_timeout,
    )
    groq = GroqLLM(cfg.groq_api_key, timeout_s=cfg.model_timeout) if cfg.groq_api_key else None
    llm = RoutedLLM(gemini, groq, cfg.models, cfg.reflect_models)
    return llm, Agent.from_config(cfg, llm)


def _voice(cfg, llm):
    from .voice import EdgeSpeaker, Speaker, Transcriber, Voice

    transcriber = Transcriber(cfg.groq_api_key, llm.gemini, cfg.stt_model)
    speaker = Speaker(cfg.data_dir / "voices", cfg.tts_voice, cfg.tts_speed)
    edge = EdgeSpeaker(cfg.tts_speed) if cfg.edge_tts else None
    debug_dir = cfg.data_dir / "voz-diagnostico" if cfg.voice_debug else None
    return Voice(transcriber, speaker, edge, cfg.edge_voice, cfg.data_dir / "voz.json", debug_dir)


def serve() -> None:
    import threading

    import uvicorn

    from .config import load_config
    from .server import create_app

    cfg = load_config()
    _log_to_file(cfg.data_dir / "logs")
    llm, agent = _build(cfg)
    voice = _voice(cfg, llm)
    threading.Thread(target=voice.speaker.warm_up, name="arion-voz", daemon=True).start()
    print(f"A.RION ouvindo em http://{cfg.host}:{cfg.port}  (cofre: {cfg.vault})")
    print(f"Abra o app no navegador: http://127.0.0.1:{cfg.port}")
    from .backup import Backup

    backup = Backup(cfg.data_dir, cfg.backup_dir) if cfg.backup_dir else None
    if backup:
        backup.start_daily()
    agent.memory.start_indexer(daily_cap=cfg.index_per_day)  # vetores de notas, PDFs e conversas, aos poucos
    agent.housekeeper.start_nightly()  # uma vez por dia (30 min depois de subir): junta memórias e refaz o Sobre mim
    agent.routine_runner.start()  # rotinas: confere a agenda a cada 30 s
    agent.start_weekly()  # domingo à noite: fecha a semana das tarefas (nota no Obsidian)
    agent.agenda.start()  # agenda do Google (iCal): atualiza a cada 30 min
    uvicorn.run(create_app(agent, cfg.token, voice, cfg.web_dir, backup), host=cfg.host, port=cfg.port, log_level="info")


def check() -> int:
    from .config import load_config
    from .web import search_web

    cfg = load_config()
    llm, agent = _build(cfg)
    ok = True
    print(f"Cofre: {cfg.vault} ({agent.memory.count()} memórias)")
    gemini_models = [m for m in cfg.models if not m.startswith("groq:")]
    groq_models = sorted({m.removeprefix("groq:") for m in [*cfg.models, *cfg.reflect_models] if m.startswith("groq:")})
    try:
        available = set(llm.list_models())
        for model in dict.fromkeys([*gemini_models, *(m for m in cfg.reflect_models if not m.startswith("groq:")), cfg.embed_model]):
            print(f"  {'OK ' if model in available else 'FALTA'} modelo {model}")
        missing = [m for m in gemini_models if m not in available]
        if gemini_models and len(missing) == len(gemini_models):
            ok = False
            print("Nenhum modelo de AIRON_MODELS existe para esta chave. Disponíveis:")
            print("  " + ", ".join(m for m in sorted(available) if m.startswith("gemini")))
    except Exception as exc:
        print(f"ERRO ao listar modelos (chave inválida?): {exc}")
        return 1
    try:
        reply, model = llm.gemini.generate("Responda em uma palavra.", [], "Diga oi.", [], models=gemini_models)
        print(f"OK  conversa ({model}): {reply[:60]}")
    except Exception as exc:
        ok = False
        print(f"ERRO na conversa: {exc}")
    if llm.groq is None:
        print("--  Groq (reserva) desligado: sem GROQ_API_KEY no .env")
    else:
        try:
            groq_available = set(llm.groq.list_models())
            for model in groq_models:
                print(f"  {'OK ' if model in groq_available else 'FALTA'} modelo groq:{model}")
            reply, model = llm.groq.generate("Responda em uma palavra.", [], "Diga oi.", [], models=groq_models)
            print(f"OK  reserva Groq ({model}): {reply[:60]}")
        except Exception as exc:
            ok = False
            print(f"ERRO no Groq: {exc}")
    try:
        vec = llm.embed(["teste de memória"])[0]
        print(f"OK  embeddings ({cfg.embed_model}, {len(vec)} dimensões)")
    except Exception as exc:
        print(f"AVISO embeddings indisponíveis, a busca usará TF-IDF: {exc}")
    voice = _voice(cfg, llm)
    try:
        audio, mime = voice.speak("Olá, eu sou o A.RION.")
        print(f"OK  voz ({voice.current()}, {len(audio) // 1024} KB de {mime})")
        if voice.transcriber.available:
            name = "teste.mp3" if mime == "audio/mpeg" else "teste.wav"
            heard = voice.transcriber.transcribe(audio, name, mime)
            print(f"OK  transcrição ({heard.engine}{', duvidosa' if heard.uncertain else ''}): {heard.text[:60]}")
        else:
            print("--  transcrição desligada: sem GROQ_API_KEY e sem Gemini")
    except Exception as exc:
        print(f"AVISO voz indisponível: {exc}")
    try:
        results = search_web("previsão do tempo", max_results=3)
        print(f"OK  pesquisa na internet ({len(results)} resultados)")
    except Exception as exc:
        ok = False
        print(f"ERRO na pesquisa na internet: {exc}")
    return 0 if ok else 1


def _log_to_file(folder) -> None:
    """Registro também em arquivo (um por dia, guardados por 14 dias): erros, cotas, trocas de modelo e tempos,
    para revisar depois o que aconteceu (a janela do A.RION só mostra o que está na tela)."""
    from logging.handlers import TimedRotatingFileHandler

    try:
        folder.mkdir(parents=True, exist_ok=True)
        handler = TimedRotatingFileHandler(folder / "airon.log", when="midnight", backupCount=14, encoding="utf-8")
    except OSError as exc:
        logging.getLogger("airon").warning("Não consegui criar o registro em arquivo: %s", exc)
        return
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    handler.addFilter(_HideEnvKeyWarning())
    logging.getLogger().addHandler(handler)


class _HideEnvKeyWarning(logging.Filter):
    """O SDK avisa quando o Windows tem GOOGLE_API_KEY e GEMINI_API_KEY, mas o A.RION passa a chave do .env direto."""

    def filter(self, record: logging.LogRecord) -> bool:
        return "Both GOOGLE_API_KEY and GEMINI_API_KEY" not in record.getMessage()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("google_genai._api_client").addFilter(_HideEnvKeyWarning())
    for noisy in ("httpx", "httpx2", "primp", "ddgs"):  # uma linha por chamada HTTP polui o terminal
        logging.getLogger(noisy).setLevel(logging.WARNING)
    parser = argparse.ArgumentParser(prog="python -m airon", description="Servidor do assistente A.RION")
    parser.add_argument("command", nargs="?", default="serve", choices=["serve", "check"])
    args = parser.parse_args()
    if args.command == "check":
        sys.exit(check())
    serve()


if __name__ == "__main__":
    main()
