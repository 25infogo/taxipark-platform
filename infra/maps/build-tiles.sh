#!/usr/bin/env bash
# Векторные плитки Узбекистана из сборки Protomaps (OpenStreetMap) + стили и шрифты для приложений.
# Результат: data/tiles/<дата>/uzbekistan.pmtiles и data/www/{styles,assets}. Нужен Docker и интернет.
#   PMTILES_SOURCE=https://build.protomaps.com/20261201.pmtiles  — свой источник (по умолчанию — свежая сборка)
set -euo pipefail
cd "$(dirname "$0")"
PUBLIC_URL="${PUBLIC_URL:?задайте PUBLIC_URL, например https://taxi.example.uz}"
BBOX="${MAPS_BBOX:-55.99,37.18,73.15,45.59}"   # Узбекистан (с запасом по границе)
MAXZOOM="${MAPS_MAXZOOM:-15}"
DAY=$(date +%Y%m%d)
OUT="data/tiles/$DAY"
mkdir -p "$OUT" data/www
PM="docker run --rm -v $(pwd)/data:/data protomaps/go-pmtiles:v1.30.1"

SRC="${PMTILES_SOURCE:-}"
if [ -z "$SRC" ]; then
  # сборки Protomaps выходят ежедневно; берём самую свежую доступную за последние 10 дней
  for i in $(seq 0 10); do
    D=$(date -d "-$i day" +%Y%m%d)
    if curl -sfI "https://build.protomaps.com/$D.pmtiles" >/dev/null; then SRC="https://build.protomaps.com/$D.pmtiles"; break; fi
  done
fi
[ -n "$SRC" ] || { echo "Не найдена сборка Protomaps — задайте PMTILES_SOURCE"; exit 1; }
echo "==> Плитки: $SRC → $OUT/uzbekistan.pmtiles (bbox $BBOX, maxzoom $MAXZOOM)"
$PM extract "$SRC" "/data/tiles/$DAY/uzbekistan.pmtiles" --bbox="$BBOX" --maxzoom="$MAXZOOM"
$PM show "/data/tiles/$DAY/uzbekistan.pmtiles" | head -5

echo "==> Шрифты и значки (protomaps/basemaps-assets)"
if [ ! -d data/www/assets/fonts ]; then
  tmp=$(mktemp -d)
  curl -fsSL https://github.com/protomaps/basemaps-assets/archive/refs/heads/main.tar.gz | tar -xz -C "$tmp"
  mkdir -p data/www/assets
  cp -r "$tmp"/basemaps-assets-main/fonts "$tmp"/basemaps-assets-main/sprites data/www/assets/
  rm -rf "$tmp"
fi

echo "==> Стили light/dark × ru/uz"
docker run --rm -v "$(pwd)":/w -w /w -e PUBLIC_URL="$PUBLIC_URL" node:22-alpine \
  sh -c "npm install --no-audit --no-fund --silent && node make-styles.mjs data/www/styles"
echo "Готово: $OUT/uzbekistan.pmtiles"
