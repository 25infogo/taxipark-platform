#!/usr/bin/env bash
# Обновление своих карт без простоя (cron раз в неделю):
# сборка плиток и графа OSRM в новые каталоги → проверка → переключение ссылок current → перезапуск → хранение прошлой версии.
# Nominatim обновляется сам (REPLICATION_URL в docker-compose.maps.yml).
#   0 4 * * 0  cd /путь/к/проекту && PUBLIC_URL=https://домен infra/maps/update-maps.sh >> /var/log/supertaxi-maps.log 2>&1
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"
COMPOSE="docker compose -f $ROOT/docker-compose.yml -f $ROOT/docker-compose.vps.yml -f $ROOT/docker-compose.maps.yml"

switch() { # switch <tiles|osrm> <новый каталог>
  local kind=$1 dir=$2
  [ -L "data/$kind/current" ] && ln -sfn "$(readlink "data/$kind/current")" "data/$kind/previous"
  ln -sfn "$(basename "$dir")" "data/$kind/current"
}
rollback() { # rollback <tiles|osrm>
  [ -L "data/$1/previous" ] && ln -sfn "$(readlink "data/$1/previous")" "data/$1/current"
}

./build-tiles.sh
NEW_T=$(ls -1d data/tiles/2* | sort | tail -1)
switch tiles "$NEW_T"
./build-osrm.sh
NEW_O=$(ls -1d data/osrm/2* | sort | tail -1)
switch osrm "$NEW_O"

$COMPOSE up -d --force-recreate tiles osrm
sleep 15
if ! $COMPOSE exec -T api wget -qO- "http://osrm:5000/route/v1/driving/64.4286,39.7747;64.4550,39.7600?overview=false" | grep -q '"Ok"'; then
  echo "[x] Новый граф OSRM не отвечает — откат"; rollback osrm; rollback tiles
  $COMPOSE up -d --force-recreate tiles osrm; exit 1
fi
# хранить текущую и предыдущую версии, остальное удалить
for kind in tiles osrm; do
  keep="$(readlink data/$kind/current) $(readlink data/$kind/previous 2>/dev/null || true)"
  for d in data/$kind/2*; do case " $keep " in *" $(basename "$d") "*) ;; *) rm -rf "$d";; esac; done
done
echo "Карты обновлены: плитки $(readlink data/tiles/current), граф $(readlink data/osrm/current)"
