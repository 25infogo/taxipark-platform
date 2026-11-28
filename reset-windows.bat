@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ВНИМАНИЕ: будут удалены ВСЕ данные локальной системы (заказы, водители, настройки).
choice /C YN /M "Удалить и начать с чистой базы (Y - да, N - нет)"
if errorlevel 2 exit /b 0
docker compose down -v
if exist ".demo-loaded" del ".demo-loaded"
echo Данные удалены. Запустите start-windows.bat, чтобы начать заново.
pause
