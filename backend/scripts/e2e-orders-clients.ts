// SuperTaxi: «Заказы» и «Клиенты» в панели оператора. Запуск: npm run e2e:orders-clients.
// Список клиентов (только клиенты, верное число заказов), карточка звонящего, подсказки адреса без интернета,
// заказ по телефону (имя сохраняется, вторая машина на тот же номер, заблокированный клиент), список заказов
// (водитель, поиск по телефону с пробелами и по имени), водители на линии с позывным и именем.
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
const fails = async (p: Promise<any>) => { try { await p; return null; } catch (e: any) { return e; } };
async function login(phone: string, app: 'CLIENT' | 'DRIVER') {
  const r = await call('POST', '/auth/otp/request', { phone });
  return call('POST', '/auth/otp/verify', { phone, code: r.devCode, app });
}
const ADDR = `Махалля Тестовая-${rnd(4)}, дом 7`;
const FROM = { address: ADDR, lat: 39.7747, lng: 64.4286 };
const TO = { address: 'ул. Мустакиллик, 50', lat: 39.7600, lng: 64.4550 };

async function main() {
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  const before = await call('GET', '/admin/settings', undefined, A);
  await call('PUT', '/admin/settings', { requireTaxiLicense: false, requireDocs: false, minDriverBalance: 0 }, A);
  const tariff = (await call('GET', '/tariffs'))[0];

  console.log('\n1. Список клиентов');
  const phone = `+99891${rnd()}`;
  const c = await login(phone, 'CLIENT');
  const order1 = await call('POST', '/orders', { from: FROM, to: TO, tariffId: tariff.id, paymentMethod: 'CASH' }, c.accessToken);
  await call('POST', `/orders/${order1.id}/cancel`, { reason: 'тест' }, c.accessToken).catch(() => null);
  const dPhone = `+99894${rnd()}`;
  let d = await login(dPhone, 'DRIVER');
  d = await call('POST', '/driver/register', { name: `Водитель Тест ${rnd(3)}`, licenseNumber: `AC${rnd()}`,
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 C ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022 } }, d.accessToken);
  const all = await call('GET', '/admin/clients', undefined, A);
  ok(!all.some((x: any) => x.phone === dPhone || x.phone === ADMIN.phone), 'водители и администратор в списке клиентов не показываются');
  const me = (await call('GET', '/admin/clients', undefined, A, )).find((x: any) => x.phone === phone)
    ?? (await call('GET', `/admin/clients?search=${phone.slice(4)}`, undefined, A))[0];
  ok(me?.orders === 1, `у клиента верное число заказов: ${me?.orders} (ожидалось 1)`);
  ok(!!me?.lastOrderAt, 'показана дата последнего заказа');
  const bySpaces = await call('GET', `/admin/clients?search=${encodeURIComponent(`91 ${phone.slice(6, 9)} ${phone.slice(9)}`)}`, undefined, A);
  ok(bySpaces.some((x: any) => x.phone === phone), 'поиск клиента по номеру с пробелами');

  console.log('\n2. Карточка звонящего');
  const unknown = await call('GET', `/admin/clients/lookup?phone=${encodeURIComponent(`+99893${rnd()}`)}`, undefined, A);
  ok(unknown.client === null, 'новый номер — «новый клиент»');
  const known = await call('GET', `/admin/clients/lookup?phone=${encodeURIComponent(phone)}`, undefined, A);
  ok(known.client?.orders === 1 && known.recent.some((r: any) => r.address === ADDR), 'постоянный клиент: число заказов и его адреса для подсказок');

  console.log('\n3. Подсказки адреса');
  const sug = await call('GET', `/admin/address-suggest?q=${encodeURIComponent(ADDR.slice(0, 18))}`, undefined, A);
  ok(sug.items.some((x: any) => x.title === ADDR && x.source === 'history' && x.lat === FROM.lat),
    `адрес из прошлых заказов подсказывается с точкой на карте${sug.error ? ' (внешняя карта недоступна — местные подсказки всё равно есть)' : ''}`);

  console.log('\n4. Заказ по телефону');
  ok(known.client?.card === null, 'у клиента без привязанной карты оплата картой не предлагается');
  const o2 = await call('POST', '/admin/orders', { phone, name: 'Дилноза Тестова', from: FROM, to: TO, tariffId: tariff.id, paymentMethod: 'CASH', entrance: '2' }, A);
  ok(o2.client?.name === 'Дилноза Тестова', 'имя, введённое оператором, сохранено у существующего клиента');
  ok(o2.paymentMethod === 'CASH' && o2.entrance === '2', 'способ оплаты и подъезд из формы сохранены');
  const o3 = await call('POST', '/admin/orders', { phone, from: FROM, tariffId: tariff.id }, A);
  ok(o3.number > o2.number, 'оператор отправил вторую машину на тот же номер');
  const second = await fails(call('POST', '/orders', { from: FROM, tariffId: tariff.id, paymentMethod: 'CASH' }, c.accessToken));
  ok(second?.status === 409, 'клиент в приложении по-прежнему не может создать второй активный заказ');
  const lookup2 = await call('GET', `/admin/clients/lookup?phone=${encodeURIComponent(phone)}`, undefined, A);
  ok(lookup2.active.length === 2, 'карточка звонящего показывает оба активных заказа');
  const dId = (await call('GET', '/me', undefined, d.accessToken)).driver.id;
  await call('POST', '/admin/orders', { phone: dPhone, name: 'Не трогать', from: FROM, tariffId: tariff.id }, A)
    .then((o) => call('POST', `/admin/orders/${o.id}/cancel`, { reason: 'тест' }, A)).catch(() => null);
  const dMe = await call('GET', '/me', undefined, d.accessToken);
  ok(dMe.name !== 'Не трогать', 'имя водителя не меняется, если его номер ввели как телефон клиента');

  console.log('\n5. Список заказов и назначение');
  await call('PATCH', `/admin/drivers/${dId}`, { status: 'APPROVED', classes: [tariff.carClass] }, A);
  const s = io(API, { auth: { token: d.accessToken }, transports: ['websocket'] });
  await sleep(300);
  await call('POST', '/driver/online', {}, d.accessToken);
  s.emit('driver:location', { lat: 39.776, lng: 64.43, heading: 0, accuracy: 10 });
  await sleep(500);
  const online = await call('GET', '/admin/drivers/online', undefined, A);
  const mine = online.find((x: any) => x.driverId === dId);
  ok(mine?.callsign && mine?.name && mine?.plate, `водитель на линии виден с позывным, именем и номером машины (${[mine?.callsign, mine?.name, mine?.plate].join(' · ')})`);
  await call('POST', `/admin/orders/${o2.id}/assign`, { driverId: dId }, A);
  const list = await call('GET', `/admin/orders?search=${encodeURIComponent(`+998 ${phone.slice(4, 6)} ${phone.slice(6, 9)} ${phone.slice(9)}`)}`, undefined, A);
  const row = list.find((x: any) => x.id === o2.id);
  ok(!!row, 'поиск заказов по телефону с пробелами');
  ok(row?.driverCallsign === mine?.callsign && row?.driverName === mine?.name, 'в списке заказов показан водитель (позывной и имя)');
  const byName = await call('GET', `/admin/orders?search=${encodeURIComponent('Дилноза Тест')}`, undefined, A);
  ok(byName.some((x: any) => x.id === o2.id), 'поиск заказов по имени клиента');
  const view = await call('GET', `/admin/orders/${o2.id}`, undefined, A);
  ok(view.driver?.callsign === mine?.callsign, 'в карточке заказа есть позывной водителя');

  console.log('\n6. Заблокированный клиент');
  for (const o of [o2, o3]) await call('POST', `/admin/orders/${o.id}/cancel`, { reason: 'тест' }, A).catch(() => null);
  await call('PATCH', `/admin/clients/${known.client.id}`, { blocked: true, reason: 'тест блокировки' }, A);
  const blocked = await fails(call('POST', '/admin/orders', { phone, from: FROM, tariffId: tariff.id }, A));
  ok(blocked?.status === 403 && /Клиент заблокирован/.test(blocked.message), 'заказ на заблокированного клиента не создаётся, понятное сообщение');
  const blockedRow = (await call('GET', `/admin/clients?search=${phone.slice(4)}`, undefined, A))[0];
  ok(blockedRow?.blocked === true, 'в списке клиентов видно, что клиент заблокирован');
  const card = await call('GET', `/admin/clients/${known.client.id}`, undefined, A);
  ok(card.blocked && card.blockReason === 'тест блокировки' && card.blockedAt && card.blockedBy, 'карточка клиента: причина, когда и кем заблокирован');
  await call('PATCH', `/admin/clients/${known.client.id}`, { blocked: false }, A);
  const card2 = await call('GET', `/admin/clients/${known.client.id}`, undefined, A);
  ok(!card2.blocked && card2.blockReason === null, 'после разблокировки причина очищена');

  console.log('\n7. Карточка клиента');
  ok(card2.stats.total === 3 && card2.stats.cancelledByClient === 1 && card2.stats.byOperator === 2,
    `статистика: всего ${card2.stats.total}, отменил сам ${card2.stats.cancelledByClient}, через оператора ${card2.stats.byOperator}`);
  ok(card2.addresses.some((a: any) => a.address === ADDR) && card2.orders.length === 3, 'частые адреса и последние заказы');
  ok(card2.orders.some((o: any) => o.driverCallsign === mine?.callsign), 'в заказах клиента виден водитель');
  await call('PATCH', `/admin/clients/${known.client.id}/note`, { note: 'Звонить, не писать' }, A);
  const lk = await call('GET', `/admin/clients/${known.client.id}`, undefined, A);
  const lk2 = await call('GET', `/admin/clients/lookup?phone=${encodeURIComponent(phone)}`, undefined, A);
  ok(lk.operatorNote === 'Звонить, не писать' && lk2.client.operatorNote === 'Звонить, не писать', 'заметка оператора сохраняется и видна при заказе по телефону');
  const meClient = await call('GET', '/me', undefined, c.accessToken);
  ok(!('operatorNote' in meClient) && !('blockedById' in meClient), 'клиент не видит заметку операторов о себе');
  const byClient = await call('GET', `/admin/orders?clientId=${known.client.id}`, undefined, A);
  ok(byClient.length === 3 && byClient.every((o: any) => o.clientPhone === phone), 'список заказов фильтруется по клиенту');
  const notClient = await fails(call('GET', `/admin/clients/${dId}`, undefined, A));
  ok(notClient?.status === 404, 'карточка водителя через раздел клиентов не открывается');
  const opPhone = `+99895${rnd()}`;
  await call('POST', '/admin/staff', { phone: opPhone, name: 'Оператор Тест', password: 'oper12345', role: 'DISPATCHER' }, A).catch(() => null);
  const op = await call('POST', '/auth/login', { phone: opPhone, password: 'oper12345' }).catch(() => null);
  if (op) {
    ok((await fails(call('PATCH', `/admin/clients/${known.client.id}`, { blocked: true, reason: 'оператор' }, op.accessToken)))?.status === 403, 'оператор не может блокировать клиента');
    ok((await call('GET', `/admin/clients/${known.client.id}`, undefined, op.accessToken)).id === known.client.id, 'оператор открывает карточку клиента');
    console.log('\n8. Смена пароля сотрудника');
    ok((await fails(call('POST', '/me/password', { current: 'неверный', next: 'NovyiParol2026' }, op.accessToken)))?.status === 400, 'неверный текущий пароль — отказ');
    ok((await fails(call('POST', '/me/password', { current: 'oper12345', next: 'admin12345' }, op.accessToken)))?.status === 400, 'слишком простой пароль — отказ');
    await call('POST', '/me/password', { current: 'oper12345', next: 'NovyiParol2026' }, op.accessToken);
    ok((await fails(call('POST', '/auth/login', { phone: opPhone, password: 'oper12345' })))?.status >= 400, 'старый пароль больше не подходит');
    ok((await call('POST', '/auth/login', { phone: opPhone, password: 'NovyiParol2026' })).accessToken, 'вход с новым паролем');
    ok((await fails(call('POST', '/auth/refresh', { refreshToken: op.refreshToken })))?.status >= 400, 'старые входы (refresh-токены) отозваны');
  }
  ok((await fails(call('POST', '/me/password', { current: 'x', next: 'NovyiParol2026' }, c.accessToken)))?.status === 403, 'у клиента пароля нет — отказ');

  await call('POST', '/driver/offline', {}, d.accessToken).catch(() => null);
  s.close();
  await call('PUT', '/admin/settings', { requireTaxiLicense: before.requireTaxiLicense, requireDocs: before.requireDocs, minDriverBalance: before.minDriverBalance }, A);
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
