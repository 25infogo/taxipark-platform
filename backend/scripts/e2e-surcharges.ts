// SuperTaxi 001, фаза «Доплаты» (FR-030–FR-032). Запуск: npm run e2e:surcharges (SMS_PROVIDER=console).
// Проверяет: сумма — только из тарифа; доплата только в статусах «На месте»/«В пути»; повтор → SURCHARGE_EXISTS;
// снятие водителем до завершения; клиент сразу получает новую цену (сокет); итог и комиссия с доплатой;
// снятие оператором после завершения с причиной — пересчёт итога и сторно комиссии.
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

async function main() {
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  const before = await call('GET', '/admin/settings', undefined, A);
  await call('PUT', '/admin/settings', { smsProvider: 'console', requireTaxiLicense: false, requireDocs: false, surgeEnabled: false }, A);
  const tariffs = await call('GET', '/admin/tariffs', undefined, A);
  const eco = tariffs.find((t: any) => t.carClass === 'ECONOMY');
  const st = await call('GET', '/admin/surcharge-types', undefined, A);
  const luggage = st.types.find((t: any) => t.code === 'luggage');

  console.log('\n1. Настройка: сумма «Багажа» в тарифе');
  ok(luggage && luggage.nameUz === 'Yuk', 'вид доплаты «Багаж» / «Yuk» есть после начальной настройки');
  await call('POST', '/admin/surcharge-amounts', { tariffId: eco.id, surchargeTypeId: luggage.id, amount: 5000 }, A);
  ok(true, 'администратор задал сумму 5 000 сум для тарифа Эконом');

  console.log('\n2. Поездка и доплата');
  const client = await login(`+99891${rnd().slice(0, 7)}`, 'CLIENT');
  let driver = await login(`+99893${rnd().slice(0, 7)}`, 'DRIVER');
  driver = await call('POST', '/driver/register', { name: 'Тест Багаж', licenseNumber: `LG${rnd().slice(0, 7)}`,
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 L ${rnd().slice(0, 3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022 } }, driver.accessToken);
  const driverId = (await call('GET', '/me', undefined, driver.accessToken)).driver.id;
  await call('PATCH', `/admin/drivers/${driverId}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);
  await call('POST', `/admin/drivers/${driverId}/balance`, { amount: 100000, type: 'TOPUP' }, A);
  const ds = io(API, { auth: { token: driver.accessToken }, transports: ['websocket'] });
  const cs = io(API, { auth: { token: client.accessToken }, transports: ['websocket'] });
  const offers: any[] = [], priceEvents: any[] = [];
  ds.on('offer:new', (d) => offers.push(d)); cs.on('order:price_changed', (d) => priceEvents.push(d));
  await sleep(400);
  await call('POST', '/driver/online', {}, driver.accessToken);
  ds.emit('driver:location', { lat: FROM.lat + 0.002, lng: FROM.lng, heading: 0, accuracy: 10 });
  await sleep(400);
  const order = await call('POST', '/orders', { from: FROM, to: TO, tariffId: eco.id, paymentMethod: 'CASH' }, client.accessToken);
  for (let i = 0; i < 100 && !offers.some((o) => o.order.id === order.id); i++) await sleep(100);
  await call('POST', `/driver/orders/${order.id}/accept`, {}, driver.accessToken);
  const early = await fail(call('POST', `/driver/orders/${order.id}/surcharges`, { type: 'luggage' }, driver.accessToken));
  ok(early.status === 400, 'до «На месте» доплату отметить нельзя');
  ds.emit('driver:location', { lat: FROM.lat + 0.0005, lng: FROM.lng, heading: 0 });
  await sleep(400);
  await call('POST', `/driver/orders/${order.id}/arrived`, {}, driver.accessToken);
  const list = await call('GET', `/driver/orders/${order.id}/surcharges`, undefined, driver.accessToken);
  ok(list.types.some((t: any) => t.code === 'luggage' && t.amount === 5000 && !t.added), 'водитель видит кнопку «Багаж» с суммой из тарифа');
  const add = await call('POST', `/driver/orders/${order.id}/surcharges`, { type: 'luggage', amount: 1 }, driver.accessToken);
  ok(add.amount === 5000 && add.priceNow === order.estimatedPrice + 5000, `«Багаж» добавлен: +${add.amount} (сумма не из запроса, а из тарифа), цена ${add.priceNow}`);
  for (let i = 0; i < 30 && !priceEvents.length; i++) await sleep(100);
  ok(priceEvents[0]?.reason === 'surcharge_added' && priceEvents[0]?.surcharge?.amount === 5000 && priceEvents[0]?.priceNow === add.priceNow,
    'клиент сразу получил новую цену и сумму доплаты (без подтверждения)');
  const dup = await fail(call('POST', `/driver/orders/${order.id}/surcharges`, { type: 'luggage' }, driver.accessToken));
  ok(dup.status === 409 && dup.json?.code === 'SURCHARGE_EXISTS', 'повторный «Багаж» → 409 SURCHARGE_EXISTS');
  await call('DELETE', `/driver/orders/${order.id}/surcharges/${add.surchargeId}`, undefined, driver.accessToken);
  for (let i = 0; i < 30 && priceEvents.length < 2; i++) await sleep(100);
  ok(priceEvents[1]?.reason === 'surcharge_removed' && priceEvents[1]?.priceNow === order.estimatedPrice, 'водитель снял доплату — клиент снова видит прежнюю цену');
  const add2 = await call('POST', `/driver/orders/${order.id}/surcharges`, { type: 'luggage' }, driver.accessToken);
  await call('POST', `/driver/orders/${order.id}/start`, {}, driver.accessToken);
  const done = await call('POST', `/driver/orders/${order.id}/complete`, {}, driver.accessToken);
  ok(done.finalPrice === order.estimatedPrice + 5000 && done.surcharges?.length === 1, `итог ${done.finalPrice} включает доплату 5 000`);
  ok(done.commission === Math.round(done.finalPrice * eco.commissionPercent / 100), `комиссия ${done.commission} — от итога вместе с доплатой`);
  const late = await fail(call('DELETE', `/driver/orders/${order.id}/surcharges/${add2.surchargeId}`, undefined, driver.accessToken));
  ok(late.status === 400, 'после завершения водитель снять доплату не может');

  console.log('\n3. Снятие оператором после завершения');
  const noReason = await fail(call('DELETE', `/admin/orders/${order.id}/surcharges/${add2.surchargeId}`, {}, A));
  ok(noReason.status === 400, 'без причины оператор снять доплату не может');
  const bal0 = (await call('GET', `/admin/drivers/${driverId}/balance-check`, undefined, A)).balance;
  const r = await call('DELETE', `/admin/orders/${order.id}/surcharges/${add2.surchargeId}`, { reason: 'Клиент без багажа, жалоба' }, A);
  const newCommission = Math.round(order.estimatedPrice * eco.commissionPercent / 100);
  ok(r.order.finalPrice === order.estimatedPrice && r.order.commission === newCommission, `итог пересчитан: ${r.order.finalPrice}, комиссия ${r.order.commission}`);
  const bc = await call('GET', `/admin/drivers/${driverId}/balance-check`, undefined, A);
  ok(bc.balance === bal0 + (done.commission - newCommission) && bc.ok, `водителю возвращена разница комиссии (+${done.commission - newCommission}), баланс сходится с операциями`);
  const audit = await call('GET', `/admin/audit?entity=orders&entityId=${order.id}`, undefined, A);
  ok(audit.some((a: any) => /surcharges/.test(a.action) && a.reason === 'Клиент без багажа, жалоба'), 'снятие доплаты — в журнале аудита с причиной');

  ds.close(); cs.close();
  await call('POST', '/driver/offline', {}, driver.accessToken).catch(() => null);
  await call('PUT', '/admin/settings', { requireTaxiLicense: before.requireTaxiLicense, requireDocs: before.requireDocs, surgeEnabled: before.surgeEnabled }, A);
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
