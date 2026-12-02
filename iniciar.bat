@echo off
rem Abre Puerta en el navegador. Si el servidor no está encendido, lo enciende en segundo plano (sin ventana).
where node >nul 2>nul || (echo Necesitas instalar Node.js 22 o superior: https://nodejs.org & pause & exit /b 1)
wscript "%~dp0backendservidor-oculto.vbs"
for /l %%i in (1,1,20) do (
  curl -s -m 1 http://localhost:4000/api/health >nul 2>nul && goto abrir
  timeout /t 1 /nobreak >nul
)
echo No se pudo encender el servidor. Revisa backenddataservidor.log
pause
exit /b 1
:abrir
start "" http://localhost:4000
