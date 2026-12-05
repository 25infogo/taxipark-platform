# API Delta — изменения к API TaxiPark v2 (`/api`)

Только новые и изменённые эндпоинты. Существующие контракты v2 не меняются, кроме
отмеченных полей (добавление полей обратно совместимо с установленными APK).

## Изменённые

| Метод | Путь | Изменение |
|---|---|---|
| POST | /orders/estimate | Поля `distanceM`/`durationS` от клиента **игнорируются** — маршрут считает сервер (OSRM). В ответ для каждого тарифа добавлено `breakdown {mode, zoneName?, zoneFare, outsideKm, outsideAmount, nightCoef}`; ошибки `422 OUT_OF_SERVICE_ZONE`, `422 NO_TARIFF` |
| POST | /orders | То же; заказ сохраняет `pricing_mode`, `pricing_zone_id`, `zone_tariff_id`, `est_outside_m` |
| GET | /orders/:id, /orders, /driver/orders | Для `COMPLETED`/`CANCELLED` поля `client.phone` и `driver.phone` не возвращаются клиенту и водителю (персоналу — возвращаются) |
| POST | /driver/orders/:id/complete | В ответе `priceBreakdown` с доплатами |
| POST | /admin/orders/:id/cancel, PATCH /admin/clients/:id и /admin/drivers/:id (блокировка), POST /admin/drivers/:id/balance (ADJUSTMENT, PAYOUT) | Поле `reason` **обязательно** (`400 REASON_REQUIRED`); действие пишется в `audit_log` |
| POST | /auth/login (существующий вход персонала по паролю) | При `totp_enabled` ответ `{mfaRequired: true, mfaToken}` вместо токенов |
| GET | /maps/config (существующий) | `provider` по умолчанию `osm`; новое поле `tilesUrl`, `styleUrl` |

## Новые

### Снятие водителя (оператор)
| POST | /admin/orders/:id/unassign | `{reason}`; статусы ASSIGNED/ARRIVED; водитель получает заказ как отменённый, заказ возвращается в поиск без него |

### Вход персонала
| POST | /auth/login/totp | `{mfaToken, code}` → токены |
| POST | /me/totp/setup | → `{otpauthUrl, qrDataUrl}` |
| POST | /me/totp/enable | `{code}` → включено |

### Доплаты (водитель)
| POST | /driver/orders/:id/surcharges | `{type: "luggage"}` → `{surchargeId, amount, priceNow}`; статусы ARRIVED/IN_PROGRESS; `409 SURCHARGE_EXISTS` |
| DELETE | /driver/orders/:id/surcharges/:sid | снятие до завершения |
| GET | /driver/surcharge-types | доступные виды и суммы для текущего заказа |

### Доплаты (оператор)
| DELETE | /admin/orders/:id/surcharges/:sid | `{reason}`; после COMPLETED — пересчёт `final_price`, `commission`, сторно в `driver_transactions` (тип ADJUSTMENT) |

### Ценовые зоны и тарифы (админ)
| GET/POST/PATCH/DELETE | /admin/pricing-zones | полигон, названия RU/UZ, приоритет |
| GET/POST | /admin/zone-tariffs | новая версия тарифа (закрывает предыдущую) |
| GET/POST/PATCH | /admin/surcharge-types | виды доплат |
| GET/POST/PATCH/DELETE | /admin/service-zones | зона обслуживания |
| GET | /admin/pricing-zones/coverage | непокрытые участки зоны обслуживания + есть ли тариф «Вне ценовых зон» |
| GET/POST/PATCH/DELETE | /admin/places | справочник мест |
| GET | /admin/audit?entity=&entityId=&actor= | журнал аудита (ADMIN) |
| GET | /admin/drivers/:id/balance-check | `{balance, sumOfTransactions, ok}` |

## Realtime (Socket.IO, существующий)

| Событие | Кому | Payload |
|---|---|---|
| `order:update` (существующее) | клиент, водитель, админ | + `priceBreakdown`, `surcharges[]` |
| `order:price_changed` (новое) | клиент | `{orderId, reason: surcharge_added\|surcharge_removed, surcharge{code,nameRu,nameUz,amount}, priceNow}` + push |
| `order:alert` (новое) | админ | `{type: 'no_drivers', orderId, number, waitingSec}` |
