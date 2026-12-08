// Сквозная проверка лицензии на такси. Запуск: npm run e2e:license
// Сервер: SMS_PROVIDER=console. Проверяет: загрузку, проверку оператором, отказ с причиной, блокировку выхода на линию,
// предупреждение об окончании срока, автоматическое снятие с линии после окончания, дубли номеров.
import { io } from 'socket.io-client';
import { Client } from 'pg';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = (n = 7) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, '0');
const day = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function call(method: string, path: string, body?: any, token?: string) {
  const res = await fetch(`${API}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} → ${res.status}: ${text}`), { status: res.status, text });
  return text ? JSON.parse(text) : null;
}
const fail = async (p: Promise<any>) => { try { await p; return { status: 200, text: '' }; } catch (e: any) { return { status: e.status ?? 0, text: e.text ?? e.message }; } };

async function submit(token: string, fields: { number?: string; expiresAt?: string }, withFile = true) {
  const form = new FormData();
  if (withFile) form.append('file', new Blob([PNG], { type: 'image/png' }), 'license.png');
  if (fields.number !== undefined) form.append('number', fields.number);
  if (fields.expiresAt !== undefined) form.append('expiresAt', fields.expiresAt);
  const r = await fetch(`${API}/api/driver/taxi-license`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  const text = await r.text();
  return { status: r.status, text, json: text ? JSON.parse(text) : null };
}

function socket(token: string) {
  const s = io(API, { auth: { token }, transports: ['websocket'] });
  const events: { ev: string; data: any }[] = [];
  s.onAny((ev, data) => events.push({ ev, data }));
  return {
    s, events,
    async wait(ev: string, pred: (d: any) => boolean = () => true, ms = 4000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const hit = events.find((e) => e.ev === ev && pred(e.data));
        if (hit) return hit.data;
        await sleep(50);
      }
      throw new Error(`Нет события ${ev}`);
    },
  };
}

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const A = (await call('POST', '/auth/login', { phone: '+998900000000', password: 'admin12345' })).accessToken;
  await call('PUT', '/admin/settings', { requireTaxiLicense: true, taxiLicenseWarnDays: 14, requireDocs: false }, A);
  const as = socket(A);

  console.log('\n1. Новый водитель без лицензии');
  const phone = `+99894${rnd()}`;
  const otp = await call('POST', '/auth/otp/request', { phone });
  let d = await call('POST', '/auth/otp/verify', { phone, code: otp.devCode, app: 'DRIVER' });
  d = await call('POST', '/driver/register', { name: 'Лицензия Тестов', licenseNumber: `AL${rnd()}`,
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Серый', plate: `80 L ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022 } }, d.accessToken);
  const T = d.accessToken;
  const id = (await call('GET', '/me', undefined, T)).driver.id;
  await call('PATCH', `/admin/drivers/${id}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);
  await call('POST', `/admin/drivers/${id}/balance`, { amount: 50000, type: 'TOPUP', comment: 'тест' }, A);
  const ds = socket(T);
  await sleep(300);
  let mine = await call('GET', '/driver/taxi-license', undefined, T);
  ok(mine.required && mine.status === null && /Загрузите лицензию/.test(mine.blockReason), 'приложение видит: лицензия обязательна и ещё не загружена');
  let r = await fail(call('POST', '/driver/online', {}, T));
  ok(r.status === 403 && /Загрузите лицензию/.test(r.text), 'выйти на линию без лицензии нельзя (403 с понятной причиной)');

  console.log('\n2. Проверка ввода');
  ok((await submit(T, { number: 'AB 123', expiresAt: day(-1) })).status === 400, 'просроченная лицензия не принимается');
  ok((await submit(T, { number: 'AB 123', expiresAt: day(365) }, false)).status === 400, 'без фото первая отправка не принимается');
  ok((await submit(T, { number: '', expiresAt: day(365) })).status === 400, 'без номера не принимается');

  console.log('\n3. Загрузка и проверка оператором');
  const num = `bx  ${rnd(6)}`;
  const sub = await submit(T, { number: num, expiresAt: day(400) });
  ok(sub.status === 201 && sub.json.status === 'PENDING' && sub.json.number === num.toUpperCase().replace(/\s+/g, ' '), 'лицензия отправлена, номер нормализован, статус «на проверке»');
  await as.wait('license:new', (x) => x.driverId === id);
  ok(true, 'операторы получили событие о новой лицензии');
  r = await fail(call('POST', '/driver/online', {}, T));
  ok(r.status === 403 && /на проверке/.test(r.text), 'пока лицензия на проверке — на линию нельзя');
  let list = await call('GET', '/admin/taxi-licenses?status=PENDING', undefined, A);
  const row = list.items.find((x: any) => x.driverId === id);
  ok(row && row.docId && row.plate && list.counts.pending >= 1, 'лицензия в очереди оператора с фото, машиной и счётчиком');
  ok((await fetch(`${API}/api/admin/documents/${row.docId}/file?token=${A}`)).status === 200, 'оператор открывает фото лицензии');

  r = await fail(call('POST', `/admin/drivers/${id}/taxi-license`, { status: 'REJECTED' }, A));
  ok(r.status === 400, 'отказ без причины невозможен');
  await call('POST', `/admin/drivers/${id}/taxi-license`, { status: 'REJECTED', comment: 'Фото размыто, номер не читается' }, A);
  const rej = await ds.wait('license:update', (x) => x.status === 'REJECTED');
  ok(/размыто/.test(rej.message), 'водитель получил отказ с причиной в приложение');
  mine = await call('GET', '/driver/taxi-license', undefined, T);
  ok(mine.status === 'REJECTED' && /размыто/.test(mine.blockReason), 'в приложении видна причина отказа');

  const re = await submit(T, { number: num, expiresAt: day(400) }, false);
  ok(re.status === 201 && re.json.status === 'PENDING', 'повторная отправка без нового фото — снова на проверке');
  const fixedExp = day(300);
  await call('POST', `/admin/drivers/${id}/taxi-license`, { status: 'APPROVED', expiresAt: fixedExp }, A);
  await ds.wait('license:update', (x) => x.status === 'APPROVED');
  mine = await call('GET', '/driver/taxi-license', undefined, T);
  ok(mine.status === 'APPROVED' && mine.blockReason === null && mine.daysLeft >= 299, 'оператор подтвердил и поправил срок; водитель получил уведомление');
  await call('POST', '/driver/online', {}, T);
  ok(true, 'с подтверждённой лицензией водитель выходит на линию');

  console.log('\n4. Дубликат номера');
  const p2 = `+99894${rnd()}`;
  const o2 = await call('POST', '/auth/otp/request', { phone: p2 });
  let d2 = await call('POST', '/auth/otp/verify', { phone: p2, code: o2.devCode, app: 'DRIVER' });
  d2 = await call('POST', '/driver/register', { name: 'Дубль Номеров', licenseNumber: `AD${rnd()}`,
    car: { brand: 'Chevrolet', model: 'Nexia', color: 'Белый', plate: `80 D ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2020 } }, d2.accessToken);
  await submit(d2.accessToken, { number: num, expiresAt: day(200) });
  list = await call('GET', '/admin/taxi-licenses', undefined, A);
  ok(list.items.filter((x: any) => x.number === sub.json.number).every((x: any) => x.duplicate), 'одинаковый номер у двух водителей помечен для оператора');

  console.log('\n5. Предупреждение об окончании срока');
  await db.query(`update drivers set taxi_license_expires_at = now() + interval '2 days 2 hours', taxi_license_warned_days = null where id = $1`, [id]);
  let chk = await call('POST', '/admin/taxi-licenses/check', {}, A);
  const warn = await ds.wait('license:update', (x) => /скоро|ещё/.test(x.message ?? ''));
  ok(chk.warned >= 1 && /3 дн/.test(warn.message), 'за 3 дня водитель получил предупреждение');
  chk = await call('POST', '/admin/taxi-licenses/check', {}, A);
  const warnCount = ds.events.filter((e) => e.ev === 'license:update' && /ещё/.test(e.data.message ?? '')).length;
  ok(warnCount === 1, 'повторная проверка не дублирует предупреждение');
  list = await call('GET', '/admin/taxi-licenses?status=EXPIRING', undefined, A);
  ok(list.items.some((x: any) => x.driverId === id), 'водитель в фильтре «Истекают»');

  console.log('\n6. Срок истёк');
  await db.query(`update drivers set taxi_license_expires_at = now() - interval '1 minute' where id = $1`, [id]);
  chk = await call('POST', '/admin/taxi-licenses/check', {}, A);
  await ds.wait('license:update', (x) => x.status === 'EXPIRED');
  const st = (await db.query('select taxi_license_status, online from drivers where id = $1', [id])).rows[0];
  ok(st.taxi_license_status === 'EXPIRED' && st.online === false, 'статус EXPIRED, водитель автоматически снят с линии');
  await as.wait('driver:status', (x) => x.driverId === id && x.online === false);
  ok(true, 'диспетчер видит, что водитель ушёл с линии');
  r = await fail(call('POST', '/driver/online', {}, T));
  ok(r.status === 403 && /истёк/.test(r.text), 'выйти на линию с истёкшей лицензией нельзя');

  console.log('\n7. Продление');
  const ren = await submit(T, { number: num, expiresAt: day(730) });
  ok(ren.json.status === 'PENDING', 'водитель загрузил новую лицензию');
  await call('POST', `/admin/drivers/${id}/taxi-license`, { status: 'APPROVED' }, A);
  await call('POST', '/driver/online', {}, T);
  ok(true, 'после подтверждения снова на линии');
  await call('POST', '/driver/offline', {}, T);

  console.log('\n8. Настройка выключена');
  await call('PUT', '/admin/settings', { requireTaxiLicense: false }, A);
  await call('POST', '/driver/online', {}, d2.accessToken).catch(() => null);
  const t2 = await fail(call('POST', '/driver/online', {}, d2.accessToken));
  ok(t2.status !== 403 || !/лицензи/i.test(t2.text), 'при выключенной настройке лицензия не мешает выходу на линию');
  await call('PUT', '/admin/settings', { requireTaxiLicense: true }, A);

  ds.s.close(); as.s.close(); await db.end();
  console.log(`\nИтого: ${passed} ✓, ${failures} ✗`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error('\nОШИБКА:', e.message); process.exit(1); });
