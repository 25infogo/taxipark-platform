// Приём платежей Click (SHOP API) и Payme (Merchant API): оплата заказов и пополнение баланса водителей.
// Платёжная система передаёт один идентификатор (merchant_trans_id / account.order_id) —
// это либо id заказа, либо id пополнения (topup). Сервис сам определяет, что оплачивается.
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';
import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { DB, InjectDb } from '../common/infra';
import { WalletService } from '../billing/billing.module';
import { RealtimeService } from '../core/realtime';
import { orders, payments, topups } from '../db/schema';
import { OrdersService } from '../orders/orders.service';
import { TelegramService } from './telegram.service';

const md5 = (s: string) => createHash('md5').update(s).digest('hex');
/** Сравнение подписей за постоянное время (без утечки через тайминг). */
const safeEq = (a: string, b: string) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
};
/** Платёжная система подключена, только если задан её секретный ключ: без ключа подпись подделывается. */
export const providerReady = (p: 'CLICK' | 'PAYME') =>
  p === 'CLICK' ? !!(process.env.CLICK_SECRET_KEY && process.env.CLICK_SERVICE_ID) : !!(process.env.PAYME_KEY && process.env.PAYME_MERCHANT_ID);
const PAYME_TIMEOUT_MS = 12 * 3600_000;

type Payable = { kind: 'order' | 'topup'; id: string; amount: number; payable: boolean; paid: boolean };

@Injectable()
export class PaymentsService {
  private log = new Logger('Payments');
  constructor(
    @InjectDb() private db: DB, private orders: OrdersService, private wallet: WalletService,
    private rt: RealtimeService, private tg: TelegramService,
  ) {}

  private async resolve(id: string): Promise<Payable | null> {
    if (!id) return null;
    const [o] = await this.db.select().from(orders).where(eq(orders.id, id));
    if (o) return { kind: 'order', id, amount: o.toPay ?? 0, payable: ['PENDING', 'FAILED'].includes(o.paymentStatus) && !!o.toPay, paid: o.paymentStatus === 'PAID' };
    const [t] = await this.db.select().from(topups).where(eq(topups.id, id));
    if (t) return { kind: 'topup', id, amount: t.amount, payable: t.status === 'PENDING', paid: t.status === 'PAID' };
    return null;
  }

  private ref(p: Payable) { return p.kind === 'order' ? { orderId: p.id } : { topupId: p.id }; }

  private async markPaid(p: Payable) {
    if (p.kind === 'order') return this.orders.onPaid(p.id, p.amount);
    const [t] = await this.db.update(topups).set({ status: 'PAID', paidAt: new Date() })
      .where(and(eq(topups.id, p.id), eq(topups.status, 'PENDING'))).returning();
    if (!t) return;
    const balance = await this.wallet.driverTx(this.db, t.driverId, 'TOPUP', t.amount, undefined, `Пополнение картой (${t.provider})`);
    this.rt.toDriver(t.driverId, 'balance:update', { balance, topupId: t.id });
    await this.tg.notifyDriver(t.driverId, `Баланс пополнен на ${t.amount.toLocaleString('ru-RU')} сум. Текущий баланс: ${balance?.toLocaleString('ru-RU')} сум.`);
  }

  private async markRefunded(p: Payable) {
    if (p.kind === 'order') return this.orders.onPaymentCancelled(p.id, p.amount);
    const [t] = await this.db.update(topups).set({ status: 'REFUNDED' }).where(eq(topups.id, p.id)).returning();
    if (t) await this.wallet.driverTx(this.db, t.driverId, 'ADJUSTMENT', -t.amount, undefined, 'Отмена пополнения картой');
  }

  /** Ссылка на оплату. amount — для пополнения; для заказа сумма берётся из заказа. */
  paymentUrl(id: string, amount: number, provider: 'CLICK' | 'PAYME') {
    const ret = process.env.PAYMENT_RETURN_URL ?? 'taxipark://payment';
    if (provider === 'CLICK') {
      const q = new URLSearchParams({
        service_id: process.env.CLICK_SERVICE_ID ?? '', merchant_id: process.env.CLICK_MERCHANT_ID ?? '',
        amount: String(amount), transaction_param: id, return_url: ret,
      });
      return `https://my.click.uz/services/pay?${q}`;
    }
    const params = `m=${process.env.PAYME_MERCHANT_ID};ac.order_id=${id};a=${amount * 100};c=${ret}`;
    return `${process.env.PAYME_CHECKOUT_URL ?? 'https://checkout.paycom.uz'}/${Buffer.from(params).toString('base64')}`;
  }

