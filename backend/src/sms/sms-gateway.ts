// Собственный SMS-шлюз: обычные Android-телефоны с SIM-картой отправляют SMS по команде сервера.
//
// Как устроено:
//   1. Оператор в панели («SMS-шлюз» → «Добавить телефон») получает QR-код с адресом сервера и токеном.
//   2. Приложение «SuperTaxi SMS-шлюз» на телефоне сканирует QR, держит соединение Socket.IO (auth.gatewayToken)
//      и раз в 30 с присылает состояние (батарея, сигнал, оператор). Если сокет недоступен — забирает задания HTTP-опросом.
//   3. Сообщение ставится в очередь (QUEUED) → выбирается телефон на связи с наименьшей нагрузкой за минуту →
//      SENDING + событие sms:send в комнату smsgw:<id> → телефон отправляет через SmsManager и сообщает SENT/DELIVERED/FAILED.
//   4. Ошибка или нет ответа 60 с — повтор через другой телефон (до 3 попыток), затем FAILED и, если включено, отправка через Eskiz.
//   5. Код подтверждения после отправки в базе заменяется на ****, в журнале панели код никогда не показывается.
import {
  BadRequestException, Body, Controller, Delete, Get, Headers, Injectable, Logger, NotFoundException, OnModuleInit, Param,
  Patch, Post, Query, UnauthorizedException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { and, asc, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'crypto';
import { Auth } from '../common/auth';
import { DB, InjectDb, RedisService, SettingsService } from '../common/infra';
import { RealtimeService } from '../core/realtime';
import { smsGateways, smsMessages } from '../db/schema';
import { EskizClient } from './eskiz';

const ONLINE_MS = 75_000;      // телефон считается на связи, если присылал состояние не позже
const SENDING_TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 3;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const publicUrl = () => (process.env.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '');
/** В журнале и после отправки код подтверждения скрыт. */
export const maskCode = (text: string) => text.replace(/\d{4,8}/g, (m) => '*'.repeat(m.length));

class HeartbeatDto {
  @IsOptional() @IsInt() @Min(0) @Max(100) battery?: number;
  @IsOptional() @IsBoolean() charging?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(4) signal?: number;
  @IsOptional() @IsString() @MaxLength(60) simOperator?: string;
  @IsOptional() @IsString() @MaxLength(80) phoneModel?: string;
  @IsOptional() @IsString() @MaxLength(30) appVersion?: string;
  @IsOptional() @IsString() @MaxLength(300) lastError?: string;
}
class ReportDto {
  @IsString() id: string;
  @IsIn(['SENT', 'DELIVERED', 'FAILED']) status: 'SENT' | 'DELIVERED' | 'FAILED';
  @IsOptional() @IsString() @MaxLength(300) error?: string;
}
class CreateGatewayDto { @IsString() @MaxLength(60) name: string; }
class PatchGatewayDto {
  @IsOptional() @IsString() @MaxLength(60) name?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(1) simSlot?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(120) perMinuteLimit?: number;
}

@Injectable()
export class SmsGatewayService implements OnModuleInit {
  private log = new Logger('SmsGateway');
  private connected = new Map<string, number>(); // gatewayId → число открытых сокетов
  private pumping = false;
  private wasOnline = new Set<string>();

  constructor(
    @InjectDb() private db: DB, private rt: RealtimeService, private redis: RedisService,
    private settings: SettingsService, private eskiz: EskizClient,
  ) {}

  onModuleInit() {
    // подключение телефона-шлюза по сокету: auth.gatewayToken вместо JWT
    this.rt.gatewayAuth = async (token) => {
      const gw = await this.byToken(token);
      if (!gw) return null;
      this.connected.set(gw.id, (this.connected.get(gw.id) ?? 0) + 1);
      await this.touch(gw.id, {});
      setTimeout(() => this.pump().catch(() => null), 50);
      return gw.id;
    };
    this.rt.gatewayGone = (id) => {
      const n = (this.connected.get(id) ?? 1) - 1;
      if (n <= 0) this.connected.delete(id); else this.connected.set(id, n);
    };
  }

  async byToken(token?: string) {
    if (!token) return null;
    const [gw] = await this.db.select().from(smsGateways).where(eq(smsGateways.tokenHash, sha(token)));
    return gw ?? null;
  }

  async auth(token?: string) {
    const gw = await this.byToken(token);
    if (!gw) throw new UnauthorizedException('Неверный токен шлюза — подключите телефон заново по QR-коду');
    return gw;
  }

  isOnline(gw: { id: string; lastSeenAt: Date | null }) {
    return this.connected.has(gw.id) || (!!gw.lastSeenAt && Date.now() - gw.lastSeenAt.getTime() < ONLINE_MS);
  }

  async touch(id: string, dto: HeartbeatDto) {
    const clean = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined));
    await this.db.update(smsGateways).set({ ...clean, lastSeenAt: new Date() }).where(eq(smsGateways.id, id));
    if (!this.wasOnline.has(id)) { this.wasOnline.add(id); this.rt.toAdmins('sms:gateway', { id, online: true }); }
  }

  /** Поставить SMS в очередь шлюза. ttlSec — для кодов: после истечения отправлять бессмысленно. */
  async enqueue(phone: string, text: string, kind: 'OTP' | 'NOTICE' | 'TEST', ttlSec?: number) {
    const [m] = await this.db.insert(smsMessages).values({
      phone, text, kind, provider: 'gateway',
      expiresAt: ttlSec ? new Date(Date.now() + ttlSec * 1000) : new Date(Date.now() + 6 * 3600_000),
    }).returning({ id: smsMessages.id });
    const online = await this.onlineGateways();
    if (!online.length) {
      this.rt.toAdmins('sms:alert', { message: 'Нет ни одного телефона-шлюза на связи — SMS ждут в очереди' });
      const s = await this.settings.get();
      if (s.smsFallbackEskiz && this.eskiz.configured()) await this.toEskiz(m.id, phone, text, 'нет телефонов на связи');
    }
    await this.pump();
    return m.id;
  }

  private async onlineGateways() {
    const rows = await this.db.select().from(smsGateways).where(eq(smsGateways.enabled, true));
    return rows.filter((g) => this.isOnline(g));
  }

  private minuteKey = (id: string) => `smsgw:rate:${id}:${Math.floor(Date.now() / 60_000)}`;

  /** Раздать сообщения из очереди телефонам на связи. */
  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    const unlock = await this.redis.lock('sms:pull', 5000);
    if (!unlock) { this.pumping = false; return; }
    try {
      const gws = (await this.onlineGateways()).filter((g) => this.connected.has(g.id)); // по сокету — мгновенно; HTTP-шлюзы забирают сами
      if (!gws.length) return;
      const queue = await this.db.select().from(smsMessages)
        .where(and(eq(smsMessages.status, 'QUEUED'), eq(smsMessages.provider, 'gateway'), gt(smsMessages.expiresAt, new Date())))
        .orderBy(sql`case ${smsMessages.kind} when 'OTP' then 0 else 1 end`, asc(smsMessages.createdAt)).limit(100);
      for (const m of queue) {
        const gw = await this.pick(gws, m.gatewayId);
        if (!gw) break; // все упёрлись в лимит в минуту — продолжим на следующем такте
        await this.assign(m, gw);
        this.rt.server?.to(`smsgw:${gw.id}`).emit('sms:send', { id: m.id, phone: m.phone, text: m.text, simSlot: gw.simSlot, kind: m.kind });
      }
    } finally { this.pumping = false; await unlock(); }
  }

  /** Телефон с наименьшей нагрузкой за текущую минуту; при повторе — по возможности другой, не тот, что ошибся. */
  private async pick(gws: (typeof smsGateways.$inferSelect)[], avoid?: string | null) {
    let best: (typeof gws)[number] | null = null, bestLoad = Infinity;
    for (const g of gws) {
      const load = Number(await this.redis.get(this.minuteKey(g.id))) || 0;
      if (load >= g.perMinuteLimit) continue;
      const score = load + (g.id === avoid && gws.length > 1 ? 1000 : 0);
      if (score < bestLoad) { best = g; bestLoad = score; }
    }
    return best;
  }

  private async assign(m: { id: string; attempts: number }, gw: { id: string }) {
    const k = this.minuteKey(gw.id);
    await this.redis.incr(k); await this.redis.expire(k, 120);
    await this.db.update(smsMessages).set({ status: 'SENDING', gatewayId: gw.id, attempts: m.attempts + 1, sentAt: new Date() })
      .where(eq(smsMessages.id, m.id));
  }

  /** HTTP-опрос: телефон без сокета забирает до 10 сообщений. */
  async pull(gw: typeof smsGateways.$inferSelect) {
    await this.touch(gw.id, {});
    if (!gw.enabled) return { messages: [] };
    const free = gw.perMinuteLimit - (Number(await this.redis.get(this.minuteKey(gw.id))) || 0);
    if (free <= 0) return { messages: [] };
    // одна выдача за раз, чтобы два телефона не получили одно сообщение
    const unlock = await this.redis.lock('sms:pull', 5000);
    if (!unlock) return { messages: [] };
    let rows: (typeof smsMessages.$inferSelect)[] = [];
    try {
      rows = await this.db.select().from(smsMessages)
        .where(and(eq(smsMessages.status, 'QUEUED'), eq(smsMessages.provider, 'gateway'), gt(smsMessages.expiresAt, new Date())))
        .orderBy(sql`case ${smsMessages.kind} when 'OTP' then 0 else 1 end`, asc(smsMessages.createdAt)).limit(Math.min(free, 10));
      for (const m of rows) await this.assign(m, gw);
    } finally { await unlock(); }
    return { messages: rows.map((m) => ({ id: m.id, phone: m.phone, text: m.text, simSlot: gw.simSlot, kind: m.kind })) };
  }

  async report(gw: typeof smsGateways.$inferSelect, dto: ReportDto) {
    const [m] = await this.db.select().from(smsMessages).where(and(eq(smsMessages.id, dto.id), eq(smsMessages.gatewayId, gw.id)));
    if (!m) throw new NotFoundException('Сообщение не найдено или передано другому телефону');
    const masked = m.kind === 'OTP' ? maskCode(m.text) : m.text;
    if (dto.status === 'SENT' || dto.status === 'DELIVERED') {
      if (m.status === 'DELIVERED') return { ok: true };
      await this.db.update(smsMessages).set({
        status: dto.status, text: masked, error: null,
        ...(dto.status === 'DELIVERED' ? { deliveredAt: new Date() } : { sentAt: new Date() }),
      }).where(eq(smsMessages.id, m.id));
    } else {
      await this.fail(m, dto.error ?? 'Ошибка отправки на телефоне');
    }
    this.rt.toAdmins('sms:message', { id: m.id, status: dto.status });
    return { ok: true };
  }

  /** Неудача: повтор (другим телефоном) или окончательная ошибка с запасным Eskiz. */
  private async fail(m: typeof smsMessages.$inferSelect, error: string) {
    if (m.attempts < MAX_ATTEMPTS && m.expiresAt && m.expiresAt.getTime() > Date.now()) {
      await this.db.update(smsMessages).set({ status: 'QUEUED', error }).where(eq(smsMessages.id, m.id));
      setTimeout(() => this.pump().catch(() => null), 200);
      return;
    }
    await this.db.update(smsMessages).set({ status: 'FAILED', error, text: m.kind === 'OTP' ? maskCode(m.text) : m.text })
      .where(eq(smsMessages.id, m.id));
    const s = await this.settings.get();
    if (s.smsFallbackEskiz && this.eskiz.configured() && m.status !== 'FAILED') await this.toEskiz(m.id, m.phone, m.text, error);
    else this.rt.toAdmins('sms:alert', { message: `SMS на ${m.phone} не отправлено: ${error}` });
  }

  private async toEskiz(id: string, phone: string, text: string, reason: string) {
    try {
      await this.eskiz.send(phone, text);
      await this.db.update(smsMessages).set({ status: 'SENT', provider: 'eskiz', error: `шлюз: ${reason}`, sentAt: new Date(), text: maskCode(text) })
        .where(eq(smsMessages.id, id));
    } catch (e: any) {
      this.log.error(`Eskiz тоже не отправил: ${e.message}`);
    }
  }

  /** Таймауты, истёкшие коды, раздача очереди, статус телефонов для панели. */
  @Interval(10_000)
  async tick() {
    const now = new Date();
    await this.db.update(smsMessages).set({ status: 'EXPIRED', text: sql`regexp_replace(${smsMessages.text}, '[0-9]{4,8}', '****', 'g')` })
      .where(and(inArray(smsMessages.status, ['QUEUED', 'SENDING']), lt(smsMessages.expiresAt, now)));
    const stuck = await this.db.select().from(smsMessages)
      .where(and(eq(smsMessages.status, 'SENDING'), lt(smsMessages.sentAt, new Date(now.getTime() - SENDING_TIMEOUT_MS))));
    for (const m of stuck) await this.fail(m, 'Телефон не подтвердил отправку за 60 секунд');
    await this.pump();
    const all = await this.db.select({ id: smsGateways.id, lastSeenAt: smsGateways.lastSeenAt }).from(smsGateways);
    for (const g of all) if (this.wasOnline.has(g.id) && !this.isOnline(g)) {
      this.wasOnline.delete(g.id);
      this.rt.toAdmins('sms:gateway', { id: g.id, online: false });
      this.rt.toAdmins('sms:alert', { message: 'Телефон SMS-шлюза пропал со связи' });
    }
  }

  // ---------- панель
  async overview() {
    const s = await this.settings.get();
    const day = new Date(); day.setHours(0, 0, 0, 0);
    const gws = await this.db.select().from(smsGateways).orderBy(asc(smsGateways.createdAt));
    const per = await this.db.select({
      gatewayId: smsMessages.gatewayId,
      sent: sql<number>`count(*) filter (where ${smsMessages.status} in ('SENT','DELIVERED'))::int`,
      failed: sql<number>`count(*) filter (where ${smsMessages.status} = 'FAILED')::int`,
    }).from(smsMessages).where(gt(smsMessages.createdAt, day)).groupBy(smsMessages.gatewayId);
    const [tot] = await this.db.select({
      total: sql<number>`count(*)::int`,
      sent: sql<number>`count(*) filter (where ${smsMessages.status} in ('SENT','DELIVERED'))::int`,
      delivered: sql<number>`count(*) filter (where ${smsMessages.status} = 'DELIVERED')::int`,
      failed: sql<number>`count(*) filter (where ${smsMessages.status} = 'FAILED')::int`,
      expired: sql<number>`count(*) filter (where ${smsMessages.status} = 'EXPIRED')::int`,
      queued: sql<number>`count(*) filter (where ${smsMessages.status} in ('QUEUED','SENDING'))::int`,
    }).from(smsMessages).where(gt(smsMessages.createdAt, day));
    return {
      provider: s.smsProvider || (process.env.SMS_PROVIDER ?? 'console'), fallbackEskiz: s.smsFallbackEskiz,
      eskizConfigured: this.eskiz.configured(), otpText: s.smsOtpText, today: tot,
      gateways: gws.map((g) => {
        const p = per.find((x) => x.gatewayId === g.id);
        const { tokenHash, ...rest } = g;
        return { ...rest, online: this.isOnline(g), socket: this.connected.has(g.id), sentToday: p?.sent ?? 0, failedToday: p?.failed ?? 0 };
      }),
    };
  }

  async messages(status?: string, limit = 100) {
    const rows = await this.db.select({
      id: smsMessages.id, phone: smsMessages.phone, text: smsMessages.text, kind: smsMessages.kind, status: smsMessages.status,
      provider: smsMessages.provider, attempts: smsMessages.attempts, error: smsMessages.error, createdAt: smsMessages.createdAt,
      sentAt: smsMessages.sentAt, deliveredAt: smsMessages.deliveredAt, gateway: smsGateways.name,
    }).from(smsMessages).leftJoin(smsGateways, eq(smsGateways.id, smsMessages.gatewayId))
      .where(status ? inArray(smsMessages.status, status.split(',') as any) : undefined)
      .orderBy(desc(smsMessages.createdAt)).limit(Math.min(limit, 500));
    return rows.map((r) => ({ ...r, text: r.kind === 'OTP' ? maskCode(r.text) : r.text }));
  }

  private connectPayload(token: string) {
    const url = publicUrl();
    return { token, url, qr: JSON.stringify({ taxipark_sms_gateway: 1, url, token }) };
  }

  async create(name: string) {
    const token = `gw_${randomBytes(24).toString('base64url')}`;
    const [g] = await this.db.insert(smsGateways).values({ name: name.trim(), tokenHash: sha(token) }).returning();
    return { id: g.id, name: g.name, ...this.connectPayload(token) };
  }

  async rotate(id: string) {
    const token = `gw_${randomBytes(24).toString('base64url')}`;
    const [g] = await this.db.update(smsGateways).set({ tokenHash: sha(token) }).where(eq(smsGateways.id, id)).returning();
    if (!g) throw new NotFoundException();
    this.rt.server?.in(`smsgw:${id}`).disconnectSockets(true); // старый телефон отключается
    this.connected.delete(id);
    return { id, name: g.name, ...this.connectPayload(token) };
  }

  async patch(id: string, dto: PatchGatewayDto) {
    const set = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined));
    if (!Object.keys(set).length) throw new BadRequestException('Нечего менять');
    const [g] = await this.db.update(smsGateways).set(set).where(eq(smsGateways.id, id)).returning();
    if (!g) throw new NotFoundException();
    this.rt.server?.to(`smsgw:${id}`).emit('gateway:config', { name: g.name, enabled: g.enabled, simSlot: g.simSlot });
    return { ok: true };
  }

  async remove(id: string) {
    this.rt.server?.in(`smsgw:${id}`).disconnectSockets(true);
    this.connected.delete(id);
    await this.db.update(smsMessages).set({ status: 'QUEUED', gatewayId: null })
      .where(and(eq(smsMessages.gatewayId, id), eq(smsMessages.status, 'SENDING')));
    await this.db.delete(smsGateways).where(eq(smsGateways.id, id));
    return { ok: true };
  }
}

