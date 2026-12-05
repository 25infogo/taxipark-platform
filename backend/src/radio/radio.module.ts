// «Рация» (003-driver-radio): голосовые сообщения оператора и водителей.
// Каналы: ALL — общий эфир (все водители и операторы); DRIVER — личный канал оператор ↔ водитель driverId.
// Доступ проверяет сервер: водитель видит только общий эфир и свой личный канал (FR-R05), файлы — только участникам (FR-R07).
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Logger, Module, NotFoundException, Param, Post, Query, Res,
  UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Cron, CronExpression } from '@nestjs/schedule';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { createReadStream, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb, SettingsService } from '../common/infra';
import { drivers, radioMessages, users } from '../db/schema';
import { RealtimeService } from '../core/realtime';
import { CoreModule } from '../core/core.module';
import { AuthModule } from '../auth/auth.module';

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? join(process.cwd(), 'uploads');
const MAX_BYTES = 1_500_000;

class SendDto {
  @IsIn(['ALL', 'DRIVER']) channel: 'ALL' | 'DRIVER';
  @IsOptional() @IsString() driverId?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(600_000) durationMs: number;
}

/** Тип аудио по первым байтам: m4a/mp4 (ftyp), webm (EBML), ogg — остальное не принимаем. */
function sniff(b: Buffer): { mime: string; ext: string } | null {
  if (b.length > 12 && b.toString('latin1', 4, 8) === 'ftyp') return { mime: 'audio/mp4', ext: 'm4a' };
  if (b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { mime: 'audio/webm', ext: 'webm' };
  if (b.length > 4 && b.toString('latin1', 0, 4) === 'OggS') return { mime: 'audio/ogg', ext: 'ogg' };
  return null;
}

@Injectable()
export class RadioService {
  private log = new Logger('Radio');
  constructor(@InjectDb() private db: DB, private settings: SettingsService, private rt: RealtimeService) {}

  private isStaff(u: JwtUser) { return u.role === 'ADMIN' || u.role === 'DISPATCHER'; }

  async send(u: JwtUser, dto: SendDto, file?: Express.Multer.File) {
    const s = await this.settings.get();
    if (!s.radioEnabled) throw new ForbiddenException('Рация выключена в настройках парка');
    if (!file?.buffer?.length) throw new BadRequestException('Нет записи');
    if (file.size > MAX_BYTES) throw new BadRequestException('Запись слишком большая');
    if (dto.durationMs < 500) throw new BadRequestException('Слишком короткое сообщение');
    if (dto.durationMs > (Number(s.radioMaxSec) || 60) * 1000 + 1500) throw new BadRequestException(`Не длиннее ${s.radioMaxSec} секунд`);
    const kind = sniff(file.buffer);
    if (!kind) throw new BadRequestException('Поддерживаются только аудиозаписи (m4a, webm, ogg)');

    let driverId: string | null = null;
    if (u.role === 'DRIVER') {
      if (!u.driverId) throw new ForbiddenException();
      if (dto.channel === 'ALL' && !s.radioDriversToAll) throw new ForbiddenException('Говорить в общий эфир могут только операторы');
      if (dto.channel === 'DRIVER') driverId = u.driverId; // водитель пишет только в свой канал с диспетчером
    } else if (this.isStaff(u)) {
      if (dto.channel === 'DRIVER') {
        if (!dto.driverId) throw new BadRequestException('Выберите водителя');
        const [d] = await this.db.select({ id: drivers.id }).from(drivers).where(eq(drivers.id, dto.driverId));
        if (!d) throw new NotFoundException('Водитель не найден');
        driverId = d.id;
      }
    } else throw new ForbiddenException();

    const id = randomUUID();
    const rel = join('radio', new Date().toISOString().slice(0, 10), `${id}.${kind.ext}`);
    mkdirSync(join(UPLOAD_DIR, 'radio', new Date().toISOString().slice(0, 10)), { recursive: true });
    writeFileSync(join(UPLOAD_DIR, rel), file.buffer);
    const [row] = await this.db.insert(radioMessages).values({
      id, channel: dto.channel, driverId, fromUserId: u.sub, fromRole: u.role as any,
      durationMs: Math.round(dto.durationMs), mime: kind.mime, path: rel, size: file.size,
    }).returning();
    const msg = (await this.view([row]))[0];
    if (dto.channel === 'ALL') { this.rt.toDrivers('radio:message', msg); this.rt.toAdmins('radio:message', msg); }
    else { this.rt.toDriver(driverId!, 'radio:message', msg); this.rt.toAdmins('radio:message', msg); }
    return msg;
  }

  /** Сообщения с подписью отправителя: позывной и имя водителя или «Диспетчер». */
  private async view(rows: (typeof radioMessages.$inferSelect)[]) {
    if (!rows.length) return [];
    const ids = [...new Set(rows.map((r) => r.fromUserId))];
    const people = await this.db.select({ id: users.id, name: users.name, callsign: drivers.callsign, driverId: drivers.id })
      .from(users).leftJoin(drivers, eq(drivers.userId, users.id)).where(sql`${users.id} in ${ids}`);
    const byId = new Map(people.map((p) => [p.id, p]));
    const toIds = [...new Set(rows.map((r) => r.driverId).filter((x): x is string => !!x))];
    const targets = toIds.length ? await this.db.select({ id: drivers.id, callsign: drivers.callsign, name: users.name })
      .from(drivers).innerJoin(users, eq(users.id, drivers.userId)).where(sql`${drivers.id} in ${toIds}`) : [];
    const tById = new Map(targets.map((t) => [t.id, t]));
    return rows.map((r) => {
      const p = byId.get(r.fromUserId);
      const staff = r.fromRole === 'ADMIN' || r.fromRole === 'DISPATCHER';
      const t = r.driverId ? tById.get(r.driverId) : undefined;
      return {
        id: r.id, channel: r.channel, driverId: r.driverId, durationMs: r.durationMs, mime: r.mime, createdAt: r.createdAt,
        fromUserId: r.fromUserId, fromRole: r.fromRole, fromStaff: staff, fromName: staff ? 'Диспетчер' : (p?.name ?? 'Водитель'),
        fromCallsign: staff ? null : (p?.callsign ?? null), toCallsign: t?.callsign ?? null, toName: t?.name ?? null,
      };
    });
  }

  async list(u: JwtUser, channel: 'ALL' | 'DRIVER', driverId?: string, before?: string) {
    let cond;
    if (channel === 'ALL') cond = eq(radioMessages.channel, 'ALL');
    else {
      const target = u.role === 'DRIVER' ? u.driverId : driverId;
      if (!target) throw new BadRequestException('Выберите водителя');
      if (u.role === 'DRIVER' && driverId && driverId !== u.driverId) throw new ForbiddenException('Чужой канал недоступен');
      if (u.role !== 'DRIVER' && !this.isStaff(u)) throw new ForbiddenException();
      cond = and(eq(radioMessages.channel, 'DRIVER'), eq(radioMessages.driverId, target));
    }
    if (u.role === 'CLIENT') throw new ForbiddenException();
    const rows = await this.db.select().from(radioMessages)
      .where(before ? and(cond, lt(radioMessages.createdAt, new Date(before))) : cond)
      .orderBy(desc(radioMessages.createdAt)).limit(50);
    return (await this.view(rows)).reverse();
  }

  /** Личные каналы для оператора: водитель и последнее сообщение. */
  async channels() {
    const rows = await this.db.execute(sql`
      select distinct on (m.driver_id) m.driver_id "driverId", m.created_at "lastAt", m.from_role "lastFromRole",
             d.callsign, u.name, d.online
      from radio_messages m join drivers d on d.id = m.driver_id join users u on u.id = d.user_id
      where m.channel = 'DRIVER' and m.created_at > now() - interval '7 days'
      order by m.driver_id, m.created_at desc`);
    return ((rows as any).rows ?? rows).sort((a: any, b: any) => +new Date(b.lastAt) - +new Date(a.lastAt));
  }

  /** Файл записи — только участникам канала (токен в query, чтобы работал тег <audio>). */
  async file(u: JwtUser, id: string) {
    const [m] = await this.db.select().from(radioMessages).where(eq(radioMessages.id, id));
    if (!m) throw new NotFoundException();
    if (u.role === 'CLIENT') throw new ForbiddenException();
    if (u.role === 'DRIVER' && m.channel === 'DRIVER' && m.driverId !== u.driverId) throw new ForbiddenException();
    const path = join(UPLOAD_DIR, m.path);
    if (!existsSync(path)) throw new NotFoundException('Запись удалена по сроку хранения');
    return { path, mime: m.mime, size: m.size };
  }

  @Cron(CronExpression.EVERY_HOUR)
  async cleanup() {
    const s = await this.settings.get();
    const days = Math.max(1, Number(s.radioRetentionDays) || 7);
    const old = await this.db.select({ id: radioMessages.id, path: radioMessages.path }).from(radioMessages)
      .where(lt(radioMessages.createdAt, new Date(Date.now() - days * 86400_000))).limit(5000);
    for (const m of old) { try { unlinkSync(join(UPLOAD_DIR, m.path)); } catch { /* файла уже нет */ } }
    if (old.length) {
      await this.db.delete(radioMessages).where(lt(radioMessages.createdAt, new Date(Date.now() - days * 86400_000)));
      this.log.log(`Удалено записей рации: ${old.length}`);
    }
  }
}

@Controller()
export class RadioController {
  constructor(private radio: RadioService, private jwt: JwtService) {}

  /** multipart/form-data: file (аудио), channel ALL|DRIVER, driverId (оператору — кому), durationMs. */
  @Post('radio/messages') @Auth('DRIVER', 'ADMIN', 'DISPATCHER')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES } }))
  send(@CurrentUser() u: JwtUser, @Body() dto: SendDto, @UploadedFile() file?: Express.Multer.File) { return this.radio.send(u, dto, file); }

  @Get('radio/messages') @Auth('DRIVER', 'ADMIN', 'DISPATCHER')
  list(@CurrentUser() u: JwtUser, @Query('channel') channel: string, @Query('driverId') driverId?: string, @Query('before') before?: string) {
    return this.radio.list(u, channel === 'DRIVER' ? 'DRIVER' : 'ALL', driverId, before);
  }

  @Get('radio/channels') @Auth('ADMIN', 'DISPATCHER')
  channels() { return this.radio.channels(); }

  @Get('radio/messages/:id/audio')
  async audio(@Param('id') id: string, @Query('token') token: string, @Res() res: Response) {
    let u: JwtUser;
    try { u = this.jwt.verify<JwtUser>(token); } catch { throw new ForbiddenException(); }
    const f = await this.radio.file(u, id);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Length', String(f.size));
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    createReadStream(f.path).pipe(res);
  }
}

@Module({ imports: [AuthModule, CoreModule], controllers: [RadioController], providers: [RadioService] })
export class RadioModule {}
