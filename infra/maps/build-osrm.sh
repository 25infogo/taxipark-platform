#!/usr/bin/env bash
# Маршруты: граф дорог Узбекистана для OSRM (профиль car, алгоритм MLD). Результат: data/osrm/<дата>/.
#   PBF_URL — свой источник OSM (по умолчанию Geofabrik, обновляется ежедневно)
set -euo pipefail
cd "$(dirname "$0")"
PBF_URL="${PBF_URL:-https://download.geofabrik.de/asia/uzbekistan-latest.osm.pbf}"
IMAGE="${OSRM_IMAGE:-osrm/osrm-backend:latest}"
DAY=$(date +%Y%m%d)
OUT="data/osrm/$DAY"
mkdir -p "$OUT"
echo "==> Загрузка $PBF_URL"
curl -fL --retry 3 -o "$OUT/uzbekistan.osm.pbf" "$PBF_URL"
RUN="docker run --rm -v $(pwd)/$OUT:/data $IMAGE"
echo "==> osrm-extract (car)"
$RUN osrm-extract -p /opt/car.lua /data/uzbekistan.osm.pbf
echo "==> osrm-partition / osrm-customize"
$RUN osrm-partition /data/uzbekistan.osrm
$RUN osrm-customize /data/uzbekistan.osrm
rm -f "$OUT/uzbekistan.osm.pbf"
echo "Готово: $OUT/uzbekistan.osrm*"
