// Межгород (Ташкент – Бухара и др.) и городские линии с остановками.
//
// МЕЖГОРОД. Оператор задаёт направления и цены (за место, за всю машину, доплата за переднее место).
// Водитель приложения «Маршрут» публикует рейс (направление, время выезда, мест) или берёт заявку пассажира без рейса.
// Пассажир выбирает рейс и места (1 — переднее) или всю машину, адрес забора и высадки; оплата водителю.
//
// ЛИНИИ. Оператор задаёт линию: номер, остановки по порядку, цена за место. Водитель с закреплённой линией
// начинает проход в одну сторону; пассажир видит машины на линии, свободные места на своём участке и время подхода,
// бронирует место от остановки до остановки. Место занято только на участке поездки — после выхода его можно продать снова.
// Пассажиров без приложения водитель отмечает кнопкой «+1» — места на линии всегда соответствуют реальности.
//
// Комиссия парка списывается с баланса водителя при завершении каждой брони (процент направления/линии).
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { DB, InjectDb, RedisService, SettingsService } from '../common/infra';
import { haversineM } from '../common/geo';
import { licenseBlockReason } from '../common/license';
import { RealtimeService } from '../core/realtime';
import { WalletService } from '../billing/billing.module';
import { PushService, SmsService } from '../notifications/notifications';
import { bookings, cars, directions, drivers, lines, trips, users } from '../db/schema';

const ACTIVE_BOOKING = ['BOOKED', 'BOARDED', 'DONE'] as const;
const LINE_SPEED_MPS = 20000 / 3600;     // средняя скорость по городу с остановками, 20 км/ч
const STOP_RADIUS_M = 70;                 // машина «на остановке», если ближе
type Trip = typeof trips.$inferSelect;
type Booking = typeof bookings.$inferSelect;
type Line = typeof lines.$inferSelect;
export type Pt = { address?: string; lat: number; lng: number };

/** Остановки линии в порядке движения рейса. */
export const orderedStops = (line: Line, forward: boolean) => (forward ? line.stops : [...line.stops].reverse());
/** Индекс остановки линии (как в панели) → индекс в порядке движения рейса, и обратно. */
export const toMove = (line: Line, forward: boolean, i: number) => (forward ? i : line.stops.length - 1 - i);
const fmtSum = (n: number) => `${n.toLocaleString('ru-RU')} сум`;
const tashkentDay = (d: Date) => new Date(d.getTime() + 5 * 3600_000).toISOString().slice(0, 10);

@Injectable()
export class RoutesService {
  private log = new Logger('Routes');
  constructor(
    @InjectDb() private db: DB, private redis: RedisService, private rt: RealtimeService, private settings: SettingsService,
    private wallet: WalletService, private push: PushService, private sms: SmsService,
  ) {}

  // ================================================================ общие
  async driver(driverId: string, need?: 'INTERCITY' | 'LINE') {
    const [d] = await this.db.select({ d: drivers, car: cars, name: users.name, phone: users.phone, userId: users.id, rating: users.rating })
      .from(drivers).innerJoin(users, eq(users.id, drivers.userId)).leftJoin(cars, eq(cars.driverId, drivers.id))
      .where(eq(drivers.id, driverId));
    if (!d) throw new NotFoundException('Водитель не найден');
    if (need) {
      if (d.d.status !== 'APPROVED') throw new ForbiddenException('Анкета ещё на проверке у оператора');
      if (!d.d.services.includes(need))
        throw new ForbiddenException(need === 'INTERCITY' ? 'Межгород не подключён — обратитесь к оператору' : 'Работа на линии не подключена — обратитесь к оператору');
      const s = await this.settings.get();
      // линии — только вместительные машины (по умолчанию 7 мест): задаёт оператор в настройках
      const min = Number(s.lineMinSeats ?? 7);
      if (need === 'LINE' && (d.car?.seats ?? 4) < min)
        throw new ForbiddenException(`Городские линии — только для машин на ${min} пассажирских мест и больше`);
      const reason = s.requireTaxiLicense ? licenseBlockReason(d.d) : null;
      if (reason) throw new ForbiddenException(reason);
    }
    return d;
  }

  private async lockTrip<T>(tripId: string, fn: () => Promise<T>): Promise<T> {
    const unlock = await this.redis.lock(`trip:${tripId}`, 5000);
    if (!unlock) throw new ConflictException('Места сейчас бронирует другой пассажир — повторите через секунду');
    try { return await fn(); } finally { await unlock(); }
  }

  private async tripBookings(tripId: string) {
    return this.db.select().from(bookings).where(and(eq(bookings.tripId, tripId), inArray(bookings.status, [...ACTIVE_BOOKING])));
  }

  /** Межгород: занятые номера мест. */
  private takenSeats(trip: Trip, list: Booking[]) {
    if (list.some((b) => b.wholeCar)) return Array.from({ length: trip.seatsTotal }, (_, i) => i + 1);
    return [...new Set(list.flatMap((b) => b.seats))].sort((a, b) => a - b);
  }

  /** Линия: занято мест на каждом участке k (между остановками k и k+1 в порядке движения). */
  private segmentLoad(trip: Trip, list: Booking[], stopsCount: number) {
    const load = new Array(Math.max(stopsCount - 1, 0)).fill(0);
    for (const b of list) {
      if (b.status === 'DONE') continue; // уже вышел
      for (let k = b.fromStop ?? 0; k < (b.toStop ?? 0); k++) load[k] += b.seatCount;
    }
    return load;
  }

  private freeOnSegment(trip: Trip, load: number[], from: number, to: number) {
    let max = 0;
    for (let k = from; k < to; k++) max = Math.max(max, load[k] ?? 0);
    return trip.seatsTotal - max;
  }

