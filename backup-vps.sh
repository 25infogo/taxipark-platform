#!/usr/bin/env bash
# Резервная копия базы TaxiPark: backups/taxipark-ГГГГ-ММ-ДД_ЧЧММ.sql.gz, хранится 14 дней.
# Восстановление: gunzip -c backups/ФАЙЛ.sql.gz | docker compose -f docker-compose.yml -f docker-compose.vps.yml exec -T postgres psql -U taxi taxipark
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p backups
F="backups/taxipark-$(date +%Y-%m-%d_%H%M).sql.gz"
docker compose -f docker-compose.yml -f docker-compose.vps.yml exec -T postgres pg_dump -U taxi --clean --if-exists taxipark | gzip > "$F"
find backups -name 'taxipark-*.sql.gz' -mtime +14 -delete
echo "$(date '+%F %T') копия: $F ($(du -h "$F" | cut -f1))"
