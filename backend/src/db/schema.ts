// =====================================================================
//  SuperTaxi — схема базы данных (PostgreSQL, Drizzle ORM)
//  Все денежные суммы — целые сумы (UZS). Координаты — WGS84.
// =====================================================================
import {
  pgTable, pgEnum, text, integer, doublePrecision, boolean, timestamp,
  jsonb, serial, bigserial, index, uniqueIndex,
} from 'drizzle-orm/pg-core';
import { randomUUID } from 'crypto';

const id = () => text('id').primaryKey().$defaultFn(() => randomUUID());
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const roleEnum = pgEnum('role', ['CLIENT', 'DRIVER', 'DISPATCHER', 'ADMIN']);
export const carClassEnum = pgEnum('car_class', ['ECONOMY', 'COMFORT', 'BUSINESS', 'MINIVAN', 'DELIVERY']);
export const driverStatusEnum = pgEnum('driver_status', ['PENDING', 'APPROVED', 'BLOCKED']);
export const orderStatusEnum = pgEnum('order_status', [
  'SCHEDULED',   // предзаказ, время поиска ещё не наступило
  'SEARCHING',   // поиск водителя
  'ASSIGNED',    // водитель принял заказ и едет к клиенту
  'ARRIVED',     // водитель на месте, ожидание
  'IN_PROGRESS', // поездка
  'COMPLETED',
  'CANCELLED',
  'NO_DRIVERS',  // поиск завершился без результата
]);
// CARD — привязанная карта (Payme Subscribe API), списание автоматически после поездки
export const paymentMethodEnum = pgEnum('payment_method', ['CASH', 'CLICK', 'PAYME', 'CARD']);
export const paymentStatusEnum = pgEnum('payment_status', ['NOT_REQUIRED', 'PENDING', 'PAID', 'FAILED', 'REFUNDED']);
export const cancelledByEnum = pgEnum('cancelled_by', ['CLIENT', 'DRIVER', 'DISPATCHER', 'SYSTEM']);
export const offerStatusEnum = pgEnum('offer_status', ['SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED']);
export const promoTypeEnum = pgEnum('promo_type', ['PERCENT', 'FIXED']);
export const driverTxTypeEnum = pgEnum('driver_tx_type', [
  'TOPUP',        // пополнение баланса
  'COMMISSION',   // комиссия парка
  'CARD_INCOME',  // заказ оплачен картой: деньги у парка, зачисляем водителю
  'COMPENSATION', // компенсация промокода/бонусов (оплачивает парк)
  'PAYOUT',       // вывод средств водителю
  'CANCEL_FEE',   // плата за отмену в пользу водителя
  'ADJUSTMENT',   // ручная корректировка
  'PAYOUT_REFUND', // возврат суммы отклонённой/неуспешной выплаты
]);
export const bonusTxTypeEnum = pgEnum('bonus_tx_type', ['CASHBACK', 'SPEND', 'REFERRAL', 'ADMIN', 'REFUND']);