/** Эндпоинты телефона-шлюза (заголовок X-Gateway-Token) и панели. */
@Controller()
export class SmsGatewayController {
  constructor(private gw: SmsGatewayService, private settings: SettingsService) {}

  @Post('sms-gateway/heartbeat')
  async heartbeat(@Headers('x-gateway-token') token: string, @Body() dto: HeartbeatDto) {
    const g = await this.gw.auth(token);
    await this.gw.touch(g.id, dto);
    return { id: g.id, name: g.name, enabled: g.enabled, simSlot: g.simSlot, perMinuteLimit: g.perMinuteLimit };
  }

  @Get('sms-gateway/pull')
  async pull(@Headers('x-gateway-token') token: string) { return this.gw.pull(await this.gw.auth(token)); }

  @Post('sms-gateway/report')
  async report(@Headers('x-gateway-token') token: string, @Body() dto: ReportDto) { return this.gw.report(await this.gw.auth(token), dto); }

  @Get('admin/sms') @Auth('ADMIN', 'DISPATCHER')
  overview() { return this.gw.overview(); }

  @Get('admin/sms/messages') @Auth('ADMIN', 'DISPATCHER')
  messages(@Query('status') status?: string, @Query('limit') limit?: string) { return this.gw.messages(status, Number(limit) || 100); }

  @Post('admin/sms/gateways') @Auth('ADMIN')
  create(@Body() dto: CreateGatewayDto) { return this.gw.create(dto.name); }

  @Patch('admin/sms/gateways/:id') @Auth('ADMIN')
  patch(@Param('id') id: string, @Body() dto: PatchGatewayDto) { return this.gw.patch(id, dto); }

  @Post('admin/sms/gateways/:id/token') @Auth('ADMIN')
  rotate(@Param('id') id: string) { return this.gw.rotate(id); }

  @Delete('admin/sms/gateways/:id') @Auth('ADMIN')
  remove(@Param('id') id: string) { return this.gw.remove(id); }
}
