// Проверка подключения Telegram-бота из админ-панели на локальном двойнике Bot API.
// Сервер запускается с TELEGRAM_API_BASE=http://localhost:3999 (без TELEGRAM_BOT_TOKEN в .env).
import http from 'http';
import { io } from 'socket.io-client';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
const TOKEN = '7712345678:AAFtestTokenForSuperTaxiBotVerification01';
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------- двойник Telegram Bot API
const calls: { method: string; body: any; raw?: string }[] = [];
const updates: any[] = [];
let webhook = '';
const mock = http.createServer((req, res) => {
  const m = req.url!.match(/^\/bot([^/]+)\/(\w+)/);
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', async () => {
    const send = (r: any) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(r)); };
    if (!m || m[1] !== TOKEN) return send({ ok: false, error_code: 401, description: 'Unauthorized' });
    const method = m[2];
    let body: any = {};
    try { body = JSON.parse(data || '{}'); } catch { body = {}; }
    calls.push({ method, body, raw: req.headers['content-type']?.includes('multipart') ? data : undefined });
    switch (method) {
      case 'getMe': return send({ ok: true, result: { id: 7712345678, is_bot: true, first_name: 'SuperTaxi Водитель', username: 'taxipark_test_bot' } });
      case 'setWebhook': webhook = body.url; return send({ ok: true, result: true });
      case 'deleteWebhook': webhook = ''; return send({ ok: true, result: true });
      case 'getWebhookInfo': return send({ ok: true, result: { url: webhook, pending_update_count: 0 } });
      case 'getUpdates': {
        const t0 = Date.now();
        while (!updates.length && Date.now() - t0 < 1500) await sleep(100);
        return send({ ok: true, result: updates.splice(0) });
      }
      default: return send({ ok: true, result: method === 'sendMessage' ? { message_id: calls.length } : true });
    }
  });
});

async function call(method: string, path: string, body?: any, token?: string) {
  const res = await fetch(`${API}/api${path}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} ${res.status} ${text}`), { status: res.status });
  return text ? JSON.parse(text) : null;
}
const status = async (p: Promise<any>) => { try { await p; return 200; } catch (e: any) { return e.status; } };
const sent = (pred: (c: any) => boolean) => calls.some(pred);

