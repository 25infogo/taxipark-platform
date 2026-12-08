// REST API заказов: клиент (/orders) и водитель (/driver).
import { Body, Controller, Delete, Get, Injectable, Module, Param, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, Max, MaxLength, Min,
  ValidateNested, Matches,
} from 'class-validator';
import { Cron, CronExpression } from '@nestjs/schedule';
import { and, desc, eq } from 'drizzle-orm';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb, SettingsService } from '../common/infra';
import { PointDto } from '../billing/billing.module';
import { PresenceService } from '../core/presence.service';
import { DispatchService } from '../core/dispatch.service';
import { AuthService, AuthModule } from '../auth/auth.module';
import { cars, drivers, driverTransactions, orderOffers, orders, users } from '../db/schema';
import { OrdersService } from './orders.service';
import { SurchargesService } from './surcharges.service';
import { NoDriversWatch } from './no-drivers.service';
import { BadRequestException, ForbiddenException, ConflictException } from '@nestjs/common';

class CreateOrderDto {
  @ValidateNested() @Type(() => PointDto) from: PointDto;
  @IsOptional() @ValidateNested() @Type(() => PointDto) to?: PointDto;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => PointDto) stops?: PointDto[];
  @IsOptional() @IsNumber() distanceM?: number;
  @IsOptional() @IsNumber() durationS?: number;
  @IsString() tariffId: string;
  @IsIn(['CASH', 'CLICK', 'PAYME', 'CARD']) paymentMethod: 'CASH' | 'CLICK' | 'PAYME' | 'CARD';
  @IsOptional() @IsString() promoCode?: string;
  @IsOptional() @IsBoolean() useBonus?: boolean;
  @IsOptional() @IsString() @MaxLength(300) comment?: string;
  @IsOptional() @IsString() @MaxLength(20) entrance?: string;
  @IsOptional() @IsISO8601() scheduledAt?: string;
  /** Заказ для другого человека */
  @IsOptional() @IsString() @MaxLength(60) passengerName?: string;
  @IsOptional() @Matches(/^\+998\d{9}$/, { message: 'Телефон пассажира в формате +998XXXXXXXXX' }) passengerPhone?: string;
}
class SurchargeDto { @IsString() @MaxLength(40) type: string; }
class HomeDto {
  @IsBoolean() on: boolean;
  @IsNumber() lat: number; @IsNumber() lng: number;
  @IsString() address: string;
}
class FiltersDto {
  @IsOptional() @IsInt() @Min(500) @Max(30000) maxPickupM?: number;
  @IsOptional() @IsInt() @Min(0) minPrice?: number;
  @IsOptional() @IsArray() @IsIn(['CASH', 'CARD'], { each: true }) payments?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) classes?: string[];
  @IsOptional() @ValidateNested() @Type(() => HomeDto) home?: HomeDto;
  @IsOptional() @IsBoolean() chainEnabled?: boolean;
}
class CancelDto { @IsOptional() @IsString() @MaxLength(200) reason?: string; }
class RateDto {
  @IsInt() @Min(1) @Max(5) rating: number;
  @IsOptional() @IsString() @MaxLength(500) review?: string;
  @IsOptional() @IsInt() @Min(0) @Max(200000) tips?: number;
}
class MessageDto { @IsString() @MaxLength(1000) text: string; }
class LocationDto {
  @IsNumber() lat: number; @IsNumber() lng: number;
  @IsOptional() @IsNumber() heading?: number; @IsOptional() @IsNumber() speed?: number;
  @IsOptional() @IsNumber() accuracy?: number;
  @IsOptional() @IsNumber() battery?: number;
}
class BreakDto { @IsBoolean() on: boolean; }
class CarDto {
  @IsString() brand: string; @IsString() model: string; @IsString() color: string;
  @Matches(/^[0-9A-Z ]{6,12}$/i, { message: 'Госномер, например 01 A 123 BC' }) plate: string;
  @IsInt() @Min(1995) @Max(2030) year: number;
  @IsOptional() @IsInt() @Min(1) @Max(20) seats?: number;
}
class DriverRegisterDto {
  @IsString() @MaxLength(60) name: string;
  @IsString() @MaxLength(30) licenseNumber: string;
  @ValidateNested() @Type(() => CarDto) car: CarDto;
  /** приложение «Маршрут» отправляет желаемые услуги (INTERCITY / LINE); оператор подтверждает */
  @IsOptional() @IsArray() @IsIn(['TAXI', 'INTERCITY', 'LINE'], { each: true }) services?: string[];
}
class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}
class HistoryQuery extends PageQuery {
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsIn(['COMPLETED', 'CANCELLED']) status?: 'COMPLETED' | 'CANCELLED';
}

