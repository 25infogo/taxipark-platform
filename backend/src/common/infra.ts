// Инфраструктура: Drizzle (PostgreSQL), Redis, настройки парка.
import { Global, Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { eq } from 'drizzle-orm';
import * as schema from '../db/schema';

export type DB = NodePgDatabase<typeof schema>;
export const DB_TOKEN = Symbol('DB');
export const InjectDb = () => Inject(DB_TOKEN);

@Injectable()
export class RedisService extends Redis implements OnModuleDestroy {
  constructor() {
    super(process.env.REDIS_URL ?? 'redis://localhost:6379', { maxRetriesPerRequest: 3 });
  }
  onModuleDestroy() { this.disconnect(); }

  /** Простая распределённая блокировка (SET NX PX). Возвращает функцию освобождения или null. */
  async lock(key: string, ttlMs = 5000): Promise<(() => Promise<void>) | null> {
    const token = Math.random().toString(36).slice(2);
    const ok = await this.set(`lock:${key}`, token, 'PX', ttlMs, 'NX');
    if (!ok) return null;
    return async () => {
      // удаляем только свою блокировку
      await this.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1, `lock:${key}`, token,
      );
    };
  }
}

/** Значения по умолчанию для настроек парка; переопределяются в таблице settings из админки. */
export const DEFAULT_SETTINGS = {
  searchRadiiM: [1500, 3000, 5000, 8000],  // поэтапное расширение радиуса поиска
  offerTimeoutSec: 15,                      // время на принятие заказа водителем
  maxSearchSec: 240,                         // общий лимит поиска
  broadcastRadiusM: 0,                       // режим «Всем сразу»: радиус от точки подачи, 0 — все водители на линии
  driversPerRound: 1,                        // сколько водителям одновременно отправлять предложение
  preorderLeadMin: 20,                       // за сколько минут до времени предзаказа начинать поиск
  cashbackPercent: 3,                        // кэшбэк бонусами за оплату картой
  maxBonusSpendPercent: 50,                  // максимум бонусами от стоимости заказа
  referralBonus: 10000,                      // бонус пригласившему после первой поездки друга
  minDriverBalance: -20000,                  // ниже — водитель не может выйти на линию
  surgeEnabled: true,
  surgeMax: 2.5,
  routeDeviationPercent: 20,                 // если факт. путь длиннее оценки на X% — пересчёт по факту
  clientFreeCancelSec: 120,                  // бесплатная отмена клиентом после назначения
  driverLocationStaleSec: 60,                // водитель без координат дольше — не участвует в поиске
  // --- v2: режим приёма заказов и приоритеты
  dispatchMode: 'AUTO' as 'AUTO' | 'AIR' | 'HYBRID' | 'ALL', // AUTO — система предлагает; AIR — водители берут из эфира; HYBRID — оба; ALL — всем на линии сразу
  airDelaySec: 30,                           // в режиме HYBRID заказ попадает в эфир, если не разобран за N секунд
  airRadiusM: 8000,                          // радиус эфира вокруг водителя
  priorityWeight: 0.5,                       // приоритет 100 «сокращает» расстояние до клиента на 50%
  favoriteBoostM: 1500,                      // избранный водитель клиента считается ближе на N метров
  chainRadiusM: 1500,                        // следующий заказ — не дальше N м от точки высадки текущего
  chainRemainingM: 2500,                     // и только когда до конца текущей поездки меньше N м
  // --- v2: выплаты водителям
  withdrawMin: 10000,
  withdrawDailyMax: 3000000,
  withdrawAuto: true,                        // выплата сразу через платёжного провайдера; false — после подтверждения оператором
  withdrawFeePercent: 0,
  // --- v2: раздача приложений
  telegramDriversGroupId: '',                // id группы водителей (например, -1001234567890)
  telegramClientsGroupId: '',
  autoSendReleases: true,                    // новую версию водительского APK сразу отправлять в группу
  requireDocs: false,                        // не выпускать на линию без одобренных фото документов
  // --- карты: yandex (MapKit / JS API 2.1) или google (Maps SDK / Maps JS + Routes, Places, Geocoding через сервер)
  mapProvider: 'osm',                          // SuperTaxi: OpenStreetMap со своими серверами — по умолчанию
  yandexJsKey: '',                            // ключ «JavaScript API и HTTP Геокодер» для админ-панели ('' — YANDEX_JS_KEY из .env)
  googleJsKey: '',                            // браузерный ключ Google Maps JavaScript API (ограничьте по домену панели)
  googleTraffic: false,                       // маршруты Google с учётом пробок (SKU Pro — дороже)
  googleMonthlyCap: 50000,                    // предел платных запросов Google в месяц — защита от перерасхода
  // --- SMS
  smsProvider: '',                            // '' — из SMS_PROVIDER; gateway — свои телефоны; eskiz; console
  smsFallbackEskiz: false,                    // если телефоны недоступны или не смогли отправить — отправить через Eskiz
  smsOtpText: 'SuperTaxi: kod podtverzhdeniya {code}. Nikomu ne soobshchayte.',
  smsOnAssign: true,                          // SMS клиенту, когда водитель взял заказ
  smsAssignText: 'SuperTaxi: к вам едет {car}, {plate}. Подача ~{eta} мин. Водитель {driver} {driverPhone} {link}',
  smsOnArrive: false,                         // SMS клиенту, когда водитель на месте
  smsArriveText: 'SuperTaxi: вас ожидает {car}, {plate}. Водитель {driver} {driverPhone}',
  // --- лицензия на такси
  lineMinSeats: 7,                          // городские линии — только машины с таким числом пассажирских мест и больше
  requireTaxiLicense: true,                  // не выпускать на линию без действующей лицензии, подтверждённой оператором
  taxiLicenseWarnDays: 14,                   // предупреждать водителя за N дней до окончания срока
  // --- SuperTaxi 001
  pricingMode: 'METER' as 'METER' | 'ZONE',  // METER — по счётчику (v2); ZONE — фиксированная цена ценовой зоны
  priceRoundTo: 100,                          // шаг округления цены, сум (для режима ZONE рекомендовано 500)
  noDriversAlertSec: 180,                     // без водителя дольше — сигнал оператору (поиск продолжается)
  noDriversAutoCancelSec: 600,                // после сигнала без назначения — автоотмена с уведомлением клиента (0 — выкл.: старое поведение NO_DRIVERS)
  supportPhone: '',                          // телефон диспетчерской для SMS клиентам ({phone}); пусто — фраза со звонком убирается
  smsNoDriversText: 'SuperTaxi: свободных машин рядом нет, заказ №{number} отменён. Попробуйте позже или позвоните {phone}',
  autoSyncApps: true,                         // раз в час забирать новые APK из ветки apk-builds на GitHub (нужен GITHUB_TOKEN)
  // --- «Рация» (003-driver-radio)
  radioEnabled: true,                         // голосовая связь оператора и водителей
  radioDriversToAll: false,                   // водители могут говорить в общий эфир (иначе — только диспетчеру)
  radioMaxSec: 60,                            // максимальная длина сообщения, сек
  radioRetentionDays: 7,                      // сколько дней хранить записи
  tilesUrl: '/tiles/{z}/{x}/{y}.mvt',
  // временная подложка, пока свои карты не установлены (Windows, новый сервер); пусто — без подложки.
  // tile.openstreetmap.org — только для небольшой нагрузки и с подписью OSM; для работы парка ставьте свои карты.
  fallbackTilesUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',         // векторные плитки со своего сервера (Protomaps)
  requireStaffTotp: false,                    // администратор обязан включить двухфакторный вход
  zoneSurge: false,                           // повышающий коэффициент спроса в режиме ценовых зон (по умолчанию выключен)
};
export type Settings = typeof DEFAULT_SETTINGS;

