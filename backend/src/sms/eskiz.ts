// Eskiz.uz — платный SMS-провайдер. Используется, если выбран в панели, или как запасной для телефонного шлюза.
import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class EskizClient {
  private log = new Logger('Eskiz');
  private token: string | null = null;
  private tokenAt = 0;

  configured() { return !!(process.env.ESKIZ_EMAIL && process.env.ESKIZ_PASSWORD); }

  async send(phone: string, text: string) {
    const token = await this.auth();
    const body = new URLSearchParams({ mobile_phone: phone.replace('+', ''), message: text, from: process.env.ESKIZ_FROM ?? '4546' });
    const res = await fetch('https://notify.eskiz.uz/api/message/sms/send', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body });
    if (!res.ok) {
      this.token = null; // токен мог истечь — обновим при следующей попытке
      this.log.error(`Eskiz ${res.status}: ${await res.text()}`);
      throw new Error('Eskiz не отправил SMS');
    }
  }

  private async auth() {
    // токен Eskiz живёт 30 дней; обновляем раз в 25 дней. Текст шаблона должен быть согласован в кабинете Eskiz.
    if (this.token && Date.now() - this.tokenAt < 25 * 86400_000) return this.token;
    const body = new URLSearchParams({ email: process.env.ESKIZ_EMAIL!, password: process.env.ESKIZ_PASSWORD! });
    const json: any = await (await fetch('https://notify.eskiz.uz/api/auth/login', { method: 'POST', body })).json();
    this.token = json?.data?.token;
    this.tokenAt = Date.now();
    if (!this.token) throw new Error('Не удалось авторизоваться в Eskiz');
    return this.token!;
  }
}