  private async notifyClient(b: Booking, title: string, text: string) {
    this.rt.toAdmins('routes:update', { bookingId: b.id, status: b.status });
    if (!b.clientId) return;
    this.rt.toUser(b.clientId, 'booking:update', { id: b.id, status: b.status, message: text });
    const [u] = await this.db.select({ fcm: users.fcmToken }).from(users).where(eq(users.id, b.clientId));
    await this.push.send(u?.fcm, title, text, { type: 'booking', bookingId: b.id }).catch(() => null);
  }

  private async notifyDriver(driverId: string, event: string, data: any) {
    this.rt.toDriver(driverId, event, data);
    this.rt.toAdmins('routes:update', data);
  }

  /** Комиссия парка при завершении брони (оплата водителю наличными). */
  private async settle(b: Booking, trip: Trip) {
    const pct = trip.kind === 'INTERCITY'
      ? (await this.db.select({ p: directions.commissionPercent }).from(directions).where(eq(directions.id, trip.directionId!)))[0]?.p ?? 10
      : (await this.db.select({ p: lines.commissionPercent }).from(lines).where(eq(lines.id, trip.lineId!)))[0]?.p ?? 10;
    const fee = Math.round((b.price * pct) / 100);
    await this.wallet.driverTx(this.db, trip.driverId, 'COMMISSION', -fee, b.id,
      `${trip.kind === 'INTERCITY' ? 'Межгород' : 'Линия'}: бронь №${b.number}, комиссия ${pct}%`);
  }

  // ================================================================ межгород: каталог и рейсы для пассажира
  listDirections(all = false) {
    return this.db.select().from(directions).where(all ? undefined : eq(directions.active, true)).orderBy(asc(directions.sort), asc(directions.fromCity));
  }

  /** Рейсы направления на дату (по Ташкенту) со свободными местами. */
  async tripsFor(directionId: string, date?: string) {
    const [dir] = await this.db.select().from(directions).where(eq(directions.id, directionId));
    if (!dir) throw new NotFoundException('Направление не найдено');
    const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : tashkentDay(new Date());
    const start = new Date(`${day}T00:00:00+05:00`), end = new Date(start.getTime() + 86400_000);
    const rows = await this.db.select({ t: trips, name: users.name, rating: users.rating, car: cars })
      .from(trips).innerJoin(drivers, eq(drivers.id, trips.driverId)).innerJoin(users, eq(users.id, drivers.userId))
      .leftJoin(cars, eq(cars.driverId, drivers.id))
      .where(and(eq(trips.directionId, directionId), inArray(trips.status, ['SCHEDULED', 'BOARDING']),
        gte(trips.departAt, new Date(Math.max(start.getTime(), Date.now() - 30 * 60_000))), lt(trips.departAt, end)))
      .orderBy(asc(trips.departAt));
    const out = [];
    for (const r of rows) {
      const list = await this.tripBookings(r.t.id);
      const taken = this.takenSeats(r.t, list);
      out.push({
        id: r.t.id, departAt: r.t.departAt, seatsTotal: r.t.seatsTotal, taken,
        free: r.t.seatsTotal - taken.length, wholeCarAvailable: r.t.wholeCarAllowed && list.length === 0,
        driver: { name: (r.name ?? '').split(' ')[0], rating: r.rating },
        car: r.car ? { brand: r.car.brand, model: r.car.model, color: r.car.color, plate: r.car.plate } : null,
        comment: r.t.comment,
      });
    }
    return { direction: dir, date: day, trips: out };
  }

