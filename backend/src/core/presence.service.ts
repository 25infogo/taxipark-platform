// Присутствие водителей: онлайн/офлайн, координаты (Redis GEO), учёт пробега в поездке.
//
// Ключи Redis:
//   drivers:geo                  GEO-набор водителей на линии (только со свежими координатами)
//   driver:state:<driverId>      HASH { busy: 0|1, classes: "ECONOMY,COMFORT", userId, offer, order, lastSeen,
//                                       break: <ms начала перерыва>|'', battery: 0..100 }
//   trip:<orderId>:last          последняя точка поездки "lat,lng,ts"
//   trip:<orderId>:dist          накопленный пробег, м
import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm';
import { DB, InjectDb, RedisService, SettingsService } from '../common/infra';
import { haversineM, isValidCoord } from '../common/geo';
import { cars, drivers, driverShifts, orders, routePoints, users } from '../db/schema';
import { LocationSink, RealtimeService } from './realtime';
import { licenseBlockReason } from '../common/license';

@Injectable()
export class PresenceService implements LocationSink {
  private log = new Logger('Presence');
  private lastDbWrite = new Map<string, number>();

  constructor(
    @InjectDb() private db: DB, private redis: RedisService, private rt: RealtimeService, private settings: SettingsService,
  ) {}

  async goOnline(driverId: string) {
    const [d] = await this.db.select().from(drivers).where(eq(drivers.id, driverId));
    const [car] = await this.db.select().from(cars).where(eq(cars.driverId, driverId));
    const s = await this.settings.get();
    if (!d) throw new ForbiddenException('Профиль водителя не найден');
    if (d.status !== 'APPROVED') throw new ForbiddenException(d.status === 'PENDING' ? 'Анкета на проверке' : 'Аккаунт заблокирован');
    if (!(d.services ?? ['TAXI']).includes('TAXI'))
      throw new ForbiddenException('Вы работаете на межгороде или линии — используйте приложение «SuperTaxi Маршрут»');
    if (!car || car.classes.length === 0) throw new ForbiddenException('Автомобиль не допущен ни к одному тарифу');
    if (s.requireDocs && d.docsStatus !== 'APPROVED') throw new ForbiddenException('Загрузите фото документов и дождитесь проверки');
    if (s.requireTaxiLicense) {
      const reason = licenseBlockReason(d);
      if (reason) throw new ForbiddenException(reason);
    }
    if (d.balance < s.minDriverBalance) throw new ForbiddenException(`Пополните баланс: минимум ${s.minDriverBalance} сум`);

    if (!d.online) {
      await this.db.update(drivers).set({ online: true }).where(eq(drivers.id, driverId));
      await this.db.insert(driverShifts).values({ driverId });
    }
    const [active] = await this.db.select({ id: orders.id }).from(orders).where(and(
      eq(orders.driverId, driverId), sql`${orders.status} in ('ASSIGNED','ARRIVED','IN_PROGRESS')`));
    await this.redis.hset(`driver:state:${driverId}`, {
      busy: active ? '1' : '0', classes: car.classes.join(','), userId: d.userId, order: active?.id ?? '', offer: '', next: '', break: '',
    });
    await this.ensureCallsign(driverId);
    await this.syncState(driverId);
    if (d.lastLat && d.lastLng) await this.redis.geoadd('drivers:geo', d.lastLng, d.lastLat, driverId);
    this.rt.toAdmins('driver:status', { driverId, online: true });
    return { online: true };
  }

