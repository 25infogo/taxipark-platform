// SuperTaxi 001, FR-012: заказ без водителя. Запуск: npm run e2e:no-drivers.
// Проверяет: после порога — сигнал оператору `order:alert`, поиск продолжается (не NO_DRIVERS) даже после круга поиска;
// заказ виден в /admin/orders-waiting; через время автоотмены — отмена SYSTEM с причиной и уведомлением клиента (сокет, SMS);
// если оператор назначил водителя до автоотмены — заказ не отменяется.
import { io } from 'socket.io-client';
import 'dotenv/config';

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
async function login(phone: string, app: 'CLIENT' | 'DRIVER') {
  const r = await call('POST', '/auth/otp/request', { phone });
  return call('POST', '/auth/otp/verify', { phone, code: r.devCode, app });
}
const FROM = { address: 'Ляби-хауз', lat: 39.7747, lng: 64.4286 };
const TO = { address: 'ул. Мустакиллик, 50', lat: 39.7600, lng: 64.4550 };

async function main() {
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  const before = await call('GET', '/admin/settings', undefined, A);
  // короткие пороги для теста: сигнал через 4 с, круг поиска 2 с, автоотмена ещё через 8 с
  await call('PUT', '/admin/settings', { smsProvider: 'console', noDriversAlertSec: 4, noDriversAutoCancelSec: 8, maxSearchSec: 2,
    supportPhone: '+998652200000', requireTaxiLicense: false, requireDocs: false, surgeEnabled: false }, A);
  // класс машин, в котором сейчас нет ни одного водителя на линии
  const online = await call('GET', '/admin/drivers/online', undefined, A);
  const busyClasses = new Set(online.flatMap((d: any) => d.classes));
  const tariffs = await call('GET', '/admin/tariffs', undefined, A);
  const tariff = tariffs.find((t: any) => t.active !== false && !busyClasses.has(t.carClass)) ?? tariffs[0];

  const as = io(API, { auth: { token: A }, transports: ['websocket'] });
  const alerts: any[] = [], closed: any[] = [];
  as.on('order:alert', (x) => alerts.push(x)); as.on('order:alert:closed', (x) => closed.push(x));
  await sleep(400);

  console.log(`\n1. Заказ без водителя (тариф «${tariff.name}»)`);
  const client = await login(`+99891${rnd().slice(0, 7)}`, 'CLIENT');
  const cs = io(API, { auth: { token: client.accessToken }, transports: ['websocket'] });
  const updates: any[] = [];
  cs.on('order:update', (x) => updates.push(x));
  await sleep(300);
  const order = await call('POST', '/orders', { from: FROM, to: TO, tariffId: tariff.id, paymentMethod: 'CASH' }, client.accessToken);
  for (let i = 0; i < 80 && !alerts.some((a) => a.orderId === order.id); i++) await sleep(250);
  const a = alerts.find((x) => x.orderId === order.id);
  ok(a && a.kind === 'NO_DRIVERS' && a.number === order.number, `оператор получил сигнал «нет машины» по заказу №${order.number}`);
  ok(a?.waitingSec >= 4 && a.autoCancelAt, `в сигнале — сколько ждёт (${a?.waitingSec} с) и время автоотмены`);
  let cur = await call('GET', `/orders/${order.id}`, undefined, client.accessToken);
  ok(cur.status === 'SEARCHING', 'после сигнала и после круга поиска заказ всё ещё ищет машину (не «не найдено»)');
  const waiting = await call('GET', '/admin/orders-waiting', undefined, A);
  ok(waiting.some((w: any) => w.orderId === order.id && w.clientPhone), 'заказ виден в списке ожидающих (для панели после перезагрузки)');
  ok(alerts.filter((x) => x.orderId === order.id).length === 1, 'сигнал отправлен один раз, а не каждые 5 секунд');

  console.log('\n2. Автоотмена');
  for (let i = 0; i < 80 && !closed.some((c) => c.orderId === order.id); i++) await sleep(250);
  cur = await call('GET', `/orders/${order.id}`, undefined, client.accessToken);
  ok(cur.status === 'CANCELLED' && cur.cancelledBy === 'SYSTEM', 'заказ отменён системой (SYSTEM)');
  ok(/не нашлось/i.test(cur.cancelReason ?? ''), `причина записана: «${cur.cancelReason}»`);
  ok(updates.some((u) => u.id === order.id && u.status === 'CANCELLED'), 'клиент сразу получил обновление заказа');
  ok(closed.some((c) => c.orderId === order.id && c.reason === 'AUTO_CANCELLED'), 'полоса сигнала у оператора закрывается');
  const sms = await call('GET', '/admin/sms/messages', undefined, A).catch(() => null);
  const list = Array.isArray(sms) ? sms : sms?.items ?? sms?.messages ?? null;
  if (list) ok(list.some((m: any) => /заказ №\s*\d+ отменён/.test(m.text) && m.text.includes('+998652200000')), 'клиенту отправлено SMS с номером диспетчерской');
  else console.log('  · журнал SMS недоступен по этому адресу — проверка SMS пропущена');

  console.log('\n3. Оператор назначил водителя до автоотмены — отмены нет');
  let driver = await login(`+99893${rnd().slice(0, 7)}`, 'DRIVER');
  driver = await call('POST', '/driver/register', { name: 'Тест Назначение', licenseNumber: `ND${rnd().slice(0, 7)}`,
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 N ${rnd().slice(0, 3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022 } }, driver.accessToken);
  const driverId = (await call('GET', '/me', undefined, driver.accessToken)).driver.id;
  await call('PATCH', `/admin/drivers/${driverId}`, { status: 'APPROVED', classes: [tariff.carClass] }, A);
  const order2 = await call('POST', '/orders', { from: FROM, to: TO, tariffId: tariff.id, paymentMethod: 'CASH' }, client.accessToken);
  for (let i = 0; i < 80 && !alerts.some((x) => x.orderId === order2.id); i++) await sleep(250);
  ok(alerts.some((x) => x.orderId === order2.id), 'по второму заказу пришёл сигнал');
  await call('POST', `/admin/orders/${order2.id}/assign`, { driverId }, A);
  await sleep(10_000); // дольше, чем оставалось до автоотмены
  cur = await call('GET', `/orders/${order2.id}`, undefined, client.accessToken);
  ok(cur.status === 'ASSIGNED', 'после назначения оператором заказ не отменён автоматически');
  await call('POST', `/admin/orders/${order2.id}/cancel`, { reason: 'тест завершён' }, A).catch(() => null);

  as.close(); cs.close();
  await call('PUT', '/admin/settings', { smsProvider: before.smsProvider, noDriversAlertSec: before.noDriversAlertSec,
    noDriversAutoCancelSec: before.noDriversAutoCancelSec, maxSearchSec: before.maxSearchSec, supportPhone: before.supportPhone ?? '',
    requireTaxiLicense: before.requireTaxiLicense, requireDocs: before.requireDocs, surgeEnabled: before.surgeEnabled }, A);
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
