// Сервисные функции: безопасность (SOS, ссылка отслеживания), избранные водители, документы водителя,
// поддержка и жалобы, чат диспетчер ↔ водитель, рассылки, карточка входящего звонка.
import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header, Injectable, Module, NotFoundException,
  Param, Patch, Post, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { mkdirSync, writeFileSync, existsSync, createReadStream } from 'fs';
import { join, extname } from 'path';
import type { Response } from 'express';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb } from '../common/infra';
import { PushService } from '../notifications/notifications';
import { RealtimeService } from '../core/realtime';
import { PresenceService } from '../core/presence.service';
import { TaxiLicenseController, TaxiLicenseService } from './taxi-license';
import {
  broadcasts, calls, cars, docTypeEnum, driverDocuments, drivers, favoriteDrivers, incidents, orders, routePoints,
  ticketMessages, tickets, users,
} from '../db/schema';
/** Расширение берём из проверенного типа, а не из имени файла клиента (иначе можно подложить .html/.svg). */
const IMG_EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic' };

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? join(process.cwd(), 'uploads');
import { docsSummary, REQUIRED_DOCS } from '../common/documents';

class SosDto { @IsOptional() @IsNumber() lat?: number; @IsOptional() @IsNumber() lng?: number; @IsOptional() @IsString() comment?: string; }
class TicketDto {
  @IsIn(['COMPLAINT', 'QUESTION', 'LOST_ITEM', 'PAYMENT']) kind: 'COMPLAINT' | 'QUESTION' | 'LOST_ITEM' | 'PAYMENT';
  @IsString() @MaxLength(120) subject: string;
  @IsString() @MaxLength(2000) text: string;
  @IsOptional() @IsString() orderId?: string;
}
class MsgDto { @IsString() @MaxLength(2000) text: string; }
class TicketPatchDto { @IsOptional() @IsIn(['OPEN', 'IN_PROGRESS', 'CLOSED']) status?: 'OPEN' | 'IN_PROGRESS' | 'CLOSED'; @IsOptional() @IsBoolean() assignToMe?: boolean; }
class DocReviewDto { @IsIn(['APPROVED', 'REJECTED']) status: 'APPROVED' | 'REJECTED'; @IsOptional() @IsString() comment?: string; }
class BroadcastDto {
  @IsIn(['ONLINE_DRIVERS', 'ALL_DRIVERS', 'CLIENTS']) audience: 'ONLINE_DRIVERS' | 'ALL_DRIVERS' | 'CLIENTS';
  @IsString() @MaxLength(80) title: string;
  @IsString() @MaxLength(1000) text: string;
}
class IncomingCallDto {
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() caller_id?: string; // OnlinePBX / Asterisk
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() ext?: string; // внутренний номер оператора
}

/** Приведение номера к формату +998XXXXXXXXX (АТС присылают 998..., 8..., 9 цифр). */
export function normalizePhone(raw: string) {
  const d = (raw ?? '').replace(/\D/g, '');
  if (d.length === 9) return `+998${d}`;
  if (d.length === 12 && d.startsWith('998')) return `+${d}`;
  return d ? `+${d}` : '';
}

@Injectable()
export class SupportService {
  constructor(@InjectDb() private db: DB, private rt: RealtimeService, private push: PushService) {}

  async create(u: JwtUser, kind: (typeof tickets.$inferInsert)['kind'], subject: string, text: string, orderId?: string) {
    const [t] = await this.db.insert(tickets).values({ kind, subject, authorId: u.sub, authorRole: u.role, orderId }).returning();
    await this.db.insert(ticketMessages).values({ ticketId: t.id, senderId: u.sub, text });
    this.rt.toAdmins('ticket:new', { id: t.id, number: t.number, kind, subject });
    return this.get(t.id);
  }

  async get(id: string) {
    const [t] = await this.db.select().from(tickets).where(eq(tickets.id, id));
    if (!t) throw new NotFoundException('Обращение не найдено');
    const messages = await this.db.select().from(ticketMessages).where(eq(ticketMessages.ticketId, id)).orderBy(ticketMessages.createdAt);
    return { ...t, messages };
  }

