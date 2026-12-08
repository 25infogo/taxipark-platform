// API админ-панели и диспетчерской.
import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Injectable, Logger, Module, NotFoundException, Param, Patch, Post, Put, Query, Res,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Response } from 'express';
import ExcelJS from 'exceljs';
import { RealtimeService } from '../core/realtime';
import { Type } from 'class-transformer';
import {
  IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, Matches, Max, Min, MinLength, ValidateNested,
} from 'class-validator';
import * as bcrypt from 'bcryptjs';
import { and, desc, eq, gte, ilike, inArray, lte, ne, or, sql, SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb, SettingsService } from '../common/infra';
import { WalletService, PointDto, PricingService } from '../billing/billing.module';
import { PresenceService } from '../core/presence.service';
import { DispatchService } from '../core/dispatch.service';
import { OrdersModule } from '../orders/orders.module';
import { OrdersService } from '../orders/orders.service';
import { NoDriversWatch } from '../orders/no-drivers.service';
import { PushService } from '../notifications/notifications';
import { PricingZonesController, SurchargesAdminController } from './pricing-zones.controller';
import {
  bonusTransactions, cards, cars, carClassEnum, drivers, orders, promoCodes, tariffs, users, driverTransactions, CarClass, zones,
} from '../db/schema';

class OrdersQuery {
  @IsOptional() @IsString() status?: string; // через запятую
  @IsOptional() @IsString() search?: string; // номер заказа или телефон
  @IsOptional() @IsString() clientId?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @Type(() => Number) @IsInt() limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() offset?: number;
}
class DispatcherOrderDto {
  @Matches(/^\+998\d{9}$/) phone: string;
  @IsOptional() @IsIn(['CASH', 'CARD']) paymentMethod?: 'CASH' | 'CARD';
  @IsOptional() @IsString() entrance?: string;
  @IsOptional() @IsString() name?: string;
  @ValidateNested() @Type(() => PointDto) from: PointDto;
  @IsOptional() @ValidateNested() @Type(() => PointDto) to?: PointDto;
  @IsString() tariffId: string;
  @IsOptional() @IsString() comment?: string;
  @IsOptional() @IsISO8601() scheduledAt?: string;
}
class AssignDto { @IsString() driverId: string; }
// FR-021: действия оператора над заказами и людьми — только с причиной (пишется в журнал аудита)
class CancelDto { @IsString() @MinLength(3, { message: 'Укажите причину (не короче 3 символов)' }) reason: string; }
class DriverPatchDto {
  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'BLOCKED']) status?: 'PENDING' | 'APPROVED' | 'BLOCKED';
  @IsOptional() @IsString() reason?: string; // обязательно при блокировке
  @IsOptional() @IsInt() @Min(0) @Max(100) priority?: number;
  /** null — общий режим парка */
  @IsOptional() @IsIn(['AUTO', 'AIR', 'HYBRID', null]) acceptMode?: 'AUTO' | 'AIR' | 'HYBRID' | null;
  @IsOptional() @IsNumber() commissionPercent?: number | null;
  @IsOptional() @IsArray() @IsIn(carClassEnum.enumValues, { each: true }) classes?: CarClass[];
  /** услуги: TAXI — приложение водителя; INTERCITY, LINE — приложение «Маршрут» */
  @IsOptional() @IsArray() @IsIn(['TAXI', 'INTERCITY', 'LINE'], { each: true }) services?: string[];
  @IsOptional() @IsString() lineId?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(20) seats?: number;
  /** позывной: 2–10 символов, латиница, цифры, дефис (ST-101) */
  @IsOptional() @Matches(/^[A-Z0-9-]{2,10}$/i, { message: 'Позывной: 2–10 символов — латиница, цифры, дефис' }) callsign?: string;
}
class BalanceDto {
  @IsInt() amount: number;
  @IsIn(['TOPUP', 'PAYOUT', 'ADJUSTMENT']) type: 'TOPUP' | 'PAYOUT' | 'ADJUSTMENT';
  @IsOptional() @IsString() comment?: string;
}
class TariffDto {
  @IsOptional() @IsIn(carClassEnum.enumValues) carClass?: CarClass;
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsInt() @Min(0) baseFare?: number;
  @IsOptional() @IsInt() @Min(0) perKm?: number;
  @IsOptional() @IsInt() @Min(0) perMin?: number;
  @IsOptional() @IsInt() @Min(0) minFare?: number;
  @IsOptional() @IsInt() @Min(0) freeWaitMin?: number;
  @IsOptional() @IsInt() @Min(0) waitPerMin?: number;
  @IsOptional() @IsInt() @Min(0) cancelFee?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(50) commissionPercent?: number;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}
class PromoDto {
  @IsOptional() @IsString() code?: string;
  @IsOptional() @IsIn(['PERCENT', 'FIXED']) type?: 'PERCENT' | 'FIXED';
  @IsOptional() @IsInt() @Min(1) value?: number;
  @IsOptional() @IsInt() maxDiscount?: number | null;
  @IsOptional() @IsInt() minOrder?: number;
  @IsOptional() @IsInt() usageLimit?: number | null;
  @IsOptional() @IsInt() perUserLimit?: number;
  @IsOptional() @IsBoolean() onlyNewUsers?: boolean;
  @IsOptional() @IsISO8601() validTo?: string | null;
  @IsOptional() @IsBoolean() active?: boolean;
}
class StaffDto {
  @Matches(/^\+998\d{9}$/) phone: string;
  @IsString() name: string;
  @IsString() password: string;
  @IsIn(['ADMIN', 'DISPATCHER']) role: 'ADMIN' | 'DISPATCHER';
}
class BlockDto { @IsBoolean() blocked: boolean; @IsOptional() @IsString() reason?: string; }
class NoteDto { @IsOptional() @IsString() note?: string; }
class ModeDto { @IsIn(['AUTO', 'AIR', 'HYBRID', 'ALL']) mode: 'AUTO' | 'AIR' | 'HYBRID' | 'ALL'; }
class BonusDto { @IsInt() amount: number; @IsOptional() @IsString() comment?: string; }
class ZoneDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsArray() polygon?: [number, number][];
  @IsOptional() @IsInt() @Min(0) pickupExtra?: number;
  @IsOptional() @IsInt() @Min(0) dropoffExtra?: number;
  @IsOptional() @IsNumber() @Min(1) @Max(5) multiplier?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}

