// Диспетчеризация: поиск водителя для заказа.
//
// Режимы приёма заказов (переключает оператор — для всего парка и отдельно для водителя):
//   AUTO   — система сама предлагает заказ лучшему водителю; водитель ожидает предложение.
//   AIR    — заказ сразу попадает в «эфир»; водитель сам выбирает и берёт заказ.
//   HYBRID — сначала предложения, а если заказ не разобран за airDelaySec — он появляется в эфире.
//   ALL    — «Всем сразу»: предложение мгновенно приходит всем свободным водителям на линии
//            (в радиусе broadcastRadiusM, 0 — без ограничения); заказ получает первый принявший,
//            у остальных предложение снимается. Режим парка ALL важнее персонального режима водителя.
//
// Ранжирование кандидатов (меньше — лучше):
//   score = расстояние × (1 − приоритет/100 × priorityWeight) × (1 + (5 − рейтинг) × 0.1) − бонус «избранный водитель»
// Кандидат проходит фильтры водителя (дальность подачи, мин. цена, оплата, тарифы, «Домой»).
// Водитель, заканчивающий поездку рядом с точкой подачи, может получить следующий заказ по цепочке.
//
// Таймеры держатся в памяти процесса, состояние — в PostgreSQL/Redis; при рестарте поиск
// восстанавливается. Для нескольких инстансов API таймеры выносятся в BullMQ.
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DB, InjectDb, RedisService, Settings, SettingsService } from '../common/infra';
import { haversineM } from '../common/geo';
import { PushService, SmsService } from '../notifications/notifications';
import { cars, drivers, favoriteDrivers, orderOffers, orders, tariffs, users, Order, DriverFilters } from '../db/schema';
import { RealtimeService } from './realtime';
import { PresenceService } from './presence.service';
import { OrderViewService } from './order-view.service';

export type DriverMode = 'AUTO' | 'AIR' | 'HYBRID' | 'ALL';

interface Candidate { id: string; dist: number; score: number; chain: boolean }

/** Проверка фильтров водителя для заказа. */
export function passesFilters(f: DriverFilters, o: Order, carClass: string, pickupDistM: number,
  driverPos?: { lat: number; lng: number }): boolean {
  if (f.maxPickupM && pickupDistM > f.maxPickupM) return false;
  if (f.minPrice && o.estimatedPrice < f.minPrice) return false;
  if (f.payments?.length) {
    const kind = o.paymentMethod === 'CASH' ? 'CASH' : 'CARD';
    if (!f.payments.includes(kind)) return false;
  }
  if (f.classes?.length && !f.classes.includes(carClass)) return false;
  if (f.home?.on) {
    // «Домой»: точка назначения должна приближать водителя к дому минимум на 30%
    if (o.toLat == null || o.toLng == null || !driverPos) return false;
    const now = haversineM(driverPos.lat, driverPos.lng, f.home.lat, f.home.lng);
    const after = haversineM(o.toLat, o.toLng, f.home.lat, f.home.lng);
    if (after > now * 0.7) return false;
  }
  return true;
}

@Injectable()
export class DispatchService implements OnModuleInit {
  private log = new Logger('Dispatch');
  private timers = new Map<string, NodeJS.Timeout>();

  constructor(
    @InjectDb() private db: DB, private redis: RedisService, private settings: SettingsService,
    private rt: RealtimeService, private presence: PresenceService, private views: OrderViewService,
    private push: PushService, private sms: SmsService,
  ) {}

  async onModuleInit() {
    const searching = await this.db.select({ id: orders.id }).from(orders).where(eq(orders.status, 'SEARCHING'));
    await this.db.update(orderOffers).set({ status: 'EXPIRED' }).where(eq(orderOffers.status, 'SENT'));
    for (const o of searching) this.schedule(o.id, 2000);
    if (searching.length) this.log.log(`Восстановлен поиск для ${searching.length} заказов`);
  }

  private schedule(orderId: string, ms: number) {
    clearTimeout(this.timers.get(orderId));
    this.timers.set(orderId, setTimeout(() => this.round(orderId).catch((e) => this.log.error(e.stack)), ms));
  }

