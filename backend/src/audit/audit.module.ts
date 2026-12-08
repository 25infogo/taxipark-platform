// Журнал аудита (SuperTaxi 001, FR-023): кто из персонала, что, когда и почему изменил.
// Каждый успешный изменяющий запрос администратора или диспетчера записывается автоматически
// (StaffAuditInterceptor), поэтому новые эндпоинты панели попадают в журнал без доработок.
// Таблица audit_log только дополняется: UPDATE и DELETE запрещены триггером в БД (миграция 0008).
import {
  CallHandler, Controller, ExecutionContext, Get, Global, Injectable, Logger, Module, NestInterceptor, Query,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { and, desc, eq, SQL } from 'drizzle-orm';
import { Observable, tap } from 'rxjs';
import { DB, InjectDb } from '../common/infra';
import { Auth, JwtUser } from '../common/auth';
import { auditLog, Role } from '../db/schema';

export interface AuditEntry {
  actorUserId?: string | null; actorRole?: Role | null; action: string;
  entity?: string | null; entityId?: string | null; reason?: string | null;
  before?: unknown; after?: unknown; ip?: string | null;
}

/** Поля, которые нельзя сохранять в журнал даже в открытом виде запроса. */
const SECRET_KEY = /pass|secret|token|key$|^card|^pan$|otp/i;

export function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || depth > 4) return value ?? null;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitize(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? '***' : sanitize(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 500) return `${value.slice(0, 500)}…`;
  return value;
}

@Injectable()
export class AuditService {
  private log = new Logger('Audit');
  constructor(@InjectDb() private db: DB) {}

  /** Запись не должна ломать основное действие: ошибка журнала только логируется. */
  async record(e: AuditEntry) {
    try {
      await this.db.insert(auditLog).values({
        actorUserId: e.actorUserId ?? null, actorRole: e.actorRole ?? null, action: e.action.slice(0, 200),
        entity: e.entity ?? null, entityId: e.entityId ?? null, reason: e.reason ?? null,
        before: (sanitize(e.before) ?? null) as any, after: (sanitize(e.after) ?? null) as any, ip: e.ip ?? null,
      });
    } catch (err) {
      this.log.error(`Не удалось записать аудит ${e.action}: ${(err as Error).message}`);
    }
  }

  list(f: { entity?: string; entityId?: string; actor?: string; limit?: number; offset?: number }) {
    const conds: SQL[] = [];
    if (f.entity) conds.push(eq(auditLog.entity, f.entity));
    if (f.entityId) conds.push(eq(auditLog.entityId, f.entityId));
    if (f.actor) conds.push(eq(auditLog.actorUserId, f.actor));
    return this.db.select().from(auditLog).where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(auditLog.id)).limit(Math.min(f.limit ?? 100, 500)).offset(f.offset ?? 0);
  }
}

/**
 * Пишет в журнал каждый успешный POST/PUT/PATCH/DELETE от ADMIN или DISPATCHER.
 * action — «метод + маршрут» (например, `POST /api/admin/orders/:id/cancel`), entity — раздел панели,
 * entityId — :id из пути, reason — поле reason из тела, after — тело запроса без секретов.
 */
@Injectable()
export class StaffAuditInterceptor implements NestInterceptor {
  constructor(private audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest();
    const user: JwtUser | undefined = req.user;
    const staff = user && (user.role === 'ADMIN' || user.role === 'DISPATCHER');
    if (!staff || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next.handle();
    const route: string = req.route?.path ?? req.path ?? '';
    const parts = route.split('/').filter((p: string) => p && p !== 'api' && !p.startsWith(':'));
    const entity = parts[0] === 'admin' ? parts[1] ?? 'admin' : parts[0] ?? null;
    return next.handle().pipe(tap(() => {
      void this.audit.record({
        actorUserId: user!.sub, actorRole: user!.role, action: `${req.method} ${route}`,
        entity, entityId: req.params?.id ?? null,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : null,
        // тело запросов входа и 2FA не сохраняем: там одноразовые коды
        after: !/totp|login/i.test(route) && req.body && Object.keys(req.body).length ? req.body : null, ip: req.ip ?? null,
      });
    }));
  }
}

class AuditQuery {
  @IsOptional() @IsString() entity?: string;
  @IsOptional() @IsString() entityId?: string;
  @IsOptional() @IsString() actor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

@Controller('admin/audit')
@Auth('ADMIN')
class AuditController {
  constructor(private audit: AuditService) {}
  @Get() list(@Query() q: AuditQuery) { return this.audit.list(q); }
}

@Global()
@Module({
  controllers: [AuditController],
  providers: [AuditService, { provide: APP_INTERCEPTOR, useClass: StaffAuditInterceptor }],
  exports: [AuditService],
})
export class AuditModule {}
