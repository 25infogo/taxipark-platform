---
description: "Задачи на расхождения спецификации 001 с кодом TaxiPark v2 (по converge.md)"
---

# Tasks: SuperTaxi — доработка TaxiPark v2 до спецификации 001

**Input**: spec.md, plan.md (пересмотрен), research.md, data-model.md, contracts/delta-api.md, converge.md

**Заменяет** первоначальный список T001–T127, составленный для проекта с нуля: 17 из 33
требований уже реализованы в v2 (`converge.md`), поэтому задачи нужны только на 9 «≈ иначе»
и 8 «❌ нет». Нумерация начинается заново.

**Tests**: проект проверяется e2e-скриптами `backend/scripts/e2e*.ts` против запущенного API
(`npm run e2e:*`). Для каждой фазы — свой скрипт; пишется до реализации и сначала падает.

## Format: `[ID] [P?] [Phase] Description`

- **[P]** — можно параллельно (разные файлы, нет зависимостей от незавершённых задач)
- Метка фазы вместо `[USn]`: `[MAP]` карты, `[PRICE]` цена и зоны, `[SUR]` доплаты, `[SEC]` безопасность и учёт, `[OPS]` поиск без водителя
- Пути — от корня репозитория

---

## Phase 1: Setup

- [x] T001 Добавить в репозиторий спецификации `specs/`, `.specify/` и ссылку на них в `README.md` (раздел «Разработка по спецификациям»)
- [x] T002 Создать Drizzle-миграцию `backend/drizzle/0008_supertaxi_core.sql` по data-model.md: `pricing_zones`, `zone_tariffs`, `service_zones`, `surcharge_types`, `zone_tariff_surcharges`, `tariff_surcharges`, `order_surcharges`, `places`, `audit_log`, новые поля `users` и `orders`, триггеры запрета UPDATE/DELETE для `audit_log` и `driver_transactions`; таблицы — в `backend/src/db/schema.ts`
- [x] T003 [P] Добавить новые ключи настроек (`pricingMode`, `priceRoundTo`, `noDriversAlertSec`, `noDriversAutoCancelSec`, `tilesUrl`) с значениями по умолчанию в `backend/src/common/infra.ts`
- [x] T004 [P] Сид: вид доплаты `luggage` (RU «Багаж», UZ «Yuk») в `backend/src/seed.ts`

---

## Phase 2: [MAP] Свои бесплатные карты (Принцип I, FR-001–FR-004) — фаза A

**Goal**: приложения и панель берут плитки, маршруты и адреса только с собственного сервера; OSM — по умолчанию.

**Independent Test**: quickstart §6 — сетевой лог без обращений к `openstreetmap.org`, `project-osrm.org`, Яндексу и Google.

