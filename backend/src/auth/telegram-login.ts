// Вход в приложения через Telegram-бота.
//
//   1. Приложение: POST /auth/telegram/start {app} → loginId + secret + ссылка https://t.me/<бот>?start=login_<loginId>.
//   2. Пользователь открывает бота, нажимает «Поделиться номером» (Telegram сам подтверждает, что номер принадлежит аккаунту)
//      или, если уже входил раньше, — «Войти как +998 …».
//   3. Бот записывает подтверждение; приложение опрашивает POST /auth/telegram/check {loginId, secret} и получает токены.
//   4. Водитель после входа сразу привязан к боту: баланс и вывод денег работают без отдельной привязки.
// Секрет известен только приложению, поэтому подсмотренная ссылка на бота не даёт войти на чужом устройстве.
import { createHash, randomBytes } from 'crypto';
import type { RedisService } from '../common/infra';

export const LOGIN_TTL = 300;
export type TgLogin = {
  app: 'CLIENT' | 'DRIVER'; secretHash: string; status: 'WAIT' | 'CONFIRMED';
  phone?: string; telegramId?: string; chat?: string;
};
const key = (id: string) => `tg:login:${id}`;
export const hashSecret = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createLogin(redis: RedisService, app: TgLogin['app']) {
  const loginId = randomBytes(12).toString('hex');   // 24 символа: укладывается в параметр /start (до 64)
  const secret = randomBytes(24).toString('base64url');
  const v: TgLogin = { app, secretHash: hashSecret(secret), status: 'WAIT' };
  await redis.set(key(loginId), JSON.stringify(v), 'EX', LOGIN_TTL);
  return { loginId, secret };
}

export async function getLogin(redis: RedisService, loginId: string): Promise<TgLogin | null> {
  if (!/^[0-9a-f]{24}$/.test(loginId)) return null;
  const raw = await redis.get(key(loginId));
  return raw ? JSON.parse(raw) : null;
}

export async function confirmLogin(redis: RedisService, loginId: string, data: { phone: string; telegramId: string; chat: string }) {
  const cur = await getLogin(redis, loginId);
  if (!cur) return null;
  const ttl = Math.max(await redis.ttl(key(loginId)), 30);
  const next: TgLogin = { ...cur, status: 'CONFIRMED', ...data };
  await redis.set(key(loginId), JSON.stringify(next), 'EX', ttl);
  return next;
}

export const consumeLogin = (redis: RedisService, loginId: string) => redis.del(key(loginId));

/** Номер из контакта Telegram: '998901234567' / '+998 90 123-45-67' → '+998901234567'; не Узбекистан — null. */
export function normalizeTgPhone(raw: string) {
  const d = raw.replace(/\D/g, '');
  const full = d.length === 9 ? `998${d}` : d;
  return /^998\d{9}$/.test(full) ? `+${full}` : null;
}
