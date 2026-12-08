// 003-driver-radio: «Рация». Запуск: npm run e2e:radio.
// Проверяет: оператор → общий эфир (все водители и операторы); оператор → один водитель (другой не получает);
// водитель → диспетчер; водитель в общий эфир — только при radioDriversToAll; чужой личный канал недоступен (история и файл);
// короткое/не аудио/выключенная рация отклоняются; файл отдаётся участникам с правильным типом.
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
const fail = async (p: Promise<any>) => { try { await p; return 200; } catch (e: any) { return e.status ?? 0; } };
async function login(phone: string, app: 'CLIENT' | 'DRIVER') {
  const r = await call('POST', '/auth/otp/request', { phone });
  return call('POST', '/auth/otp/verify', { phone, code: r.devCode, app });
}
/** Минимальный «m4a»: сервер проверяет сигнатуру ftyp. */
const M4A = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypM4A \0\0\0\0M4A mp42isom'), Buffer.alloc(400, 1)]);
async function send(token: string, fields: Record<string, string>, data: Buffer = M4A) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([new Uint8Array(data)], { type: 'audio/mp4' }), 'msg.m4a');
  const res = await fetch(`${API}/api/radio/messages`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`radio → ${res.status}: ${text}`), { status: res.status });
  return JSON.parse(text);
}
async function newDriver(A: string, name: string) {
  let d = await login(`+99893${rnd().slice(0, 7)}`, 'DRIVER');
  d = await call('POST', '/driver/register', { name, licenseNumber: `RD${rnd().slice(0, 7)}`,
    car: { brand: 'Chevrolet', model: 'Cobalt', color: 'Белый', plate: `80 R ${rnd().slice(0, 3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2022 } }, d.accessToken);
  const id = (await call('GET', '/me', undefined, d.accessToken)).driver.id;
  await call('PATCH', `/admin/drivers/${id}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);
  return { token: d.accessToken as string, id: id as string };
}

async function main() {
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  const before = await call('GET', '/admin/settings', undefined, A);
  await call('PUT', '/admin/settings', { smsProvider: 'console', radioEnabled: true, radioDriversToAll: false, radioMaxSec: 60 }, A);
  const d1 = await newDriver(A, 'Рация Один');
  const d2 = await newDriver(A, 'Рация Два');
  const got: Record<string, any[]> = { a: [], d1: [], d2: [] };
  const sa = io(API, { auth: { token: A }, transports: ['websocket'] });
  const s1 = io(API, { auth: { token: d1.token }, transports: ['websocket'] });
  const s2 = io(API, { auth: { token: d2.token }, transports: ['websocket'] });
  sa.on('radio:message', (m) => got.a.push(m)); s1.on('radio:message', (m) => got.d1.push(m)); s2.on('radio:message', (m) => got.d2.push(m));
  await sleep(600);

  console.log('\n1. Оператор → общий эфир');
  const t0 = Date.now();
  const m1 = await send(A, { channel: 'ALL', durationMs: '2300' });
  for (let i = 0; i < 40 && !(got.d1.some((m) => m.id === m1.id) && got.d2.some((m) => m.id === m1.id)); i++) await sleep(50);
  ok(got.d1.some((m) => m.id === m1.id) && got.d2.some((m) => m.id === m1.id), `оба водителя получили сообщение за ${Date.now() - t0} мс`);
  ok(m1.fromStaff && m1.fromName === 'Диспетчер' && m1.durationMs === 2300, 'подпись «Диспетчер» и длительность');

  console.log('\n2. Оператор → один водитель');
  const m2 = await send(A, { channel: 'DRIVER', driverId: d1.id, durationMs: '1500' });
  await sleep(500);
  ok(got.d1.some((m) => m.id === m2.id) && !got.d2.some((m) => m.id === m2.id), 'получил только адресат, второй водитель — нет');

  console.log('\n3. Водитель → диспетчер');
  const m3 = await send(d1.token, { channel: 'DRIVER', durationMs: '1800' });
  await sleep(500);
  ok(got.a.some((m) => m.id === m3.id && m.fromCallsign && m.fromName === 'Рация Один'), `операторы получили ответ с позывным ${m3.fromCallsign}`);
  ok(!got.d2.some((m) => m.id === m3.id), 'другой водитель ответ не получил');
  const chans = await call('GET', '/radio/channels', undefined, A);
  ok(chans.some((c: any) => c.driverId === d1.id), 'канал водителя появился в списке каналов оператора');

  console.log('\n4. Доступ и ограничения');
  ok(await fail(send(d1.token, { channel: 'ALL', durationMs: '1500' })) === 403, 'водитель не может говорить в общий эфир, пока это выключено');
  await call('PUT', '/admin/settings', { radioDriversToAll: true }, A);
  const m4 = await send(d2.token, { channel: 'ALL', durationMs: '1500' });
  ok(m4.channel === 'ALL', 'после включения настройки водитель говорит в общий эфир');
  const hist2 = await call('GET', '/radio/messages?channel=DRIVER', undefined, d2.token);
  ok(!hist2.some((m: any) => m.id === m2.id || m.id === m3.id), 'в истории второго водителя нет чужого личного канала');
  ok(await fail(call('GET', `/radio/messages?channel=DRIVER&driverId=${d1.id}`, undefined, d2.token)) === 403, 'запрос чужого канала → 403');
  const r403 = await fetch(`${API}/api/radio/messages/${m2.id}/audio?token=${d2.token}`);
  ok(r403.status === 403, 'файл чужого личного сообщения не отдаётся → 403');
  const r200 = await fetch(`${API}/api/radio/messages/${m2.id}/audio?token=${d1.token}`);
  ok(r200.status === 200 && r200.headers.get('content-type') === 'audio/mp4', 'адресат получает файл (audio/mp4)');
  const hist = await call('GET', '/radio/messages?channel=ALL', undefined, d1.token);
  ok(hist.some((m: any) => m.id === m1.id), 'общий эфир есть в истории (для пропущенных сообщений)');
  ok(await fail(send(A, { channel: 'ALL', durationMs: '300' })) === 400, 'нажатие короче 0,5 с не отправляется');
  ok(await fail(send(A, { channel: 'ALL', durationMs: '2000' }, Buffer.from('<script>alert(1)</script>'.repeat(20)))) === 400, 'не аудио отклоняется');
  ok(await fail(send(A, { channel: 'ALL', durationMs: '90000' })) === 400, 'длиннее лимита отклоняется');
  const client = await login(`+99891${rnd().slice(0, 7)}`, 'CLIENT');
  ok(await fail(call('GET', '/radio/messages?channel=ALL', undefined, client.accessToken)) === 403, 'пассажиру рация недоступна');
  await call('PUT', '/admin/settings', { radioEnabled: false }, A);
  ok(await fail(send(A, { channel: 'ALL', durationMs: '1500' })) === 403, 'выключенная в настройках рация не отправляет');

  sa.close(); s1.close(); s2.close();
  await call('PUT', '/admin/settings', { smsProvider: before.smsProvider, radioEnabled: true, radioDriversToAll: false }, A);
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
