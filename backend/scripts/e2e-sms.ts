// Сквозная проверка: свой SMS-шлюз на Android-телефонах, вход через Telegram, SMS клиенту о назначенной машине.
// Запуск: npm run e2e:sms (сервер с TELEGRAM_API_BASE=http://localhost:3999; порт 3999 занимает этот тест).
// Телефоны-шлюзы имитируются: один по сокету (как приложение), второй — HTTP-опросом.
import http from 'http';
import { io, Socket } from 'socket.io-client';
import { Client } from 'pg';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
const TOKEN = '7712345678:AAFtestTokenForSuperTaxiBotVerification01';
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = (n = 7) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, '0');
async function until<T>(f: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = 5000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await f(); if (v) return v as T; await sleep(100); }
  throw new Error('не дождались');
}

// ---- мок Telegram Bot API
const calls: { method: string; body: any }[] = [];
const mock = http.createServer((req, res) => {
  const m = req.url!.match(/^\/bot([^/]+)\/(\w+)/);
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    const send = (r: any) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(r)); };
    if (!m || m[1] !== TOKEN) return send({ ok: false, error_code: 401, description: 'Unauthorized' });
    let body: any = {};
    try { body = JSON.parse(data || '{}'); } catch { /* multipart */ }
    calls.push({ method: m[2], body });
    if (m[2] === 'getMe') return send({ ok: true, result: { id: 7712345678, is_bot: true, first_name: 'SuperTaxi', username: 'taxipark_test_bot' } });
    if (m[2] === 'getWebhookInfo') return send({ ok: true, result: { url: '', pending_update_count: 0 } });
    return send({ ok: true, result: m[2] === 'sendMessage' ? { message_id: calls.length } : true });
  });
});