  /** Бронь межгорода: места (или вся машина) в рейсе; без рейса — заявка, которую берёт водитель или оператор. */
  async bookIntercity(clientId: string | null, dto: {
    directionId: string; tripId?: string; seats?: number[]; seatCount?: number; wholeCar?: boolean;
    pickup: Pt; dropoff?: Pt; passengerName?: string; passengerPhone?: string; comment?: string; wantedAt?: string;
  }) {
    const [dir] = await this.db.select().from(directions).where(and(eq(directions.id, dto.directionId), eq(directions.active, true)));
    if (!dir) throw new NotFoundException('Направление недоступно');
    // защита от «очереди» броней одного пассажира
    if (clientId) {
      const [{ n }] = await this.db.select({ n: sql<number>`count(*)::int` }).from(bookings)
        .where(and(eq(bookings.clientId, clientId), eq(bookings.kind, 'INTERCITY'), inArray(bookings.status, ['REQUESTED', 'BOOKED'])));
      if (n >= 3) throw new BadRequestException('У вас уже 3 активные брони межгорода');
    }
    const base = {
      kind: 'INTERCITY' as const, directionId: dir.id, clientId,
      pickupAddress: dto.pickup.address, pickupLat: dto.pickup.lat, pickupLng: dto.pickup.lng,
      dropoffAddress: dto.dropoff?.address, dropoffLat: dto.dropoff?.lat, dropoffLng: dto.dropoff?.lng,
      passengerName: dto.passengerName, passengerPhone: dto.passengerPhone, comment: dto.comment,
    };

    if (!dto.tripId) {
      // заявка без рейса
      const count = dto.wholeCar ? 4 : Math.min(Math.max(dto.seatCount ?? 1, 1), 7);
      const wanted = dto.wantedAt ? new Date(dto.wantedAt) : null;
      if (!wanted || isNaN(wanted.getTime()) || wanted.getTime() < Date.now() - 5 * 60_000 || wanted.getTime() > Date.now() + 14 * 86400_000)
        throw new BadRequestException('Укажите желаемое время выезда (в пределах 14 дней)');
      const [b] = await this.db.insert(bookings).values({ ...base, status: 'REQUESTED', seatCount: count, wholeCar: !!dto.wholeCar,
        wantedAt: wanted, price: dto.wholeCar ? dir.carPrice : dir.seatPrice * count }).returning();
      this.rt.server?.to('routes:intercity').emit('request:new', { id: b.id, direction: `${dir.fromCity} → ${dir.toCity}`, wantedAt: wanted, seats: count });
      this.rt.toAdmins('routes:update', { bookingId: b.id, status: b.status });
      return this.bookingView(b.id);
    }

    return this.lockTrip(dto.tripId, async () => {
      const [trip] = await this.db.select().from(trips).where(eq(trips.id, dto.tripId!));
      if (!trip || trip.directionId !== dir.id || !['SCHEDULED', 'BOARDING'].includes(trip.status)) throw new BadRequestException('Рейс недоступен');
      const list = await this.tripBookings(trip.id);
      const taken = this.takenSeats(trip, list);
      let seats: number[];
      let price: number;
      if (dto.wholeCar) {
        if (!trip.wholeCarAllowed) throw new BadRequestException('В этом рейсе нельзя выкупить всю машину');
        if (list.length) throw new ConflictException('В машине уже есть пассажиры — выберите места');
        seats = Array.from({ length: trip.seatsTotal }, (_, i) => i + 1);
        price = dir.carPrice;
      } else {
        const free = Array.from({ length: trip.seatsTotal }, (_, i) => i + 1).filter((x) => !taken.includes(x));
        if (dto.seats?.length) {
          seats = [...new Set(dto.seats)];
          if (seats.some((x) => x < 1 || x > trip.seatsTotal)) throw new BadRequestException('Неверный номер места');
          const busy = seats.filter((x) => taken.includes(x));
          if (busy.length) throw new ConflictException(`Место ${busy.join(', ')} уже занято — выберите другое`);
        } else {
          const n = Math.max(dto.seatCount ?? 1, 1);
          // без выбора — сначала задние места, переднее в последнюю очередь
          const order = [...free.filter((x) => x !== 1), ...free.filter((x) => x === 1)];
          if (order.length < n) throw new ConflictException(`Свободно мест: ${free.length}`);
          seats = order.slice(0, n);
        }
        price = seats.length * dir.seatPrice + (seats.includes(1) ? dir.frontSeatExtra : 0);
      }
      const [b] = await this.db.insert(bookings).values({ ...base, tripId: trip.id, seats, seatCount: seats.length, wholeCar: !!dto.wholeCar, price }).returning();
      const [cl] = clientId ? await this.db.select({ name: users.name, phone: users.phone }).from(users).where(eq(users.id, clientId)) : [null];
      await this.notifyDriver(trip.driverId, 'route:booking', {
        tripId: trip.id, bookingId: b.id,
        message: `Новая бронь: ${dto.wholeCar ? 'вся машина' : `мест ${seats.length} (${seats.join(', ')})`}, ${fmtSum(price)} — ${dto.passengerName || cl?.name || cl?.phone || ''}`,
      });
      return this.bookingView(b.id);
    });
  }

  // ================================================================ линии: каталог и бронь
  listLines(all = false) {
    return this.db.select().from(lines).where(all ? undefined : eq(lines.active, true)).orderBy(asc(lines.number));
  }

  /** Машины на линии: положение, направление, свободные места на участке пассажира и время подхода к его остановке. */
  async vehicles(lineId: string, q: { fromStop?: number; toStop?: number }) {
    const [line] = await this.db.select().from(lines).where(eq(lines.id, lineId));
    if (!line) throw new NotFoundException('Линия не найдена');
    const rows = await this.db.select({ t: trips, car: cars, rating: users.rating, name: users.name })
      .from(trips).innerJoin(drivers, eq(drivers.id, trips.driverId)).innerJoin(users, eq(users.id, drivers.userId))
      .leftJoin(cars, eq(cars.driverId, drivers.id))
      .where(and(eq(trips.lineId, lineId), eq(trips.status, 'ON_ROUTE')));
    const out = [];
    for (const r of rows) {
      const pos = await this.position(r.t.driverId);
      const stops = orderedStops(line, r.t.forward);
      const list = await this.tripBookings(r.t.id);
      const load = this.segmentLoad(r.t, list, stops.length);
      const onboard = load[r.t.stopIdx] ?? 0;
      let free: number | null = null, etaMin: number | null = null, suits = true;
      if (q.fromStop !== undefined && q.toStop !== undefined) {
        const a = toMove(line, r.t.forward, q.fromStop), b = toMove(line, r.t.forward, q.toStop);
        suits = a < b && a >= r.t.stopIdx; // едет в нужную сторону и ещё не проехал остановку
        if (suits) {
          free = this.freeOnSegment(r.t, load, a, b);
          etaMin = this.eta(stops, r.t.stopIdx, pos, a);
        }
      }
      out.push({
        tripId: r.t.id, forward: r.t.forward, towards: stops[stops.length - 1]?.name, stopIdx: toMove(line, r.t.forward, r.t.stopIdx),
        lat: pos?.lat ?? stops[r.t.stopIdx]?.lat, lng: pos?.lng ?? stops[r.t.stopIdx]?.lng, heading: pos?.heading ?? 0,
        seatsTotal: r.t.seatsTotal, onboard, free, etaMin, suits,
        car: r.car ? { brand: r.car.brand, model: r.car.model, color: r.car.color, plate: r.car.plate } : null,
        driver: { name: (r.name ?? '').split(' ')[0], rating: r.rating },
      });
    }
    out.sort((x, y) => Number(y.suits) - Number(x.suits) || (x.etaMin ?? 999) - (y.etaMin ?? 999));
    return { line, vehicles: out };
  }