  async orderLink(clientId: string, orderId: string, provider: 'CLICK' | 'PAYME') {
    if (!providerReady(provider)) throw new BadRequestException('Онлайн-оплата через эту систему не подключена');
    const [o] = await this.db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.clientId, clientId)));
    if (!o) throw new BadRequestException('Заказ не найден');
    if (!['PENDING', 'FAILED'].includes(o.paymentStatus) || !o.toPay) throw new BadRequestException('Заказ не требует оплаты');
    return { url: this.paymentUrl(o.id, o.toPay, provider) };
  }

  async topup(driverId: string, amount: number, provider: 'CLICK' | 'PAYME') {
    if (!providerReady(provider)) throw new BadRequestException('Онлайн-оплата через эту систему не подключена');
    if (amount < 5000 || amount > 5_000_000) throw new BadRequestException('Сумма пополнения от 5 000 до 5 000 000 сум');
    const [t] = await this.db.insert(topups).values({ driverId, amount, provider }).returning();
    return { topupId: t.id, url: this.paymentUrl(t.id, amount, provider) };
  }

  // ------------------------------------------------------------------ Click

  async click(body: Record<string, string>, stage: 'prepare' | 'complete') {
    const secret = process.env.CLICK_SECRET_KEY ?? '';
    const { click_trans_id, service_id, merchant_trans_id, amount, action, sign_time, sign_string, merchant_prepare_id } = body;
    const base = { click_trans_id, merchant_trans_id };
    if (!providerReady('CLICK')) return { ...base, error: -1, error_note: 'SIGN CHECK FAILED' };
    const expected = stage === 'prepare'
      ? md5(`${click_trans_id}${service_id}${secret}${merchant_trans_id}${amount}${action}${sign_time}`)
      : md5(`${click_trans_id}${service_id}${secret}${merchant_trans_id}${merchant_prepare_id}${amount}${action}${sign_time}`);
    if (!safeEq(expected, sign_string)) return { ...base, error: -1, error_note: 'SIGN CHECK FAILED' };
    if ((stage === 'prepare' && action !== '0') || (stage === 'complete' && action !== '1')) {
      return { ...base, error: -3, error_note: 'Action not found' };
    }
    const p = await this.resolve(merchant_trans_id);
    if (!p) return { ...base, error: -5, error_note: 'Order not found' };
    if (p.paid) return { ...base, error: -4, error_note: 'Already paid' };
    if (!p.payable || Number(amount) !== p.amount) return { ...base, error: -2, error_note: 'Incorrect amount' };

    if (stage === 'prepare') {
      const [row] = await this.db.insert(payments).values({
        ...this.ref(p), provider: 'CLICK', amount: p.amount, externalId: `click:${click_trans_id}`, raw: body,
      }).onConflictDoUpdate({ target: payments.externalId, set: { raw: body } }).returning();
      return { ...base, merchant_prepare_id: row.id, error: 0, error_note: 'Success' };
    }
    const [row] = await this.db.select().from(payments).where(eq(payments.id, merchant_prepare_id));
    if (!row) return { ...base, error: -6, error_note: 'Transaction not found' };
    if (Number(body.error) < 0) {
      await this.db.update(payments).set({ status: 'FAILED', cancelledAt: new Date() }).where(eq(payments.id, row.id));
      return { ...base, merchant_confirm_id: row.id, error: -9, error_note: 'Transaction cancelled' };
    }
    await this.db.update(payments).set({ status: 'PAID', performedAt: new Date() }).where(eq(payments.id, row.id));
    await this.markPaid(p);
    return { ...base, merchant_confirm_id: row.id, error: 0, error_note: 'Success' };
  }

  // ------------------------------------------------------------------ Payme

  async payme(auth: string | undefined, rpc: { id: number; method: string; params: any }) {
    const err = (code: number, message: string, data?: string) => ({
      id: rpc?.id, error: { code, message: { ru: message, uz: message, en: message }, data },
    });
    const expected = 'Basic ' + Buffer.from(`Paycom:${process.env.PAYME_KEY ?? ''}`).toString('base64');
    if (!providerReady('PAYME') || !safeEq(auth ?? '', expected)) return err(-32504, 'Недостаточно привилегий');
    const p = rpc.params ?? {};
    const result = (r: object) => ({ id: rpc.id, result: r });

    const check = async () => {
      const t = await this.resolve(p.account?.order_id ?? '');
      if (!t) return { e: err(-31050, 'Заказ не найден', 'order_id') };
      if (!t.payable) return { e: err(-31051, 'Заказ не ожидает оплаты', 'order_id') };
      if (t.amount * 100 !== Number(p.amount)) return { e: err(-31001, 'Неверная сумма') };
      return { t };
    };
    const tx = async () => (await this.db.select().from(payments).where(eq(payments.externalId, `payme:${p.id}`)))[0];
    const view = (t: typeof payments.$inferSelect) => ({
      create_time: (t.raw as any)?.create_time ?? t.createdAt.getTime(),
      perform_time: t.performedAt?.getTime() ?? 0, cancel_time: t.cancelledAt?.getTime() ?? 0,
      transaction: t.id, state: t.state, reason: t.reason ?? null,
    });
    const target = async (t: typeof payments.$inferSelect) => (await this.resolve(t.orderId ?? t.topupId ?? ''))!;

    switch (rpc.method) {
      case 'CheckPerformTransaction': {
        const { e } = await check();
        return e ?? result({ allow: true });
      }
      case 'CreateTransaction': {
        const existing = await tx();
        if (existing) {
          if (existing.state !== 1) return err(-31008, 'Невозможно выполнить операцию');
          if (Date.now() - existing.createdAt.getTime() > PAYME_TIMEOUT_MS) {
            await this.db.update(payments).set({ state: -1, reason: 4, cancelledAt: new Date(), status: 'FAILED' }).where(eq(payments.id, existing.id));
            return err(-31008, 'Транзакция просрочена');
          }
          return result({ create_time: view(existing).create_time, transaction: existing.id, state: 1 });
        }
        const { t, e } = await check();
        if (e) return e;
        const ref = this.ref(t!);
        const busy = await this.db.select().from(payments).where(and(
          ref.orderId ? eq(payments.orderId, ref.orderId) : eq(payments.topupId, ref.topupId!),
          eq(payments.provider, 'PAYME'), eq(payments.state, 1)));
        if (busy.length) return err(-31050, 'Заказ ожидает оплаты по другой транзакции', 'order_id');
        const [row] = await this.db.insert(payments).values({
          ...ref, provider: 'PAYME', amount: t!.amount, externalId: `payme:${p.id}`, state: 1,
          raw: { create_time: Date.now(), payme_time: p.time },
        }).returning();
        return result({ create_time: view(row).create_time, transaction: row.id, state: 1 });
      }
      case 'PerformTransaction': {
        const t = await tx();
        if (!t) return err(-31003, 'Транзакция не найдена');
        if (t.state === 2) return result({ transaction: t.id, perform_time: t.performedAt!.getTime(), state: 2 });
        if (t.state !== 1) return err(-31008, 'Невозможно выполнить операцию');
        if (Date.now() - t.createdAt.getTime() > PAYME_TIMEOUT_MS) {
          await this.db.update(payments).set({ state: -1, reason: 4, cancelledAt: new Date(), status: 'FAILED' }).where(eq(payments.id, t.id));
          return err(-31008, 'Транзакция просрочена');
        }
        const performedAt = new Date();
        await this.db.update(payments).set({ state: 2, performedAt, status: 'PAID' }).where(eq(payments.id, t.id));
        await this.markPaid(await target(t));
        return result({ transaction: t.id, perform_time: performedAt.getTime(), state: 2 });
      }
      case 'CancelTransaction': {
        const t = await tx();
        if (!t) return err(-31003, 'Транзакция не найдена');
        if (t.state < 0) return result({ transaction: t.id, cancel_time: t.cancelledAt!.getTime(), state: t.state });
        const cancelledAt = new Date();
        const state = t.state === 2 ? -2 : -1;
        await this.db.update(payments).set({ state, reason: p.reason, cancelledAt, status: state === -2 ? 'REFUNDED' : 'FAILED' })
          .where(eq(payments.id, t.id));
        if (state === -2) await this.markRefunded({ ...(await target(t)), amount: t.amount });
        return result({ transaction: t.id, cancel_time: cancelledAt.getTime(), state });
      }
      case 'CheckTransaction': {
        const t = await tx();
        return t ? result(view(t)) : err(-31003, 'Транзакция не найдена');
      }
      case 'GetStatement': {
        const list = await this.db.select().from(payments).where(and(
          eq(payments.provider, 'PAYME'), gte(payments.createdAt, new Date(p.from)), lte(payments.createdAt, new Date(p.to))));
        return result({ transactions: list.map((t) => ({
          id: t.externalId!.replace('payme:', ''), time: (t.raw as any)?.payme_time, amount: t.amount * 100,
          account: { order_id: t.orderId ?? t.topupId }, ...view(t),
        })) });
      }
      default:
        return err(-32601, 'Метод не найден');
    }
  }

  list(limit = 100, statuses?: string[]) {
    return this.db.select().from(payments)
      .where(statuses?.length ? inArray(payments.status, statuses as any) : undefined)
      .orderBy(desc(payments.createdAt)).limit(limit);
  }
}
