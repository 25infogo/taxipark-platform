#!/usr/bin/env bash
# Обновление TaxiPark на VPS: новая версия кода (git pull или распакованный архив) → пересборка → перезапуск.
# Данные и настройки сохраняются, новые таблицы создаются автоматически при старте.
set -euo pipefail
cd "$(dirname "$0")"
COMPOSE="docker compose -f docker-compose.yml -f docker-compose.vps.yml"
# свои карты (SuperTaxi): подключаются, если уже установлены infra/maps/install-maps.sh
[ -e infra/maps/data/tiles/current ] && COMPOSE="$COMPOSE -f docker-compose.maps.yml"
[ -d .git ] && git pull --ff-only
./backup-vps.sh   # копия базы перед обновлением
$COMPOSE up -d --build
$COMPOSE ps
echo "Готово. Журнал сервера: $COMPOSE logs -f api"
