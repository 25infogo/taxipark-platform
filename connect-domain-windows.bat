@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title SuperTaxi - подключение домена

echo.
echo  ==========================================================
echo    SuperTaxi: домен через Cloudflare Tunnel
echo  ==========================================================
echo   Туннель выводит панель, API и приложения в интернет по HTTPS
echo   без белого IP и без проброса портов на роутере.
echo   Нужен токен туннеля из Cloudflare - см. PDF-инструкцию.
echo.

set "DOMAIN="
set /p DOMAIN=  Домен [Enter = supertaxiuz.uz]: 
if "%DOMAIN%"=="" set "DOMAIN=supertaxiuz.uz"

echo.
echo   Вставьте токен туннеля (длинная строка после "service install" на странице туннеля):
set "TOKEN="
set /p TOKEN=  Токен: 
echo %TOKEN%| findstr /R "^[0-9a-f][0-9a-f]*-[0-9a-f]*-[0-9a-f]*-[0-9a-f]*-[0-9a-f]*$" >nul && (
  echo  [!] Это ID туннеля, а не токен. Токен - длинная строка eyJ... после "service install".
  pause
  exit /b 1
)
if "%TOKEN%"=="" (
  echo  [!] Токен не введён.
  pause
  exit /b 1
)

rem 1. cloudflared
set "CF="
for %%p in ("%ProgramFiles(x86)%\cloudflared\cloudflared.exe" "%ProgramFiles%\cloudflared\cloudflared.exe") do if exist %%p set "CF=%%~p"
if not defined CF (
  echo  [*] Устанавливаю cloudflared...
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  for %%p in ("%ProgramFiles(x86)%\cloudflared\cloudflared.exe" "%ProgramFiles%\cloudflared\cloudflared.exe") do if exist %%p set "CF=%%~p"
)
if not defined CF (
  echo  [!] cloudflared не установился. Скачайте cloudflared-windows-amd64.msi с сайта Cloudflare, установите и запустите этот файл снова.
  pause
  exit /b 1
)
echo  [+] cloudflared: %CF%

rem 2. служба Windows (нужны права администратора - Windows спросит разрешение)
echo  [*] Регистрирую туннель как службу Windows - подтвердите запрос кнопкой "Да"
powershell -NoProfile -Command "Start-Process -FilePath '%CF%' -ArgumentList 'service','install','%TOKEN%' -Verb RunAs -Wait"
sc query cloudflared >nul 2>&1
if errorlevel 1 (
  echo  [!] Служба cloudflared не появилась. Возможно, запрос администратора был отклонён. Запустите файл снова.
  pause
  exit /b 1
)
echo  [+] Туннель запущен и будет стартовать вместе с Windows.

rem 3. адрес сервера и секрет токенов в backend\.env
powershell -NoProfile -Command "$f='backend\.env'; $t=[IO.File]::ReadAllText((Resolve-Path $f)); $t=$t -replace '(?m)^PUBLIC_URL=.*$', 'PUBLIC_URL=https://%DOMAIN%'; if ($t -match '(?m)^JWT_SECRET=(local-dev-secret.*|dev-secret|.*замените.*|.{0,31})\r?$') { $b=New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); $s=($b|ForEach-Object { $_.ToString('x2') }) -join ''; $t=$t -replace '(?m)^JWT_SECRET=.*$', ('JWT_SECRET='+$s); Write-Output '  [+] Создан новый секретный ключ входа (все пользователи войдут заново)' }; [IO.File]::WriteAllText((Resolve-Path $f), $t)"
echo  [+] PUBLIC_URL=https://%DOMAIN%

echo  [*] Перезапускаю сервер...
docker compose up -d --force-recreate api
if errorlevel 1 (
  echo  [!] Не удалось перезапустить. Запустите start-windows.bat.
  pause
  exit /b 1
)

echo.
echo  ==========================================================
echo   Осталось в Cloudflare: Networking - Tunnels - ваш туннель -
echo   Routes - Add route - Published application:
echo     Subdomain: пусто    Domain: %DOMAIN%
echo     Service: HTTP       URL: localhost:8080
echo   Через 1-2 минуты откройте https://%DOMAIN%
echo   В приложениях: значок сервера - адрес https://%DOMAIN%
echo  ==========================================================
echo.
echo   ВАЖНО для работы в интернете:
echo   1. Коды входа по SMS больше НЕ показываются на экране приложения - иначе
echo      любой мог бы войти под чужим номером. Подключите телефон с SMS-шлюзом
echo      в панели: раздел SMS-шлюз, провайдер "Свои телефоны".
echo   2. Смените заводской пароль администратора admin12345 - раздел Безопасность.
echo  ==========================================================
pause