@Injectable()
export class SettingsService {
  private cache: Settings | null = null;
  private cachedAt = 0;
  constructor(@InjectDb() private db: DB) {}

  async get(): Promise<Settings> {
    if (this.cache && Date.now() - this.cachedAt < 30_000) return this.cache;
    const rows = await this.db.select().from(schema.settings);
    const merged: any = { ...DEFAULT_SETTINGS };
    for (const r of rows) {
      if (!(r.key in merged)) continue;
      // jsonb-строка вида "-100123" при чтении может стать числом — приводим к типу значения по умолчанию
      const def = (DEFAULT_SETTINGS as any)[r.key];
      merged[r.key] = typeof def === 'string' && r.value !== null ? String(r.value) : r.value;
    }
    this.cache = merged; this.cachedAt = Date.now();
    return merged;
  }

  async update(patch: Partial<Settings>) {
    for (const [key, value] of Object.entries(patch)) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      await this.db.insert(schema.settings).values({ key, value: value as any })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value: value as any } });
    }
    this.cache = null;
    return this.get();
  }

  async remove(key: string) { await this.db.delete(schema.settings).where(eq(schema.settings.key, key)); this.cache = null; }

  /** Секреты (ключи API) хранятся отдельными строками вне DEFAULT_SETTINGS и в /admin/settings не попадают. */
  async getSecret(key: string): Promise<string | null> {
    const [r] = await this.db.select().from(schema.settings).where(eq(schema.settings.key, `secret:${key}`));
    return r ? String(r.value) : null;
  }
  async setSecret(key: string, value: string | null) {
    if (value === null) return this.remove(`secret:${key}`);
    await this.db.insert(schema.settings).values({ key: `secret:${key}`, value: value as any })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: value as any } });
  }
}

@Global()
@Module({
  providers: [
    {
      provide: DB_TOKEN,
      useFactory: () => drizzle(new Pool({ connectionString: process.env.DATABASE_URL, max: 20 }), { schema }),
    },
    RedisService,
    SettingsService,
  ],
  exports: [DB_TOKEN, RedisService, SettingsService],
})
export class InfraModule {}