  /** Время подхода: от текущего положения до следующей остановки и дальше по остановкам до нужной. */
  private eta(stops: Line['stops'], stopIdx: number, pos: { lat: number; lng: number } | null, target: number) {
    if (target < stopIdx) return null;
    let m = 0;
    let from = pos ?? stops[stopIdx];
    for (let i = stopIdx + (pos ? 1 : 0); i <= target; i++) {
      if (!stops[i]) break;
      m += haversineM(from.lat, from.lng, stops[i].lat, stops[i].lng) * 1.25;
      from = stops[i];
    }
    if (pos && target === stopIdx) m = haversineM(pos.lat, pos.lng, stops[target].lat, stops[target].lng) * 1.25;
    return Math.max(1, Math.round(m / LINE_SPEED_MPS / 60));
  }

  async bookLine(clientId: string | null, dto: { tripId: string; fromStop: number; toStop: number; seatCount?: number; walkIn?: boolean }) {
    return this.lockTrip(dto.tripId, async () => {
      const [trip] = await this.db.select().from(trips).where(eq(trips.id, dto.tripId));
      if (!trip || trip.kind !== 'LINE' || trip.status !== 'ON_ROUTE') throw new BadRequestException('Машина уже не на линии');
      const [line] = await this.db.select().from(lines).where(eq(lines.id, trip.lineId!));
      const n = line.stops.length;
      if (![dto.fromStop, dto.toStop].every((x) => Number.isInteger(x) && x >= 0 && x < n)) throw new BadRequestException('Неверная остановка');
      const a = dto.walkIn ? dto.fromStop : toMove(line, trip.forward, dto.fromStop);
      const b = dto.walkIn ? dto.toStop : toMove(line, trip.forward, dto.toStop);
      if (a >= b) throw new BadRequestException('Машина едет в другую сторону — выберите машину встречного направления');
      if (a < trip.stopIdx) throw new BadRequestException('Машина уже проехала вашу остановку');
      const count = Math.min(Math.max(dto.seatCount ?? 1, 1), trip.seatsTotal);
      const list = await this.tripBookings(trip.id);
      const free = this.freeOnSegment(trip, this.segmentLoad(trip, list, n), a, b);
      if (free < count) throw new ConflictException(free > 0 ? `На вашем участке свободно мест: ${free}` : 'Мест нет — выберите следующую машину');
      if (clientId) {
        const [dup] = await this.db.select({ id: bookings.id }).from(bookings)
          .where(and(eq(bookings.clientId, clientId), eq(bookings.kind, 'LINE'), eq(bookings.status, 'BOOKED')));
        if (dup) throw new BadRequestException('У вас уже есть бронь на линии — отмените её, чтобы выбрать другую машину');
      }
      const stops = orderedStops(line, trip.forward);
      const [bk] = await this.db.insert(bookings).values({
        kind: 'LINE', tripId: trip.id, lineId: line.id, clientId, seatCount: count, fromStop: a, toStop: b,
        pickupAddress: stops[a].name, pickupLat: stops[a].lat, pickupLng: stops[a].lng,
        dropoffAddress: stops[b].name, dropoffLat: stops[b].lat, dropoffLng: stops[b].lng,
        price: line.seatPrice * count, status: dto.walkIn ? 'BOARDED' : 'BOOKED', boardedAt: dto.walkIn ? new Date() : null,
      }).returning();
      if (!dto.walkIn) await this.notifyDriver(trip.driverId, 'route:booking', {
        tripId: trip.id, bookingId: bk.id, message: `Остановка «${stops[a].name}»: ${count} пасс. до «${stops[b].name}»`,
      });
      return this.bookingView(bk.id);
    });
  }

  // ================================================================ брони пассажира
  async bookingView(id: string) {
    const [r] = await this.db.select({ b: bookings, t: trips, dir: directions, line: lines })
      .from(bookings).leftJoin(trips, eq(trips.id, bookings.tripId))
      .leftJoin(directions, eq(directions.id, bookings.directionId)).leftJoin(lines, eq(lines.id, bookings.lineId))
      .where(eq(bookings.id, id));
    if (!r) throw new NotFoundException('Бронь не найдена');
    let driver = null;
    if (r.t) {
      const d = await this.driver(r.t.driverId);
      driver = { name: d.name, phone: d.phone, rating: d.rating, car: d.car ? { brand: d.car.brand, model: d.car.model, color: d.car.color, plate: d.car.plate } : null,
        position: ['BOARDING', 'ON_ROUTE'].includes(r.t.status) || (r.t.kind === 'INTERCITY' && r.t.departAt.getTime() - Date.now() < 3600_000) ? await this.position(r.t.driverId) : null };
    }
    // линия: индексы в брони — в порядке движения машины; отдаём названия остановок
    const ord = r.line && r.t ? orderedStops(r.line, r.t.forward) : null;
    return {
      ...r.b,
      title: r.dir ? `${r.dir.fromCity} → ${r.dir.toCity}` : r.line ? `Линия ${r.line.number}: ${r.line.name}` : '',
      fromName: ord ? ord[r.b.fromStop ?? 0]?.name ?? null : null,
      toName: ord ? ord[r.b.toStop ?? 0]?.name ?? null : null,
      trip: r.t ? { id: r.t.id, status: r.t.status, departAt: r.t.departAt, seatsTotal: r.t.seatsTotal } : null,
      driver,
    };
  }

  async myBookings(clientId: string) {
    const rows = await this.db.select({ id: bookings.id }).from(bookings).where(eq(bookings.clientId, clientId))
      .orderBy(desc(bookings.createdAt)).limit(50);
    return Promise.all(rows.map((r) => this.bookingView(r.id)));
  }

