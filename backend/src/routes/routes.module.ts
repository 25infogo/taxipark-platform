// API межгорода и линий: пассажир (/routes), водитель приложения «Маршрут» (/route-driver), панель (/admin/routes).
import { Body, Controller, Delete, ForbiddenException, Get, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsHexColor, IsInt, IsNumber, IsOptional, IsString, Matches, Max,
  MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { eq } from 'drizzle-orm';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb } from '../common/infra';
import { directions, lines } from '../db/schema';
import { RoutesService } from './routes.service';

class PtDto {
  @IsOptional() @IsString() @MaxLength(200) address?: string;
  @IsNumber() @Min(-90) @Max(90) lat: number;
  @IsNumber() @Min(-180) @Max(180) lng: number;
}
class IntercityBookDto {
  @IsString() directionId: string;
  @IsOptional() @IsString() tripId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsInt({ each: true }) seats?: number[];
  @IsOptional() @IsInt() @Min(1) @Max(20) seatCount?: number;
  @IsOptional() @IsBoolean() wholeCar?: boolean;
  @ValidateNested() @Type(() => PtDto) pickup: PtDto;
  @IsOptional() @ValidateNested() @Type(() => PtDto) dropoff?: PtDto;
  @IsOptional() @IsString() @MaxLength(60) passengerName?: string;
  @IsOptional() @Matches(/^\+998\d{9}$/, { message: 'Телефон пассажира в формате +998XXXXXXXXX' }) passengerPhone?: string;
  @IsOptional() @IsString() @MaxLength(300) comment?: string;
  @IsOptional() @IsDateString() wantedAt?: string;
}
class LineBookDto {
  @IsString() tripId: string;
  @IsInt() @Min(0) fromStop: number;
  @IsInt() @Min(0) toStop: number;
  @IsOptional() @IsInt() @Min(1) @Max(10) seatCount?: number;
}
class LocDto { @IsNumber() lat: number; @IsNumber() lng: number; @IsOptional() @IsNumber() heading?: number; }
class TripDto {
  @IsString() directionId: string;
  @IsDateString() departAt: string;
  @IsOptional() @IsInt() @Min(1) @Max(20) seatsTotal?: number;
  @IsOptional() @IsBoolean() wholeCarAllowed?: boolean;
  @IsOptional() @IsString() @MaxLength(200) comment?: string;
}
class AdminTripDto extends TripDto { @IsString() driverId: string; }
class TakeDto { @IsOptional() @IsDateString() departAt?: string; }
class AssignDto { @IsString() driverId: string; @IsOptional() @IsDateString() departAt?: string; }
class ReasonDto { @IsString() @MinLength(3) @MaxLength(200) reason: string; }
class StartLineDto { @IsBoolean() forward: boolean; }
class StopDto { @IsInt() @Min(0) stopIdx: number; }
class WalkInDto { @IsInt() @Min(0) toStop: number; @IsOptional() @IsInt() @Min(1) @Max(10) count?: number; }
class DirectionDto {
  @IsString() @MinLength(2) @MaxLength(40) fromCity: string;
  @IsString() @MinLength(2) @MaxLength(40) toCity: string;
  @IsNumber() fromLat: number; @IsNumber() fromLng: number; @IsNumber() toLat: number; @IsNumber() toLng: number;
  @IsInt() @Min(1) distanceKm: number;
  @IsInt() @Min(10) durationMin: number;
  @IsInt() @Min(1000) seatPrice: number;
  @IsInt() @Min(1000) carPrice: number;
  @IsOptional() @IsInt() @Min(0) frontSeatExtra?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(50) commissionPercent?: number;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsInt() sort?: number;
}
class StopItemDto { @IsString() @MinLength(2) @MaxLength(60) name: string; @IsNumber() lat: number; @IsNumber() lng: number; }
class LineDto {
  @IsString() @MinLength(1) @MaxLength(10) number: string;
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsOptional() @IsHexColor() color?: string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => StopItemDto) stops: StopItemDto[];
  @IsInt() @Min(500) seatPrice: number;
  @IsOptional() @IsNumber() @Min(0) @Max(50) commissionPercent?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}
/** Частичное изменение: те же правила, но все поля необязательны. */
class DirectionPatchDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(40) fromCity?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(40) toCity?: string;
  @IsOptional() @IsNumber() fromLat?: number; @IsOptional() @IsNumber() fromLng?: number;
  @IsOptional() @IsNumber() toLat?: number; @IsOptional() @IsNumber() toLng?: number;
  @IsOptional() @IsInt() @Min(1) distanceKm?: number;
  @IsOptional() @IsInt() @Min(10) durationMin?: number;
  @IsOptional() @IsInt() @Min(1000) seatPrice?: number;
  @IsOptional() @IsInt() @Min(1000) carPrice?: number;
  @IsOptional() @IsInt() @Min(0) frontSeatExtra?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(50) commissionPercent?: number;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsInt() sort?: number;
}
class LinePatchDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(10) number?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsHexColor() color?: string;
  @IsOptional() @IsArray() @ArrayMinSize(2) @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => StopItemDto) stops?: StopItemDto[];
  @IsOptional() @IsInt() @Min(500) seatPrice?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(50) commissionPercent?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}