  async getForUser(id: string, u: JwtUser) {
    const t = await this.get(id);
    if (t.authorId !== u.sub) throw new ForbiddenException();
    if (t.unreadUser) await this.db.update(tickets).set({ unreadUser: false }).where(eq(tickets.id, id));
    return t;
  }

  async message(id: string, senderId: string, text: string, fromStaff: boolean) {
    const [t] = await this.db.select().from(tickets).where(eq(tickets.id, id));
    if (!t) throw new NotFoundException();
    const [m] = await this.db.insert(ticketMessages).values({ ticketId: id, senderId, text, fromStaff }).returning();
    await this.db.update(tickets).set({
      updatedAt: new Date(), unreadStaff: !fromStaff, unreadUser: fromStaff,
      status: fromStaff && t.status === 'OPEN' ? 'IN_PROGRESS' : t.status === 'CLOSED' && !fromStaff ? 'OPEN' : t.status,
    }).where(eq(tickets.id, id));
    const payload = { ticketId: id, kind: t.kind, message: m };
    this.rt.toAdmins('support:message', payload);
    this.rt.toUser(t.authorId, 'support:message', payload);
    if (fromStaff) {
      const [au] = await this.db.select({ fcm: users.fcmToken }).from(users).where(eq(users.id, t.authorId));
      await this.push.send(au?.fcm, t.kind === 'DRIVER_CHAT' ? 'Сообщение диспетчера' : 'Ответ поддержки', text.slice(0, 100),
        { type: 'support', ticketId: id });
    }
    return m;
  }

  /** Постоянный чат водителя с диспетчерской (один открытый тикет DRIVER_CHAT на водителя). */
  async driverChat(u: JwtUser) {
    const [t] = await this.db.select().from(tickets).where(and(eq(tickets.authorId, u.sub), eq(tickets.kind, 'DRIVER_CHAT')));
    if (t) return this.getForUser(t.id, u);
    const [n] = await this.db.insert(tickets).values({ kind: 'DRIVER_CHAT', subject: 'Чат с диспетчерской', authorId: u.sub,
      authorRole: 'DRIVER', unreadStaff: false }).returning();
    return this.get(n.id);
  }

  /** Диспетчер пишет водителю первым — создаём чат при необходимости. */
  async staffToDriver(driverId: string, staffId: string, text: string) {
    const [d] = await this.db.select({ userId: drivers.userId }).from(drivers).where(eq(drivers.id, driverId));
    if (!d) throw new NotFoundException();
    const chat = await this.driverChat({ sub: d.userId, role: 'DRIVER', driverId });
    return this.message(chat.id, staffId, text, true);
  }
}

@Controller()
class ServiceController {
  constructor(
    @InjectDb() private db: DB, private rt: RealtimeService, private push: PushService, private support: SupportService,
    private presence: PresenceService, private jwt: JwtService,
  ) {}

  // ---------------------------------------------------------------- SOS и ссылка отслеживания

  @Post('orders/:id/sos') @Auth('CLIENT', 'DRIVER')
  async sos(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: SosDto) {
    const [o] = await this.db.select().from(orders).where(eq(orders.id, id));
    if (!o || (o.clientId !== u.sub && o.driverId !== u.driverId)) throw new NotFoundException();
    let { lat, lng } = dto;
    if (lat == null && o.driverId) { const [d] = await this.db.select().from(drivers).where(eq(drivers.id, o.driverId)); lat = d?.lastLat ?? undefined; lng = d?.lastLng ?? undefined; }
    const [inc] = await this.db.insert(incidents).values({ orderId: id, userId: u.sub, role: u.role, lat, lng, comment: dto.comment }).returning();
    const [who] = await this.db.select({ name: users.name, phone: users.phone }).from(users).where(eq(users.id, u.sub));
    // тревога диспетчерам: всплывающее окно с координатами и звуком
    this.rt.toAdmins('sos', { incident: inc, order: { id: o.id, number: o.number }, who, role: u.role });
    return { ok: true, incidentId: inc.id, emergency: '102', ambulance: '103' };
  }

