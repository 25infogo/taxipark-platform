// Сквозная проверка функций v2. Запуск: npm run e2e:v2
// Сервер: SMS_PROVIDER=console, PAYME_SUBSCRIBE_MOCK=1, PAYOUT_PROVIDER=mock, без TELEGRAM_BOT_TOKEN.
import { io } from 'socket.io-client';
import Redis from 'ioredis';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = (n = 7) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, '0');

async function call(method: string, path: string, body?: any, token?: string, raw = false) {
  const res = await fetch(`${API}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} → ${res.status}: ${text}`), { status: res.status });
  return json;
}
const status = async (p: Promise<any>) => { try { await p; return 200; } catch (e: any) { return e.status ?? 0; } };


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
  const wait = async (ev: string, pred: (d: any) => boolean = () => true, ms = 20000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const hit = (events[ev] ?? []).find(pred); if (hit) return hit; await sleep(100); }
    throw new Error(`Нет события ${ev}`);
  };
  const none = async (ev: string, pred: (d: any) => boolean, ms: number) => { await sleep(ms); return !(events[ev] ?? []).some(pred); };
  return { s, events, wait, none };
}

/** Валидный по Луну номер карты с заданным началом и концом. */
function luhnCard(prefix: string, suffix = '') {
  for (let i = 0; i < 1e6; i++) {
    const mid = String(Math.floor(Math.random() * 1e12)).padStart(16 - prefix.length - suffix.length, '0').slice(0, 16 - prefix.length - suffix.length);
    const pan = prefix + mid + suffix;
    let sum = 0;
    for (let j = 0; j < 16; j++) { let d = Number(pan[15 - j]); if (j % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; }
    if (sum % 10 === 0) return pan;
  }
  throw new Error('luhn');
}

const FROM = { address: 'Ляби-хауз', lat: 39.7747, lng: 64.4286 };
const TO = { address: 'ул. Мустакиллик, 50', lat: 39.7600, lng: 64.4550 };
const WEST = { address: 'Запад', lat: 39.7800, lng: 64.3900 };

async function main() {
  const admin = await call('POST', '/auth/login', { phone: '+998900000000', password: 'admin12345' });
  const A = admin.accessToken;
  const as = socket(A);
  await call('PUT', '/admin/settings', { dispatchMode: 'AUTO', maxSearchSec: 240, airDelaySec: 30, withdrawAuto: true, requireDocs: false, smsOnAssign: true, smsProvider: '' }, A);
  const eco = (await call('GET', '/tariffs')).find((t: any) => t.carClass === 'ECONOMY');

  async function makeDriver(name: string, pos: { lat: number; lng: number }) {
    const phone = `+99893${rnd()}`;
    let d = await login(phone, 'DRIVER');
    d = await call('POST', '/driver/register', { name, licenseNumber: `AB${rnd()}`,
      car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 B ${rnd(3)} ${['AA', 'BB', 'CC'][Math.floor(Math.random() * 3)]}`, year: 2022 } }, d.accessToken);
    const me = await call('GET', '/me', undefined, d.accessToken);
    await call('PATCH', `/admin/drivers/${me.driver.id}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);
    await grantLicense(d.accessToken, me.driver.id, A, `TX-${rnd()}`);
    await call('POST', `/admin/drivers/${me.driver.id}/balance`, { amount: 100000, type: 'TOPUP' }, A);
    const sock = socket(d.accessToken);
    await sleep(300);
    await call('POST', '/driver/online', {}, d.accessToken);
    const move = (p: { lat: number; lng: number }) => sock.s.emit('driver:location', { lat: p.lat, lng: p.lng, accuracy: 5 });
    move(pos); await sleep(250);
    return { token: d.accessToken, id: me.driver.id, userId: me.id, sock, move, phone };
  }
  async function makeClient() {
    const c = await login(`+99891${rnd()}`, 'CLIENT');
    return { token: c.accessToken, sock: socket(c.accessToken) };
  }
  const order = (c: { token: string }, extra: any = {}) => call('POST', '/orders',
    { from: FROM, to: TO, tariffId: eco.id, paymentMethod: 'CASH', ...extra }, c.token);
  async function ride(d: any, o: any) {
    d.move(o.fromLat ? { lat: o.fromLat, lng: o.fromLng } : FROM); await sleep(200);
    await call('POST', `/driver/orders/${o.id}/arrived`, {}, d.token);
    await call('POST', `/driver/orders/${o.id}/start`, {}, d.token);
    return call('POST', `/driver/orders/${o.id}/complete`, {}, d.token);
  }

  // клиенты и водители: A ближе, B дальше, но с приоритетом
  const c1 = await makeClient(), c2 = await makeClient();
  const dA = await makeDriver('Водитель А', { lat: 39.7790, lng: 64.4320 }); // ~600 м
  const dB = await makeDriver('Водитель Б', { lat: 39.7820, lng: 64.4330 }); // ~900 м

  console.log('\n1. Приоритет водителя');
  await call('PATCH', `/admin/drivers/${dB.id}`, { priority: 100 }, A);
  let o = await order(c1);
  let off = await dB.sock.wait('offer:new', (x) => x.order.id === o.id);
  ok(off && (await dA.sock.none('offer:new', (x) => x.order.id === o.id, 300)), 'водитель с приоритетом 100 получил заказ раньше более близкого');
  await call('POST', `/driver/orders/${o.id}/decline`, {}, dB.token);
  await dA.sock.wait('offer:new', (x) => x.order.id === o.id);
  ok(true, 'после отказа предложение ушло следующему водителю');
  await call('POST', `/orders/${o.id}/cancel`, {}, c1.token);
  await call('PATCH', `/admin/drivers/${dB.id}`, { priority: 0 }, A);

  console.log('\n2. Режим «Эфир» (переключатель оператора)');
  const m = await call('PUT', '/admin/dispatch-mode', { mode: 'AIR' }, A);
  ok(m.mode === 'AIR', 'оператор переключил парк в режим «Эфир»');
  await dA.sock.wait('dispatch:mode', (x) => x.mode === 'AIR');
  ok(true, 'водители получили событие смены режима');
  o = await order(c1);
  await dA.sock.wait('air:changed', (x) => x.orderId === o.id);
  ok(await dA.sock.none('offer:new', (x) => x.order.id === o.id, 1500), 'в режиме эфира персональные предложения не отправляются');
  const air = await call('GET', '/driver/air', undefined, dA.token);
  ok(air.mode === 'AIR' && air.orders.some((x: any) => x.id === o.id), `заказ виден в эфире (${air.orders.length} шт.), с расстоянием до клиента`);
  const taken = await call('POST', `/driver/air/${o.id}/take`, {}, dA.token);
  ok(taken.status === 'ASSIGNED' && taken.driverId === dA.id, 'водитель А взял заказ из эфира');
  ok(await status(call('POST', `/driver/air/${o.id}/take`, {}, dB.token)) === 409, 'второй водитель получил «заказ уже недоступен»');
  await call('POST', `/orders/${o.id}/cancel`, {}, c1.token);
  await call('PATCH', `/admin/drivers/${dA.id}`, { acceptMode: 'AUTO' }, A);
  o = await order(c1);
  await dA.sock.wait('offer:new', (x) => x.order.id === o.id);
  ok(true, 'персональный режим водителя «Авто» работает при общем режиме «Эфир»');
  await call('POST', `/orders/${o.id}/cancel`, {}, c1.token);
  await call('PATCH', `/admin/drivers/${dA.id}`, { acceptMode: null }, A);

  console.log('\n3. Гибридный режим');
  await call('PUT', '/admin/settings', { airDelaySec: 2 }, A);
  await call('PUT', '/admin/dispatch-mode', { mode: 'HYBRID' }, A);
  o = await order(c1);
  const firstOffer = await Promise.race([dA.sock.wait('offer:new', (x) => x.order.id === o.id).then(() => 'A'),
    dB.sock.wait('offer:new', (x) => x.order.id === o.id).then(() => 'B')]);
  const other = firstOffer === 'A' ? dB : dA, offered = firstOffer === 'A' ? dA : dB;
  const airNow = await call('GET', '/driver/air', undefined, other.token);
  ok(!airNow.orders.some((x: any) => x.id === o.id), `сначала предложение водителю ${firstOffer}, в эфире заказа ещё нет`);
  await sleep(2600);
  const airLater = await call('GET', '/driver/air', undefined, other.token);
  ok(airLater.orders.some((x: any) => x.id === o.id), 'через airDelaySec заказ появился в эфире');
  await call('POST', `/driver/air/${o.id}/take`, {}, other.token);
  await offered.sock.wait('offer:cancelled', (x) => x.orderId === o.id);
  ok(true, 'заказ взят из эфира — предложение первому водителю отозвано');
  await call('POST', `/orders/${o.id}/cancel`, {}, c1.token);
  await call('PUT', '/admin/dispatch-mode', { mode: 'AUTO' }, A);
  await call('PUT', '/admin/settings', { airDelaySec: 30 }, A);

  console.log('\n4. Фильтры водителя и «Домой»');
  await call('POST', '/driver/filters', { minPrice: 999999 }, dA.token);
  await call('POST', '/driver/filters', { payments: ['CARD'] }, dB.token);
  await call('PUT', '/admin/settings', { maxSearchSec: 6, noDriversAutoCancelSec: 0 }, A);
  o = await order(c1);
  const nd = await c1.sock.wait('order:update', (x) => x.id === o.id && x.status === 'NO_DRIVERS', 20000);
  ok(nd && !(dA.sock.events['offer:new'] ?? []).some((x) => x.order.id === o.id) && !(dB.sock.events['offer:new'] ?? []).some((x) => x.order.id === o.id),
    'заказ не подошёл под фильтры (мин. цена у А, только карта у Б) — предложений не было');
  await call('PUT', '/admin/settings', { maxSearchSec: 240, noDriversAutoCancelSec: 600 }, A);
  await call('POST', '/driver/filters', { home: { on: true, lat: TO.lat - 0.01, lng: TO.lng + 0.01, address: 'Дом' } }, dA.token);
  await call('POST', '/driver/filters', {}, dB.token);
  await call('PATCH', `/admin/drivers/${dA.id}`, { acceptMode: 'AIR' }, A);
  const oHome = await order(c1);
  const oWest = await order(c2, { to: WEST });
  await sleep(300);
  const airHome = await call('GET', '/driver/air', undefined, dA.token);
  ok(airHome.orders.some((x: any) => x.id === oHome.id) && !airHome.orders.some((x: any) => x.id === oWest.id),
    'режим «Домой»: виден заказ в сторону дома, заказ в обратную сторону скрыт');
  await call('POST', `/orders/${oHome.id}/cancel`, {}, c1.token);
  await call('POST', `/orders/${oWest.id}/cancel`, {}, c2.token);
  await call('POST', '/driver/filters', {}, dA.token);
  await call('PATCH', `/admin/drivers/${dA.id}`, { acceptMode: null }, A);

  console.log('\n5. Цепочка заказов');
  dB.move({ lat: 39.8100, lng: 64.4300 }); // уводим Б далеко
  o = await order(c1);
  await dA.sock.wait('offer:new', (x) => x.order.id === o.id);
  await call('POST', `/driver/orders/${o.id}/accept`, {}, dA.token);
  dA.move(FROM); await sleep(200);
  await call('POST', `/driver/orders/${o.id}/arrived`, {}, dA.token);
  await call('POST', `/driver/orders/${o.id}/start`, {}, dA.token);
  dA.move({ lat: 39.7640, lng: 64.4500 }); await sleep(300); // ~600 м до точки высадки
  const nearTo = { address: 'Рядом с точкой Б', lat: 39.7590, lng: 64.4570 };
  const o2 = await order(c2, { from: nearTo, to: FROM });
  const chainOffer = await dA.sock.wait('offer:new', (x) => x.order.id === o2.id);
  ok(chainOffer.chain === true, 'водитель в поездке получил следующий заказ рядом с точкой высадки (цепочка)');
  await call('POST', `/driver/orders/${o2.id}/accept`, {}, dA.token);
  const next = await call('GET', '/driver/orders/next', undefined, dA.token);
  ok(next?.id === o2.id && next.chained, 'следующий заказ закреплён за водителем');
  ok(await status(call('POST', `/driver/orders/${o2.id}/arrived`, {}, dA.token)) === 400, 'нельзя начать следующий заказ до завершения текущего');
  await call('POST', `/driver/orders/${o.id}/complete`, {}, dA.token);
  const cur = await call('GET', '/driver/orders/active', undefined, dA.token);
  ok(cur?.id === o2.id, 'после завершения следующий заказ стал текущим');
  const done2 = await ride(dA, o2);
  ok(done2.status === 'COMPLETED', 'второй заказ цепочки выполнен');
  dA.move({ lat: 39.7790, lng: 64.4320 }); await sleep(300);

  console.log('\n6. Привязанная карта и автосписание');
  const card = await call('POST', '/cards', { token: 'mock_4242' }, c1.token);
  ok(card.masked.endsWith('4242'), `карта привязана: ${card.masked}`);
  o = await order(c1, { paymentMethod: 'CARD' });
  await dA.sock.wait('offer:new', (x) => x.order.id === o.id);
  await call('POST', `/driver/orders/${o.id}/accept`, {}, dA.token);
  const paidCard = await ride(dA, o);
  ok(paidCard.paymentStatus === 'PAID', 'после поездки оплата списана с карты автоматически');
  const txA = await call('GET', '/driver/transactions', undefined, dA.token);
  ok(txA.some((t: any) => t.type === 'CARD_INCOME' && t.orderId === o.id), 'водителю зачислена оплата картой');
  await call('POST', '/cards', { token: 'mock_fail_1111' }, c1.token);
  o = await order(c1, { paymentMethod: 'CARD' });
  await dA.sock.wait('offer:new', (x) => x.order.id === o.id);
  await call('POST', `/driver/orders/${o.id}/accept`, {}, dA.token);
  const failCard = await ride(dA, o);
  ok(failCard.paymentStatus === 'PENDING', 'отказ банка — заказ ждёт оплаты по ссылке');
  ok((await call('POST', `/orders/${o.id}/pay`, { provider: 'CLICK' }, c1.token)).url, 'клиенту доступна ссылка Click');
  ok(await status(call('POST', '/orders', { from: FROM, to: TO, tariffId: eco.id, paymentMethod: 'CARD' }, c2.token)) === 400,
    'без привязанной карты способ «Карта» недоступен');

  console.log('\n7. Заказ для другого человека и ссылка отслеживания');
  const passenger = `+99890${rnd()}`;
  o = await order(c2, { passengerName: 'Мама', passengerPhone: passenger });
  await dA.sock.wait('offer:new', (x) => x.order.id === o.id);
  await call('POST', `/driver/orders/${o.id}/accept`, {}, dA.token);
  await sleep(300);
  const { readFileSync } = await import('fs');
  ok(readFileSync('/tmp/api.log', 'utf8').includes(passenger), 'пассажиру отправлено SMS с данными машины');
  const share = await call('GET', `/share/${o.shareToken}`);
  ok(share.status === 'ASSIGNED' && share.plate && !JSON.stringify(share).includes('+998'), 'ссылка отслеживания: машина и статус, без телефонов');
  ok((await fetch(`${API}/t/${o.shareToken}`)).status === 200, 'страница «Где моя машина» открывается');

  console.log('\n8. SOS');
  await call('POST', `/orders/${o.id}/sos`, { comment: 'Тест' }, c2.token);
  const sos = await as.wait('sos', (x) => x.order.id === o.id);
  ok(sos.incident.lat, 'диспетчер получил тревогу SOS с координатами');
  const inc = await call('GET', '/admin/incidents?status=OPEN', undefined, A);
  await call('POST', `/admin/incidents/${inc[0].id}/resolve`, { comment: 'Связались' }, A);
  ok(true, 'инцидент закрыт оператором');
  await call('POST', `/orders/${o.id}/cancel`, {}, c2.token);

  console.log('\n9. Избранные водители');
  await call('POST', `/me/favorites/${dA.id}`, {}, c1.token);
  ok((await call('GET', '/me/favorites', undefined, c1.token)).some((f: any) => f.driverId === dA.id), 'водитель добавлен в избранное');
  ok(await status(call('POST', `/me/favorites/${dB.id}`, {}, c1.token)) === 400, 'нельзя добавить водителя, с которым не ездили');

  console.log('\n10. Тарифные зоны');
  const base = (await call('POST', '/orders/estimate', { from: FROM, to: TO }, c1.token)).tariffs.find((t: any) => t.carClass === 'ECONOMY').price;
  const zone = await call('POST', '/admin/zones', { name: 'Центр (тест)', pickupExtra: 5000, polygon: [[39.77, 64.42], [39.78, 64.42], [39.78, 64.44], [39.77, 64.44]] }, A);
  const est = await call('POST', '/orders/estimate', { from: FROM, to: TO }, c1.token);
  ok(est.tariffs.find((t: any) => t.carClass === 'ECONOMY').price === base + 5000 && est.zones.includes('Центр (тест)'),
    `надбавка зоны подачи: ${base} → ${base + 5000}`);
  await call('DELETE', `/admin/zones/${zone.id}`, undefined, A);

  console.log('\n11. Пополнение баланса водителем картой (Payme)');
  const before = (await call('GET', '/driver/stats', undefined, dB.token)).balance;
  const top = await call('POST', '/driver/topup', { amount: 30000, provider: 'PAYME' }, dB.token);
  ok(top.url.includes('checkout'), 'водитель получил ссылку на оплату');
  const auth = { Authorization: 'Basic ' + Buffer.from(`Paycom:${process.env.PAYME_KEY ?? ''}`).toString('base64') };
  const rpc = (method: string, params: any) => fetch(`${API}/api/payments/payme`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify({ id: 1, method, params }) }).then((r) => r.json());
  const pid = `pm${rnd()}`;
  await rpc('CreateTransaction', { id: pid, time: Date.now(), amount: 3000000, account: { order_id: top.topupId } });
  await rpc('PerformTransaction', { id: pid });
  await dB.sock.wait('balance:update');
  ok((await call('GET', '/driver/stats', undefined, dB.token)).balance === before + 30000, 'баланс пополнен на 30 000 сразу после оплаты');

  console.log('\n12. Вывод на карту из приложения (автовыплата)');
  const pan = luhnCard('8600');
  const av = await call('GET', '/driver/withdrawals/available', undefined, dB.token);
  const w = await call('POST', '/driver/withdrawals', { amount: 20000, card: pan }, dB.token);
  ok(w.status === 'PAID', `выплата №${w.number} проведена автоматически на ${w.cardMasked}`);
  ok((await call('GET', '/driver/stats', undefined, dB.token)).balance === av.balance - 20000, 'сумма списана с баланса');
  ok(await status(call('POST', '/driver/withdrawals', { amount: 20000, card: '8600123412341234' }, dB.token)) === 400, 'неверный номер карты отклонён');
  ok(await status(call('POST', '/driver/withdrawals', { amount: 99999999, card: pan }, dB.token)) === 400, 'сумма больше доступной отклонена');
  const bad = await call('POST', '/driver/withdrawals', { amount: 15000, card: luhnCard('8600', '0000') }, dB.token);
  ok(bad.status === 'FAILED', 'отказ процессинга — заявка FAILED');
  const txB = await call('GET', '/driver/transactions', undefined, dB.token);
  ok(txB.some((t: any) => t.type === 'PAYOUT_REFUND' && t.amount === 15000), 'неуспешная выплата вернулась на баланс');

  console.log('\n13. Telegram-бот: привязка и вывод денег');
  const link = await call('POST', '/driver/telegram/link', {}, dB.token);
  ok(link.url.includes('t.me/'), 'водитель получил ссылку на бота');
  const chat = Number('7' + rnd(8));
  const tg = (u: any) => fetch(`${API}/api/telegram/webhook/dev-telegram-secret`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ update_id: Date.now(), ...u }) });
  const msg = (text: string) => tg({ message: { chat: { id: chat }, text } });
  const cb = (data: string) => tg({ callback_query: { id: 'q' + rnd(), data, message: { chat: { id: chat } } } });
  const out = async () => (await redis.lrange(`tg:out:${chat}`, 0, -1)).map((x) => JSON.parse(x).text as string);
  await msg(`/start ${link.code}`);
  ok((await out()).some((t) => t.includes('Telegram привязан')), 'бот привязан к аккаунту водителя');
  await msg('Баланс');
  ok((await out()).some((t) => t.includes('Доступно к выводу')), 'бот показывает баланс и доступную сумму');
  await msg('Вывести деньги');
  await msg('12000');
  ok((await out()).some((t) => t.includes('На какую карту')), 'бот спросил карту, предложил последнюю использованную');
  await cb('card:last');
  ok((await out()).some((t) => t.includes('Вывести') && t.includes('12')), 'бот запросил подтверждение');
  await cb('wd:yes');
  await sleep(500);
  ok((await out()).some((t) => t.includes('отправлены на карту')), 'деньги выведены через бота, водитель получил подтверждение');
  const wList = await call('GET', '/driver/withdrawals', undefined, dB.token);
  ok(wList.some((x: any) => x.source === 'TELEGRAM' && x.status === 'PAID' && x.amount === 12000), 'заявка из бота в истории выплат');

  console.log('\n14. Ручные выплаты оператором');
  await call('PUT', '/admin/settings', { withdrawAuto: false }, A);
  const p1 = await call('POST', '/driver/withdrawals', { amount: 11000, useLast: true }, dB.token);
  ok(p1.status === 'PENDING', 'при выключенной автовыплате заявка ждёт оператора');
  await as.wait('withdrawal:new', (x) => x.id === p1.id);
  ok((await call('POST', `/admin/withdrawals/${p1.id}/paid`, { reason: 'Перевод из банка' }, A)).status === 'PAID', 'оператор отметил «Выплачено»');
  const p2 = await call('POST', '/driver/withdrawals', { amount: 10000, useLast: true }, dB.token);
  ok((await call('POST', `/admin/withdrawals/${p2.id}/reject`, { reason: 'Проверка' }, A)).status === 'REJECTED', 'оператор отклонил заявку, сумма вернулась');
  await call('PUT', '/admin/settings', { withdrawAuto: true }, A);

  console.log('\n15. Документы водителя');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const docs = (await call('GET', '/driver/documents', undefined, dB.token)).required as string[];
  for (const type of docs) {
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), `${type}.png`);
    const r = await fetch(`${API}/api/driver/documents/${type}`, { method: 'POST', headers: { Authorization: `Bearer ${dB.token}` }, body: form });
    if (!r.ok) throw new Error(await r.text());
  }
  ok(true, `загружено ${docs.length} фото (ВУ, техпаспорт, авто с 4 сторон, селфи)`);
  const adminDocs = await call('GET', `/admin/drivers/${dB.id}/documents`, undefined, A);
  ok((await fetch(`${API}/api/admin/documents/${adminDocs[0].id}/file?token=${A}`)).status === 200, 'оператор открывает фото документа');
  let ds = '';
  for (const d of adminDocs.filter((x: any) => x.type !== 'TAXI_LICENSE')) ds = (await call('PATCH', `/admin/documents/${d.id}`, { status: 'APPROVED' }, A)).docsStatus;
  ok(ds === 'APPROVED', 'все документы одобрены — статус водителя APPROVED');

  console.log('\n16. Поддержка, жалобы, чат с диспетчером');
  const t = await call('POST', '/support/tickets', { kind: 'COMPLAINT', subject: 'Водитель ехал долго', text: 'Подробности…', orderId: done2.id }, c2.token);
  await as.wait('ticket:new', (x) => x.id === t.id);
  const at = await call('GET', `/admin/tickets/${t.id}`, undefined, A);
  ok(at.order?.id === done2.id && Array.isArray(at.route), 'оператор видит жалобу, заказ и GPS-трек поездки');
  await call('POST', `/admin/tickets/${t.id}/messages`, { text: 'Разбираемся' }, A);
  await c2.sock.wait('support:message', (x) => x.ticketId === t.id);
  ok(true, 'клиент получил ответ поддержки в реальном времени');
  await call('POST', `/admin/drivers/${dA.id}/message`, { text: 'Подъедьте к вокзалу' }, A);
  await dA.sock.wait('support:message', (x) => x.message.text === 'Подъедьте к вокзалу');
  const chatD = await call('GET', '/support/dispatcher', undefined, dA.token);
  ok(chatD.messages.some((x: any) => x.fromStaff), 'водитель получил сообщение диспетчера');

  console.log('\n17. Рассылка водителям на линии');
  await call('POST', '/admin/broadcasts', { audience: 'ONLINE_DRIVERS', title: 'Внимание', text: 'Перекрыт мост' }, A);
  await dA.sock.wait('broadcast', (x) => x.text === 'Перекрыт мост');
  await dB.sock.wait('broadcast', (x) => x.text === 'Перекрыт мост');
  ok(true, 'оба водителя получили рассылку');

  console.log('\n18. Карточка входящего звонка');
  const meC1 = await call('GET', '/me', undefined, c1.token);
  await fetch(`${API}/api/telephony/incoming?secret=dev-telephony-secret&phone=${meC1.phone.slice(1)}&ext=101`, { method: 'POST' });
  const callCard = await as.wait('call:incoming', (x) => x.phone === meC1.phone);
  ok(callCard.client?.id === meC1.id && callCard.addresses.length > 0, `при звонке оператор видит клиента и ${callCard.addresses.length} его адреса`);
  ok((await fetch(`${API}/api/telephony/incoming?secret=wrong&phone=1`, { method: 'POST' })).status === 403, 'вебхук АТС защищён секретом');

  console.log('\n19. Бонусы от оператора');
  const b0 = (await call('GET', '/bonus', undefined, c1.token)).balance;
  await call('POST', `/admin/clients/${meC1.id}/bonus`, { amount: 5000, comment: 'Компенсация' }, A);
  ok((await call('GET', '/bonus', undefined, c1.token)).balance === b0 + 5000, 'оператор начислил 5 000 бонусов');

  console.log('\n20. Отчёты Excel');
  for (const f of ['orders', 'settlements']) {
    const r = await call('GET', `/admin/export/${f}.xlsx`, undefined, A, true) as Response;
    const buf = Buffer.from(await r.arrayBuffer());
    ok(r.status === 200 && buf.slice(0, 2).toString() === 'PK', `${f}.xlsx сформирован (${Math.round(buf.length / 1024)} КБ)`);
  }

  console.log('\n21. Раздача и обновление приложений');
  await call('PUT', '/admin/settings', { telegramDriversGroupId: '-1001234567890' }, A);
  const build = Math.floor(Date.now() / 1000) - 1_700_000_000; // всегда больше предыдущей
  const form = new FormData();
  Object.entries({ app: 'driver', platform: 'android', version: '1.1.0', build: String(build), minBuild: String(build - 2), changelog: 'Эфир, фильтры, вывод средств' })
    .forEach(([k, v]) => form.append(k, v));
  form.append('file', new Blob([Buffer.from('PK fake apk')]), 'app-release.apk');
  const relRes = await fetch(`${API}/api/admin/apps/releases`, { method: 'POST', headers: { Authorization: `Bearer ${A}` }, body: form });
  const rel = await relRes.json();
  ok(relRes.ok && rel.sha256, `опубликована версия 1.1.0 (${build}), SHA-256 ${rel.sha256?.slice(0, 12)}…`);
  await dA.sock.wait('app:update', (x) => x.latestBuild === build);
  ok(true, 'запущенные приложения водителей сразу получили уведомление о новой версии');
  ok(readFileSync('/tmp/api.log', 'utf8').includes('-1001234567890'), 'APK автоматически отправлен в Telegram-группу водителей');
  const v1 = await call('GET', `/app/version?app=driver&platform=android&build=${build - 1}`);
  const v2 = await call('GET', `/app/version?app=driver&platform=android&build=${build - 3}`);
  ok(v1.updateAvailable && !v1.force && v2.force, 'старая сборка — кнопка «Обновить», ниже минимальной — обязательное обновление');
  await call('PATCH', `/admin/apps/releases/${rel.id}`, { minBuild: build }, A);
  ok((await call('GET', `/app/version?app=driver&platform=android&build=${build - 1}`)).force, 'оператор сделал обновление обязательным (исправление безопасности)');
  const apk = await fetch(`${API}/download/driver.apk`);
  ok(apk.status === 200 && apk.headers.get('content-type')?.includes('android'), 'APK скачивается по ссылке /download/driver.apk');
  ok((await (await fetch(`${API}/download`)).text()).includes('1.1.0'), 'страница скачивания показывает актуальную версию');
  await fetch(`${API}/api/me`, { headers: { Authorization: `Bearer ${dA.token}`, 'X-App-Build': String(build - 1), 'X-App-Version': '1.0.9', 'X-App-Platform': 'android' } });
  const adoption = await call('GET', '/admin/apps/adoption', undefined, A);
  ok(adoption.driver.android.forced >= 1, `оператор видит, кто не обновился: ${adoption.driver.android.forced} водитель(ей) на устаревшей сборке`);

  console.log('\n22. Система и безопасность');
  const sys = await call('GET', '/admin/system', undefined, A);
  ok(sys.checks.length >= 12 && sys.checks.some((c: any) => !c.ok && c.level === 'critical'), `проверок безопасности: ${sys.checks.length}, критичных к исправлению: ${sys.checks.filter((c: any) => !c.ok && c.level === 'critical').length}`);
  ok(await status(call('POST', '/admin/system/update', {}, A)) === 400, 'обновление из панели выключено без ENABLE_SELF_UPDATE');

  for (const d of [dA, dB]) { await call('POST', '/driver/offline', {}, d.token).catch(() => null); d.sock.s.close(); }
  [c1, c2].forEach((c) => c.sock.s.close()); as.s.close(); redis.disconnect();
  console.log(failures ? `\nПРОВАЛЕНО: ${failures}, пройдено: ${passed}` : `\nВсе проверки пройдены: ${passed}`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error('\nОШИБКА:', e.message); process.exit(1); });
