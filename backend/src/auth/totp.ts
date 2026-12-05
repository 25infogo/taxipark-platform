// TOTP (RFC 6238, HMAC-SHA1, 6 цифр, шаг 30 с) для двухфакторного входа персонала (SuperTaxi 001, FR-007).
// Совместим с Google Authenticator, Microsoft Authenticator, Яндекс Ключом и др. Без внешних зависимостей.
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_STEP_SEC = 30;

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('Неверный символ base32');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** Новый секрет: 20 случайных байт (160 бит), как рекомендует RFC 4226. */
export const newTotpSecret = () => base32Encode(randomBytes(20));

/** Код для заданного шага времени. */
export function totpAt(secret: string, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

export const currentCounter = (now = Date.now()) => Math.floor(now / 1000 / TOTP_STEP_SEC);

/**
 * Проверка кода с допуском ±1 шаг (часы телефона могут отставать). Возвращает шаг, на котором код совпал
 * (нужен для защиты от повторного использования того же кода), или null.
 */
export function verifyTotp(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const c = currentCounter(now);
  for (const counter of [c, c - 1, c + 1]) {
    const expected = Buffer.from(totpAt(secret, counter));
    if (timingSafeEqual(expected, Buffer.from(code))) return counter;
  }
  return null;
}

export function otpauthUrl(secret: string, account: string, issuer = 'SuperTaxi') {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${TOTP_STEP_SEC}`;
}
