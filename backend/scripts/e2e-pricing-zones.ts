// SuperTaxi 001, фаза «Цена и зоны» (FR-010, FR-022, FR-028, FR-029).
// Запуск: npm run e2e:pricing-zones — сервер с OSRM_API_BASE=http://localhost:3997/osrm (тест поднимает мок OSRM на 3997:
// маршрут — прямая между точками, поэтому ожидаемые цены считаются точно).
// Проверяет: фиксированная цена внутри зоны при любой длине; доплата за км вне зоны (в т.ч. многократное пересечение);
// тариф «Вне ценовых зон»; NO_TARIFF; OUT_OF_SERVICE_ZONE; расстояние от клиента игнорируется; округление до 500;
// версия тарифа на момент заказа; покрытие зоны обслуживания; предпросмотр цены.
import http from 'http';
import { io } from 'socket.io-client';
import 'dotenv/config';
import { lengthOutsidePolygon, lineLength } from '../src/common/geo';

const API = process.env.API_URL ?? 'http://localhost:3000';
const ADMIN = { phone: process.env.ADMIN_PHONE ?? '+998900000000', password: process.env.ADMIN_PASSWORD ?? 'admin12345' };
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = () => String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
const r500 = (v: number) => Math.ceil(v / 500) * 500;
const km01 = (m: number) => Math.ceil(m / 100) / 10;

// ---- мок OSRM: маршрут по прямой между точками запроса
const mock = http.createServer((req, res) => {
  const u = new URL(req.url!, 'http://x');
  const m = u.pathname.match(/\/osrm\/route\/v1\/driving\/(.+)$/);
  if (!m) { res.statusCode = 404; return res.end('{}'); }
  const coords = decodeURIComponent(m[1]).split(';').map((c) => c.split(',').map(Number));
  const line = coords.map(([lng, lat]) => ({ lat, lng }));
  const distance = lineLength(line);
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ code: 'Ok', routes: [{ distance, duration: distance / 8, geometry: { coordinates: coords } }] }));
});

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

// Ценовая зона «центр Бухары» (квадрат ~3,3 × 3,4 км) и зона обслуживания вокруг
const ZONE: [number, number][] = [[39.76, 64.40], [39.76, 64.44], [39.79, 64.44], [39.79, 64.40]];
const SERVICE: [number, number][] = [[39.70, 64.33], [39.70, 64.53], [39.84, 64.53], [39.84, 64.33]];
const P = (lat: number, lng: number, address = 'точка') => ({ address, lat, lng });
const IN_A = P(39.775, 64.405), IN_B = P(39.780, 64.435), IN_C = P(39.765, 64.410);
const OUT_E = P(39.775, 64.47); // восточнее зоны на ~2,6 км