  /** Публичные данные для ссылки «Поделиться поездкой» — без телефонов и персональных данных клиента. */
  @Get('share/:token')
  async shareJson(@Param('token') token: string) {
    const [row] = await this.db.select({
      status: orders.status, fromAddress: orders.fromAddress, toAddress: orders.toAddress, fromLat: orders.fromLat,
      fromLng: orders.fromLng, toLat: orders.toLat, toLng: orders.toLng, number: orders.number,
      driverName: users.name, lat: drivers.lastLat, lng: drivers.lastLng,
      brand: cars.brand, model: cars.model, color: cars.color, plate: cars.plate, startedAt: orders.startedAt,
      completedAt: orders.completedAt,
    }).from(orders).leftJoin(drivers, eq(drivers.id, orders.driverId)).leftJoin(users, eq(users.id, drivers.userId))
      .leftJoin(cars, eq(cars.driverId, drivers.id)).where(eq(orders.shareToken, token));
    if (!row) throw new NotFoundException('Ссылка недействительна');
    const finished = ['COMPLETED', 'CANCELLED', 'NO_DRIVERS'].includes(row.status);
    // после завершения ссылка перестаёт показывать местоположение
    return { ...row, driverName: row.driverName?.split(' ')[0] ?? null, lat: finished ? null : row.lat, lng: finished ? null : row.lng };
  }

  // ---------------------------------------------------------------- избранные водители

  @Get('me/favorites') @Auth('CLIENT')
  favorites(@CurrentUser() u: JwtUser) {
    return this.db.select({ driverId: drivers.id, name: users.name, rating: users.rating, brand: cars.brand, model: cars.model, plate: cars.plate })
      .from(favoriteDrivers).innerJoin(drivers, eq(drivers.id, favoriteDrivers.driverId)).innerJoin(users, eq(users.id, drivers.userId))
      .leftJoin(cars, eq(cars.driverId, drivers.id)).where(eq(favoriteDrivers.userId, u.sub));
  }

  @Post('me/favorites/:driverId') @Auth('CLIENT')
  async addFavorite(@CurrentUser() u: JwtUser, @Param('driverId') driverId: string) {
    const [had] = await this.db.select({ id: orders.id }).from(orders)
      .where(and(eq(orders.clientId, u.sub), eq(orders.driverId, driverId), eq(orders.status, 'COMPLETED'))).limit(1);
    if (!had) throw new BadRequestException('Добавить в избранное можно водителя, с которым вы ездили');
    await this.db.insert(favoriteDrivers).values({ userId: u.sub, driverId }).onConflictDoNothing();
    return { ok: true };
  }

  @Delete('me/favorites/:driverId') @Auth('CLIENT')
  async delFavorite(@CurrentUser() u: JwtUser, @Param('driverId') driverId: string) {
    await this.db.delete(favoriteDrivers).where(and(eq(favoriteDrivers.userId, u.sub), eq(favoriteDrivers.driverId, driverId)));
    return { ok: true };
  }

  // ---------------------------------------------------------------- документы водителя

  @Get('driver/documents') @Auth('DRIVER')
  async myDocs(@CurrentUser() u: JwtUser) {
    if (!u.driverId) throw new ForbiddenException();
    const list = await this.db.select({ id: driverDocuments.id, type: driverDocuments.type, status: driverDocuments.status,
      comment: driverDocuments.comment, createdAt: driverDocuments.createdAt }).from(driverDocuments).where(eq(driverDocuments.driverId, u.driverId));
    return { required: REQUIRED_DOCS, documents: list };
  }