const partial = <T extends object>(dto: T) => Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined));
const needDriver = (u: JwtUser) => { if (!u.driverId) throw new ForbiddenException('Сначала заполните анкету водителя'); return u.driverId; };

@Controller()
export class RoutesController {
  constructor(private r: RoutesService, @InjectDb() private db: DB) {}

  // ---------------- пассажир
  @Get('routes/directions') @Auth()
  directions() { return this.r.listDirections(); }

  @Get('routes/directions/:id/trips') @Auth()
  trips(@Param('id') id: string, @Query('date') date?: string) { return this.r.tripsFor(id, date); }

  @Post('routes/bookings') @Auth('CLIENT')
  book(@CurrentUser() u: JwtUser, @Body() dto: IntercityBookDto) { return this.r.bookIntercity(u.sub, dto); }

  @Get('routes/lines') @Auth()
  lines() { return this.r.listLines(); }

  @Get('routes/lines/:id/vehicles') @Auth()
  vehicles(@Param('id') id: string, @Query('fromStop') from?: string, @Query('toStop') to?: string) {
    return this.r.vehicles(id, { fromStop: from !== undefined ? Number(from) : undefined, toStop: to !== undefined ? Number(to) : undefined });
  }

  @Post('routes/lines/book') @Auth('CLIENT')
  bookLine(@CurrentUser() u: JwtUser, @Body() dto: LineBookDto) { return this.r.bookLine(u.sub, dto); }

  @Get('routes/bookings/my') @Auth('CLIENT')
  my(@CurrentUser() u: JwtUser) { return this.r.myBookings(u.sub); }

  @Get('routes/bookings/:id') @Auth('CLIENT')
  async one(@CurrentUser() u: JwtUser, @Param('id') id: string) {
    const b = await this.r.bookingView(id);
    if (b.clientId !== u.sub) throw new NotFoundException('Бронь не найдена');
    return b;
  }

  @Post('routes/bookings/:id/cancel') @Auth('CLIENT')
  cancel(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.r.cancelByClient(u.sub, id); }

  // ---------------- водитель «Маршрут»
  @Get('route-driver/me') @Auth('DRIVER')
  async me(@CurrentUser() u: JwtUser) {
    const d = await this.r.driver(needDriver(u));
    const [line] = d.d.lineId ? await this.db.select().from(lines).where(eq(lines.id, d.d.lineId)) : [null];
    return { id: d.d.id, name: d.name, phone: d.phone, status: d.d.status, services: d.d.services, balance: d.d.balance, rating: d.rating,
      car: d.car, line, taxiLicenseStatus: d.d.taxiLicenseStatus };
  }

  @Post('route-driver/location') @Auth('DRIVER')
  location(@CurrentUser() u: JwtUser, @Body() dto: LocDto) { return this.r.location(needDriver(u), dto); }

  @Get('route-driver/directions') @Auth('DRIVER')
  dirs() { return this.r.listDirections(); }

  @Get('route-driver/trips') @Auth('DRIVER')
  myTrips(@CurrentUser() u: JwtUser) { return this.r.myTrips(needDriver(u)); }

  @Post('route-driver/trips') @Auth('DRIVER')
  createTrip(@CurrentUser() u: JwtUser, @Body() dto: TripDto) { return this.r.createTrip(needDriver(u), dto); }

  @Get('route-driver/trips/:id') @Auth('DRIVER')
  async trip(@CurrentUser() u: JwtUser, @Param('id') id: string) {
    const t = await this.r.tripView(id);
    if (t.driverId !== u.driverId) throw new NotFoundException('Рейс не найден');
    return t;
  }

  @Post('route-driver/trips/:id/start') @Auth('DRIVER')
  start(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.r.startTrip(needDriver(u), id); }

  @Post('route-driver/trips/:id/finish') @Auth('DRIVER')
  finish(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.r.finishTrip(needDriver(u), id); }

  @Post('route-driver/trips/:id/cancel') @Auth('DRIVER')
  cancelTrip(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: ReasonDto) { return this.r.cancelTrip(needDriver(u), id, dto.reason); }

  @Post('route-driver/bookings/:id/board') @Auth('DRIVER')
  board(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.r.board(needDriver(u), id); }

  @Post('route-driver/bookings/:id/no-show') @Auth('DRIVER')
  noShow(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.r.board(needDriver(u), id, true); }

  @Get('route-driver/requests') @Auth('DRIVER')
  async requests(@CurrentUser() u: JwtUser) {
    await this.r.driver(needDriver(u), 'INTERCITY'); // заявки межгорода видят только водители межгорода
    return this.r.openRequests();
  }

