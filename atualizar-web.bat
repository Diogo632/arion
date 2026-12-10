@echo off
rem Gera de novo o app web que o servidor do A.RION entrega em http://127.0.0.1:8000
rem (rode depois de mudar o codigo do app; nao precisa reiniciar o servidor, so recarregar a pagina).
cd /d "%~dp0mobile"
call npx expo export --platform web
if errorlevel 1 (
  echo.
  echo Nao consegui gerar o app web. Veja o erro acima.
  pause
  exit /b 1
)
echo.
echo Pronto! Recarregue http://127.0.0.1:8000 no navegador.
