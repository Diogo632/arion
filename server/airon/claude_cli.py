"""Responder pelo Claude (botão 🧠 → "Claude") usando o Claude Code instalado no PC, sem API.

O A.RION roda o Claude Code no modo não interativo (`claude -p`, o mesmo que digitar no PowerShell), com o login e o
plano do próprio usuário. Por segurança o Claude roda SEM nenhuma ferramenta (`--tools ""`): não lê nem mexe em
arquivos, não roda comandos, não abre a internet e não carrega servidores MCP. Ele só recebe o texto (contexto já
preparado por outro modelo do A.RION + a conversa) e devolve a resposta.

Onde achar o executável, em ordem: AIRON_CLAUDE_PATH, `claude` no PATH, ~/.local/bin (instalador oficial) ou o Claude Code que vem com o app Claude
para Windows (pasta Claude-Data, a versão mais nova).
"""
from __future__ import annotations

import glob
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path

log = logging.getLogger("airon.claude")

NOT_LOGGED = ("not logged in", "please run /login", "invalid api key", "oauth token")


class ClaudeError(RuntimeError):
    """O Claude não respondeu; a mensagem já está pronta para mostrar ao usuário."""


def find_claude(explicit: str | None = None) -> str | None:
    if explicit:
        return explicit if Path(explicit).exists() and _safe_exe(explicit) else None
    if (found := shutil.which("claude")) and _safe_exe(found):
        return found
    # o instalador oficial (install.ps1) põe em ~/.local/bin, que muitas vezes não está no PATH
    installed = Path.home() / ".local" / "bin" / ("claude.exe" if os.name == "nt" else "claude")
    if installed.exists():
        return str(installed)
    local = os.environ.get("LOCALAPPDATA", "")
    if not local:
        return None
    bundled = glob.glob(os.path.join(local, "Claude-Data", "*", "claude-code", "*", "*", "claude.exe"))
    return max(bundled, key=os.path.getmtime) if bundled else None


# Variáveis que nunca vão para o processo do Claude: as chaves do A.RION (o .env é carregado no ambiente do
# servidor: Gemini, Groq, token do app), qualquer chave/token/senha e as da API da Anthropic (o pedido é que seja
# pelo login do usuário, não pela API), além das de uma sessão do Claude Code que esteja rodando por perto.
_SECRET_PREFIXES = ("ANTHROPIC_", "CLAUDE_CODE_", "CLAUDECODE", "AIRON_", "GEMINI_", "GOOGLE_", "GROQ_", "OPENAI_")
_SECRET_WORDS = re.compile(r"KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION", re.I)


def _clean_env() -> dict[str, str]:
    return {
        k: v
        for k, v in os.environ.items()
        if not k.upper().startswith(_SECRET_PREFIXES) and not _SECRET_WORDS.search(k)
    }


def _safe_exe(path: str) -> bool:
    """No Windows só aceita .exe: um .cmd/.bat passa os argumentos pelo cmd.exe, que interpreta & | ^ % e
    abriria espaço para injeção de comando pelo texto do prompt de sistema."""
    return os.name != "nt" or path.lower().endswith(".exe")


