# Запуск TaxiPark на Windows 11

## 1. Подготовка (один раз)

1. Установите **Docker Desktop**: https://www.docker.com/products/docker-desktop/
   - При установке оставьте галочку **Use WSL 2 instead of Hyper-V**.
   - Если Windows попросит установить WSL, выполните в PowerShell от имени администратора: `wsl --install`, затем перезагрузите компьютер.
2. Запустите Docker Desktop и дождитесь статуса **Engine running** (зелёный индикатор внизу слева).
3. Распакуйте `TaxiPark_проект.zip` в папку **без кириллицы и пробелов в пути**, например `C:\taxipark`.

## 2. Запуск

Дважды щёлкните `start-windows.bat`. Скрипт:

1. проверит, что Docker установлен и запущен;
2. создаст `backend\.env` из `backend\.env.local.example` (локальные настройки: SMS выводятся в журнал, платежи и выплаты в тестовом режиме);
3. соберёт и запустит 4 контейнера: PostgreSQL, Redis, API, админ-панель (первый раз 5–10 минут);
4. дождётся ответа `http://localhost:3000/health`;
5. создаст тарифы, администратора и промокод;
6. предложит загрузить демо-данные (водители такси в Бухаре, поездки, выплаты, обращения, а также межгород и линии: направления Ташкент ↔ Бухара и Бухара ↔ Самарканд, линии 1 и 7, водители «Маршрута», брони и заявки) — нажмите `Y`;
7. откроет админ-панель в браузере.

## 2а. Обновление уже установленной версии

1. `stop-windows.bat` в старой папке.
2. Распакуйте новый архив поверх старой папки (или в новую — тогда скопируйте из старой `backend\.env`).
3. `start-windows.bat` — контейнеры пересоберутся, новые таблицы (межгород и линии) создадутся автоматически при старте API. Данные сохраняются.
4. Демо-данные загружаются только один раз. Чтобы увидеть новые демо-рейсы и линии, выполните `reset-windows.bat` (удалит все данные), затем `start-windows.bat` и нажмите `Y`.

### Адрес сервера для телефонов

Телефоны (SMS-шлюз, приложения водителя и клиента) подключаются не к `localhost`, а к IP-адресу этого компьютера в Wi-Fi сети.
`start-windows.bat` сам подставляет его в `backend\.env` (`PUBLIC_URL=http://192.168.x.x:3000`), если там был `localhost`.
Если IP компьютера поменялся — исправьте `PUBLIC_URL` вручную (IP — команда `ipconfig`, строка «IPv4-адрес») и перезапустите `start-windows.bat`.
Телефоны не подключаются — откройте входящий порт 3000 в брандмауэре Windows (PowerShell от администратора):
`New-NetFirewallRule -DisplayName "SuperTaxi 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow`.
В окне QR-кода SMS-шлюза адрес можно поправить прямо в панели.

## 3. Вход

| Что | Адрес |
|---|---|
| Админ-панель | http://localhost:8080 |
| API | http://localhost:3000/api |
| Страница скачивания приложений | http://localhost:3000/download |

Логин: **+998900000000**, пароль: **admin12345** (меняется в `backend\.env`: `ADMIN_PHONE`, `ADMIN_PASSWORD`; затем повторно запустить `start-windows.bat`).

SMS-коды в локальном режиме не отправляются, а пишутся в журнал API:

```
docker compose logs -f api
```

## 4. Карты

Без ключа карта показывается серой заглушкой, остальное работает. Ключи вводятся прямо в панели — пересборка не нужна:

1. Админ-панель → раздел **«Карты»**.
2. Яндекс: ключ «JavaScript API и HTTP Геокодер» из https://developer.tech.yandex.ru/ → «Сохранить».
   Или Google: браузерный ключ Maps JavaScript API и серверный ключ → «Проверить ключи» → переключатель **Google Maps**.
3. Обновите страницу (F5).

## 5. Telegram-бот

Откройте в панели раздел **Telegram-бот**, вставьте токен от @BotFather и нажмите «Подключить». На локальном компьютере бот работает в режиме polling (вебхук требует публичный HTTPS-домен) — это выбирается автоматически.

## 6. Управление

| Действие | Как |
|---|---|
| Остановить (данные сохраняются) | `stop-windows.bat` |
| Запустить снова | `start-windows.bat` |
| Удалить все данные и начать заново | `reset-windows.bat` |
| Журнал сервера | `docker compose logs -f api` |
| Статус контейнеров | `docker compose ps` |

## 7. Мобильные приложения (Android-эмулятор)

1. Установите **Flutter SDK** (https://docs.flutter.dev/get-started/install/windows) и **Android Studio**, создайте эмулятор в Device Manager.
2. Получите ключ Yandex MapKit Mobile SDK и замените `YOUR_YANDEX_MAPKIT_API_KEY` в файле `MainApplication.kt` каждого приложения:
    - `mobile\client_app\android\app\src\main\kotlin\uz\taxipark\client\MainApplication.kt`
    - `mobile\driver_app\android\app\src\main\kotlin\uz\taxipark\driver\MainApplication.kt`
    - `mobile\route_driver_app\android\app\src\main\kotlin\uz\taxipark\route\MainApplication.kt` («TaxiPark Маршрут»)
3. Запуск (адрес `10.0.2.2` — это localhost компьютера, видимый из эмулятора):

```
cd mobile\client_app
flutter create --org uz.taxipark --platforms android .
flutter pub get
flutter run --dart-define=API_URL=http://10.0.2.2:3000
```

Аналогично для `mobile\driver_app` (такси) и `mobile\route_driver_app` (межгород и линии). Команда `flutter create` нужна один раз: она дополняет недостающие служебные файлы и не трогает существующие. Вход по номеру телефона, код смотрите в `docker compose logs api`. Телефоны демо-водителей видны в админ-панели, раздел «Водители».

Для реального телефона в той же Wi-Fi-сети используйте IP компьютера (`ipconfig` → IPv4), например `--dart-define=API_URL=http://192.168.1.10:3000`, и разрешите порт 3000 в брандмауэре Windows.

## 8. Частые проблемы

- **«Docker Desktop не запущен»** — откройте Docker Desktop, дождитесь Engine running.
- **Порт 8080/3000/5432 занят** — измените левую часть в `docker-compose.yml` (например `"8081:80"`).
- **Ошибка WSL при запуске Docker** — `wsl --update` в PowerShell от администратора, перезагрузка.
- **Сборка прервалась из-за сети** — повторно запустите `start-windows.bat`, загрузка продолжится.

## Домен (например, supertaxiuz.uz) через Cloudflare Tunnel

Если домен подключён к Cloudflare, сервер на этом компьютере можно открыть в интернете по HTTPS без белого IP
и проброса портов: создайте туннель в Cloudflare (Networking → Tunnels → Create Tunnel), скопируйте токен и
запустите `connect-domain-windows.bat`. Он установит `cloudflared` службой Windows, пропишет `PUBLIC_URL=https://домен`
в `backend\.env`, заменит пример `JWT_SECRET` на случайный ключ и перезапустит сервер. Затем в туннеле добавьте
маршрут Published application: домен → `HTTP localhost:8080`. Подробно — PDF «SuperTaxi — подключение домена».
