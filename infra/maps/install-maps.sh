#!/usr/bin/env bash
# Первичная установка своих карт (шаг «Карты» install-vps.sh, можно запустить отдельно):
# плитки + граф OSRM + Nominatim (импорт адресов Узбекистана — 30–90 минут при первом запуске).
# Требования к серверу (оценка): +4 ГБ RAM, +40 ГБ диска.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"
COMPOSE="docker compose -f $ROOT/docker-compose.yml -f $ROOT/docker-compose.vps.yml -f $ROOT/docker-compose.maps.yml"
export PUBLIC_URL="${PUBLIC_URL:-https://$(grep '^DOMAIN=' "$ROOT/.env" | cut -d= -f2)}"

./build-tiles.sh
ln -sfn "$(basename "$(ls -1d data/tiles/2* | sort | tail -1)")" data/tiles/current
./build-osrm.sh
ln -sfn "$(basename "$(ls -1d data/osrm/2* | sort | tail -1)")" data/osrm/current

echo "==> Запуск сервисов карт (Nominatim импортирует адреса в фоне)"
$COMPOSE up -d tiles osrm nominatim api caddy
for i in $(seq 1 120); do
  if $COMPOSE exec -T api wget -qO- "http://nominatim:8080/status" 2>/dev/null | grep -qi ok; then echo "Nominatim готов"; break; fi
  [ "$i" = 120 ] && echo "[!] Nominatim ещё импортирует данные — проверьте позже: $COMPOSE logs -f nominatim"
  sleep 60
done
CRON="0 4 * * 0 cd $ROOT && PUBLIC_URL=$PUBLIC_URL infra/maps/update-maps.sh >> /var/log/supertaxi-maps.log 2>&1"
( crontab -l 2>/dev/null | grep -v update-maps.sh; echo "$CRON" ) | crontab -
echo "Готово. Обновление карт — по воскресеньям в 04:00."