async function call(method: string, path: string, body?: any, token?: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${API}/api${path}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} ${res.status} ${text}`), { status: res.status, text });
  return text ? JSON.parse(text) : null;
}
const status = async (p: Promise<any>) => { try { await p; return 200; } catch (e: any) { return e.status; } };

/** Имитация приложения «SuperTaxi SMS-шлюз» по сокету. mode: 'ok' — отправляет, 'fail' — ошибка SIM, 'silent' — молчит. */
function socketPhone(token: string, mode: { v: 'ok' | 'fail' | 'silent' }) {
  const got: any[] = [];
  const s: Socket = io(API, { auth: { gatewayToken: token }, transports: ['websocket'] });
  s.on('sms:send', async (m) => {
    got.push(m);
    if (mode.v === 'silent') return;
    const gw = { 'X-Gateway-Token': token };
    if (mode.v === 'fail') return call('POST', '/sms-gateway/report', { id: m.id, status: 'FAILED', error: 'RESULT_ERROR_NO_SERVICE' }, undefined, gw);
    await call('POST', '/sms-gateway/report', { id: m.id, status: 'SENT' }, undefined, gw);
    await call('POST', '/sms-gateway/report', { id: m.id, status: 'DELIVERED' }, undefined, gw);
  });
  return { s, got };
}

async function main() {
  await new Promise<void>((r) => mock.listen(3999, r));
  const A = (await call('POST', '/auth/login', { phone: '+998900000000', password: 'admin12345' })).accessToken;
  const alerts: any[] = [];
  const as = io(API, { auth: { token: A }, transports: ['websocket'] });
  as.on('sms:alert', (a) => alerts.push(a));
  await sleep(300);
  // чистый старт: удалить шлюзы прошлых прогонов
  for (const g of (await call('GET', '/admin/sms', undefined, A)).gateways) await call('DELETE', `/admin/sms/gateways/${g.id}`, undefined, A);

  console.log('\n1. Подключение телефонов');
  const g1 = await call('POST', '/admin/sms/gateways', { name: 'Телефон 1 (Beeline)' }, A);
  const qr = JSON.parse(g1.qr);
  ok(g1.token.startsWith('gw_') && qr.taxipark_sms_gateway === 1 && qr.token === g1.token && qr.url, 'панель выдала токен и QR-код с адресом сервера');
  ok(await status(call('POST', '/sms-gateway/heartbeat', {}, undefined, { 'X-Gateway-Token': 'gw_wrong' })) === 401, 'чужой токен не принимается');
  const hb = await call('POST', '/sms-gateway/heartbeat', { battery: 87, charging: true, signal: 4, simOperator: 'Beeline UZ', phoneModel: 'Samsung A15', appVersion: '1.0.0' }, undefined, { 'X-Gateway-Token': g1.token });
  ok(hb.name === 'Телефон 1 (Beeline)' && hb.enabled, 'телефон прислал состояние и получил настройки');
  const m1 = { v: 'ok' as const as 'ok' | 'fail' | 'silent' };
  const p1 = socketPhone(g1.token, m1);
  await sleep(400);
  let ov = await call('GET', '/admin/sms', undefined, A);
  const row1 = ov.gateways.find((g: any) => g.id === g1.id);
  ok(row1.online && row1.socket && row1.battery === 87 && row1.simOperator === 'Beeline UZ' && !('tokenHash' in row1), 'в панели: на связи, батарея, оператор; токен не раскрывается');
  const g2 = await call('POST', '/admin/sms/gateways', { name: 'Телефон 2 (Ucell)' }, A);

  console.log('\n2. Код подтверждения через свой шлюз');
  await call('PUT', '/admin/settings', { smsProvider: 'gateway', smsFallbackEskiz: false, smsOnAssign: true, smsOnArrive: true }, A);
  const phone = `+99891${rnd()}`;
  const otp = await call('POST', '/auth/otp/request', { phone });
  ok(otp.sent && !otp.devCode, 'код не возвращается в ответе API (реальная отправка)');
  const sms = await until(() => p1.got.find((x) => x.phone === phone));
  const code = sms.text.match(/\d{4}/)?.[0];
  ok(code && /SuperTaxi/.test(sms.text), 'телефон-шлюз мгновенно получил SMS с кодом по сокету');
  const login = await call('POST', '/auth/otp/verify', { phone, code, app: 'CLIENT' });
  ok(login.accessToken, 'клиент вошёл по коду, пришедшему через свой шлюз');
  await sleep(300);
  let log = await call('GET', '/admin/sms/messages', undefined, A);
  const rec = log.find((x: any) => x.phone === phone && x.kind === 'OTP');
  ok(rec?.status === 'DELIVERED' && /\*{4}/.test(rec.text) && !rec.text.includes(code!), 'журнал: доставлено, код скрыт звёздочками');

  console.log('\n3. Ошибка SIM — повтор через другой телефон');
  const http2 = { 'X-Gateway-Token': g2.token };
  await call('POST', '/sms-gateway/heartbeat', { battery: 55, signal: 3, simOperator: 'Ucell' }, undefined, http2);
  m1.v = 'fail';
  const phone2 = `+99893${rnd()}`;
  await call('POST', '/admin/sms/test', { phone: phone2, text: 'Проверка резерва' }, A);
  await until(() => p1.got.find((x) => x.phone === phone2));
  const pulled = await until(async () => (await call('GET', '/sms-gateway/pull', undefined, undefined, http2)).messages.find((x: any) => x.phone === phone2));
  ok(pulled, 'после ошибки на телефоне 1 сообщение забрал телефон 2 (HTTP-опрос)');
  await call('POST', '/sms-gateway/report', { id: pulled.id, status: 'SENT' }, undefined, http2);
  log = await call('GET', '/admin/sms/messages', undefined, A);
  const r2 = log.find((x: any) => x.id === pulled.id);
  ok(r2.status === 'SENT' && r2.attempts === 2 && r2.gateway === 'Телефон 2 (Ucell)', 'отправлено со второй попытки другим телефоном');
  ok(await status(call('POST', '/sms-gateway/report', { id: pulled.id, status: 'SENT' }, undefined, { 'X-Gateway-Token': g1.token })) === 404,
    'телефон не может отчитаться за чужое сообщение');

  console.log('\n4. Отключение и лимит');
  await call('PATCH', `/admin/sms/gateways/${g2.id}`, { enabled: false }, A);
  ok((await call('GET', '/sms-gateway/pull', undefined, undefined, http2)).messages.length === 0, 'выключенный в панели телефон не получает сообщения');
  await call('PATCH', `/admin/sms/gateways/${g2.id}`, { enabled: true, perMinuteLimit: 1 }, A);
  m1.v = 'silent';
  const pA = `+99894${rnd()}`, pB = `+99894${rnd()}`;
  await call('POST', '/admin/sms/test', { phone: pA }, A); await call('POST', '/admin/sms/test', { phone: pB }, A);
  await sleep(300);
  const batch = (await call('GET', '/sms-gateway/pull', undefined, undefined, http2)).messages;
  ok(batch.length <= 1, `лимит «SMS в минуту» соблюдается (выдано ${batch.length} из 1 разрешённого)`);
  for (const x of batch) await call('POST', '/sms-gateway/report', { id: x.id, status: 'SENT' }, undefined, http2);

  console.log('\n5. Новый токен отключает старый телефон; телефон молчит — повтор');
  const rot = await call('POST', `/admin/sms/gateways/${g1.id}/token`, {}, A);
  await sleep(300);
  ok(!p1.s.connected, 'после перевыпуска токена старое подключение телефона 1 закрыто');
  ok(await status(call('POST', '/sms-gateway/heartbeat', {}, undefined, { 'X-Gateway-Token': g1.token })) === 401, 'старый токен больше не работает');
  const m1b = { v: 'ok' as 'ok' | 'fail' | 'silent' };
  const p1b = socketPhone(rot.token, m1b);
  await until(() => p1b.s.connected);
  ok(true, 'телефон 1 переподключён по новому QR');
  m1b.v = 'silent';
  const pS = `+99897${rnd()}`;
  await call('POST', '/admin/sms/test', { phone: pS }, A);
  const silent = await until(() => p1b.got.find((x) => x.phone === pS));
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  await db.query(`update sms_messages set sent_at = now() - interval '2 minutes' where id = $1`, [silent.id]);
  m1b.v = 'ok';
  const again = await until(async () => (await db.query('select attempts, status from sms_messages where id = $1', [silent.id])).rows
    .find((r: any) => r.attempts >= 2 && ['SENDING', 'SENT', 'DELIVERED'].includes(r.status)), 15000);
  ok(again, 'телефон не подтвердил отправку за 60 с — сообщение отправлено повторно');
  await db.end();

  console.log('\n6. SMS клиенту: водитель взял заказ и приехал');
  await call('PUT', '/admin/settings', { requireTaxiLicense: false, dispatchMode: 'AUTO' }, A);
  const dp = `+99895${rnd()}`;
  await call('POST', '/auth/otp/request', { phone: dp });
  const dsms = await until(() => p1b.got.find((x) => x.phone === dp));
  let D = await call('POST', '/auth/otp/verify', { phone: dp, code: dsms.text.match(/\d{4}/)[0], app: 'DRIVER' });
  D = await call('POST', '/driver/register', { name: 'Отабек Юсупов', licenseNumber: `AS${rnd()}`,
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 S ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022 } }, D.accessToken);
  const did = (await call('GET', '/me', undefined, D.accessToken)).driver.id;
  await call('PATCH', `/admin/drivers/${did}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);
  await call('POST', `/admin/drivers/${did}/balance`, { amount: 50000, type: 'TOPUP', comment: 'тест' }, A);
  const ds = io(API, { auth: { token: D.accessToken }, transports: ['websocket'] });
  const offers: any[] = [];
  ds.on('offer:new', (o) => offers.push(o));
  await sleep(300);
  await call('POST', '/driver/online', {}, D.accessToken);
  // заказ в Навои, где других тестовых водителей нет
  await call('POST', '/driver/location', { lat: 40.0900, lng: 65.3700 }, D.accessToken);
  const FROM = { address: 'Навои, ул. Галаба', lat: 40.0844, lng: 65.3792 }, TO = { address: 'Навои, вокзал', lat: 40.1030, lng: 65.3530 };
  const est = await call('POST', '/orders/estimate', { from: FROM, to: TO }, login.accessToken);
  const eco = est.tariffs.find((t: any) => t.carClass === 'ECONOMY');
  const ord = await call('POST', '/orders', { tariffId: eco.tariffId, paymentMethod: 'CASH', from: FROM, to: TO }, login.accessToken);
  await until(() => offers.find((o) => o.order?.id === ord.id), 8000);
  await call('POST', `/driver/orders/${ord.id}/accept`, {}, D.accessToken);
  const asg = await until(() => p1b.got.find((x) => x.phone === phone && /едет/.test(x.text)), 6000);
  ok(/Белый Chevrolet Cobalt/.test(asg.text) && /80 S/.test(asg.text) && /~\d+ мин/.test(asg.text) && asg.text.includes(dp) && /Отабек/.test(asg.text),
    `клиенту ушло SMS: «${asg.text}»`);
  await call('POST', '/driver/location', { lat: 40.0845, lng: 65.3791 }, D.accessToken);
  await call('POST', `/driver/orders/${ord.id}/arrived`, {}, D.accessToken);
  const arr = await until(() => p1b.got.find((x) => x.phone === phone && /ожидает/.test(x.text)), 6000);
  ok(arr, `по прибытии — SMS «${arr.text}»`);
  await call('PUT', '/admin/settings', { smsOnAssign: false, smsOnArrive: false }, A);
  await call('POST', `/driver/orders/${ord.id}/start`, {}, D.accessToken).catch(() => null);
  await call('POST', `/driver/orders/${ord.id}/complete`, {}, D.accessToken).catch(() => null);
  await call('POST', '/driver/offline', {}, D.accessToken).catch(() => null);

  console.log('\n7. Вход через Telegram');
  await call('POST', '/admin/telegram/disconnect', {}, A).catch(() => null);
  ok(await status(call('POST', '/auth/telegram/start', { app: 'CLIENT' })) === 400, 'пока бот не подключён — понятная ошибка, вход по SMS');
  const st = await call('POST', '/admin/telegram/connect', { token: TOKEN, baseUrl: 'https://admin.taxipark.uz' }, A);
  const secret = calls.find((c) => c.method === 'setWebhook')!.body.url.split('/').pop();
  const hook = (u: any) => fetch(`${API}/api/telegram/webhook/${secret}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret }, body: JSON.stringify({ update_id: Date.now(), ...u }) });
  const lastTo = (chat: number) => [...calls].reverse().find((c) => c.method === 'sendMessage' && String(c.body.chat_id) === String(chat))?.body;
  const tgUser = 500000000 + Number(rnd(6));
  const tgPhone = `99890${rnd()}`;
  const msg = (extra: any) => ({ message: { message_id: 1, date: 0, chat: { id: tgUser, type: 'private' }, from: { id: tgUser, language_code: 'ru' }, ...extra } });

  const s1 = await call('POST', '/auth/telegram/start', { app: 'DRIVER' });
  ok(st.connected && s1.url === `https://t.me/taxipark_test_bot?start=login_${s1.loginId}` && s1.secret, 'приложение получило ссылку на бота');
  ok((await call('POST', '/auth/telegram/check', { loginId: s1.loginId, secret: s1.secret })).status === 'WAIT', 'до подтверждения — ожидание');
  ok(await status(call('POST', '/auth/telegram/check', { loginId: s1.loginId, secret: 'x'.repeat(32) })) === 401, 'чужой секрет не подходит (ссылку нельзя перехватить)');
  await hook(msg({ text: `/start login_${s1.loginId}` }));
  let b = await until(() => lastTo(tgUser));
  ok(b.reply_markup?.keyboard?.[0]?.[0]?.request_contact, 'бот попросил «Поделиться номером»');
  await hook(msg({ contact: { phone_number: '998901112233', user_id: 999 } }));
  b = await until(() => /чужой контакт/.test(lastTo(tgUser)?.text ?? '') && lastTo(tgUser));
  ok(b, 'чужой контакт отклонён');
  await hook(msg({ contact: { phone_number: tgPhone, user_id: tgUser } }));
  await until(() => /Вход подтверждён/.test(lastTo(tgUser)?.text ?? ''));
  const c1 = await call('POST', '/auth/telegram/check', { loginId: s1.loginId, secret: s1.secret });
  ok(c1.status === 'CONFIRMED' && c1.accessToken && c1.isNew, 'приложение получило токены — новый пользователь создан без SMS');
  ok(await status(call('POST', '/auth/telegram/check', { loginId: s1.loginId, secret: s1.secret })) === 410, 'подтверждение одноразовое');
  const me = await call('GET', '/me', undefined, c1.accessToken);
  ok(me.phone === `+${tgPhone}`, `номер взят из Telegram: ${me.phone}`);

  // водитель регистрируется — бот привязывается автоматически, баланс доступен сразу
  const reg = await call('POST', '/driver/register', { name: 'Телеграм Водитель', licenseNumber: `AT${rnd()}`,
    car: { brand: 'Chevrolet', model: 'Nexia', color: 'Серый', plate: `80 T ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2021 } }, c1.accessToken);
  const tid = (await call('GET', '/me', undefined, reg.accessToken)).driver.id;
  await call('PATCH', `/admin/drivers/${tid}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);
  await call('POST', `/admin/drivers/${tid}/balance`, { amount: 120000, type: 'TOPUP', comment: 'тест' }, A);
  await hook(msg({ text: 'Баланс' }));
  b = await until(() => /120\s000/.test(lastTo(tgUser)?.text ?? '') && lastTo(tgUser));
  ok(b, 'после регистрации бот сразу показывает баланс водителя (без кода привязки)');

  // повторный вход — один тап
  const s2 = await call('POST', '/auth/telegram/start', { app: 'DRIVER' });
  await hook(msg({ text: `/start login_${s2.loginId}` }));
  b = await until(() => lastTo(tgUser)?.reply_markup?.inline_keyboard && lastTo(tgUser));
  ok(b.reply_markup.inline_keyboard[0][0].callback_data === 'login:yes' && /Войти как \+998/.test(b.reply_markup.inline_keyboard[0][0].text), 'повторный вход: кнопка «Войти как +998 …»');
  await hook({ callback_query: { id: 'q1', data: 'login:yes', from: { id: tgUser, language_code: 'ru' }, message: { message_id: 2, chat: { id: tgUser, type: 'private' } } } });
  const c2 = await until(async () => { const r = await call('POST', '/auth/telegram/check', { loginId: s2.loginId, secret: s2.secret }); return r.status === 'CONFIRMED' && r; });
  ok(c2.accessToken && !c2.isNew, 'водитель вошёл одним нажатием');

  // привязка водителя к боту без приложения: водитель зарегистрирован по SMS, пишет боту
  const tg3 = tgUser + 1;
  const msg3 = (extra: any) => ({ message: { message_id: 1, date: 0, chat: { id: tg3, type: 'private' }, from: { id: tg3, language_code: 'ru' }, ...extra } });
  await hook(msg3({ text: 'Баланс' }));
  b = await until(() => lastTo(tg3));
  ok(b.reply_markup?.keyboard?.[0]?.[0]?.request_contact, 'непривязанному водителю бот предлагает подтвердить номер');
  await hook(msg3({ contact: { phone_number: dp.slice(1), user_id: tg3 } }));
  b = await until(() => /привязан/.test(lastTo(tg3)?.text ?? '') && lastTo(tg3));
  ok(b, 'водитель привязан к боту по номеру из Telegram');
  await hook(msg3({ text: 'Баланс' }));
  b = await until(() => /Баланс:/.test(lastTo(tg3)?.text ?? '') && lastTo(tg3));
  ok(b, 'и управляет балансом в том же боте');

  await call('PUT', '/admin/settings', { smsProvider: '', requireTaxiLicense: true, smsOnAssign: true, smsOnArrive: false }, A);
  await call('POST', '/admin/telegram/disconnect', {}, A).catch(() => null);
  for (const g of [g1, g2]) await call('DELETE', `/admin/sms/gateways/${g.id}`, undefined, A);
  p1b.s.close(); p1.s.close(); ds.close(); as.close(); mock.close();
  console.log(`\nИтого: ${passed} ✓, ${failures} ✗`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error('\nОШИБКА:', e.message); process.exit(1); });