- [x] T005 [MAP] E2E-скрипт `backend/scripts/e2e-own-maps.ts`: `GET /maps/config` → `provider=osm`, `tilesUrl` и стили на своём домене; `/geo/osm/*` идут на `OSRM_API_BASE`/`OSM_API_BASE` (мок); язык, справочник мест, подсказки манёвров. Без своих серверов — предупреждение в «Системе» (не отказ, чтобы обновление не остановило работающий сервис)
- [x] T006 [P] [MAP] Скрипт сборки плиток `infra/maps/build-tiles.sh` (pmtiles extract по `infra/maps/uzbekistan.geojson`, maxzoom 15)
- [x] T007 [P] [MAP] Скрипт сборки OSRM `infra/maps/build-osrm.sh` (Geofabrik Uzbekistan, профиль car, MLD)
- [x] T008 [P] [MAP] Импорт Nominatim (Uzbekistan) — сервис `nominatim` в `docker-compose.maps.yml` импортирует при первом запуске и обновляется сам (REPLICATION_URL); запуск и ожидание — `infra/maps/install-maps.sh`
- [x] T009 [MAP] Добавить сервисы `tiles` (go-pmtiles), `osrm`, `nominatim` во внутреннюю сеть `docker-compose.vps.yml`; `OSRM_API_BASE=http://osrm:5000`, `OSM_API_BASE=http://nominatim:8080` для `api`
- [x] T010 [MAP] Раздача `/tiles/*` через Caddy с кэшем в `deploy/vps/Caddyfile`; OSRM и Nominatim наружу не публикуются
- [x] T011 [MAP] Этап «Карты» в `install-vps.sh` и `update-vps.sh` + еженедельное обновление `infra/maps/update-maps.sh` (сборка в новый каталог → проверка → переключение → откат)
- [x] T012 [MAP] `backend/src/maps/maps.module.ts`: `provider` по умолчанию `osm`; в production без `OSM_API_BASE`/`OSRM_API_BASE` — понятная ошибка вместо публичных серверов; `Accept-Language` по языку пользователя; `tilesUrl`/`styleUrl` в `/maps/config`
- [x] T013 [MAP] Справочник мест: поиск `places` (pg_trgm) до Nominatim в `/geo/osm/suggest`, CRUD `/admin/places` в `backend/src/maps/places.controller.ts`
- [x] T014 [P] [MAP] Стили карты light/dark × ru/uz генерируются `infra/maps/make-styles.mjs` (@protomaps/basemaps) при сборке плиток; шрифты и значки — свои (basemaps-assets)
- [x] T015 [MAP] `mobile/packages/taxi_core/lib/src/maps.dart`: в режиме OSM — векторный слой `flutter_map_vector_tiles` с `tilesUrl` и стилем по языку и ночному режиму вместо `tile.openstreetmap.org`; зависимость в `mobile/packages/taxi_core/pubspec.yaml`
- [x] T016 [MAP] Пошаговые подсказки манёвров для водителя (OSRM `steps=true`) на экране заказа `mobile/driver_app/lib/screens/home_screen.dart`; маршрут `/geo/osm/route` отдаёт `steps`
- [x] T017 [P] [MAP] `admin/src/maps.ts`: подложка `protomaps-leaflet` со своего `/tiles` вместо `tile.openstreetmap.org`
- [x] T018 [P] [MAP] Экран «Справочник мест» в `admin/src/pages/Places.tsx` и пункт меню в `admin/src/App.tsx`

**Checkpoint**: quickstart §6 и §2 (шаги 1–3) проходят в режиме OSM на реальных телефонах

---

## Phase 3: [MAP] Яндекс/Google — переключаемая опция (FR-035) — фаза B

**Пересмотрено 2026-12-06**: провайдеры не удаляются (решение владельца продукта, Принцип I 2.0.0).

- [x] T019 [MAP] Переключатель «Карты» в панели: свои карты OpenStreetMap — первыми и «по умолчанию», предупреждение о платности при включении Яндекс/Google, возврат одним нажатием — `admin/src/pages/Maps.tsx`
- [ ] T020 [MAP] Проверка на реальных телефонах: OSM → Яндекс → OSM без переустановки приложений (quickstart §6)
- [x] T021 [MAP] Конституция 2.0.0: Принцип I — свои карты по умолчанию, платные — опция; README и VPS.md

---

## Phase 4: [PRICE] Цена и зоны (FR-010, FR-022, FR-028, FR-029)

**Goal**: фиксированная цена внутри ценовой зоны, доплата за км вне зоны, тариф «Вне ценовых зон», зона обслуживания, расстояние — только сервер.

**Independent Test**: quickstart §2 шаг 3 и §4 шаги 7–8.

