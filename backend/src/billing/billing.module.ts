// Тарификация, сурдж (повышающий коэффициент), промокоды, бонусы клиента и баланс водителя.
import { BadRequestException, Body, Controller, Delete, Get, Global, Injectable, Logger, Module, Param, Post } from '@nestjs/common';
import { IsBoolean, IsNumber, IsOptional, IsString, ValidateNested, IsArray } from 'class-validator';
import { Type } from 'class-transformer';
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import { DB, InjectDb, RedisService, SettingsService } from '../common/infra';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { roadEstimate, haversineM } from '../common/geo';
import {
  bonusTransactions, drivers, driverTransactions, orders, promoCodes, promoUsages, tariffs, users, zones, cards,
  Tariff, Order,
} from '../db/schema';

export class PointDto {
  @IsString() address: string;
  @IsNumber() lat: number;
  @IsNumber() lng: number;
}
export class EstimateDto {
  @ValidateNested() @Type(() => PointDto) from: PointDto;
  @IsOptional() @ValidateNested() @Type(() => PointDto) to?: PointDto;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => PointDto) stops?: PointDto[];
  /** Маршрут, рассчитанный на устройстве через Yandex MapKit DrivingRouter */
  @IsOptional() @IsNumber() distanceM?: number;
  @IsOptional() @IsNumber() durationS?: number;
  @IsOptional() @IsString() promoCode?: string;
}

export type ZoneEffect = { extra: number; multiplier: number; names: string[] };
const NO_ZONE: ZoneEffect = { extra: 0, multiplier: 1, names: [] };

