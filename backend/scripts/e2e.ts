// Сквозной сценарий полного цикла заказа через реальное API и Socket.IO.
// Запуск: npx ts-node scripts/e2e.ts   (сервер должен работать на API_URL, SMS_PROVIDER=console)
import { io, Socket } from 'socket.io-client';
import { createHash } from 'crypto';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
let failures = 0;
const ok = (cond: any, msg: string) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = () => String(Math.floor(Math.random() * 1e9)).padStart(9, '0');

async function call(method: string, path: string, body?: any, token?: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${API}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} → ${res.status}: ${text}`), { status: res.status, json });
  return json;
}


/** Лицензия на такси: водитель загружает фото с номером и сроком, оператор подтверждает. */
async function grantLicense(driverToken: string, driverId: string, adminToken: string, number: string) {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'license.png');
  form.append('number', number);
  form.append('expiresAt', new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10));
  const r = await fetch(`${API}/api/driver/taxi-license`, { method: 'POST', headers: { Authorization: `Bearer ${driverToken}` }, body: form });
  if (!r.ok) throw new Error(`taxi-license: ${await r.text()}`);
  await call('POST', `/admin/drivers/${driverId}/taxi-license`, { status: 'APPROVED' }, adminToken);
}

async function login(phone: string, app: 'CLIENT' | 'DRIVER') {
  const r = await call('POST', '/auth/otp/request', { phone });
  return call('POST', '/auth/otp/verify', { phone, code: r.devCode, app });
}

function socket(token: string) {
  const s = io(API, { auth: { token }, transports: ['websocket'] });
  const events: Record<string, any[]> = {};
  s.onAny((ev, data) => { (events[ev] ??= []).push(data); });
  return { s, events, wait: async (ev: string, pred: (d: any) => boolean = () => true, ms = 20000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const hit = (events[ev] ?? []).find(pred);
      if (hit) return hit;
      await sleep(100);
    }
    throw new Error(`Нет события ${ev}`);
  } };
}

// Бухара: от Ляби-хауза в сторону вокзала
const FROM = { address: 'Ляби-хауз', lat: 39.7747, lng: 64.4286 };
const TO = { address: 'ул. Мустакиллик, 50', lat: 39.7600, lng: 64.4550 };

async function main() {
  console.log('\n1. Авторизация');
  const admin = await call('POST', '/auth/login', { phone: '+998900000000', password: 'admin12345' });
  // тест рассчитан на стандартный допуск: лицензия обязательна (другие тесты могли её выключить)
  await call('PUT', '/admin/settings', { requireTaxiLicense: true, requireDocs: false }, admin.accessToken);
  ok(admin.accessToken && admin.role === 'ADMIN', 'админ вошёл по паролю');
  const client = await login(`+99891${rnd().slice(0, 7)}`, 'CLIENT');
  ok(client.isNew, 'новый клиент зарегистрирован по SMS-коду');
  const driverPhone = `+99893${rnd().slice(0, 7)}`;
  let driver = await login(driverPhone, 'DRIVER');
  try { await call('POST', '/auth/otp/request', { phone: driverPhone }); ok(false, 'анти-спам OTP'); }
  catch (e: any) { ok(e.status === 429, 'повторный запрос кода в течение минуты блокируется (429)'); }

  console.log('\n2. Анкета водителя и допуск');
  try { await call('POST', '/driver/online', {}, driver.accessToken); ok(false, 'онлайн без анкеты'); }
  catch (e: any) { ok(e.status === 403, 'без анкеты выйти на линию нельзя'); }
  driver = await call('POST', '/driver/register', {
    name: 'Алишер Каримов', licenseNumber: 'AA1234567',
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 A ${rnd().slice(0, 3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2021 },
  }, driver.accessToken);
  const me = await call('GET', '/me', undefined, driver.accessToken);
  ok(me.driver?.status === 'PENDING', 'анкета подана, статус PENDING');
  const driverId = me.driver.id;
  try { await call('POST', '/driver/online', {}, driver.accessToken); ok(false, 'онлайн в PENDING'); }
  catch (e: any) { ok(e.status === 403, 'до одобрения выйти на линию нельзя'); }
  await call('PATCH', `/admin/drivers/${driverId}`, { status: 'APPROVED', classes: ['ECONOMY', 'COMFORT'] }, admin.accessToken);
  const top = await call('POST', `/admin/drivers/${driverId}/balance`, { amount: 50000, type: 'TOPUP', comment: 'касса' }, admin.accessToken);
  ok(top.balance === 50000, 'админ одобрил водителя, назначил классы и пополнил баланс на 50 000');
  try { await call('POST', '/driver/online', {}, driver.accessToken); ok(false, 'онлайн без лицензии'); }
  catch (e: any) { ok(e.status === 403 && /лицензи/i.test(e.message), 'без лицензии на такси выйти на линию нельзя'); }
  await grantLicense(driver.accessToken, driverId, admin.accessToken, `TX-${rnd()}`);
  ok(true, 'водитель загрузил лицензию, оператор подтвердил');

  console.log('\n3. Водитель выходит на линию');
  const ds = socket(driver.accessToken);
  const cs = socket(client.accessToken);
  const as = socket(admin.accessToken);
  await sleep(500);
  await call('POST', '/driver/online', {}, driver.accessToken);
  // водитель в 700 м от клиента
  ds.s.emit('driver:location', { lat: 39.7790, lng: 64.4340, heading: 180, accuracy: 10 });
  await sleep(400);
  const online = await call('GET', '/admin/drivers/online', undefined, admin.accessToken);
  ok(online.some((d: any) => d.driverId === driverId && !d.busy), 'водитель виден на карте диспетчера как свободный');
  await as.wait('driver:location', (d) => d.driverId === driverId);
  ok(true, 'админ получает координаты водителя в реальном времени');

  console.log('\n4. Оценка стоимости');
  const est = await call('POST', '/orders/estimate', { from: FROM, to: TO, promoCode: 'WELCOME' }, client.accessToken);
  const eco = est.tariffs.find((t: any) => t.carClass === 'ECONOMY');
  ok(est.distanceM > 2000 && eco.price >= 9000, `маршрут ${est.distanceM} м, Эконом ${eco.price} сум, surge ${est.surge}`);
  ok(eco.discount > 0 && eco.etaMin, `промокод WELCOME: скидка ${eco.discount}, подача ~${eco.etaMin} мин`);

  console.log('\n5. Заказ и поиск водителя');
  const order = await call('POST', '/orders', {
    from: FROM, to: TO, tariffId: eco.tariffId, paymentMethod: 'PAYME', promoCode: 'WELCOME', comment: 'У входа', entrance: '2',
  }, client.accessToken);
  ok(order.status === 'SEARCHING', `заказ №${order.number} создан, идёт поиск`);
  try { await call('POST', '/orders', { from: FROM, to: TO, tariffId: eco.tariffId, paymentMethod: 'CASH' }, client.accessToken); ok(false, ''); }
  catch (e: any) { ok(e.status === 409, 'второй активный заказ создать нельзя'); }
  const offer = await ds.wait('offer:new', (d) => d.order.id === order.id);
  ok(offer.order.price === order.estimatedPrice && offer.order.pickupDistanceM > 0,
    `водитель получил предложение: ${offer.order.price} сум, до клиента ${offer.order.pickupDistanceM} м, таймер ${offer.timeoutSec} с`);
  ok(!('phone' in offer.order), 'телефон клиента в предложении скрыт');

  const assigned = await call('POST', `/driver/orders/${order.id}/accept`, {}, driver.accessToken);
  ok(assigned.status === 'ASSIGNED', 'водитель принял заказ');
  const upd = await cs.wait('order:update', (d) => d.id === order.id && d.status === 'ASSIGNED');
  ok(upd.driver?.car?.brand === 'Chevrolet', `клиент получил по сокету машину: ${upd.driver.car.color} ${upd.driver.car.brand} ${upd.driver.car.plate}`);

  console.log('\n6. Подача, ожидание, поездка');
  try { await call('POST', `/driver/orders/${order.id}/arrived`, {}, driver.accessToken); ok(false, ''); }
  catch (e: any) { ok(e.status === 400, 'отметка «на месте» издалека отклоняется (геопроверка)'); }
  ds.s.emit('driver:location', { lat: FROM.lat + 0.0005, lng: FROM.lng, heading: 180 });
  await cs.wait('driver:location', (d) => d.driverId === driverId);
  ok(true, 'клиент видит движение машины');
  await sleep(300);
  await call('POST', `/driver/orders/${order.id}/arrived`, {}, driver.accessToken);
  await cs.wait('order:update', (d) => d.id === order.id && d.status === 'ARRIVED');
  ok(true, 'водитель на месте — клиент уведомлён');

  await call('POST', `/orders/${order.id}/messages`, { text: 'Выхожу через минуту' }, client.accessToken);
  const msg = await ds.wait('chat:message', (m) => m.orderId === order.id);
  ok(msg.text === 'Выхожу через минуту', 'чат: водитель получил сообщение клиента');

  await call('POST', `/driver/orders/${order.id}/start`, {}, driver.accessToken);
  // едем по прямой из A в B за 12 точек; интервалы времени реалистичные
  for (let i = 1; i <= 12; i++) {
    const lat = FROM.lat + ((TO.lat - FROM.lat) * i) / 12;
    const lng = FROM.lng + ((TO.lng - FROM.lng) * i) / 12;
    ds.s.emit('driver:location', { lat, lng, heading: 135, accuracy: 8 });
    await sleep(250);
  }
  // промежуток по времени слишком мал для реальной скорости — фильтр «телепортов» отбросит часть точек.
  // Это ожидаемо: важно, что сервер не завысит пробег.
  const done = await call('POST', `/driver/orders/${order.id}/complete`, {}, driver.accessToken);
  ok(done.status === 'COMPLETED', `поездка завершена: итог ${done.finalPrice}, скидка ${done.discount}, к оплате ${done.toPay}, комиссия ${done.commission}`);
  ok(done.finalPrice === order.estimatedPrice, 'фиксированная цена сохранена (отклонения маршрута нет)');
  ok(done.paymentStatus === 'PENDING', 'оплата Payme ожидается');

  console.log('\n7. Оплата через Payme (Merchant API)');
  const paymeAuth = { Authorization: 'Basic ' + Buffer.from(`Paycom:${process.env.PAYME_KEY ?? ''}`).toString('base64') };
  const rpc = (method: string, params: any) => fetch(`${API}/api/payments/payme`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...paymeAuth },
    body: JSON.stringify({ id: 1, method, params }),
  }).then((r) => r.json());
  const amount = done.toPay * 100;
  const bad = await rpc('CheckPerformTransaction', { amount: amount + 100, account: { order_id: order.id } });
  ok(bad.error?.code === -31001, 'Payme: неверная сумма отклоняется (-31001)');
  const chk = await rpc('CheckPerformTransaction', { amount, account: { order_id: order.id } });
  ok(chk.result?.allow, 'Payme: CheckPerformTransaction → allow');
  const pmId = `pm${rnd()}`;
  const cr = await rpc('CreateTransaction', { id: pmId, time: Date.now(), amount, account: { order_id: order.id } });
  ok(cr.result?.state === 1, 'Payme: CreateTransaction → state 1');
  const cr2 = await rpc('CreateTransaction', { id: `pm${rnd()}`, time: Date.now(), amount, account: { order_id: order.id } });
  ok(cr2.error?.code === -31050, 'Payme: вторая транзакция по тому же заказу отклоняется');
  const pf = await rpc('PerformTransaction', { id: pmId });
  ok(pf.result?.state === 2, 'Payme: PerformTransaction → state 2');
  const pf2 = await rpc('PerformTransaction', { id: pmId });
  ok(pf2.result?.state === 2, 'Payme: повторный Perform идемпотентен');
  const unauth = await fetch(`${API}/api/payments/payme`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 1, method: 'CheckTransaction', params: { id: pmId } }) }).then((r) => r.json());
  ok(unauth.error?.code === -32504, 'Payme: запрос без авторизации отклоняется (-32504)');

  console.log('\n8. Взаиморасчёты');
  const tx = await call('GET', '/driver/transactions', undefined, driver.accessToken);
  const byType = Object.fromEntries(tx.map((t: any) => [t.type, t.amount]));
  ok(byType.COMMISSION === -done.commission, `комиссия списана: ${byType.COMMISSION}`);
  ok(byType.COMPENSATION === done.discount, `скидка компенсирована водителю: +${byType.COMPENSATION}`);
  ok(byType.CARD_INCOME === done.toPay, `оплата картой зачислена: +${byType.CARD_INCOME}`);
  const stats = await call('GET', '/driver/stats', undefined, driver.accessToken);
  ok(stats.balance === 50000 - done.commission + done.discount + done.toPay, `баланс водителя ${stats.balance}, за сегодня ${stats.today.orders} заказ, чистыми ${stats.today.net}`);
  const bonus = await call('GET', '/bonus', undefined, client.accessToken);
  ok(bonus.balance === Math.floor(done.toPay * 0.03), `клиенту начислен кэшбэк ${bonus.balance} бонусов`);

  console.log('\n9. Оценки');
  await call('POST', `/orders/${order.id}/rate`, { rating: 4, review: 'Хорошо' }, client.accessToken);
  await call('POST', `/driver/orders/${order.id}/rate`, { rating: 5 }, driver.accessToken);
  const dme = await call('GET', '/me', undefined, driver.accessToken);
  ok(dme.rating === 4, `рейтинг водителя пересчитан: ${dme.rating}`);
  try { await call('POST', `/orders/${order.id}/rate`, { rating: 5 }, client.accessToken); ok(false, ''); }
  catch (e: any) { ok(e.status === 400, 'повторно оценить нельзя'); }

  console.log('\n10. Отказ водителя → заказ уходит в NO_DRIVERS; отмена клиентом');
  await call('PUT', '/admin/settings', { maxSearchSec: 8, noDriversAutoCancelSec: 0 }, admin.accessToken);
  ds.s.emit('driver:location', { lat: 39.7760, lng: 64.4300 }); await sleep(300);
  const o2 = await call('POST', '/orders', { from: FROM, to: TO, tariffId: eco.tariffId, paymentMethod: 'CASH' }, client.accessToken);
  await ds.wait('offer:new', (d) => d.order.id === o2.id);
  await call('POST', `/driver/orders/${o2.id}/decline`, {}, driver.accessToken);
  ok(true, 'водитель отклонил предложение');
  const nd = await cs.wait('order:update', (d) => d.id === o2.id && d.status === 'NO_DRIVERS', 25000);
  ok(nd, 'без других водителей заказ завершился статусом NO_DRIVERS');
  await call('POST', `/admin/orders/${o2.id}/assign`, { driverId }, admin.accessToken);
  await ds.wait('order:update', (d) => d.id === o2.id && d.status === 'ASSIGNED');
  ok(true, 'диспетчер вручную назначил водителя');
  const c2 = await call('POST', `/orders/${o2.id}/cancel`, { reason: 'Передумал' }, client.accessToken);
  ok(c2.status === 'CANCELLED' && !c2.toPay, 'клиент отменил (наличные — без штрафа)');
  await call('PUT', '/admin/settings', { maxSearchSec: 240, noDriversAutoCancelSec: 600 }, admin.accessToken);
  const st = online.length; void st;

  console.log('\n11. Предзаказ');
  const when = new Date(Date.now() + 45 * 60_000).toISOString();
  const pre = await call('POST', '/orders', { from: FROM, to: TO, tariffId: eco.tariffId, paymentMethod: 'CASH', scheduledAt: when }, client.accessToken);
  ok(pre.status === 'SCHEDULED', 'предзаказ создан');
  const list = await call('GET', '/driver/preorders', undefined, driver.accessToken);
  ok(list.some((p: any) => p.id === pre.id), 'водитель видит предзаказ в ленте');
  await call('POST', `/driver/preorders/${pre.id}/take`, {}, driver.accessToken);
  const mine = await call('GET', '/driver/preorders/mine', undefined, driver.accessToken);
  ok(mine.some((p: any) => p.id === pre.id), 'водитель забрал предзаказ себе');
  await call('POST', `/orders/${pre.id}/cancel`, {}, client.accessToken);

  console.log('\n12. Click SHOP API (подпись)');
  const o3 = await call('POST', '/orders', { from: FROM, to: TO, tariffId: eco.tariffId, paymentMethod: 'CLICK' }, client.accessToken);
  await ds.wait('offer:new', (d) => d.order.id === o3.id);
  await call('POST', `/driver/orders/${o3.id}/accept`, {}, driver.accessToken);
  ds.s.emit('driver:location', { lat: FROM.lat, lng: FROM.lng }); await sleep(200);
  await call('POST', `/driver/orders/${o3.id}/arrived`, {}, driver.accessToken);
  await call('POST', `/driver/orders/${o3.id}/start`, {}, driver.accessToken);
  const d3 = await call('POST', `/driver/orders/${o3.id}/complete`, {}, driver.accessToken);
  const link = await call('POST', `/orders/${o3.id}/pay`, { provider: 'CLICK' }, client.accessToken);
  ok(link.url.startsWith('https://my.click.uz/services/pay'), 'клиент получил ссылку на оплату Click');
  const secret = process.env.CLICK_SECRET_KEY ?? '';
  const md5 = (s: string) => createHash('md5').update(s).digest('hex');
  const base = { click_trans_id: rnd(), service_id: process.env.CLICK_SERVICE_ID ?? '', click_paydoc_id: '1',
    merchant_trans_id: o3.id, amount: String(d3.toPay), error: '0', error_note: 'Success', sign_time: '2026-11-05 12:00:00' };
  const form = (b: any) => fetch(`${API}/api/payments/click/${b.action === '0' ? 'prepare' : 'complete'}`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(b),
  }).then((r) => r.json());
  const badSign = await form({ ...base, action: '0', sign_string: 'x' });
  ok(badSign.error === -1, 'Click: неверная подпись отклоняется (-1)');
  const prep = await form({ ...base, action: '0',
    sign_string: md5(`${base.click_trans_id}${base.service_id}${secret}${o3.id}${base.amount}0${base.sign_time}`) });
  ok(prep.error === 0 && prep.merchant_prepare_id, 'Click: prepare успешен');
  const comp = await form({ ...base, action: '1', merchant_prepare_id: prep.merchant_prepare_id,
    sign_string: md5(`${base.click_trans_id}${base.service_id}${secret}${o3.id}${prep.merchant_prepare_id}${base.amount}1${base.sign_time}`) });
  ok(comp.error === 0, 'Click: complete успешен');
  const o3v = await call('GET', `/orders/${o3.id}`, undefined, client.accessToken);
  ok(o3v.paymentStatus === 'PAID', 'заказ отмечен оплаченным');

  console.log('\n13. Аналитика');
  const dash = await call('GET', '/admin/dashboard', undefined, admin.accessToken);
  ok(dash.today.completed >= 2 && dash.today.commission > 0, `дашборд: выполнено ${dash.today.completed}, выручка ${dash.today.revenue}, комиссия ${dash.today.commission}`);
  const an = await call('GET', '/admin/analytics', undefined, admin.accessToken);
  ok(an.daily.length >= 1 && an.topDrivers.length >= 1, 'аналитика по дням и топ водителей');

  await call('POST', '/driver/offline', {}, driver.accessToken);
  [ds, cs, as].forEach((x) => x.s.close());
  console.log(failures ? `\nПРОВАЛЕНО проверок: ${failures}` : '\nВсе проверки пройдены');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error('\nОШИБКА:', e.message); process.exit(1); });