  @Post('route-driver/requests/:id/take') @Auth('DRIVER')
  take(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: TakeDto) { return this.r.takeRequest(needDriver(u), id, dto.departAt); }

  @Get('route-driver/line') @Auth('DRIVER')
  line(@CurrentUser() u: JwtUser) { return this.r.currentLine(needDriver(u)); }

  @Post('route-driver/line/start') @Auth('DRIVER')
  startLine(@CurrentUser() u: JwtUser, @Body() dto: StartLineDto) { return this.r.startLine(needDriver(u), dto.forward); }

  @Post('route-driver/line/stop') @Auth('DRIVER')
  stop(@CurrentUser() u: JwtUser, @Body() dto: StopDto) { return this.r.arriveStop(needDriver(u), dto.stopIdx); }

  @Post('route-driver/line/walk-in') @Auth('DRIVER')
  walkIn(@CurrentUser() u: JwtUser, @Body() dto: WalkInDto) { return this.r.walkIn(needDriver(u), dto.toStop, dto.count ?? 1); }

  @Post('route-driver/line/finish') @Auth('DRIVER')
  finishLine(@CurrentUser() u: JwtUser) { return this.r.finishLine(needDriver(u)); }

  // ---------------- панель
  @Get('admin/routes/stats') @Auth('ADMIN', 'DISPATCHER')
  stats() { return this.r.stats(); }

  @Get('admin/routes/directions') @Auth('ADMIN', 'DISPATCHER')
  adminDirections() { return this.r.listDirections(true); }

  @Post('admin/routes/directions') @Auth('ADMIN')
  async addDirection(@Body() dto: DirectionDto) { return (await this.db.insert(directions).values(dto as any).returning())[0]; }

  @Patch('admin/routes/directions/:id') @Auth('ADMIN')
  async patchDirection(@Param('id') id: string, @Body() dto: DirectionPatchDto) {
    const [d] = await this.db.update(directions).set(partial(dto)).where(eq(directions.id, id)).returning();
    if (!d) throw new NotFoundException();
    return d;
  }

  /** Обратное направление одной кнопкой (те же цены и время). */
  @Post('admin/routes/directions/:id/reverse') @Auth('ADMIN')
  async reverse(@Param('id') id: string) {
    const [d] = await this.db.select().from(directions).where(eq(directions.id, id));
    if (!d) throw new NotFoundException();
    const { id: _, createdAt, ...rest } = d;
    return (await this.db.insert(directions).values({ ...rest, fromCity: d.toCity, toCity: d.fromCity,
      fromLat: d.toLat, fromLng: d.toLng, toLat: d.fromLat, toLng: d.fromLng }).returning())[0];
  }

  @Get('admin/routes/lines') @Auth('ADMIN', 'DISPATCHER')
  adminLines() { return this.r.listLines(true); }

  @Post('admin/routes/lines') @Auth('ADMIN')
  async addLine(@Body() dto: LineDto) { return (await this.db.insert(lines).values(dto as any).returning())[0]; }

  @Patch('admin/routes/lines/:id') @Auth('ADMIN')
  async patchLine(@Param('id') id: string, @Body() dto: LinePatchDto) {
    const [l] = await this.db.update(lines).set(partial(dto)).where(eq(lines.id, id)).returning();
    if (!l) throw new NotFoundException();
    return l;
  }

  @Get('admin/routes/trips') @Auth('ADMIN', 'DISPATCHER')
  adminTrips(@Query('date') date?: string, @Query('kind') kind?: string) { return this.r.adminTrips({ date, kind }); }

  @Get('admin/routes/trips/:id') @Auth('ADMIN', 'DISPATCHER')
  adminTrip(@Param('id') id: string) { return this.r.adminTrip(id); }

  @Post('admin/routes/trips') @Auth('ADMIN', 'DISPATCHER')
  adminCreateTrip(@Body() dto: AdminTripDto) { const { driverId, ...t } = dto; return this.r.createTrip(driverId, t, true); }

  @Post('admin/routes/trips/:id/cancel') @Auth('ADMIN', 'DISPATCHER')
  adminCancel(@Param('id') id: string, @Body() dto: ReasonDto) { return this.r.cancelTrip(null, id, dto.reason); }

  @Get('admin/routes/bookings') @Auth('ADMIN', 'DISPATCHER')
  adminBookings(@Query('status') status?: string, @Query('kind') kind?: string) { return this.r.adminBookings({ status, kind }); }

  @Post('admin/routes/requests/:id/assign') @Auth('ADMIN', 'DISPATCHER')
  assign(@Param('id') id: string, @Body() dto: AssignDto) { return this.r.takeRequest(dto.driverId, id, dto.departAt, true); }
}

@Module({ controllers: [RoutesController], providers: [RoutesService], exports: [RoutesService] })
export class RoutesModule {}
