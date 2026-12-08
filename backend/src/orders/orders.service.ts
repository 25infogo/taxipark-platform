// Жизненный цикл заказа: создание, переходы статусов, расчёт итога, взаиморасчёты, оценки, чат.
//
//  SCHEDULED ──(время)──▶ SEARCHING ──accept──▶ ASSIGNED ──arrived──▶ ARRIVED ──start──▶ IN_PROGRESS ──complete──▶ COMPLETED
//       │                    │   └─(таймаут)─▶ NO_DRIVERS        │  ▲                    │
//       └────────────────────┴──────────── cancel ───────────────┴──┼────────────────────┘──▶ CANCELLED
//                                         отмена водителем ─────────┘ (возврат в SEARCHING)
import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, UnprocessableEntityException,
} from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, lte, sql, count, SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DB, InjectDb, RedisService, SettingsService } from '../common/infra';
import { haversineM } from '../common/geo';
import { PushService } from '../notifications/notifications';
import { CardService, PricingService, PromoService, WalletService, PointDto } from '../billing/billing.module';
import { randomBytes } from 'crypto';
import { DispatchService } from '../core/dispatch.service';
import { PresenceService } from '../core/presence.service';
import { OrderViewService } from '../core/order-view.service';
import { RealtimeService } from '../core/realtime';
import type { JwtUser } from '../common/auth';
import {
  cars, chatMessages, drivers, driverShifts, orders, promoCodes, tariffs, users, Order, PaymentMethod,
  payments as paymentsTable,
} from '../db/schema';

const driverUserH = alias(users, 'driver_user_h');

export interface CreateOrderInput {
  from: PointDto; to?: PointDto; stops?: PointDto[];
  distanceM?: number; durationS?: number;
  tariffId: string; paymentMethod: PaymentMethod;
  promoCode?: string; useBonus?: boolean; comment?: string; entrance?: string; scheduledAt?: string;
  passengerName?: string; passengerPhone?: string;
}

const ACTIVE = ['SEARCHING', 'ASSIGNED', 'ARRIVED', 'IN_PROGRESS'] as const;

@Injectable()
export class OrdersService {
  private log = new Logger('Orders');

  constructor(
    @InjectDb() private db: DB, private redis: RedisService, private settings: SettingsService,
    private pricing: PricingService, private promo: PromoService, private wallet: WalletService,
    private dispatch: DispatchService, private presence: PresenceService, private views: OrderViewService,
    private rt: RealtimeService, private push: PushService, private cardsSvc: CardService,
  ) {}

  // ------------------------------------------------------------------ клиент