@Controller('orders')
@Auth()
class ClientOrdersController {
  constructor(private orders: OrdersService) {}

  @Post() @Auth('CLIENT') create(@CurrentUser() u: JwtUser, @Body() dto: CreateOrderDto) { return this.orders.create(u.sub, dto); }
  @Get('active') @Auth('CLIENT') active(@CurrentUser() u: JwtUser) { return this.orders.active(u.sub); }
  @Get() @Auth('CLIENT') list(@CurrentUser() u: JwtUser, @Query() q: HistoryQuery) {
    return this.orders.history({ clientId: u.sub }, q.limit, q.offset, { status: q.status });
  }
  @Get(':id') get(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.orders.getForUser(id, u); }
  @Post(':id/cancel') @Auth('CLIENT') cancel(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: CancelDto) {
    return this.orders.cancelByClient(u.sub, id, dto.reason);
  }
  @Post(':id/rate') @Auth('CLIENT') rate(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: RateDto) {
    return this.orders.rateByClient(u.sub, id, dto.rating, dto.review, dto.tips);
  }
  @Get(':id/messages') messages(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.orders.messages(id, u); }
  @Post(':id/messages') send(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: MessageDto) {
    return this.orders.sendMessage(id, u, dto.text);
  }
}

@Controller('driver')
@Auth('DRIVER')
class DriverController {
  constructor(
    private orders: OrdersService, private presence: PresenceService, private dispatch: DispatchService,
    private auth: AuthService, @InjectDb() private db: DB, private settings: SettingsService,
    private surchargesSvc: SurchargesService,
  ) {}

  private id(u: JwtUser) {
    if (!u.driverId) throw new ForbiddenException('Сначала заполните анкету водителя');
    return u.driverId;
  }

  /** Анкета водителя. Возвращает новые токены — в них уже будет driverId. */
  @Post('register')
  async register(@CurrentUser() u: JwtUser, @Body() dto: DriverRegisterDto) {
    const [exists] = await this.db.select().from(drivers).where(eq(drivers.userId, u.sub));
    if (exists) throw new ConflictException('Анкета уже подана');
    // городские линии — только вместительные машины (настройка lineMinSeats, по умолчанию 7)
    const min = Number((await this.settings.get()).lineMinSeats ?? 7);
    if (dto.services?.includes('LINE') && (dto.car.seats ?? 4) < min)
      throw new BadRequestException(`Городские линии — только для машин на ${min} пассажирских мест и больше. Уберите «Городская линия» или укажите верное число мест`);
    const plate = dto.car.plate.toUpperCase().replace(/\s+/g, ' ').trim();
    // госномер уникален: понятный отказ вместо «Internal server error» от базы
    const [taken] = await this.db.select({ id: cars.id }).from(cars).where(eq(cars.plate, plate));
    if (taken) throw new ConflictException(`Машина с номером ${plate} уже зарегистрирована в парке. Проверьте номер или обратитесь к оператору`);
    await this.db.transaction(async (tx) => {
      const [me] = await tx.update(users).set({ name: dto.name, role: 'DRIVER' }).where(eq(users.id, u.sub)).returning({ tg: users.telegramId });
      // вошёл через Telegram — сразу привязываем бота (личный чат = id аккаунта): баланс и вывод денег
      if (me?.tg) await tx.update(drivers).set({ telegramChatId: null }).where(eq(drivers.telegramChatId, me.tg));
      const [d] = await tx.insert(drivers).values({ userId: u.sub, licenseNumber: dto.licenseNumber, telegramChatId: me?.tg ?? null,
        services: dto.services?.length ? dto.services : ['TAXI'] }).returning();
      await tx.insert(cars).values({ ...dto.car, plate, driverId: d.id, classes: [] });
    }).catch((e: any) => {
      // одновременная регистрация с тем же номером — тоже понятный отказ
      if ((e?.cause?.code ?? e?.code) === '23505') throw new ConflictException(`Машина с номером ${plate} уже зарегистрирована в парке`);
      throw e;
    });
    return this.auth.issueTokens(u.sub, 'DRIVER');
  }