  async cancelByClient(clientId: string, id: string) {
    const [b] = await this.db.select().from(bookings).where(and(eq(bookings.id, id), eq(bookings.clientId, clientId)));
    if (!b) throw new NotFoundException('Бронь не найдена');
    if (!['REQUESTED', 'BOOKED'].includes(b.status)) throw new BadRequestException('Эту бронь уже нельзя отменить');
    const [u] = await this.db.update(bookings).set({ status: 'CANCELLED', cancelReason: 'отменил пассажир' }).where(eq(bookings.id, id)).returning();
    if (b.tripId) {
      const [t] = await this.db.select().from(trips).where(eq(trips.id, b.tripId));
      if (t) await this.notifyDriver(t.driverId, 'route:booking', { tripId: t.id, bookingId: id, message: `Пассажир отменил бронь №${b.number}` });
    }
    this.rt.toAdmins('routes:update', { bookingId: id, status: u.status });
    return { ok: true };
  }

  // ================================================================ водитель: положение
  async position(driverId: string): Promise<{ lat: number; lng: number; heading: number; at: number } | null> {
    const raw = await this.redis.get(`route:pos:${driverId}`);
    return raw ? JSON.parse(raw) : null;
  }

  /** Положение машины «Маршрута». Для линии — автоматически отмечает прибытие на остановки. */
  async location(driverId: string, p: { lat: number; lng: number; heading?: number }) {
    await this.redis.set(`route:pos:${driverId}`, JSON.stringify({ lat: p.lat, lng: p.lng, heading: p.heading ?? 0, at: Date.now() }), 'EX', 600);
    const [t] = await this.db.select().from(trips).where(and(eq(trips.driverId, driverId), eq(trips.kind, 'LINE'), eq(trips.status, 'ON_ROUTE')));
    if (t) {
      const [line] = await this.db.select().from(lines).where(eq(lines.id, t.lineId!));
      const stops = orderedStops(line, t.forward);
      // следующая остановка достигнута (с запасом на одну пропущенную)
      for (let i = t.stopIdx + 1; i <= Math.min(t.stopIdx + 2, stops.length - 1); i++)
        if (haversineM(p.lat, p.lng, stops[i].lat, stops[i].lng) < STOP_RADIUS_M) { await this.arriveStop(driverId, i); break; }
    }
    return { ok: true };
  }

  // ================================================================ водитель: межгород
  async createTrip(driverId: string, dto: { directionId: string; departAt: string; seatsTotal?: number; wholeCarAllowed?: boolean; comment?: string }, byOperator = false) {
    // и водитель, и оператор: рейс межгорода — только водителю с услугой «Межгород»
    const d = await this.driver(driverId, 'INTERCITY');
    void byOperator;
    const [dir] = await this.db.select().from(directions).where(eq(directions.id, dto.directionId));
    if (!dir) throw new NotFoundException('Направление не найдено');
    const at = new Date(dto.departAt);
    if (isNaN(at.getTime()) || at.getTime() < Date.now() - 5 * 60_000 || at.getTime() > Date.now() + 14 * 86400_000)
      throw new BadRequestException('Время выезда — от текущего момента до 14 дней вперёд');
    const seats = Math.min(dto.seatsTotal ?? d.car?.seats ?? 4, d.car?.seats ?? 4);
    // не два рейса одновременно: пересечение с [выезд, выезд + время в пути + 1 ч]
    const span = (dir.durationMin + 60) * 60_000;
    const [clash] = await this.db.select({ id: trips.id }).from(trips)
      .where(and(eq(trips.driverId, driverId), inArray(trips.status, ['SCHEDULED', 'BOARDING', 'ON_ROUTE']),
        gte(trips.departAt, new Date(at.getTime() - span)), lte(trips.departAt, new Date(at.getTime() + span))));
    if (clash) throw new ConflictException('В это время у вас уже есть рейс');
    const [t] = await this.db.insert(trips).values({ kind: 'INTERCITY', directionId: dir.id, driverId, departAt: at, seatsTotal: seats,
      wholeCarAllowed: dto.wholeCarAllowed ?? true, comment: dto.comment }).returning();
    this.rt.toAdmins('routes:update', { tripId: t.id });
    return t;
  }

  async openRequests() {
    return this.db.select({ b: bookings, dir: directions, phone: users.phone, name: users.name }).from(bookings)
      .innerJoin(directions, eq(directions.id, bookings.directionId)).leftJoin(users, eq(users.id, bookings.clientId))
      .where(and(eq(bookings.status, 'REQUESTED'), isNull(bookings.tripId), gte(bookings.wantedAt, new Date(Date.now() - 3600_000))))
      .orderBy(asc(bookings.wantedAt)).limit(100)
      .then((rows) => rows.map((r) => ({ ...r.b, title: `${r.dir.fromCity} → ${r.dir.toCity}`, client: r.b.passengerName || r.name || 'Пассажир' })));
  }