/** FR-025: баланс водителя должен совпадать с суммой его операций. Расхождение — сигнал в панель. */
@Injectable()
export class BalanceCheckService {
  private log = new Logger('BalanceCheck');
  constructor(@InjectDb() private db: DB, private rt: RealtimeService) {}

  async check(driverId?: string) {
    const rows = await this.db.select({
      driverId: drivers.id, balance: drivers.balance,
      // имена таблиц явно: внутри sql`` Drizzle может вывести колонку без таблицы, и подзапрос сравнит не то
      sum: sql<number>`coalesce((select sum(dt.amount) from driver_transactions dt where dt.driver_id = "drivers"."id"), 0)::int`,
    }).from(drivers).where(driverId ? eq(drivers.id, driverId) : undefined);
    return rows.map((r) => ({ ...r, sumOfTransactions: r.sum, diff: r.balance - r.sum, ok: r.balance === r.sum }));
  }

  @Cron('30 3 * * *')
  async daily() {
    const bad = (await this.check()).filter((r) => !r.ok);
    if (!bad.length) return;
    this.log.error(`Баланс не совпадает с операциями у ${bad.length} водителей`);
    this.rt.toAdmins('finance:alert', { type: 'balance_mismatch', drivers: bad.map((b) => ({ driverId: b.driverId, diff: b.diff })) });
  }
}

@Controller('admin')
@Auth('ADMIN', 'DISPATCHER')
class AdminController {
  constructor(
    @InjectDb() private db: DB, private orders: OrdersService, private dispatch: DispatchService, private noDrivers: NoDriversWatch,
    private presence: PresenceService, private wallet: WalletService, private settings: SettingsService,
    private pricing: PricingService, private rt: RealtimeService, private push: PushService,
    private balanceCheck: BalanceCheckService,
  ) {}

  /** Пересчитать режим/эфир всем водителям на линии (после смены настроек парка). */
  private async resyncDrivers() {
    for (const d of await this.presence.onlineDrivers()) await this.presence.syncState(d.driverId);
    this.rt.toAir('air:changed', { action: 'mode' });
    const s = await this.settings.get();
    this.rt.toAdmins('settings:update', { dispatchMode: s.dispatchMode });
    // водителям — актуальный режим, чтобы приложение показало/скрыло эфир
    this.rt.server?.emit('dispatch:mode', { mode: s.dispatchMode });
  }

  // ---------------------------------------------------------------- режим приёма заказов (переключатель оператора)

  @Get('dispatch-mode') async getMode() { const s = await this.settings.get(); return { mode: s.dispatchMode, airDelaySec: s.airDelaySec }; }

  @Put('dispatch-mode')
  async setMode(@Body() dto: ModeDto) {
    await this.settings.update({ dispatchMode: dto.mode });
    await this.resyncDrivers();
    return this.getMode();
  }

  // ---------------------------------------------------------------- дашборд и аналитика

  @Get('dashboard')
  async dashboard() {
    const since = new Date(); since.setHours(0, 0, 0, 0);
    const [today] = await this.db.select({
      total: sql<number>`count(*)::int`,
      completed: sql<number>`count(*) filter (where ${orders.status}='COMPLETED')::int`,
      cancelled: sql<number>`count(*) filter (where ${orders.status}='CANCELLED')::int`,
      noDrivers: sql<number>`count(*) filter (where ${orders.status}='NO_DRIVERS')::int`,
      revenue: sql<number>`coalesce(sum(${orders.finalPrice}) filter (where ${orders.status}='COMPLETED'),0)::int`,
      commission: sql<number>`coalesce(sum(${orders.commission}) filter (where ${orders.status}='COMPLETED'),0)::int`,
      avgCheck: sql<number>`coalesce(avg(${orders.finalPrice}) filter (where ${orders.status}='COMPLETED'),0)::int`,
    }).from(orders).where(gte(orders.createdAt, since));
    const [active] = await this.db.select({
      searching: sql<number>`count(*) filter (where ${orders.status}='SEARCHING')::int`,
      inWork: sql<number>`count(*) filter (where ${orders.status} in ('ASSIGNED','ARRIVED','IN_PROGRESS'))::int`,
      scheduled: sql<number>`count(*) filter (where ${orders.status}='SCHEDULED')::int`,
    }).from(orders);
    const online = await this.presence.onlineDrivers();
    const [pending] = await this.db.select({ n: sql<number>`count(*)::int` }).from(drivers).where(eq(drivers.status, 'PENDING'));
    // SuperTaxi/SUPERTAXI: показатели для сводки оператора
    const yesterday = new Date(since.getTime() - 86400_000);
    const [kpi] = await this.db.select({
      clients: sql<number>`count(distinct ${orders.clientId})::int`,
      inProgress: sql<number>`count(*) filter (where ${orders.status} in ('SEARCHING','ASSIGNED','ARRIVED','IN_PROGRESS','SCHEDULED'))::int`,
      avgPickupMin: sql<number>`coalesce(round(avg(extract(epoch from (${orders.arrivedAt} - ${orders.assignedAt})) / 60) filter (where ${orders.arrivedAt} is not null and ${orders.assignedAt} is not null)::numeric, 1), 0)::float`,
      avgTripKm: sql<number>`coalesce(round(avg(${orders.actualDistanceM}) filter (where ${orders.status}='COMPLETED' and ${orders.actualDistanceM} > 0)::numeric / 1000, 1), 0)::float`,
    }).from(orders).where(gte(orders.createdAt, since));
    const [prev] = await this.db.select({
      total: sql<number>`count(*)::int`, clients: sql<number>`count(distinct ${orders.clientId})::int`,
    }).from(orders).where(and(gte(orders.createdAt, yesterday), lte(orders.createdAt, new Date(Date.now() - 86400_000))));
    const [rating] = await this.db.select({ r: sql<number>`coalesce(round(avg(${orders.clientRating})::numeric, 1), 0)::float` })
      .from(orders).where(gte(orders.createdAt, new Date(Date.now() - 30 * 86400_000)));
    const [approved] = await this.db.select({ n: sql<number>`count(*)::int` }).from(drivers).where(eq(drivers.status, 'APPROVED'));
    const byHour = await this.db.select({ // часы по Ташкенту
      hour: sql<number>`extract(hour from ${orders.createdAt} at time zone 'Asia/Tashkent')::int`, orders: sql<number>`count(*)::int`,
    }).from(orders).where(gte(orders.createdAt, since)).groupBy(sql`1`).orderBy(sql`1`);
    return {
      today: { ...today, clients: kpi.clients, inProgress: kpi.inProgress, avgPickupMin: kpi.avgPickupMin, avgTripKm: kpi.avgTripKm },
      // рост к тому же времени вчера, %
      growth: {
        orders: prev.total ? Math.round(((today.total - prev.total) / prev.total) * 100) : null,
        clients: prev.clients ? Math.round(((kpi.clients - prev.clients) / prev.clients) * 100) : null,
      },
      rating30d: rating.r, byHour,
      active,
      drivers: { online: online.length, free: online.filter((d) => !d.busy).length, pendingApproval: pending.n, approved: approved.n },
    };
  }