  @Get('profile') profile(@CurrentUser() u: JwtUser) { return this.auth.me(u); }
  @Post('online') online(@CurrentUser() u: JwtUser) { return this.presence.goOnline(this.id(u)); }
  /** Что мешает выйти на линию (пусто — можно). Приложение показывает это на главном экране. */
  @Get('admission') async admission(@CurrentUser() u: JwtUser) {
    const { canGoOnline, blockers, docs } = await this.presence.admission(this.id(u));
    return { canGoOnline, blockers, docs };
  }
  @Post('offline') offline(@CurrentUser() u: JwtUser) { return this.presence.goOffline(this.id(u)); }
  @Post('break') setBreak(@CurrentUser() u: JwtUser, @Body() dto: BreakDto) { return this.presence.setBreak(this.id(u), dto.on); }
  /** REST-фолбэк для фоновой геолокации, когда сокет недоступен (iOS в фоне). */
  @Post('location') async location(@CurrentUser() u: JwtUser, @Body() dto: LocationDto) {
    await this.presence.updateLocation(this.id(u), dto); return { ok: true };
  }

  @Get('offer') async offer(@CurrentUser() u: JwtUser) {
    const [offer] = await this.db.select().from(orderOffers)
      .where(and(eq(orderOffers.driverId, this.id(u)), eq(orderOffers.status, 'SENT')))
      .orderBy(desc(orderOffers.createdAt)).limit(1);
    if (!offer) return null;
    const o = await this.orders.getForUser(offer.orderId, { ...u, role: 'ADMIN' });
    return { offerId: offer.id, expiresAt: offer.expiresAt, order: {
      id: o.id, number: o.number, fromAddress: o.fromAddress, fromLat: o.fromLat, fromLng: o.fromLng,
      toAddress: o.toAddress, toLat: o.toLat, toLng: o.toLng, price: o.estimatedPrice, tariff: o.tariff.name,
      paymentMethod: o.paymentMethod, pickupDistanceM: offer.distanceM, comment: o.comment, clientRating: o.client.rating,
    } };
  }

  @Get('orders/active') active(@CurrentUser() u: JwtUser) { return this.orders.driverActive(this.id(u)); }
  @Get('orders/next') next(@CurrentUser() u: JwtUser) { return this.orders.driverActive(this.id(u), 'next'); }

  // ---- эфир: водитель сам выбирает заказ
  @Get('air') air(@CurrentUser() u: JwtUser) { return this.dispatch.airFor(this.id(u)); }
  @Post('air/:id/take') takeAir(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.dispatch.takeFromAir(this.id(u), id); }

