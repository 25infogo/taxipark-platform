@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Пересобираю панель SuperTaxi без кэша (данные не трогаются)...
docker compose build --no-cache admin
if errorlevel 1 goto fail
docker compose up -d --build
if errorlevel 1 goto fail
echo.
echo Готово. Откройте http://localhost:8080 и нажмите Ctrl+F5.
echo Внизу слева в панели должна быть версия v1.3.4
pause
exit /b 0
:fail
echo Ошибка сборки. Запустите logs-windows.bat и пришлите скриншот.
pause
