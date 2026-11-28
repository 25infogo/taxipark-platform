// Push-уведомления (Firebase Cloud Messaging HTTP v1) и модуль SMS (src/sms).
import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { createSign } from 'crypto';
import { readFileSync, existsSync } from 'fs';
import { SmsService } from '../sms/sms.service';
import { SmsGatewayController, SmsGatewayService } from '../sms/sms-gateway';
import { SmsTestController } from '../sms/sms.service';
import { EskizClient } from '../sms/eskiz';

export { SmsService };

@Injectable()
export class PushService {
  private log = new Logger('Push');
  private sa: { client_email: string; private_key: string; project_id: string } | null = null;
  private accessToken: string | null = null;
  private tokenExp = 0;

  constructor() {
    const path = process.env.FCM_SERVICE_ACCOUNT;
    if (path && existsSync(path)) this.sa = JSON.parse(readFileSync(path, 'utf8'));
    else this.log.warn('FCM_SERVICE_ACCOUNT не задан — push-уведомления отключены');
  }

  /** data-поля нужны приложению, чтобы открыть нужный экран (например, offer для водителя). */
  async send(fcmToken: string | null | undefined, title: string, body: string, data: Record<string, string> = {}) {
    if (!this.sa || !fcmToken) return;
    try {
      const token = await this.getAccessToken();
      const res = await fetch(`https://fcm.googleapis.com/v1/projects/${this.sa.project_id}/messages:send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            token: fcmToken,
            notification: { title, body },
            data,
            android: { priority: 'HIGH', notification: { channel_id: data.channel ?? 'orders', sound: 'default' } },
            apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: 'default' } } },
          },
        }),
      });
      if (!res.ok) this.log.error(`FCM ${res.status}: ${await res.text()}`);
    } catch (e) {
      this.log.error(`FCM error: ${(e as Error).message}`);
    }
  }

  /** OAuth2 токен сервисного аккаунта Google (JWT RS256 → access_token). */
  private async getAccessToken() {
    if (this.accessToken && Date.now() < this.tokenExp - 60_000) return this.accessToken;
    const now = Math.floor(Date.now() / 1000);
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
      iss: this.sa!.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now, exp: now + 3600,
    })}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(this.sa!.private_key, 'base64url');
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }),
    });
    const json: any = await res.json();
    this.accessToken = json.access_token;
    this.tokenExp = Date.now() + json.expires_in * 1000;
    return this.accessToken!;
  }
}

@Global()
@Module({
  controllers: [SmsGatewayController, SmsTestController],
  providers: [SmsService, SmsGatewayService, EskizClient, PushService],
  exports: [SmsService, SmsGatewayService, PushService],
})
export class NotificationsModule {}
