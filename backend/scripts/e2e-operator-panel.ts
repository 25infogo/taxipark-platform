// SuperTaxi: параметры панели оператора (макет «Такси-парк — Оператор»). Запуск: npm run e2e:operator-panel.
// Проверяет: позывной ST-NNN выдаётся при одобрении и уникален; заряд телефона и статус в списке онлайн;
// «Перерыв» — водитель на карте, но предложения ему не приходят; время до клиента/до точки назначения;
// раздел «Пополнения».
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
const fail = async (p: Promise<any>) => { try { await p; return { status: 200, json: null as any }; } catch (e: any) { return { status: e.status ?? 0, json: e.json }; } };
async function login(phone: string, app: 'CLIENT' | 'DRIVER') {
  const r = await call('POST', '/auth/otp/request', { phone });
  return call('POST', '/auth/otp/verify', { phone, code: r.devCode, app });
}
const FROM = { address: 'Ляби-хауз', lat: 39.7747, lng: 64.4286 };
const TO = { address: 'ул. Мустакиллик, 50', lat: 39.7600, lng: 64.4550 };

async function newDriver(A: string, name: string) {
  let d = await login(`+99893${rnd().slice(0, 7)}`, 'DRIVER');
  d = await call('POST', '/driver/register', { name, licenseNumber: `OP${rnd().slice(0, 7)}`,
    car: { brand: 'Chevrolet', model: 'Lacetti', color: 'Белый', plate: `80 P ${rnd().slice(0, 3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2021 } }, d.accessToken);
  const id = (await call('GET', '/me', undefined, d.accessToken)).driver.id;
  await call('PATCH', `/admin/drivers/${id}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);
  return { token: d.accessToken as string, id: id as string };
}

async function main() {
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  const before = await call('GET', '/admin/settings', undefined, A);
  await call('PUT', '/admin/settings', { smsProvider: 'console', requireTaxiLicense: false, requireDocs: false, surgeEnabled: false, dispatchMode: 'AUTO' }, A);
  const eco = (await call('GET', '/admin/tariffs', undefined, A)).find((t: any) => t.carClass === 'ECONOMY');

  console.log('\n1. Позывной');
  const d1 = await newDriver(A, 'Тест Позывной');
  const d2 = await newDriver(A, 'Тест Перерыв');
  const list = await call('GET', '/admin/drivers', undefined, A);
  const r1 = list.find((x: any) => x.id === d1.id), r2 = list.find((x: any) => x.id === d2.id);
  ok(/^ST-\d+$/.test(r1?.callsign ?? '') && /^ST-\d+$/.test(r2?.callsign ?? '') && r1.callsign !== r2.callsign,
    `при одобрении выданы разные позывные: ${r1?.callsign}, ${r2?.callsign}`);
  const own = `T${rnd().slice(0, 5)}`;
  const set = await call('PATCH', `/admin/drivers/${d1.id}`, { callsign: own.toLowerCase() }, A);
  ok(set.callsign === own.toUpperCase(), `оператор задал позывной вручную (${set.callsign}, в верхнем регистре)`);
  const dup = await fail(call('PATCH', `/admin/drivers/${d2.id}`, { callsign: own }, A));
  ok(dup.status === 409, 'занятый позывной другому водителю не выдаётся → 409');
  const bad = await fail(call('PATCH', `/admin/drivers/${d2.id}`, { callsign: 'ST 1!' }, A));
  ok(bad.status === 400, 'позывной с пробелом и спецсимволами отклоняется → 400');

  console.log('\n2. Онлайн-список: заряд телефона и перерыв');
  for (const d of [d1, d2]) await call('POST', `/admin/drivers/${d.id}/balance`, { amount: 100000, type: 'TOPUP' }, A);
  const s1 = io(API, { auth: { token: d1.token }, transports: ['websocket'] });
  const s2 = io(API, { auth: { token: d2.token }, transports: ['websocket'] });
  const offers1: any[] = [], offers2: any[] = [];
  s1.on('offer:new', (x) => offers1.push(x)); s2.on('offer:new', (x) => offers2.push(x));
  await sleep(400);
  await call('POST', '/driver/online', {}, d1.token);
  await call('POST', '/driver/online', {}, d2.token);
  // второй водитель ближе к точке подачи — без перерыва заказ ушёл бы ему
  s1.emit('driver:location', { lat: FROM.lat + 0.006, lng: FROM.lng, heading: 0, accuracy: 10, battery: 87 });
  s2.emit('driver:location', { lat: FROM.lat + 0.001, lng: FROM.lng, heading: 0, accuracy: 10, battery: 12 });
  await sleep(500);
  let online = await call('GET', '/admin/drivers/online', undefined, A);
  const o2 = online.find((x: any) => x.driverId === d2.id);
  ok(online.find((x: any) => x.driverId === d1.id)?.battery === 87 && o2?.battery === 12, 'в панели виден заряд телефона водителей (87% и 12%)');
  const br = await call('POST', '/driver/break', { on: true }, d2.token);
  ok(br.onBreak && br.breakSince > 0, 'водитель включил «Перерыв»');
  const stats = await call('GET', '/driver/stats', undefined, d2.token);
  ok(stats.breakSince === br.breakSince, 'перерыв сохраняется и виден приложению после перезапуска (/driver/stats)');
  online = await call('GET', '/admin/drivers/online', undefined, A);
  ok(online.find((x: any) => x.driverId === d2.id)?.breakSince === br.breakSince, 'оператор видит перерыв и с какого времени');
  const air = await call('GET', '/driver/air', undefined, d2.token);
  ok(!air.orders?.length, 'на перерыве эфир заказов пуст');

  console.log('\n3. Заказ обходит водителя на перерыве; время до клиента');
  const client = await login(`+99891${rnd().slice(0, 7)}`, 'CLIENT');
  const order = await call('POST', '/orders', { from: FROM, to: TO, tariffId: eco.id, paymentMethod: 'CASH' }, client.accessToken);
  for (let i = 0; i < 100 && !offers1.some((o) => o.order.id === order.id); i++) await sleep(100);
  ok(offers1.some((o) => o.order.id === order.id) && !offers2.some((o) => o.order.id === order.id),
    'предложение ушло дальнему свободному водителю, а не ближнему на перерыве');
  await call('POST', `/driver/orders/${order.id}/accept`, {}, d1.token);
  s1.emit('driver:location', { lat: FROM.lat + 0.006, lng: FROM.lng, heading: 0, accuracy: 10, battery: 86 });
  await sleep(400);
  online = await call('GET', '/admin/drivers/online', undefined, A);
  const busy = online.find((x: any) => x.driverId === d1.id);
  ok(busy?.busy && busy.orderNumber === order.number && busy.orderStatus === 'ASSIGNED', `водитель «на заказе» №${busy?.orderNumber}`);
  ok(busy?.remainM > 600 && busy.remainM < 1500 && busy.etaMin >= 1, `до клиента ${busy?.remainM} м, ≈${busy?.etaMin} мин`);
  const offBreak = await call('POST', '/driver/break', { on: false }, d2.token);
  ok(offBreak.onBreak === false && offBreak.breakSince === null, 'перерыв выключен');
  const busyBreak = await fail(call('POST', '/driver/break', { on: true }, d1.token));
  ok(busyBreak.status === 400, 'с активным заказом перерыв не включается');

  console.log('\n4. «Пополнения»');
  const top = await call('GET', '/admin/topups', undefined, A);
  const mine = top.rows.filter((r: any) => [d1.id, d2.id].includes(r.driverId));
  ok(mine.length === 2 && mine.every((r: any) => r.amount === 100000 && r.source === 'OPERATOR' && r.callsign),
    'пополнения оператором видны с позывным и источником');
  ok(top.total >= 200000 && top.operator >= 200000, `итог за неделю: ${top.total} сум`);

  await call('POST', `/driver/orders/${order.id}/cancel`, { reason: 'тест' }, d1.token).catch(() => null);
  s1.close(); s2.close();
  for (const d of [d1, d2]) await call('POST', '/driver/offline', {}, d.token).catch(() => null);
  await call('PUT', '/admin/settings', { smsProvider: before.smsProvider, requireTaxiLicense: before.requireTaxiLicense,
    requireDocs: before.requireDocs, surgeEnabled: before.surgeEnabled, dispatchMode: before.dispatchMode }, A);
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
