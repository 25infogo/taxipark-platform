// SuperTaxi 001 (FR-030–FR-032): доплаты к поездке («Багаж» и другие виды, которые задаёт администратор).
// Водитель только отмечает доплату кнопкой — сумма всегда берётся из тарифа (Принцип III), ввести свою нельзя.
// Клиент сразу видит новую цену и получает уведомление; подтверждение клиента не требуется.
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { DB, InjectDb } from '../common/infra';
import { PushService } from '../notifications/notifications';
import { WalletService } from '../billing/billing.module';
import { OrderViewService } from '../core/order-view.service';
import { RealtimeService } from '../core/realtime';
import {
  drivers, orders, orderSurcharges, surchargeTypes, tariffs, tariffSurcharges, users, zoneTariffSurcharges, Order,
} from '../db/schema';

const OPEN_FOR_DRIVER = ['ARRIVED', 'IN_PROGRESS'];

@Injectable()
export class SurchargesService {
  constructor(
    @InjectDb() private db: DB, private views: OrderViewService, private rt: RealtimeService,
    private push: PushService, private wallet: WalletService,
  ) {}

  /** Суммы доплат для заказа: тариф зоны (режим ZONE) или тариф класса (режим счётчика). */
  async amountsFor(o: Order) {
    const types = await this.db.select().from(surchargeTypes).where(eq(surchargeTypes.active, true)).orderBy(asc(surchargeTypes.sort));
    const rows = o.pricingMode === 'ZONE' && o.zoneTariffId
      ? await this.db.select({ id: zoneTariffSurcharges.surchargeTypeId, amount: zoneTariffSurcharges.amount }).from(zoneTariffSurcharges)
        .where(eq(zoneTariffSurcharges.zoneTariffId, o.zoneTariffId))
      : await this.db.select({ id: tariffSurcharges.surchargeTypeId, amount: tariffSurcharges.amount }).from(tariffSurcharges)
        .where(eq(tariffSurcharges.tariffId, o.tariffId));
    const byType = new Map(rows.map((r) => [r.id, r.amount]));
    return types.map((t) => ({ id: t.id, code: t.code, nameRu: t.nameRu, nameUz: t.nameUz, amount: byType.get(t.id) ?? null }));
  }

  /** Активные доплаты заказа. */
  active(orderId: string) {
    return this.db.select({
      id: orderSurcharges.id, code: surchargeTypes.code, nameRu: surchargeTypes.nameRu, nameUz: surchargeTypes.nameUz,
      amount: orderSurcharges.amount, addedAt: orderSurcharges.addedAt,
    }).from(orderSurcharges).innerJoin(surchargeTypes, eq(surchargeTypes.id, orderSurcharges.surchargeTypeId))
      .where(and(eq(orderSurcharges.orderId, orderId), isNull(orderSurcharges.removedAt)));
  }

