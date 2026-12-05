#!/usr/bin/env bash
# Установка TaxiPark на VPS (Ubuntu 22.04 / 24.04, Debian 12) одной командой:
#   sudo bash install-vps.sh
# Что делает: ставит Docker, спрашивает домен и данные администратора, создаёт настройки со случайными
# секретами, открывает в брандмауэре только 22/80/443, запускает систему с HTTPS, создаёт администратора,
# включает ежедневную резервную копию базы. Повторный запуск безопасен: существующие настройки не перезаписываются.
set -euo pipefail
cd "$(dirname "$0")"
G='\033[1;32m'; Y='\033[1;33m'; R='\033[1;31m'; N='\033[0m'
say() { echo -e "${G}==>${N} $*"; }
warn() { echo -e "${Y}[!]${N} $*"; }
die() { echo -e "${R}[x]${N} $*"; exit 1; }

[ "$(id -u)" = 0 ] || die "Запустите от root: sudo bash install-vps.sh"
[ -f docker-compose.yml ] && [ -f docker-compose.vps.yml ] || die "Запускайте из папки проекта TaxiPark"
COMPOSE="docker compose -f docker-compose.yml -f docker-compose.vps.yml"

# ---------------------------------------------------------------- 1. Docker
if ! command -v docker >/dev/null 2>&1; then
  say "Устанавливаю Docker..."
  apt-get update -qq && apt-get install -y -qq curl ca-certificates openssl >/dev/null
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
systemctl enable --now docker >/dev/null 2>&1 || true
docker compose version >/dev/null 2>&1 || die "Нет docker compose — обновите Docker"
command -v openssl >/dev/null || apt-get install -y -qq openssl >/dev/null

