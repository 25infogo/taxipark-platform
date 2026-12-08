// SuperTaxi 001 — проверка фазы «Безопасность и учёт» (FR-007, FR-015, FR-021, FR-023, FR-025).
// Запуск: npm run e2e:security  (сервер на API_URL с SMS_PROVIDER=console, DATABASE_URL — та же база)
// Проверяет: двухфакторный вход персонала (TOTP), скрытие номеров после заказа, обязательные причины
// действий оператора, снятие водителя с заказа, журнал аудита и запрет его изменения, сверку баланса.
import { io } from 'socket.io-client';
import { Client } from 'pg';
import 'dotenv/config';
import { currentCounter, totpAt } from '../src/auth/totp';

const API = process.env.API_URL ?? 'http://localhost:3000';
const ADMIN = { phone: process.env.ADMIN_PHONE ?? '+998900000000', password: process.env.ADMIN_PASSWORD ?? 'admin12345' };
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = () => String(Math.floor(Math.random() * 1e9)).padStart(9, '0');

async function call(method: string, path: string, body?: any, token?: string) {
  const res = await fetch(`${API}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} → ${res.status}: ${text}`), { status: res.status, json });
  return json;
}
const status = async (p: Promise<any>) => { try { await p; return 200; } catch (e: any) { return e.status ?? 0; } };

async function login(phone: string, app: 'CLIENT' | 'DRIVER') {
  const r = await call('POST', '/auth/otp/request', { phone });
  return call('POST', '/auth/otp/verify', { phone, code: r.devCode, app });
}

function socket(token: string) {
  const s = io(API, { auth: { token }, transports: ['websocket'] });
  const events: Record<string, any[]> = {};
  s.onAny((ev, data) => { (events[ev] ??= []).push(data); });
  return { s, events, wait: async (ev: string, pred: (d: any) => boolean = () => true, ms = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const hit = (events[ev] ?? []).find(pred);
      if (hit) return hit;
      await sleep(100);
    }
    throw new Error(`Нет события ${ev}`);
  } };
}

async function grantLicense(driverToken: string, driverId: string, adminToken: string) {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'license.png');
  form.append('number', `TX-${rnd()}`);
  form.append('expiresAt', new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10));
  const r = await fetch(`${API}/api/driver/taxi-license`, { method: 'POST', headers: { Authorization: `Bearer ${driverToken}` }, body: form });
  if (!r.ok) throw new Error(`taxi-license: ${await r.text()}`);
  await call('POST', `/admin/drivers/${driverId}/taxi-license`, { status: 'APPROVED' }, adminToken);
}

