// Демонстрационные данные для презентации и скриншотов: водители в Бухаре, поездки, выплаты, обращения.
// Запуск: npm run demo  или в Docker: docker compose exec -d api node dist/demo/demo-data.js
// Процесс держит демо-водителей «на линии», пока работает.
import { io } from 'socket.io-client';
import { existsSync, readFileSync } from 'fs';
import { execSync } from 'child_process';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
// PNG-образец документа (схематичная карточка)
const SAMPLE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAAC30lEQVR42u3dPU4CYRSG0RfiLujpiL2dDQugZgMkboGKLZCwAWoWQGNnb+zsKEwoWYKFCSFqzDA/MjDnVFoQki8+3EEvY2+3PwS4Tn1HAAIGBAwIGAQMCBgQMCBgEDAgYEDA0F13FR+/Wm8dIlQxm45LP7ZX+sMM0oWLZ1wmYOlCSzI+O+Bv9c6fJg4dqlgsN6UbPi/g03qlCw1lXLzhvnqhDU6bKv4utV/xmYAmGq454ONLgnrhHxouOIQtckBufBPL+IV2DmETGOxCAwIGBAwCBgQMCBgQMAgYEDAgYBAwIGBAwICAQcCAgAEBA6nxfyP96u39o2vnOBoO/DBhAgMCBgEDXXwPzN+eX14dQtc8PtybwICAQcCAgAEBg4ABAQMCBgQMAgZilZKksa06TGBAwICAAQGDgAEBAwIGBAwCBgQMxCpl3JWSdGYr1gQGl9CAgAEBg4ABAQMCBgQMAgYEDMQqZezfYQIDAgYEDAgYBAwIGBAwIGAQMCBgIFYp466UpGO7riYwuIQGBAwIGAQMCBgQMCBgEDAgYCBWKWNTDxMYEDAgYEDAIGBAwICAAQGDgAEBA7FKGXelJB3bYDWBQcCAgAEBg4ABAQMCBgQMAgYEDMQqZez0YQIDAgYEDAgYBAwIGBAwIGAQMCBgIFYp466UsZdqAgMCBgQMCBgEDAgYEDAgYBAwIGAgVilj+w8TGBAwIGBAwCBgQMCAgCH+Dlyj0XDgZMEEBgQMAgYEDAgYEDAIGBAwIGAQMCBgQMCAgEHAgIABAYOAAQEDAgYEDAIGBAwIGBAwCBgQMCBgEDBwiwHPpuOvLxbLjSODRh0rO3ZnAkO3L6ENYWjb+C05gTUMjdbbyC+xTl8SNAzN1Vtw/Cbp7faHs55mtd6efjt/mjh6qHHwFq+3TMA/Gwbqcla9JQOWMVw83aoByxgumG49AQOxSgkIGAQMCBgQMCBgEDAgYEDAIGBHANfrE//SgJvcTKXRAAAAAElFTkSuQmCC', 'base64');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 1000;
async function call(method: string, path: string, body?: any, token?: string) {
  const res = await fetch(`${API}/api${path}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

/** Лицензия на такси: водитель загружает фото с номером и сроком, оператор подтверждает. */
async function grantLicense(driverToken: string, driverId: string, adminToken: string, number: string) {
  const png = SAMPLE_PNG;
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

const P = {
  lyabi: { address: 'Ляби-хауз, ул. Бахоуддина Накшбанда', lat: 39.7747, lng: 64.4286 },
  ark: { address: 'Арк, площадь Регистан', lat: 39.7776, lng: 64.4103 },
  vokzal: { address: 'Ж/д вокзал Бухара', lat: 39.7203, lng: 64.5556 },
  bozor: { address: 'Центральный рынок', lat: 39.7681, lng: 64.4383 },
  airport: { address: 'Аэропорт Бухара', lat: 39.7750, lng: 64.4833 },
  univer: { address: 'БухГУ, ул. Мухаммад Икбол, 11', lat: 39.7604, lng: 64.4325 },
  mall: { address: 'ТРЦ «Бухара Сити»', lat: 39.7656, lng: 64.4527 },
  mustaqillik: { address: 'ул. Мустакиллик, 50', lat: 39.7600, lng: 64.4550 },
};

async function main() {
  const admin = await call('POST', '/auth/login', { phone: '+998900000000', password: 'admin12345' });
  const A = admin.accessToken;
  await call('PUT', '/admin/settings', { withdrawAuto: false, telegramDriversGroupId: '-1002233445566', maxSearchSec: 3600 }, A);
  await call('POST', '/admin/staff', { phone: '+998901112233', name: 'Малика (диспетчер)', password: 'dispatch2026', role: 'DISPATCHER' }, A);
  await call('POST', '/admin/promo', { code: 'BUXORO20', type: 'PERCENT', value: 20, maxDiscount: 10000, perUserLimit: 3 }, A).catch(() => null);
  await call('POST', '/admin/zones', { name: 'Аэропорт Бухара', pickupExtra: 10000, dropoffExtra: 5000,
    polygon: [[39.770, 64.475], [39.782, 64.475], [39.782, 64.492], [39.770, 64.492]] }, A).catch(() => null);
  await call('POST', '/admin/zones', { name: 'Межгород: Каган', multiplier: 1.3,
    polygon: [[39.70, 64.53], [39.74, 64.53], [39.74, 64.58], [39.70, 64.58]] }, A).catch(() => null);

  const tariffs = await call('GET', '/tariffs');
  const T = Object.fromEntries(tariffs.map((t: any) => [t.carClass, t.id]));

  const drvSpec = [
    { name: 'Шерзод Рахимов', car: ['Chevrolet', 'Cobalt', 'Белый', '80 A 415 BA', 2022], classes: ['ECONOMY'], prio: 0, pos: [39.7790, 64.4320] },
    { name: 'Бахтиёр Каримов', car: ['Chevrolet', 'Gentra', 'Серый', '80 B 217 CA', 2023], classes: ['ECONOMY', 'COMFORT'], prio: 50, pos: [39.7712, 64.4251] },
    { name: 'Азиз Норматов', car: ['Chevrolet', 'Malibu', 'Чёрный', '80 C 777 AA', 2024], classes: ['ECONOMY', 'COMFORT', 'BUSINESS'], prio: 100, pos: [39.7660, 64.4470] },
    { name: 'Дилшод Исмоилов', car: ['Chevrolet', 'Nexia 3', 'Белый', '80 D 932 BB', 2021], classes: ['ECONOMY'], prio: 0, pos: [39.7830, 64.4390] },
    { name: 'Санжар Хамидов', car: ['Chevrolet', 'Tracker', 'Синий', '80 E 561 CB', 2023], classes: ['ECONOMY', 'COMFORT'], prio: 20, pos: [39.7585, 64.4310] },
    { name: 'Улугбек Турсунов', car: ['Chevrolet', 'Damas', 'Белый', '80 F 104 DA', 2020], classes: ['DELIVERY'], prio: 0, pos: [39.7700, 64.4420] },
  ];
  const drivers: any[] = [];
  for (const [i, d] of drvSpec.entries()) {
    const phone = `+99893${String(4410000 + i * 137).padStart(7, '0')}`;
    let t = await login(phone, 'DRIVER');
    t = await call('POST', '/driver/register', { name: d.name, licenseNumber: `AF${3301120 + i}`,
      car: { brand: d.car[0], model: d.car[1], color: d.car[2], plate: d.car[3], year: d.car[4] } }, t.accessToken);
    const me = await call('GET', '/me', undefined, t.accessToken);
    await call('PATCH', `/admin/drivers/${me.driver.id}`, { status: 'APPROVED', classes: d.classes, priority: d.prio }, A);
    await grantLicense(t.accessToken, me.driver.id, A, `BX-${String(204117 + i * 1311)}`);
    // у одного водителя лицензия заканчивается через 5 дней — видно в разделе «Лицензии» → «Истекают»
    if (i === 3) await call('POST', `/admin/drivers/${me.driver.id}/taxi-license`,
      { status: 'APPROVED', expiresAt: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10) }, A);
    await call('POST', `/admin/drivers/${me.driver.id}/balance`, { amount: 150000 + i * 25000, type: 'TOPUP', comment: 'Касса офиса' }, A);
    await fetch(`${API}/api/me`, { headers: { Authorization: `Bearer ${t.accessToken}`, 'X-App-Version': i < 4 ? '1.2.0' : '1.1.0',
      'X-App-Build': i < 4 ? '120' : '110', 'X-App-Platform': 'android' } });
    const sock = io(API, { auth: { token: t.accessToken }, transports: ['websocket'] });
    await sleep(200);
    await call('POST', '/driver/online', {}, t.accessToken);
    const pos = { lat: d.pos[0], lng: d.pos[1] };
    sock.emit('driver:location', { ...pos, accuracy: 5 });
    drivers.push({ ...d, token: t.accessToken, id: me.driver.id, sock, pos,
      move(p: { lat: number; lng: number }) { this.pos = p; sock.emit('driver:location', { ...p, accuracy: 5 }); } });
  }
  // водитель на проверке, с загруженными фото документов
  {
    const t0 = await login('+998935550101', 'DRIVER');
    const t = await call('POST', '/driver/register', { name: 'Жасур Абдуллаев', licenseNumber: 'AF7712045',
      car: { brand: 'Chevrolet', model: 'Onix', color: 'Белый', plate: '80 G 288 AB', year: 2024 } }, t0.accessToken);
    const docs = (await call('GET', '/driver/documents', undefined, t.accessToken)).required as string[];
    for (const type of docs) {
      // фото-образец: если есть генератор картинок (python + Pillow) — рисуем, иначе однотонный PNG
      let img: Buffer = SAMPLE_PNG;
      try {
        if (existsSync('/tmp/docimg.py')) { execSync(`python3 /tmp/docimg.py "${type}" /tmp/doc_${type}.jpg`); img = readFileSync(`/tmp/doc_${type}.jpg`); }
      } catch { /* без генератора */ }
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(img)], { type: 'image/png' }), `${type}.png`);
      await fetch(`${API}/api/driver/documents/${type}`, { method: 'POST', headers: { Authorization: `Bearer ${t.accessToken}` }, body: form });
    }
    // лицензия отправлена и ждёт оператора — первая строка в разделе «Лицензии»
    let lic: Buffer = SAMPLE_PNG;
    try {
      if (existsSync('/tmp/docimg.py')) { execSync('python3 /tmp/docimg.py TAXI_LICENSE /tmp/doc_TAXI_LICENSE.jpg'); lic = readFileSync('/tmp/doc_TAXI_LICENSE.jpg'); }
    } catch { /* без генератора */ }
    const lf = new FormData();
    lf.append('file', new Blob([new Uint8Array(lic)], { type: 'image/png' }), 'license.png');
    lf.append('number', 'BX-0458812');
    lf.append('expiresAt', '2028-11-26');
    await fetch(`${API}/api/driver/taxi-license`, { method: 'POST', headers: { Authorization: `Bearer ${t.accessToken}` }, body: lf });
  }

  const clientNames = ['Нилуфар', 'Отабек', 'Гульнора', 'Рустам', 'Мадина', 'Фаррух', 'Зарина', 'Камола'];
  const clients: any[] = [];
  for (const [i, name] of clientNames.entries()) {
    const c = await login(`+99891${String(2200000 + i * 311).padStart(7, '0')}`, 'CLIENT');
    await call('PATCH', '/me', { name }, c.accessToken);
    clients.push({ name, token: c.accessToken, me: await call('GET', '/me', undefined, c.accessToken) });
  }
  await call('POST', '/cards', { token: 'mock_4417' }, clients[1].token).catch(() => null);

  // выполненные поездки: водитель принимает предложение и проходит маршрут
  const routes = [
    [P.lyabi, P.vokzal, 'ECONOMY', 'CASH'], [P.ark, P.mall, 'COMFORT', 'CLICK'], [P.bozor, P.airport, 'BUSINESS', 'CARD'],
    [P.univer, P.lyabi, 'ECONOMY', 'CASH'], [P.mall, P.ark, 'ECONOMY', 'PAYME'], [P.mustaqillik, P.bozor, 'COMFORT', 'CASH'],
    [P.lyabi, P.univer, 'ECONOMY', 'CASH'], [P.ark, P.mustaqillik, 'ECONOMY', 'CASH'], [P.airport, P.lyabi, 'COMFORT', 'CARD'],
    [P.vokzal, P.mall, 'ECONOMY', 'CASH'],
  ] as const;
  const completed: any[] = [];
  for (const [i, [from, to, cls, pay]] of routes.entries()) {
    const c = clients[i % clients.length];
    const payment = pay === 'CARD' && i % clients.length !== 1 ? 'CASH' : pay;
    let o;
    try {
      o = await call('POST', '/orders', { from, to, tariffId: T[cls], paymentMethod: payment, ...(i === 0 ? { promoCode: 'WELCOME' } : {}) }, c.token);
    } catch { continue; }
    // ждём, кому система предложила заказ
    let d: any = null;
    for (let k = 0; k < 40 && !d; k++) {
      await sleep(250);
      for (const x of drivers) {
        const off = await call('GET', '/driver/offer', undefined, x.token);
        if (off?.order.id === o.id) { d = x; break; }
      }
    }
    if (!d) { await call('POST', `/orders/${o.id}/cancel`, {}, c.token); continue; }
    await call('POST', `/driver/orders/${o.id}/accept`, {}, d.token);
    d.move(from); await sleep(150);
    await call('POST', `/driver/orders/${o.id}/arrived`, {}, d.token);
    await call('POST', `/driver/orders/${o.id}/start`, {}, d.token);
    d.move(to); await sleep(150);
    const done = await call('POST', `/driver/orders/${o.id}/complete`, {}, d.token);
    if (['CLICK', 'PAYME'].includes(payment)) {
      // оплата по ссылке через Payme
      const auth = 'Basic ' + Buffer.from(`Paycom:${process.env.PAYME_KEY ?? ''}`).toString('base64');
      const rpc = (method: string, params: any) => fetch(`${API}/api/payments/payme`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: auth }, body: JSON.stringify({ id: 1, method, params }) });
      const id = `demo${seq++}`;
      await rpc('CreateTransaction', { id, time: Date.now(), amount: done.toPay * 100, account: { order_id: o.id } });
      await rpc('PerformTransaction', { id });
    }
    await call('POST', `/orders/${o.id}/rate`, { rating: i % 4 === 3 ? 4 : 5, review: i === 1 ? 'Чистая машина, вежливый водитель' : undefined }, c.token);
    completed.push({ o: done, d, c });
  }

  // активные заказы: в пути, водитель едет к клиенту
  const live = [[P.lyabi, P.airport, 'COMFORT', 2], [P.bozor, P.univer, 'ECONOMY', 3]] as const;
  for (const [from, to, cls, ci] of live) {
    const o = await call('POST', '/orders', { from, to, tariffId: T[cls], paymentMethod: 'CASH', comment: 'Подъезд со двора' }, clients[ci].token);
    let d: any = null;
    for (let k = 0; k < 40 && !d; k++) {
      await sleep(250);
      for (const x of drivers) {
        const off = await call('GET', '/driver/offer', undefined, x.token);
        if (off?.order.id === o.id) { d = x; break; }
      }
    }
    if (!d) continue;
    await call('POST', `/driver/orders/${o.id}/accept`, {}, d.token);
    if (cls === 'COMFORT') {
      d.move(from); await sleep(150);
      await call('POST', `/driver/orders/${o.id}/arrived`, {}, d.token);
      await call('POST', `/driver/orders/${o.id}/start`, {}, d.token);
      d.move({ lat: 39.7752, lng: 64.4500 });
    }
  }
  // заказ в поиске (по телефону через диспетчера) и предзаказ
  await call('POST', '/admin/orders', { phone: '+998977001122', name: 'Хуршида', from: P.mustaqillik, to: P.vokzal, tariffId: T.ECONOMY,
    comment: 'Заказ по телефону' }, A).catch(() => null);
  await call('POST', '/orders', { from: P.univer, to: P.airport, tariffId: T.COMFORT, paymentMethod: 'CASH',
    scheduledAt: new Date(Date.now() + 3 * 3600_000).toISOString() }, clients[4].token).catch(() => null);

  // выплаты: заявки водителей ждут оператора
  await call('POST', '/driver/withdrawals', { amount: 120000, card: '8600181707950221' }, drivers[0].token).catch((e) => console.log(e.message));
  await call('POST', '/driver/withdrawals', { amount: 85000, card: '9860690363870062' }, drivers[2].token).catch((e) => console.log(e.message));

  // поддержка: жалоба с ответом, забытая вещь, чат водителя
  if (completed[0]) {
    const t = await call('POST', '/support/tickets', { kind: 'COMPLAINT', subject: 'Водитель поехал длинной дорогой',
      text: 'Ехали от Ляби-хауза до вокзала, маршрут был длиннее, чем показывало приложение.', orderId: completed[0].o.id }, completed[0].c.token);
    await call('POST', `/admin/tickets/${t.id}/messages`, { text: 'Здравствуйте! Проверяем трек поездки, ответим в течение часа.' }, A);
  }
  if (completed[3]) {
    await call('POST', '/support/tickets', { kind: 'LOST_ITEM', subject: 'Оставила сумку на заднем сиденье',
      text: 'Чёрная сумка, внутри документы. Помогите связаться с водителем.', orderId: completed[3].o.id }, completed[3].c.token);
  }
  await call('POST', `/admin/drivers/${drivers[1].id}/message`, { text: 'Бахтиёр, у вокзала высокий спрос — подъедьте, пожалуйста.' }, A);
  await call('POST', '/admin/broadcasts', { audience: 'ONLINE_DRIVERS', title: 'Высокий спрос', text: 'В районе ж/д вокзала много заказов, коэффициент ×1.4' }, A);
  await call('POST', `/admin/clients/${clients[2].me.id}/bonus`, { amount: 10000, comment: 'Компенсация за ожидание' }, A);

  // ---------------- межгород и городские линии («SuperTaxi Маршрут»)
  const dirs = await call('GET', '/admin/routes/directions', undefined, A);
  const bt = dirs.find((d: any) => d.fromCity === 'Бухара' && d.toCity === 'Ташкент');
  const tb = dirs.find((d: any) => d.fromCity === 'Ташкент' && d.toCity === 'Бухара');
  const bs = await call('POST', '/admin/routes/directions', { fromCity: 'Бухара', toCity: 'Самарканд', fromLat: 39.7747, fromLng: 64.4286,
    toLat: 39.6542, toLng: 66.9597, distanceKm: 270, durationMin: 240, seatPrice: 90000, carPrice: 330000, frontSeatExtra: 10000, commissionPercent: 10, sort: 3 }, A);
  await call('POST', `/admin/routes/directions/${bs.id}/reverse`, undefined, A);
  const L1 = await call('POST', '/admin/routes/lines', { number: '1', name: 'Ж/д вокзал — Арк', color: '#2563eb', seatPrice: 4000, commissionPercent: 10, stops: [
    { name: 'Ж/д вокзал', lat: 39.7203, lng: 64.5556 }, { name: 'Кольцо Кагана', lat: 39.7330, lng: 64.5300 },
    { name: 'ТРЦ «Бухара Сити»', lat: 39.7656, lng: 64.4527 }, { name: 'Центральный рынок', lat: 39.7681, lng: 64.4383 },
    { name: 'Ляби-хауз', lat: 39.7747, lng: 64.4286 }, { name: 'Арк', lat: 39.7776, lng: 64.4103 }] }, A);
  const L2 = await call('POST', '/admin/routes/lines', { number: '7', name: 'БухГУ — Аэропорт', color: '#16a34a', seatPrice: 5000, commissionPercent: 10, stops: [
    { name: 'БухГУ', lat: 39.7604, lng: 64.4325 }, { name: 'ул. Мустакиллик', lat: 39.7600, lng: 64.4550 },
    { name: 'ТРЦ «Бухара Сити»', lat: 39.7656, lng: 64.4527 }, { name: 'Аэропорт Бухара', lat: 39.7750, lng: 64.4833 }] }, A);

  const routeSpec = [
    { name: 'Рустам Эргашев', car: ['Chevrolet', 'Lacetti', 'Белый', '80 H 515 AA', 2021], seats: 4, services: ['INTERCITY'] },
    { name: 'Олим Сафаров', car: ['Kia', 'Carnival', 'Чёрный', '80 J 909 BA', 2023], seats: 6, services: ['INTERCITY'] },
    { name: 'Фарход Юсупов', car: ['Chevrolet', 'Damas', 'Белый', '80 K 120 CA', 2022], seats: 7, services: ['LINE'], line: L1.id },
    { name: 'Шухрат Жураев', car: ['Chevrolet', 'Damas', 'Серебристый', '80 L 341 DA', 2021], seats: 7, services: ['LINE'], line: L2.id },
  ];
  const rd: any[] = [];
  for (const [i, d] of routeSpec.entries()) {
    const t0 = await login(`+99893${String(4430000 + i * 211).padStart(7, '0')}`, 'DRIVER');
    const t = await call('POST', '/driver/register', { name: d.name, licenseNumber: `AF${5501200 + i}`, services: d.services,
      car: { brand: d.car[0], model: d.car[1], color: d.car[2], plate: d.car[3], year: d.car[4], seats: d.seats } }, t0.accessToken);
    const me = await call('GET', '/me', undefined, t.accessToken);
    await call('PATCH', `/admin/drivers/${me.driver.id}`, { status: 'APPROVED', classes: ['ECONOMY'], services: d.services, lineId: d.line ?? null, seats: d.seats }, A);
    await grantLicense(t.accessToken, me.driver.id, A, `BX-${String(310500 + i * 977)}`);
    await call('POST', `/admin/drivers/${me.driver.id}/balance`, { amount: 200000, type: 'TOPUP', comment: 'Касса офиса' }, A);
    rd.push({ ...d, token: t.accessToken, id: me.driver.id });
  }
  const at = (h: number, m = 0, dayPlus = 0) => {
    // время Ташкента (UTC+5) сегодня/завтра; прошедшее сегодняшнее время — переносим на завтра
    const now = new Date();
    const local = new Date(now.getTime() + 5 * 3600_000);
    const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + dayPlus, h - 5, m));
    return (d.getTime() < now.getTime() + 20 * 60_000 ? new Date(d.getTime() + 86400_000) : d).toISOString();
  };
  const pk = (p: any) => ({ address: p.address, lat: p.lat, lng: p.lng });
  // выполненный рейс (создаётся первым, чтобы не пересечься с будущими рейсами водителя):
  // пассажир сел, рейс завершён — комиссия парка списана с баланса водителя
  {
    const t = await call('POST', '/route-driver/trips', { directionId: bs.id, departAt: new Date(Date.now() + 25 * 60_000).toISOString() }, rd[1].token);
    const b = await call('POST', '/routes/bookings', { directionId: bs.id, tripId: t.id, seats: [2], pickup: pk(P.ark) }, clients[7].token);
    await call('POST', `/route-driver/bookings/${b.id}/board`, undefined, rd[1].token);
    await call('POST', `/route-driver/trips/${t.id}/start`, undefined, rd[1].token);
    await call('POST', `/route-driver/trips/${t.id}/finish`, undefined, rd[1].token);
  }
  const tr1 = await call('POST', '/route-driver/trips', { directionId: bt.id, departAt: at(15, 0), comment: 'Выезд от Ляби-хауза, багажник свободен' }, rd[0].token);
  await call('POST', '/route-driver/trips', { directionId: bt.id, departAt: at(6, 30, 1), comment: 'Ранний выезд, к обеду в Ташкенте' }, rd[0].token);
  const tr2 = await call('POST', '/route-driver/trips', { directionId: bs.id, departAt: at(13, 30), wholeCarAllowed: true, comment: 'Минивэн, кондиционер' }, rd[1].token);
  await call('POST', '/route-driver/trips', { directionId: bt.id, departAt: at(8, 0, 2) }, rd[1].token).catch((e) => console.log(e.message));
  await call('POST', '/routes/bookings', { directionId: bt.id, tripId: tr1.id, seats: [2, 3], pickup: pk(P.univer), comment: 'Два чемодана' }, clients[0].token).catch((e) => console.log(e.message));
  await call('POST', '/routes/bookings', { directionId: bt.id, tripId: tr1.id, seats: [1], pickup: pk(P.lyabi) }, clients[1].token).catch((e) => console.log(e.message));
  await call('POST', '/routes/bookings', { directionId: bs.id, tripId: tr2.id, seats: [4, 5], pickup: pk(P.mall) }, clients[2].token).catch((e) => console.log(e.message));
  // заявки без рейса — видны водителям «Маршрута» и в панели «Заявки межгорода»
  await call('POST', '/routes/bookings', { directionId: bt.id, seatCount: 2, wantedAt: at(10, 0, 1), pickup: pk(P.bozor), comment: 'Можно чуть позже' }, clients[3].token).catch((e) => console.log(e.message));
  await call('POST', '/routes/bookings', { directionId: tb.id, wholeCar: true, wantedAt: at(8, 0, 2), pickup: { address: 'Ташкент, ст. м. Чиланзар', lat: 41.2756, lng: 69.2034 } }, clients[4].token).catch((e) => console.log(e.message));
  // линии: машины в пути, пассажиры с приложением и без
  const linePos = [{ lat: 39.7259, lng: 64.5443 }, { lat: 39.7602, lng: 64.4420 }];
  for (const [k, drv] of [rd[2], rd[3]].entries()) {
    await call('POST', '/route-driver/line/start', { forward: true }, drv.token);
    await call('POST', '/route-driver/location', linePos[k], drv.token);
  }
  await call('POST', '/route-driver/line/walk-in', { toStop: 4, count: 2 }, rd[2].token);
  const v1 = await call('GET', `/routes/lines/${L1.id}/vehicles?fromStop=2&toStop=5`, undefined, clients[5].token);
  if (v1.vehicles[0]) await call('POST', '/routes/lines/book', { tripId: v1.vehicles[0].tripId, fromStop: 2, toStop: 5, seatCount: 2 }, clients[5].token).catch((e) => console.log(e.message));
  const v2 = await call('GET', `/routes/lines/${L2.id}/vehicles?fromStop=1&toStop=3`, undefined, clients[6].token);
  if (v2.vehicles[0]) await call('POST', '/routes/lines/book', { tripId: v2.vehicles[0].tripId, fromStop: 1, toStop: 3, seatCount: 1 }, clients[6].token).catch((e) => console.log(e.message));
  // положение машин линий живёт 10 минут — обновляем, пока работает демо
  setInterval(() => [rd[2], rd[3]].forEach((d, k) => call('POST', '/route-driver/location', linePos[k], d.token).catch(() => null)), 60_000);

  // релизы приложений
  for (const app of ['driver', 'client', 'route']) {
    const form = new FormData();
    Object.entries({ app, platform: 'android', version: app === 'route' ? '1.0.0' : '1.2.0', build: app === 'route' ? '100' : '120', minBuild: app === 'route' ? '0' : '100',
      changelog: '[ДЕМО: файл-заглушка, не устанавливается] ' + (app === 'driver' ? 'Эфир заказов, режим «Домой», вывод денег через Telegram, голосовые подсказки'
        : app === 'route' ? 'Первая версия: межгород по местам и целиком, заявки пассажиров, городские линии с остановками'
        : 'Межгород и линии, привязка карты, SOS, заказ для другого человека, узбекский язык'),
      // заглушка — не настоящее приложение: в Telegram-группы её не отправляем никогда
      sendToTelegram: 'false' }).forEach(([k, v]) => form.append(k, v));
    form.append('file', new Blob([new Uint8Array(2_000_000)]), `taxipark-${app}.apk`); // заглушка APK для демонстрации
    await fetch(`${API}/api/admin/apps/releases`, { method: 'POST', headers: { Authorization: `Bearer ${A}` }, body: form });
  }

  // SMS-шлюз: два демонстрационных «телефона» (имитация приложения шлюза HTTP-опросом).
  // Способ отправки остаётся «Тестовый режим», чтобы коды входа были видны в приложениях; переключите на
  // «Свои телефоны» в разделе «SMS-шлюз» — и проверочные SMS будут «отправляться» этими имитаторами.
  const phones = [
    { name: 'Beeline · Samsung A15', st: { battery: 92, charging: true, signal: 4, simOperator: 'Beeline UZ', phoneModel: 'samsung SM-A155F', appVersion: '1.0.0' } },
    { name: 'Ucell · Redmi 12', st: { battery: 64, charging: true, signal: 3, simOperator: 'Ucell', phoneModel: 'Xiaomi 23053RN02Y', appVersion: '1.0.0' } },
  ];
  const gws: { token: string; st: any }[] = [];
  for (const ph of phones) {
    const g = await call('POST', '/admin/sms/gateways', { name: ph.name }, A);
    gws.push({ token: g.token, st: ph.st });
  }
  const gwCall = (g: { token: string }, method: string, path: string, body?: any) => fetch(`${API}/api${path}`, { method,
    headers: { 'Content-Type': 'application/json', 'X-Gateway-Token': g.token }, body: body ? JSON.stringify(body) : undefined })
    .then((r) => r.json()).catch(() => null);
  let turn = 0;
  const gwTick = async () => {
    turn++;
    for (const g of turn % 2 ? gws : [...gws].reverse()) { // по очереди, как распределяет сервер
      await gwCall(g, 'POST', '/sms-gateway/heartbeat', g.st);
      const jobs = (await gwCall(g, 'GET', '/sms-gateway/pull'))?.messages ?? [];
      for (const j of jobs) {
        await gwCall(g, 'POST', '/sms-gateway/report', { id: j.id, status: 'SENT' });
        await gwCall(g, 'POST', '/sms-gateway/report', { id: j.id, status: 'DELIVERED' });
      }
    }
  };
  await gwTick();
  // история отправок за сегодня: коды входа и уведомления «к вам едет машина»
  await call('PUT', '/admin/settings', { smsProvider: 'gateway' }, A);
  for (let i = 0; i < 6; i++) await call('POST', '/auth/otp/request', { phone: `+99893${String(4420010 + i * 37)}` }).catch(() => null);
  const notices = [
    ['+998934420047', 'SuperTaxi: к вам едет Белый Chevrolet Cobalt, 80 A 415 BA. Подача ~4 мин. Водитель Шерзод +998934410000'],
    ['+998934420121', 'SuperTaxi: к вам едет Серый Chevrolet Gentra, 80 B 217 CA. Подача ~6 мин. Водитель Бахтиёр +998934410137'],
    ['+998934420158', 'SuperTaxi: вас ожидает Чёрный Chevrolet Malibu, 80 C 777 AA. Водитель Азиз +998934410274'],
  ];
  for (const [ph, text] of notices) await call('POST', '/admin/sms/test', { phone: ph, text }, A);
  for (let i = 0; i < 3; i++) { await gwTick(); await sleep(500); }
  await call('PUT', '/admin/settings', { smsProvider: '' }, A);

  console.log(`DEMO READY: drivers ${drivers.length}, route drivers ${rd.length}, completed ${completed.length}`);
  // держим водителей на линии (иначе через 60 с без GPS они исчезают из поиска) и «телефоны» шлюза на связи
  setInterval(() => drivers.forEach((d) => d.sock.emit('driver:location', { ...d.pos, accuracy: 5 })), 15000);
  setInterval(() => { gwTick().catch(() => null); }, 5000);
}
main().catch((e) => { console.error(e); process.exit(1); });
