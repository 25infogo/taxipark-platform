// SuperTaxi: режим приёма заказов «Всем сразу» (ALL). Запуск: npm run e2e:broadcast.
// Проверяет: заказ от оператора мгновенно приходит всем свободным водителям на линии (в том числе дальше обычных
// радиусов поиска); первый принявший получает заказ, у остальных предложение снимается; водитель, вышедший на линию
// во время поиска, тоже получает предложение; эфир в этом режиме не используется; режим «Авто» не изменился.
import { io, Socket } from 'socket.io-client';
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

interface D { name: string; token: string; id: string; s: Socket; offers: any[]; cancelled: any[] }

async function main() {
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  const before = await call('GET', '/admin/settings', undefined, A);
  const modeBefore = (await call('GET', '/admin/dispatch-mode', undefined, A)).mode;
  await call('PUT', '/admin/settings', { requireTaxiLicense: false, requireDocs: false, surgeEnabled: false, minDriverBalance: 0,
    noDriversAutoCancelSec: 0, broadcastRadiusM: 0, driversPerRound: 1 }, A);
  // отдельный класс машин, чтобы чужие водители на линии не мешали подсчёту
  const tariffs = await call('GET', '/admin/tariffs', undefined, A);
  const tariff = tariffs.find((t: any) => t.active !== false) ?? tariffs[0];
  const online0 = await call('GET', '/admin/drivers/online', undefined, A);
  for (const d of online0.filter((x: any) => x.classes?.includes(tariff.carClass) && !x.busy)) {
    // свободные водители этого класса из прошлых тестов уводятся с линии
    await call('POST', `/admin/drivers/${d.driverId}/offline`, {}, A).catch(() => null);
  }

  const mk = async (name: string, lat: number, lng: number, online = true): Promise<D> => {
    let r = await login(`+99894${rnd().slice(0, 7)}`, 'DRIVER');
    r = await call('POST', '/driver/register', { name, licenseNumber: `BC${rnd().slice(0, 7)}`,
      car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 B ${rnd().slice(0, 3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022 } }, r.accessToken);
    const token = r.accessToken;
    const id = (await call('GET', '/me', undefined, token)).driver.id;
    await call('PATCH', `/admin/drivers/${id}`, { status: 'APPROVED', classes: [tariff.carClass] }, A);
    const s = io(API, { auth: { token }, transports: ['websocket'] });
    const d: D = { name, token, id, s, offers: [], cancelled: [] };
    s.on('offer:new', (x) => d.offers.push({ ...x, at: Date.now() }));
    s.on('offer:cancelled', (x) => d.cancelled.push(x));
    await sleep(300);
    if (online) await goOnline(d, lat, lng);
    return d;
  };
  const goOnline = async (d: D, lat: number, lng: number) => {
    await call('POST', '/driver/online', {}, d.token);
    d.s.emit('driver:location', { lat, lng, heading: 0, accuracy: 10 });
    await sleep(400);
  };

  await call('PUT', '/admin/dispatch-mode', { mode: 'ALL' }, A);
  ok((await call('GET', '/admin/dispatch-mode', undefined, A)).mode === 'ALL', 'оператор включил режим «Всем сразу»');

  console.log('\n1. Заказ от оператора приходит всем на линии сразу');
  const near1 = await mk('Ближний Один', 39.7760, 64.4300);
  const near2 = await mk('Ближний Два', 39.7800, 64.4200);
  const far = await mk('Дальний', 39.9500, 64.4300); // ~20 км — дальше обычных радиусов поиска (до 8 км)
  const air = await call('GET', '/driver/air', undefined, near1.token).catch(() => ({ orders: [] }));
  ok(!air.orders?.length, 'эфир в этом режиме пуст — заказы приходят предложением');
  const t0 = Date.now();
  const order = await call('POST', '/admin/orders', { phone: `+99890${rnd().slice(0, 7)}`, name: 'Тест Всем', from: FROM, to: TO,
    tariffId: tariff.id, paymentMethod: 'CASH' }, A);
  for (let i = 0; i < 40 && ![near1, near2, far].every((d) => d.offers.some((o) => o.order.id === order.id)); i++) await sleep(100);
  const got = [near1, near2, far].filter((d) => d.offers.some((o) => o.order.id === order.id));
  ok(got.length === 3, `предложение получили все 3 водителя на линии (${got.map((d) => d.name).join(', ')})`);
  const lag = Math.max(...got.map((d) => d.offers.find((o) => o.order.id === order.id).at - t0));
  ok(lag < 2000, `пришло мгновенно: самое позднее через ${lag} мс после создания`);
  ok(far.offers.some((o) => o.order.id === order.id), 'дальний водитель (≈20 км) тоже получил заказ');

  console.log('\n2. Первый принявший получает заказ, у остальных он исчезает');
  const v = await call('POST', `/driver/orders/${order.id}/accept`, {}, near2.token);
  ok(v.status === 'ASSIGNED' && v.driver?.id === near2.id, 'заказ назначен водителю, который принял первым');
  await sleep(500);
  ok([near1, far].every((d) => d.cancelled.some((c) => c.orderId === order.id && c.reason === 'taken')),
    'у остальных водителей предложение снято («заказ взят»)');
  let late: any = null;
  try { await call('POST', `/driver/orders/${order.id}/accept`, {}, near1.token); } catch (e: any) { late = e; }
  ok(late && late.status >= 400, 'второй водитель, нажавший «Принять» позже, получает отказ');

  console.log('\n3. Водитель, вышедший на линию во время поиска, тоже получает заказ');
  const order2 = await call('POST', '/admin/orders', { phone: `+99890${rnd().slice(0, 7)}`, name: 'Тест Поздний', from: FROM, to: TO,
    tariffId: tariff.id, paymentMethod: 'CASH' }, A);
  for (let i = 0; i < 30 && !near1.offers.some((o) => o.order.id === order2.id); i++) await sleep(100);
  ok(near1.offers.some((o) => o.order.id === order2.id) && far.offers.some((o) => o.order.id === order2.id), 'свободные водители получили второй заказ');
  ok(!near2.offers.some((o) => o.order.id === order2.id), 'занятый водитель второй заказ не получил');
  const newbie = await mk('Новичок', 39.7750, 64.4290, false);
  await goOnline(newbie, 39.7750, 64.4290);
  for (let i = 0; i < 60 && !newbie.offers.some((o) => o.order.id === order2.id); i++) await sleep(100);
  ok(newbie.offers.some((o) => o.order.id === order2.id), 'вышедший на линию позже получил предложение за несколько секунд');
  await call('POST', `/driver/orders/${order2.id}/decline`, {}, far.token).catch(() => call('POST', `/driver/orders/${order2.id}/reject`, {}, far.token));
  await sleep(2500);
  ok(far.offers.filter((o) => o.order.id === order2.id).length === 1, 'отказавшемуся водителю тот же заказ повторно не приходит');
  ok(near1.cancelled.every((c) => c.orderId !== order2.id), 'отказ одного не снимает предложение у остальных');
  await call('POST', `/admin/orders/${order2.id}/cancel`, { reason: 'тест' }, A);
  await sleep(500);
  ok([near1, newbie].every((d) => d.cancelled.some((c) => c.orderId === order2.id)), 'отмена заказа оператором снимает предложение у всех');

  console.log('\n4. Режим «Авто-распределение» работает как раньше');
  await call('PUT', '/admin/dispatch-mode', { mode: 'AUTO' }, A);
  const order3 = await call('POST', '/admin/orders', { phone: `+99890${rnd().slice(0, 7)}`, name: 'Тест Авто', from: FROM, to: TO,
    tariffId: tariff.id, paymentMethod: 'CASH' }, A);
  await sleep(1500);
  const got3 = [near1, far, newbie].filter((d) => d.offers.some((o) => o.order.id === order3.id));
  ok(got3.length === 1 && got3[0] !== far, `в режиме «Авто» предложение получил один ближайший водитель (${got3.map((d) => d.name)})`);
  await call('POST', `/admin/orders/${order3.id}/cancel`, { reason: 'тест' }, A);
  await call('POST', `/admin/orders/${order.id}/cancel`, { reason: 'тест' }, A).catch(() => null);

  for (const d of [near1, near2, far, newbie]) { await call('POST', '/driver/offline', {}, d.token).catch(() => null); d.s.close(); }
  await call('PUT', '/admin/dispatch-mode', { mode: modeBefore }, A);
  await call('PUT', '/admin/settings', { requireTaxiLicense: before.requireTaxiLicense, requireDocs: before.requireDocs,
    surgeEnabled: before.surgeEnabled, minDriverBalance: before.minDriverBalance, noDriversAutoCancelSec: before.noDriversAutoCancelSec,
    broadcastRadiusM: before.broadcastRadiusM ?? 0, driversPerRound: before.driversPerRound }, A);
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