  async create(clientId: string, dto: CreateOrderInput, createdById?: string) {
    const [client] = await this.db.select().from(users).where(eq(users.id, clientId));
    if (!client || client.blocked) throw new ForbiddenException('Аккаунт заблокирован');
    const scheduledAt = dto.scheduledAt ? new Date(dto.scheduledAt) : null;
    if (scheduledAt) {
      const diffMin = (scheduledAt.getTime() - Date.now()) / 60000;
      if (diffMin < 30) throw new BadRequestException('Предзаказ — не ранее чем через 30 минут');
      if (diffMin > 7 * 24 * 60) throw new BadRequestException('Предзаказ — не позднее чем через 7 дней');
    } else if (!createdById) {
      // клиент в приложении — один активный заказ; оператор может отправить по тому же номеру ещё машину
      const [{ n }] = await this.db.select({ n: count() }).from(orders)
        .where(and(eq(orders.clientId, clientId), inArray(orders.status, [...ACTIVE])));
      if (n > 0) throw new ConflictException('У вас уже есть активный заказ');
    }
    const [tariff] = await this.db.select().from(tariffs).where(and(eq(tariffs.id, dto.tariffId), eq(tariffs.active, true)));
    if (!tariff) throw new BadRequestException('Тариф недоступен');

    if (dto.paymentMethod === 'CARD' && !(await this.cardsSvc.defaultCard(clientId))) {
      throw new BadRequestException('Привяжите карту, чтобы оплачивать поездки автоматически');
    }
    await this.pricing.assertServiceZone(dto.from);
    const s = await this.settings.get();
    const route = await this.pricing.route(dto);
    const surge = scheduledAt ? 1 : await this.pricing.surgeAt(dto.from.lat, dto.from.lng);
    const zone = await this.pricing.zoneEffect(dto.from, dto.to);
    // SuperTaxi 001: режим ценовых зон — фиксированная цена зоны (+ км вне зоны); иначе счётчик v2
    let price: number;
    let zoneFields: Partial<typeof orders.$inferInsert> = { pricingMode: 'METER', priceBreakdown: { mode: 'METER' } };
    if (s.pricingMode === 'ZONE') {
      const q = await this.pricing.zoneQuote(tariff, dto.from, route, !!dto.to, surge, zone.extra);
      if (!q) throw new UnprocessableEntityException({ statusCode: 422, code: 'NO_TARIFF', message: 'Для этой точки подачи нет тарифа. Оператор уже знает' });
      price = q.price;
      zoneFields = { pricingMode: 'ZONE', pricingZoneId: q.pricingZoneId, zoneTariffId: q.zoneTariffId, estOutsideM: q.outsideM, priceBreakdown: q.breakdown };
    } else {
      price = this.pricing.calc(tariff, route.distanceM, route.durationS, surge, zone, s.priceRoundTo);
    }

    let promoId: string | null = null, discount = 0;
    if (dto.promoCode) {
      const p = await this.promo.check(dto.promoCode, clientId, price);
      promoId = p.promoId; discount = p.discount;
    }

    const [o] = await this.db.insert(orders).values({
      clientId, tariffId: tariff.id, status: scheduledAt ? 'SCHEDULED' : 'SEARCHING',
      fromAddress: dto.from.address, fromLat: dto.from.lat, fromLng: dto.from.lng,
      toAddress: dto.to?.address, toLat: dto.to?.lat, toLng: dto.to?.lng,
      stops: dto.stops ?? null, comment: dto.comment, entrance: dto.entrance,
      estDistanceM: route.distanceM, estDurationS: route.durationS, surge, estimatedPrice: price,
      discount, promoCodeId: promoId, useBonus: !!dto.useBonus,
      paymentMethod: dto.paymentMethod, paymentStatus: dto.paymentMethod === 'CASH' ? 'NOT_REQUIRED' : 'PENDING',
      scheduledAt, createdById,
      passengerName: dto.passengerName, passengerPhone: dto.passengerPhone,
      shareToken: randomBytes(9).toString('base64url'),
      zoneExtra: zone.extra, zoneMultiplier: zone.multiplier,
      ...zoneFields,
    }).returning();

    this.rt.joinOrder(clientId, o.id);
    if (!scheduledAt) await this.dispatch.startSearch(o.id);
    else await this.views.broadcast(o.id);
    return this.views.view(o.id);
  }

  async active(clientId: string) {
    const rows = await this.db.select({ id: orders.id }).from(orders)
      .where(and(eq(orders.clientId, clientId), inArray(orders.status, [...ACTIVE])))
      .orderBy(desc(orders.createdAt)).limit(1);
    return rows[0] ? this.views.view(rows[0].id) : null;
  }