  @Post('driver/documents/:type') @Auth('DRIVER')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async upload(@CurrentUser() u: JwtUser, @Param('type') type: string, @UploadedFile() file: Express.Multer.File) {
    if (!u.driverId) throw new ForbiddenException();
    if (!docTypeEnum.enumValues.includes(type as any)) throw new BadRequestException('Неизвестный тип документа');
    if (!file || !/^image\/(jpeg|png|webp|heic)$/.test(file.mimetype)) throw new BadRequestException('Нужна фотография JPG/PNG');
    const dir = join(UPLOAD_DIR, 'drivers', u.driverId);
    mkdirSync(dir, { recursive: true });
    const name = `${type}_${Date.now()}${IMG_EXT[file.mimetype] ?? '.jpg'}`;
    writeFileSync(join(dir, name), file.buffer);
    const [doc] = await this.db.insert(driverDocuments).values({ driverId: u.driverId, type: type as any, path: join('drivers', u.driverId, name) })
      .onConflictDoUpdate({ target: [driverDocuments.driverId, driverDocuments.type],
        set: { path: join('drivers', u.driverId, name), status: 'PENDING', comment: null, createdAt: new Date() } })
      .returning();
    const all = await this.db.select({ type: driverDocuments.type, status: driverDocuments.status }).from(driverDocuments).where(eq(driverDocuments.driverId, u.driverId));
    const status = docsSummary(all);
    await this.db.update(drivers).set({ docsStatus: status }).where(eq(drivers.id, u.driverId));
    if (status === 'PENDING' && (REQUIRED_DOCS as readonly string[]).includes(type)) this.rt.toAdmins('documents:ready', { driverId: u.driverId });
    return { id: doc.id, type: doc.type, status: doc.status };
  }

  @Get('admin/drivers/:id/documents') @Auth('ADMIN', 'DISPATCHER')
  driverDocs(@Param('id') id: string) {
    return this.db.select({ id: driverDocuments.id, type: driverDocuments.type, status: driverDocuments.status,
      comment: driverDocuments.comment, createdAt: driverDocuments.createdAt }).from(driverDocuments).where(eq(driverDocuments.driverId, id));
  }

  /** Файл документа. Токен в query — чтобы картинку можно было показать тегом <img> в админке. */
  @Get('admin/documents/:id/file')
  async docFile(@Param('id') id: string, @Query('token') token: string, @Res() res: Response) {
    try {
      const u = this.jwt.verify<JwtUser>(token);
      if (!['ADMIN', 'DISPATCHER'].includes(u.role)) throw new Error();
    } catch { throw new ForbiddenException(); }
    const [d] = await this.db.select().from(driverDocuments).where(eq(driverDocuments.id, id));
    const path = d && join(UPLOAD_DIR, d.path);
    if (!path || !existsSync(path)) throw new NotFoundException();
    // отдаём только как картинку: старые файлы с чужим расширением не смогут исполниться в браузере
    const ext = extname(path).toLowerCase();
    const type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic' }[ext];
    res.setHeader('Content-Type', type ?? 'application/octet-stream');
    if (!type) res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=600');
    createReadStream(path).pipe(res);
  }

  /** Одобрить все загруженные фото водителя, кроме лицензии (её проверяют в «Лицензиях» с номером и сроком). */
  @Post('admin/drivers/:id/documents/approve-all') @Auth('ADMIN', 'DISPATCHER')
  async approveAll(@Param('id') id: string) {
    await this.db.update(driverDocuments).set({ status: 'APPROVED', comment: null })
      .where(and(eq(driverDocuments.driverId, id), sql`${driverDocuments.type} <> 'TAXI_LICENSE'`));
    const all = await this.db.select().from(driverDocuments).where(eq(driverDocuments.driverId, id));
    const status = docsSummary(all);
    await this.db.update(drivers).set({ docsStatus: status }).where(eq(drivers.id, id));
    const [u] = await this.db.select({ userId: users.id }).from(users).innerJoin(drivers, eq(drivers.userId, users.id)).where(eq(drivers.id, id));
    if (u) this.rt.toUser(u.userId, 'documents:update', { docsStatus: status });
    return { docsStatus: status };
  }

