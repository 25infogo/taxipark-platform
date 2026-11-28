// Шифрование номеров карт и провайдер выплат на карту.
import { Logger } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

const key = () => {
  const hex = process.env.CARD_ENC_KEY;
  if (hex && hex.length === 64) return Buffer.from(hex, 'hex');
  // запасной вариант для разработки; в продакшене обязательно задайте CARD_ENC_KEY (32 байта hex)
  return createHash('sha256').update('card:' + (process.env.JWT_SECRET ?? 'dev')).digest();
};

/** AES-256-GCM: iv.tag.ciphertext в base64url. */
export function encryptCard(pan: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(pan, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}

export function decryptCard(blob: string) {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

export const maskCard = (pan: string) => `${pan.slice(0, 4)} **** **** ${pan.slice(-4)}`;

/** Проверка номера карты: 16 цифр + алгоритм Луна (Uzcard 8600/5614, Humo 9860, Visa/Mastercard). */
export function validCard(pan: string) {
  if (!/^\d{16}$/.test(pan)) return false;
  let sum = 0;
  for (let i = 0; i < 16; i++) {
    let d = Number(pan[15 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

export interface PayoutResult { ok: boolean; ref?: string; error?: string }

/**
 * Провайдер выплат на карту.
 *   PAYOUT_PROVIDER=manual — выплату проводит бухгалтер вручную и отмечает в админке (по умолчанию).
 *   PAYOUT_PROVIDER=mock   — эмуляция для разработки (карта, оканчивающаяся на 0000, — отказ).
 *   PAYOUT_PROVIDER=http   — универсальный адаптер к процессингу выплат (договор с банком/процессингом,
 *                            поддерживающим P2P-выплаты на Uzcard/Humo): POST PAYOUT_URL
 *                            { card, amount, ref } с Authorization: Bearer PAYOUT_TOKEN → { success, id, error }.
 */
export class PayoutProvider {
  private log = new Logger('Payout');
  get mode() { return (process.env.PAYOUT_PROVIDER ?? 'manual') as 'manual' | 'mock' | 'http'; }
  get automatic() { return this.mode !== 'manual'; }

  async payout(pan: string, amount: number, ref: string): Promise<PayoutResult> {
    if (this.mode === 'mock') {
      return pan.endsWith('0000') ? { ok: false, error: 'Карта недоступна для зачисления' } : { ok: true, ref: `mock_${ref}` };
    }
    if (this.mode === 'http') {
      try {
        const res = await fetch(process.env.PAYOUT_URL!, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.PAYOUT_TOKEN}` },
          body: JSON.stringify({ card: pan, amount, ref }),
        });
        const j: any = await res.json().catch(() => ({}));
        return res.ok && j.success ? { ok: true, ref: String(j.id ?? ref) } : { ok: false, error: j.error ?? `HTTP ${res.status}` };
      } catch (e) {
        this.log.error(`Payout error: ${(e as Error).message}`);
        return { ok: false, error: 'Процессинг недоступен' };
      }
    }
    return { ok: false, error: 'manual' };
  }
}
