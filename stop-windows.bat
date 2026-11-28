@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Останавливаю TaxiPark (данные сохраняются)...
docker compose stop
echo Готово. Запустить снова: start-windows.bat
pause
