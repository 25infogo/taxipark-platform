@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Сбор журнала TaxiPark...
echo ===== docker compose ps ===== > taxipark-log.txt
docker compose ps -a >> taxipark-log.txt 2>&1
echo. >> taxipark-log.txt
echo ===== API (последние 150 строк) ===== >> taxipark-log.txt
docker compose logs --no-color --tail 150 api >> taxipark-log.txt 2>&1
echo. >> taxipark-log.txt
echo ===== PostgreSQL (последние 30 строк) ===== >> taxipark-log.txt
docker compose logs --no-color --tail 30 postgres >> taxipark-log.txt 2>&1
echo Готово: файл taxipark-log.txt в папке проекта. Открываю...
start "" notepad "%~dp0taxipark-log.txt"