  /** Водитель (или оператор за водителя) берёт заявку: создаётся рейс и бронь привязывается к нему. */
  async takeRequest(driverId: string, bookingId: string, departAt?: string, byOperator = false) {
    const unlock = await this.redis.lock(`req:${bookingId}`, 5000);
    if (!unlock) throw new ConflictException('Заявку сейчас берёт другой водитель');
    try {
      const [b] = await this.db.select().from(bookings).where(eq(bookings.id, bookingId));
      if (!b || b.status !== 'REQUESTED' || b.tripId) throw new ConflictException('Заявку уже взял другой водитель');
      const trip = await this.createTrip(driverId, { directionId: b.directionId!, departAt: departAt ?? b.wantedAt!.toISOString() }, byOperator);
      const seats = b.wholeCar ? Array.from({ length: trip.seatsTotal }, (_, i) => i + 1) : Array.from({ length: Math.min(b.seatCount, trip.seatsTotal) }, (_, i) => i + 2 <= trip.seatsTotal ? i + 2 : 1);
      const [u] = await this.db.update(bookings).set({ tripId: trip.id, status: 'BOOKED', seats, seatCount: seats.length }).where(eq(bookings.id, bookingId)).returning();
      const d = await this.driver(driverId);
      const when = trip.departAt.toLocaleString('ru-RU', { timeZone: 'Asia/Tashkent', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      const text = `Водитель найден: ${d.name ?? ''}, ${[d.car?.color, d.car?.brand, d.car?.model].filter(Boolean).join(' ')} ${d.car?.plate ?? ''}. Выезд ${when}.`;
      await this.notifyClient(u, 'Поездка подтверждена', text);
      const phone = b.passengerPhone || (b.clientId ? (await this.db.select({ p: users.phone }).from(users).where(eq(users.id, b.clientId)))[0]?.p : null);
      if (phone) await this.sms.send(phone, `SuperTaxi: ${text} Тел. водителя ${d.phone}`, { kind: 'NOTICE', ttlSec: 3600 }).catch(() => null);
      this.rt.server?.to('routes:intercity').emit('request:taken', { id: bookingId });
      return { trip, booking: await this.bookingView(bookingId) };
    } finally { await unlock(); }
  }

  async myTrips(driverId: string) {
    const rows = await this.db.select({ t: trips, dir: directions, line: lines }).from(trips)
      .leftJoin(directions, eq(directions.id, trips.directionId)).leftJoin(lines, eq(lines.id, trips.lineId))
      .where(and(eq(trips.driverId, driverId), or(inArray(trips.status, ['SCHEDULED', 'BOARDING', 'ON_ROUTE']),
        gte(trips.finishedAt, new Date(Date.now() - 24 * 3600_000)))))
      .orderBy(asc(trips.departAt));
    return Promise.all(rows.map((r) => this.tripView(r.t.id)));
  }

  async tripView(tripId: string) {
    const [r] = await this.db.select({ t: trips, dir: directions, line: lines }).from(trips)
      .leftJoin(directions, eq(directions.id, trips.directionId)).leftJoin(lines, eq(lines.id, trips.lineId))
      .where(eq(trips.id, tripId));
    if (!r) throw new NotFoundException('Рейс не найден');
    const list = await this.db.select({ b: bookings, name: users.name, phone: users.phone }).from(bookings)
      .leftJoin(users, eq(users.id, bookings.clientId))
      .where(and(eq(bookings.tripId, tripId), ne(bookings.status, 'CANCELLED'))).orderBy(asc(bookings.createdAt));
    const active = list.filter((x) => (ACTIVE_BOOKING as readonly string[]).includes(x.b.status)).map((x) => x.b);
    const base = {
      ...r.t, title: r.dir ? `${r.dir.fromCity} → ${r.dir.toCity}` : r.line ? `Линия ${r.line.number}: ${r.line.name}` : '',
      bookings: list.map((x) => ({ ...x.b, name: x.b.passengerName || x.name || (x.b.clientId ? 'Пассажир' : 'Без приложения'), phone: x.b.passengerPhone || x.phone })),
      revenue: active.reduce((a, b) => a + b.price, 0),
    };
    if (r.t.kind === 'INTERCITY') return { ...base, taken: this.takenSeats(r.t, active), direction: r.dir };
    const stops = orderedStops(r.line!, r.t.forward);
    const load = this.segmentLoad(r.t, active, stops.length);
    return {
      ...base, line: r.line, stops: stops.map((s, i) => ({
        ...s, idx: i, passed: i < r.t.stopIdx, current: i === r.t.stopIdx,
        pickups: active.filter((b) => b.fromStop === i && b.status === 'BOOKED').reduce((a, b) => a + b.seatCount, 0),
        dropoffs: active.filter((b) => b.toStop === i && b.status === 'BOARDED').reduce((a, b) => a + b.seatCount, 0),
      })),
      onboard: load[r.t.stopIdx] ?? 0, load,
    };
  }

  private async ownTrip(driverId: string, tripId: string) {
    const [t] = await this.db.select().from(trips).where(and(eq(trips.id, tripId), eq(trips.driverId, driverId)));
    if (!t) throw new NotFoundException('Рейс не найден');
    return t;
  }

  async startTrip(driverId: string, tripId: string) {
    const t = await this.ownTrip(driverId, tripId);
    if (!['SCHEDULED', 'BOARDING'].includes(t.status)) throw new BadRequestException('Рейс уже в пути или завершён');
    await this.db.update(trips).set({ status: 'ON_ROUTE', startedAt: new Date() }).where(eq(trips.id, tripId));
    for (const b of await this.tripBookings(tripId))
      if (b.status === 'BOOKED') await this.notifyClient(b, 'Водитель выехал', 'Водитель выехал по рейсу. Следите за машиной в приложении.');
    return this.tripView(tripId);
  }

  async board(driverId: string, bookingId: string, noShow = false) {
    const [b] = await this.db.select().from(bookings).where(eq(bookings.id, bookingId));
    if (!b?.tripId) throw new NotFoundException('Бронь не найдена');
    const t = await this.ownTrip(driverId, b.tripId);
    if (b.status !== 'BOOKED') throw new BadRequestException('Пассажир уже отмечен');
    const [u] = await this.db.update(bookings).set(noShow ? { status: 'NO_SHOW' } : { status: 'BOARDED', boardedAt: new Date() })
      .where(eq(bookings.id, bookingId)).returning();
    if (noShow) await this.notifyClient(u, 'Бронь отменена', 'Водитель отметил, что вы не пришли к машине. Бронь отменена.');
    else this.rt.toAdmins('routes:update', { bookingId, status: u.status });
    return this.tripView(t.id);
  }

  /** Завершение рейса межгорода: севшие — выполнены (комиссия), не севшие — неявка. */
  async finishTrip(driverId: string | null, tripId: string) {
    const [t] = await this.db.select().from(trips).where(driverId ? and(eq(trips.id, tripId), eq(trips.driverId, driverId)) : eq(trips.id, tripId));
    if (!t) throw new NotFoundException('Рейс не найден');
    if (t.status !== 'ON_ROUTE') throw new BadRequestException('Сначала начните рейс');
    for (const b of await this.tripBookings(tripId)) {
      if (b.status === 'BOARDED') {
        const [u] = await this.db.update(bookings).set({ status: 'DONE', doneAt: new Date() }).where(eq(bookings.id, b.id)).returning();
        await this.settle(u, t);
        await this.notifyClient(u, 'Поездка завершена', 'Спасибо, что выбрали SuperTaxi!');
      } else if (b.status === 'BOOKED') {
        const [u] = await this.db.update(bookings).set({ status: 'NO_SHOW' }).where(eq(bookings.id, b.id)).returning();
        await this.notifyClient(u, 'Бронь закрыта', 'Рейс завершён без вас (неявка).');
      }
    }
    await this.db.update(trips).set({ status: 'FINISHED', finishedAt: new Date() }).where(eq(trips.id, tripId));
    this.rt.toAdmins('routes:update', { tripId });
    return this.tripView(tripId);
  }

  async cancelTrip(driverId: string | null, tripId: string, reason: string) {
    const [t] = await this.db.select().from(trips).where(driverId ? and(eq(trips.id, tripId), eq(trips.driverId, driverId)) : eq(trips.id, tripId));
    if (!t) throw new NotFoundException('Рейс не найден');
    if (!['SCHEDULED', 'BOARDING'].includes(t.status)) throw new BadRequestException('Рейс уже в пути — завершите его');
    await this.db.update(trips).set({ status: 'CANCELLED', finishedAt: new Date(), comment: reason }).where(eq(trips.id, tripId));
    for (const b of await this.tripBookings(tripId)) {
      // пассажир не теряет поездку: бронь возвращается в заявки, её может взять другой водитель
      const [u] = await this.db.update(bookings).set({ status: 'REQUESTED', tripId: null, wantedAt: t.departAt, seats: [] }).where(eq(bookings.id, b.id)).returning();
      await this.notifyClient(u, 'Рейс отменён', `Водитель отменил рейс (${reason}). Ваша заявка передана другим водителям.`);
    }
    this.rt.toAdmins('routes:update', { tripId });
    return { ok: true };
  }

  // ================================================================ водитель: линия
  async startLine(driverId: string, forward: boolean) {
    const d = await this.driver(driverId, 'LINE');
    if (!d.d.lineId) throw new ForbiddenException('Оператор ещё не закрепил за вами линию');
    const [line] = await this.db.select().from(lines).where(and(eq(lines.id, d.d.lineId), eq(lines.active, true)));
    if (!line) throw new BadRequestException('Линия отключена оператором');
    const [busy] = await this.db.select({ id: trips.id }).from(trips).where(and(eq(trips.driverId, driverId), eq(trips.status, 'ON_ROUTE')));
    if (busy) throw new ConflictException('Завершите текущий рейс');
    // старт — с ближайшей к машине остановки в выбранном направлении
    const stops = orderedStops(line, forward);
    const pos = await this.position(driverId);
    let idx = 0;
    if (pos) {
      let best = Infinity;
      stops.forEach((s, i) => { const m = haversineM(pos.lat, pos.lng, s.lat, s.lng); if (i < stops.length - 1 && m < best) { best = m; idx = i; } });
    }
    const [t] = await this.db.insert(trips).values({ kind: 'LINE', lineId: line.id, forward, driverId, departAt: new Date(), status: 'ON_ROUTE',
      startedAt: new Date(), seatsTotal: d.car?.seats ?? 4, stopIdx: idx, wholeCarAllowed: false }).returning();
    this.rt.toAdmins('routes:update', { tripId: t.id });
    return this.tripView(t.id);
  }

  async currentLine(driverId: string) {
    const [t] = await this.db.select({ id: trips.id }).from(trips).where(and(eq(trips.driverId, driverId), eq(trips.kind, 'LINE'), eq(trips.status, 'ON_ROUTE')));
    return t ? this.tripView(t.id) : null;
  }

  /** Прибытие на остановку: вышедшие — выполнены, проехавшие мимо брони — неявка. */
  async arriveStop(driverId: string, stopIdx: number) {
    const [t] = await this.db.select().from(trips).where(and(eq(trips.driverId, driverId), eq(trips.kind, 'LINE'), eq(trips.status, 'ON_ROUTE')));
    if (!t) throw new BadRequestException('Вы не на линии');
    const [line] = await this.db.select().from(lines).where(eq(lines.id, t.lineId!));
    if (stopIdx <= t.stopIdx || stopIdx >= line.stops.length) return this.tripView(t.id);
    await this.db.update(trips).set({ stopIdx }).where(eq(trips.id, t.id));
    for (const b of await this.tripBookings(t.id)) {
      if (b.status === 'BOARDED' && (b.toStop ?? 0) <= stopIdx) {
        const [u] = await this.db.update(bookings).set({ status: 'DONE', doneAt: new Date() }).where(eq(bookings.id, b.id)).returning();
        await this.settle(u, t);
        if (u.clientId) await this.notifyClient(u, 'Поездка завершена', 'Спасибо, что выбрали SuperTaxi!');
      } else if (b.status === 'BOOKED' && (b.fromStop ?? 0) < stopIdx) {
        const [u] = await this.db.update(bookings).set({ status: 'NO_SHOW' }).where(eq(bookings.id, b.id)).returning();
        await this.notifyClient(u, 'Машина проехала остановку', 'Вас не было на остановке — бронь закрыта. Выберите следующую машину.');
      }
    }
    // последняя остановка — проход завершён
    if (stopIdx === line.stops.length - 1) await this.finishLine(driverId);
    this.rt.toAdmins('routes:update', { tripId: t.id });
    return this.tripView(t.id);
  }

  async walkIn(driverId: string, toStop: number, count: number) {
    const t = await this.currentLine(driverId);
    if (!t) throw new BadRequestException('Вы не на линии');
    return this.bookLine(null, { tripId: t.id, fromStop: t.stopIdx, toStop, seatCount: count, walkIn: true });
  }

  async finishLine(driverId: string) {
    const [t] = await this.db.select().from(trips).where(and(eq(trips.driverId, driverId), eq(trips.kind, 'LINE'), eq(trips.status, 'ON_ROUTE')));
    if (!t) return { ok: true };
    for (const b of await this.tripBookings(t.id)) {
      if (b.status === 'BOARDED') {
        const [u] = await this.db.update(bookings).set({ status: 'DONE', doneAt: new Date() }).where(eq(bookings.id, b.id)).returning();
        await this.settle(u, t);
      } else if (b.status === 'BOOKED') {
        const [u] = await this.db.update(bookings).set({ status: 'CANCELLED', cancelReason: 'машина завершила рейс' }).where(eq(bookings.id, b.id)).returning();
        await this.notifyClient(u, 'Бронь отменена', 'Машина завершила рейс. Выберите другую машину на линии.');
      }
    }
    await this.db.update(trips).set({ status: 'FINISHED', finishedAt: new Date() }).where(eq(trips.id, t.id));
    this.rt.toAdmins('routes:update', { tripId: t.id });
    return { ok: true };
  }

  // ================================================================ панель
  async adminTrips(q: { date?: string; kind?: string }) {
    const day = q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : tashkentDay(new Date());
    const start = new Date(`${day}T00:00:00+05:00`), end = new Date(start.getTime() + 86400_000);
    const rows = await this.db.select({ id: trips.id }).from(trips)
      .where(and(q.kind ? eq(trips.kind, q.kind as any) : undefined,
        or(and(gte(trips.departAt, start), lt(trips.departAt, end)), eq(trips.status, 'ON_ROUTE'))))
      .orderBy(asc(trips.departAt)).limit(300);
    const out = [];
    for (const r of rows) out.push(await this.adminTrip(r.id));
    return { date: day, trips: out };
  }

  /** Рейс для панели: как у водителя + данные водителя. */
  async adminTrip(id: string) {
    const v: any = await this.tripView(id);
    const d = await this.driver(v.driverId);
    return { ...v, driver: { id: v.driverId, name: d.name, phone: d.phone, car: d.car ? `${d.car.color} ${d.car.brand} ${d.car.model} · ${d.car.plate}` : '' } };
  }

  async adminBookings(q: { status?: string; kind?: string }) {
    return this.db.select({ b: bookings, dir: directions, line: lines, phone: users.phone, name: users.name }).from(bookings)
      .leftJoin(directions, eq(directions.id, bookings.directionId)).leftJoin(lines, eq(lines.id, bookings.lineId))
      .leftJoin(users, eq(users.id, bookings.clientId))
      .where(and(q.status ? inArray(bookings.status, q.status.split(',') as any) : undefined, q.kind ? eq(bookings.kind, q.kind as any) : undefined))
      .orderBy(desc(bookings.createdAt)).limit(300)
      .then((rows) => rows.map((r) => ({ ...r.b, title: r.dir ? `${r.dir.fromCity} → ${r.dir.toCity}` : r.line ? `Линия ${r.line.number}` : '',
        client: r.b.passengerName || r.name || (r.b.clientId ? r.phone : 'без приложения'), clientPhone: r.b.passengerPhone || r.phone })));
  }

  async stats() {
    const day = new Date(`${tashkentDay(new Date())}T00:00:00+05:00`);
    const [s] = await this.db.select({
      bookings: sql<number>`count(*)::int`,
      intercity: sql<number>`count(*) filter (where ${bookings.kind} = 'INTERCITY')::int`,
      line: sql<number>`count(*) filter (where ${bookings.kind} = 'LINE')::int`,
      requests: sql<number>`count(*) filter (where ${bookings.status} = 'REQUESTED')::int`,
      revenue: sql<number>`coalesce(sum(${bookings.price}) filter (where ${bookings.status} = 'DONE'), 0)::int`,
    }).from(bookings).where(gte(bookings.createdAt, day));
    const [{ onLine }] = await this.db.select({ onLine: sql<number>`count(*)::int` }).from(trips).where(and(eq(trips.kind, 'LINE'), eq(trips.status, 'ON_ROUTE')));
    const [{ pending }] = await this.db.select({ pending: sql<number>`count(*)::int` }).from(bookings).where(eq(bookings.status, 'REQUESTED'));
    return { ...s, onLine, requestsOpen: pending };
  }

  /** Просроченные заявки и забытые рейсы. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async housekeeping() {
    // заявка без водителя через 2 часа после желаемого времени — отменяется с уведомлением
    const stale = await this.db.update(bookings).set({ status: 'CANCELLED', cancelReason: 'не нашёлся водитель' })
      .where(and(eq(bookings.status, 'REQUESTED'), lt(bookings.wantedAt, new Date(Date.now() - 2 * 3600_000)))).returning();
    for (const b of stale) await this.notifyClient(b, 'Заявка закрыта', 'К сожалению, водитель на это время не нашёлся. Оставьте новую заявку или выберите рейс.');
    // проход по линии без движения больше 3 часов — завершается
    const old = await this.db.select().from(trips).where(and(eq(trips.kind, 'LINE'), eq(trips.status, 'ON_ROUTE'), lt(trips.startedAt, new Date(Date.now() - 3 * 3600_000))));
    for (const t of old) await this.finishLine(t.driverId);
  }
}