class ClaudeCLI:
    def __init__(self, work_dir: Path, path: str | None = None, model: str | None = None, timeout_s: float = 300.0):
        self.work_dir = work_dir  # pasta vazia: o Claude não acha nenhum CLAUDE.md nem projeto
        self.explicit = path
        self.model = model or None
        self.timeout_s = timeout_s
        self._last_error: str | None = None
        self._busy = threading.Lock()  # um pedido por vez: não abre vários processos nem gasta o plano em paralelo

    @property
    def path(self) -> str | None:
        return find_claude(self.explicit)

    def available(self) -> bool:
        return self.path is not None

    def status(self) -> dict:
        return {"disponivel": self.available(), "erro": self._last_error}

    def command(self, system: str) -> list[str]:
        exe = self.path
        if not exe:
            raise ClaudeError("Não achei o Claude Code neste PC. Instale o Claude Code e faça login (claude → /login).")
        cmd = [
            exe,
            "-p",
            "--tools", "",  # nenhuma ferramenta: só texto
            "--strict-mcp-config",  # nenhum servidor MCP
            "--setting-sources", "",  # nem hooks nem configurações do usuário
            "--no-session-persistence",
            "--output-format", "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--system-prompt", system,
        ]
        if self.model:
            cmd += ["--model", self.model]
        return cmd

    def ask(
        self,
        system: str,
        prompt: str,
        on_delta: Callable[[str], None] | None = None,
        cancel: threading.Event | None = None,
    ) -> tuple[str, str]:
        """Manda o pedido ao Claude e devolve (resposta, modelo). Com on_delta, o texto chega em pedaços."""
        if not self._busy.acquire(timeout=2):
            raise ClaudeError("O Claude ainda está respondendo outra pergunta. Espere ela terminar e mande de novo.")
        try:
            return self._ask(system, prompt, on_delta, cancel)
        finally:
            self._busy.release()

    def _ask(
        self,
        system: str,
        prompt: str,
        on_delta: Callable[[str], None] | None,
        cancel: threading.Event | None,
    ) -> tuple[str, str]:
        self.work_dir.mkdir(parents=True, exist_ok=True)
        if prompt.lstrip().startswith("/"):
            prompt = "Mensagem:\n" + prompt  # no modo -p, texto começando com "/" vira comando do Claude Code
        cmd = self.command(system)
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                cwd=self.work_dir,
                env=_clean_env(),
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=flags,
            )
        except OSError as exc:
            raise ClaudeError(f"Não consegui abrir o Claude Code ({exc}).") from exc

        def feed() -> None:
            try:
                assert proc.stdin is not None
                proc.stdin.write(prompt)
                proc.stdin.close()
            except OSError:
                pass

        threading.Thread(target=feed, daemon=True).start()
        errors: list[str] = []

        def drain() -> None:  # lê os avisos em paralelo: com o buffer cheio, o processo travaria
            assert proc.stderr is not None
            errors.append(proc.stderr.read()[-4000:])

        threading.Thread(target=drain, daemon=True).start()
        deadline = time.monotonic() + self.timeout_s

        def watchdog() -> None:
            while proc.poll() is None:
                if (cancel is not None and cancel.is_set()) or time.monotonic() > deadline:
                    proc.kill()
                    return
                time.sleep(0.2)

        threading.Thread(target=watchdog, daemon=True).start()
        pieces: list[str] = []
        model = "claude"
        result: dict | None = None
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            kind = event.get("type")
            if kind == "system" and event.get("model"):
                model = event["model"]
            elif kind == "stream_event":
                delta = (event.get("event") or {}).get("delta") or {}
                if delta.get("type") == "text_delta" and delta.get("text"):
                    pieces.append(delta["text"])
                    if on_delta:
                        on_delta(delta["text"])
            elif kind == "assistant" and not pieces:
                # sem pedaços (versão antiga): pega o texto da mensagem inteira
                for block in (event.get("message") or {}).get("content") or []:
                    if block.get("type") == "text" and block.get("text"):
                        pieces.append(block["text"])
                        if on_delta:
                            on_delta(block["text"])
            elif kind == "result":
                result = event
        proc.wait(timeout=10)
        time.sleep(0.05)
        stderr = "".join(errors).strip()
        if cancel is not None and cancel.is_set():
            return "".join(pieces).strip(), model
        if result is None:
            if time.monotonic() > deadline:
                raise self._fail(f"O Claude passou de {self.timeout_s:.0f} s sem terminar.")
            raise self._fail(f"O Claude Code fechou sem responder ({stderr[:200] or f'código {proc.returncode}'}).")
        text = "".join(pieces).strip() or str(result.get("result") or "").strip()
        if result.get("is_error"):
            message = str(result.get("result") or stderr or "erro desconhecido")
            if any(k in message.lower() for k in NOT_LOGGED):
                raise self._fail(
                    "O Claude Code do PC não está logado. No PC, abra o PowerShell, rode `claude` e faça /login; "
                    "depois tente de novo."
                )
            raise self._fail(f"O Claude recusou o pedido: {message[:300]}")
        if (usage := result.get("modelUsage")) and model == "claude":
            # o Claude Code também usa um modelo pequeno por baixo: o da resposta é o que mais escreveu
            model = max(usage, key=lambda m: (usage[m] or {}).get("outputTokens", 0))
        self._last_error = None
        return text, model

    def _fail(self, message: str) -> ClaudeError:
        self._last_error = message
        log.warning("Claude: %s", message)
        return ClaudeError(message)