- [x] T022 [PRICE] E2E-скрипт `backend/scripts/e2e-pricing-zones.ts`: цена внутри зоны не зависит от длины; 7 км вне зоны = зона + 7 × цена; многократное пересечение границы; «Вне ценовых зон»; `NO_TARIFF`; `OUT_OF_SERVICE_ZONE`; подменённое клиентом `distanceM` не влияет на цену; округление `priceRoundTo`; заказ сохраняет тариф на момент создания
- [x] T023 [PRICE] `PricingService.route` в `backend/src/billing/billing.module.ts`: расстояние и время — только OSRM на сервере (`maps.osmRoute`), поля клиента игнорируются; при недоступности OSRM — запасная оценка `roadEstimate`
- [x] T024 [PRICE] Длина маршрута вне полигона зоны (пересечение ломаной с полигоном, `backend/src/common/geo.ts#lengthOutsidePolygon`) с unit-проверкой в e2e
- [x] T025 [PRICE] Режим `ZONE` в `PricingService`: выбор зоны по приоритету, `zone_tariffs`, формула research R7, ночной коэффициент, надбавки зон v2 поверх цены зоны, surge — по настройке `zoneSurge` (по умолчанию выключен); `priceBreakdown` в `estimate` и в заказе; округление `priceRoundTo`
- [x] T026 [PRICE] Итоговая цена в режиме `ZONE`: длина вне зоны по фактическому треку `route_points`, ожидание, доплаты; правило неполного трека — в `PricingService.final`
- [x] T027 [PRICE] Зона обслуживания: проверка точки подачи в `orders.service.ts#create` и `estimate` (`OUT_OF_SERVICE_ZONE`)
- [x] T028 [PRICE] Эндпоинты `/admin/pricing-zones`, `/admin/zone-tariffs` (версионирование), `/admin/service-zones`, `/admin/pricing-zones/coverage` с аудитом в `backend/src/admin/pricing-zones.controller.ts`
- [x] T029 [PRICE] Панель: ценовые зоны и зона обслуживания на карте (рисование полигонов, приоритет, непокрытые участки) — новый раздел `admin/src/pages/PricingZones.tsx`; зоны надбавок остались в «Зоны (надбавки)»
- [x] T030 [PRICE] Панель: тарифы зон по классам, тариф «Вне ценовых зон», переключатель `pricingMode`, шаг округления, `zoneSurge`, предупреждение о непокрытых участках, предпросмотр цены А→Б — в `admin/src/pages/PricingZones.tsx` (суммы доплат — фаза 5)
- [x] T031 [PRICE] Клиент: разбивка цены («цена зоны», «за пределами зоны N км») на экране оценки и итога в `mobile/client_app/lib/screens/order_panels.dart`, сообщения `OUT_OF_SERVICE_ZONE`/`NO_TARIFF`; строки RU/UZ в `i18n_table.dart`

---

## Phase 5: [SUR] Доплаты «Багаж» (FR-030–FR-032)

**Dependencies**: Phase 4 (суммы доплат в тарифах).

- [x] T032 [SUR] E2E-скрипт `backend/scripts/e2e-surcharges.ts`: сумма только из тарифа; только ARRIVED/IN_PROGRESS; повтор → `SURCHARGE_EXISTS`; снятие до завершения; итог и комиссия включают доплату; снятие оператором после завершения со сторно
- [x] T033 [SUR] Сервис доплат и эндпоинты водителя `/driver/orders/:id/surcharges`, `/driver/surcharge-types` в `backend/src/orders/surcharges.service.ts` и контроллере `driver` в `orders.module.ts`
- [x] T034 [SUR] Событие `order:price_changed` и push клиенту RU/UZ; `surcharges[]` и `priceBreakdown` в `order-view.service.ts`
- [x] T035 [SUR] Снятие доплаты оператором `DELETE /admin/orders/:id/surcharges/:sid` с причиной, пересчётом и сторно в `backend/src/admin/admin.module.ts`
- [x] T036 [SUR] Кнопка «Багаж» (вкл/выкл, сумма, текущая цена) на экране заказа `mobile/driver_app/lib/screens/home_screen.dart`, офлайн-очередь как у «На месте» — *реализовано без офлайн-очереди: без связи водитель видит ошибку и нажимает повторно; виды доплат приходят в `GET /driver/orders/:id/surcharges` (отдельный `/driver/surcharge-types` не нужен)*
- [x] T037 [SUR] Баннер «Добавлена доплата: Багаж +N сум» и обновление цены у клиента в `mobile/client_app/lib/screens/order_panels.dart`
- [x] T038 [P] [SUR] Доплаты в карточке заказа панели `admin/src/pages/Orders.tsx`; справочник видов доплат в разделе тарифов

---

## Phase 6: [SEC] Безопасность и учёт (FR-007, FR-015, FR-021, FR-023, FR-025)

Можно выполнять параллельно с фазами 2 и 4.