const FROM = { address: 'Ляби-хауз', lat: 39.7747, lng: 64.4286 };
const TO = { address: 'ул. Мустакиллик, 50', lat: 39.7600, lng: 64.4550 };

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();

  console.log('\n1. Двухфакторный вход персонала (FR-007)');
  let A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  ok(A, 'администратор вошёл по паролю (2FA ещё не включена)');
  // коды входа в ответе API — только с SMS-провайдером console (другие e2e могли переключить шлюз)
  await call('PUT', '/admin/settings', { smsProvider: 'console' }, A);
  const setup = await call('POST', '/me/totp/setup', {}, A);
  ok(setup.otpauthUrl?.startsWith('otpauth://totp/') && setup.qrDataUrl?.startsWith('data:image/png'), 'настройка 2FA: ссылка otpauth и QR-код');
  ok(await status(call('POST', '/me/totp/enable', { code: '000000' }, A)) === 400, 'неверный код при включении отклонён');
  await call('POST', '/me/totp/enable', { code: totpAt(setup.secret, currentCounter()) }, A);
  const me = await call('GET', '/me', undefined, A);
  ok(me.totpEnabled === true && !('totpSecret' in me), '2FA включена, секрет не отдаётся в /me');
  const step1 = await call('POST', '/auth/login', ADMIN);
  ok(step1.mfaRequired === true && step1.mfaToken && !step1.accessToken, 'после пароля токены не выдаются — нужен код');
  ok(await status(call('POST', '/auth/login/totp', { mfaToken: step1.mfaToken, code: '123456' })) === 401, 'неверный код TOTP → 401');
  const code = totpAt(setup.secret, currentCounter());
  const step2 = await call('POST', '/auth/login/totp', { mfaToken: step1.mfaToken, code });
  ok(step2.accessToken, 'верный код → токены выданы');
  const again = await call('POST', '/auth/login', ADMIN);
  ok(await status(call('POST', '/auth/login/totp', { mfaToken: again.mfaToken, code })) === 401, 'повторное использование того же кода отклонено');
  A = step2.accessToken;
  await call('POST', '/me/totp/disable', { code }, A);
  ok((await call('POST', '/auth/login', ADMIN)).accessToken, '2FA отключена кодом — вход по паролю снова работает (для остальных e2e)');

  console.log('\n2. Подготовка: клиент и водитель на линии');
  const client = await login(`+99891${rnd().slice(0, 7)}`, 'CLIENT');
  let driver = await login(`+99893${rnd().slice(0, 7)}`, 'DRIVER');
  driver = await call('POST', '/driver/register', {
    name: 'Тест Безопасность', licenseNumber: `AB${rnd().slice(0, 7)}`,
    car: { brand: 'Chevrolet', model: 'Nexia', color: 'Серый', plate: `80 S ${rnd().slice(0, 3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2020 },
  }, driver.accessToken);
  const driverId = (await call('GET', '/me', undefined, driver.accessToken)).driver.id;
  await call('PATCH', `/admin/drivers/${driverId}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);
  await call('POST', `/admin/drivers/${driverId}/balance`, { amount: 100000, type: 'TOPUP' }, A);
  await grantLicense(driver.accessToken, driverId, A);
  const ds = socket(driver.accessToken);
  const cs = socket(client.accessToken);
  await sleep(400);
  await call('POST', '/driver/online', {}, driver.accessToken);
  ds.s.emit('driver:location', { lat: FROM.lat + 0.002, lng: FROM.lng, heading: 180, accuracy: 10 });
  await sleep(400);
  const est = await call('POST', '/orders/estimate', { from: FROM, to: TO }, client.accessToken);
  const tariffId = est.tariffs.find((t: any) => t.carClass === 'ECONOMY').tariffId;
  const newOrder = () => call('POST', '/orders', { from: FROM, to: TO, tariffId, paymentMethod: 'CASH' }, client.accessToken);
  ok(true, 'водитель одобрен, на линии; клиент готов заказывать');

  console.log('\n3. Обязательные причины и снятие водителя (FR-021)');
  const o1 = await newOrder();
  await ds.wait('offer:new', (d) => d.order.id === o1.id);
  await call('POST', `/driver/orders/${o1.id}/accept`, {}, driver.accessToken);
  ok(await status(call('POST', `/admin/orders/${o1.id}/unassign`, {}, A)) === 400, 'снять водителя без причины нельзя (400)');
  await call('POST', `/admin/orders/${o1.id}/unassign`, { reason: 'Клиент просит другую машину' }, A);
  await ds.wait('order:update', (d) => d.id === o1.id && d.status === 'CANCELLED');
  const after = await call('GET', `/admin/orders/${o1.id}`, undefined, A);
  ok(after.status === 'SEARCHING' && !after.driverId, 'водитель снят: у него заказ закрыт, заказ снова в поиске');
  ok(await status(call('POST', `/admin/orders/${o1.id}/cancel`, {}, A)) === 400, 'отменить заказ без причины нельзя (400)');
  await call('POST', `/admin/orders/${o1.id}/cancel`, { reason: 'Дубль заказа' }, A);
  ok((await call('GET', `/admin/orders/${o1.id}`, undefined, A)).cancelReason === 'Дубль заказа', 'отмена с причиной сохранена в заказе');
  ok(await status(call('PATCH', `/admin/drivers/${driverId}`, { status: 'BLOCKED' }, A)) === 400, 'заблокировать водителя без причины нельзя (400)');
  ok(await status(call('POST', `/admin/drivers/${driverId}/balance`, { amount: -500, type: 'ADJUSTMENT' }, A)) === 400, 'корректировка баланса без причины — 400');
  ok(await status(call('PATCH', `/admin/clients/${client.user?.id ?? (await call('GET', '/me', undefined, client.accessToken)).id}`, { blocked: true }, A)) === 400,
    'заблокировать клиента без причины нельзя (400)');

  console.log('\n4. Номера телефонов после заказа (FR-015)');
  await sleep(300);
  const o2 = await newOrder();
  await ds.wait('offer:new', (d) => d.order.id === o2.id, 20000);
  await call('POST', `/driver/orders/${o2.id}/accept`, {}, driver.accessToken);
  const active = await call('GET', `/orders/${o2.id}`, undefined, client.accessToken);
  ok(!!active.driver?.phone, 'во время заказа клиент видит номер водителя');
  ds.s.emit('driver:location', { lat: FROM.lat + 0.0005, lng: FROM.lng, heading: 180 });
  await sleep(400);
  await call('POST', `/driver/orders/${o2.id}/arrived`, {}, driver.accessToken);
  await call('POST', `/driver/orders/${o2.id}/start`, {}, driver.accessToken);
  const done = await call('POST', `/driver/orders/${o2.id}/complete`, {}, driver.accessToken);
  ok(done.status === 'COMPLETED' && done.client?.phone === null, 'ответ водителю при завершении — без номера клиента');
  const cv = await call('GET', `/orders/${o2.id}`, undefined, client.accessToken);
  ok(cv.status === 'COMPLETED' && cv.driver && cv.driver.phone === null, 'после завершения клиент не видит номер водителя');
  const dv = await call('GET', `/orders/${o2.id}`, undefined, driver.accessToken);
  ok(dv.client && dv.client.phone === null, 'после завершения водитель не видит номер клиента');
  const sockMsg = (cs.events['order:update'] ?? []).filter((d) => d.id === o2.id && d.status === 'COMPLETED').pop();
  ok(sockMsg && sockMsg.driver?.phone === null, 'по сокету клиенту приходит завершённый заказ без номера');
  const av = await call('GET', `/admin/orders/${o2.id}`, undefined, A);
  ok(!!av.client?.phone && !!av.driver?.phone, 'оператор видит оба номера всегда');

  console.log('\n5. Журнал аудита (FR-023)');
  const audit = await call('GET', `/admin/audit?entity=orders&entityId=${o1.id}`, undefined, A);
  const actions = audit.map((a: any) => a.action);
  ok(actions.some((a: string) => /unassign/.test(a)) && actions.some((a: string) => /cancel/.test(a)), 'снятие и отмена записаны в журнал');
  ok(audit.some((a: any) => a.reason === 'Дубль заказа' && a.actorRole === 'ADMIN'), 'в журнале — причина и роль автора');
  const failedTx = await db.query(`update driver_transactions set amount = amount where driver_id = $1`, [driverId]).then(() => false, () => true);
  ok(failedTx, 'изменение операций по балансу запрещено на уровне БД');
  const failedAudit = await db.query(`delete from audit_log where entity_id = $1`, [o1.id]).then(() => false, () => true);
  ok(failedAudit, 'удаление записей журнала аудита запрещено на уровне БД');
  const loginAudit = await db.query(`select after from audit_log where action like '%totp%' and after is not null`);
  ok(loginAudit.rowCount === 0, 'коды 2FA в журнал не попадают');

  console.log('\n6. Сверка баланса (FR-025)');
  const bc = await call('GET', `/admin/drivers/${driverId}/balance-check`, undefined, A);
  ok(bc.ok === true && bc.balance === bc.sumOfTransactions, `баланс ${bc.balance} = сумма операций ${bc.sumOfTransactions}`);

  ds.s.close(); cs.s.close();
  await call('POST', '/driver/offline', {}, driver.accessToken).catch(() => null);
  await db.end();
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