async function main() {
  await new Promise<void>((r) => mock.listen(3997, r));
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  const before = await call('GET', '/admin/settings', undefined, A); // вернуть в конце
  await call('PUT', '/admin/settings', { smsProvider: 'console', pricingMode: 'ZONE', priceRoundTo: 500, zoneSurge: false, surgeEnabled: false }, A);
  const classes = await call('GET', '/admin/tariffs', undefined, A);
  const eco = classes.find((t: any) => t.carClass === 'ECONOMY');
  const comfort = classes.find((t: any) => t.carClass === 'COMFORT');

  console.log('\n1. Настройка: ценовая зона, тарифы, зона обслуживания');
  // старые тестовые зоны выключаем, чтобы они не перекрывали новую
  for (const z of await call('GET', '/admin/pricing-zones', undefined, A)) if (z.nameRu.startsWith('e2e')) await call('DELETE', `/admin/pricing-zones/${z.id}`, undefined, A);
  for (const z of await call('GET', '/admin/service-zones', undefined, A)) if (z.name.startsWith('e2e')) await call('DELETE', `/admin/service-zones/${z.id}`, undefined, A);
  const bad = await fail(call('POST', '/admin/pricing-zones', { nameRu: 'e2e bad', nameUz: 'e2e bad', polygon: [[39.76, 64.40], [39.79, 64.44], [39.76, 64.44], [39.79, 64.40]] }, A));
  ok(bad.status === 400, 'полигон с самопересечением отклонён');
  const zone = await call('POST', '/admin/pricing-zones', { nameRu: `e2e Центр ${rnd().slice(0, 4)}`, nameUz: 'e2e Markaz', polygon: ZONE, priority: 1 }, A);
  await call('POST', '/admin/zone-tariffs', { pricingZoneId: zone.id, carClass: 'ECONOMY', zoneFare: 15000, outsidePerKm: 2000, nightCoef: 1 }, A);
  await call('POST', '/admin/zone-tariffs', { pricingZoneId: null, carClass: 'ECONOMY', zoneFare: 8000, outsidePerKm: 2500, nightCoef: 1 }, A);
  const svc = await call('POST', '/admin/service-zones', { name: `e2e Бухара ${rnd().slice(0, 4)}`, polygon: SERVICE }, A);
  ok(zone.id && svc.id, 'зона «Центр», тариф Эконом 15 000 + 2 000/км вне зоны, «Вне ценовых зон» 8 000 + 2 500/км, зона обслуживания');

  const client = await login(`+99891${rnd().slice(0, 7)}`, 'CLIENT');
  const est = async (from: any, to: any, extra: any = {}) => call('POST', '/orders/estimate', { from, to, ...extra }, client.accessToken);
  const ecoOf = (e: any) => e.tariffs.find((t: any) => t.carClass === 'ECONOMY');

  console.log('\n2. Цена внутри зоны (FR-028)');
  const e1 = await est(IN_A, P(39.776, 64.407));
  const e2 = await est(IN_A, IN_B);
  ok(ecoOf(e1).price === 15000 && ecoOf(e2).price === 15000, `короткая и длинная поездка в зоне — одна цена: ${ecoOf(e1).price} / ${ecoOf(e2).price}`);
  ok(e2.pricingMode === 'ZONE' && e2.pricingZone?.id === zone.id && ecoOf(e2).breakdown?.outsideKm === 0, 'ответ содержит режим, зону и разбивку');
  ok(!e2.tariffs.some((t: any) => t.carClass === 'COMFORT'), 'класс без тарифа зоны не предлагается');

  console.log('\n3. Выезд за границу (FR-029)');
  const outM = lengthOutsidePolygon([IN_A, OUT_E], ZONE);
  const e3 = await est(IN_A, OUT_E);
  const exp3 = r500(15000 + Math.round(km01(outM) * 2000));
  ok(ecoOf(e3).price === exp3 && ecoOf(e3).breakdown.outsideKm === km01(outM),
    `вне зоны ${km01(outM)} км: ${ecoOf(e3).price} = зона 15 000 + ${km01(outM)} × 2 000, округление до 500`);
  const line4 = [IN_A, OUT_E, IN_C];
  const out4 = lengthOutsidePolygon(line4, ZONE);
  const e4 = await est(IN_A, IN_C, { stops: [OUT_E] });
  ok(ecoOf(e4).price === r500(15000 + Math.round(km01(out4) * 2000)), `двойное пересечение границы: ${km01(out4)} км вне зоны → ${ecoOf(e4).price}`);
  const e5 = await est(IN_A, OUT_E, { distanceM: 1, durationS: 1 });
  ok(ecoOf(e5).price === ecoOf(e3).price && e5.distanceM === e3.distanceM, 'расстояние от приложения игнорируется — маршрут считает сервер (Принцип III)');

  console.log('\n4. «Вне ценовых зон», нет тарифа, вне зоны обслуживания');
  const FROM_OUT = P(39.73, 64.48);
  const total6 = lineLength([FROM_OUT, OUT_E]);
  const e6 = await est(FROM_OUT, OUT_E);
  ok(ecoOf(e6).price === r500(8000 + Math.round(km01(total6) * 2500)) && e6.pricingZone === null,
    `подача вне ценовых зон: 8 000 + ${km01(total6)} км × 2 500 = ${ecoOf(e6).price}`);
  const nt = await fail(call('POST', '/orders', { from: IN_A, to: IN_B, tariffId: comfort.id, paymentMethod: 'CASH' }, client.accessToken));
  ok(nt.status === 422 && nt.json?.code === 'NO_TARIFF', 'заказ класса без тарифа зоны → 422 NO_TARIFF');
  const oz = await fail(est(P(41.31, 69.28), P(41.32, 69.29)));
  ok(oz.status === 422 && oz.json?.code === 'OUT_OF_SERVICE_ZONE', 'подача вне зоны обслуживания → 422 OUT_OF_SERVICE_ZONE');

  console.log('\n5. Покрытие и предпросмотр (панель)');
  const cov = await call('GET', '/admin/pricing-zones/coverage', undefined, A);
  ok(cov.uncoveredPercent > 0 && !cov.missingFallback.includes('ECONOMY') && cov.missingFallback.includes('COMFORT') && cov.ok === false,
    `покрытие: ${cov.uncoveredPercent}% зоны обслуживания вне ценовых зон; без тарифа «Вне ценовых зон»: ${cov.missingFallback.join(', ')}`);
  const pv = await call('POST', '/admin/pricing-zones/preview', { points: [IN_A, OUT_E], carClass: 'ECONOMY' }, A);
  ok(pv.quote?.price === exp3, 'предпросмотр цены в панели совпадает с ценой для клиента');

  console.log('\n6. Тариф на момент заказа и итог поездки');
  let driver = await login(`+99893${rnd().slice(0, 7)}`, 'DRIVER');
  driver = await call('POST', '/driver/register', { name: 'Тест Зоны', licenseNumber: `AZ${rnd().slice(0, 7)}`,
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 Z ${rnd().slice(0, 3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2021 } }, driver.accessToken);
  const driverId = (await call('GET', '/me', undefined, driver.accessToken)).driver.id;
  await call('PUT', '/admin/settings', { requireTaxiLicense: false, requireDocs: false }, A);
  await call('PATCH', `/admin/drivers/${driverId}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);
  await call('POST', `/admin/drivers/${driverId}/balance`, { amount: 100000, type: 'TOPUP' }, A);
  const ds = io(API, { auth: { token: driver.accessToken }, transports: ['websocket'] });
  const offers: any[] = []; ds.on('offer:new', (d) => offers.push(d));
  await sleep(400);
  await call('POST', '/driver/online', {}, driver.accessToken);
  ds.emit('driver:location', { lat: IN_A.lat + 0.002, lng: IN_A.lng, heading: 0, accuracy: 10 });
  await sleep(400);
  const order = await call('POST', '/orders', { from: IN_A, to: OUT_E, tariffId: eco.id, paymentMethod: 'CASH' }, client.accessToken);
  ok(order.estimatedPrice === exp3 && order.pricingMode === 'ZONE' && order.zoneTariffId, `заказ создан по цене ${order.estimatedPrice}, тариф зоны зафиксирован`);
  await call('POST', '/admin/zone-tariffs', { pricingZoneId: zone.id, carClass: 'ECONOMY', zoneFare: 20000, outsidePerKm: 2000, nightCoef: 1 }, A);
  const e7 = await est(IN_A, IN_B);
  ok(ecoOf(e7).price === 20000, 'новая версия тарифа сразу действует для новых оценок (без обновления приложений)');
  for (let i = 0; i < 100 && !offers.some((o) => o.order.id === order.id); i++) await sleep(100);
  await call('POST', `/driver/orders/${order.id}/accept`, {}, driver.accessToken);
  ds.emit('driver:location', { lat: IN_A.lat + 0.0005, lng: IN_A.lng, heading: 0 });
  await sleep(400);
  await call('POST', `/driver/orders/${order.id}/arrived`, {}, driver.accessToken);
  await call('POST', `/driver/orders/${order.id}/start`, {}, driver.accessToken);
  const done = await call('POST', `/driver/orders/${order.id}/complete`, {}, driver.accessToken);
  ok(done.finalPrice === exp3 && done.priceBreakdown?.zoneFare === 15000,
    `итог ${done.finalPrice}: по версии тарифа на момент заказа (15 000), трек неполный — км вне зоны из оценки`);
  ok(done.commission === Math.round(done.finalPrice * (eco.commissionPercent) / 100), 'комиссия — процент от итоговой цены');
  ds.close();
  await call('POST', '/driver/offline', {}, driver.accessToken).catch(() => null);

  // возврат настроек, чтобы остальные e2e работали в режиме v2
  await call('DELETE', `/admin/pricing-zones/${zone.id}`, undefined, A);
  await call('DELETE', `/admin/service-zones/${svc.id}`, undefined, A);
  await call('PUT', '/admin/settings', { pricingMode: before.pricingMode, priceRoundTo: before.priceRoundTo, zoneSurge: before.zoneSurge,
    surgeEnabled: before.surgeEnabled, requireTaxiLicense: before.requireTaxiLicense, requireDocs: before.requireDocs }, A);
  mock.close();
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); mock.close(); process.exit(1); });
