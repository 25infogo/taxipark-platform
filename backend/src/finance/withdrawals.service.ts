// Вывод средств водителя на банковскую карту.
//
// 1. Сумма сразу удерживается с баланса (PAYOUT), чтобы её нельзя было потратить повторно.
// 2. withdrawAuto + автоматический провайдер → выплата проводится сразу; при отказе сумма возвращается (PAYOUT_REFUND).
// 3. Иначе заявка ждёт оператора: «Выплачено» (после ручного перевода) или «Отклонить» (возврат на баланс).
// Ограничения: минимальная сумма, дневной лимит, баланс после вывода не может стать отрицательным.
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { DB, InjectDb, SettingsService } from '../common/infra';
import { WalletService } from '../billing/billing.module';
import { PushService } from '../notifications/notifications';
import { RealtimeService } from '../core/realtime';
import { drivers, users, withdrawals } from '../db/schema';
import { TelegramService } from './telegram.service';
import { decryptCard, encryptCard, maskCard, PayoutProvider, validCard } from './payout';

const fmt = (n: number) => n.toLocaleString('ru-RU');

@Injectable()
export class WithdrawalsService {
  private log = new Logger('Withdrawals');
  readonly provider = new PayoutProvider();

  constructor(
    @InjectDb() private db: DB, private wallet: WalletService, private settings: SettingsService,
    private tg: TelegramService, private push: PushService, private rt: RealtimeService,
  ) {}

  /** Сколько можно вывести сейчас (баланс и остаток дневного лимита). */
  async available(driverId: string) {
    const s = await this.settings.get();
    const [d] = await this.db.select({ balance: drivers.balance }).from(drivers).where(eq(drivers.id, driverId));
    const since = new Date(); since.setHours(0, 0, 0, 0);
    const [{ today }] = await this.db.select({ today: sql<number>`coalesce(sum(${withdrawals.amount}),0)::int` }).from(withdrawals)
      .where(and(eq(withdrawals.driverId, driverId), gte(withdrawals.createdAt, since),
        inArray(withdrawals.status, ['PENDING', 'PROCESSING', 'PAID'])));
    const feeK = 1 + s.withdrawFeePercent / 100;
    const max = Math.max(0, Math.min(Math.floor(d.balance / feeK), s.withdrawDailyMax - today));
    return { balance: d.balance, max, min: s.withdrawMin, dailyLeft: s.withdrawDailyMax - today, feePercent: s.withdrawFeePercent };
  }

  /** Последняя карта водителя (для быстрого повтора в боте/приложении). */
  async lastCard(driverId: string) {
    const [w] = await this.db.select({ masked: withdrawals.cardMasked, enc: withdrawals.cardEnc }).from(withdrawals)
      // предпочтительно карта, на которую выплата уже проходила успешно
      .where(eq(withdrawals.driverId, driverId))
      .orderBy(sql`case when ${withdrawals.status} = 'PAID' then 0 else 1 end`, desc(withdrawals.createdAt)).limit(1);
    return w ?? null;
  }

  async request(driverId: string, amount: number, card: { pan?: string; useLast?: boolean }, source: 'APP' | 'TELEGRAM' | 'ADMIN') {
    let pan = card.pan?.replace(/\s+/g, '');
    if (card.useLast) {
      const last = await this.lastCard(driverId);
      if (!last) throw new BadRequestException('Нет сохранённой карты');
      pan = decryptCard(last.enc);
    }
    if (!pan || !validCard(pan)) throw new BadRequestException('Некорректный номер карты');
    const av = await this.available(driverId);
    amount = Math.floor(amount);
    if (amount < av.min) throw new BadRequestException(`Минимальная сумма вывода ${fmt(av.min)} сум`);
    if (amount > av.max) throw new BadRequestException(`Доступно к выводу ${fmt(av.max)} сум`);
    const fee = Math.ceil((amount * av.feePercent) / 100);

    const w = await this.db.transaction(async (tx) => {
      // блокировка строки водителя: защита от двух одновременных заявок
      const [d] = await tx.execute(sql`select balance from drivers where id = ${driverId} for update`).then((r) => r.rows as any[]);
      if (d.balance < amount + fee) throw new BadRequestException('Недостаточно средств');
      const [row] = await tx.insert(withdrawals).values({
        driverId, amount, cardMasked: maskCard(pan!), cardEnc: encryptCard(pan!), source,
        status: this.provider.automatic && (await this.settings.get()).withdrawAuto ? 'PROCESSING' : 'PENDING',
      }).returning();
      await this.wallet.driverTx(tx as unknown as DB, driverId, 'PAYOUT', -(amount + fee), undefined,
        `Вывод на карту ${row.cardMasked} (заявка №${row.number})${fee ? `, комиссия ${fmt(fee)}` : ''}`);
      return row;
    });
    this.rt.toAdmins('withdrawal:new', { id: w.id, number: w.number, amount, driverId });
    if (w.status === 'PROCESSING') return this.execute(w.id);
    await this.notify(w.id, `Заявка №${w.number} на вывод ${fmt(amount)} сум на карту ${w.cardMasked} принята и будет обработана оператором.`);
    return this.get(w.id);
  }