# ---------------------------------------------------------------- 2. Настройки
rnd() { openssl rand -hex "${1:-32}"; }
if [ ! -f .env ] || [ ! -f backend/.env ]; then
  echo
  read -rp "Домен сайта (например taxi.example.uz): " DOMAIN
  DOMAIN=$(echo "$DOMAIN" | sed -E 's#^https?://##; s#/.*$##' | tr 'A-Z' 'a-z')
  [[ "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || die "Неверный домен: $DOMAIN"
  read -rp "E-mail для сертификата HTTPS (уведомления Let's Encrypt): " ACME_EMAIL
  read -rp "Телефон администратора [+998900000000]: " ADMIN_PHONE; ADMIN_PHONE=${ADMIN_PHONE:-+998900000000}
  ADMIN_PASSWORD=$(rnd 6)
  read -rp "Пароль администратора [Enter — сгенерировать]: " P; ADMIN_PASSWORD=${P:-$ADMIN_PASSWORD}

  # домен должен указывать на этот сервер, иначе сертификат не выпустится
  MYIP=$(curl -fsS4 --max-time 8 https://api.ipify.org || true)
  DNSIP=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)
  if [ -n "$MYIP" ] && [ "$MYIP" != "$DNSIP" ]; then
    warn "Домен $DOMAIN указывает на '${DNSIP:-ничего}', а IP этого сервера — $MYIP."
    warn "Создайте у регистратора A-запись: $DOMAIN → $MYIP (обновляется до часа). HTTPS заработает после этого."
    read -rp "Продолжить установку? [y/N] " a; [[ "$a" =~ ^[YyДд] ]] || exit 1
  fi

  DB_PASSWORD=$(rnd 24)
  cat > .env <<ENV
# Создано install-vps.sh $(date '+%Y-%m-%d %H:%M'). Используется docker compose.
DOMAIN=$DOMAIN
ACME_EMAIL=$ACME_EMAIL
DB_PASSWORD=$DB_PASSWORD
ENV
  cat > backend/.env <<ENV
# Создано install-vps.sh $(date '+%Y-%m-%d %H:%M'). Секреты случайные — храните файл в тайне.
JWT_SECRET=$(rnd 32)
CARD_ENC_KEY=$(rnd 32)
TELEPHONY_SECRET=$(rnd 16)
RELEASE_TOKEN=$(rnd 24)
PORT=3000
PUBLIC_URL=https://$DOMAIN
CORS_ORIGINS=https://$DOMAIN
ADMIN_PHONE=$ADMIN_PHONE
ADMIN_PASSWORD=$ADMIN_PASSWORD
# SMS: отправка выбирается в панели («SMS-шлюз»): свои телефоны или Eskiz. Коды никогда не показываются в ответе API.
SMS_PROVIDER=gateway
SMS_DEV_CODES=0
# Eskiz (если нужен): ESKIZ_EMAIL= ESKIZ_PASSWORD= ESKIZ_FROM=4546
# Оплата: Click/Payme — данные из кабинетов (раздел «Оплата» инструкции)
CLICK_SERVICE_ID=
CLICK_MERCHANT_ID=
CLICK_SECRET_KEY=
PAYME_MERCHANT_ID=
PAYME_KEY=
PAYME_CHECKOUT_URL=https://checkout.paycom.uz
PAYMENT_RETURN_URL=https://$DOMAIN/download
# Выплаты водителям: manual — оператор переводит сам и отмечает в панели
PAYOUT_PROVIDER=manual
# push-уведомления: путь к JSON сервисного аккаунта Firebase (необязательно)
FCM_SERVICE_ACCOUNT=
ENV
  chmod 600 .env backend/.env
  say "Настройки созданы: .env и backend/.env"
else
  say "Настройки уже есть — использую существующие (.env, backend/.env)"
  # shellcheck disable=SC1091
  DOMAIN=$(grep '^DOMAIN=' .env | cut -d= -f2)
  ADMIN_PHONE=$(grep '^ADMIN_PHONE=' backend/.env | cut -d= -f2)
  ADMIN_PASSWORD="(без изменений — см. backend/.env)"
fi

# ---------------------------------------------------------------- 3. Брандмауэр
if command -v ufw >/dev/null 2>&1; then
  ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw allow 443/udp >/dev/null
  ufw --force enable >/dev/null && say "Брандмауэр: открыты только 22, 80, 443"
else
  warn "ufw не найден — убедитесь, что у провайдера открыты только порты 22, 80 и 443"
fi

# ---------------------------------------------------------------- 4. Запуск
say "Сборка и запуск (первый раз 5–10 минут)..."
$COMPOSE up -d --build
say "Жду запуска сервера..."
for i in $(seq 1 90); do
  if $COMPOSE exec -T api wget -qO- http://127.0.0.1:3000/health >/dev/null 2>&1; then break; fi
  [ "$i" = 90 ] && { $COMPOSE logs --tail 60 api; die "Сервер не запустился — журнал выше"; }
  sleep 3
done
say "Начальные данные: тарифы, направления, администратор..."
$COMPOSE exec -T api node dist/seed.js

# ---------------------------------------------------------------- 4.1 Свои карты (SuperTaxi, Принцип I)
# Плитки, маршруты и поиск адресов на этом сервере вместо публичных серверов OpenStreetMap и платных API.
if [ -e infra/maps/data/tiles/current ]; then
  say "Свои карты уже установлены — обновление: infra/maps/update-maps.sh"
  COMPOSE="$COMPOSE -f docker-compose.maps.yml"
else
  read -rp "Установить свои карты сейчас? Нужно ~4 ГБ RAM и ~40 ГБ диска, импорт адресов 30–90 минут [Y/n]: " MAPS
  if [ "${MAPS:-Y}" != "n" ] && [ "${MAPS:-Y}" != "N" ]; then
    PUBLIC_URL="https://$DOMAIN" bash infra/maps/install-maps.sh || warn "Карты не установлены — запустите позже: sudo bash infra/maps/install-maps.sh"
    [ -e infra/maps/data/tiles/current ] && COMPOSE="$COMPOSE -f docker-compose.maps.yml"
  else
    warn "Карты пропущены. Установить позже: sudo bash infra/maps/install-maps.sh"
  fi
fi

# ---------------------------------------------------------------- 5. Резервные копии
chmod +x backup-vps.sh update-vps.sh 2>/dev/null || true
CRON="15 3 * * * cd $(pwd) && ./backup-vps.sh >> /var/log/taxipark-backup.log 2>&1"
( crontab -l 2>/dev/null | grep -v backup-vps.sh; echo "$CRON" ) | crontab -
say "Резервная копия базы — каждый день в 03:15, хранится 14 дней (папка backups/)"

# ---------------------------------------------------------------- 6. Проверка HTTPS
sleep 5
if curl -fsS --max-time 20 "https://$DOMAIN/download" >/dev/null 2>&1; then HTTPS_OK=1; else HTTPS_OK=0; fi
echo
echo -e "${G}==========================================================${N}"
echo -e "  TaxiPark запущен"
echo -e "  Панель:          https://$DOMAIN"
echo -e "  Скачать приложения: https://$DOMAIN/download"
echo -e "  API для приложений: https://$DOMAIN"
echo -e "  Вход:            $ADMIN_PHONE / $ADMIN_PASSWORD"
echo -e "  Токен публикации APK (RELEASE_TOKEN): $(grep '^RELEASE_TOKEN=' backend/.env | cut -d= -f2)"
[ "$HTTPS_OK" = 0 ] && echo -e "  ${Y}HTTPS ещё не готов: проверьте DNS-запись домена; сертификат выпустится сам в течение нескольких минут.${N}"
echo -e "${G}==========================================================${N}"
echo "  Сохраните пароль администратора и смените его после входа."