  async effectiveMode(driverMode: string | undefined | null, s?: Settings): Promise<DriverMode> {
    const park = (s ?? (await this.settings.get())).dispatchMode;
    if (park === 'ALL') return 'ALL';
    return ((driverMode || park) as DriverMode);
  }

  async startSearch(orderId: string, excludeDriverId?: string) {
    const s = await this.settings.get();
    // AIR — в эфир сразу; AUTO/HYBRID — эфир для водителей в режиме HYBRID после задержки
    // (водители с персональным режимом AIR видят заказ в эфире сразу в любом случае).
    const airAt = new Date(Date.now() + (s.dispatchMode === 'AIR' ? 0 : s.airDelaySec * 1000));
    const [o] = await this.db.update(orders)
      .set({ status: 'SEARCHING', searchStartedAt: new Date(), driverId: null, assignedAt: null, arrivedAt: null, airAt, chained: false })
      .where(eq(orders.id, orderId)).returning();
    await this.redis.geoadd('orders:geo:searching', o.fromLng, o.fromLat, orderId);
    await this.redis.del(`order:${orderId}:tried`, `order:${orderId}:aired`);
    if (excludeDriverId) await this.redis.sadd(`order:${orderId}:tried`, excludeDriverId);
    await this.redis.expire(`order:${orderId}:tried`, 3600);
    await this.views.broadcast(orderId);
    this.rt.toAir('air:changed', { orderId, action: 'add' });
    await this.round(orderId);
  }

  /** Подбор и ранжирование кандидатов на предложение. */
  private async candidates(o: Order, carClass: string, radius: number, s: Settings, limit: number, count = 100): Promise<Candidate[]> {
    const near = (await this.redis.geosearch('drivers:geo', 'FROMLONLAT', o.fromLng, o.fromLat,
      'BYRADIUS', radius, 'm', 'ASC', 'COUNT', count, 'WITHDIST', 'WITHCOORD')) as [string, string, [string, string]][];
    const tried = new Set(await this.redis.smembers(`order:${o.id}:tried`));
    const favs = new Set((await this.db.select({ d: favoriteDrivers.driverId }).from(favoriteDrivers)
      .where(eq(favoriteDrivers.userId, o.clientId))).map((r) => r.d));
    const list: Candidate[] = [];
    for (const [driverId, distStr, [lngStr, latStr]] of near) {
      if (tried.has(driverId)) continue;
      const st = await this.redis.hgetall(`driver:state:${driverId}`);
      if (st.offer) continue;
      if (st.break) continue; // водитель на перерыве
      if (!(st.classes ?? '').split(',').includes(carClass)) continue;
      if (Date.now() - Number(st.lastSeen ?? 0) > s.driverLocationStaleSec * 1000) continue;
      const mode = await this.effectiveMode(st.mode, s);
      if (mode === 'AIR') continue; // водитель в режиме эфира предложений не получает
      const pos = { lat: Number(latStr), lng: Number(lngStr) };
      let dist = Math.round(Number(distStr));
      let chain = false;
      if (st.busy !== '0') {
        // цепочка: водитель заканчивает поездку недалеко от точки подачи и следующего заказа ещё нет
        if (st.chain !== '1' || st.next || !st.tripTo) continue;
        const [tLat, tLng] = st.tripTo.split(',').map(Number);
        const remaining = haversineM(pos.lat, pos.lng, tLat, tLng);
        const gap = haversineM(tLat, tLng, o.fromLat, o.fromLng);
        if (remaining > s.chainRemainingM || gap > s.chainRadiusM) continue;
        dist = Math.round(remaining + gap);
        chain = true;
      }
      let filters: DriverFilters = {};
      try { filters = JSON.parse(st.filters || '{}'); } catch { /* пустые фильтры */ }
      if (!passesFilters(filters, o, carClass, dist, pos)) continue;
      const priority = Math.max(0, Math.min(100, Number(st.priority ?? 0)));
      const rating = Number(st.rating ?? 5);
      let score = dist * (1 - (priority / 100) * s.priorityWeight) * (1 + Math.max(0, 5 - rating) * 0.1);
      if (favs.has(driverId)) score -= s.favoriteBoostM;
      if (chain) score += 300; // при равных условиях свободный водитель предпочтительнее
      list.push({ id: driverId, dist, score, chain });
    }
    return list.sort((a, b) => a.score - b.score).slice(0, limit);
  }

