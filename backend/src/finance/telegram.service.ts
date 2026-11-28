// Telegram-бот: подключение из админ-панели, отправка сообщений, вебхук или опрос, привязка водителей.
//
// Токен бота вводит администратор в разделе «Telegram-бот». Он хранится в таблице settings
// в зашифрованном виде (AES-256-GCM, ключ CARD_ENC_KEY). Переменная TELEGRAM_BOT_TOKEN в .env
// по-прежнему поддерживается и имеет приоритет — удобно для Docker/CI.
//
// Режимы получения обновлений:
//   webhook — Telegram сам присылает обновления на https://<домен>/api/telegram/webhook/<секрет>
//             (нужен публичный HTTPS-адрес; секрет генерируется автоматически)
//   polling — сервер сам опрашивает Telegram (getUpdates); работает без домена и HTTPS,
//             подходит для запуска на локальном компьютере или до подключения домена
import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { eq, isNotNull, like, sql } from 'drizzle-orm';
import { DB, InjectDb, RedisService } from '../common/infra';
import { RealtimeService } from '../core/realtime';
import { drivers, settings } from '../db/schema';
import { decryptCard as decrypt, encryptCard as encrypt } from './payout';

const GROUP_TYPES = ['group', 'supergroup', 'channel'];

export type InlineButton = { text: string; callback_data: string };
export type TgChat = { id: string; title: string; type: string; status: string; at: string };

const K = {
  token: 'tg:token', username: 'tg:username', name: 'tg:name', secret: 'tg:secret',
  mode: 'tg:mode', webhookUrl: 'tg:webhookUrl', connectedAt: 'tg:connectedAt', chats: 'tg:chats',
} as const;