  @Patch('admin/documents/:id') @Auth('ADMIN', 'DISPATCHER')
  async review(@Param('id') id: string, @Body() dto: DocReviewDto) {
    const [cur] = await this.db.select({ type: driverDocuments.type }).from(driverDocuments).where(eq(driverDocuments.id, id));
    if (cur?.type === 'TAXI_LICENSE') throw new BadRequestException('Лицензию на такси проверяют в разделе «Лицензии»: там указываются номер и срок действия');
    const [doc] = await this.db.update(driverDocuments).set({ status: dto.status, comment: dto.comment }).where(eq(driverDocuments.id, id)).returning();
    if (!doc) throw new NotFoundException();
    const all = await this.db.select().from(driverDocuments).where(eq(driverDocuments.driverId, doc.driverId));
    // только обязательные фото: отказ в лицензии или необязательном фото («салон») не закрывает выход на линию
    const status = docsSummary(all);
    await this.db.update(drivers).set({ docsStatus: status }).where(eq(drivers.id, doc.driverId));
    const [u] = await this.db.select({ fcm: users.fcmToken, userId: users.id }).from(users)
      .innerJoin(drivers, eq(drivers.userId, users.id)).where(eq(drivers.id, doc.driverId));
    if (dto.status === 'REJECTED') {
      await this.push.send(u?.fcm, 'Документ отклонён', dto.comment ?? 'Загрузите фото заново', { type: 'documents' });
    }
    if (u) this.rt.toUser(u.userId, 'documents:update', { docsStatus: status });
    return { docsStatus: status };
  }

  // ---------------------------------------------------------------- поддержка

  @Post('support/tickets') @Auth('CLIENT', 'DRIVER')
  create(@CurrentUser() u: JwtUser, @Body() dto: TicketDto) { return this.support.create(u, dto.kind, dto.subject, dto.text, dto.orderId); }

  @Get('support/tickets') @Auth('CLIENT', 'DRIVER')
  mine(@CurrentUser() u: JwtUser) {
    return this.db.select().from(tickets).where(and(eq(tickets.authorId, u.sub), sql`${tickets.kind} <> 'DRIVER_CHAT'`))
      .orderBy(desc(tickets.updatedAt));
  }

  @Get('support/tickets/:id') @Auth('CLIENT', 'DRIVER')
  one(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.support.getForUser(id, u); }

  @Post('support/tickets/:id/messages') @Auth('CLIENT', 'DRIVER')
  async reply(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: MsgDto) {
    await this.support.getForUser(id, u);
    return this.support.message(id, u.sub, dto.text, false);
  }

  @Get('support/dispatcher') @Auth('DRIVER')
  dispatcherChat(@CurrentUser() u: JwtUser) { return this.support.driverChat(u); }

  @Get('driver/broadcasts') @Auth('DRIVER')
  driverBroadcasts() {
    return this.db.select().from(broadcasts).where(inArray(broadcasts.audience, ['ONLINE_DRIVERS', 'ALL_DRIVERS']))
      .orderBy(desc(broadcasts.createdAt)).limit(20);
  }

  @Get('admin/tickets') @Auth('ADMIN', 'DISPATCHER')
  tickets(@Query('status') status?: string, @Query('kind') kind?: string) {
    return this.db.select({ t: tickets, authorName: users.name, authorPhone: users.phone }).from(tickets)
      .innerJoin(users, eq(users.id, tickets.authorId))
      .where(and(status ? inArray(tickets.status, status.split(',') as any) : undefined, kind ? inArray(tickets.kind, kind.split(',') as any) : undefined))
      .orderBy(desc(tickets.updatedAt)).limit(300)
      .then((rows) => rows.map((r) => ({ ...r.t, authorName: r.authorName, authorPhone: r.authorPhone })));
  }

  /** Обращение + разбор поездки: заказ и GPS-трек маршрута. */
  @Get('admin/tickets/:id') @Auth('ADMIN', 'DISPATCHER')
  async ticket(@Param('id') id: string) {
    const t = await this.support.get(id);
    await this.db.update(tickets).set({ unreadStaff: false }).where(eq(tickets.id, id));
    const [author] = await this.db.select({ name: users.name, phone: users.phone, role: users.role }).from(users).where(eq(users.id, t.authorId));
    let order = null, route: { lat: number; lng: number }[] = [];
    if (t.orderId) {
      [order] = await this.db.select().from(orders).where(eq(orders.id, t.orderId)) as any;
      route = await this.db.select({ lat: routePoints.lat, lng: routePoints.lng }).from(routePoints)
        .where(eq(routePoints.orderId, t.orderId)).orderBy(routePoints.id);
    }
    return { ...t, author, order, route };
  }

