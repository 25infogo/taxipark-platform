// Сборка представления заказа для клиента, водителя и админки + рассылка обновлений.
import { Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DB, InjectDb } from '../common/infra';
import { cars, drivers, orders, orderSurcharges, surchargeTypes, tariffs, users, Order } from '../db/schema';
import { RealtimeService } from './realtime';

const driverUser = alias(users, 'driver_user');
const CLOSED = ['COMPLETED', 'CANCELLED'];

@Injectable()
export class OrderViewService {
  constructor(@InjectDb() private db: DB, private rt: RealtimeService) {}

  async view(orderId: string) {
    const [row] = await this.db.select({
      order: orders, tariff: { id: tariffs.id, name: tariffs.name, carClass: tariffs.carClass,
        freeWaitMin: tariffs.freeWaitMin, waitPerMin: tariffs.waitPerMin },
      client: { id: users.id, name: users.name, phone: users.phone, rating: users.rating },
      driver: { id: drivers.id, lat: drivers.lastLat, lng: drivers.lastLng, callsign: drivers.callsign },
      driverUser: { name: driverUser.name, phone: driverUser.phone, rating: driverUser.rating },
      car: { brand: cars.brand, model: cars.model, color: cars.color, plate: cars.plate },
    })
      .from(orders)
      .innerJoin(tariffs, eq(tariffs.id, orders.tariffId))
      .innerJoin(users, eq(users.id, orders.clientId))
      .leftJoin(drivers, eq(drivers.id, orders.driverId))
      .leftJoin(driverUser, eq(driverUser.id, drivers.userId))
      .leftJoin(cars, eq(cars.driverId, drivers.id))
      .where(eq(orders.id, orderId));
    if (!row) return null;
    // SuperTaxi: активные доплаты (багаж и др.) и текущая цена с ними
    const surcharges = row.order.surchargesTotal > 0 || row.order.status === 'COMPLETED'
      ? await this.db.select({ id: orderSurcharges.id, code: surchargeTypes.code, nameRu: surchargeTypes.nameRu, nameUz: surchargeTypes.nameUz, amount: orderSurcharges.amount })
        .from(orderSurcharges).innerJoin(surchargeTypes, eq(surchargeTypes.id, orderSurcharges.surchargeTypeId))
        .where(and(eq(orderSurcharges.orderId, orderId), isNull(orderSurcharges.removedAt)))
      : [];
    return {
      ...row.order,
      surcharges,
      priceNow: row.order.finalPrice ?? row.order.estimatedPrice + row.order.surchargesTotal,
      tariff: row.tariff,
      client: row.client,
      driver: row.driver?.id ? { ...row.driver, ...row.driverUser, car: row.car } : null,
    };
  }

  /**
   * FR-015: номера телефонов сторон видны только во время заказа. После завершения или отмены клиент
   * не получает номер водителя, а водитель — номер клиента и пассажира. Персоналу номера видны всегда.
   */
  forParticipant<T extends { status: string; client?: any; driver?: any; passengerPhone?: string | null } | null>(v: T): T {
    if (!v || !CLOSED.includes(v.status)) return v;
    return {
      ...v,
      passengerPhone: null,
      client: v.client ? { ...v.client, phone: null } : v.client,
      driver: v.driver ? { ...v.driver, phone: null } : v.driver,
    };
  }

  /** Для водителя скрываем лишнее о клиенте до принятия заказа (телефон — только после назначения). */
  offerView(o: Order, tariffName: string, clientRating: number, distanceM: number) {
    return {
      id: o.id, number: o.number, tariff: tariffName, fromAddress: o.fromAddress, fromLat: o.fromLat, fromLng: o.fromLng,
      toAddress: o.toAddress, toLat: o.toLat, toLng: o.toLng, stops: o.stops, comment: o.comment, entrance: o.entrance,
      estDistanceM: o.estDistanceM, estDurationS: o.estDurationS, price: o.estimatedPrice, surge: o.surge,
      paymentMethod: o.paymentMethod, clientRating, pickupDistanceM: distanceM, scheduledAt: o.scheduledAt,
    };
  }

  async broadcast(orderId: string) {
    const v = await this.view(orderId);
    if (!v) return null;
    const pub = this.forParticipant(v);
    this.rt.toUser(v.clientId, 'order:update', pub);
    if (v.driver) this.rt.toDriver(v.driver.id, 'order:update', pub);
    this.rt.toAdmins('order:update', v);
    return v;
  }
}
