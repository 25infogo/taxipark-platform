@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title TaxiPark - запуск

echo.
echo  ==========================================
echo    TaxiPark: запуск на этом компьютере
echo  ==========================================
echo.

where docker >nul 2>nul
if errorlevel 1 (
  echo  [!] Docker Desktop не установлен.
  echo      Сейчас откроется страница загрузки. Установите, перезагрузите компьютер
  echo      и снова запустите этот файл.
  start https://www.docker.com/products/docker-desktop/
  pause
  exit /b 1
)

docker info >nul 2>nul
if not errorlevel 1 goto docker_ok

echo  [*] Docker Desktop не запущен. Запускаю его автоматически...
set "DD=%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
if exist "%DD%" (
  start "" "%DD%"
) else (
  echo  [!] Не найден "%DD%". Откройте Docker Desktop вручную из меню Пуск.
)
echo      Ожидание запуска Docker Engine (до 3 минут)...
set /a dtries=0
:wait_docker
set /a dtries+=1
timeout /t 5 /nobreak >nul
docker info >nul 2>nul
if not errorlevel 1 goto docker_ok
if %dtries% GEQ 36 (
  echo.
  echo  [!] Docker Engine так и не запустился. Возможные причины:
  echo      1. Docker Desktop ждёт принятия лицензии или входа - посмотрите его окно.
  echo      2. Не включены компоненты Windows - в PowerShell от администратора:
  echo           dism /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart
  echo           dism /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart
  echo           wsl --update
  echo         затем ПЕРЕЗАГРУЗКА компьютера.
  echo      3. Отключена виртуализация - включите Intel VT-x / AMD SVM в BIOS.
  echo      После исправления снова запустите этот файл.
  pause
  exit /b 1
)
goto wait_docker

:docker_ok
echo  [+] Docker работает.

if not exist "backend\.env" (
  copy "backend\.env.local.example" "backend\.env" >nul
  echo  [+] Создан файл настроек backend\.env
  rem свой случайный секрет входа вместо примера из репозитория
  powershell -NoProfile -Command "$f='backend\.env'; $b=New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); $s=($b|ForEach-Object { $_.ToString('x2') }) -join ''; $t=[IO.File]::ReadAllText((Resolve-Path $f)) -replace '(?m)^JWT_SECRET=.*$', ('JWT_SECRET='+$s); [IO.File]::WriteAllText((Resolve-Path $f), $t)"
)

rem Телефонам (SMS-шлюз, приложения) нужен адрес компьютера в сети, а не localhost.
rem PUBLIC_URL в backend\.env = http://IPv4-этого-компьютера:3000; если IP сменился (Wi-Fi роутер выдал новый) - обновляем.
set "LANIP="
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "$f='backend\.env'; $t=[IO.File]::ReadAllText((Resolve-Path $f)); $ip=(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Docker|VirtualBox|VMware' } | Select-Object -First 1).IPv4Address.IPAddress; if ($ip) { if (($t -match '(?m)^PUBLIC_URL=http://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.\d+\.\d+\.\d+):3000\s*$') -and ($t -notmatch ('(?m)^PUBLIC_URL=http://'+[regex]::Escape($ip)+':3000\s*$'))) { $t=$t -replace '(?m)^PUBLIC_URL=.*$', ('PUBLIC_URL=http://'+$ip+':3000'); [IO.File]::WriteAllText((Resolve-Path $f), $t) }; Write-Output $ip }"`) do set "LANIP=%%i"
if defined LANIP echo  [+] Адрес сервера для телефонов: http://%LANIP%:3000

rem Телефоны подключаются к портам 3000 и 8080 - открываем их в брандмауэре Windows один раз.
netsh advfirewall firewall show rule name=SuperTaxi >nul 2>&1
if not errorlevel 1 goto fwok
echo  [+] Открываю порты 3000 и 8080 в брандмауэре Windows - подтвердите запрос Windows кнопкой "Да"
powershell -NoProfile -Command "Start-Process netsh -Verb RunAs -Wait -ArgumentList 'advfirewall firewall add rule name=SuperTaxi dir=in action=allow protocol=TCP localport=3000,8080 profile=any'"
netsh advfirewall firewall show rule name=SuperTaxi >nul 2>&1
if errorlevel 1 echo  [!] Порты не открыты. Телефоны не подключатся - см. WINDOWS.md, раздел про брандмауэр.
:fwok

echo  [1/4] Сборка и запуск контейнеров. Первый раз это 5-10 минут...
docker compose up -d --build
if errorlevel 1 goto failed

echo  [2/4] Ожидание сервера...
set /a tries=0
:wait
set /a tries+=1
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing http://localhost:3000/health -TimeoutSec 3 | Out-Null; exit 0 } catch { exit 1 }"
if not errorlevel 1 goto ready
if %tries% GEQ 100 goto failed
timeout /t 3 /nobreak >nul
goto wait

:ready
echo  [3/4] Начальные данные: тарифы, администратор, промокод...
docker compose exec -T api node dist/seed.js

if exist ".demo-loaded" goto open
echo.
choice /C YN /M "  [4/4] Загрузить демо-данные (такси, межгород, линии) (Y - да, N - нет)"
if errorlevel 2 goto open
docker compose exec -d api node dist/demo/demo-data.js
echo loaded> ".demo-loaded"
echo        Загружаются демо-данные, около 30 секунд...
timeout /t 30 /nobreak >nul

:open
start "" http://localhost:8080
echo.
echo  ==========================================
echo    Готово! Админ-панель открыта в браузере.
echo.
echo    Адрес:    http://localhost:8080
echo    Телефон:  +998900000000
echo    Пароль:   admin12345
echo.
echo    Скачивание приложений: http://localhost:3000/download
if defined LANIP echo    АДРЕС СЕРВЕРА ДЛЯ ПРИЛОЖЕНИЙ НА ТЕЛЕФОНАХ: http://%LANIP%:3000
echo    В приложении: значок сервера вверху экрана входа - "Найти автоматически".
echo    Телефон должен быть в той же Wi-Fi сети, что и этот компьютер. localhost в телефоне не работает.
echo    Остановить систему:     stop-windows.bat
echo  ==========================================
echo.
pause
exit /b 0

:failed
echo.
echo  [!] Сервер не запустился. Последние строки журнала API:
echo  ------------------------------------------------------------
docker compose ps
docker compose logs --tail 60 api
echo  ------------------------------------------------------------
docker compose logs --tail 200 api > startup-error.log 2>&1
echo  Журнал сохранён в файл startup-error.log - пришлите его, если причина непонятна.
pause
exit /b 1