  @Post('admin/tickets/:id/messages') @Auth('ADMIN', 'DISPATCHER')
  staffReply(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: MsgDto) { return this.support.message(id, u.sub, dto.text, true); }

  @Patch('admin/tickets/:id') @Auth('ADMIN', 'DISPATCHER')
  async patchTicket(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: TicketPatchDto) {
    await this.db.update(tickets).set({ ...(dto.status ? { status: dto.status } : {}), ...(dto.assignToMe ? { assigneeId: u.sub } : {}),
      updatedAt: new Date() }).where(eq(tickets.id, id));
    return this.support.get(id);
  }

  @Post('admin/drivers/:id/message') @Auth('ADMIN', 'DISPATCHER')
  messageDriver(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: MsgDto) { return this.support.staffToDriver(id, u.sub, dto.text); }

  @Get('admin/orders/:id/route') @Auth('ADMIN', 'DISPATCHER')
  route(@Param('id') id: string) {
    return this.db.select({ lat: routePoints.lat, lng: routePoints.lng, at: routePoints.createdAt }).from(routePoints)
      .where(eq(routePoints.orderId, id)).orderBy(routePoints.id);
  }

  // ---------------------------------------------------------------- рассылки

  @Post('admin/broadcasts') @Auth('ADMIN', 'DISPATCHER')
  async broadcast(@CurrentUser() u: JwtUser, @Body() dto: BroadcastDto) {
    let recipients: { userId: string; fcm: string | null; driverId?: string }[] = [];
    if (dto.audience === 'CLIENTS') {
      recipients = (await this.db.select({ userId: users.id, fcm: users.fcmToken }).from(users)
        .where(and(eq(users.role, 'CLIENT'), eq(users.blocked, false))));
    } else {
      recipients = await this.db.select({ userId: users.id, fcm: users.fcmToken, driverId: drivers.id }).from(drivers)
        .innerJoin(users, eq(users.id, drivers.userId))
        .where(dto.audience === 'ONLINE_DRIVERS' ? eq(drivers.online, true) : eq(drivers.status, 'APPROVED'));
    }
    const [b] = await this.db.insert(broadcasts).values({ ...dto, senderId: u.sub, recipients: recipients.length }).returning();
    for (const r of recipients) {
      this.rt.toUser(r.userId, 'broadcast', b);
      await this.push.send(r.fcm, dto.title, dto.text, { type: 'broadcast', id: b.id });
    }
    return b;
  }

  @Get('admin/broadcasts') @Auth('ADMIN', 'DISPATCHER')
  broadcasts() { return this.db.select().from(broadcasts).orderBy(desc(broadcasts.createdAt)).limit(100); }

  // ---------------------------------------------------------------- SOS для диспетчера

  @Get('admin/incidents') @Auth('ADMIN', 'DISPATCHER')
  incidents(@Query('status') status?: string) {
    return this.db.select({ i: incidents, name: users.name, phone: users.phone, number: orders.number }).from(incidents)
      .innerJoin(users, eq(users.id, incidents.userId)).leftJoin(orders, eq(orders.id, incidents.orderId))
      .where(status ? eq(incidents.status, status) : undefined).orderBy(desc(incidents.createdAt)).limit(100)
      .then((rows) => rows.map((r) => ({ ...r.i, name: r.name, phone: r.phone, orderNumber: r.number })));
  }

  @Post('admin/incidents/:id/resolve') @Auth('ADMIN', 'DISPATCHER')
  async resolve(@Param('id') id: string, @Body() dto: { comment?: string }) {
    await this.db.update(incidents).set({ status: 'RESOLVED', resolvedAt: new Date(), comment: dto?.comment }).where(eq(incidents.id, id));
    this.rt.toAdmins('sos:resolved', { id });
    return { ok: true };
  }

  // ---------------------------------------------------------------- телефония: карточка входящего звонка

