// Лицензия на такси (разрешение на перевозку пассажиров).
//
// Процесс:
//   1. Водитель в приложении («Документы» → «Лицензия на такси») вводит номер, срок действия и фотографирует лицензию.
//      Статус → PENDING, операторы получают событие license:new.
//   2. Оператор в админ-панели («Лицензии») сверяет фото с номером и сроком, при необходимости исправляет их
//      и подтверждает (APPROVED) или отклоняет с причиной (REJECTED). Водитель получает push, Telegram и событие в приложение.
//   3. Без подтверждённой и действующей лицензии водитель не может выйти на линию (настройка requireTaxiLicense).
//   4. Ежечасная проверка: за taxiLicenseWarnDays / 7 / 3 / 1 день до окончания — предупреждение водителю;
//      после окончания срока статус EXPIRED и водитель снимается с линии (если не везёт пассажира).
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Logger, NotFoundException, Param, Post, Query,
  UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Cron, CronExpression } from '@nestjs/schedule';
import { IsDateString, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { mkdirSync, writeFileSync } from 'fs';
import { extname, join } from 'path';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb, RedisService, SettingsService } from '../common/infra';
import { PushService } from '../notifications/notifications';
import { RealtimeService } from '../core/realtime';
import { PresenceService } from '../core/presence.service';
import { TelegramService } from '../finance/telegram.service';
import { cars, driverDocuments, drivers, users } from '../db/schema';
import { licenseBlockReason, normalizeLicense } from '../common/license';
/** Расширение берём из проверенного типа, а не из имени файла клиента (иначе можно подложить .html/.svg). */
const IMG_EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic' };

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? join(process.cwd(), 'uploads');
const DAY = 24 * 3600 * 1000;

class SubmitDto {
  @IsString() @MaxLength(40) number: string;
  @IsDateString() expiresAt: string;
}
class ReviewDto {
  @IsIn(['APPROVED', 'REJECTED']) status: 'APPROVED' | 'REJECTED';
  @IsOptional() @IsString() @MaxLength(300) comment?: string;
  @IsOptional() @IsString() @MaxLength(40) number?: string;
  @IsOptional() @IsDateString() expiresAt?: string;
}

const daysLeft = (d: Date | null) => (d ? Math.ceil((d.getTime() - Date.now()) / DAY) : null);

@Injectable()
export class TaxiLicenseService {
  private log = new Logger('TaxiLicense');
  constructor(
    @InjectDb() private db: DB, private rt: RealtimeService, private push: PushService, private tg: TelegramService,
    private presence: PresenceService, private settings: SettingsService, private redis: RedisService,
  ) {}

  async notify(driverId: string, title: string, text: string) {
    const [u] = await this.db.select({ userId: users.id, fcm: users.fcmToken, status: drivers.taxiLicenseStatus })
      .from(drivers).innerJoin(users, eq(users.id, drivers.userId)).where(eq(drivers.id, driverId));
    if (!u) return;
    await this.push.send(u.fcm, title, text, { type: 'taxi_license' }).catch(() => null);
    await this.tg.notifyDriver(driverId, `<b>${title}</b>\n${text}`).catch(() => null);
    this.rt.toUser(u.userId, 'license:update', { status: u.status, message: text });
  }

  async mine(driverId: string) {
    const [d] = await this.db.select().from(drivers).where(eq(drivers.id, driverId));
    if (!d) throw new NotFoundException();
    const [doc] = await this.db.select({ id: driverDocuments.id }).from(driverDocuments)
      .where(and(eq(driverDocuments.driverId, driverId), eq(driverDocuments.type, 'TAXI_LICENSE')));
    const s = await this.settings.get();
    return {
      required: s.requireTaxiLicense, number: d.taxiLicenseNumber, expiresAt: d.taxiLicenseExpiresAt,
      status: d.taxiLicenseStatus, comment: d.taxiLicenseComment, hasPhoto: !!doc,
      daysLeft: daysLeft(d.taxiLicenseExpiresAt), blockReason: s.requireTaxiLicense ? licenseBlockReason(d) : null,
    };
  }