  /** Один раунд поиска. */
  async round(orderId: string) {
    const release = await this.redis.lock(`order:${orderId}`, 5000);
    if (!release) return this.schedule(orderId, 1000);
    try {
      const [o] = await this.db.select().from(orders).where(eq(orders.id, orderId));
      if (!o || o.status !== 'SEARCHING') return this.stop(orderId);
      const s = await this.settings.get();
      const elapsed = (Date.now() - (o.searchStartedAt ?? o.createdAt).getTime()) / 1000;

      // HYBRID: заказ, не разобранный за airDelaySec, анонсируется в эфире
      if (o.airAt && o.airAt.getTime() <= Date.now() && !(await this.redis.get(`order:${orderId}:aired`))) {
        await this.redis.set(`order:${orderId}:aired`, '1', 'EX', 3600);
        this.rt.toAir('air:changed', { orderId, action: 'add' });
      }

      // FR-012: при включённой автоотмене поиск идёт до неё (сигнал оператору и отмену делает NoDriversWatch);
      // после каждого круга maxSearchSec отказавшиеся водители снова получают предложение
      if (elapsed > s.maxSearchSec && s.noDriversAutoCancelSec > 0) {
        const cycle = String(Math.floor(elapsed / s.maxSearchSec));
        if ((await this.redis.getset(`order:${orderId}:cycle`, cycle)) !== cycle) await this.redis.del(`order:${orderId}:tried`);
        await this.redis.expire(`order:${orderId}:cycle`, 3600);
      } else if (elapsed > s.maxSearchSec) {
        const pending = await this.db.select({ id: orderOffers.id }).from(orderOffers)
          .where(and(eq(orderOffers.orderId, orderId), eq(orderOffers.status, 'SENT')));
        if (pending.length) return this.schedule(orderId, 3000);
        await this.db.update(orders).set({ status: 'NO_DRIVERS' }).where(eq(orders.id, orderId));
        await this.stop(orderId);
        const v = await this.views.broadcast(orderId);
        const [client] = await this.db.select().from(users).where(eq(users.id, o.clientId));
        await this.push.send(client?.fcmToken, 'Машина не найдена', 'Попробуйте ещё раз или выберите другой тариф', { orderId });
        return v;
      }

      const [{ active }] = await this.db.select({ active: sql<number>`count(*)::int` }).from(orderOffers)
        .where(and(eq(orderOffers.orderId, orderId), eq(orderOffers.status, 'SENT')));
      // «Всем сразу» не ждёт ответа уже отправленных — вышедшие на линию позже тоже получают предложение
      if (active > 0 && s.dispatchMode !== 'ALL') return this.schedule(orderId, 2000);

      const [tariff] = await this.db.select().from(tariffs).where(eq(tariffs.id, o.tariffId));
      const all = s.dispatchMode === 'ALL';
      const radiusIdx = Math.min(s.searchRadiiM.length - 1, Math.floor(elapsed / (s.maxSearchSec / s.searchRadiiM.length)));
      // «Всем сразу»: без поэтапного радиуса и без ограничения числа водителей
      const radius = all ? (s.broadcastRadiusM > 0 ? s.broadcastRadiusM : 500_000) : s.searchRadiiM[radiusIdx];

      // в режиме AIR для всего парка предложения получают только водители с персональным режимом AUTO/HYBRID
      const candidates = all
        ? await this.candidates(o, tariff.carClass, radius, s, 1000, 1000)
        : await this.candidates(o, tariff.carClass, radius, s, s.driversPerRound);
      if (!candidates.length) return this.schedule(orderId, s.dispatchMode === 'ALL' ? 2000 : 5000);

      const [client] = await this.db.select({ rating: users.rating }).from(users).where(eq(users.id, o.clientId));
      const expiresAt = new Date(Date.now() + s.offerTimeoutSec * 1000);
      for (const c of candidates) {
        const reserved = await this.redis.hsetnx(`driver:state:${c.id}:offerlock`, 'order', orderId);
        if (!reserved) continue;
        await this.redis.expire(`driver:state:${c.id}:offerlock`, s.offerTimeoutSec + 2);
        await this.redis.hset(`driver:state:${c.id}`, 'offer', orderId);
        await this.redis.sadd(`order:${orderId}:tried`, c.id);
        const [offer] = await this.db.insert(orderOffers)
          .values({ orderId, driverId: c.id, distanceM: c.dist, expiresAt }).returning();
        const payload = { offerId: offer.id, expiresAt, timeoutSec: s.offerTimeoutSec, chain: c.chain,
          order: this.views.offerView(o, tariff.name, client?.rating ?? 5, c.dist) };
        this.rt.toDriver(c.id, 'offer:new', payload);
        const [du] = await this.db.select({ fcm: users.fcmToken }).from(users)
          .innerJoin(drivers, eq(drivers.userId, users.id)).where(eq(drivers.id, c.id));
        await this.push.send(du?.fcm, c.chain ? 'Следующий заказ' : 'Новый заказ', `${o.fromAddress} · ${o.estimatedPrice} сум`,
          { type: 'offer', orderId, offerId: offer.id, channel: 'offers' });
        setTimeout(() => this.expire(offer.id).catch((e) => this.log.error(e.stack)), s.offerTimeoutSec * 1000);
      }
      this.schedule(orderId, s.dispatchMode === 'ALL' ? 3000 : (s.offerTimeoutSec + 1) * 1000);
    } finally {
      await release();
    }
  }

