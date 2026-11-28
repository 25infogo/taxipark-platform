#!/usr/bin/env bash
# Обновление TaxiPark на сервере: код из git, зависимости, сборка, миграции, перезапуск.
# Запускается из админ-панели («Система» → «Обновить») или вручную: bash scripts/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "→ Получаю обновления из git"
git fetch --all --prune
git pull --ff-only

echo "→ Backend: зависимости и сборка"
cd backend
npm ci
npm run build
echo "→ Миграции базы данных"
npx drizzle-kit migrate

echo "→ Админ-панель"
cd ../admin
npm ci
npm run build
cd ..

echo "→ Перезапуск API"
if command -v pm2 >/dev/null 2>&1 && pm2 describe taxipark-api >/dev/null 2>&1; then
  pm2 reload taxipark-api --update-env
elif command -v systemctl >/dev/null 2>&1 && systemctl list-units --type=service | grep -q taxipark-api; then
  sudo systemctl restart taxipark-api
else
  echo "Менеджер процессов не найден — перезапустите API вручную"
fi
echo "Обновление завершено"