  /** Перенос в Redis параметров, влияющих на распределение: приоритет, режим, фильтры, рейтинг. */
  async syncState(driverId: string) {
    const key = `driver:state:${driverId}`;
    if (!(await this.redis.exists(key))) return;
    const [d] = await this.db.select({ priority: drivers.priority, acceptMode: drivers.acceptMode, filters: drivers.filters,
      chain: drivers.chainEnabled, rating: users.rating }).from(drivers).innerJoin(users, eq(users.id, drivers.userId))
      .where(eq(drivers.id, driverId));
    if (!d) { await this.redis.del(key); await this.redis.zrem('drivers:geo', driverId); return; } // водитель удалён — убрать «призрака»
    const [car] = await this.db.select().from(cars).where(eq(cars.driverId, driverId));
    await this.redis.hset(key, {
      priority: String(d.priority), mode: d.acceptMode ?? '', filters: JSON.stringify(d.filters ?? {}),
      chain: d.chain ? '1' : '0', rating: String(d.rating), classes: car?.classes.join(',') ?? '',
    });
    const s = await this.settings.get();
    const mode = s.dispatchMode === 'ALL' ? 'ALL' : (d.acceptMode ?? s.dispatchMode);
    // водители, которые видят эфир, подписываются на его обновления
    if (mode === 'AUTO' || mode === 'ALL') this.rt.server?.in(`driver:${driverId}`).socketsLeave('air');
    else this.rt.server?.in(`driver:${driverId}`).socketsJoin('air');
  }

  async goOffline(driverId: string) {
    const st = await this.redis.hgetall(`driver:state:${driverId}`);
    if (st.order || st.next) throw new BadRequestException('Завершите текущий заказ перед уходом с линии');
    await this.db.update(drivers).set({ online: false }).where(eq(drivers.id, driverId));
    await this.db.update(driverShifts).set({ endedAt: new Date() })
      .where(and(eq(driverShifts.driverId, driverId), isNull(driverShifts.endedAt)));
    await this.redis.zrem('drivers:geo', driverId);
    await this.redis.del(`driver:state:${driverId}`);
    this.rt.toAdmins('driver:status', { driverId, online: false });
    return { online: false };
  }

  async updateLocation(driverId: string, p: { lat: number; lng: number; heading?: number; speed?: number; accuracy?: number; battery?: number }) {
    if (!p || !isValidCoord(p.lat, p.lng)) return;
    if (p.accuracy && p.accuracy > 100) return; // слишком неточная точка GPS
    const key = `driver:state:${driverId}`;
    const st = await this.redis.hgetall(key);
    const now = Date.now();
    if (st.classes) {
      // водитель на линии
      await this.redis.geoadd('drivers:geo', p.lng, p.lat, driverId);
      await this.redis.hset(key, { lastSeen: String(now), heading: String(p.heading ?? 0) });
      // заряд телефона водителя — для панели оператора (водитель с 5% скоро пропадёт со связи)
      const b = Number(p.battery);
      if (Number.isFinite(b) && b >= 0 && b <= 100) await this.redis.hset(key, { battery: String(Math.round(b)) });
    }
    // в БД пишем не чаще раза в 30 секунд — для истории и для восстановления после рестарта
    if (now - (this.lastDbWrite.get(driverId) ?? 0) > 30_000) {
      this.lastDbWrite.set(driverId, now);
      await this.db.update(drivers).set({ lastLat: p.lat, lastLng: p.lng, lastSeenAt: new Date() }).where(eq(drivers.id, driverId));
    }
    const payload = { driverId, lat: p.lat, lng: p.lng, heading: p.heading ?? 0, orderId: st.order || null };
    this.rt.toAdmins('driver:location', payload);
    if (st.order) {
      this.rt.toOrder(st.order, 'driver:location', payload);
      await this.trackTrip(st.order, p.lat, p.lng, now);
    }
  }

  /** Накопление пробега в статусе IN_PROGRESS с фильтрацией GPS-шума и «прыжков». */
  private async trackTrip(orderId: string, lat: number, lng: number, now: number) {
    const status = await this.redis.get(`trip:${orderId}:on`);
    if (!status) return;
    const lastRaw = await this.redis.get(`trip:${orderId}:last`);
    await this.redis.set(`trip:${orderId}:last`, `${lat},${lng},${now}`, 'EX', 86400);
    if (!lastRaw) return;
    const [plat, plng, pts] = lastRaw.split(',').map(Number);
    const d = haversineM(plat, plng, lat, lng);
    const dt = (now - pts) / 1000;
    const speedKmh = dt > 0 ? (d / dt) * 3.6 : 0;
    if (d < 5 || speedKmh > 180) return; // дрожание на месте или телепорт
    await this.redis.incrby(`trip:${orderId}:dist`, Math.round(d));
    // точку маршрута сохраняем, если сдвинулись хотя бы на 30 м
    if (d >= 30 || dt > 15) await this.db.insert(routePoints).values({ orderId, lat, lng });
  }

