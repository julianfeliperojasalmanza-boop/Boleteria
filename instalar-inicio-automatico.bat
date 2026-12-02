@echo off
rem Hace que el servidor de Puerta se encienda solo cada vez que inicias sesión en Windows.
set "DEST=%APPDATA%MicrosoftWindowsStart MenuProgramsStartupPuerta servidor.vbs"
> "%DEST%" echo CreateObject("WScript.Shell").Run "wscript ""%~dp0backendservidor-oculto.vbs""", 0, False
wscript "%~dp0backendservidor-oculto.vbs"
echo Listo: el servidor ya esta encendido y se encendera solo al iniciar Windows.
pause