@Injectable()
export class TelegramService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Telegram');
  private cache: Record<string, any> | null = null;
  private polling = false;
  private pollAbort: AbortController | null = null;
  /** Обработчик входящих обновлений (устанавливает TelegramBotService). */
  onUpdate: ((u: any) => Promise<void>) | null = null;

  constructor(@InjectDb() private db: DB, private redis: RedisService, private rt: RealtimeService) {}

  private get base() { return (process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org').replace(/\/$/, ''); }

  // ---------------------------------------------------------------- конфигурация в БД

  private async cfg() {
    if (this.cache) return this.cache;
    const rows = await this.db.select().from(settings).where(like(settings.key, 'tg:%'));
    const c: Record<string, any> = {};
    for (const r of rows) c[r.key] = r.value;
    this.cache = c;
    return c;
  }
  private async put(values: Record<string, unknown>) {
    for (const [key, value] of Object.entries(values)) {
      if (value === null || value === undefined) await this.db.delete(settings).where(eq(settings.key, key));
      else await this.db.insert(settings).values({ key, value: value as any }).onConflictDoUpdate({ target: settings.key, set: { value: value as any } });
    }
    this.cache = null;
  }

  async token(): Promise<string | null> {
    if (process.env.TELEGRAM_BOT_TOKEN) return process.env.TELEGRAM_BOT_TOKEN;
    const c = await this.cfg();
    try { return c[K.token] ? decrypt(c[K.token]) : null; } catch { return null; }
  }
  async enabled() { return !!(await this.token()); }
  async username() { return (await this.cfg())[K.username] ?? process.env.TELEGRAM_BOT_USERNAME ?? null; }

  /** Секрет пути вебхука: из БД (создаётся при подключении) или из .env. */
  async verifySecret(secret: string) {
    const c = await this.cfg();
    const expected = c[K.secret] ?? process.env.TELEGRAM_WEBHOOK_SECRET ?? 'dev-telegram-secret';
    return secret === expected;
  }

  // ---------------------------------------------------------------- Bot API

  /** Вызов метода Bot API. body: объект (JSON) или FormData (файлы). */
  async api(method: string, body?: object | FormData, token?: string) {
    const t = token ?? (await this.token());
    if (!t) throw new BadRequestException('Бот не подключён');
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const res = await fetch(`${this.base}/bot${t}/${method}`, {
      method: 'POST',
      headers: isForm ? undefined : { 'Content-Type': 'application/json' },
      body: isForm ? (body as FormData) : JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(method === 'getUpdates' ? 40_000 : 15_000),
    });
    const j: any = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    if (!j.ok) throw new BadRequestException(`Telegram: ${j.description ?? 'ошибка'}`);
    return j.result;
  }

  /**
   * Отправка сообщения. Если бот не подключён (разработка), сообщения складываются в Redis
   * tg:out:<chatId> — так сценарии бота тестируются без доступа к api.telegram.org.
   */
  async send(chatId: string | number, text: string, opts: {
    inline?: InlineButton[][]; keyboard?: (string | { text: string; request_contact?: boolean })[][]; oneTime?: boolean; removeKeyboard?: boolean;
  } = {}) {
    const reply_markup = opts.inline ? { inline_keyboard: opts.inline }
      : opts.keyboard ? {
        keyboard: opts.keyboard.map((r) => r.map((t) => (typeof t === 'string' ? { text: t } : t))),
        resize_keyboard: true, ...(opts.oneTime ? { one_time_keyboard: true } : {}),
      }
      : opts.removeKeyboard ? { remove_keyboard: true } : undefined;
    if (!(await this.enabled())) {
      await this.redis.rpush(`tg:out:${chatId}`, JSON.stringify({ text, reply_markup }));
      await this.redis.expire(`tg:out:${chatId}`, 3600);
      this.log.debug(`[DEV TG ${chatId}] ${text}`);
      return;
    }
    await this.api('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', reply_markup })
      .catch((e) => this.log.error(`sendMessage ${chatId}: ${e.message}`));
  }

  async answerCallback(id: string) {
    if (await this.enabled()) await this.api('answerCallbackQuery', { callback_query_id: id }).catch(() => null);
  }

  async notifyDriver(driverId: string, text: string) {
    const [d] = await this.db.select({ chat: drivers.telegramChatId }).from(drivers).where(eq(drivers.id, driverId));
    if (d?.chat) await this.send(d.chat, text);
  }

  // ---------------------------------------------------------------- подключение из админ-панели

  /**
   * Подключить бота по токену: проверка (getMe), регистрация вебхука или запуск опроса,
   * команды и описание бота. baseUrl — публичный адрес, по которому Telegram достучится до API.
   */
  async connect(token: string | undefined, baseUrl?: string) {
    // без нового токена — переподключаем текущего бота (например, после подключения домена с HTTPS)
    token = (token ?? '').trim() || (await this.token()) || '';
    if (!/^\d{6,12}:[\w-]{30,}$/.test(token)) throw new BadRequestException('Неверный формат токена. Скопируйте его из @BotFather целиком.');
    const me = await this.api('getMe', {}, token).catch(() => { throw new BadRequestException('Telegram не принял токен. Проверьте его в @BotFather.'); });
    if (!me.is_bot) throw new BadRequestException('Это не токен бота');

    const url = (baseUrl || process.env.PUBLIC_URL || '').replace(/\/$/, '');
    const secret = randomBytes(18).toString('hex');
    let mode: 'webhook' | 'polling' = 'polling';
    let webhookUrl: string | null = null;
    if (url.startsWith('https://')) {
      webhookUrl = `${url}/api/telegram/webhook/${secret}`;
      await this.api('setWebhook', {
        url: webhookUrl, secret_token: secret, drop_pending_updates: true,
        allowed_updates: ['message', 'callback_query', 'my_chat_member'],
      }, token);
      mode = 'webhook';
    } else {
      await this.api('deleteWebhook', { drop_pending_updates: true }, token).catch(() => null);
    }
    // меню команд и описание (на русском и узбекском)
    const cmds = (l: 'ru' | 'uz') => [
      { command: 'start', description: l === 'ru' ? 'Начать' : 'Boshlash' },
      { command: 'balance', description: l === 'ru' ? 'Баланс' : 'Balans' },
      { command: 'withdraw', description: l === 'ru' ? 'Вывести деньги на карту' : 'Kartaga pul yechish' },
      { command: 'history', description: l === 'ru' ? 'История выплат' : 'To‘lovlar tarixi' },
    ];
    await this.api('setMyCommands', { commands: cmds('ru') }, token).catch(() => null);
    await this.api('setMyCommands', { commands: cmds('uz'), language_code: 'uz' }, token).catch(() => null);
    await this.api('setMyShortDescription', { short_description: 'Баланс и вывод денег для водителей таксопарка' }, token).catch(() => null);
    await this.api('setMyDescription', {
      description: 'Бот для водителей: баланс, вывод заработка на карту, история выплат. Откройте его из приложения водителя: «Заработок» → «Выводить деньги через Telegram-бота».',
    }, token).catch(() => null);

    await this.put({
      [K.token]: encrypt(token), [K.username]: me.username, [K.name]: me.first_name, [K.secret]: secret,
      [K.mode]: mode, [K.webhookUrl]: webhookUrl, [K.connectedAt]: new Date().toISOString(),
    });
    this.stopPolling();
    if (mode === 'polling') this.startPolling();
    this.log.log(`Бот @${me.username} подключён (${mode})`);
    return this.status();
  }

  async disconnect() {
    if (await this.token()) await this.api('deleteWebhook', {}).catch(() => null);
    this.stopPolling();
    await this.put({ [K.token]: null, [K.username]: null, [K.name]: null, [K.secret]: null, [K.mode]: null, [K.webhookUrl]: null, [K.connectedAt]: null });
    return this.status();
  }

  async status() {
    const c = await this.cfg();
    const fromEnv = !!process.env.TELEGRAM_BOT_TOKEN;
    const connected = await this.enabled();
    let webhook: any = null;
    if (connected) {
      webhook = await this.api('getWebhookInfo').then((w) => ({
        url: w.url || null, pending: w.pending_update_count ?? 0,
        lastError: w.last_error_message ?? null, lastErrorAt: w.last_error_date ? new Date(w.last_error_date * 1000) : null,
      })).catch((e) => ({ error: e.message }));
    }
    const [{ linked }] = await this.db.select({ linked: sql<number>`count(*)::int` }).from(drivers).where(isNotNull(drivers.telegramChatId));
    return {
      connected, fromEnv, username: c[K.username] ?? process.env.TELEGRAM_BOT_USERNAME ?? null, name: c[K.name] ?? null,
      mode: fromEnv ? 'env' : (c[K.mode] ?? null), webhookUrl: c[K.webhookUrl] ?? null, connectedAt: c[K.connectedAt] ?? null,
      polling: this.polling, webhook, chats: (c[K.chats] as TgChat[] | undefined) ?? [], linkedDrivers: linked,
      link: c[K.username] ? `https://t.me/${c[K.username]}` : null,
    };
  }

  // ---------------------------------------------------------------- группы

  /** Учёт чатов, куда добавили бота (обновления my_chat_member и сообщения из групп). */
  async rememberChat(chat: { id: number | string; title?: string; type: string }, status = 'member', membershipEvent = false) {
    if (!GROUP_TYPES.includes(chat.type)) return;
    const c = await this.cfg();
    const list: TgChat[] = [...((c[K.chats] as TgChat[]) ?? [])];
    const id = String(chat.id);
    const i = list.findIndex((x) => x.id === id);
    const item = { id, title: chat.title ?? id, type: chat.type, status, at: new Date().toISOString() };
    const isNew = i < 0;
    const prevStatus = isNew ? null : list[i].status;
    if (isNew) list.unshift(item); else list[i] = { ...list[i], ...item };
    await this.put({ [K.chats]: list.slice(0, 30) });
    // оператору — событие, когда бота добавили/удалили из группы или чат появился впервые
    if (isNew || membershipEvent || prevStatus !== status) this.rt.toAdmins('telegram:chat', item);
  }

  /** Обработка обновления (общая для вебхука и опроса): учёт групп + передача боту. */
  async dispatch(update: any) {
    const m = update.my_chat_member;
    if (m?.chat) await this.rememberChat(m.chat, m.new_chat_member?.status ?? 'member', true);
    const chat = update.message?.chat;
    if (chat && GROUP_TYPES.includes(chat.type)) {
      await this.rememberChat(chat);
      return; // в группах бот только публикует релизы, на сообщения не отвечает
    }
    if (this.onUpdate) await this.onUpdate(update);
  }

  // ---------------------------------------------------------------- опрос (без HTTPS)

  async onModuleInit() {
    const c = await this.cfg().catch(() => ({} as Record<string, any>));
    if (c[K.mode] === 'polling' && !process.env.TELEGRAM_BOT_TOKEN) this.startPolling();
  }
  onModuleDestroy() { this.stopPolling(); }

  private startPolling() {
    if (this.polling) return;
    this.polling = true;
    const loop = async () => {
      let offset = 0;
      while (this.polling) {
        try {
          this.pollAbort = new AbortController();
          const updates: any[] = await this.api('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query', 'my_chat_member'] });
          for (const u of updates) {
            offset = u.update_id + 1;
            await this.dispatch(u).catch((e) => this.log.error(`update: ${e.message}`));
          }
        } catch (e) {
          if (!this.polling) break;
          this.log.warn(`getUpdates: ${(e as Error).message}`);
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    };
    loop();
  }
  private stopPolling() { this.polling = false; this.pollAbort?.abort(); }

  // ---------------------------------------------------------------- привязка водителя

  /** Одноразовый код привязки: водитель открывает t.me/<bot>?start=<code> из приложения. */
  async linkCode(driverId: string) {
    const code = randomBytes(6).toString('hex');
    await this.redis.set(`tg:link:${code}`, driverId, 'EX', 600);
    const bot = (await this.username()) ?? 'taxipark_driver_bot';
    return { code, url: `https://t.me/${bot}?start=${code}`, expiresInSec: 600, connected: await this.enabled() };
  }

  async consumeLink(code: string, chatId: string) {
    const driverId = await this.redis.get(`tg:link:${code}`);
    if (!driverId) return null;
    await this.redis.del(`tg:link:${code}`);
    await this.db.update(drivers).set({ telegramChatId: null }).where(eq(drivers.telegramChatId, chatId));
    await this.db.update(drivers).set({ telegramChatId: chatId }).where(eq(drivers.id, driverId));
    return driverId;
  }

  /** Отправка файла (APK) в чат. */
  async sendDocument(chatId: string, file: Buffer, filename: string, caption: string) {
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('caption', caption.slice(0, 1024));
    form.append('document', new Blob([new Uint8Array(file)]), filename);
    return this.api('sendDocument', form);
  }
}