  async submit(driverId: string, dto: SubmitDto, file?: Express.Multer.File) {
    const number = normalizeLicense(dto.number);
    if (number.length < 3) throw new BadRequestException('Укажите номер лицензии');
    const expires = new Date(`${dto.expiresAt.slice(0, 10)}T23:59:59+05:00`); // действует до конца дня по Ташкенту
    if (isNaN(expires.getTime()) || expires.getTime() < Date.now()) throw new BadRequestException('Срок действия лицензии уже истёк');
    if (expires.getTime() > Date.now() + 15 * 365 * DAY) throw new BadRequestException('Проверьте срок действия лицензии');
    const [hasDoc] = await this.db.select({ id: driverDocuments.id }).from(driverDocuments)
      .where(and(eq(driverDocuments.driverId, driverId), eq(driverDocuments.type, 'TAXI_LICENSE')));
    if (!file && !hasDoc) throw new BadRequestException('Сфотографируйте лицензию');
    if (file) {
      if (!/^image\/(jpeg|png|webp|heic)$/.test(file.mimetype)) throw new BadRequestException('Нужна фотография JPG/PNG');
      const dir = join(UPLOAD_DIR, 'drivers', driverId);
      mkdirSync(dir, { recursive: true });
      const name = `TAXI_LICENSE_${Date.now()}${IMG_EXT[file.mimetype] ?? '.jpg'}`;
      writeFileSync(join(dir, name), file.buffer);
      const path = join('drivers', driverId, name);
      await this.db.insert(driverDocuments).values({ driverId, type: 'TAXI_LICENSE', path })
        .onConflictDoUpdate({ target: [driverDocuments.driverId, driverDocuments.type], set: { path, status: 'PENDING', comment: null, createdAt: new Date() } });
    } else {
      await this.db.update(driverDocuments).set({ status: 'PENDING', comment: null })
        .where(and(eq(driverDocuments.driverId, driverId), eq(driverDocuments.type, 'TAXI_LICENSE')));
    }
    await this.db.update(drivers).set({
      taxiLicenseNumber: number, taxiLicenseExpiresAt: expires, taxiLicenseStatus: 'PENDING', taxiLicenseComment: null,
      taxiLicenseSubmittedAt: new Date(), taxiLicenseReviewedAt: null, taxiLicenseReviewedBy: null, taxiLicenseWarnedDays: null,
    }).where(eq(drivers.id, driverId));
    this.rt.toAdmins('license:new', { driverId, number });
    return this.mine(driverId);
  }

  async list(status?: string) {
    const s = await this.settings.get();
    const conds = [];
    if (status === 'NONE') conds.push(isNull(drivers.taxiLicenseStatus));
    else if (status === 'EXPIRING') conds.push(eq(drivers.taxiLicenseStatus, 'APPROVED'),
      lt(drivers.taxiLicenseExpiresAt, new Date(Date.now() + s.taxiLicenseWarnDays * DAY)));
    else if (status) conds.push(inArray(drivers.taxiLicenseStatus, status.split(',') as any));
    const rows = await this.db.select({
      driverId: drivers.id, name: users.name, phone: users.phone, driverStatus: drivers.status, online: drivers.online,
      plate: cars.plate, car: sql<string>`concat_ws(' ', ${cars.color}, ${cars.brand}, ${cars.model})`,
      number: drivers.taxiLicenseNumber, expiresAt: drivers.taxiLicenseExpiresAt, status: drivers.taxiLicenseStatus,
      comment: drivers.taxiLicenseComment, submittedAt: drivers.taxiLicenseSubmittedAt, reviewedAt: drivers.taxiLicenseReviewedAt,
      // Внутри подзапроса колонки внешней таблицы пишутся с именем таблицы: ${drivers.id} в drizzle даёт голое "id",
      // и Postgres берёт его из таблицы подзапроса (dd.id, d2.id) — подзапрос молча возвращал не то.
      reviewedBy: sql<string | null>`(select r.name from users r where r.id = "drivers"."taxi_license_reviewed_by")`,
      docId: sql<string | null>`(select dd.id from driver_documents dd where dd.driver_id = "drivers"."id" and dd.type = 'TAXI_LICENSE' order by dd.created_at desc limit 1)`,
      // тот же номер лицензии у другого водителя — повод присмотреться
      duplicate: sql<boolean>`exists(select 1 from drivers d2 where d2.id <> "drivers"."id" and d2.taxi_license_number = "drivers"."taxi_license_number")`,
    }).from(drivers).innerJoin(users, eq(users.id, drivers.userId)).leftJoin(cars, eq(cars.driverId, drivers.id))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(sql`case ${drivers.taxiLicenseStatus} when 'PENDING' then 0 when 'EXPIRED' then 1 when 'REJECTED' then 2 else 3 end`,
        desc(drivers.taxiLicenseSubmittedAt)).limit(500);
    const [counts] = await this.db.select({
      pending: sql<number>`count(*) filter (where ${drivers.taxiLicenseStatus} = 'PENDING')::int`,
      expired: sql<number>`count(*) filter (where ${drivers.taxiLicenseStatus} = 'EXPIRED')::int`,
      none: sql<number>`count(*) filter (where ${drivers.taxiLicenseStatus} is null)::int`,
      expiring: sql<number>`count(*) filter (where ${drivers.taxiLicenseStatus} = 'APPROVED' and ${drivers.taxiLicenseExpiresAt} < ${new Date(Date.now() + s.taxiLicenseWarnDays * DAY)})::int`,
    }).from(drivers);
    return { counts, items: rows.map((r) => ({ ...r, daysLeft: daysLeft(r.expiresAt) })) };
  }