/** Точка внутри полигона (ray casting). Полигон — [[lat, lng], ...]. */
export function pointInPolygon(lat: number, lng: number, poly: [number, number][]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i]; const [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Округление цены до 100 сум вверх — привычный формат цен в UZS. */
const roundPrice = (v: number) => Math.ceil(v / 100) * 100;

@Injectable()
export class PricingService {
  constructor(@InjectDb() private db: DB, private redis: RedisService, private settings: SettingsService) {}

  activeTariffs() {
    return this.db.select().from(tariffs).where(eq(tariffs.active, true)).orderBy(asc(tariffs.sortOrder));
  }

  /** Итоговый маршрут: доверяем данным MapKit, если они правдоподобны, иначе — серверная оценка. */
  route(dto: EstimateDto) {
    const pts = [dto.from, ...(dto.stops ?? []), ...(dto.to ? [dto.to] : [])];
    const server = roadEstimate(pts);
    if (!dto.to) return { distanceM: 0, durationS: 0 }; // заказ «без точки назначения» — по счётчику
    let straight = 0;
    for (let i = 1; i < pts.length; i++) straight += haversineM(pts[i - 1].lat, pts[i - 1].lng, pts[i].lat, pts[i].lng);
    const plausible = dto.distanceM && dto.distanceM >= straight * 0.9 && dto.distanceM <= straight * 4 + 2000;
    return plausible
      ? { distanceM: Math.round(dto.distanceM!), durationS: Math.round(dto.durationS ?? server.durationS) }
      : server;
  }

  calc(t: Tariff, distanceM: number, durationS: number, surge = 1, zone: ZoneEffect = NO_ZONE) {
    const raw = t.baseFare + (distanceM / 1000) * t.perKm + (durationS / 60) * t.perMin;
    return roundPrice(Math.max(t.minFare, raw) * surge * zone.multiplier + zone.extra);
  }

  // ---------------------------------------------------------------- тарифные зоны
  private zonesCache: { at: number; list: (typeof zones.$inferSelect)[] } | null = null;
  async activeZones() {
    if (this.zonesCache && Date.now() - this.zonesCache.at < 30_000) return this.zonesCache.list;
    const list = await this.db.select().from(zones).where(eq(zones.active, true));
    this.zonesCache = { at: Date.now(), list };
    return list;
  }
  invalidateZones() { this.zonesCache = null; }

  /** Надбавки зон: подача из зоны (аэропорт) и/или высадка в зоне (межгород). Множитель — максимальный. */
  async zoneEffect(from: { lat: number; lng: number }, to?: { lat: number; lng: number } | null): Promise<ZoneEffect> {
    const eff: ZoneEffect = { extra: 0, multiplier: 1, names: [] };
    for (const z of await this.activeZones()) {
      const inFrom = pointInPolygon(from.lat, from.lng, z.polygon);
      const inTo = !!to && pointInPolygon(to.lat, to.lng, z.polygon);
      if (inFrom) eff.extra += z.pickupExtra;
      if (inTo) eff.extra += z.dropoffExtra;
      if (inFrom || inTo) { eff.multiplier = Math.max(eff.multiplier, z.multiplier); eff.names.push(z.name); }
    }
    return eff;
  }

  /**
   * Сурдж по зоне: соотношение заказов в поиске и свободных водителей в радиусе 3 км.
   * Ступени по 0.1, ограничение surgeMax. Фиксируется в заказе в момент оформления.
   */
  async surgeAt(lat: number, lng: number): Promise<number> {
    const s = await this.settings.get();
    if (!s.surgeEnabled) return 1;
    const demand = (await this.redis.geosearch('orders:geo:searching', 'FROMLONLAT', lng, lat, 'BYRADIUS', 3000, 'm')).length;
    const nearDrivers = (await this.redis.geosearch('drivers:geo', 'FROMLONLAT', lng, lat, 'BYRADIUS', 3000, 'm')) as string[];
    let free = 0;
    for (const id of nearDrivers) if ((await this.redis.hget(`driver:state:${id}`, 'busy')) === '0') free++;
    const ratio = (demand + 1) / Math.max(free, 1);
    if (ratio <= 1.2) return 1;
    const surge = Math.min(s.surgeMax, 1 + (ratio - 1.2) * 0.4);
    return Math.round(surge * 10) / 10;
  }

  async estimate(dto: EstimateDto, userId?: string) {
    const { distanceM, durationS } = this.route(dto);
    const surge = await this.surgeAt(dto.from.lat, dto.from.lng);
    const zone = await this.zoneEffect(dto.from, dto.to);
    const list = await this.activeTariffs();
    // время подачи: ближайший свободный водитель подходящего класса
    const eta = await this.etaByClass(dto.from.lat, dto.from.lng);
    return {
      distanceM, durationS, surge, zones: zone.names,
      tariffs: await Promise.all(list.map(async (t) => {
        const price = this.calc(t, distanceM, durationS, surge, zone);
        let discount = 0;
        if (dto.promoCode && userId) {
          discount = (await this.promo.check(dto.promoCode, userId, price).catch(() => null))?.discount ?? 0;
        }
        return {
          tariffId: t.id, carClass: t.carClass, name: t.name, description: t.description,
          price, priceWithDiscount: price - discount, discount,
          byMeter: !dto.to, // без точки Б — цена от минимальной, итог по счётчику
          etaMin: eta[t.carClass] ?? null,
        };
      })),
    };
  }

  promo!: PromoService; // устанавливается в BillingModule (избегаем циклической зависимости)

  private async etaByClass(lat: number, lng: number) {
    const res = (await this.redis.geosearch('drivers:geo', 'FROMLONLAT', lng, lat, 'BYRADIUS', 8000, 'm',
      'WITHDIST', 'ASC', 'COUNT', 30)) as [string, string][];
    const eta: Record<string, number> = {};
    for (const [id, dist] of res) {
      const st = await this.redis.hgetall(`driver:state:${id}`);
      if (st.busy !== '0') continue;
      for (const c of (st.classes ?? '').split(',')) {
        if (c && eta[c] === undefined) eta[c] = Math.max(2, Math.round((Number(dist) * 1.35) / 1000 / 25 * 60) + 1);
      }
    }
    return eta;
  }

  /** Финальная стоимость по факту поездки. */
  async final(order: Order, tariff: Tariff) {
    const s = await this.settings.get();
    let waitMin = 0;
    if (order.arrivedAt && order.startedAt) {
      const total = Math.ceil((order.startedAt.getTime() - order.arrivedAt.getTime()) / 60000);
      waitMin = Math.max(0, total - tariff.freeWaitMin);
    }
    const waitCost = waitMin * tariff.waitPerMin;
    const actualDuration = order.startedAt ? (Date.now() - order.startedAt.getTime()) / 1000 : 0;
    let tripPrice = order.estimatedPrice;
    const overrun = order.estDistanceM > 0 && order.actualDistanceM > order.estDistanceM * (1 + s.routeDeviationPercent / 100);
    if (!order.toLat || overrun) {
      // заказ по счётчику или серьёзное отклонение маршрута — пересчёт по факту, но не ниже оценки
      tripPrice = Math.max(order.estimatedPrice, this.calc(tariff, order.actualDistanceM, actualDuration, order.surge,
        { extra: order.zoneExtra, multiplier: order.zoneMultiplier, names: [] }));
    }
    return { finalPrice: roundPrice(tripPrice + waitCost), waitMin };
  }
}

@Injectable()
export class PromoService {
  constructor(@InjectDb() private db: DB) {}

  async check(code: string, userId: string, price: number) {
    const [p] = await this.db.select().from(promoCodes).where(eq(promoCodes.code, code.trim().toUpperCase()));
    const now = new Date();
    if (!p || !p.active || p.validFrom > now || (p.validTo && p.validTo < now)) throw new BadRequestException('Промокод недействителен');
    if (p.usageLimit !== null && p.usedCount >= p.usageLimit) throw new BadRequestException('Лимит промокода исчерпан');
    if (price < p.minOrder) throw new BadRequestException(`Промокод действует от ${p.minOrder} сум`);
    const [{ n }] = await this.db.select({ n: count() }).from(promoUsages)
      .where(and(eq(promoUsages.promoId, p.id), eq(promoUsages.userId, userId)));
    if (n >= p.perUserLimit) throw new BadRequestException('Вы уже использовали этот промокод');
    if (p.onlyNewUsers) {
      const [{ c }] = await this.db.select({ c: count() }).from(orders)
        .where(and(eq(orders.clientId, userId), eq(orders.status, 'COMPLETED')));
      if (c > 0) throw new BadRequestException('Промокод только для первой поездки');
    }
    let discount = p.type === 'PERCENT' ? Math.round((price * p.value) / 100) : p.value;
    if (p.maxDiscount) discount = Math.min(discount, p.maxDiscount);
    discount = Math.min(discount, price);
    return { promoId: p.id, code: p.code, discount };
  }

  async commit(tx: DB, promoId: string, userId: string, orderId: string, amount: number) {
    await tx.insert(promoUsages).values({ promoId, userId, orderId, amount }).onConflictDoNothing();
    await tx.update(promoCodes).set({ usedCount: sql`${promoCodes.usedCount} + 1` }).where(eq(promoCodes.id, promoId));
  }
}

/**
 * Привязанные карты — Payme Subscribe API.
 * Номер карты вводится в приложении и уходит напрямую в Payme (cards.create → cards.get_verify_code → cards.verify,
 * авторизация X-Auth: merchant_id). На сервер приходит только токен карты.
 * Сервер проверяет токен (cards.check) и списывает оплату: receipts.create + receipts.pay (X-Auth: merchant_id:key).
 * PAYME_SUBSCRIBE_MOCK=1 — эмуляция для разработки: токены вида mock_<last4> принимаются, mock_fail_* — отказ.
 */
@Injectable()
export class CardService {
  private log = new Logger('Cards');
  constructor(@InjectDb() private db: DB) {}
  private get mock() { return process.env.PAYME_SUBSCRIBE_MOCK === '1'; }
  private get url() { return process.env.PAYME_SUBSCRIBE_URL ?? 'https://checkout.paycom.uz/api'; }

  private async rpc(method: string, params: object) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Auth': `${process.env.PAYME_MERCHANT_ID}:${process.env.PAYME_KEY}` },
      body: JSON.stringify({ id: Date.now(), method, params }),
    });
    const j: any = await res.json();
    if (j.error) throw new BadRequestException(j.error.message?.ru ?? j.error.message ?? 'Ошибка Payme');
    return j.result;
  }

  async attach(userId: string, token: string) {
    let masked: string, expire: string | undefined;
    if (this.mock) {
      if (!token.startsWith('mock_')) throw new BadRequestException('Недействительный токен карты');
      masked = `8600 **** **** ${token.slice(-4)}`; expire = '12/29';
    } else {
      const r = await this.rpc('cards.check', { token });
      if (!r.card?.verify) throw new BadRequestException('Карта не подтверждена кодом из SMS');
      masked = r.card.number; expire = r.card.expire;
    }
    await this.db.update(cards).set({ isDefault: false }).where(eq(cards.userId, userId));
    const [c] = await this.db.insert(cards).values({ userId, token, masked, expire, isDefault: true }).returning();
    return { id: c.id, masked: c.masked, expire: c.expire, isDefault: c.isDefault };
  }

  list(userId: string) {
    return this.db.select({ id: cards.id, masked: cards.masked, expire: cards.expire, isDefault: cards.isDefault })
      .from(cards).where(eq(cards.userId, userId)).orderBy(desc(cards.createdAt));
  }

  async remove(userId: string, id: string) {
    const [c] = await this.db.delete(cards).where(and(eq(cards.id, id), eq(cards.userId, userId))).returning();
    if (c && !this.mock) await this.rpc('cards.remove', { token: c.token }).catch(() => null);
    return { ok: true };
  }

  async defaultCard(userId: string) {
    const [c] = await this.db.select().from(cards).where(and(eq(cards.userId, userId), eq(cards.isDefault, true)));
    return c ?? null;
  }

  /** Списание с привязанной карты. Возвращает id чека Payme или бросает ошибку. */
  async charge(userId: string, orderId: string, amount: number): Promise<string> {
    const card = await this.defaultCard(userId);
    if (!card) throw new BadRequestException('Нет привязанной карты');
    if (this.mock) {
      if (card.token.startsWith('mock_fail')) throw new BadRequestException('Недостаточно средств на карте');
      return `mock_receipt_${Date.now()}`;
    }
    const receipt = await this.rpc('receipts.create', { amount: amount * 100, account: { order_id: orderId } });
    const paid = await this.rpc('receipts.pay', { id: receipt.receipt._id, token: card.token });
    if (paid.receipt.state !== 4) throw new BadRequestException('Платёж не проведён');
    return receipt.receipt._id;
  }
}