  @Get('analytics')
  async analytics(@Query('from') from?: string, @Query('to') to?: string) {
    const f = from ? new Date(from) : new Date(Date.now() - 30 * 86400_000);
    const t = to ? new Date(to) : new Date();
    const daily = await this.db.select({
      day: sql<string>`to_char(date_trunc('day', ${orders.createdAt}), 'YYYY-MM-DD')`,
      orders: sql<number>`count(*)::int`,
      completed: sql<number>`count(*) filter (where ${orders.status}='COMPLETED')::int`,
      revenue: sql<number>`coalesce(sum(${orders.finalPrice}) filter (where ${orders.status}='COMPLETED'),0)::int`,
      commission: sql<number>`coalesce(sum(${orders.commission}) filter (where ${orders.status}='COMPLETED'),0)::int`,
      discounts: sql<number>`coalesce(sum(${orders.discount} + ${orders.bonusUsed}) filter (where ${orders.status}='COMPLETED'),0)::int`,
    }).from(orders).where(and(gte(orders.createdAt, f), lte(orders.createdAt, t)))
      .groupBy(sql`1`).orderBy(sql`1`);
    const byTariff = await this.db.select({
      tariff: tariffs.name, orders: sql<number>`count(*)::int`,
      revenue: sql<number>`coalesce(sum(${orders.finalPrice}),0)::int`,
    }).from(orders).innerJoin(tariffs, eq(tariffs.id, orders.tariffId))
      .where(and(eq(orders.status, 'COMPLETED'), gte(orders.createdAt, f), lte(orders.createdAt, t))).groupBy(tariffs.name);
    const byHour = await this.db.select({
      hour: sql<number>`extract(hour from ${orders.createdAt})::int`, orders: sql<number>`count(*)::int`,
    }).from(orders).where(and(gte(orders.createdAt, f), lte(orders.createdAt, t))).groupBy(sql`1`).orderBy(sql`1`);
    const topDrivers = await this.db.select({
      driverId: drivers.id, name: users.name, phone: users.phone, rating: users.rating,
      orders: sql<number>`count(*)::int`, revenue: sql<number>`coalesce(sum(${orders.finalPrice}),0)::int`,
    }).from(orders).innerJoin(drivers, eq(drivers.id, orders.driverId)).innerJoin(users, eq(users.id, drivers.userId))
      .where(and(eq(orders.status, 'COMPLETED'), gte(orders.createdAt, f), lte(orders.createdAt, t)))
      .groupBy(drivers.id, users.name, users.phone, users.rating).orderBy(desc(sql`count(*)`)).limit(10);
    return { daily, byTariff, byHour, topDrivers };
  }

  // ---------------------------------------------------------------- заказы

