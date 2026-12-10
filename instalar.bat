@echo off
rem Instala o A.RION nesta pasta (precisa do Python 3.12+ e do Node.js 22.13+).
cd /d "%~dp0"
where py >nul 2>&1
if %errorlevel%==0 (py -3 instalar.py %*) else (python instalar.py %*)
pause
