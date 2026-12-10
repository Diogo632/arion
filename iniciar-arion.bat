@echo off
rem Inicia o servidor do A.RION. Deixe esta janela aberta enquanto usar o app (fechar desliga o A.RION).
rem Se ele ja estiver ligado, so abre o app no navegador (em vez de tentar ligar uma segunda copia).
title A.RION
curl.exe -s -m 2 http://127.0.0.1:8000/health >nul 2>&1
if %errorlevel%==0 (
  echo O A.RION ja esta ligado. Abrindo o app...
  start "" http://127.0.0.1:8000
  timeout /t 3 >nul
  exit /b
)
cd /d "%~dp0server"
".venv\Scripts\python.exe" -m airon
pause