  private async driverOrder(driverId: string, orderId: string) {
    const [o] = await this.db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.driverId, driverId)));
    if (!o) throw new NotFoundException('Заказ не найден');
    return o;
  }

  /** Для экрана водителя: какие доплаты можно отметить и какие уже отмечены. */
  async forDriver(driverId: string, orderId: string) {
    const o = await this.driverOrder(driverId, orderId);
    const [types, act] = await Promise.all([this.amountsFor(o), this.active(orderId)]);
    return {
      types: types.filter((t) => t.amount !== null).map((t) => ({ ...t, added: act.find((a) => a.code === t.code)?.id ?? null })),
      priceNow: o.estimatedPrice + o.surchargesTotal,
    };
  }

  async add(driverId: string, driverUserId: string, orderId: string, code: string) {
    const o = await this.driverOrder(driverId, orderId);
    if (!OPEN_FOR_DRIVER.includes(o.status)) throw new BadRequestException('Доплату можно отметить с момента «На месте» до завершения поездки');
    const type = (await this.amountsFor(o)).find((t) => t.code === code);
    if (!type) throw new BadRequestException('Такой доплаты нет');
    if (type.amount === null) throw new BadRequestException('Сумма этой доплаты не задана в тарифе — обратитесь к оператору');
    const added = await this.db.transaction(async (tx) => {
      const [exists] = await tx.select({ id: orderSurcharges.id }).from(orderSurcharges).where(and(
        eq(orderSurcharges.orderId, orderId), eq(orderSurcharges.surchargeTypeId, type.id), isNull(orderSurcharges.removedAt)));
      if (exists) throw new ConflictException({ statusCode: 409, code: 'SURCHARGE_EXISTS', message: `«${type.nameRu}» уже добавлено` });
      const [row] = await tx.insert(orderSurcharges).values({ orderId, surchargeTypeId: type.id, amount: type.amount!, addedByUserId: driverUserId }).returning();
      await tx.update(orders).set({ surchargesTotal: sql`${orders.surchargesTotal} + ${type.amount}` }).where(eq(orders.id, orderId));
      return row;
    });
    const priceNow = await this.notify(orderId, 'surcharge_added', type, type.amount!);
    return { surchargeId: added.id, amount: added.amount, priceNow };
  }

  async remove(driverId: string, driverUserId: string, orderId: string, surchargeId: string) {
    const o = await this.driverOrder(driverId, orderId);
    if (!OPEN_FOR_DRIVER.includes(o.status)) throw new BadRequestException('Снять доплату можно только до завершения поездки');
    const s = await this.markRemoved(orderId, surchargeId, driverUserId, null);
    const priceNow = await this.notify(orderId, 'surcharge_removed', s.type, s.amount);
    return { ok: true, priceNow };
  }

  /**
   * Оператор снимает доплату (в т.ч. после завершения — по жалобе клиента). Причина обязательна.
   * После завершения: итог и комиссия пересчитываются, разница комиссии возвращается водителю (сторно в журнале операций).
   */
  async adminRemove(orderId: string, surchargeId: string, staffUserId: string, reason: string) {
    const [o] = await this.db.select().from(orders).where(eq(orders.id, orderId));
    if (!o) throw new NotFoundException('Заказ не найден');
    const s = await this.markRemoved(orderId, surchargeId, staffUserId, reason);
    if (o.status === 'COMPLETED' && o.finalPrice !== null && o.driverId) {
      const [d] = await this.db.select().from(drivers).where(eq(drivers.id, o.driverId));
      const [t] = await this.db.select().from(tariffs).where(eq(tariffs.id, o.tariffId));
      const pct = d?.commissionPercent ?? t.commissionPercent;
      const finalPrice = Math.max(0, o.finalPrice - s.amount);
      const commission = Math.round((finalPrice * pct) / 100);
      await this.db.transaction(async (tx) => {
        await tx.update(orders).set({ finalPrice, toPay: Math.max(0, (o.toPay ?? finalPrice) - s.amount), commission }).where(eq(orders.id, orderId));
        const back = (o.commission ?? 0) - commission;
        if (back) await this.wallet.driverTx(tx as unknown as DB, o.driverId!, 'ADJUSTMENT', back, orderId, `Сторно комиссии: снята доплата «${s.type.nameRu}» (${reason})`);
      });
    }
    const v = await this.views.broadcast(orderId);
    return { ok: true, order: v };
  }

  private async markRemoved(orderId: string, surchargeId: string, userId: string, reason: string | null) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(orderSurcharges).where(and(eq(orderSurcharges.id, surchargeId), eq(orderSurcharges.orderId, orderId)));
      if (!row || row.removedAt) throw new NotFoundException('Доплата не найдена или уже снята');
      await tx.update(orderSurcharges).set({ removedAt: new Date(), removedByUserId: userId, removeReason: reason }).where(eq(orderSurcharges.id, surchargeId));
      await tx.update(orders).set({ surchargesTotal: sql`greatest(0, ${orders.surchargesTotal} - ${row.amount})` }).where(eq(orders.id, orderId));
      const [type] = await tx.select().from(surchargeTypes).where(eq(surchargeTypes.id, row.surchargeTypeId));
      return { amount: row.amount, type: { code: type.code, nameRu: type.nameRu, nameUz: type.nameUz } };
    });
  }

  /** Клиенту — событие и push с суммой; всем сторонам — обновлённый заказ. Возвращает текущую цену. */
  private async notify(orderId: string, reason: 'surcharge_added' | 'surcharge_removed',
    type: { code: string; nameRu: string; nameUz: string }, amount: number) {
    const [o] = await this.db.select().from(orders).where(eq(orders.id, orderId));
    const priceNow = o.estimatedPrice + o.surchargesTotal;
    this.rt.toUser(o.clientId, 'order:price_changed', {
      orderId, reason, surcharge: { code: type.code, nameRu: type.nameRu, nameUz: type.nameUz, amount }, priceNow,
    });
    const [c] = await this.db.select({ fcm: users.fcmToken, lang: users.language }).from(users).where(eq(users.id, o.clientId));
    const uz = c?.lang === 'uz';
    const title = reason === 'surcharge_added'
      ? (uz ? `Qo‘shimcha to‘lov: ${type.nameUz} +${amount} so‘m` : `Доплата: ${type.nameRu} +${amount} сум`)
      : (uz ? `${type.nameUz} olib tashlandi` : `Доплата «${type.nameRu}» снята`);
    await this.push.send(c?.fcm, title, uz ? `Joriy narx: ${priceNow} so‘m` : `Цена поездки сейчас: ${priceNow} сум`, { type: 'order', orderId });
    await this.views.broadcast(orderId);
    return priceNow;
  }
}