  @Get('orders')
  async listOrders(@Query() q: OrdersQuery) {
    const conds: SQL[] = [];
    if (q.status) conds.push(inArray(orders.status, q.status.split(',') as any));
    if (q.clientId) conds.push(eq(orders.clientId, q.clientId));
    if (q.from) conds.push(gte(orders.createdAt, new Date(q.from)));
    if (q.to) conds.push(lte(orders.createdAt, new Date(q.to)));
    const search = q.search?.trim();
    if (search) {
      // «+998 91 156-05-22», «911560522» и «#139» находят одно и то же; буквы — поиск по имени клиента
      const digits = search.replace(/\D/g, '');
      const n = Number(search.replace(/^#/, ''));
      conds.push(or(
        ilike(users.name, `%${search.replace(/[%_\\]/g, '')}%`),
        ...(digits.length >= 3 ? [ilike(users.phone, `%${digits}%`)] : []),
        ...(Number.isInteger(n) && n > 0 ? [eq(orders.number, n)] : []),
      )!);
    }
    const dUser = alias(users, 'driver_user');
    return this.db.select({
      id: orders.id, number: orders.number, status: orders.status, createdAt: orders.createdAt,
      scheduledAt: orders.scheduledAt, fromAddress: orders.fromAddress, toAddress: orders.toAddress,
      fromLat: orders.fromLat, fromLng: orders.fromLng, toLat: orders.toLat, toLng: orders.toLng,
      estimatedPrice: orders.estimatedPrice, finalPrice: orders.finalPrice, paymentMethod: orders.paymentMethod,
      paymentStatus: orders.paymentStatus, tariff: tariffs.name, clientPhone: users.phone, clientName: users.name,
      driverId: orders.driverId, surge: orders.surge, driverCallsign: drivers.callsign, driverName: dUser.name,
    }).from(orders).innerJoin(users, eq(users.id, orders.clientId)).innerJoin(tariffs, eq(tariffs.id, orders.tariffId))
      .leftJoin(drivers, eq(drivers.id, orders.driverId)).leftJoin(dUser, eq(dUser.id, drivers.userId))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(orders.createdAt)).limit(Math.min(q.limit ?? 50, 200)).offset(q.offset ?? 0);
  }

  @Get('orders/:id') order(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.orders.getForUser(id, u); }

  /** Заказ по телефону: диспетчер оформляет поездку за клиента (клиент создаётся, если его нет). */
  @Post('orders')
  async createOrder(@CurrentUser() u: JwtUser, @Body() dto: DispatcherOrderDto) {
    const name = dto.name?.trim() || null;
    let [client] = await this.db.select().from(users).where(eq(users.phone, dto.phone));
    if (!client) [client] = await this.db.insert(users).values({ phone: dto.phone, name }).returning();
    else if (name && client.role === 'CLIENT' && name !== client.name) {
      // оператор уточнил имя клиента — сохраняем (имя водителя или сотрудника с этим номером не трогаем)
      [client] = await this.db.update(users).set({ name }).where(eq(users.id, client.id)).returning();
    }
    if (client.blocked) throw new ForbiddenException('Клиент заблокирован — заказ не создан');
    return this.orders.create(client.id, {
      from: dto.from, to: dto.to, tariffId: dto.tariffId, paymentMethod: dto.paymentMethod ?? 'CASH', comment: dto.comment,
      scheduledAt: dto.scheduledAt, entrance: dto.entrance,
    }, u.sub);
  }

  @Post('orders/:id/assign')
  async assign(@Param('id') id: string, @Body() dto: AssignDto) {
    const [o] = await this.db.select().from(orders).where(eq(orders.id, id));
    if (!o) throw new NotFoundException();
    // заказ такси — только водителю такси
    const [d] = await this.db.select({ services: drivers.services }).from(drivers).where(eq(drivers.id, dto.driverId));
    if (!d) throw new NotFoundException('Водитель не найден');
    if (!(d.services ?? ['TAXI']).includes('TAXI'))
      throw new BadRequestException('Этот водитель не работает в такси (только межгород или линия) — выберите водителя такси');
    return this.dispatch.assign(id, dto.driverId, ['SEARCHING', 'NO_DRIVERS', 'SCHEDULED']);
  }

  @Post('orders/:id/research')
  async research(@Param('id') id: string) {
    const [o] = await this.db.select().from(orders).where(eq(orders.id, id));
    if (!o || !['NO_DRIVERS', 'SEARCHING'].includes(o.status)) throw new BadRequestException('Перезапуск поиска невозможен');
    await this.dispatch.startSearch(id);
    return { ok: true };
  }

  /** Снять водителя с заказа: заказ возвращается в поиск без этого водителя (FR-021). */
  @Post('orders/:id/unassign')
  async unassign(@Param('id') id: string, @Body() dto: CancelDto) {
    const [o] = await this.db.select().from(orders).where(eq(orders.id, id));
    if (!o || !o.driverId || !['ASSIGNED', 'ARRIVED'].includes(o.status)) {
      throw new BadRequestException('Снять водителя можно только до начала поездки');
    }
    await this.presence.setBusy(o.driverId, null, id);
    const [du] = await this.db.select({ fcm: users.fcmToken }).from(users)
      .innerJoin(drivers, eq(drivers.userId, users.id)).where(eq(drivers.id, o.driverId));
    await this.push.send(du?.fcm, 'Вас сняли с заказа', `Заказ №${o.number}: ${dto.reason}`, { type: 'order', orderId: id });
    // для водителя заказ закрыт (как отмена диспетчером), для клиента — снова поиск
    const view = await this.orders.getForUser(id, { sub: '', role: 'ADMIN' });
    this.rt.toDriver(o.driverId, 'order:update', { ...view, status: 'CANCELLED', cancelledBy: 'DISPATCHER', cancelReason: dto.reason, client: null });
    await this.dispatch.startSearch(id, o.driverId);
    return { ok: true };
  }

  @Post('orders/:id/cancel')
  async cancel(@Param('id') id: string, @Body() dto: CancelDto) {
    const [o] = await this.db.select().from(orders).where(eq(orders.id, id));
    if (!o || ['COMPLETED', 'CANCELLED'].includes(o.status)) throw new BadRequestException('Заказ уже закрыт');
    if (o.status === 'IN_PROGRESS') await this.presence.finishTrip(id);
    return this.orders.cancel(o, 'DISPATCHER', dto.reason);
  }

  // ---------------------------------------------------------------- водители

  @Get('drivers')
  async listDrivers(@Query('status') status?: string, @Query('search') search?: string) {
    const conds: SQL[] = [];
    if (status) conds.push(eq(drivers.status, status as any));
    if (search) conds.push(or(ilike(users.phone, `%${search}%`), ilike(users.name, `%${search}%`), ilike(cars.plate, `%${search}%`))!);
    return this.db.select({
      id: drivers.id, callsign: drivers.callsign, status: drivers.status, balance: drivers.balance, online: drivers.online,
      photoDocId: sql<string | null>`(select dd.id from driver_documents dd where dd.driver_id = "drivers"."id" and dd.type = 'SELFIE' limit 1)`,
      commissionPercent: drivers.commissionPercent, completedOrders: drivers.completedOrders,
      acceptedOffers: drivers.acceptedOffers, declinedOffers: drivers.declinedOffers, licenseNumber: drivers.licenseNumber,
      createdAt: drivers.createdAt, lastSeenAt: drivers.lastSeenAt, lastLat: drivers.lastLat, lastLng: drivers.lastLng,
      priority: drivers.priority, acceptMode: drivers.acceptMode, docsStatus: drivers.docsStatus,
      services: drivers.services, lineId: drivers.lineId, seats: cars.seats,
      taxiLicenseStatus: drivers.taxiLicenseStatus, taxiLicenseNumber: drivers.taxiLicenseNumber, taxiLicenseExpiresAt: drivers.taxiLicenseExpiresAt,
      telegramLinked: sql<boolean>`${drivers.telegramChatId} is not null`, filters: drivers.filters,
      appVersion: users.appVersion, appBuild: users.appBuild, appPlatform: users.appPlatform,
      name: users.name, phone: users.phone, rating: users.rating,
      car: { brand: cars.brand, model: cars.model, color: cars.color, plate: cars.plate, year: cars.year, classes: cars.classes },
    }).from(drivers).innerJoin(users, eq(users.id, drivers.userId)).leftJoin(cars, eq(cars.driverId, drivers.id))
      .where(conds.length ? and(...conds) : undefined).orderBy(desc(drivers.createdAt)).limit(500);
  }

  @Get('drivers/online') online() { return this.presence.onlineDrivers(); }

  /** FR-012: заказы, которые ждут машину дольше порога, — полоса сигнала в панели. */
  @Get('orders-waiting') ordersWaiting() { return this.noDrivers.waiting(); }

  /** Пополнения балансов водителей (картой Click/Payme и оператором) за период — раздел «Пополнения». */
  @Get('topups')
  async topups(@Query('from') from?: string, @Query('to') to?: string) {
    const f = from ? new Date(from) : new Date(Date.now() - 7 * 86400_000);
    const t = to ? new Date(to) : new Date();
    const rows = await this.db.select({
      id: driverTransactions.id, createdAt: driverTransactions.createdAt, amount: driverTransactions.amount,
      balanceAfter: driverTransactions.balanceAfter, comment: driverTransactions.comment, driverId: drivers.id,
      callsign: drivers.callsign, name: users.name, phone: users.phone,
    }).from(driverTransactions).innerJoin(drivers, eq(drivers.id, driverTransactions.driverId)).innerJoin(users, eq(users.id, drivers.userId))
      .where(and(eq(driverTransactions.type, 'TOPUP'), gte(driverTransactions.createdAt, f), lte(driverTransactions.createdAt, t)))
      .orderBy(desc(driverTransactions.createdAt)).limit(300);
    const byCard = rows.filter((r) => /картой/i.test(r.comment ?? ''));
    return {
      rows: rows.map((r) => ({ ...r, source: /картой/i.test(r.comment ?? '') ? 'CARD' : 'OPERATOR' })),
      total: rows.reduce((a, r) => a + r.amount, 0), count: rows.length,
      card: byCard.reduce((a, r) => a + r.amount, 0), operator: rows.reduce((a, r) => a + r.amount, 0) - byCard.reduce((a, r) => a + r.amount, 0),
    };
  }

  @Patch('drivers/:id')
  async patchDriver(@Param('id') id: string, @Body() dto: DriverPatchDto) {
    const { classes, seats, reason, ...all } = dto;
    if (dto.status === 'BLOCKED' && !(reason && reason.trim().length >= 3)) throw new BadRequestException('Укажите причину блокировки');
    // услуги и машина: линия — только 7+ мест (настройка lineMinSeats)
    if (dto.services?.includes('LINE') || seats) {
      const [cur] = await this.db.select({ services: drivers.services, seats: cars.seats }).from(drivers)
        .leftJoin(cars, eq(cars.driverId, drivers.id)).where(eq(drivers.id, id));
      const willLine = (dto.services ?? cur?.services ?? []).includes('LINE');
      const willSeats = seats ?? cur?.seats ?? 4;
      const min = Number((await this.settings.get()).lineMinSeats ?? 7);
      if (willLine && willSeats < min)
        throw new BadRequestException(`Городские линии — только для машин на ${min} пассажирских мест и больше, у этой машины ${willSeats}`);
    }
    // в DTO незаданные поля присутствуют со значением undefined — обновляем только переданные
    const rest = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
    if (typeof rest.callsign === 'string') {
      rest.callsign = rest.callsign.toUpperCase();
      const [taken] = await this.db.select({ id: drivers.id }).from(drivers).where(and(eq(drivers.callsign, rest.callsign), ne(drivers.id, id)));
      if (taken) throw new ConflictException(`Позывной ${rest.callsign} уже занят`);
    }
    if (Object.keys(rest).length) await this.db.update(drivers).set(rest).where(eq(drivers.id, id));
    if (dto.status === 'APPROVED') await this.presence.ensureCallsign(id);
    if (classes) await this.db.update(cars).set({ classes }).where(eq(cars.driverId, id));
    if (seats) await this.db.update(cars).set({ seats }).where(eq(cars.driverId, id));
    // водитель без услуги «Такси» не должен оставаться на линии такси
    if (dto.services && !dto.services.includes('TAXI')) await this.presence.goOffline(id).catch(() => null);
    if (dto.status === 'BLOCKED') await this.presence.goOffline(id).catch(() => null);
    await this.presence.syncState(id);
    return (await this.listDrivers()).find((d) => d.id === id);
  }

  @Post('drivers/:id/balance')
  async balance(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: BalanceDto) {
    if (dto.type !== 'TOPUP' && !(dto.comment && dto.comment.trim().length >= 3)) {
      throw new BadRequestException('Для корректировки и выплаты укажите причину в комментарии');
    }
    const amount = dto.type === 'PAYOUT' ? -Math.abs(dto.amount) : dto.type === 'TOPUP' ? Math.abs(dto.amount) : dto.amount;
    const balance = await this.wallet.driverTx(this.db, id, dto.type, amount, undefined, `${dto.comment ?? ''} (оператор ${u.sub})`.trim());
    return { balance };
  }

  @Get('drivers/:id/balance-check')
  async balanceCheckOne(@Param('id') id: string) {
    const [r] = await this.balanceCheck.check(id);
    if (!r) throw new NotFoundException('Водитель не найден');
    return { balance: r.balance, sumOfTransactions: r.sumOfTransactions, diff: r.diff, ok: r.ok };
  }

  @Get('drivers/:id/transactions')
  transactions(@Param('id') id: string) {
    return this.db.select().from(driverTransactions).where(eq(driverTransactions.driverId, id))
      .orderBy(desc(driverTransactions.createdAt)).limit(200);
  }

  // ---------------------------------------------------------------- клиенты

  @Get('clients')
  clients(@Query('search') search?: string, @Query('offset') offset?: string) {
    const conds: SQL[] = [eq(users.role, 'CLIENT')]; // водители, операторы и администраторы — не клиенты
    const q = search?.trim();
    if (q) {
      const digits = q.replace(/\D/g, '');
      conds.push(or(ilike(users.name, `%${q.replace(/[%_\\]/g, '')}%`), ...(digits.length >= 3 ? [ilike(users.phone, `%${digits}%`)] : []))!);
    }
    return this.db.select({
      id: users.id, phone: users.phone, name: users.name, rating: users.rating, bonusBalance: users.bonusBalance,
      blocked: users.blocked, blockReason: users.blockReason, createdAt: users.createdAt,
      // колонки внешней таблицы — с именем таблицы (см. taxi-license.ts): иначе считалось orders.client_id = orders.id → 0
      orders: sql<number>`(select count(*)::int from orders o where o.client_id = "users"."id")`,
      lastOrderAt: sql<string | null>`(select max(o.created_at) from orders o where o.client_id = "users"."id")`,
    }).from(users).where(and(...conds))
      .orderBy(desc(users.createdAt)).limit(200).offset(Math.max(0, Number(offset) || 0));
  }

  /** Заказ по телефону: кто звонит — имя, сколько поездок, активные заказы и его частые адреса (подсказки «Откуда/Куда»). */
  @Get('clients/lookup')
  async clientLookup(@Query('phone') phone = '') {
    if (!/^\+998\d{9}$/.test(phone)) throw new BadRequestException('Телефон в формате +998XXXXXXXXX');
    const [u] = await this.db.select({ id: users.id, name: users.name, role: users.role, blocked: users.blocked, rating: users.rating,
      blockReason: users.blockReason, operatorNote: users.operatorNote })
      .from(users).where(eq(users.phone, phone));
    if (!u) return { client: null, active: [], recent: [] };
    const [{ total }] = await this.db.select({ total: sql<number>`count(*)::int` }).from(orders).where(eq(orders.clientId, u.id));
    const active = await this.db.select({ id: orders.id, number: orders.number, status: orders.status, fromAddress: orders.fromAddress })
      .from(orders).where(and(eq(orders.clientId, u.id), inArray(orders.status, ['SEARCHING', 'ASSIGNED', 'ARRIVED', 'IN_PROGRESS', 'SCHEDULED']))).limit(5);
    const recent = (await this.db.execute(sql`
      select address, (array_agg(lat order by at desc))[1] as lat, (array_agg(lng order by at desc))[1] as lng, count(*)::int as n
      from (select from_address address, from_lat lat, from_lng lng, created_at at from orders where client_id = ${u.id}
            union all
            select to_address, to_lat, to_lng, created_at from orders where client_id = ${u.id} and to_address is not null and to_lat is not null) t
      group by address order by n desc, max(at) desc limit 6`)).rows;
    // «Карта» в заказе по телефону — автосписание с привязанной карты клиента, без карты сервер заказ не примет
    const [card] = await this.db.select({ masked: cards.masked }).from(cards).where(eq(cards.userId, u.id)).limit(1);
    return { client: { ...u, orders: total, card: card?.masked ?? null }, active, recent };
  }

  /** Начисление (или списание отрицательной суммой) бонусов клиенту оператором. */
  @Post('clients/:id/bonus')
  async bonus(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: BonusDto) {
    if (!dto.amount) throw new BadRequestException('Укажите сумму');
    const balance = await this.wallet.bonusTx(this.db, id, 'ADMIN', dto.amount, undefined, dto.comment ?? `Оператор ${u.sub.slice(0, 8)}`);
    const [c] = await this.db.select({ fcm: users.fcmToken }).from(users).where(eq(users.id, id));
    if (dto.amount > 0) this.rt.toUser(id, 'bonus:update', { balance });
    return { balance };
  }

  @Patch('clients/:id') @Auth('ADMIN')
  async blockClient(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: BlockDto) {
    if (dto.blocked && !(dto.reason && dto.reason.trim().length >= 3)) throw new BadRequestException('Укажите причину блокировки');
    const [row] = await this.db.update(users).set(dto.blocked
      ? { blocked: true, blockReason: dto.reason!.trim(), blockedAt: new Date(), blockedById: u.sub }
      : { blocked: false, blockReason: null, blockedAt: null, blockedById: null })
      .where(and(eq(users.id, id), eq(users.role, 'CLIENT'))).returning({ id: users.id });
    if (!row) throw new NotFoundException('Клиент не найден');
    return { ok: true };
  }

  /** Заметка операторов о клиенте — видна в карточке клиента и в форме заказа по телефону. */
  @Patch('clients/:id/note')
  async clientNote(@Param('id') id: string, @Body() dto: NoteDto) {
    const note = dto.note?.trim().slice(0, 500) || null;
    const [row] = await this.db.update(users).set({ operatorNote: note }).where(and(eq(users.id, id), eq(users.role, 'CLIENT'))).returning({ id: users.id });
    if (!row) throw new NotFoundException('Клиент не найден');
    return { ok: true, note };
  }

  /** Карточка клиента: профиль, блокировка, статистика поездок, частые адреса, последние заказы, бонусы, карты. */
  @Get('clients/:id')
  async clientCard(@Param('id') id: string) {
    const [u] = await this.db.select({
      id: users.id, phone: users.phone, name: users.name, rating: users.rating, ratingCount: users.ratingCount,
      bonusBalance: users.bonusBalance, blocked: users.blocked, blockReason: users.blockReason, blockedAt: users.blockedAt,
      blockedBy: sql<string | null>`(select b.name from users b where b.id = "users"."blocked_by_id")`,
      operatorNote: users.operatorNote, language: users.language, createdAt: users.createdAt,
      appVersion: users.appVersion, appPlatform: users.appPlatform, telegram: sql<boolean>`"users"."telegram_id" is not null`,
    }).from(users).where(and(eq(users.id, id), eq(users.role, 'CLIENT')));
    if (!u) throw new NotFoundException('Клиент не найден');
    const [stats] = (await this.db.execute(sql`
      select count(*)::int as total,
        count(*) filter (where status = 'COMPLETED')::int as completed,
        count(*) filter (where status = 'CANCELLED' and cancelled_by = 'CLIENT')::int as "cancelledByClient",
        count(*) filter (where status = 'CANCELLED' and cancelled_by is distinct from 'CLIENT')::int as "cancelledOther",
        count(*) filter (where status in ('SEARCHING','ASSIGNED','ARRIVED','IN_PROGRESS','SCHEDULED'))::int as active,
        coalesce(sum(final_price) filter (where status = 'COMPLETED'), 0)::int as spent,
        coalesce(round(avg(final_price) filter (where status = 'COMPLETED')), 0)::int as "avgCheck",
        count(*) filter (where created_by_id is not null)::int as "byOperator",
        min(created_at) as "firstOrderAt", max(created_at) as "lastOrderAt"
      from orders where client_id = ${id}`)).rows as any[];
    const addresses = (await this.db.execute(sql`
      select address, (array_agg(lat order by at desc))[1] as lat, (array_agg(lng order by at desc))[1] as lng, count(*)::int as n
      from (select from_address address, from_lat lat, from_lng lng, created_at at from orders where client_id = ${id}
            union all
            select to_address, to_lat, to_lng, created_at from orders where client_id = ${id} and to_address is not null and to_lat is not null) t
      group by address order by n desc, max(at) desc limit 8`)).rows;
    const dUser = alias(users, 'driver_user');
    const recentOrders = await this.db.select({
      id: orders.id, number: orders.number, status: orders.status, createdAt: orders.createdAt, fromAddress: orders.fromAddress,
      toAddress: orders.toAddress, price: sql<number>`coalesce(${orders.finalPrice}, ${orders.estimatedPrice})`,
      paymentMethod: orders.paymentMethod, cancelledBy: orders.cancelledBy, driverCallsign: drivers.callsign, driverName: dUser.name,
      clientRating: orders.clientRating,
    }).from(orders).leftJoin(drivers, eq(drivers.id, orders.driverId)).leftJoin(dUser, eq(dUser.id, drivers.userId))
      .where(eq(orders.clientId, id)).orderBy(desc(orders.createdAt)).limit(30);
    const bonus = await this.db.select({ id: bonusTransactions.id, type: bonusTransactions.type, amount: bonusTransactions.amount,
      comment: bonusTransactions.comment, createdAt: bonusTransactions.createdAt })
      .from(bonusTransactions).where(eq(bonusTransactions.userId, id)).orderBy(desc(bonusTransactions.createdAt)).limit(20);
    const userCards = await this.db.select({ masked: cards.masked }).from(cards).where(eq(cards.userId, id));
    return { ...u, stats, addresses, orders: recentOrders, bonus, cards: userCards.map((c) => c.masked) };
  }

  // ---------------------------------------------------------------- справочники (только ADMIN)

  @Get('tariffs') tariffs() { return this.db.select().from(tariffs).orderBy(tariffs.sortOrder); }
  @Post('tariffs') @Auth('ADMIN') async addTariff(@Body() dto: TariffDto) {
    if (!dto.carClass || !dto.name || dto.baseFare === undefined || dto.perKm === undefined || dto.perMin === undefined || dto.minFare === undefined) {
      throw new BadRequestException('carClass, name, baseFare, perKm, perMin, minFare обязательны');
    }
    return (await this.db.insert(tariffs).values(dto as any).returning())[0];
  }
  @Patch('tariffs/:id') @Auth('ADMIN') async patchTariff(@Param('id') id: string, @Body() dto: TariffDto) {
    return (await this.db.update(tariffs).set(dto).where(eq(tariffs.id, id)).returning())[0];
  }

  @Get('promo') promo() { return this.db.select().from(promoCodes).orderBy(desc(promoCodes.createdAt)); }
  @Post('promo') @Auth('ADMIN') async addPromo(@Body() dto: PromoDto) {
    if (!dto.code || !dto.type || !dto.value) throw new BadRequestException('code, type, value обязательны');
    return (await this.db.insert(promoCodes).values({
      ...dto, code: dto.code.toUpperCase(), validTo: dto.validTo ? new Date(dto.validTo) : null,
    } as any).returning())[0];
  }
  @Patch('promo/:id') @Auth('ADMIN') async patchPromo(@Param('id') id: string, @Body() dto: PromoDto) {
    const patch: any = { ...dto };
    if (dto.validTo !== undefined) patch.validTo = dto.validTo ? new Date(dto.validTo) : null;
    return (await this.db.update(promoCodes).set(patch).where(eq(promoCodes.id, id)).returning())[0];
  }

  @Get('settings') getSettings() { return this.settings.get(); }
  @Put('settings') @Auth('ADMIN') async putSettings(@Body() body: any) {
    const r = await this.settings.update(body);
    await this.resyncDrivers();
    return r;
  }

  // ---------------------------------------------------------------- тарифные зоны

  @Get('zones') zones() { return this.db.select().from(zones).orderBy(zones.createdAt); }
  @Post('zones') @Auth('ADMIN') async addZone(@Body() dto: ZoneDto) {
    if (!dto.name || !dto.polygon || dto.polygon.length < 3) throw new BadRequestException('Название и полигон (минимум 3 точки) обязательны');
    const [z] = await this.db.insert(zones).values(dto as any).returning();
    this.pricing.invalidateZones();
    return z;
  }
  @Patch('zones/:id') @Auth('ADMIN') async patchZone(@Param('id') id: string, @Body() dto: ZoneDto) {
    const [z] = await this.db.update(zones).set(dto as any).where(eq(zones.id, id)).returning();
    this.pricing.invalidateZones();
    return z;
  }
  @Delete('zones/:id') @Auth('ADMIN') async delZone(@Param('id') id: string) {
    await this.db.delete(zones).where(eq(zones.id, id));
    this.pricing.invalidateZones();
    return { ok: true };
  }

  // ---------------------------------------------------------------- отчёты Excel

  @Get('export/orders.xlsx')
  async exportOrders(@Query('from') from: string, @Query('to') to: string, @Res() res: Response) {
    const { f, t } = range(from, to);
    const rows = await this.db.select({
      number: orders.number, createdAt: orders.createdAt, status: orders.status, tariff: tariffs.name,
      clientPhone: users.phone, fromAddress: orders.fromAddress, toAddress: orders.toAddress,
      distance: orders.actualDistanceM, estimated: orders.estimatedPrice, final: orders.finalPrice, discount: orders.discount,
      bonus: orders.bonusUsed, toPay: orders.toPay, commission: orders.commission, payment: orders.paymentMethod,
      paymentStatus: orders.paymentStatus, driverId: orders.driverId, cancelledBy: orders.cancelledBy, rating: orders.clientRating,
    }).from(orders).innerJoin(users, eq(users.id, orders.clientId)).innerJoin(tariffs, eq(tariffs.id, orders.tariffId))
      .where(and(gte(orders.createdAt, f), lte(orders.createdAt, t))).orderBy(orders.createdAt);
    const names = await this.driverNames();
    await sendXlsx(res, `orders_${from ?? ''}_${to ?? ''}.xlsx`, 'Заказы', [
      ['№', 'number', 8], ['Дата', 'createdAt', 18], ['Статус', 'status', 13], ['Тариф', 'tariff', 11], ['Клиент', 'clientPhone', 15],
      ['Откуда', 'fromAddress', 32], ['Куда', 'toAddress', 32], ['Пробег, км', 'km', 10], ['Оценка', 'estimated', 11],
      ['Итог', 'final', 11], ['Скидка', 'discount', 10], ['Бонусы', 'bonus', 10], ['К оплате', 'toPay', 11],
      ['Комиссия', 'commission', 11], ['Оплата', 'payment', 9], ['Статус оплаты', 'paymentStatus', 13],
      ['Водитель', 'driver', 22], ['Отменил', 'cancelledBy', 11], ['Оценка', 'rating', 8],
    ], rows.map((r) => ({ ...r, km: Math.round((r.distance / 1000) * 10) / 10, driver: r.driverId ? names.get(r.driverId) ?? '' : '' })),
    ['estimated', 'final', 'discount', 'bonus', 'toPay', 'commission']);
  }

  /** Сверка с водителями: заказы, оборот, наличные на руках, комиссия, компенсации, выплаты, баланс. */
  @Get('export/settlements.xlsx')
  async exportSettlements(@Query('from') from: string, @Query('to') to: string, @Res() res: Response) {
    const { f, t } = range(from, to);
    const rows = await this.db.execute(sql`
      select d.id, u.name, u.phone, c.plate, d.balance,
        coalesce(o.cnt,0)::int as orders, coalesce(o.gross,0)::int as gross, coalesce(o.cash,0)::int as cash,
        coalesce(x.commission,0)::int as commission, coalesce(x.compensation,0)::int as compensation,
        coalesce(x.card,0)::int as card, coalesce(x.topup,0)::int as topup, coalesce(x.payout,0)::int as payout
      from drivers d join users u on u.id = d.user_id left join cars c on c.driver_id = d.id
      left join (select driver_id, count(*) cnt, sum(final_price) gross,
                   sum(case when payment_method='CASH' then to_pay else 0 end) cash
                 from orders where status='COMPLETED' and completed_at between ${f} and ${t} group by driver_id) o on o.driver_id = d.id
      left join (select driver_id,
                   -sum(case when type='COMMISSION' then amount else 0 end) commission,
                   sum(case when type='COMPENSATION' then amount else 0 end) compensation,
                   sum(case when type in ('CARD_INCOME','CANCEL_FEE') then amount else 0 end) card,
                   sum(case when type='TOPUP' then amount else 0 end) topup,
                   -sum(case when type in ('PAYOUT','PAYOUT_REFUND') then amount else 0 end) payout
                 from driver_transactions where created_at between ${f} and ${t} group by driver_id) x on x.driver_id = d.id
      order by gross desc nulls last`);
    await sendXlsx(res, `settlements_${from ?? ''}_${to ?? ''}.xlsx`, 'Сверка с водителями', [
      ['Водитель', 'name', 24], ['Телефон', 'phone', 15], ['Госномер', 'plate', 12], ['Заказов', 'orders', 9],
      ['Оборот', 'gross', 12], ['Наличные у водителя', 'cash', 14], ['Комиссия парка', 'commission', 13],
      ['Компенсации', 'compensation', 12], ['Оплаты картой', 'card', 12], ['Пополнения', 'topup', 12],
      ['Выплачено', 'payout', 12], ['Баланс сейчас', 'balance', 13],
    ], rows.rows as any[], ['gross', 'cash', 'commission', 'compensation', 'card', 'topup', 'payout', 'balance']);
  }

  private async driverNames() {
    const list = await this.db.select({ id: drivers.id, name: users.name }).from(drivers).innerJoin(users, eq(users.id, drivers.userId));
    return new Map(list.map((d) => [d.id, d.name ?? '']));
  }

  @Post('staff') @Auth('ADMIN')
  async staff(@Body() dto: StaffDto) {
    const passwordHash = await bcrypt.hash(dto.password, 10);
    const [u] = await this.db.insert(users).values({ phone: dto.phone, name: dto.name, role: dto.role, passwordHash })
      .onConflictDoUpdate({ target: users.phone, set: { role: dto.role, passwordHash, name: dto.name } })
      .returning({ id: users.id, phone: users.phone, role: users.role });
    return u;
  }
}

@Module({ imports: [OrdersModule], controllers: [AdminController, PricingZonesController, SurchargesAdminController], providers: [BalanceCheckService] })
export class AdminModule {}

function range(from?: string, to?: string) {
  const f = from ? new Date(from) : new Date(Date.now() - 30 * 86400_000);
  const t = to ? new Date(to.length === 10 ? `${to}T23:59:59` : to) : new Date();
  return { f, t };
}

/** Формирование xlsx: заголовок, автофильтр, закреплённая шапка, денежный формат, итоговая строка. */
async function sendXlsx(res: Response, filename: string, sheetName: string, cols: [string, string, number][], rows: any[], money: string[]) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SuperTaxi';
  const ws = wb.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map(([header, key, width]) => ({ header, key, width }));
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFD400' } };
  for (const r of rows) ws.addRow(r);
  for (const k of money) ws.getColumn(k).numFmt = '#,##0';
  const dateCol = cols.findIndex(([, k]) => k === 'createdAt');
  if (dateCol >= 0) ws.getColumn(dateCol + 1).numFmt = 'dd.mm.yyyy hh:mm';
  if (rows.length) {
    const total = ws.addRow({});
    total.font = { bold: true };
    total.getCell(1).value = 'Итого';
    for (const k of money) {
      const col = ws.getColumn(k).letter;
      total.getCell(k).value = { formula: `SUM(${col}2:${col}${rows.length + 1})` } as any;
    }
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await wb.xlsx.write(res);
  res.end();
}