  /**
   * «Мои поездки» клиента и «Заказы» водителя. Клиент видит водителя и машину (без телефона), водитель — имя
   * клиента (без телефона) и свой доход: цена − комиссия парка + чаевые. Водитель может выбрать период и статус.
   */
  async history(filter: { clientId?: string; driverId?: string }, limit = 30, offset = 0,
    opts: { from?: string; to?: string; status?: 'COMPLETED' | 'CANCELLED' } = {}) {
    const conds: SQL[] = [filter.clientId ? eq(orders.clientId, filter.clientId) : eq(orders.driverId, filter.driverId!)];
    if (opts.from) conds.push(gte(orders.createdAt, new Date(opts.from)));
    if (opts.to) conds.push(lte(orders.createdAt, new Date(opts.to)));
    if (opts.status) conds.push(eq(orders.status, opts.status));
    const base = {
      id: orders.id, number: orders.number, status: orders.status, fromAddress: orders.fromAddress,
      toAddress: orders.toAddress, finalPrice: orders.finalPrice, estimatedPrice: orders.estimatedPrice,
      toPay: orders.toPay, paymentMethod: orders.paymentMethod, paymentStatus: orders.paymentStatus,
      scheduledAt: orders.scheduledAt, createdAt: orders.createdAt, startedAt: orders.startedAt, completedAt: orders.completedAt,
      cancelledBy: orders.cancelledBy, tariff: tariffs.name, tips: orders.tips,
      distanceM: sql<number | null>`coalesce(${orders.actualDistanceM}, ${orders.estDistanceM})`,
    };
    const q = filter.clientId
      ? this.db.select({
        ...base, clientRating: orders.clientRating,
        driverName: driverUserH.name, car: sql<string | null>`nullif(concat_ws(' ', ${cars.color}, ${cars.brand}, ${cars.model}), '')`, plate: cars.plate,
      }).from(orders).innerJoin(tariffs, eq(tariffs.id, orders.tariffId))
        .leftJoin(drivers, eq(drivers.id, orders.driverId)).leftJoin(driverUserH, eq(driverUserH.id, drivers.userId))
        .leftJoin(cars, eq(cars.driverId, drivers.id))
      : this.db.select({
        ...base, commission: orders.commission, driverRating: orders.driverRating, clientName: users.name,
        earned: sql<number | null>`case when ${orders.status} = 'COMPLETED' then coalesce(${orders.finalPrice}, 0) - coalesce(${orders.commission}, 0) + coalesce(${orders.tips}, 0) end`,
      }).from(orders).innerJoin(tariffs, eq(tariffs.id, orders.tariffId)).innerJoin(users, eq(users.id, orders.clientId));
    return q.where(and(...conds)).orderBy(desc(orders.createdAt)).limit(Math.min(limit, 100)).offset(offset);
  }

  /** Итоги водителя за период: выполнено и отменено, выручка, комиссия, чаевые, чистый доход, наличные и безнал. */
  async driverSummary(driverId: string, from?: string, to?: string) {
    const conds: SQL[] = [eq(orders.driverId, driverId)];
    if (from) conds.push(gte(orders.createdAt, new Date(from)));
    if (to) conds.push(lte(orders.createdAt, new Date(to)));
    const done = sql`${orders.status} = 'COMPLETED'`;
    const [r] = await this.db.select({
      completed: sql<number>`count(*) filter (where ${done})::int`,
      cancelled: sql<number>`count(*) filter (where ${orders.status} = 'CANCELLED')::int`,
      gross: sql<number>`coalesce(sum(${orders.finalPrice}) filter (where ${done}), 0)::int`,
      commission: sql<number>`coalesce(sum(${orders.commission}) filter (where ${done}), 0)::int`,
      tips: sql<number>`coalesce(sum(${orders.tips}) filter (where ${done}), 0)::int`,
      cash: sql<number>`coalesce(sum(${orders.finalPrice}) filter (where ${done} and ${orders.paymentMethod} = 'CASH'), 0)::int`,
      distanceM: sql<number>`coalesce(sum(coalesce(${orders.actualDistanceM}, ${orders.estDistanceM})) filter (where ${done}), 0)::int`,
    }).from(orders).where(and(...conds));
    return { ...r, net: r.gross - r.commission + r.tips, cashless: r.gross - r.cash };
  }

  async getForUser(orderId: string, u: JwtUser) {
    const v = await this.views.view(orderId);
    if (!v) throw new NotFoundException('Заказ не найден');
    const isAdmin = u.role === 'ADMIN' || u.role === 'DISPATCHER';
    if (!isAdmin && v.clientId !== u.sub && v.driverId !== u.driverId) throw new ForbiddenException();
    if (isAdmin) return v;
    const pub: any = this.views.forParticipant(v);
    if (u.role === 'CLIENT') {
      // клиенту не нужны комиссия парка и служебные поля
      const { commission, createdById, noDriversAlertAt, airAt, chained, ...rest } = pub;
      return rest;
    }
    return pub;
  }