async function main() {
  await new Promise<void>((r) => mock.listen(3999, r));
  const A = (await call('POST', '/auth/login', { phone: '+998900000000', password: 'admin12345' })).accessToken;
  // коды входа в ответе API — только с SMS-провайдером console (e2e-sms мог переключить шлюз)
  await call('PUT', '/admin/settings', { smsProvider: 'console' }, A);
  const as = io(API, { auth: { token: A }, transports: ['websocket'] });
  const chatEvents: any[] = [];
  as.on('telegram:chat', (c) => chatEvents.push(c));
  await call('POST', '/admin/telegram/disconnect', {}, A).catch(() => null);

  console.log('\n1. Подключение по токену (вебхук)');
  ok(await status(call('POST', '/admin/telegram/connect', { token: 'не токен' }, A)) === 400, 'неверный формат токена отклоняется');
  ok(await status(call('POST', '/admin/telegram/connect', { token: '7712345678:AAFwrongwrongwrongwrongwrongwrong123' }, A)) === 400, 'токен, который не принял Telegram, отклоняется');
  const st = await call('POST', '/admin/telegram/connect', { token: TOKEN, baseUrl: 'https://admin.taxipark.uz' }, A);
  ok(st.connected && st.username === 'taxipark_test_bot' && st.mode === 'webhook', `бот @${st.username} подключён, режим «вебхук»`);
  const wh = calls.find((c) => c.method === 'setWebhook')!;
  ok(wh.body.url.startsWith('https://admin.taxipark.uz/api/telegram/webhook/') && wh.body.secret_token, 'вебхук зарегистрирован автоматически, с секретом');
  ok(sent((c) => c.method === 'setMyCommands' && c.body.commands.some((x: any) => x.command === 'withdraw')), 'меню команд бота задано (RU и UZ)');
  ok(sent((c) => c.method === 'setMyDescription'), 'описание бота задано');
  const secret = wh.body.url.split('/').pop();
  const hook = (u: any, s = secret, header = secret) => fetch(`${API}/api/telegram/webhook/${s}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': header }, body: JSON.stringify({ update_id: Date.now(), ...u }) });
  ok((await hook({}, 'wrong-secret', 'wrong-secret')).status === 404, 'запрос с чужим секретом отклоняется');
  const saved = await call('GET', '/admin/telegram', undefined, A);
  ok(saved.connected && saved.webhook?.url === wh.body.url, 'статус в панели: подключён, адрес вебхука совпадает');

  console.log('\n2. Группа водителей');
  await hook({ my_chat_member: { chat: { id: -1009988776655, title: 'Водители SuperTaxi', type: 'supergroup' },
    new_chat_member: { status: 'administrator' } } });
  await sleep(300);
  const st2 = await call('GET', '/admin/telegram', undefined, A);
  ok(st2.chats.some((c: any) => c.id === '-1009988776655' && c.status === 'administrator'), 'бота добавили в группу — она появилась в панели');
  ok(chatEvents.some((c) => c.title === 'Водители SuperTaxi'), 'оператор получил уведомление в реальном времени');
  await call('PUT', '/admin/settings', { telegramDriversGroupId: '-1009988776655' }, A);
  await call('POST', '/admin/telegram/test', { chatId: '-1009988776655' }, A);
  ok(sent((c) => c.method === 'sendMessage' && c.body.chat_id === '-1009988776655'), 'проверочное сообщение отправлено в группу');
  const form = new FormData();
  const build = Math.floor(Date.now() / 1000) - 1_700_000_000;
  Object.entries({ app: 'driver', platform: 'android', version: '1.3.0', build: String(build), changelog: 'Бот подключается из панели' })
    .forEach(([k, v]) => form.append(k, v));
  form.append('file', new Blob([Buffer.from('PK test apk')]), 'app.apk');
  await fetch(`${API}/api/admin/apps/releases`, { method: 'POST', headers: { Authorization: `Bearer ${A}` }, body: form });
  await sleep(500);
  ok(sent((c) => c.method === 'sendDocument' && (c.raw ?? '').includes('-1009988776655') && (c.raw ?? '').includes('1.3.0')),
    'новая версия APK автоматически отправлена в группу водителей');

  console.log('\n3. Водитель привязывает Telegram');
  const phone = `+99893${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
  const otp = await call('POST', '/auth/otp/request', { phone });
  let d = await call('POST', '/auth/otp/verify', { phone, code: otp.devCode, app: 'DRIVER' });
  d = await call('POST', '/driver/register', { name: 'Тест Телеграмов', licenseNumber: 'AA0000001',
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 T ${Math.floor(Math.random() * 900 + 100)} TT`, year: 2022 } }, d.accessToken);
  const link = await call('POST', '/driver/telegram/link', {}, d.accessToken);
  ok(link.url.startsWith('https://t.me/taxipark_test_bot?start='), 'ссылка ведёт на подключённого бота');
  await hook({ message: { chat: { id: 5550001, type: 'private' }, text: `/start ${link.code}` } });
  await sleep(300);
  ok(sent((c) => c.method === 'sendMessage' && c.body.chat_id === '5550001' && /привязан/.test(c.body.text)), 'бот ответил водителю «Telegram привязан» через Bot API');
  await hook({ message: { chat: { id: 5550001, type: 'private' }, text: '/balance' } });
  await sleep(300);
  ok(sent((c) => c.method === 'sendMessage' && c.body.chat_id === '5550001' && /Баланс/.test(c.body.text)), 'команда /balance работает');

  console.log('\n4. Режим опроса (без домена и HTTPS)');
  await call('POST', '/admin/telegram/disconnect', {}, A);
  ok(sent((c) => c.method === 'deleteWebhook') && !(await call('GET', '/admin/telegram', undefined, A)).connected, 'бот отключён, вебхук снят');
  const st3 = await call('POST', '/admin/telegram/connect', { token: TOKEN, baseUrl: 'http://localhost:4173' }, A);
  ok(st3.mode === 'polling' && st3.polling, 'без HTTPS бот подключился в режиме опроса');
  const before = calls.length;
  updates.push({ update_id: 900001, message: { chat: { id: 5550001, type: 'private' }, text: '/history' } });
  for (let i = 0; i < 30 && !calls.slice(before).some((c) => c.method === 'sendMessage' && c.body.chat_id === '5550001'); i++) await sleep(200);
  ok(calls.slice(before).some((c) => c.method === 'sendMessage' && c.body.chat_id === '5550001'), 'сообщение, полученное опросом, обработано — бот ответил');

  await call('POST', '/admin/telegram/disconnect', {}, A);
  as.close(); mock.close();
  console.log(failures ? `\nПРОВАЛЕНО: ${failures}, пройдено: ${passed}` : `\nВсе проверки пройдены: ${passed}`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error('\nОШИБКА:', e.message); process.exit(1); });
