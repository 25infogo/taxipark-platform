// Сквозная проверка межгорода (места, вся машина, заявки) и городских линий (места по участкам, «+1», остановки).
// Запуск: npm run e2e:routes
import { io } from 'socket.io-client';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rnd = (n = 7) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, '0');

async function call(method: string, path: string, body?: any, token?: string, query?: Record<string, any>) {
  const qs = query ? `?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}` : '';
  const res = await fetch(`${API}/api${path}${qs}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} ${res.status} ${text}`), { status: res.status, text });
  return text ? JSON.parse(text) : null;
}
const fail = async (p: Promise<any>) => { try { await p; return { status: 200, text: '' }; } catch (e: any) { return { status: e.status, text: e.text ?? '' }; } };

async function login(app: 'CLIENT' | 'DRIVER') {
  const phone = `+99899${rnd()}`;
  const otp = await call('POST', '/auth/otp/request', { phone });
  return { phone, ...(await call('POST', '/auth/otp/verify', { phone, code: otp.devCode, app })) };
}
async function routeDriver(A: string, services: string[], seats: number, name: string) {
  let d = await login('DRIVER');
  d = { ...d, ...(await call('POST', '/driver/register', { name, licenseNumber: `AR${rnd()}`, services,
    car: { brand: 'Chevrolet', model: seats > 4 ? 'Damas' : 'Cobalt', color: 'Белый', plate: `80 R ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022, seats } }, d.accessToken)) };
  const id = (await call('GET', '/me', undefined, d.accessToken)).driver.id;
  return { ...d, id };
}

async function main() {
  const A = (await call('POST', '/auth/login', { phone: '+998900000000', password: 'admin12345' })).accessToken;
  // основные сценарии линии проверяем на машине с 2 местами; правило «линия — от 7 мест» — в разделе 8
  await call('PUT', '/admin/settings', { requireTaxiLicense: false, lineMinSeats: 2 }, A);

  console.log('\n1. Направления и водитель «Маршрута»');
  const dir = await call('POST', '/admin/routes/directions', { fromCity: `Ташкент-${rnd(3)}`, toCity: 'Бухара', fromLat: 41.2995, fromLng: 69.2401,
    toLat: 39.7747, toLng: 64.4286, distanceKm: 570, durationMin: 390, seatPrice: 180000, carPrice: 650000, frontSeatExtra: 20000, commissionPercent: 10 }, A);
  const rev = await call('POST', `/admin/routes/directions/${dir.id}/reverse`, {}, A);
  ok(rev.fromCity === 'Бухара' && rev.toLat === dir.fromLat && rev.seatPrice === 180000, 'оператор создал направление и обратное одной кнопкой');
  const D = await routeDriver(A, ['INTERCITY'], 4, 'Рустам Межгород');
  const when = new Date(Date.now() + 26 * 3600_000).toISOString();
  let r = await fail(call('POST', '/route-driver/trips', { directionId: dir.id, departAt: when }, D.accessToken));
  ok(r.status === 403 && /проверке/.test(r.text), 'до одобрения анкеты рейс опубликовать нельзя');
  await call('PATCH', `/admin/drivers/${D.id}`, { status: 'APPROVED' }, A);
  const me = await call('GET', '/route-driver/me', undefined, D.accessToken);
  ok(me.services.includes('INTERCITY') && !me.services.includes('TAXI') && me.car.seats === 4, 'анкета из приложения «Маршрут»: услуга «Межгород», 4 места');
  r = await fail(call('POST', '/driver/online', {}, D.accessToken));
  ok(r.status === 403 && /Маршрут/.test(r.text), 'в приложении такси такой водитель на линию не выходит (подсказка про «Маршрут»)');
  const trip = await call('POST', '/route-driver/trips', { directionId: dir.id, departAt: when, comment: 'Выезд от Чиланзара' }, D.accessToken);
  ok(trip.seatsTotal === 4 && trip.status === 'SCHEDULED', 'водитель опубликовал рейс на завтра');
  r = await fail(call('POST', '/route-driver/trips', { directionId: dir.id, departAt: new Date(Date.parse(when) + 3600_000).toISOString() }, D.accessToken));
  ok(r.status === 409, 'второй рейс на то же время нельзя');

  console.log('\n2. Пассажиры бронируют места');
  const date = new Date(Date.parse(when) + 5 * 3600_000).toISOString().slice(0, 10);
  const C1 = await login('CLIENT'), C2 = await login('CLIENT'), C3 = await login('CLIENT');
  const ds = io(API, { auth: { token: D.accessToken }, transports: ['websocket'] });
  const dEvents: any[] = []; ds.onAny((ev, x) => dEvents.push({ ev, x }));
  const c1s = io(API, { auth: { token: C1.accessToken }, transports: ['websocket'] });
  const c1Events: any[] = []; c1s.onAny((ev, x) => c1Events.push({ ev, x }));
  await sleep(400);
  let list = await call('GET', `/routes/directions/${dir.id}/trips`, undefined, C1.accessToken, { date });
  ok(list.trips[0]?.id === trip.id && list.trips[0].free === 4 && list.trips[0].wholeCarAvailable && list.trips[0].car.brand === 'Chevrolet', 'пассажир видит рейс: 4 свободных места, можно всю машину');
  const pickup = { address: 'Ташкент, Чиланзар 9', lat: 41.28, lng: 69.21 }, dropoff = { address: 'Бухара, ул. Мустакиллик 12', lat: 39.77, lng: 64.42 };
  const b1 = await call('POST', '/routes/bookings', { directionId: dir.id, tripId: trip.id, seats: [1], pickup, dropoff }, C1.accessToken);
  ok(b1.status === 'BOOKED' && b1.price === 200000 && b1.seats[0] === 1, 'переднее место: 180 000 + 20 000 доплата = 200 000');
  ok(dEvents.some((e) => e.ev === 'route:booking' && /мест 1/.test(e.x.message)), 'водитель получил уведомление о брони');
  r = await fail(call('POST', '/routes/bookings', { directionId: dir.id, tripId: trip.id, seats: [1], pickup }, C2.accessToken));
  ok(r.status === 409 && /занято/.test(r.text), 'занятое место повторно не продаётся');
  r = await fail(call('POST', '/routes/bookings', { directionId: dir.id, tripId: trip.id, wholeCar: true, pickup }, C2.accessToken));
  ok(r.status === 409, 'всю машину нельзя выкупить, если уже есть пассажир');
  // одновременно: два пассажира за последними местами
  const both = await Promise.allSettled([
    call('POST', '/routes/bookings', { directionId: dir.id, tripId: trip.id, seatCount: 2, pickup }, C2.accessToken),
    call('POST', '/routes/bookings', { directionId: dir.id, tripId: trip.id, seatCount: 2, pickup }, C3.accessToken),
  ]);
  const okB = both.filter((x) => x.status === 'fulfilled');
  ok(okB.length === 1, 'одновременная бронь последних мест — продано только одному (без двойной продажи)');
  const b2 = (okB[0] as any).value;
  ok(b2.seats.sort().join() === '2,3' && b2.price === 360000, 'без выбора мест — задние места, 2 × 180 000');
  list = await call('GET', `/routes/directions/${dir.id}/trips`, undefined, C3.accessToken, { date });
  ok(list.trips[0].free === 1 && list.trips[0].taken.join() === '1,2,3' && !list.trips[0].wholeCarAvailable, 'остаётся 1 место (№4)');

  console.log('\n3. Заявка без рейса и вся машина');
  const C4 = await login('CLIENT');
  const reqB = await call('POST', '/routes/bookings', { directionId: dir.id, wholeCar: true, pickup, dropoff,
    wantedAt: new Date(Date.now() + 50 * 3600_000).toISOString(), passengerName: 'Дилноза' }, C4.accessToken);
  ok(reqB.status === 'REQUESTED' && reqB.price === 650000 && reqB.wholeCar, 'заявка «вся машина» без рейса: 650 000');
  const D2 = await routeDriver(A, ['INTERCITY'], 4, 'Бахром Межгород');
  await call('PATCH', `/admin/drivers/${D2.id}`, { status: 'APPROVED' }, A);
  const reqs = await call('GET', '/route-driver/requests', undefined, D2.accessToken);
  ok(reqs.some((x: any) => x.id === reqB.id && x.client === 'Дилноза'), 'водители видят открытую заявку');
  const c4s = io(API, { auth: { token: C4.accessToken }, transports: ['websocket'] });
  const c4Events: any[] = []; c4s.onAny((ev, x) => c4Events.push({ ev, x }));
  await sleep(300);
  const taken = await Promise.allSettled([
    call('POST', `/route-driver/requests/${reqB.id}/take`, {}, D2.accessToken),
    call('POST', `/route-driver/requests/${reqB.id}/take`, {}, D.accessToken),
  ]);
  ok(taken.filter((x) => x.status === 'fulfilled').length === 1, 'заявку берёт только один водитель');
  await sleep(300);
  const tk = (await call('GET', `/routes/bookings/${reqB.id}`, undefined, C4.accessToken));
  ok(tk.status === 'BOOKED' && tk.seats.length === 4 && tk.driver?.car, 'пассажир получил водителя и машину');
  ok(c4Events.some((e) => e.ev === 'booking:update' && /Водитель найден/.test(e.x.message)), 'пассажиру пришло уведомление «Водитель найден»');

  console.log('\n4. Рейс: посадка, неявка, завершение, комиссия');
  const bal0 = (await call('GET', '/route-driver/me', undefined, D.accessToken)).balance;
  await call('POST', `/route-driver/bookings/${b1.id}/board`, {}, D.accessToken);
  await call('POST', `/route-driver/trips/${trip.id}/start`, {}, D.accessToken);
  const fin = await call('POST', `/route-driver/trips/${trip.id}/finish`, {}, D.accessToken);
  const st = Object.fromEntries(fin.bookings.map((b: any) => [b.id, b.status]));
  ok(st[b1.id] === 'DONE' && st[b2.id] === 'NO_SHOW' && fin.status === 'FINISHED', 'севший — выполнено, не севший — неявка');
  const bal1 = (await call('GET', '/route-driver/me', undefined, D.accessToken)).balance;
  ok(bal0 - bal1 === 20000, `комиссия 10% с выполненной брони: −${(bal0 - bal1).toLocaleString('ru-RU')} сум`);
  ok(c1Events.some((e) => e.ev === 'booking:update' && e.x.status === 'DONE'), 'пассажиру — «Поездка завершена»');

  console.log('\n5. Отмена рейса водителем — пассажир не теряет поездку');
  const t2 = (await call('GET', '/route-driver/trips', undefined, D2.accessToken)).find((t: any) => t.status === 'SCHEDULED');
  await call('POST', `/route-driver/trips/${t2.id}/cancel`, { reason: 'сломалась машина' }, D2.accessToken);
  const back = await call('GET', `/routes/bookings/${reqB.id}`, undefined, C4.accessToken);
  ok(back.status === 'REQUESTED' && !back.tripId, 'бронь вернулась в заявки для других водителей');
  await call('POST', `/admin/routes/requests/${reqB.id}/assign`, { driverId: D.id }, A);
  ok((await call('GET', `/routes/bookings/${reqB.id}`, undefined, C4.accessToken)).status === 'BOOKED', 'оператор назначил заявку другому водителю из панели');

  console.log('\n6. Линия: остановки, места по участкам');
  const line = await call('POST', '/admin/routes/lines', { number: `L${rnd(2)}`, name: 'Вокзал — Ляби-хауз — Рынок', color: '#16a34a', seatPrice: 3000, stops: [
    { name: 'Ж/д вокзал', lat: 39.7105, lng: 64.5524 }, { name: 'Площадь Мустакиллик', lat: 39.7600, lng: 64.4700 },
    { name: 'Ляби-хауз', lat: 39.7747, lng: 64.4286 }, { name: 'Рынок Бахоуддин', lat: 39.8010, lng: 64.4900 },
  ] }, A);
  const L = await routeDriver(A, ['LINE'], 2, 'Шухрат Линия');
  await call('PATCH', `/admin/drivers/${L.id}`, { status: 'APPROVED', lineId: line.id }, A);
  await call('POST', '/route-driver/location', { lat: 39.7106, lng: 64.5523 }, L.accessToken);
  const lt = await call('POST', '/route-driver/line/start', { forward: true }, L.accessToken);
  ok(lt.stops[0].current && lt.seatsTotal === 2, 'водитель начал проход по линии от вокзала (2 места)');
  const P1 = await login('CLIENT'), P2 = await login('CLIENT'), P3 = await login('CLIENT');
  let veh = await call('GET', `/routes/lines/${line.id}/vehicles`, undefined, P1.accessToken, { fromStop: 1, toStop: 2 });
  const v = veh.vehicles.find((x: any) => x.tripId === lt.id);
  ok(v && v.suits && v.free === 2 && v.etaMin >= 1 && v.towards === 'Рынок Бахоуддин', `пассажир видит машину: 2 места, подход ~${v?.etaMin} мин`);
  const vb = await call('GET', `/routes/lines/${line.id}/vehicles`, undefined, P1.accessToken, { fromStop: 2, toStop: 1 });
  ok(!vb.vehicles.find((x: any) => x.tripId === lt.id).suits, 'машина в обратную сторону помечена как неподходящая');
  const lb1 = await call('POST', '/routes/lines/book', { tripId: lt.id, fromStop: 1, toStop: 2, seatCount: 2 }, P1.accessToken);
  ok(lb1.status === 'BOOKED' && lb1.price === 6000, 'P1 забронировал 2 места Мустакиллик → Ляби-хауз (2 × 3 000)');
  r = await fail(call('POST', '/routes/lines/book', { tripId: lt.id, fromStop: 1, toStop: 3 }, P2.accessToken));
  ok(r.status === 409, 'на этом участке мест больше нет');
  const lb2 = await call('POST', '/routes/lines/book', { tripId: lt.id, fromStop: 2, toStop: 3, seatCount: 2 }, P2.accessToken);
  ok(lb2.status === 'BOOKED', 'а после Ляби-хауза те же места снова продаются (P2: Ляби-хауз → Рынок)');
  r = await fail(call('POST', '/route-driver/line/walk-in', { toStop: 1, count: 1 }, L.accessToken));
  ok(r.status === 200, 'пассажир без приложения на вокзале до Мустакиллик: водитель нажал «+1»');
  r = await fail(call('POST', '/route-driver/line/walk-in', { toStop: 2, count: 2 }, L.accessToken));
  ok(r.status === 409, '«+1» не даёт продать больше мест, чем есть на участке');
  // машина доезжает до Мустакиллик (GPS) — пассажир без приложения вышел, P1 садится
  await call('POST', '/route-driver/location', { lat: 39.7601, lng: 64.4701 }, L.accessToken);
  let cur = await call('GET', '/route-driver/line', undefined, L.accessToken);
  ok(cur.stopIdx === 1 && cur.stops[1].pickups === 2, 'по GPS отмечено прибытие на остановку; к посадке 2 пассажира');
  await call('POST', `/route-driver/bookings/${lb1.id}/board`, {}, L.accessToken);
  r = await fail(call('POST', '/routes/lines/book', { tripId: lt.id, fromStop: 0, toStop: 1 }, P3.accessToken));
  ok(r.status === 400 && /проехала/.test(r.text), 'нельзя забронировать уже пройденную остановку');
  await call('POST', '/route-driver/line/stop', { stopIdx: 2 }, L.accessToken);
  cur = await call('GET', '/route-driver/line', undefined, L.accessToken);
  const s1 = cur.bookings.find((b: any) => b.id === lb1.id)?.status;
  ok(s1 === 'DONE', 'на Ляби-хаузе P1 вышел — бронь выполнена');
  // P2 не вышел к машине: водитель уезжает с Ляби-хауза к рынку
  await call('POST', '/route-driver/line/stop', { stopIdx: 3 }, L.accessToken);
  const p2 = await call('GET', `/routes/bookings/${lb2.id}`, undefined, P2.accessToken);
  ok(p2.status === 'NO_SHOW', 'P2 не сел — машина проехала остановку, бронь закрыта (неявка)');
  ok((await call('GET', '/route-driver/line', undefined, L.accessToken)) === null, 'на конечной проход завершается автоматически');
  const lbal = (await call('GET', '/route-driver/me', undefined, L.accessToken)).balance;
  ok(lbal === -900, `комиссия с линии: 10% от 6 000 + 3 000 = ${-lbal} сум`);

  console.log('\n7. Панель');
  const stt = await call('GET', '/admin/routes/stats', undefined, A);
  ok(stt.bookings >= 6 && stt.intercity >= 3 && stt.line >= 3, `сводка дня: броней ${stt.bookings}, межгород ${stt.intercity}, линия ${stt.line}`);
  const at = await call('GET', '/admin/routes/trips', undefined, A, { date });
  ok(at.trips.some((t: any) => t.id === trip.id && t.driver.name === 'Рустам Межгород'), 'рейсы дня в панели с водителем');
  const one = await call('GET', `/admin/routes/trips/${trip.id}`, undefined, A);
  ok(one.id === trip.id && Array.isArray(one.bookings) && Array.isArray(one.taken) && one.driver.phone, 'карточка рейса в панели: пассажиры, места, водитель');
  const ab = await call('GET', '/admin/routes/bookings', undefined, A, { kind: 'LINE' });
  ok(ab.some((b: any) => b.client === 'без приложения'), 'журнал броней показывает пассажиров без приложения');
  r = await fail(call('POST', '/admin/routes/lines', { number: 'X', name: 'Одна остановка', seatPrice: 3000, stops: [{ name: 'А', lat: 1, lng: 1 }] }, A));
  ok(r.status === 400, 'линия меньше чем из 2 остановок не сохраняется');

  console.log('\n8. Заказы только своим водителям: такси / межгород / линия (7 мест)');
  await call('PUT', '/admin/settings', { lineMinSeats: 7 }, A);
  {
    const x = await login('DRIVER');
    r = await fail(call('POST', '/driver/register', { name: 'Шесть Мест', licenseNumber: `AR${rnd()}`, services: ['LINE'],
      car: { brand: 'Chevrolet', model: 'Damas', color: 'Белый', plate: `80 Q ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022, seats: 6 } }, x.accessToken));
    ok(r.status === 400 && /7 пассажирских/.test(r.text), 'анкета: линия на машине с 6 местами не принимается');
  }
  const L7 = await routeDriver(A, ['LINE'], 7, 'Седьмой Линейный');
  ok(!!L7.id, 'анкета: линия на 7-местной машине принята');
  r = await fail(call('PATCH', `/admin/drivers/${L7.id}`, { seats: 6 }, A));
  ok(r.status === 400 && /у этой машины 6/.test(r.text), 'панель: линейному водителю нельзя поставить меньше 7 мест');
  r = await fail(call('PATCH', `/admin/drivers/${D.id}`, { services: ['INTERCITY', 'LINE'], lineId: line.id }, A));
  ok(r.status === 400, 'панель: линию нельзя подключить 4-местной машине межгорода');
  r = await fail(call('POST', '/route-driver/line/start', { forward: true }, L.accessToken));
  ok(r.status === 403 && /7 пассажирских/.test(r.text), 'водитель линии на 2-местной машине не выходит на линию, когда порог 7 мест');
  const T = await login('DRIVER');
  const T2 = { ...T, ...(await call('POST', '/driver/register', { name: 'Таксист Обычный', licenseNumber: `AR${rnd()}`,
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 T ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022 } }, T.accessToken)) };
  const tId = (await call('GET', '/me', undefined, T2.accessToken)).driver.id;
  await call('PATCH', `/admin/drivers/${tId}`, { status: 'APPROVED' }, A);
  r = await fail(call('GET', '/route-driver/requests', undefined, T2.accessToken));
  ok(r.status === 403, 'водитель такси не видит заявки межгорода');
  const ts = io(API, { auth: { token: T2.accessToken }, transports: ['websocket'] });
  const isub = io(API, { auth: { token: D.accessToken }, transports: ['websocket'] });
  await sleep(400);
  const tAck: any = await ts.timeout(3000).emitWithAck('routes:subscribe', {}).catch(() => null);
  const iAck: any = await isub.timeout(3000).emitWithAck('routes:subscribe', {}).catch(() => null);
  ok(tAck?.ok === false && iAck?.ok === true, 'уведомления о заявках межгорода: таксисту — нет, водителю межгорода — да');
  ts.close(); isub.close();
  r = await fail(call('POST', '/admin/routes/trips', { directionId: dir.id, driverId: tId, departAt: new Date(Date.now() + 30 * 3600_000).toISOString() }, A));
  ok(r.status === 403 && /Межгород не подключён/.test(r.text), 'оператор не может дать рейс межгорода водителю такси');
  const anyOrder = (await call('GET', '/admin/orders', undefined, A))?.[0] ?? (await call('GET', '/admin/orders', undefined, A))?.items?.[0];
  if (anyOrder?.id) {
    r = await fail(call('POST', `/admin/orders/${anyOrder.id}/assign`, { driverId: D.id }, A));
    ok(r.status === 400 && /не работает в такси/.test(r.text), 'заказ такси нельзя назначить водителю межгорода');
  } else ok(true, '(нет заказов такси в базе — проверка назначения пропущена)');

  await call('PUT', '/admin/settings', { requireTaxiLicense: true, lineMinSeats: 7 }, A);
  await call('PATCH', `/admin/routes/directions/${dir.id}`, { active: false }, A);
  await call('PATCH', `/admin/routes/directions/${rev.id}`, { active: false }, A);
  await call('PATCH', `/admin/routes/lines/${line.id}`, { active: false }, A);
  [ds, c1s, c4s].forEach((s) => s.close());
  console.log(`\nИтого: ${passed} ✓, ${failures} ✗`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error('\nОШИБКА:', e.message); process.exit(1); });