  /**
   * Вебхук АТС (OnlinePBX, Asterisk через AGI/curl, Mango и др.) при входящем звонке.
   * POST/GET /api/telephony/incoming?secret=<TELEPHONY_SECRET>&phone=998901234567&ext=101
   */
  @Post('telephony/incoming')
  incomingPost(@Query('secret') secret: string, @Query() q: IncomingCallDto, @Body() b: IncomingCallDto) {
    // DTO-классы содержат поля со значением undefined — объединяем только заданные значения
    const pick = (o: object) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && v !== ''));
    return this.incoming(secret, { ...pick(q), ...pick(b) });
  }
  @Get('telephony/incoming')
  incomingGet(@Query('secret') secret: string, @Query() q: IncomingCallDto) { return this.incoming(secret, q); }

  private async incoming(secret: string, dto: IncomingCallDto) {
    if (secret !== (process.env.TELEPHONY_SECRET ?? 'dev-telephony-secret')) throw new ForbiddenException();
    const phone = normalizePhone(dto.phone ?? dto.caller_id ?? dto.from ?? '');
    if (!phone) throw new BadRequestException('Нет номера');
    const card = await this.callerCard(phone);
    await this.db.insert(calls).values({ phone, userId: card.client?.id, operatorExt: dto.ext });
    this.rt.toAdmins('call:incoming', { ...card, ext: dto.ext ?? null, at: new Date() });
    return { ok: true, known: !!card.client };
  }

  /** Карточка звонящего: клиент, его адреса, активный заказ. Также используется для ручного поиска по номеру. */
  @Get('admin/callers/:phone') @Auth('ADMIN', 'DISPATCHER')
  caller(@Param('phone') phone: string) { return this.callerCard(normalizePhone(phone)); }

  private async callerCard(phone: string) {
    const [client] = await this.db.select({ id: users.id, name: users.name, phone: users.phone, rating: users.rating,
      bonusBalance: users.bonusBalance, blocked: users.blocked, role: users.role }).from(users).where(eq(users.phone, phone));
    if (!client) return { phone, client: null, addresses: [], active: null, stats: null };
    const recent = await this.db.select({ fromAddress: orders.fromAddress, fromLat: orders.fromLat, fromLng: orders.fromLng,
      toAddress: orders.toAddress, toLat: orders.toLat, toLng: orders.toLng, tariffId: orders.tariffId, createdAt: orders.createdAt })
      .from(orders).where(eq(orders.clientId, client.id)).orderBy(desc(orders.createdAt)).limit(20);
    // частые адреса: уникальные точки подачи и назначения
    const seen = new Map<string, { address: string; lat: number; lng: number; count: number }>();
    for (const r of recent) {
      for (const p of [{ a: r.fromAddress, lat: r.fromLat, lng: r.fromLng }, { a: r.toAddress, lat: r.toLat, lng: r.toLng }]) {
        if (!p.a || p.lat == null || p.lng == null) continue;
        const k = p.a.toLowerCase();
        const cur = seen.get(k);
        if (cur) cur.count++; else seen.set(k, { address: p.a, lat: p.lat, lng: p.lng, count: 1 });
      }
    }
    const [active] = await this.db.select({ id: orders.id, number: orders.number, status: orders.status, fromAddress: orders.fromAddress })
      .from(orders).where(and(eq(orders.clientId, client.id), inArray(orders.status, ['SCHEDULED', 'SEARCHING', 'ASSIGNED', 'ARRIVED', 'IN_PROGRESS'])))
      .orderBy(desc(orders.createdAt)).limit(1);
    const [stats] = await this.db.select({
      total: sql<number>`count(*)::int`, completed: sql<number>`count(*) filter (where ${orders.status}='COMPLETED')::int`,
      cancelled: sql<number>`count(*) filter (where ${orders.status}='CANCELLED' and ${orders.cancelledBy}='CLIENT')::int`,
    }).from(orders).where(eq(orders.clientId, client.id));
    return {
      phone, client, active: active ?? null, stats, lastTariffId: recent[0]?.tariffId ?? null,
      addresses: [...seen.values()].sort((a, b) => b.count - a.count).slice(0, 6),
    };
  }
}

@Module({ controllers: [ServiceController, TaxiLicenseController], providers: [SupportService, TaxiLicenseService], exports: [SupportService, TaxiLicenseService] })
export class ServiceModule {}