  // ---- фильтры, «Домой», цепочка
  @Get('filters') async getFilters(@CurrentUser() u: JwtUser) {
    const [d] = await this.db.select({ filters: drivers.filters, chainEnabled: drivers.chainEnabled, priority: drivers.priority,
      acceptMode: drivers.acceptMode }).from(drivers).where(eq(drivers.id, this.id(u)));
    return d;
  }
  @Post('filters') async setFilters(@CurrentUser() u: JwtUser, @Body() dto: FiltersDto) {
    const { chainEnabled, ...filters } = dto;
    await this.db.update(drivers).set({ filters, ...(chainEnabled !== undefined ? { chainEnabled } : {}) })
      .where(eq(drivers.id, this.id(u)));
    await this.presence.syncState(this.id(u));
    return this.getFilters(u);
  }
  @Get('orders') history(@CurrentUser() u: JwtUser, @Query() q: HistoryQuery) {
    return this.orders.history({ driverId: this.id(u) }, q.limit, q.offset, { from: q.from, to: q.to, status: q.status });
  }
  @Get('orders/summary') summary(@CurrentUser() u: JwtUser, @Query() q: HistoryQuery) {
    return this.orders.driverSummary(this.id(u), q.from, q.to);
  }
  @Post('orders/:id/accept') accept(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.dispatch.accept(this.id(u), id); }
  @Post('orders/:id/decline') decline(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.dispatch.decline(this.id(u), id); }
  @Post('orders/:id/arrived') arrived(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.orders.arrived(this.id(u), id); }
  @Post('orders/:id/start') start(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.orders.start(this.id(u), id); }
  @Post('orders/:id/complete') complete(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.orders.complete(this.id(u), id); }

  // SuperTaxi: доплаты (багаж и др.) — водитель отмечает кнопкой, сумма из тарифа
  @Get('orders/:id/surcharges') surcharges(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.surchargesSvc.forDriver(this.id(u), id); }
  @Post('orders/:id/surcharges') addSurcharge(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: SurchargeDto) {
    return this.surchargesSvc.add(this.id(u), u.sub, id, dto.type);
  }
  @Delete('orders/:id/surcharges/:sid') removeSurcharge(@CurrentUser() u: JwtUser, @Param('id') id: string, @Param('sid') sid: string) {
    return this.surchargesSvc.remove(this.id(u), u.sub, id, sid);
  }
  @Post('orders/:id/cancel') cancel(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: CancelDto) {
    return this.orders.cancelByDriver(this.id(u), id, dto.reason);
  }
  @Post('orders/:id/rate') rate(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: RateDto) {
    return this.orders.rateByDriver(this.id(u), id, dto.rating);
  }

  @Get('preorders') preorders(@CurrentUser() u: JwtUser) { return this.orders.availablePreorders(this.id(u)); }
  @Get('preorders/mine') async myPreorders(@CurrentUser() u: JwtUser) {
    return this.db.select().from(orders).where(and(eq(orders.driverId, this.id(u)), eq(orders.status, 'SCHEDULED')))
      .orderBy(orders.scheduledAt);
  }
  @Post('preorders/:id/take') take(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.orders.takePreorder(this.id(u), id); }
  @Post('preorders/:id/release') release(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.orders.releasePreorder(this.id(u), id); }

  @Get('stats') async stats(@CurrentUser() u: JwtUser) {
    return { ...(await this.orders.driverStats(this.id(u))), breakSince: await this.presence.breakSince(this.id(u)) };
  }
  @Get('transactions') transactions(@CurrentUser() u: JwtUser, @Query() q: PageQuery) {
    return this.db.select().from(driverTransactions).where(eq(driverTransactions.driverId, this.id(u)))
      .orderBy(desc(driverTransactions.createdAt)).limit(q.limit ?? 50).offset(q.offset ?? 0);
  }
}

/** Фоновые задачи. */
@Injectable()
class OrdersScheduler {
  constructor(private orders: OrdersService, private presence: PresenceService) {}
  @Cron(CronExpression.EVERY_30_SECONDS) async preorders() { await this.orders.activateDuePreorders(); }
  @Cron(CronExpression.EVERY_30_SECONDS) async stale() { await this.presence.cleanupStale(); }
}

@Module({
  imports: [AuthModule],
  controllers: [ClientOrdersController, DriverController],
  providers: [OrdersService, OrdersScheduler, SurchargesService, NoDriversWatch],
  exports: [OrdersService, SurchargesService, NoDriversWatch],
})
export class OrdersModule {}