  async review(driverId: string, reviewer: string, dto: ReviewDto) {
    const [d] = await this.db.select().from(drivers).where(eq(drivers.id, driverId));
    if (!d) throw new NotFoundException('Водитель не найден');
    const number = dto.number ? normalizeLicense(dto.number) : d.taxiLicenseNumber;
    const expires = dto.expiresAt ? new Date(`${dto.expiresAt.slice(0, 10)}T23:59:59+05:00`) : d.taxiLicenseExpiresAt;
    if (dto.status === 'APPROVED') {
      if (!number) throw new BadRequestException('Укажите номер лицензии');
      if (!expires || expires.getTime() < Date.now()) throw new BadRequestException('Укажите действующий срок лицензии');
    } else if (!dto.comment?.trim()) throw new BadRequestException('Укажите причину отказа — её увидит водитель');
    await this.db.update(drivers).set({
      taxiLicenseNumber: number, taxiLicenseExpiresAt: expires, taxiLicenseStatus: dto.status,
      taxiLicenseComment: dto.status === 'REJECTED' ? dto.comment!.trim() : null,
      taxiLicenseReviewedAt: new Date(), taxiLicenseReviewedBy: reviewer, taxiLicenseWarnedDays: null,
      taxiLicenseSubmittedAt: d.taxiLicenseSubmittedAt ?? new Date(),
    }).where(eq(drivers.id, driverId));
    await this.db.update(driverDocuments).set({ status: dto.status, comment: dto.status === 'REJECTED' ? dto.comment : null })
      .where(and(eq(driverDocuments.driverId, driverId), eq(driverDocuments.type, 'TAXI_LICENSE')));
    if (dto.status === 'APPROVED') {
      await this.notify(driverId, 'Лицензия подтверждена',
        `Лицензия на такси ${number} действует до ${expires!.toLocaleDateString('ru-RU', { timeZone: 'Asia/Tashkent' })}. Можно выходить на линию.`);
    } else {
      await this.kickOffline(driverId);
      await this.notify(driverId, 'Лицензия отклонена', `${dto.comment!.trim()}. Загрузите лицензию заново в разделе «Документы».`);
    }
    this.rt.toAdmins('license:update', { driverId, status: dto.status });
    return { ok: true, status: dto.status };
  }

  /** Снять с линии, если водитель не выполняет заказ; иначе — после завершения (следующая проверка). */
  private async kickOffline(driverId: string) {
    const s = await this.settings.get();
    if (!s.requireTaxiLicense) return false;
    const st = await this.redis.hgetall(`driver:state:${driverId}`);
    if (!st || !Object.keys(st).length || st.order || st.next) return false;
    await this.presence.goOffline(driverId).catch(() => null);
    return true;
  }