  // ------------------------------------------------------------------ эфир

  /** Заказы в эфире, доступные конкретному водителю (с учётом режима, класса, радиуса и фильтров). */
  async airFor(driverId: string) {
    const st = await this.redis.hgetall(`driver:state:${driverId}`);
    if (!st.classes) return { mode: null, orders: [] };
    if (st.break) return { mode: null, orders: [] };
    const s = await this.settings.get();
    const mode = await this.effectiveMode(st.mode, s);
    if (mode === 'AUTO' || mode === 'ALL') return { mode, orders: [] };
    const pos = (await this.redis.geopos('drivers:geo', driverId))[0];
    if (!pos) return { mode, orders: [] };
    const [lng, lat] = pos.map(Number);
    const ids = (await this.redis.geosearch('orders:geo:searching', 'FROMLONLAT', lng, lat, 'BYRADIUS', s.airRadiusM, 'm',
      'ASC', 'WITHDIST')) as [string, string][];
    if (!ids.length) return { mode, orders: [] };
    const dist = new Map(ids.map(([id, d]) => [id, Math.round(Number(d))]));
    const rows = await this.db.select({ o: orders, tariff: tariffs.name, carClass: tariffs.carClass, clientRating: users.rating })
      .from(orders).innerJoin(tariffs, eq(tariffs.id, orders.tariffId)).innerJoin(users, eq(users.id, orders.clientId))
      .where(and(inArray(orders.id, [...dist.keys()]), eq(orders.status, 'SEARCHING')));
    let filters: DriverFilters = {};
    try { filters = JSON.parse(st.filters || '{}'); } catch { /* */ }
    const classes = (st.classes ?? '').split(',');
    const now = Date.now();
    return {
      mode,
      orders: rows
        .filter((r) => classes.includes(r.carClass))
        .filter((r) => mode === 'AIR' || (r.o.airAt && r.o.airAt.getTime() <= now))
        .filter((r) => passesFilters(filters, r.o, r.carClass, dist.get(r.o.id)!, { lat, lng }))
        .map((r) => ({ ...this.views.offerView(r.o, r.tariff, r.clientRating, dist.get(r.o.id)!), waitingSec: Math.round((now - (r.o.searchStartedAt ?? r.o.createdAt).getTime()) / 1000) }))
        .sort((a, b) => a.pickupDistanceM - b.pickupDistanceM),
    };
  }

  /** Водитель берёт заказ из эфира. */
  async takeFromAir(driverId: string, orderId: string) {
    const st = await this.redis.hgetall(`driver:state:${driverId}`);
    if (!st.classes) throw new BadRequestException('Выйдите на линию');
    if (st.busy !== '0') throw new BadRequestException('Сначала завершите текущий заказ');
    const air = await this.airFor(driverId);
    if (!air.orders.some((o) => o.id === orderId)) throw new ConflictException('Заказ уже недоступен');
    const release = await this.redis.lock(`order:${orderId}`, 5000);
    if (!release) throw new ConflictException('Заказ берёт другой водитель');
    try {
      const v = await this.assign(orderId, driverId);
      await this.db.update(drivers).set({ acceptedOffers: sql`${drivers.acceptedOffers} + 1` }).where(eq(drivers.id, driverId));
      return v;
    } finally {
      await release();
    }
  }

