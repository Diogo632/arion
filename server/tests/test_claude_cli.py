"""Modo "Pensar mais com o Claude": Claude Code do PC sem ferramentas, contexto preparado por outro modelo."""
from __future__ import annotations

import json
import sys
import threading
from pathlib import Path

from fastapi.testclient import TestClient

from airon.claude_cli import ClaudeCLI, ClaudeError
from airon.server import create_app

AUTH = {"Authorization": "Bearer segredo"}

FAKE = r'''
import json, sys
mode = sys.argv[1]
prompt = sys.stdin.read()
def out(obj): print(json.dumps(obj), flush=True)
out({"type": "system", "subtype": "init", "model": "claude-teste-5"})
if mode == "ok":
    for piece in ["Olá", ", ", "Alex"]:
        out({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": piece}}})
    out({"type": "result", "subtype": "success", "is_error": False, "result": "Olá, Alex", "modelUsage": {"claude-teste-5": {}}})
elif mode == "login":
    out({"type": "result", "subtype": "success", "is_error": True, "result": "Not logged in · Please run /login"})
elif mode == "eco":
    out({"type": "result", "subtype": "success", "is_error": False, "result": "recebi " + str(len(prompt))})
'''


class FakeCLI(ClaudeCLI):
    def __init__(self, tmp: Path, mode: str):
        super().__init__(tmp / "claude")
        self.script = tmp / "fake_claude.py"
        self.script.write_text(FAKE, encoding="utf-8")
        self.mode = mode
        self.system = None

    @property
    def path(self):  # noqa: D401 - finge que o Claude Code existe
        return sys.executable

    def command(self, system: str) -> list[str]:
        real = super().command(system)
        assert real[real.index("--tools") + 1] == ""  # nenhuma ferramenta
        assert "--strict-mcp-config" in real and "--no-session-persistence" in real
        self.system = system
        return [sys.executable, str(self.script), self.mode]


def test_streams_text_and_reports_model(tmp_path):
    pieces = []
    text, model = FakeCLI(tmp_path, "ok").ask("sistema", "pergunta", pieces.append)
    assert text == "Olá, Alex" and pieces == ["Olá", ", ", "Alex"] and model == "claude-teste-5"


def test_not_logged_in_gives_clear_message(tmp_path):
    cli = FakeCLI(tmp_path, "login")
    try:
        cli.ask("sistema", "pergunta")
        raise AssertionError("deveria falhar")
    except ClaudeError as exc:
        assert "/login" in str(exc)
    assert cli.status()["erro"] and cli.status()["disponivel"]


def test_prompt_goes_by_stdin(tmp_path):
    text, _ = FakeCLI(tmp_path, "eco").ask("sistema", "x" * 50000)  # grande demais para a linha de comando
    assert text == "recebi 50000"


def test_env_has_no_api_key(monkeypatch):
    from airon.claude_cli import _clean_env

    monkeypatch.setenv("ANTHROPIC_API_KEY", "nao-usar")
    monkeypatch.setenv("CLAUDE_CODE_ENTRYPOINT", "x")
    env = _clean_env()
    assert "ANTHROPIC_API_KEY" not in env and "CLAUDE_CODE_ENTRYPOINT" not in env


class FakeClaude:
    def __init__(self):
        self.asked = []

    def available(self):
        return True

    def status(self):
        return {"disponivel": True, "erro": None}

    def ask(self, system, prompt, on_delta=None, cancel=None):
        self.asked.append((system, prompt))
        if on_delta:
            on_delta("resposta do claude")
        return "resposta do claude", "claude-opus-teste"