export const acceptModeEnum = pgEnum('accept_mode', [
  'AUTO',   // система сама предлагает заказ водителю (водитель ожидает)
  'AIR',    // водитель сам выбирает заказ из «эфира»
  'HYBRID', // предложения + эфир, если заказ не разобран за airDelaySec
]);
export const docTypeEnum = pgEnum('doc_type', [
  'LICENSE_FRONT', 'LICENSE_BACK', 'TECH_PASSPORT_FRONT', 'TECH_PASSPORT_BACK',
  'CAR_FRONT', 'CAR_BACK', 'CAR_LEFT', 'CAR_RIGHT', 'CAR_INTERIOR', 'SELFIE', 'TAXI_LICENSE',
]);
// Лицензия на такси: EXPIRED ставит ежедневная проверка срока действия
export const taxiLicenseStatusEnum = pgEnum('taxi_license_status', ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED']);
export const reviewStatusEnum = pgEnum('review_status', ['PENDING', 'APPROVED', 'REJECTED']);
export const withdrawalStatusEnum = pgEnum('withdrawal_status', ['PENDING', 'PROCESSING', 'PAID', 'REJECTED', 'FAILED']);
export const ticketKindEnum = pgEnum('ticket_kind', ['COMPLAINT', 'QUESTION', 'LOST_ITEM', 'PAYMENT', 'DRIVER_CHAT']);
export const ticketStatusEnum = pgEnum('ticket_status', ['OPEN', 'IN_PROGRESS', 'CLOSED']);

export type CarClass = (typeof carClassEnum.enumValues)[number];
export type OrderStatus = (typeof orderStatusEnum.enumValues)[number];
export type Role = (typeof roleEnum.enumValues)[number];
export type PaymentMethod = (typeof paymentMethodEnum.enumValues)[number];

export const users = pgTable('users', {
  id: id(),
  phone: text('phone').notNull().unique(),
  name: text('name'),
  role: roleEnum('role').notNull().default('CLIENT'),
  passwordHash: text('password_hash'),
  language: text('language').notNull().default('ru'),
  rating: doublePrecision('rating').notNull().default(5),
  ratingCount: integer('rating_count').notNull().default(0),
  bonusBalance: integer('bonus_balance').notNull().default(0),
  referralCode: text('referral_code').notNull().unique().$defaultFn(() => randomUUID().slice(0, 8).toUpperCase()),
  referredById: text('referred_by_id'),
  fcmToken: text('fcm_token'),
  blocked: boolean('blocked').notNull().default(false),
  // блокировка клиента: причина, когда и кем (видно в карточке клиента)
  blockReason: text('block_reason'),
  blockedAt: timestamp('blocked_at', { withTimezone: true }),
  blockedById: text('blocked_by_id'),
  // заметка операторов о клиенте («просит звонить, а не писать»), видна в карточке и при заказе по телефону
  operatorNote: text('operator_note'),
  // id аккаунта Telegram (подтверждён при входе через бота «Поделиться номером»)
  telegramId: text('telegram_id').unique(),
  // версия приложения пользователя (заголовки X-App-*): видно, кто не обновился
  appVersion: text('app_version'),
  appBuild: integer('app_build'),
  appPlatform: text('app_platform'),
  // двухфакторный вход персонала (TOTP, RFC 6238); секрет зашифрован AES-256-GCM
  totpSecret: text('totp_secret'),
  totpEnabled: boolean('totp_enabled').notNull().default(false),
  createdAt: createdAt(),
});

export const otpCodes = pgTable('otp_codes', {
  id: id(),
  phone: text('phone').notNull(),
  codeHash: text('code_hash').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: ts('expires_at').notNull(),
  createdAt: createdAt(),
}, (t) => ({ phoneIdx: index('otp_phone_idx').on(t.phone, t.createdAt) }));

export const refreshTokens = pgTable('refresh_tokens', {
  id: id(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: ts('expires_at').notNull(),
  revoked: boolean('revoked').notNull().default(false),
  createdAt: createdAt(),
});

export const drivers = pgTable('drivers', {
  id: id(),
  userId: text('user_id').notNull().unique().references(() => users.id, { onDelete: 'cascade' }),
  status: driverStatusEnum('status').notNull().default('PENDING'),
  // Позывной для эфира и панели оператора (ST-101); назначается при одобрении, оператор может изменить
  callsign: text('callsign').unique(),
  licenseNumber: text('license_number').notNull(),
  balance: integer('balance').notNull().default(0),
  commissionPercent: doublePrecision('commission_percent'), // null = из тарифа
  acceptedOffers: integer('accepted_offers').notNull().default(0),
  declinedOffers: integer('declined_offers').notNull().default(0),
  completedOrders: integer('completed_orders').notNull().default(0),
  online: boolean('online').notNull().default(false),
  // Приоритет 0..100 (назначает оператор): чем выше, тем раньше водитель получает заказы
  priority: integer('priority').notNull().default(0),
  // Режим приёма заказов для конкретного водителя; null — общий режим парка
  acceptMode: acceptModeEnum('accept_mode'),
  // Фильтры водителя: { maxPickupM, minPrice, payments[], classes[], home: {on, lat, lng, address} }
  filters: jsonb('filters').$type<DriverFilters>().notNull().default({}),
  chainEnabled: boolean('chain_enabled').notNull().default(true),
  telegramChatId: text('telegram_chat_id'),
  docsStatus: reviewStatusEnum('docs_status'),
  // Лицензия на такси (разрешение на перевозку пассажиров): номер, срок, решение оператора
  // какие услуги выполняет водитель (назначает оператор): TAXI — приложение водителя, INTERCITY и LINE — приложение «Маршрут»
  services: text('services').array().notNull().default(['TAXI']),
  lineId: text('line_id'),                          // закреплённая линия (для LINE)
  taxiLicenseNumber: text('taxi_license_number'),
  taxiLicenseExpiresAt: ts('taxi_license_expires_at'),
  taxiLicenseStatus: taxiLicenseStatusEnum('taxi_license_status'),
  taxiLicenseComment: text('taxi_license_comment'),
  taxiLicenseSubmittedAt: ts('taxi_license_submitted_at'),
  taxiLicenseReviewedAt: ts('taxi_license_reviewed_at'),
  taxiLicenseReviewedBy: text('taxi_license_reviewed_by'),
  taxiLicenseWarnedDays: integer('taxi_license_warned_days'), // за сколько дней уже предупредили, чтобы не повторять
  lastLat: doublePrecision('last_lat'),
  lastLng: doublePrecision('last_lng'),
  lastSeenAt: ts('last_seen_at'),
  createdAt: createdAt(),
});

export const cars = pgTable('cars', {
  id: id(),
  driverId: text('driver_id').notNull().unique().references(() => drivers.id, { onDelete: 'cascade' }),
  brand: text('brand').notNull(),
  model: text('model').notNull(),
  color: text('color').notNull(),
  plate: text('plate').notNull().unique(),
  year: integer('year').notNull(),
  // Классы заказов, которые может выполнять машина (назначает администратор)
  classes: carClassEnum('classes').array().notNull().default([]),
  // мест для пассажиров (межгород и линии продаются по местам): 4 — седан, 6–7 — минивэн, до 15 — микроавтобус
  seats: integer('seats').notNull().default(4),
});

export const driverShifts = pgTable('driver_shifts', {
  id: id(),
  driverId: text('driver_id').notNull().references(() => drivers.id, { onDelete: 'cascade' }),
  startedAt: ts('started_at').notNull().defaultNow(),
  endedAt: ts('ended_at'),
});

export const tariffs = pgTable('tariffs', {
  id: id(),
  carClass: carClassEnum('car_class').notNull().unique(),
  name: text('name').notNull(),
  description: text('description'),
  baseFare: integer('base_fare').notNull(),
  perKm: integer('per_km').notNull(),
  perMin: integer('per_min').notNull(),
  minFare: integer('min_fare').notNull(),
  freeWaitMin: integer('free_wait_min').notNull().default(3),
  waitPerMin: integer('wait_per_min').notNull().default(500),
  cancelFee: integer('cancel_fee').notNull().default(0),
  commissionPercent: doublePrecision('commission_percent').notNull().default(12),
  sortOrder: integer('sort_order').notNull().default(0),
  active: boolean('active').notNull().default(true),
});

export type StopPoint = { address: string; lat: number; lng: number };
export type PriceBreakdown = {
  mode: 'METER' | 'ZONE'; zoneName?: string | null; zoneFare?: number; outsideKm?: number; outsideAmount?: number;
  nightCoef?: number; waitAmount?: number; surge?: number; zoneExtra?: number;
  surcharges?: { code: string; amount: number }[];
};
export type DriverFilters = {
  maxPickupM?: number; minPrice?: number; payments?: string[]; classes?: string[];
  home?: { on: boolean; lat: number; lng: number; address: string };
};

export const orders = pgTable('orders', {
  id: id(),
  number: serial('number').notNull().unique(),
  clientId: text('client_id').notNull().references(() => users.id),
  driverId: text('driver_id').references(() => drivers.id),
  tariffId: text('tariff_id').notNull().references(() => tariffs.id),
  status: orderStatusEnum('status').notNull().default('SEARCHING'),

  fromAddress: text('from_address').notNull(),
  fromLat: doublePrecision('from_lat').notNull(),
  fromLng: doublePrecision('from_lng').notNull(),
  toAddress: text('to_address'),
  toLat: doublePrecision('to_lat'),
  toLng: doublePrecision('to_lng'),
  stops: jsonb('stops').$type<StopPoint[]>(),
  comment: text('comment'),
  entrance: text('entrance'),

  estDistanceM: integer('est_distance_m').notNull().default(0),
  estDurationS: integer('est_duration_s').notNull().default(0),
  surge: doublePrecision('surge').notNull().default(1),
  estimatedPrice: integer('estimated_price').notNull(),

  actualDistanceM: integer('actual_distance_m').notNull().default(0),
  waitPaidMin: integer('wait_paid_min').notNull().default(0),
  finalPrice: integer('final_price'),
  discount: integer('discount').notNull().default(0),
  bonusUsed: integer('bonus_used').notNull().default(0),
  toPay: integer('to_pay'),
  commission: integer('commission'),

  paymentMethod: paymentMethodEnum('payment_method').notNull().default('CASH'),
  paymentStatus: paymentStatusEnum('payment_status').notNull().default('NOT_REQUIRED'),
  useBonus: boolean('use_bonus').notNull().default(false),
  promoCodeId: text('promo_code_id'),

  scheduledAt: ts('scheduled_at'),
  createdAt: createdAt(),
  searchStartedAt: ts('search_started_at'),
  assignedAt: ts('assigned_at'),
  arrivedAt: ts('arrived_at'),
  startedAt: ts('started_at'),
  completedAt: ts('completed_at'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: cancelledByEnum('cancelled_by'),
  cancelReason: text('cancel_reason'),

  clientRating: integer('client_rating'), // оценка водителю от клиента
  clientReview: text('client_review'),
  driverRating: integer('driver_rating'), // оценка клиенту от водителя
  tips: integer('tips').notNull().default(0),
  createdById: text('created_by_id'), // диспетчер, если заказ принят по телефону
  passengerName: text('passenger_name'),   // заказ для другого человека
  passengerPhone: text('passenger_phone'),
  shareToken: text('share_token').unique(), // публичная ссылка отслеживания
  zoneExtra: integer('zone_extra').notNull().default(0),
  zoneMultiplier: doublePrecision('zone_multiplier').notNull().default(1),
  chained: boolean('chained').notNull().default(false), // назначен водителю до завершения предыдущей поездки
  airAt: ts('air_at'), // когда заказ попал в эфир
  // --- SuperTaxi 001: ценовые зоны и доплаты
  pricingMode: text('pricing_mode').notNull().default('METER'), // METER | ZONE — режим цены на момент создания
  pricingZoneId: text('pricing_zone_id'),        // null в режиме ZONE — тариф «Вне ценовых зон»
  zoneTariffId: text('zone_tariff_id'),
  estOutsideM: integer('est_outside_m').notNull().default(0),
  finalOutsideM: integer('final_outside_m'),
  surchargesTotal: integer('surcharges_total').notNull().default(0),
  priceBreakdown: jsonb('price_breakdown').$type<PriceBreakdown>(),
  noDriversAlertAt: ts('no_drivers_alert_at'),   // когда оператору отправлен сигнал «нет водителя»
}, (t) => ({
  statusIdx: index('orders_status_idx').on(t.status),
  clientIdx: index('orders_client_idx').on(t.clientId, t.createdAt),
  driverIdx: index('orders_driver_idx').on(t.driverId, t.createdAt),
  schedIdx: index('orders_sched_idx').on(t.scheduledAt),
}));

export const routePoints = pgTable('route_points', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  orderId: text('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  createdAt: createdAt(),
}, (t) => ({ orderIdx: index('route_order_idx').on(t.orderId) }));

export const orderOffers = pgTable('order_offers', {
  id: id(),
  orderId: text('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  driverId: text('driver_id').notNull().references(() => drivers.id, { onDelete: 'cascade' }),
  status: offerStatusEnum('status').notNull().default('SENT'),
  distanceM: integer('distance_m').notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: createdAt(),
}, (t) => ({
  orderIdx: index('offers_order_idx').on(t.orderId),
  driverIdx: index('offers_driver_idx').on(t.driverId, t.status),
}));

export const chatMessages = pgTable('chat_messages', {
  id: id(),
  orderId: text('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  senderId: text('sender_id').notNull().references(() => users.id),
  text: text('text').notNull(),
  createdAt: createdAt(),
}, (t) => ({ orderIdx: index('chat_order_idx').on(t.orderId, t.createdAt) }));

export const promoCodes = pgTable('promo_codes', {
  id: id(),
  code: text('code').notNull().unique(),
  type: promoTypeEnum('type').notNull(),
  value: integer('value').notNull(),
  maxDiscount: integer('max_discount'),
  minOrder: integer('min_order').notNull().default(0),
  usageLimit: integer('usage_limit'),
  perUserLimit: integer('per_user_limit').notNull().default(1),
  usedCount: integer('used_count').notNull().default(0),
  onlyNewUsers: boolean('only_new_users').notNull().default(false),
  validFrom: ts('valid_from').notNull().defaultNow(),
  validTo: ts('valid_to'),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const promoUsages = pgTable('promo_usages', {
  id: id(),
  promoId: text('promo_id').notNull().references(() => promoCodes.id),
  userId: text('user_id').notNull().references(() => users.id),
  orderId: text('order_id').notNull().unique(),
  amount: integer('amount').notNull(),
  createdAt: createdAt(),
}, (t) => ({ promoUserIdx: index('promo_user_idx').on(t.promoId, t.userId) }));

export const driverTransactions = pgTable('driver_transactions', {
  id: id(),
  driverId: text('driver_id').notNull().references(() => drivers.id, { onDelete: 'cascade' }),
  type: driverTxTypeEnum('type').notNull(),
  amount: integer('amount').notNull(), // + зачисление, - списание
  balanceAfter: integer('balance_after').notNull(),
  orderId: text('order_id'),
  comment: text('comment'),
  createdAt: createdAt(),
}, (t) => ({ driverIdx: index('dtx_driver_idx').on(t.driverId, t.createdAt) }));

export const bonusTransactions = pgTable('bonus_transactions', {
  id: id(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: bonusTxTypeEnum('type').notNull(),
  amount: integer('amount').notNull(),
  orderId: text('order_id'),
  comment: text('comment'),
  createdAt: createdAt(),
}, (t) => ({ userIdx: index('btx_user_idx').on(t.userId, t.createdAt) }));

export const payments = pgTable('payments', {
  id: id(),
  orderId: text('order_id').references(() => orders.id),
  topupId: text('topup_id'),
  provider: paymentMethodEnum('provider').notNull(),
  amount: integer('amount').notNull(),
  status: paymentStatusEnum('status').notNull().default('PENDING'),
  externalId: text('external_id').unique(), // click_trans_id / payme id
  state: integer('state').notNull().default(0), // состояние Payme: 1, 2, -1, -2
  reason: integer('reason'),
  performedAt: ts('performed_at'),
  cancelledAt: ts('cancelled_at'),
  createdAt: createdAt(),
  raw: jsonb('raw'),
}, (t) => ({ orderIdx: index('payments_order_idx').on(t.orderId) }));

export const savedAddresses = pgTable('saved_addresses', {
  id: id(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  address: text('address').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  createdAt: createdAt(),
});

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
});

export type Order = typeof orders.$inferSelect;
export type User = typeof users.$inferSelect;
export type Driver = typeof drivers.$inferSelect;
export type Tariff = typeof tariffs.$inferSelect;
export type Car = typeof cars.$inferSelect;

// ===================================================================== v2

/** Привязанные карты клиентов (токен Payme Subscribe API; номер карты на сервер не попадает). */
export const cards = pgTable('cards', {
  id: id(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').notNull(),
  masked: text('masked').notNull(), // 8600 **** **** 1234
  expire: text('expire'),
  isDefault: boolean('is_default').notNull().default(true),
  createdAt: createdAt(),
});

export const driverDocuments = pgTable('driver_documents', {
  id: id(),
  driverId: text('driver_id').notNull().references(() => drivers.id, { onDelete: 'cascade' }),
  type: docTypeEnum('type').notNull(),
  path: text('path').notNull(),
  status: reviewStatusEnum('status').notNull().default('PENDING'),
  comment: text('comment'),
  createdAt: createdAt(),
}, (t) => ({ drvTypeIdx: uniqueIndex('doc_driver_type_idx').on(t.driverId, t.type) }));

/** Пополнение баланса водителя картой (Click / Payme). */
export const topups = pgTable('topups', {
  id: id(),
  driverId: text('driver_id').notNull().references(() => drivers.id, { onDelete: 'cascade' }),
  amount: integer('amount').notNull(),
  provider: paymentMethodEnum('provider').notNull(),
  status: paymentStatusEnum('status').notNull().default('PENDING'),
  createdAt: createdAt(),
  paidAt: ts('paid_at'),
});

/** Вывод средств водителем на карту (из приложения или Telegram-бота). */
export const withdrawals = pgTable('withdrawals', {
  id: id(),
  number: serial('number').notNull().unique(),
  driverId: text('driver_id').notNull().references(() => drivers.id, { onDelete: 'cascade' }),
  amount: integer('amount').notNull(),
  cardMasked: text('card_masked').notNull(),
  cardEnc: text('card_enc').notNull(), // номер карты, зашифрованный AES-256-GCM
  status: withdrawalStatusEnum('status').notNull().default('PENDING'),
  source: text('source').notNull().default('APP'), // APP | TELEGRAM | ADMIN
  providerRef: text('provider_ref'),
  comment: text('comment'),
  processedById: text('processed_by_id'),
  createdAt: createdAt(),
  processedAt: ts('processed_at'),
}, (t) => ({ drvIdx: index('wd_driver_idx').on(t.driverId, t.createdAt) }));

export const favoriteDrivers = pgTable('favorite_drivers', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  driverId: text('driver_id').notNull().references(() => drivers.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, (t) => ({ pk: uniqueIndex('fav_pk').on(t.userId, t.driverId) }));

/** Обращения в поддержку, жалобы и чат диспетчер ↔ водитель. */
export const tickets = pgTable('tickets', {
  id: id(),
  number: serial('number').notNull().unique(),
  kind: ticketKindEnum('kind').notNull(),
  status: ticketStatusEnum('status').notNull().default('OPEN'),
  authorId: text('author_id').notNull().references(() => users.id),
  authorRole: roleEnum('author_role').notNull(),
  orderId: text('order_id'),
  subject: text('subject').notNull(),
  assigneeId: text('assignee_id'),
  unreadStaff: boolean('unread_staff').notNull().default(true),
  unreadUser: boolean('unread_user').notNull().default(false),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => ({ authorIdx: index('tickets_author_idx').on(t.authorId), statusIdx: index('tickets_status_idx').on(t.status) }));

export const ticketMessages = pgTable('ticket_messages', {
  id: id(),
  ticketId: text('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }),
  senderId: text('sender_id').notNull(),
  fromStaff: boolean('from_staff').notNull().default(false),
  text: text('text').notNull(),
  createdAt: createdAt(),
}, (t) => ({ ticketIdx: index('tmsg_ticket_idx').on(t.ticketId, t.createdAt) }));

export const broadcasts = pgTable('broadcasts', {
  id: id(),
  audience: text('audience').notNull(), // ONLINE_DRIVERS | ALL_DRIVERS | CLIENTS
  title: text('title').notNull(),
  text: text('text').notNull(),
  senderId: text('sender_id').notNull(),
  recipients: integer('recipients').notNull().default(0),
  createdAt: createdAt(),
});

export const incidents = pgTable('incidents', {
  id: id(),
  orderId: text('order_id').references(() => orders.id),
  userId: text('user_id').notNull().references(() => users.id),
  role: roleEnum('role').notNull(),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  status: text('status').notNull().default('OPEN'), // OPEN | RESOLVED
  comment: text('comment'),
  createdAt: createdAt(),
  resolvedAt: ts('resolved_at'),
});

/** Тарифные зоны: аэропорт, вокзал, межгород. Полигон — [[lat, lng], ...]. */
export const zones = pgTable('zones', {
  id: id(),
  name: text('name').notNull(),
  polygon: jsonb('polygon').$type<[number, number][]>().notNull(),
  pickupExtra: integer('pickup_extra').notNull().default(0),
  dropoffExtra: integer('dropoff_extra').notNull().default(0),
  multiplier: doublePrecision('multiplier').notNull().default(1),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

/** Журнал входящих звонков с АТС. */
export const calls = pgTable('calls', {
  id: id(),
  phone: text('phone').notNull(),
  userId: text('user_id'),
  operatorExt: text('operator_ext'),
  orderId: text('order_id'),
  createdAt: createdAt(),
}, (t) => ({ phoneIdx: index('calls_phone_idx').on(t.phone, t.createdAt) }));

/** Релизы мобильных приложений: APK для раздачи водителям/клиентам и ссылки на сторы. */
export const appReleases = pgTable('app_releases', {
  id: id(),
  app: text('app').notNull(),           // driver | client
  platform: text('platform').notNull(), // android | ios
  version: text('version').notNull(),   // 1.2.0
  build: integer('build').notNull(),    // versionCode / CFBundleVersion
  minBuild: integer('min_build').notNull().default(0), // ниже — принудительное обновление (исправления безопасности)
  changelog: text('changelog'),
  filePath: text('file_path'),          // APK на сервере
  storeUrl: text('store_url'),          // App Store / TestFlight / Google Play
  size: integer('size'),
  sha256: text('sha256'),
  publishedById: text('published_by_id'),
  telegramSentAt: ts('telegram_sent_at'),
  createdAt: createdAt(),
}, (t) => ({ appIdx: index('rel_app_idx').on(t.app, t.platform, t.build) }));

// ---------- Собственный SMS-шлюз: Android-телефоны с SIM-картой отправляют SMS по команде сервера
export const smsStatusEnum = pgEnum('sms_status', ['QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'FAILED', 'EXPIRED']);
export const smsKindEnum = pgEnum('sms_kind', ['OTP', 'NOTICE', 'TEST']);

export const smsGateways = pgTable('sms_gateways', {
  id: id(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull(),          // sha256 токена подключения; сам токен показывается один раз (QR)
  enabled: boolean('enabled').notNull().default(true),
  simSlot: integer('sim_slot'),                      // какую SIM использовать на двухсимочном телефоне (null — по умолчанию)
  perMinuteLimit: integer('per_minute_limit').notNull().default(20),
  // состояние, присланное телефоном
  lastSeenAt: ts('last_seen_at'),
  battery: integer('battery'),
  charging: boolean('charging'),
  signal: integer('signal'),                         // 0..4
  simOperator: text('sim_operator'),
  phoneModel: text('phone_model'),
  appVersion: text('app_version'),
  lastError: text('last_error'),
  createdAt: createdAt(),
});

export const smsMessages = pgTable('sms_messages', {
  id: id(),
  phone: text('phone').notNull(),
  text: text('text').notNull(),                      // для OTP после отправки код заменяется на ****
  kind: smsKindEnum('kind').notNull().default('NOTICE'),
  status: smsStatusEnum('status').notNull().default('QUEUED'),
  provider: text('provider'),                        // gateway | eskiz | console
  gatewayId: text('gateway_id').references(() => smsGateways.id, { onDelete: 'set null' }),
  attempts: integer('attempts').notNull().default(0),
  error: text('error'),
  expiresAt: ts('expires_at'),
  sentAt: ts('sent_at'),
  deliveredAt: ts('delivered_at'),
  createdAt: createdAt(),
}, (t) => ({ statusIdx: index('sms_status_idx').on(t.status, t.createdAt), gwIdx: index('sms_gw_idx').on(t.gatewayId, t.createdAt) }));

// ---------- Межгород (направления, рейсы по местам или вся машина) и городские линии с остановками
export const tripKindEnum = pgEnum('trip_kind', ['INTERCITY', 'LINE']);
export const tripStatusEnum = pgEnum('trip_status', ['SCHEDULED', 'BOARDING', 'ON_ROUTE', 'FINISHED', 'CANCELLED']);
export const bookingStatusEnum = pgEnum('booking_status', ['REQUESTED', 'BOOKED', 'BOARDED', 'DONE', 'CANCELLED', 'NO_SHOW']);

/** Межгородское направление «откуда → куда» с ценой за место и за всю машину (задаёт оператор). */
export const directions = pgTable('directions', {
  id: id(),
  fromCity: text('from_city').notNull(),
  toCity: text('to_city').notNull(),
  fromLat: doublePrecision('from_lat').notNull(), fromLng: doublePrecision('from_lng').notNull(),
  toLat: doublePrecision('to_lat').notNull(), toLng: doublePrecision('to_lng').notNull(),
  distanceKm: integer('distance_km').notNull(),
  durationMin: integer('duration_min').notNull(),
  seatPrice: integer('seat_price').notNull(),
  carPrice: integer('car_price').notNull(),          // вся машина (обычно ≈ места × цена со скидкой)
  frontSeatExtra: integer('front_seat_extra').notNull().default(0), // доплата за переднее место
  commissionPercent: doublePrecision('commission_percent').notNull().default(10),
  active: boolean('active').notNull().default(true),
  sort: integer('sort').notNull().default(0),
  createdAt: createdAt(),
});

/** Городская линия: номер, остановки по порядку, цена за место. */
export const lines = pgTable('lines', {
  id: id(),
  number: text('number').notNull(),
  name: text('name').notNull(),
  color: text('color').notNull().default('#2563eb'),
  stops: jsonb('stops').$type<{ name: string; lat: number; lng: number }[]>().notNull(),
  seatPrice: integer('seat_price').notNull(),
  commissionPercent: doublePrecision('commission_percent').notNull().default(10),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

/**
 * Рейс: межгород — выезд по направлению в заданное время; линия — проход машины по линии в одну сторону (forward).
 * Места: межгород — номера (1 — переднее), линия — количество с учётом участков (место освобождается на остановке выхода).
 */
export const trips = pgTable('trips', {
  id: id(),
  kind: tripKindEnum('kind').notNull(),
  directionId: text('direction_id').references(() => directions.id),
  lineId: text('line_id').references(() => lines.id),
  forward: boolean('forward').notNull().default(true), // линия: от первой остановки к последней
  driverId: text('driver_id').notNull().references(() => drivers.id),
  departAt: ts('depart_at').notNull(),
  seatsTotal: integer('seats_total').notNull(),
  wholeCarAllowed: boolean('whole_car_allowed').notNull().default(true),
  status: tripStatusEnum('status').notNull().default('SCHEDULED'),
  stopIdx: integer('stop_idx').notNull().default(0), // линия: последняя пройденная остановка (в порядке движения)
  comment: text('comment'),
  createdAt: createdAt(),
  startedAt: ts('started_at'),
  finishedAt: ts('finished_at'),
}, (t) => ({ dirIdx: index('trips_dir_idx').on(t.directionId, t.departAt), drvIdx: index('trips_drv_idx').on(t.driverId, t.status) }));

export const bookings = pgTable('bookings', {
  id: id(),
  number: serial('number'),
  kind: tripKindEnum('kind').notNull(),
  tripId: text('trip_id').references(() => trips.id), // null — заявка на межгород без рейса (ждёт водителя)
  directionId: text('direction_id').references(() => directions.id),
  lineId: text('line_id').references(() => lines.id),
  clientId: text('client_id').references(() => users.id), // null — пассажир без приложения (посадил водитель)
  seats: integer('seats').array().notNull().default([]), // межгород: номера мест
  seatCount: integer('seat_count').notNull(),
  wholeCar: boolean('whole_car').notNull().default(false),
  fromStop: integer('from_stop'), toStop: integer('to_stop'), // линия: индексы остановок в порядке движения
  pickupAddress: text('pickup_address'), pickupLat: doublePrecision('pickup_lat'), pickupLng: doublePrecision('pickup_lng'),
  dropoffAddress: text('dropoff_address'), dropoffLat: doublePrecision('dropoff_lat'), dropoffLng: doublePrecision('dropoff_lng'),
  wantedAt: ts('wanted_at'),                            // заявка без рейса: желаемое время выезда
  price: integer('price').notNull(),
  passengerName: text('passenger_name'),
  passengerPhone: text('passenger_phone'),
  comment: text('comment'),
  status: bookingStatusEnum('status').notNull().default('BOOKED'),
  cancelReason: text('cancel_reason'),
  createdAt: createdAt(),
  boardedAt: ts('boarded_at'),
  doneAt: ts('done_at'),
}, (t) => ({ tripIdx: index('bookings_trip_idx').on(t.tripId), clientIdx: index('bookings_client_idx').on(t.clientId, t.createdAt) }));

// ===================================================================== SuperTaxi 001
// Ценовые зоны (фиксированная цена внутри зоны), зона обслуживания, доплаты, справочник мест, журнал аудита.
// Полигоны — [[lat, lng], ...], как у существующей таблицы zones.

export const pricingZones = pgTable('pricing_zones', {
  id: id(),
  nameRu: text('name_ru').notNull(),
  nameUz: text('name_uz').notNull(),
  polygon: jsonb('polygon').$type<[number, number][]>().notNull(),
  priority: integer('priority').notNull().default(100), // меньше — выше; при пересечении зон выигрывает меньший
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

/** Тариф ценовой зоны по классу. pricingZoneId = null — тариф «Вне ценовых зон». Версии: новая закрывает старую. */
export const zoneTariffs = pgTable('zone_tariffs', {
  id: id(),
  pricingZoneId: text('pricing_zone_id').references(() => pricingZones.id, { onDelete: 'cascade' }),
  carClass: carClassEnum('car_class').notNull(),
  zoneFare: integer('zone_fare').notNull(),         // в зоне — цена поездки; вне зон — цена подачи
  outsidePerKm: integer('outside_per_km').notNull(), // в зоне — за км вне зоны; вне зон — за км всего маршрута
  nightCoef: doublePrecision('night_coef').notNull().default(1),
  activeFrom: ts('active_from').notNull().defaultNow(),
  activeTo: ts('active_to'),
  createdById: text('created_by_id'),
}, (t) => ({ zoneClassIdx: index('zt_zone_class_idx').on(t.pricingZoneId, t.carClass, t.activeTo) }));

export const serviceZones = pgTable('service_zones', {
  id: id(),
  name: text('name').notNull(),
  polygon: jsonb('polygon').$type<[number, number][]>().notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const surchargeTypes = pgTable('surcharge_types', {
  id: id(),
  code: text('code').notNull().unique(),
  nameRu: text('name_ru').notNull(),
  nameUz: text('name_uz').notNull(),
  active: boolean('active').notNull().default(true),
  sort: integer('sort').notNull().default(0),
});

export const zoneTariffSurcharges = pgTable('zone_tariff_surcharges', {
  zoneTariffId: text('zone_tariff_id').notNull().references(() => zoneTariffs.id, { onDelete: 'cascade' }),
  surchargeTypeId: text('surcharge_type_id').notNull().references(() => surchargeTypes.id, { onDelete: 'cascade' }),
  amount: integer('amount').notNull(),
}, (t) => ({ pk: uniqueIndex('zts_pk').on(t.zoneTariffId, t.surchargeTypeId) }));

/** Суммы доплат для тарифов по счётчику (режим METER). */
export const tariffSurcharges = pgTable('tariff_surcharges', {
  tariffId: text('tariff_id').notNull().references(() => tariffs.id, { onDelete: 'cascade' }),
  surchargeTypeId: text('surcharge_type_id').notNull().references(() => surchargeTypes.id, { onDelete: 'cascade' }),
  amount: integer('amount').notNull(),
}, (t) => ({ pk: uniqueIndex('ts_pk').on(t.tariffId, t.surchargeTypeId) }));

export const orderSurcharges = pgTable('order_surcharges', {
  id: id(),
  orderId: text('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  surchargeTypeId: text('surcharge_type_id').notNull().references(() => surchargeTypes.id),
  amount: integer('amount').notNull(),               // копия суммы из тарифа на момент добавления
  addedByUserId: text('added_by_user_id').notNull(),
  addedAt: ts('added_at').notNull().defaultNow(),
  removedByUserId: text('removed_by_user_id'),
  removedAt: ts('removed_at'),
  removeReason: text('remove_reason'),
}, (t) => ({ orderIdx: index('osur_order_idx').on(t.orderId) }));

/** Справочник популярных мест (ориентиры), поиск до Nominatim. */
export const places = pgTable('places', {
  id: id(),
  nameRu: text('name_ru').notNull(),
  nameUz: text('name_uz').notNull(),
  aliases: text('aliases').array().notNull().default([]),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  kind: text('kind'),
  active: boolean('active').notNull().default(true),
  createdById: text('created_by_id'),
  createdAt: createdAt(),
});

/** Журнал аудита действий персонала. Изменение и удаление записей запрещены триггером в БД. */
export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  actorUserId: text('actor_user_id'),
  actorRole: roleEnum('actor_role'),
  action: text('action').notNull(),
  entity: text('entity'),
  entityId: text('entity_id'),
  reason: text('reason'),
  before: jsonb('before'),
  after: jsonb('after'),
  ip: text('ip'),
  createdAt: createdAt(),
}, (t) => ({
  entityIdx: index('audit_entity_idx').on(t.entity, t.entityId, t.createdAt),
  actorIdx: index('audit_actor_idx').on(t.actorUserId, t.createdAt),
}));

/** «Рация» (003-driver-radio): голосовые сообщения. channel ALL — общий эфир; DRIVER — личный канал оператор ↔ водитель driverId. */
export const radioMessages = pgTable('radio_messages', {
  id: id(),
  channel: text('channel').notNull(), // 'ALL' | 'DRIVER'
  driverId: text('driver_id').references(() => drivers.id, { onDelete: 'cascade' }),
  fromUserId: text('from_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  fromRole: roleEnum('from_role').notNull(),
  durationMs: integer('duration_ms').notNull(),
  mime: text('mime').notNull(),
  path: text('path').notNull(),
  size: integer('size').notNull(),
  createdAt: createdAt(),
}, (t) => ({ chanIdx: index('radio_chan_idx').on(t.channel, t.driverId, t.createdAt) }));
