# Implementation Plan: SuperTaxi — ядро городского такси (на базе TaxiPark v2)

**Branch**: `001-core-city-taxi` | **Date**: 2026-12-05 (пересмотрен) | **Spec**: [spec.md](./spec.md) | **Converge**: [converge.md](./converge.md)

**Input**: `spec.md` + результаты converge по существующему коду `main@3cc87ef`.

## Summary

Платформа уже существует (TaxiPark v2). План закрывает только расхождения из `converge.md`:

1. **Свои бесплатные карты (Принцип I)** — векторные плитки Protomaps (PMTiles), OSRM и
   Nominatim на своём сервере; OpenStreetMap становится картой по умолчанию; после проверки
   SDK Яндекс/Google удаляются из приложений и панели.
2. **Цена** — ценовые зоны с фиксированной ценой, доплата за км вне зоны, тариф
   «Вне ценовых зон», зона обслуживания, расчёт расстояния только на сервере,
   округление до 500 сум (настройка).
3. **Доплаты** — кнопка «Багаж» у водителя, расширяемые виды доплат, мгновенное обновление
   цены у клиента.
4. **Безопасность и учёт** — 2FA (TOTP) для персонала, журнал аудита, скрытие номеров после
   заказа, обязательные причины действий оператора, сверка баланса с операциями.
5. **Поиск без водителя** — сигнал оператору и автоотмена по FR-012.

## Technical Context

**Language/Version**: TypeScript 5.9 / Node.js 22 (backend, admin); Dart 3 / Flutter 3.19+ (mobile)

**Primary Dependencies (существующие)**: NestJS 10, Drizzle ORM 0.45, ioredis, Socket.IO, React 18 + Vite, Leaflet, `flutter_map` 8

**Новые зависимости**:
- mobile: `flutter_map_vector_tiles` (векторные плитки для flutter_map ≥ 8) — заменяет растровые плитки `tile.openstreetmap.org`
- admin: `protomaps-leaflet` (векторная подложка Protomaps для Leaflet)
- backend: `otplib` (TOTP для персонала)
- инфраструктура (контейнеры): `protomaps/go-pmtiles`, `osrm/osrm-backend`, `mediagis/nominatim`

**Storage**: PostgreSQL 16 (новые таблицы через Drizzle-миграцию `0008_*`), Redis 7

**Testing**: существующие e2e-скрипты `backend/scripts/e2e*.ts` (ts-node против запущенного API) — расширяются новыми сценариями; новый `scripts/e2e-pricing-zones.ts`, `e2e-surcharges.ts`, `e2e-security.ts`

**Target Platform**: собственный Ubuntu-сервер (`install-vps.sh`, Docker Compose + Caddy); Android 8+, iOS 14+

**Performance Goals**: без изменений относительно spec (SC-002, SC-005); OSRM ≤ 200 мс p95, геокодер ≤ 300 мс p95 в пределах Узбекистана

**Constraints**: обратная совместимость API для уже установленных APK (новые поля — только добавлением; режим цены переключается настройкой `pricingMode`, по умолчанию `METER` до заполнения ценовых зон)

**Scale/Scope**: изменения в ~25 существующих файлах и ~15 новых

## Constitution Check

| Принцип | Состояние после плана | Статус |
|---|---|---|
| I. Бесплатные карты | Фаза A — свои плитки/OSRM/Nominatim, OSM по умолчанию; фаза B — удаление SDK Яндекс/Google | PASS после фазы B (до неё — временное исключение) |
| II. Безопасность | TOTP персонала, аудит, скрытие номеров, обязательные причины | PASS |
| III. Сервер — источник правды | Расстояние для цены — только OSRM на сервере; доплаты — только из тарифа | PASS |
| IV. Разделение категорий | Уже реализовано (`drivers.services`, отдельное приложение «Маршрут») | PASS |
| V. Оператор контролирует | Цены зон и доплаты — в панели; без выпуска приложений | PASS |
| VI. RU/UZ | Новые строки добавляются в `i18n_table.dart` и панель; геокодер — по языку пользователя | PASS |
| VII. Свой сервер и простота | Новые сервисы — в `docker-compose.vps.yml`, ставятся `install-vps.sh` | PASS |

## Project Structure

### Documentation

```text
specs/001-core-city-taxi/
├── spec.md · plan.md · research.md · data-model.md · quickstart.md
├── converge.md          # сверка спецификации с кодом v2
├── contracts/delta-api.md   # только новые и изменённые эндпоинты
├── checklists/requirements.md
└── tasks.md             # задачи только на расхождения
```

### Source Code (затрагиваемые места)

```text
backend/src/
├── billing/billing.module.ts      # PricingService: зоны, доплаты, серверный маршрут, округление
├── maps/maps.module.ts            # свои OSRM/Nominatim, язык, провайдер по умолчанию
├── orders/orders.service.ts       # доплаты, автоотмена, причины
├── core/order-view.service.ts     # скрытие номеров, разбивка цены
├── core/dispatch.service.ts       # сигнал оператору (FR-012)
├── auth/auth.module.ts            # TOTP персонала
├── admin/admin.module.ts          # ценовые зоны, доплаты, зона обслуживания, аудит
├── audit/audit.module.ts          # НОВЫЙ: журнал аудита
├── db/schema.ts + drizzle/0008_*  # новые таблицы
└── scripts/e2e-*.ts               # проверки
mobile/packages/taxi_core/lib/src/maps.dart   # векторная подложка со своего сервера
mobile/driver_app/lib/screens/home_screen.dart # кнопка «Багаж»
mobile/client_app/lib/screens/order_panels.dart # разбивка цены, баннер доплаты
admin/src/maps.ts, pages/Zones.tsx, pages/Directory.tsx (тарифы) # подложка, зоны, тарифы
infra/maps/*.sh, docker-compose.vps.yml, deploy/vps/Caddyfile  # картографические сервисы
```

**Structure Decision**: структура v2 сохраняется; новые модули — по соглашениям проекта
(модуль NestJS в `backend/src/<name>/`, миграция Drizzle, e2e-скрипт в `backend/scripts/`).

## Фазы

- **A. Свои карты** (блокирует B): инфраструктура карт → сервер → приложения и панель → OSM по умолчанию.
- **B. Удаление Яндекс/Google** после проверки фазы A на реальных устройствах.
- **C. Цена и зоны** (FR-010, FR-022, FR-028, FR-029).
- **D. Доплаты** (FR-030–FR-032), после C.
- **E. Безопасность и учёт** (FR-007, FR-015, FR-021, FR-023, FR-025) — параллельно с A/C.
- **F. Поиск без водителя** (FR-012).

## Complexity Tracking

| Нарушение | Зачем | Почему не сразу |
|---|---|---|
| Яндекс/Google SDK остаются до конца фазы A | Рабочий сервис нельзя оставить без карты, пока свои плитки и геокодер не проверены на реальных адресах | Удаление в фазе B после quickstart §6 |
| Два режима цены (`METER` и `ZONE`) | Установленные APK и текущие тарифы продолжают работать, пока администратор заполняет зоны | Режим `METER` удаляется отдельной задачей после месяца работы `ZONE`, если владелец решит |
