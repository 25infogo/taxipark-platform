# Data Model: SuperTaxi — изменения к схеме TaxiPark v2

Базовая схема — `backend/src/db/schema.ts` (Drizzle, PostgreSQL 16). Здесь описаны только
**добавления и изменения**; одна миграция `backend/drizzle/0008_supertaxi_core.sql`
(генерируется `npm run db:generate`). Деньги — целые сумы, координаты — WGS84
(`[lat, lng]`, как в существующей таблице `zones`).

## Соответствие сущностей спецификации и v2

| Спецификация | v2 | Изменение |
|---|---|---|
| User | `users` | + `totp_secret`, `totp_enabled` (персонал) |
| DriverProfile / Vehicle | `drivers`, `cars` | без изменений |
| Order | `orders` | + поля зоны, разбивки и доплат (ниже) |
| OrderOffer | `order_offers` | без изменений |
| TrackPoint | `route_points` | без изменений |
| LedgerOperation | `driver_transactions` | + запрет UPDATE/DELETE (триггер) |
| Tariff | `tariffs` (по классу) | + `zone_tariffs` (по зоне и классу) |
| Surcharge zone (v2) | `zones` | остаются как надбавки подачи/высадки |
| PricingZone | — | **новая** `pricing_zones` |
| ServiceZone | — | **новая** `service_zones` |
| SurchargeType / OrderSurcharge | — | **новые** |
| Place | — | **новая** `places` |
| AuditRecord | — | **новая** `audit_log` |
| Settings | `settings` (jsonb) | + ключи ниже |

## Новые таблицы

### pricing_zones
| Поле | Тип | Правила |
|---|---|---|
| id | text PK (uuid) | |
| name_ru, name_uz | text | обязательны |
| polygon | jsonb `[lat,lng][]` | ≥ 3 точек, без самопересечений (проверка в API) |
| priority | integer | меньше — выше; при пересечении зон выигрывает меньший |
| active | boolean | |
| created_at | timestamptz | |

### zone_tariffs
| Поле | Тип | Правила |
|---|---|---|
| id | text PK | |
| pricing_zone_id | text FK → pricing_zones, **null** | `null` = тариф «Вне ценовых зон» |
| car_class | car_class | один активный на (pricing_zone_id, car_class) |
| zone_fare | integer > 0 | в зоне — цена поездки; вне зон — цена подачи |
| outside_per_km | integer ≥ 0 | в зоне — за км вне зоны; вне зон — за км всего маршрута |
| night_coef | double ≥ 1 | 23:00–06:00 (Asia/Tashkent) |
| active_from, active_to | timestamptz | версия: новая запись закрывает старую `active_to` |
| created_by | text | |

Ожидание (`free_wait_min`, `wait_per_min`) и комиссия берутся из `tariffs` класса — как в v2.

### service_zones
id, name, polygon jsonb `[lat,lng][]`, active. Если активных зон нет — ограничение не
применяется (обратная совместимость). Иначе точка подачи вне всех зон → `422 OUT_OF_SERVICE_ZONE`.

### surcharge_types
id, code (unique, напр. `luggage`), name_ru, name_uz, active, sort.

### zone_tariff_surcharges
zone_tariff_id FK, surcharge_type_id FK, amount integer ≥ 0. PK (zone_tariff_id, surcharge_type_id).
Для режима `METER` — `tariff_surcharges` (tariff_id, surcharge_type_id, amount).

### order_surcharges
| Поле | Тип | Правила |
|---|---|---|
| id | text PK | |
| order_id | text FK → orders | |
| surcharge_type_id | text FK | один активный каждого вида на заказ |
| amount | integer | копия суммы из тарифа на момент добавления |
| added_by_user_id | text | водитель |
| added_at | timestamptz | |
| removed_by_user_id, removed_at, remove_reason | null | причина обязательна при снятии оператором после COMPLETED |

### places
id, name_ru, name_uz, aliases text[], lat, lng, kind, active, created_by. Индекс `pg_trgm`
по `name_ru`, `name_uz`.

### audit_log
| Поле | Тип |
|---|---|
| id | bigserial PK |
| actor_user_id | text |
| actor_role | role |
| action | text (напр. `order.cancel`, `driver.balance.adjust`, `tariff.update`) |
| entity, entity_id | text |
| reason | text null |
| before, after | jsonb null |
| ip | text null |
| created_at | timestamptz |

Триггер `audit_log_no_change` и `driver_transactions_no_change`: `BEFORE UPDATE OR DELETE … RAISE EXCEPTION`.

## Изменения существующих таблиц

### users
+ `totp_secret text null` (зашифрован тем же AES-256-GCM, что `withdrawals.card_enc`),
+ `totp_enabled boolean default false`.

### orders
| Поле | Тип | Назначение |
|---|---|---|
| pricing_mode | text default `METER` | режим цены на момент создания |
| pricing_zone_id | text null | зона подачи; `null` в режиме ZONE = «Вне ценовых зон» |
| zone_tariff_id | text null | версия тарифа зоны |
| est_outside_m | integer default 0 | км вне зоны по маршруту OSRM |
| final_outside_m | integer null | по фактическому треку |
| surcharges_total | integer default 0 | сумма активных `order_surcharges` |
| price_breakdown | jsonb null | `{zoneFare, outsideKm, outsideAmount, nightCoef, waitAmount, surcharges[]}` |
| no_drivers_alert_at | timestamptz null | когда оператору отправлен сигнал (FR-012) |

## Новые ключи settings

| Ключ | По умолчанию | Назначение |
|---|---|---|
| pricingMode | `METER` | `METER` \| `ZONE` |
| priceRoundTo | 100 | шаг округления; рекомендовано 500 для `ZONE` |
| noDriversAlertSec | 180 | сигнал оператору |
| noDriversAutoCancelSec | 600 | автоотмена после сигнала |
| mapsProvider (существует как `provider`) | `osm` | значение по умолчанию меняется с `yandex` |
| tilesUrl | `/tiles/{z}/{x}/{y}.mvt` | источник векторных плиток |

## Изменение машины состояний (FR-012)

```text
SEARCHING ──(noDriversAlertSec)──▶ SEARCHING + alert оператору (поиск продолжается)
SEARCHING ──(+noDriversAutoCancelSec без назначения)──▶ CANCELLED (cancelled_by=SYSTEM) + push/SMS клиенту
```
Статус `NO_DRIVERS` остаётся для старых заказов и режима, когда настройки не заданы.
