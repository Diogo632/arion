@echo off
rem Publica no celular as mudancas do app (codigo JavaScript, telas, textos) sem APK novo (EAS Update).
rem Uso: publicar-atualizacao.bat "o que mudou"
rem O app baixa a versao nova ao abrir e mostra "Nova versao do A.RION pronta".
rem Mudou algo nativo (pacote novo com codigo nativo, app.json, versao do Expo)? Ai precisa de APK novo:
rem   npx eas-cli@latest build -p android --profile preview
cd /d "%~dp0"
set MSG=%~1
if "%MSG%"=="" set MSG=Atualizacao do A.RION
set EAS_NO_VCS=1
rem --input-dir: o pacote do celular vai para dist-ota (na pasta dist fica o app web servido pelo PC)
call npx eas-cli@latest update --channel preview --environment preview --platform android --input-dir dist-ota --message "%MSG%" --non-interactive
pause
