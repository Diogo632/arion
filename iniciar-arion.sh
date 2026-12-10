#!/bin/sh
# Inicia o servidor do A.RION (Linux e macOS). Ctrl+C desliga.
cd "$(dirname "$0")/server" || exit 1
exec .venv/bin/python -m airon
