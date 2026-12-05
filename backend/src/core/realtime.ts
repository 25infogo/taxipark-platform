// Realtime-слой: Socket.IO шлюз и сервис рассылки событий.
//
// Комнаты:
//   user:<userId>     — все устройства пользователя
//   driver:<driverId> — водитель (предложения заказов)
//   order:<orderId>   — участники заказа (клиент, водитель) — статусы, координаты, чат
//   admins            — диспетчеры и администраторы (живая карта)
//
// События сервер → клиент:
//   order:update {order}            offer:new {offer, order}     offer:cancelled {orderId}
//   driver:location {driverId, lat, lng, heading, orderId?}     chat:message {message}
// События клиент → сервер:
//   driver:location {lat, lng, heading?, speed?, accuracy?}     order:join {orderId}
import { Injectable, Logger } from '@nestjs/common';
import {
  ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayInit, SubscribeMessage, WebSocketGateway,
} from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import type { Server, Socket } from 'socket.io';
import { and, eq, or } from 'drizzle-orm';
import type { JwtUser } from '../common/auth';
import { DB, InjectDb } from '../common/infra';
import { drivers, orders } from '../db/schema';

@Injectable()
export class RealtimeService {
  server: Server | null = null;
  /** Подключение телефона SMS-шлюза по токену (устанавливает SmsGatewayService). Возвращает id шлюза или null. */
  gatewayAuth: ((token: string) => Promise<string | null>) | null = null;
  gatewayGone: ((gatewayId: string) => void) | null = null;
  toUser(userId: string, event: string, data: unknown) { this.server?.to(`user:${userId}`).emit(event, data); }
  toDriver(driverId: string, event: string, data: unknown) { this.server?.to(`driver:${driverId}`).emit(event, data); }
  toOrder(orderId: string, event: string, data: unknown) { this.server?.to(`order:${orderId}`).emit(event, data); }
  toAdmins(event: string, data: unknown) { this.server?.to('admins').emit(event, data); }
  toAir(event: string, data: unknown) { this.server?.to('air').emit(event, data); }
  /** Всем водителям, у которых открыто приложение (общий эфир «Рации»). */
  toDrivers(event: string, data: unknown) { this.server?.to('drivers').emit(event, data); }
  /** Подписать все сокеты пользователя на комнату заказа (после назначения водителя). */
  joinOrder(userId: string, orderId: string) { this.server?.in(`user:${userId}`).socketsJoin(`order:${orderId}`); }
  leaveOrder(orderId: string) { this.server?.in(`order:${orderId}`).socketsLeave(`order:${orderId}`); }
}

/** Интерфейс, который реализует сервис присутствия водителей (во избежание циклического импорта). */
export abstract class LocationSink {
  abstract updateLocation(driverId: string, p: { lat: number; lng: number; heading?: number; speed?: number; accuracy?: number; battery?: number }): Promise<void>;
  abstract seesAir(driverId: string): Promise<boolean>;
}

@WebSocketGateway({ cors: { origin: '*' }, pingInterval: 20000, pingTimeout: 20000 })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection {
  private log = new Logger('WS');
  constructor(
    private jwt: JwtService, private rt: RealtimeService, private sink: LocationSink, @InjectDb() private db: DB,
  ) {}

  afterInit(server: Server) { this.rt.server = server; }

  async handleConnection(socket: Socket) {
    const gwToken = socket.handshake.auth?.gatewayToken as string | undefined;
    if (gwToken) {
      const id = await this.rt.gatewayAuth?.(gwToken).catch(() => null);
      if (!id) { socket.emit('error', { message: 'unauthorized' }); socket.disconnect(true); return; }
      socket.data.gatewayId = id;
      socket.join(`smsgw:${id}`);
      socket.on('disconnect', () => this.rt.gatewayGone?.(id));
      return;
    }
    try {
      const token = (socket.handshake.auth?.token ?? socket.handshake.query?.token) as string;
      const user = this.jwt.verify<JwtUser>(token);
      socket.data.user = user;
      socket.join(`user:${user.sub}`);
      if (user.role === 'DRIVER' && user.driverId) {
        socket.join(`driver:${user.driverId}`);
        socket.join('drivers'); // общий эфир «Рации»
        if (await this.sink.seesAir(user.driverId)) socket.join('air');
      }
      if (user.role === 'ADMIN' || user.role === 'DISPATCHER') socket.join('admins');
      // автоматически подписываем на активные заказы (переподключение после потери сети)
      const active = await this.db.select({ id: orders.id }).from(orders).where(and(
        user.driverId ? eq(orders.driverId, user.driverId) : eq(orders.clientId, user.sub),
        or(eq(orders.status, 'ASSIGNED'), eq(orders.status, 'ARRIVED'), eq(orders.status, 'IN_PROGRESS'),
          eq(orders.status, 'SEARCHING')),
      ));
      for (const o of active) socket.join(`order:${o.id}`);
    } catch {
      socket.emit('error', { message: 'unauthorized' });
      socket.disconnect(true);
    }
  }

  @SubscribeMessage('driver:location')
  async location(@ConnectedSocket() socket: Socket, @MessageBody() body: any) {
    const user: JwtUser = socket.data.user;
    if (user?.role !== 'DRIVER' || !user.driverId) return { ok: false };
    await this.sink.updateLocation(user.driverId, body);
    return { ok: true };
  }

  /** Приложение «Маршрут»: заявки на межгород в реальном времени. */
  @SubscribeMessage('routes:subscribe')
  async routes(@ConnectedSocket() socket: Socket) {
    const user: JwtUser = socket.data.user;
    if (user?.role !== 'DRIVER' || !user.driverId) return { ok: false };
    // заявки межгорода получают только водители с услугой «Межгород»
    const [d] = await this.db.select({ services: drivers.services, status: drivers.status }).from(drivers).where(eq(drivers.id, user.driverId));
    if (!d || d.status !== 'APPROVED' || !d.services.includes('INTERCITY')) return { ok: false, error: 'Межгород не подключён' };
    socket.join('routes:intercity');
    return { ok: true };
  }

  @SubscribeMessage('order:join')
  async join(@ConnectedSocket() socket: Socket, @MessageBody() body: { orderId: string }) {
    const user: JwtUser = socket.data.user;
    const [o] = await this.db.select().from(orders).where(eq(orders.id, body?.orderId));
    const allowed = o && (o.clientId === user.sub || (user.driverId && o.driverId === user.driverId)
      || user.role === 'ADMIN' || user.role === 'DISPATCHER');
    if (allowed) socket.join(`order:${o.id}`);
    return { ok: !!allowed };
  }
}