  async startTrip(orderId: string) {
    await this.redis.set(`trip:${orderId}:on`, '1', 'EX', 86400);
    await this.redis.set(`trip:${orderId}:dist`, '0', 'EX', 86400);
    await this.redis.del(`trip:${orderId}:last`);
  }

  async finishTrip(orderId: string): Promise<number> {
    const dist = Number((await this.redis.get(`trip:${orderId}:dist`)) ?? 0);
    await this.redis.del(`trip:${orderId}:on`, `trip:${orderId}:dist`, `trip:${orderId}:last`);
    return dist;
  }

  /**
   * Назначить водителю заказ или освободить его.
   * Если у водителя уже идёт поездка — новый заказ становится «следующим» (цепочка).
   * При освобождении следующий заказ становится текущим. Возвращает 'current' | 'next'.
   */
  async setBusy(driverId: string, orderId: string | null, finishedOrderId?: string): Promise<'current' | 'next' | null> {
    const key = `driver:state:${driverId}`;
    if (!(await this.redis.exists(key))) return null;
    const st = await this.redis.hgetall(key);
    if (orderId) {
      if (st.order && st.order !== orderId) {
        await this.redis.hset(key, { next: orderId, offer: '' });
        return 'next';
      }
      await this.redis.hset(key, { busy: '1', order: orderId, offer: '', break: '' });
      return 'current';
    }
    // освобождение: если отменён «следующий» — просто убираем его
    if (finishedOrderId && st.next === finishedOrderId) { await this.redis.hset(key, { next: '' }); return null; }
    if (st.next) {
      await this.redis.hset(key, { busy: '1', order: st.next, next: '', offer: '', tripTo: '' });
      return 'current';
    }
    await this.redis.hset(key, { busy: '0', order: '', offer: '', tripTo: '' });
    return null;
  }

  async seesAir(driverId: string) {
    const st = await this.redis.hgetall(`driver:state:${driverId}`);
    if (!st.classes) return false;
    const s = await this.settings.get();
    if (s.dispatchMode === 'ALL') return false;
    return (st.mode || s.dispatchMode) !== 'AUTO';
  }

  /** Точка высадки текущей поездки — нужна для подбора следующего заказа по цепочке. */
  async setTripTarget(driverId: string, lat: number | null, lng: number | null) {
    const key = `driver:state:${driverId}`;
    if (await this.redis.exists(key)) await this.redis.hset(key, { tripTo: lat !== null && lng !== null ? `${lat},${lng}` : '' });
  }

  /** Убираем из поиска водителей, которые давно не присылали координаты (потеря сети, убитое приложение). */
  async cleanupStale() {
    const s = await this.settings.get();
    const ids = await this.redis.zrange('drivers:geo', '0', '-1');
    for (const id of ids) {
      const last = Number(await this.redis.hget(`driver:state:${id}`, 'lastSeen'));
      if (!last || Date.now() - last > s.driverLocationStaleSec * 1000) await this.redis.zrem('drivers:geo', id);
    }
  }

  /** Перерыв: водитель остаётся на линии (видим на карте), но предложения и эфир ему не приходят. */
  async setBreak(driverId: string, on: boolean) {
    const key = `driver:state:${driverId}`;
    const st = await this.redis.hgetall(key);
    if (!st.classes) throw new BadRequestException('Выйдите на линию');
    if (on && (st.busy !== '0' || st.offer)) throw new BadRequestException('Перерыв — после завершения заказа');
    const since = on ? String(Date.now()) : '';
    await this.redis.hset(key, { break: since });
    this.rt.toAdmins('driver:status', { driverId, online: true, breakSince: on ? Number(since) : null });
    return { onBreak: on, breakSince: on ? Number(since) : null };
  }

