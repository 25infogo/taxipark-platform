// Единая точка отправки SMS. Провайдер выбирается в панели («SMS-шлюз»), по умолчанию — из SMS_PROVIDER:
//   gateway — свои Android-телефоны с SIM (очередь, повторы, запасной Eskiz);
//   eskiz   — notify.eskiz.uz;
//   console — разработка: текст пишется в лог, код возвращается в ответе API (devCode).
import { Body, Controller, Injectable, Logger, Post } from '@nestjs/common';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { Auth } from '../common/auth';
import { DB, InjectDb, SettingsService } from '../common/infra';
import { smsMessages } from '../db/schema';
import { EskizClient } from './eskiz';
import { maskCode, SmsGatewayService } from './sms-gateway';

export type SmsProvider = 'console' | 'eskiz' | 'gateway';
export type SmsKind = 'OTP' | 'NOTICE' | 'TEST';

@Injectable()
export class SmsService {
  private log = new Logger('SMS');
  constructor(
    @InjectDb() private db: DB, private settings: SettingsService, private eskiz: EskizClient, private gateway: SmsGatewayService,
  ) {}

  async provider(): Promise<SmsProvider> {
    const s = await this.settings.get();
    return ((s.smsProvider || process.env.SMS_PROVIDER || 'console') as SmsProvider);
  }

  /** Текст SMS с кодом подтверждения (настраивается в панели, {code} — место для кода). */
  async otpText(code: string) {
    const s = await this.settings.get();
    return (s.smsOtpText || 'SuperTaxi: kod {code}').replace('{code}', code);
  }

  async send(phone: string, text: string, opts: { kind?: SmsKind; ttlSec?: number } = {}) {
    const kind = opts.kind ?? 'NOTICE';
    const p = await this.provider();
    if (p === 'gateway') { await this.gateway.enqueue(phone, text, kind, opts.ttlSec); return; }
    if (p === 'console') {
      this.log.warn(`[DEV SMS] ${phone}: ${text}`);
      await this.db.insert(smsMessages).values({ phone, text: kind === 'OTP' ? maskCode(text) : text, kind, provider: 'console', status: 'SENT', sentAt: new Date() });
      return;
    }
    try {
      await this.eskiz.send(phone, text);
      await this.db.insert(smsMessages).values({ phone, text: kind === 'OTP' ? maskCode(text) : text, kind, provider: 'eskiz', status: 'SENT', sentAt: new Date() });
    } catch (e: any) {
      await this.db.insert(smsMessages).values({ phone, text: maskCode(text), kind, provider: 'eskiz', status: 'FAILED', error: e.message });
      throw new Error('SMS не отправлено');
    }
  }
}

class TestDto {
  @Matches(/^\+998\d{9}$/, { message: 'Телефон в формате +998XXXXXXXXX' }) phone: string;
  @IsOptional() @IsString() @MaxLength(300) text?: string;
}

@Controller()
export class SmsTestController {
  constructor(private sms: SmsService) {}
  @Post('admin/sms/test') @Auth('ADMIN')
  async test(@Body() dto: TestDto) {
    await this.sms.send(dto.phone, dto.text?.trim() || 'SuperTaxi: proverka SMS-shlyuza', { kind: 'TEST', ttlSec: 600 });
    return { ok: true, provider: await this.sms.provider() };
  }
}
