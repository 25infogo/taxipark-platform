@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Пересобираю панель SuperTaxi без кэша (данные не трогаются)...
echo Проверяю секретный ключ входа (JWT_SECRET)...
if exist backend\.env powershell -NoProfile -Command "$f='backend\.env'; $t=[IO.File]::ReadAllText((Resolve-Path $f)); if ($t -match '(?m)^JWT_SECRET=(local-dev-secret.*|dev-secret|.*[^\x00-\x7F].*|.{0,31})\r?$') { $b=New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); $s=($b|ForEach-Object { $_.ToString('x2') }) -join ''; $t=$t -replace '(?m)^JWT_SECRET=.*$', ('JWT_SECRET='+$s); [IO.File]::WriteAllText((Resolve-Path $f), $t); Write-Output '  [+] Был ненадежный ключ - создан новый (все войдут в приложения и панель заново)' } else { Write-Output '  [ok] Ключ надежный' }"
docker compose build --no-cache admin
if errorlevel 1 goto fail
docker compose up -d --build
if errorlevel 1 goto fail
echo.
echo Готово. Откройте http://localhost:8080 и нажмите Ctrl+F5.
echo Внизу слева в панели должна быть версия v1.4.4
pause
exit /b 0
:fail
echo Ошибка сборки. Запустите logs-windows.bat и пришлите скриншот.
pause