- [x] T039 [SEC] E2E-скрипт `backend/scripts/e2e-security.ts`: номер другой стороны не отдаётся после COMPLETED/CANCELLED; действия оператора без `reason` → 400; запись в `audit_log`; UPDATE/DELETE `audit_log` и `driver_transactions` отклоняются БД; вход персонала с TOTP; сверка баланса
- [x] T040 [SEC] Модуль аудита `backend/src/audit/audit.module.ts` и вызовы во всех изменяющих действиях `admin.module.ts`, `finance/*`, `maps.module.ts` (настройки), тарифах и зонах
- [x] T041 [SEC] Скрытие номеров для клиента и водителя после COMPLETED/CANCELLED в `backend/src/core/order-view.service.ts` (персоналу — без изменений); экраны истории не показывают кнопку звонка
- [x] T042 [SEC] Обязательная причина для отмены, снятия водителя (новый `POST /admin/orders/:id/unassign`), блокировок и корректировки баланса (`reason` в DTO) в `backend/src/admin/admin.module.ts` и поля причины в `admin/src/pages/Orders.tsx`, `Drivers.tsx`, `Ops.tsx`
- [x] T043 [SEC] TOTP для персонала: `/me/totp/setup|enable`, `/auth/login/totp`, обязательность для ADMIN (настройка) в `backend/src/auth/auth.module.ts`; экраны настройки и ввода кода в `admin/src/App.tsx`
- [x] T044 [P] [SEC] Сверка баланса `GET /admin/drivers/:id/balance-check` и ежедневная проверка всех водителей с сигналом в панель в `backend/src/finance/finance.module.ts`

---

## Phase 7: [OPS] Поиск без водителя (FR-012)

- [x] T045 [OPS] В `backend/src/core/dispatch.service.ts`: через `noDriversAlertSec` — событие `order:alert` оператору (поиск продолжается); через ещё `noDriversAutoCancelSec` без назначения — отмена `SYSTEM` с push/SMS клиенту; сигнал в `admin/src/pages/Alerts.tsx`; проверка в `e2e-v2.ts` — *реализовано в `backend/src/orders/no-drivers.service.ts` (проверка раз в 5 с), полоса «Нет машины» с таймером автоотмены и кнопкой «Назначить водителя» в `Alerts.tsx`, SMS по шаблону `smsNoDriversText`; отдельный сценарий `e2e-no-drivers.ts` (12 проверок); `noDriversAutoCancelSec = 0` возвращает старое поведение NO_DRIVERS*

---

## Phase 8: Polish

- [ ] T046 Проверка 50 типовых адресов Бухары и Караулбазарского района в режиме OSM, заполнение `places` — результат в `infra/maps/address-check.csv`
- [ ] T047 [P] Нагрузочная проверка своих OSRM/Nominatim/плиток (200 водителей, 50 заказов) — `backend/scripts/load-maps.ts`
- [ ] T048 Пройти quickstart.md на реальных устройствах и выполнить converge повторно до вердикта `Converged`

---

## Dependencies & Execution Order

- Phase 1 → все остальные
- Phase 2 → Phase 3; Phase 2 T012 → Phase 4 T023 (серверный маршрут через свой OSRM)
- Phase 4 → Phase 5
- Phase 6, Phase 7 — после Phase 1, независимо
- Phase 8 — в конце

## Покрытие расхождений converge

| FR (статус) | Задачи |
|---|---|
| FR-001 ≈, FR-002 ≈, FR-003 ≈, FR-004 ≈, FR-035 | T005–T021, T046 |
| FR-007 ❌ | T043 |
| FR-010 ≈ | T022–T026 |
| FR-012 ≈ | T045 |
| FR-015 ❌ | T039, T041 |
| FR-021 ≈ | T042 |
| FR-022 ≈ (зона обслуживания) | T027–T029 |
| FR-023 ❌ | T002, T039, T040 |
| FR-025 ≈ | T002, T044 |
| FR-028 ❌, FR-029 ❌ | T022–T031 |
| FR-030–FR-032 ❌ | T004, T032–T038 |

## Implementation Strategy

1. Phase 1 + Phase 6 (быстрые улучшения безопасности, не трогают карты и цену)
2. Phase 2 (свои карты) → Phase 3 (переключатель) → T046
3. Phase 4 → Phase 5 → Phase 7
4. Phase 8, повторный converge

Каждая фаза — отдельный коммит (или серия) в ветке `001-core-city-taxi`; pull request в `main` — после Phase 6 и затем по фазам.
