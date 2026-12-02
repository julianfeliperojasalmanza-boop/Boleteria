@echo off
rem Apaga el servidor de Puerta que esté escuchando en el puerto 4000.
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":4000 " ^| findstr LISTENING') do taskkill /pid %%p /f >nul 2>nul
echo Servidor apagado.