def test_agent_routes_to_claude_with_brief(agent, fake_llm, cfg):
    note = cfg.vault / "Memorias" / "2026-11-20-pref.md"
    note.parent.mkdir(parents=True, exist_ok=True)
    note.write_text("---\ntitle: Tradução\ntipo: preferencia\n---\n# Tradução\n\nPrimeiro cada palavra.\n", encoding="utf-8")
    fake = FakeClaude()
    agent.claude = fake

    def script(system, history, message, tools):
        assert set(tools) <= {
            "buscar_memoria", "listar_lembretes", "listar_tarefas", "ver_agenda", "ver_clima",
            "cotacao", "calcular", "pesquisar_web", "ler_pagina",
        }  # o modelo do resumo só lê
        assert "criar_lembrete" not in tools and "salvar_memoria" not in tools
        return "- dólar: R$ 5,54 (PTAX, 27/11 13:21)"

    fake_llm.script = script
    r = agent.chat("quanto fechou o dólar?", claude=True)
    assert r.reply == "resposta do claude" and r.model == "claude-opus-teste" and r.thought
    system, prompt = fake.asked[-1]
    assert "Você não tem ferramentas" in system
    assert "R$ 5,54 (PTAX" in prompt and "Primeiro cada palavra." in prompt and "quanto fechou o dólar?" in prompt
    msgs = agent.conversation(r.conversation_id)
    assert msgs[-1]["model"] == "claude-opus-teste" and msgs[-1]["pensou"]


def test_api_flag_and_status(agent, fake_llm):
    fake = FakeClaude()
    agent.claude = fake
    fake_llm.script = lambda *a: "(nenhum contexto extra)"
    api = TestClient(create_app(agent, "segredo"))
    assert api.get("/claude", headers=AUTH).json() == {"disponivel": True, "erro": None}
    lines = []
    with api.stream("POST", "/chat/stream", json={"message": "oi", "claude": True}, headers=AUTH) as res:
        for line in res.iter_lines():
            if line:
                lines.append(json.loads(line))
    done = [e for e in lines if e["type"] == "done"][0]
    assert done["reply"] == "resposta do claude" and done["pensou"]
    assert any(e["type"] == "status" and "Claude" in e["text"] for e in lines)


def test_cancel_stops_claude(tmp_path):
    slow = tmp_path / "slow.py"
    slow.write_text("import time, sys\nsys.stdin.read()\ntime.sleep(30)\n", encoding="utf-8")

    class Slow(FakeCLI):
        def command(self, system):
            return [sys.executable, str(slow)]

    cancel = threading.Event()
    threading.Timer(0.5, cancel.set).start()
    text, _ = Slow(tmp_path, "ok").ask("s", "p", cancel=cancel)
    assert text == ""


def test_env_drops_all_secrets(monkeypatch):
    from airon.claude_cli import _clean_env

    for name in ("GEMINI_API_KEY", "GROQ_API_KEY", "AIRON_TOKEN", "GOOGLE_API_KEY", "MY_SERVICE_PASSWORD", "GITHUB_TOKEN"):
        monkeypatch.setenv(name, "segredo")
    monkeypatch.setenv("SYSTEMROOT", r"C:\Windows")
    env = _clean_env()
    assert "segredo" not in env.values()
    assert any(k.upper() == "SYSTEMROOT" for k in env)  # o necessário para o Windows continua


def test_rejects_batch_files_on_windows(tmp_path, monkeypatch):
    from airon import claude_cli

    bat = tmp_path / "claude.cmd"
    bat.write_text("@echo off", encoding="utf-8")
    monkeypatch.setattr(claude_cli.os, "name", "nt")
    assert claude_cli.find_claude(str(bat)) is None
    exe = tmp_path / "claude.exe"
    exe.write_bytes(b"MZ")
    assert claude_cli.find_claude(str(exe)) == str(exe)


def test_one_request_at_a_time(tmp_path):
    cli = FakeCLI(tmp_path, "ok")
    cli._busy.acquire()
    try:
        cli.ask("s", "p")
        raise AssertionError("deveria recusar")
    except ClaudeError as exc:
        assert "outra pergunta" in str(exc)
    finally:
        cli._busy.release()


def test_slash_prompt_is_not_a_command(tmp_path):
    text, _ = FakeCLI(tmp_path, "eco").ask("s", "/login")
    assert text == "recebi " + str(len("Mensagem:\n/login"))