  async cancelByClient(clientId: string, orderId: string, reason?: string) {
    const [o] = await this.db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.clientId, clientId)));
    if (!o) throw new NotFoundException('Заказ не найден');
    if (!['SCHEDULED', 'SEARCHING', 'ASSIGNED', 'ARRIVED', 'NO_DRIVERS'].includes(o.status)) {
      throw new BadRequestException('Заказ нельзя отменить на этом этапе');
    }
    const s = await this.settings.get();
    const [tariff] = await this.db.select().from(tariffs).where(eq(tariffs.id, o.tariffId));
    // платная отмена: водитель уже на месте, либо едет дольше бесплатного окна.
    // Взимается только при оплате картой (наличными штраф собрать невозможно).
    const late = o.status === 'ARRIVED'
      || (o.status === 'ASSIGNED' && o.assignedAt && Date.now() - o.assignedAt.getTime() > s.clientFreeCancelSec * 1000);
    const fee = late && o.paymentMethod !== 'CASH' ? tariff.cancelFee : 0;
    return this.views.forParticipant(await this.cancel(o, 'CLIENT', reason, fee));
  }

  async cancel(o: Order, by: 'CLIENT' | 'DRIVER' | 'DISPATCHER' | 'SYSTEM', reason?: string, fee = 0) {
    const [updated] = await this.db.update(orders).set({
      status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: by, cancelReason: reason,
      finalPrice: fee || null, toPay: fee || null,
      paymentStatus: fee > 0 ? 'PENDING' : 'NOT_REQUIRED',
    }).where(and(eq(orders.id, o.id), eq(orders.status, o.status))).returning();
    if (!updated) throw new ConflictException('Статус заказа изменился, обновите экран');
    await this.dispatch.stop(o.id);
    if (o.driverId && o.status !== 'SCHEDULED') {
      await this.presence.setBusy(o.driverId, null, o.id);
      const [du] = await this.db.select({ fcm: users.fcmToken }).from(users)
        .innerJoin(drivers, eq(drivers.userId, users.id)).where(eq(drivers.id, o.driverId));
      if (by !== 'DRIVER') await this.push.send(du?.fcm, 'Заказ отменён', `Заказ №${o.number} отменён`, { type: 'order', orderId: o.id });
    }
    const v = await this.views.broadcast(o.id);
    this.rt.leaveOrder(o.id);
    return v;
  }

  async rateByClient(clientId: string, orderId: string, rating: number, review?: string, tips = 0) {
    const [o] = await this.db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.clientId, clientId)));
    if (!o || o.status !== 'COMPLETED') throw new BadRequestException('Оценить можно только завершённый заказ');
    if (o.clientRating) throw new BadRequestException('Заказ уже оценён');
    // чаевые добавляются к сумме оплаты картой, если она ещё не проведена
    const canTip = tips > 0 && o.paymentMethod !== 'CASH' && o.paymentStatus === 'PENDING';
    await this.db.update(orders).set({
      clientRating: rating, clientReview: review,
      ...(canTip ? { tips, toPay: (o.toPay ?? 0) + tips } : {}),
    }).where(eq(orders.id, orderId));
    if (o.driverId) {
      const [d] = await this.db.select({ userId: drivers.userId }).from(drivers).where(eq(drivers.id, o.driverId));
      await this.applyRating(d.userId, rating);
    }
    return this.views.forParticipant(await this.views.view(orderId));
  }

  private async applyRating(userId: string, rating: number) {
    await this.db.update(users).set({
      rating: sql`round(((${users.rating} * ${users.ratingCount} + ${rating}) / (${users.ratingCount} + 1))::numeric, 2)`,
      ratingCount: sql`${users.ratingCount} + 1`,
    }).where(eq(users.id, userId));
  }

  // ------------------------------------------------------------------ водитель

  private async driverOrder(driverId: string, orderId: string, statuses: string[]) {
    const [o] = await this.db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.driverId, driverId)));
    if (!o) throw new NotFoundException('Заказ не найден');
    if (!statuses.includes(o.status)) throw new BadRequestException(`Недопустимое действие в статусе ${o.status}`);
    return o;
  }

  /** Текущий заказ водителя и следующий (цепочка). */
  async driverActive(driverId: string, which: 'current' | 'next' = 'current') {
    const st = await this.redis.hgetall(`driver:state:${driverId}`);
    const fromState = which === 'current' ? st.order : st.next;
    if (fromState) return this.views.view(fromState);
    if (which === 'next') return null;
    // водитель не на линии (например, после рестарта приложения) — ищем в БД
    const rows = await this.db.select({ id: orders.id, status: orders.status, chained: orders.chained }).from(orders)
      .where(and(eq(orders.driverId, driverId), inArray(orders.status, ['ASSIGNED', 'ARRIVED', 'IN_PROGRESS'])));
    const rank = (r: { status: string; chained: boolean }) => (r.status === 'IN_PROGRESS' ? 0 : r.status === 'ARRIVED' ? 1 : r.chained ? 3 : 2);
    const o = rows.sort((a, b) => rank(a) - rank(b))[0];
    return o ? this.views.view(o.id) : null;
  }

  private async ensureCurrent(driverId: string, orderId: string) {
    const st = await this.redis.hgetall(`driver:state:${driverId}`);
    if (st.order && st.order !== orderId) throw new BadRequestException('Сначала завершите текущую поездку');
  }

  async arrived(driverId: string, orderId: string) {
    const o = await this.driverOrder(driverId, orderId, ['ASSIGNED']);
    await this.ensureCurrent(driverId, orderId);
    const pos = (await this.redis.geopos('drivers:geo', driverId))[0];
    if (pos) {
      const dist = haversineM(Number(pos[1]), Number(pos[0]), o.fromLat, o.fromLng);
      if (dist > 500) throw new BadRequestException(`До клиента ещё ${Math.round(dist)} м`);
    }
    await this.db.update(orders).set({ status: 'ARRIVED', arrivedAt: new Date() }).where(eq(orders.id, orderId));
    const [client] = await this.db.select().from(users).where(eq(users.id, o.clientId));
    await this.push.send(client?.fcmToken, 'Водитель на месте', 'Вас ожидает машина', { type: 'order', orderId });
    await this.dispatch.clientSms(orderId, 'ARRIVED');
    return this.views.broadcast(orderId);
  }

  async start(driverId: string, orderId: string) {
    const o = await this.driverOrder(driverId, orderId, ['ARRIVED']);
    await this.db.update(orders).set({ status: 'IN_PROGRESS', startedAt: new Date() }).where(eq(orders.id, orderId));
    await this.presence.startTrip(orderId);
    await this.presence.setTripTarget(driverId, o.toLat, o.toLng);
    return this.views.broadcast(orderId);
  }

  /** Завершение поездки и все взаиморасчёты — в одной транзакции. */
  async complete(driverId: string, orderId: string) {
    const o0 = await this.driverOrder(driverId, orderId, ['IN_PROGRESS']);
    const actualDistanceM = await this.presence.finishTrip(orderId);
    const o = { ...o0, actualDistanceM };
    const [tariff] = await this.db.select().from(tariffs).where(eq(tariffs.id, o.tariffId));
    const [driver] = await this.db.select().from(drivers).where(eq(drivers.id, driverId));
    const [client] = await this.db.select().from(users).where(eq(users.id, o.clientId));
    const s = await this.settings.get();
    const { finalPrice, waitMin, finalOutsideM, breakdown } = await this.pricing.final(o, tariff);

    // промокод пересчитывается от итоговой суммы
    let discount = 0;
    if (o.promoCodeId && o.discount > 0) {
      const [p] = await this.db.select().from(promoCodes).where(eq(promoCodes.id, o.promoCodeId));
      discount = p ? (await this.promo.check(p.code, o.clientId, finalPrice).catch(() => ({ discount: Math.min(o.discount, finalPrice) }))).discount : 0;
    }
    const bonusUsed = o.useBonus
      ? Math.max(0, Math.min(client.bonusBalance, Math.floor((finalPrice * s.maxBonusSpendPercent) / 100), finalPrice - discount))
      : 0;
    const toPay = finalPrice - discount - bonusUsed;
    const commissionPercent = driver.commissionPercent ?? tariff.commissionPercent;
    const commission = Math.round((finalPrice * commissionPercent) / 100);
    const paymentStatus = o.paymentMethod === 'CASH' ? 'NOT_REQUIRED' : (toPay === 0 ? 'PAID' : 'PENDING');

    await this.db.transaction(async (tx) => {
      const [done] = await tx.update(orders).set({
        status: 'COMPLETED', completedAt: new Date(), actualDistanceM, waitPaidMin: waitMin,
        finalPrice, discount, bonusUsed, toPay, commission, paymentStatus,
        ...(finalOutsideM !== undefined ? { finalOutsideM } : {}), ...(breakdown ? { priceBreakdown: breakdown } : {}),
      }).where(and(eq(orders.id, orderId), eq(orders.status, 'IN_PROGRESS'))).returning();
      if (!done) throw new ConflictException('Заказ уже завершён');
      const t = tx as unknown as DB;
      await this.wallet.driverTx(t, driverId, 'COMMISSION', -commission, orderId, `Комиссия ${commissionPercent}%`);
      // скидку и бонусы оплачивает парк — компенсируем водителю
      await this.wallet.driverTx(t, driverId, 'COMPENSATION', discount + bonusUsed, orderId, 'Промокод/бонусы клиента');
      if (bonusUsed) await this.wallet.bonusTx(t, o.clientId, 'SPEND', -bonusUsed, orderId, `Оплата заказа №${o.number}`);
      if (discount && o.promoCodeId) await this.promo.commit(t, o.promoCodeId, o.clientId, orderId, discount);
      const cashback = Math.floor((toPay * s.cashbackPercent) / 100);
      if (cashback) await this.wallet.bonusTx(t, o.clientId, 'CASHBACK', cashback, orderId, `Кэшбэк ${s.cashbackPercent}%`);
      await tx.update(drivers).set({ completedOrders: sql`${drivers.completedOrders} + 1` }).where(eq(drivers.id, driverId));

      // реферальная программа: бонус пригласившему после первой поездки друга
      if (client.referredById) {
        const [{ n }] = await tx.select({ n: count() }).from(orders)
          .where(and(eq(orders.clientId, o.clientId), eq(orders.status, 'COMPLETED')));
        if (n === 1) await this.wallet.bonusTx(t, client.referredById, 'REFERRAL', s.referralBonus, orderId, 'Друг совершил первую поездку');
      }
    });

    // следующий заказ по цепочке становится текущим
    const promoted = await this.presence.setBusy(driverId, null, orderId);
    if (promoted === 'current') {
      const next = await this.driverActive(driverId);
      if (next) this.rt.toDriver(driverId, 'order:update', next);
    }
    // автосписание с привязанной карты
    if (o.paymentMethod === 'CARD' && toPay > 0) await this.chargeCard(orderId, o.clientId, toPay);
    const v = await this.views.broadcast(orderId);
    this.rt.leaveOrder(orderId);
    await this.push.send(client.fcmToken, 'Поездка завершена',
      o.paymentMethod === 'CASH' ? `Оплатите водителю ${toPay} сум` : `Сумма поездки: ${toPay} сум`, { type: 'order', orderId });
    return this.views.forParticipant(v);
  }

  /** Списание с карты. При отказе клиент получит ссылку Click/Payme, водителю деньги зачислятся после оплаты. */
  async chargeCard(orderId: string, clientId: string, amount: number) {
    try {
      const receipt = await this.cardsSvc.charge(clientId, orderId, amount);
      await this.db.insert(paymentsTable).values({ orderId, provider: 'CARD', amount, status: 'PAID', externalId: `card:${receipt}`, performedAt: new Date() });
      await this.onPaid(orderId, amount);
      return true;
    } catch (e) {
      this.log.warn(`Автосписание по заказу ${orderId} не прошло: ${(e as Error).message}`);
      await this.db.insert(paymentsTable).values({ orderId, provider: 'CARD', amount, status: 'FAILED', raw: { error: (e as Error).message } });
      const [client] = await this.db.select().from(users).where(eq(users.id, clientId));
      await this.push.send(client?.fcmToken, 'Не удалось списать оплату', 'Оплатите поездку через Click или Payme', { type: 'order', orderId });
      return false;
    }
  }

  /** Отмена водителем: штраф к активности и повторный поиск без этого водителя. */
  async cancelByDriver(driverId: string, orderId: string, reason?: string) {
    const o = await this.driverOrder(driverId, orderId, ['ASSIGNED', 'ARRIVED']);
    await this.db.update(drivers).set({ declinedOffers: sql`${drivers.declinedOffers} + 1` }).where(eq(drivers.id, driverId));
    await this.presence.setBusy(driverId, null, orderId);
    this.log.warn(`Водитель ${driverId} отказался от заказа ${o.number}: ${reason ?? '—'}`);
    // вернуть заказ в поиск, если клиент ещё ждёт
    await this.dispatch.startSearch(orderId, driverId);
    return { ok: true };
  }

  async rateByDriver(driverId: string, orderId: string, rating: number) {
    const o = await this.driverOrder(driverId, orderId, ['COMPLETED']);
    if (o.driverRating) throw new BadRequestException('Уже оценено');
    await this.db.update(orders).set({ driverRating: rating }).where(eq(orders.id, orderId));
    await this.applyRating(o.clientId, rating);
    return { ok: true };
  }

  /** Подтверждение оплаты картой (вызывается из вебхуков Click/Payme). */
  async onPaid(orderId: string, amount: number) {
    const [o] = await this.db.update(orders).set({ paymentStatus: 'PAID' })
      .where(and(eq(orders.id, orderId), inArray(orders.paymentStatus, ['PENDING', 'FAILED']))).returning();
    if (!o || !o.driverId) return;
    await this.wallet.driverTx(this.db, o.driverId, o.status === 'CANCELLED' ? 'CANCEL_FEE' : 'CARD_INCOME', amount, orderId,
      o.status === 'CANCELLED' ? 'Плата за отмену клиентом' : 'Оплата картой');
    await this.views.broadcast(orderId);
  }

  async onPaymentCancelled(orderId: string, amount: number) {
    const [o] = await this.db.update(orders).set({ paymentStatus: 'REFUNDED' })
      .where(and(eq(orders.id, orderId), eq(orders.paymentStatus, 'PAID'))).returning();
    if (o?.driverId) await this.wallet.driverTx(this.db, o.driverId, 'ADJUSTMENT', -amount, orderId, 'Возврат оплаты картой');
  }

  // ------------------------------------------------------------------ предзаказы

  async availablePreorders(driverId: string) {
    const [car] = await this.db.select().from(cars).where(eq(cars.driverId, driverId));
    if (!car?.classes.length) return [];
    return this.db.select({
      id: orders.id, number: orders.number, scheduledAt: orders.scheduledAt, fromAddress: orders.fromAddress,
      toAddress: orders.toAddress, estimatedPrice: orders.estimatedPrice, estDistanceM: orders.estDistanceM,
      paymentMethod: orders.paymentMethod, tariff: tariffs.name, comment: orders.comment,
    }).from(orders).innerJoin(tariffs, eq(tariffs.id, orders.tariffId)).where(and(
      eq(orders.status, 'SCHEDULED'), isNull(orders.driverId), inArray(tariffs.carClass, car.classes),
      lte(orders.scheduledAt, new Date(Date.now() + 48 * 3600_000)),
    )).orderBy(orders.scheduledAt);
  }

  async takePreorder(driverId: string, orderId: string) {
    const [o] = await this.db.update(orders).set({ driverId })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'SCHEDULED'), isNull(orders.driverId))).returning();
    if (!o) throw new ConflictException('Предзаказ уже взят');
    return this.views.broadcast(orderId);
  }

  async releasePreorder(driverId: string, orderId: string) {
    const [o] = await this.db.update(orders).set({ driverId: null })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'SCHEDULED'), eq(orders.driverId, driverId))).returning();
    if (!o) throw new BadRequestException('Предзаказ не найден');
    return { ok: true };
  }

  /** Запускается планировщиком: активирует предзаказы, время которых подходит. */
  async activateDuePreorders() {
    const s = await this.settings.get();
    const due = await this.db.select().from(orders).where(and(
      eq(orders.status, 'SCHEDULED'), lte(orders.scheduledAt, new Date(Date.now() + s.preorderLeadMin * 60_000))));
    for (const o of due) {
      try {
        if (o.driverId) {
          const st = await this.redis.hgetall(`driver:state:${o.driverId}`);
          if (st.classes && st.busy === '0') {
            await this.dispatch.assign(o.id, o.driverId, ['SCHEDULED']);
            continue;
          }
          this.log.warn(`Водитель предзаказа №${o.number} недоступен — запускаем общий поиск`);
        }
        await this.dispatch.startSearch(o.id);
      } catch (e) {
        this.log.error(`Предзаказ ${o.id}: ${(e as Error).message}`);
      }
    }
  }

  // ------------------------------------------------------------------ чат

  async messages(orderId: string, u: JwtUser) {
    await this.getForUser(orderId, u);
    return this.db.select().from(chatMessages).where(eq(chatMessages.orderId, orderId)).orderBy(chatMessages.createdAt);
  }

  async sendMessage(orderId: string, u: JwtUser, text: string) {
    const o = await this.getForUser(orderId, u);
    if (!['ASSIGNED', 'ARRIVED', 'IN_PROGRESS'].includes(o.status)) throw new BadRequestException('Чат доступен только во время заказа');
    const [m] = await this.db.insert(chatMessages).values({ orderId, senderId: u.sub, text: text.slice(0, 1000) }).returning();
    this.rt.toOrder(orderId, 'chat:message', m);
    // push второй стороне
    const recipient = u.sub === o.clientId ? o.driver : o.client;
    if (recipient) {
      const recipientUserId = u.sub === o.clientId
        ? (await this.db.select({ id: drivers.userId }).from(drivers).where(eq(drivers.id, o.driverId!)))[0]?.id
        : o.clientId;
      const [ru] = await this.db.select({ fcm: users.fcmToken }).from(users).where(eq(users.id, recipientUserId!));
      await this.push.send(ru?.fcm, 'Новое сообщение', text.slice(0, 80), { type: 'chat', orderId });
    }
    return m;
  }

  // ------------------------------------------------------------------ статистика водителя

  async driverStats(driverId: string) {
    const since = new Date(); since.setHours(0, 0, 0, 0);
    const week = new Date(since.getTime() - 6 * 86400_000);
    const agg = (from: Date) => this.db.select({
      orders: sql<number>`count(*)::int`,
      gross: sql<number>`coalesce(sum(${orders.finalPrice}),0)::int`,
      commission: sql<number>`coalesce(sum(${orders.commission}),0)::int`,
      tips: sql<number>`coalesce(sum(${orders.tips}),0)::int`,
    }).from(orders).where(and(eq(orders.driverId, driverId), eq(orders.status, 'COMPLETED'), gte(orders.completedAt, from)));
    const [today] = await agg(since);
    const [last7] = await agg(week);
    const [{ minutes }] = await this.db.select({
      minutes: sql<number>`coalesce(sum(extract(epoch from (coalesce(${driverShifts.endedAt}, now()) - greatest(${driverShifts.startedAt}, ${since.toISOString()}::timestamptz))) / 60),0)::int`,
    }).from(driverShifts).where(and(eq(driverShifts.driverId, driverId),
      sql`coalesce(${driverShifts.endedAt}, now()) > ${since.toISOString()}::timestamptz`));
    const [d] = await this.db.select().from(drivers).where(eq(drivers.id, driverId));
    const totalOffers = d.acceptedOffers + d.declinedOffers;
    return {
      today: { ...today, net: today.gross - today.commission + today.tips, onlineMinutes: minutes },
      week: { ...last7, net: last7.gross - last7.commission + last7.tips },
      balance: d.balance,
      acceptanceRate: totalOffers ? Math.round((d.acceptedOffers / totalOffers) * 100) : 100,
      completedOrders: d.completedOrders,
    };
  }
}