@Injectable()
export class WalletService {
  constructor(@InjectDb() private db: DB) {}

  /** Атомарное движение по балансу водителя с записью в журнал. */
  async driverTx(tx: DB, driverId: string, type: (typeof driverTransactions.$inferInsert)['type'], amount: number,
    orderId?: string, comment?: string) {
    if (!amount) return;
    const [d] = await tx.update(drivers).set({ balance: sql`${drivers.balance} + ${amount}` })
      .where(eq(drivers.id, driverId)).returning({ balance: drivers.balance });
    await tx.insert(driverTransactions).values({ driverId, type, amount, balanceAfter: d.balance, orderId, comment });
    return d.balance;
  }

  async bonusTx(tx: DB, userId: string, type: (typeof bonusTransactions.$inferInsert)['type'], amount: number,
    orderId?: string, comment?: string) {
    if (!amount) return;
    const [u] = await tx.update(users).set({ bonusBalance: sql`${users.bonusBalance} + ${amount}` })
      .where(and(eq(users.id, userId), amount < 0 ? sql`${users.bonusBalance} >= ${-amount}` : sql`true`))
      .returning({ b: users.bonusBalance });
    if (!u) throw new BadRequestException('Недостаточно бонусов');
    await tx.insert(bonusTransactions).values({ userId, type, amount, orderId, comment });
    return u.b;
  }
}