  // ------------------------------------------------------------------ предложения

  private async clearDriverOffer(driverId: string) {
    await this.redis.del(`driver:state:${driverId}:offerlock`);
    if (await this.redis.exists(`driver:state:${driverId}`)) await this.redis.hset(`driver:state:${driverId}`, 'offer', '');
  }

  async expire(offerId: string) {
    const [offer] = await this.db.update(orderOffers).set({ status: 'EXPIRED' })
      .where(and(eq(orderOffers.id, offerId), eq(orderOffers.status, 'SENT'))).returning();
    if (!offer) return;
    await this.db.update(drivers).set({ declinedOffers: sql`${drivers.declinedOffers} + 1` }).where(eq(drivers.id, offer.driverId));
    await this.clearDriverOffer(offer.driverId);
    this.rt.toDriver(offer.driverId, 'offer:cancelled', { orderId: offer.orderId, reason: 'timeout' });
    this.schedule(offer.orderId, 300);
  }

  async decline(driverId: string, orderId: string) {
    const [offer] = await this.db.update(orderOffers).set({ status: 'DECLINED' })
      .where(and(eq(orderOffers.orderId, orderId), eq(orderOffers.driverId, driverId), eq(orderOffers.status, 'SENT')))
      .returning();
    if (!offer) throw new NotFoundException('Предложение уже неактуально');
    await this.db.update(drivers).set({ declinedOffers: sql`${drivers.declinedOffers} + 1` }).where(eq(drivers.id, driverId));
    await this.clearDriverOffer(driverId);
    this.schedule(orderId, 200);
    return { ok: true };
  }

  async accept(driverId: string, orderId: string) {
    const release = await this.redis.lock(`order:${orderId}`, 5000);
    if (!release) throw new ConflictException('Повторите попытку');
    try {
      const [offer] = await this.db.select().from(orderOffers).where(and(
        eq(orderOffers.orderId, orderId), eq(orderOffers.driverId, driverId), eq(orderOffers.status, 'SENT')));
      if (!offer || offer.expiresAt.getTime() < Date.now() - 2000) throw new BadRequestException('Время на принятие истекло');
      await this.db.update(orderOffers).set({ status: 'ACCEPTED' }).where(eq(orderOffers.id, offer.id));
      try {
        const v = await this.assign(orderId, driverId);
        await this.db.update(drivers).set({ acceptedOffers: sql`${drivers.acceptedOffers} + 1` }).where(eq(drivers.id, driverId));
        return v;
      } catch (e) {
        await this.db.update(orderOffers).set({ status: 'CANCELLED' }).where(eq(orderOffers.id, offer.id));
        await this.clearDriverOffer(driverId);
        throw e;
      }
    } finally {
      await release();
    }
  }

  /** Назначение водителя (из предложения, эфира, вручную диспетчером или для предзаказа). */
  async assign(orderId: string, driverId: string, fromStatuses: string[] = ['SEARCHING']) {
    const st = await this.redis.hgetall(`driver:state:${driverId}`);
    const chained = !!st.order && st.order !== orderId;
    if (chained && st.next) throw new ConflictException('У водителя уже есть следующий заказ');
    const [o] = await this.db.update(orders)
      .set({ status: 'ASSIGNED', driverId, assignedAt: new Date(), chained })
      .where(and(eq(orders.id, orderId), inArray(orders.status, fromStatuses as any)))
      .returning();
    if (!o) throw new ConflictException('Заказ уже взят другим водителем или отменён');
    await this.stop(orderId);
    await this.clearDriverOffer(driverId);
    await this.presence.setBusy(driverId, orderId);
    const [du] = await this.db.select({ userId: users.id, fcm: users.fcmToken }).from(users)
      .innerJoin(drivers, eq(drivers.userId, users.id)).where(eq(drivers.id, driverId));
    this.rt.joinOrder(o.clientId, orderId);
    if (du) this.rt.joinOrder(du.userId, orderId);
    const v = await this.views.broadcast(orderId);
    const carText = v?.driver ? `${v.driver.car?.color ?? ''} ${v.driver.car?.brand ?? ''} ${v.driver.car?.model ?? ''}, ${v.driver.car?.plate ?? ''}`.trim() : '';
    const [client] = await this.db.select().from(users).where(eq(users.id, o.clientId));
    await this.push.send(client?.fcmToken, 'Машина назначена', carText || 'Водитель едет к вам', { type: 'order', orderId });
    await this.clientSms(orderId, 'ASSIGNED', chained);
    return v;
  }

