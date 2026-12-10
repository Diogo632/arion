"""Instala o A.RION nesta pasta: dependências do servidor, app web e o arquivo de configuração.

    python instalar.py                 instala tudo e pergunta as chaves
    python instalar.py --sem-perguntas não pergunta nada (preencha server/.env depois)

Pode rodar de novo quando quiser: o server/.env que já existe não é apagado.
"""
from __future__ import annotations

import getpass
import os
import re
import secrets
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SERVER, MOBILE = ROOT / "server", ROOT / "mobile"
WINDOWS = os.name == "nt"
VENV_PYTHON = SERVER / ".venv" / ("Scripts/python.exe" if WINDOWS else "bin/python")
ASK = "--sem-perguntas" not in sys.argv


def step(text: str) -> None:
    print(f"\n=== {text}", flush=True)


def fail(text: str) -> None:
    raise SystemExit(f"\nERRO: {text}")


def run(cmd: list[str], cwd: Path) -> None:
    if subprocess.run(cmd, cwd=cwd).returncode != 0:
        fail("este passo falhou: " + " ".join(cmd) + "\nVeja a mensagem acima, corrija e rode o instalar.py de novo.")


def check_tools() -> str:
    if sys.version_info < (3, 12):
        fail(f"precisa do Python 3.12 ou mais novo (este é o {sys.version.split()[0]}): https://www.python.org/downloads/")
    node, npm = shutil.which("node"), shutil.which("npm")
    if not node or not npm:
        fail("precisa do Node.js 24 (LTS), que monta o app web: https://nodejs.org")
    version = subprocess.run([node, "--version"], capture_output=True, text=True).stdout.strip()
    numbers = tuple(int(n) for n in re.findall(r"\d+", version)[:2])
    if numbers < (22, 13):
        fail(f"precisa do Node.js 22.13 ou mais novo (o seu é {version}): https://nodejs.org")
    print(f"Python {sys.version.split()[0]} e Node {version}: ok")
    return npm


def set_value(text: str, name: str, value: str) -> str:
    """Preenche NOME= só se estiver vazio."""
    return re.sub(rf"(?m)^{name}=[ \t]*$", lambda _: f"{name}={value}", text, count=1)


def write_env() -> None:
    env = SERVER / ".env"
    text = (env if env.exists() else SERVER / ".env.example").read_text(encoding="utf-8")
    vault = ROOT / "cofre"
    if re.search(r"(?m)^AIRON_VAULT=[ \t]*$", text):
        vault.mkdir(exist_ok=True)
    text = set_value(text, "AIRON_VAULT", str(vault))
    text = set_value(text, "AIRON_TOKEN", secrets.token_urlsafe(32))
    if ASK:
        for name, label, url in (
            ("GEMINI_API_KEY", "Chave do Gemini (obrigatória, grátis)", "https://aistudio.google.com/apikey"),
            ("GROQ_API_KEY", "Chave do Groq (opcional, grátis: reserva rápida e microfone)", "https://console.groq.com/keys"),
        ):
            if re.search(rf"(?m)^{name}=[ \t]*$", text):
                print(f"\n{label}\n  Crie em {url}")
                # getpass: a chave não aparece na tela nem no histórico do terminal
                key = getpass.getpass("  Cole aqui e aperte Enter (não aparece na tela; vazio = depois): ").strip()
                if key:
                    text = set_value(text, name, key)
    env.write_text(text, encoding="utf-8")
    if not WINDOWS:
        env.chmod(0o600)
    print(f"Configuração em {env}")


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="replace")
    step("Conferindo Python e Node")
    npm = check_tools()

    step("Servidor: ambiente Python e dependências (alguns minutos)")
    if not VENV_PYTHON.exists():
        run([sys.executable, "-m", "venv", str(SERVER / ".venv")], SERVER)
    run([str(VENV_PYTHON), "-m", "pip", "install", "--disable-pip-version-check", "-r", "requirements.txt"], SERVER)

    step("App: dependências e versão web (alguns minutos)")
    run([npm, "ci", "--no-audit", "--no-fund"], MOBILE)
    run([shutil.which("npx") or "npx", "expo", "export", "--platform", "web"], MOBILE)

    if ASK:
        step("Navegador próprio do A.RION (opcional)")
        if input("Baixar o Chromium, para ele abrir sites com JavaScript (uns 120 MB)? [s/N] ").strip().lower() in ("s", "sim"):
            run([str(VENV_PYTHON), "-m", "playwright", "install", "chromium"], SERVER)

    step("Configuração")
    write_env()

    ready = not re.search(r"(?m)^GEMINI_API_KEY=[ \t]*$", (SERVER / ".env").read_text(encoding="utf-8"))
    print("\nInstalado! Próximos passos:")
    if not ready:
        print("  - Coloque a chave do Gemini em server/.env, na linha GEMINI_API_KEY=")
    print(f"  - Inicie o A.RION: {'iniciar-arion.bat' if WINDOWS else 'sh iniciar-arion.sh'}")
    print("  - Abra http://127.0.0.1:8000 e cole o token: é o valor de AIRON_TOKEN em server/.env")


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        raise SystemExit("\nInstalação interrompida. Rode o instalar.py de novo para continuar.")