class CardDto { @IsString() token: string; }

class PromoCheckDto {
  @IsString() code: string;
  @IsNumber() price: number;
}

@Controller()
class BillingController {
  constructor(private pricing: PricingService, private promo: PromoService, private cardsSvc: CardService, @InjectDb() private db: DB) {}

  @Get('cards') @Auth('CLIENT') cards(@CurrentUser() u: JwtUser) { return this.cardsSvc.list(u.sub); }
  @Post('cards') @Auth('CLIENT') attach(@CurrentUser() u: JwtUser, @Body() dto: CardDto) { return this.cardsSvc.attach(u.sub, dto.token); }
  @Delete('cards/:id') @Auth('CLIENT') removeCard(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.cardsSvc.remove(u.sub, id); }

  @Get('tariffs') tariffs() { return this.pricing.activeTariffs(); }

  @Post('orders/estimate') @Auth()
  estimate(@CurrentUser() u: JwtUser, @Body() dto: EstimateDto) { return this.pricing.estimate(dto, u.sub); }

  @Post('promo/check') @Auth('CLIENT')
  check(@CurrentUser() u: JwtUser, @Body() dto: PromoCheckDto) { return this.promo.check(dto.code, u.sub, dto.price); }

  @Get('bonus') @Auth('CLIENT')
  async bonus(@CurrentUser() u: JwtUser) {
    const [user] = await this.db.select({ balance: users.bonusBalance, referralCode: users.referralCode })
      .from(users).where(eq(users.id, u.sub));
    const history = await this.db.select().from(bonusTransactions).where(eq(bonusTransactions.userId, u.sub))
      .orderBy(desc(bonusTransactions.createdAt)).limit(50);
    return { ...user, history };
  }
}

@Global()
@Module({
  controllers: [BillingController],
  providers: [PricingService, PromoService, WalletService, CardService],
  exports: [PricingService, PromoService, WalletService, CardService],
})
export class BillingModule {
  constructor(pricing: PricingService, promo: PromoService) { pricing.promo = promo; }
}