  /** Окончание срока и предупреждения. Повторный запуск безопасен: каждое предупреждение отправляется один раз. */
  @Cron(CronExpression.EVERY_HOUR)
  async checkExpiry() {
    const s = await this.settings.get();
    const now = new Date();
    const expired = await this.db.update(drivers).set({ taxiLicenseStatus: 'EXPIRED' })
      .where(and(eq(drivers.taxiLicenseStatus, 'APPROVED'), lt(drivers.taxiLicenseExpiresAt, now)))
      .returning({ id: drivers.id, number: drivers.taxiLicenseNumber });
    for (const d of expired) {
      await this.notify(d.id, 'Срок лицензии истёк',
        `Лицензия на такси ${d.number ?? ''} больше не действует. Загрузите новую в разделе «Документы» — до проверки оператором выход на линию закрыт.`);
      this.rt.toAdmins('license:update', { driverId: d.id, status: 'EXPIRED' });
    }
    // водители с истёкшей лицензией, которые ещё на линии (например, везли пассажира в момент окончания)
    if (s.requireTaxiLicense) {
      const stillOnline = await this.db.select({ id: drivers.id }).from(drivers)
        .where(and(eq(drivers.online, true), sql`${drivers.taxiLicenseStatus} is distinct from 'APPROVED'`));
      for (const d of stillOnline) await this.kickOffline(d.id);
    }
    // предупреждения: пороги warnDays, 7, 3, 1 — каждый один раз
    const thresholds = [...new Set([s.taxiLicenseWarnDays, 7, 3, 1])].filter((x) => x > 0 && x <= s.taxiLicenseWarnDays).sort((a, b) => b - a);
    if (!thresholds.length) return { expired: expired.length, warned: 0 };
    const soon = await this.db.select({ id: drivers.id, expiresAt: drivers.taxiLicenseExpiresAt, warned: drivers.taxiLicenseWarnedDays, number: drivers.taxiLicenseNumber })
      .from(drivers).where(and(eq(drivers.taxiLicenseStatus, 'APPROVED'), lt(drivers.taxiLicenseExpiresAt, new Date(now.getTime() + thresholds[0] * DAY))));
    let warned = 0;
    for (const d of soon) {
      const left = daysLeft(d.expiresAt)!;
      const step = thresholds.filter((t) => left <= t).pop(); // самый маленький достигнутый порог
      if (step === undefined || (d.warned !== null && d.warned <= step)) continue;
      await this.db.update(drivers).set({ taxiLicenseWarnedDays: step }).where(eq(drivers.id, d.id));
      await this.notify(d.id, 'Лицензия скоро закончится',
        `Лицензия на такси ${d.number ?? ''} действует ещё ${left} дн. Продлите её и загрузите новую заранее, чтобы не потерять доступ к заказам.`);
      warned++;
    }
    if (expired.length || warned) this.log.log(`Лицензии: истекло ${expired.length}, предупреждений ${warned}`);
    return { expired: expired.length, warned };
  }
}

@Controller()
export class TaxiLicenseController {
  constructor(private lic: TaxiLicenseService) {}

  @Get('driver/taxi-license') @Auth('DRIVER')
  mine(@CurrentUser() u: JwtUser) {
    if (!u.driverId) throw new ForbiddenException();
    return this.lic.mine(u.driverId);
  }

  /** multipart/form-data: file (фото лицензии, можно не передавать при повторной отправке), number, expiresAt (ГГГГ-ММ-ДД). */
  @Post('driver/taxi-license') @Auth('DRIVER')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  submit(@CurrentUser() u: JwtUser, @Body() dto: SubmitDto, @UploadedFile() file?: Express.Multer.File) {
    if (!u.driverId) throw new ForbiddenException();
    return this.lic.submit(u.driverId, dto, file);
  }

  @Get('admin/taxi-licenses') @Auth('ADMIN', 'DISPATCHER')
  list(@Query('status') status?: string) { return this.lic.list(status); }

  @Post('admin/drivers/:id/taxi-license') @Auth('ADMIN', 'DISPATCHER')
  review(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: ReviewDto) { return this.lic.review(id, u.sub, dto); }

  /** Ручной запуск проверки сроков (для отладки и сразу после изменения настроек). */
  @Post('admin/taxi-licenses/check') @Auth('ADMIN')
  check() { return this.lic.checkExpiry(); }
}