  /** Проведение выплаты через провайдера. */
  async execute(id: string, operatorId?: string) {
    const [w] = await this.db.update(withdrawals).set({ status: 'PROCESSING' })
      .where(and(eq(withdrawals.id, id), inArray(withdrawals.status, ['PENDING', 'PROCESSING']))).returning();
    if (!w) throw new BadRequestException('Заявка уже обработана');
    const r = await this.provider.payout(decryptCard(w.cardEnc), w.amount, `wd${w.number}`);
    if (r.ok) {
      await this.db.update(withdrawals).set({ status: 'PAID', providerRef: r.ref, processedAt: new Date(), processedById: operatorId })
        .where(eq(withdrawals.id, id));
      await this.notify(id, `Выплата №${w.number}: ${fmt(w.amount)} сум отправлены на карту ${w.cardMasked}.`);
    } else if (r.error === 'manual') {
      await this.db.update(withdrawals).set({ status: 'PENDING' }).where(eq(withdrawals.id, id));
    } else {
      await this.fail(id, r.error ?? 'Ошибка выплаты', 'FAILED', operatorId);
    }
    return this.get(id);
  }

  /** Оператор отметил, что перевёл деньги вручную. */
  async markPaid(id: string, operatorId: string, comment?: string) {
    const [w] = await this.db.update(withdrawals).set({ status: 'PAID', processedAt: new Date(), processedById: operatorId, comment })
      .where(and(eq(withdrawals.id, id), inArray(withdrawals.status, ['PENDING', 'PROCESSING']))).returning();
    if (!w) throw new BadRequestException('Заявка уже обработана');
    await this.notify(id, `Выплата №${w.number}: ${fmt(w.amount)} сум отправлены на карту ${w.cardMasked}.`);
    return this.get(id);
  }

  async reject(id: string, operatorId: string, reason: string) {
    return this.fail(id, reason, 'REJECTED', operatorId);
  }

  private async fail(id: string, reason: string, status: 'FAILED' | 'REJECTED', operatorId?: string) {
    const [w] = await this.db.update(withdrawals).set({ status, comment: reason, processedAt: new Date(), processedById: operatorId })
      .where(and(eq(withdrawals.id, id), inArray(withdrawals.status, ['PENDING', 'PROCESSING']))).returning();
    if (!w) throw new BadRequestException('Заявка уже обработана');
    const s = await this.settings.get();
    const fee = Math.ceil((w.amount * s.withdrawFeePercent) / 100);
    await this.wallet.driverTx(this.db, w.driverId, 'PAYOUT_REFUND', w.amount + fee, undefined, `Возврат по заявке №${w.number}: ${reason}`);
    await this.notify(id, `Заявка №${w.number} не выполнена: ${reason}. ${fmt(w.amount)} сум возвращены на баланс.`);
    return this.get(id);
  }

  async get(id: string) {
    const [w] = await this.db.select({
      id: withdrawals.id, number: withdrawals.number, driverId: withdrawals.driverId, amount: withdrawals.amount,
      cardMasked: withdrawals.cardMasked, status: withdrawals.status, source: withdrawals.source, comment: withdrawals.comment,
      createdAt: withdrawals.createdAt, processedAt: withdrawals.processedAt,
    }).from(withdrawals).where(eq(withdrawals.id, id));
    if (!w) throw new NotFoundException();
    return w;
  }

  list(filter: { driverId?: string; status?: string[] }, limit = 100) {
    return this.db.select({
      id: withdrawals.id, number: withdrawals.number, driverId: withdrawals.driverId, amount: withdrawals.amount,
      cardMasked: withdrawals.cardMasked, status: withdrawals.status, source: withdrawals.source, comment: withdrawals.comment,
      createdAt: withdrawals.createdAt, processedAt: withdrawals.processedAt, driverName: users.name, driverPhone: users.phone,
    }).from(withdrawals).innerJoin(drivers, eq(drivers.id, withdrawals.driverId)).innerJoin(users, eq(users.id, drivers.userId))
      .where(and(
        filter.driverId ? eq(withdrawals.driverId, filter.driverId) : undefined,
        filter.status?.length ? inArray(withdrawals.status, filter.status as any) : undefined,
      )).orderBy(desc(withdrawals.createdAt)).limit(limit);
  }

  private async notify(id: string, text: string) {
    const w = await this.get(id);
    await this.tg.notifyDriver(w.driverId, text);
    const [u] = await this.db.select({ fcm: users.fcmToken }).from(users).innerJoin(drivers, eq(drivers.userId, users.id))
      .where(eq(drivers.id, w.driverId));
    await this.push.send(u?.fcm, 'Вывод средств', text, { type: 'withdrawal', id });
    this.rt.toDriver(w.driverId, 'withdrawal:update', w);
    this.rt.toAdmins('withdrawal:update', w);
  }
}
