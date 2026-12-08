// FR-012: заказ без водителя.
//  1) через noDriversAlertSec после начала поиска — сигнал оператору `order:alert` (поиск продолжается);
//  2) если ещё через noDriversAutoCancelSec водитель так и не назначен — отмена системой (SYSTEM)
//     с push и SMS клиенту. Назначение водителя оператором или водителем снимает и сигнал, и отмену.
import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { and, inArray, isNull, lte, sql } from 'drizzle-orm';
import { DB, InjectDb, RedisService, SettingsService } from '../common/infra';
import { orders, users } from '../db/schema';
import { RealtimeService } from '../core/realtime';
import { PushService, SmsService } from '../notifications/notifications';
import { OrdersService } from './orders.service';

const WAITING = ['SEARCHING', 'NO_DRIVERS'] as const;

@Injectable()
export class NoDriversWatch {
  private log = new Logger('NoDrivers');
  private busy = false;

  constructor(
    @InjectDb() private db: DB, private redis: RedisService, private settings: SettingsService, private rt: RealtimeService,
    private orders: OrdersService, private push: PushService, private sms: SmsService,
  ) {}

  /** Заказы, которые ждут машину дольше порога сигнала, — для панели оператора (и после перезагрузки страницы). */
  async waiting() {
    const s = await this.settings.get();
    if (!(s.noDriversAlertSec > 0)) return [];
    const since = new Date(Date.now() - s.noDriversAlertSec * 1000);
    const rows = await this.db.select({
      id: orders.id, number: orders.number, status: orders.status, fromAddress: orders.fromAddress,
      startedAt: sql<Date>`coalesce(${orders.searchStartedAt}, ${orders.createdAt})`, clientPhone: users.phone,
    }).from(orders).innerJoin(users, sql`${users.id} = ${orders.clientId}`)
      .where(and(inArray(orders.status, [...WAITING]), isNull(orders.driverId),
        lte(sql`coalesce(${orders.searchStartedAt}, ${orders.createdAt})`, since)));
    return rows.map((r) => this.view(r, s.noDriversAutoCancelSec, s.noDriversAlertSec));
  }

  private view(r: { id: string; number: number; status: string; fromAddress: string; startedAt: Date | string; clientPhone: string },
    cancelSec: number, alertSec: number) {
    const started = new Date(r.startedAt).getTime();
    return {
      orderId: r.id, number: r.number, status: r.status, fromAddress: r.fromAddress, clientPhone: r.clientPhone,
      waitingSec: Math.round((Date.now() - started) / 1000),
      autoCancelAt: cancelSec > 0 ? new Date(started + (alertSec + cancelSec) * 1000).toISOString() : null,
    };
  }

  @Interval(5_000)
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const s = await this.settings.get();
      for (const w of await this.waiting()) {
        // 1) сигнал — один раз на заказ
        if (await this.redis.set(`order:${w.orderId}:nodrv-alert`, '1', 'EX', 86400, 'NX')) {
          this.rt.toAdmins('order:alert', { ...w, kind: 'NO_DRIVERS' });
          this.log.log(`Заказ №${w.number} ждёт машину ${w.waitingSec} с — сигнал оператору`);
        }
        // 2) автоотмена
        if (w.autoCancelAt && new Date(w.autoCancelAt).getTime() <= Date.now()) await this.autoCancel(w.orderId, s);
      }
    } catch (e: any) {
      this.log.error(e?.stack ?? e);
    } finally {
      this.busy = false;
    }
  }

  private async autoCancel(orderId: string, s: Awaited<ReturnType<SettingsService['get']>>) {
    const [o] = await this.db.select().from(orders).where(sql`${orders.id} = ${orderId}`);
    if (!o || !WAITING.includes(o.status as any) || o.driverId) return;
    try {
      await this.orders.cancel(o, 'SYSTEM', 'Свободных машин не нашлось — заказ отменён автоматически');
    } catch { return; } // статус успел измениться (водитель взял заказ) — ничего не делаем
    const [client] = await this.db.select({ phone: users.phone, fcm: users.fcmToken }).from(users).where(sql`${users.id} = ${o.clientId}`);
    await this.push.send(client?.fcm, 'Машина не найдена', 'Свободных машин рядом нет — заказ отменён. Попробуйте ещё раз чуть позже', { orderId, type: 'order' });
    if (client?.phone) {
      const phone = String(s.supportPhone ?? '').trim();
      let text = String(s.smsNoDriversText ?? '').replace('{number}', String(o.number));
      text = phone ? text.replace('{phone}', phone) : text.replace(/,?\s*или позвоните \{phone\}/, '').replace('{phone}', '');
      await this.sms.send(client.phone, text.trim(), { kind: 'NOTICE', ttlSec: 600 }).catch(() => null);
    }
    this.rt.toAdmins('order:alert:closed', { orderId, number: o.number, reason: 'AUTO_CANCELLED' });
    this.log.log(`Заказ №${o.number} отменён: водитель не найден`);
  }
}
