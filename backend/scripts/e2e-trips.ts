// SuperTaxi: «Мои поездки» клиента и «Заказы» водителя. Запуск: npm run e2e:trips.
// Клиент видит водителя и машину без телефона и без комиссии парка; водитель — имя клиента без телефона и свой
// чистый доход; итоги водителя за период; фильтры по периоду и статусу; подробная карточка поездки.
import { io } from 'socket.io-client';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
const ADMIN = { phone: process.env.ADMIN_PHONE ?? '+998900000000', password: process.env.ADMIN_PASSWORD ?? 'admin12345' };
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = (n = 7) => String(Math.floor(Math.random() * 1e9)).padStart(9, '0').slice(0, n);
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
  const modeBefore = (await call('GET', '/admin/dispatch-mode', undefined, A)).mode;
  await call('PUT', '/admin/settings', { requireTaxiLicense: false, requireDocs: false, minDriverBalance: -10_000_000, surgeEnabled: false }, A);
  await call('PUT', '/admin/dispatch-mode', { mode: 'AUTO' }, A);
  const tariff = (await call('GET', '/tariffs'))[0];

  const c = await login(`+99891${rnd()}`, 'CLIENT');
  await call('PATCH', '/me', { name: 'Мадина' }, c.accessToken).catch(() => null);
  let d = await login(`+99894${rnd()}`, 'DRIVER');
  d = await call('POST', '/driver/register', { name: 'Алишер Каримов', licenseNumber: `AT${rnd()}`,
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 T ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022 } }, d.accessToken);
  const dId = (await call('GET', '/me', undefined, d.accessToken)).driver.id;
  await call('PATCH', `/admin/drivers/${dId}`, { status: 'APPROVED', classes: [tariff.carClass] }, A);
  const s = io(API, { auth: { token: d.accessToken }, transports: ['websocket'] });
  await sleep(300);
  await call('POST', '/driver/online', {}, d.accessToken);
  s.emit('driver:location', { lat: FROM.lat + 0.0004, lng: FROM.lng, heading: 0, accuracy: 8 });
  await sleep(500);

  console.log('\n1. Поездка от заказа до завершения');
  const order = await call('POST', '/orders', { from: FROM, to: TO, tariffId: tariff.id, paymentMethod: 'CASH' }, c.accessToken);
  for (let i = 0; i < 30; i++) { try { await call('POST', `/driver/orders/${order.id}/accept`, {}, d.accessToken); break; } catch { await sleep(300); } }
  await call('POST', `/driver/orders/${order.id}/arrived`, {}, d.accessToken);
  await call('POST', `/driver/orders/${order.id}/start`, {}, d.accessToken);
  const done = await call('POST', `/driver/orders/${order.id}/complete`, {}, d.accessToken);
  ok(done.status === 'COMPLETED', `поездка завершена: ${done.finalPrice} сум, комиссия ${done.commission}`);
  await call('POST', `/orders/${order.id}/rate`, { rating: 5, review: 'Спасибо' }, c.accessToken);
  const cancelled = await call('POST', '/orders', { from: FROM, to: TO, tariffId: tariff.id, paymentMethod: 'CASH' }, c.accessToken);
  await call('POST', `/orders/${cancelled.id}/cancel`, { reason: 'передумал' }, c.accessToken);

  console.log('\n2. «Мои поездки» клиента');
  const ch = await call('GET', '/orders', undefined, c.accessToken);
  const row = ch.find((x: any) => x.id === order.id);
  ok(row?.driverName === 'Алишер Каримов' && /Chevrolet Cobalt/.test(row?.car ?? '') && row?.plate, `в списке видны водитель и машина: ${row?.driverName}, ${row?.car}, ${row?.plate}`);
  ok(!('commission' in (row ?? {})), 'комиссия парка клиенту не показывается');
  ok(row?.clientRating === 5, 'видно, что поездка оценена');
  ok(ch.find((x: any) => x.id === cancelled.id)?.cancelledBy === 'CLIENT', 'у отменённой поездки видно, кто отменил');
  const onlyDone = await call('GET', '/orders?status=COMPLETED', undefined, c.accessToken);
  ok(onlyDone.length === 1 && onlyDone[0].id === order.id, 'фильтр «выполненные»');
  const view = await call('GET', `/orders/${order.id}`, undefined, c.accessToken);
  ok(view.driver?.name === 'Алишер Каримов' && view.driver?.phone === null, 'карточка поездки: водитель есть, телефон после поездки скрыт');
  ok(!('commission' in view) && !('createdById' in view), 'в карточке поездки нет комиссии и служебных полей');
  ok(view.completedAt && view.startedAt, 'в карточке есть время начала и окончания');

  console.log('\n3. «Заказы» водителя');
  const dh = await call('GET', '/driver/orders', undefined, d.accessToken);
  const drow = dh.find((x: any) => x.id === order.id);
  ok(drow?.earned === done.finalPrice - done.commission + (done.tips ?? 0), `доход водителя: ${drow?.earned} (цена ${done.finalPrice} − комиссия ${done.commission})`);
  ok(drow?.clientName === 'Мадина' && !('clientPhone' in drow), 'видно имя клиента, телефона нет');
  const tomorrow = new Date(Date.now() + 86400_000).toISOString();
  ok((await call('GET', `/driver/orders?from=${encodeURIComponent(tomorrow)}`, undefined, d.accessToken)).length === 0, 'фильтр по периоду');
  const today0 = new Date(); today0.setHours(0, 0, 0, 0);
  const sum = await call('GET', `/driver/orders/summary?from=${encodeURIComponent(today0.toISOString())}`, undefined, d.accessToken);
  ok(sum.completed === 1 && sum.net === drow.earned && sum.cash === done.finalPrice && sum.commission === done.commission,
    `итоги за сегодня: выполнено ${sum.completed}, чистыми ${sum.net}, наличными ${sum.cash}, комиссия ${sum.commission}`);
  const dview = await call('GET', `/orders/${order.id}`, undefined, d.accessToken);
  ok(dview.commission === done.commission && dview.client?.phone === null, 'водителю в карточке видна комиссия, телефон клиента скрыт');

  await call('POST', '/driver/offline', {}, d.accessToken).catch(() => null);
  s.close();
  await call('PUT', '/admin/dispatch-mode', { mode: modeBefore }, A);
  await call('PUT', '/admin/settings', { requireTaxiLicense: before.requireTaxiLicense, requireDocs: before.requireDocs,
    minDriverBalance: before.minDriverBalance, surgeEnabled: before.surgeEnabled }, A);
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