  /**
   * SMS клиенту о заказе (настройки «SMS клиенту, когда водитель взял заказ / на месте»).
   * Получатель — пассажир, если заказ оформлен для другого человека, иначе сам клиент; для пассажира добавляется ссылка отслеживания.
   * Шаблоны: {car} {plate} {eta} {driver} {driverPhone} {number} {link}.
   */
  async clientSms(orderId: string, event: 'ASSIGNED' | 'ARRIVED', chained = false) {
    try {
      const s = await this.settings.get();
      if (event === 'ASSIGNED' ? !s.smsOnAssign : !s.smsOnArrive) return;
      const [o] = await this.db.select().from(orders).where(eq(orders.id, orderId));
      if (!o?.driverId) return;
      const [client] = await this.db.select({ phone: users.phone }).from(users).where(eq(users.id, o.clientId));
      const to = o.passengerPhone || client?.phone;
      if (!to) return;
      const [d] = await this.db.select({ name: users.name, phone: users.phone, color: cars.color, brand: cars.brand, model: cars.model, plate: cars.plate })
        .from(drivers).innerJoin(users, eq(users.id, drivers.userId)).leftJoin(cars, eq(cars.driverId, drivers.id))
        .where(eq(drivers.id, o.driverId));
      if (!d) return;
      // время подачи: по прямой со средней городской скоростью 25 км/ч и поправкой на дороги ×1.3, минимум 2 мин
      let eta = '';
      const pos = (await this.redis.geopos('drivers:geo', o.driverId))[0];
      if (pos && !chained) eta = String(Math.max(2, Math.round((haversineM(Number(pos[1]), Number(pos[0]), o.fromLat, o.fromLng) * 1.3) / (25000 / 60))));
      const link = o.passengerPhone && o.shareToken ? `${(process.env.PUBLIC_URL ?? '').replace(/\/$/, '')}/t/${o.shareToken}` : '';
      const tpl = event === 'ASSIGNED' ? s.smsAssignText : s.smsArriveText;
      const text = tpl
        .replace('{car}', [d.color, d.brand, d.model].filter(Boolean).join(' '))
        .replace('{plate}', d.plate ?? '')
        .replace('{eta}', eta || '—')
        .replace('{driver}', (d.name ?? '').split(' ')[0])
        .replace('{driverPhone}', d.phone)
        .replace('{number}', String(o.number))
        .replace('{link}', link)
        .replace(/\s+([.,])/g, '$1').replace(/\s{2,}/g, ' ').trim();
      await this.sms.send(to, text, { kind: 'NOTICE', ttlSec: event === 'ASSIGNED' ? 900 : 600 });
    } catch (e) {
      this.log.warn(`SMS клиенту (${event}): ${(e as Error).message}`);
    }
  }

  /** Остановка поиска: отзыв всех активных предложений и снятие заказа из эфира. */
  async stop(orderId: string) {
    clearTimeout(this.timers.get(orderId));
    this.timers.delete(orderId);
    const removed = await this.redis.zrem('orders:geo:searching', orderId);
    if (removed) this.rt.toAir('air:changed', { orderId, action: 'remove' });
    const sent = await this.db.update(orderOffers).set({ status: 'CANCELLED' })
      .where(and(eq(orderOffers.orderId, orderId), eq(orderOffers.status, 'SENT'))).returning();
    for (const off of sent) {
      await this.clearDriverOffer(off.driverId);
      this.rt.toDriver(off.driverId, 'offer:cancelled', { orderId, reason: 'taken' });
    }
  }
}