  async breakSince(driverId: string) {
    const b = await this.redis.hget(`driver:state:${driverId}`, 'break');
    return b ? Number(b) : null;
  }

  /** Позывной ST-101, ST-102…: выдаётся один раз, оператор может заменить. */
  async ensureCallsign(driverId: string) {
    const [d] = await this.db.select({ callsign: drivers.callsign }).from(drivers).where(eq(drivers.id, driverId));
    if (!d || d.callsign) return d?.callsign ?? null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const rows = await this.db.select({ c: drivers.callsign }).from(drivers).where(like(drivers.callsign, 'ST-%'));
      const max = Math.max(100, ...rows.map((r) => Number(r.c!.slice(3))).filter(Number.isFinite));
      const callsign = `ST-${max + 1}`;
      try {
        await this.db.update(drivers).set({ callsign }).where(and(eq(drivers.id, driverId), isNull(drivers.callsign)));
        return callsign;
      } catch { /* позывной заняли параллельно — следующий номер */ }
    }
    return null;
  }

  /**
   * Водители на линии для панели оператора: координаты, статус заказа, перерыв, заряд телефона,
   * а для занятых — сколько осталось до клиента (ASSIGNED) или до точки назначения (IN_PROGRESS).
   */
  async onlineDrivers() {
    const ids = await this.redis.zrange('drivers:geo', '0', '-1');
    if (!ids.length) return [];
    const pos = await this.redis.geopos('drivers:geo', ...ids);
    const res = [];
    for (let i = 0; i < ids.length; i++) {
      const st = await this.redis.hgetall(`driver:state:${ids[i]}`);
      if (!pos[i]) continue;
      res.push({
        driverId: ids[i], lng: Number(pos[i]![0]), lat: Number(pos[i]![1]),
        busy: st.busy === '1', order: st.order || null, classes: (st.classes ?? '').split(',').filter(Boolean),
        heading: Number(st.heading ?? 0),
        breakSince: st.break ? Number(st.break) : null,
        battery: st.battery ? Number(st.battery) : null,
        orderNumber: null as number | null, orderStatus: null as string | null, remainM: null as number | null, etaMin: null as number | null,
      });
    }
    // позывной, имя и номер машины — чтобы оператор выбирал водителя по-человечески, а не по ID
    if (res.length) {
      const who = await this.db.select({ id: drivers.id, callsign: drivers.callsign, name: users.name, plate: cars.plate })
        .from(drivers).innerJoin(users, eq(users.id, drivers.userId)).leftJoin(cars, eq(cars.driverId, drivers.id))
        .where(inArray(drivers.id, res.map((r) => r.driverId)));
      const byDriver = new Map(who.map((w) => [w.id, w]));
      for (const r of res as any[]) {
        const w = byDriver.get(r.driverId);
        r.callsign = w?.callsign ?? null; r.name = w?.name ?? null; r.plate = w?.plate ?? null;
      }
    }
    const orderIds = res.map((r) => r.order).filter((x): x is string => !!x);
    if (orderIds.length) {
      const rows = await this.db.select({ id: orders.id, number: orders.number, status: orders.status, fromLat: orders.fromLat, fromLng: orders.fromLng,
        toLat: orders.toLat, toLng: orders.toLng }).from(orders).where(inArray(orders.id, orderIds));
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const r of res) {
        const o = r.order ? byId.get(r.order) : undefined;
        if (!o) continue;
        r.orderNumber = o.number;
        r.orderStatus = o.status;
        const target = o.status === 'IN_PROGRESS' ? (o.toLat != null && o.toLng != null ? [o.toLat, o.toLng] : null)
          : o.status === 'ASSIGNED' ? [o.fromLat, o.fromLng] : null;
        if (target) {
          // по прямой ×1.35 (как оценка маршрута без OSRM) и средняя городская скорость 25 км/ч
          r.remainM = Math.round(haversineM(r.lat, r.lng, target[0], target[1]) * 1.35);
          r.etaMin = Math.max(1, Math.ceil(r.remainM / (25000 / 60)));
        }
      }
    }
    return res;
  }
}
