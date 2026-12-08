// SuperTaxi: допуск водителя на линию по документам и лицензии. Запуск: npm run e2e:admission.
// Понятная причина отказа (какие фото не загружены, какие на проверке, какие отклонены и почему), код и раздел
// приложения для исправления; «Одобрить все»; отказ в лицензии или необязательном фото не закрывает документы.
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
const ADMIN = { phone: process.env.ADMIN_PHONE ?? '+998900000000', password: process.env.ADMIN_PASSWORD ?? 'admin12345' };
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const rnd = (n = 7) => String(Math.floor(Math.random() * 1e9)).padStart(9, '0').slice(0, n);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const REQUIRED = ['LICENSE_FRONT', 'LICENSE_BACK', 'TECH_PASSPORT_FRONT', 'CAR_FRONT', 'CAR_BACK', 'CAR_LEFT', 'CAR_RIGHT', 'SELFIE'];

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
async function upload(token: string, type: string) {
  const form = new FormData();
  form.append('file', new Blob([PNG], { type: 'image/png' }), `${type}.png`);
  const r = await fetch(`${API}/api/driver/documents/${type}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  if (!r.ok) throw new Error(`upload ${type}: ${r.status} ${await r.text()}`);
  return r.json();
}
async function submitLicense(token: string) {
  const form = new FormData();
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'license.png');
  form.append('number', `AA ${rnd(6)}`);
  form.append('expiresAt', new Date(Date.now() + 200 * 86400_000).toISOString().slice(0, 10));
  const r = await fetch(`${API}/api/driver/taxi-license`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  if (!r.ok) throw new Error(`license: ${r.status} ${await r.text()}`);
}

async function main() {
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  const before = await call('GET', '/admin/settings', undefined, A);
  await call('PUT', '/admin/settings', { requireDocs: true, requireTaxiLicense: true, minDriverBalance: 0 }, A);
  const phone = `+99894${rnd()}`;
  const otp = await call('POST', '/auth/otp/request', { phone });
  let d = await call('POST', '/auth/otp/verify', { phone, code: otp.devCode, app: 'DRIVER' });
  d = await call('POST', '/driver/register', { name: 'Допуск Тестов', licenseNumber: `AD${rnd()}`,
    car: { brand: 'Chevrolet', model: 'Nexia', color: 'Белый', plate: `80 D ${rnd(3)} ${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}${'ABCDEFGHKLMNPRSTUXYZ'[Math.floor(Math.random() * 20)]}`, year: 2021 } }, d.accessToken);
  const T = d.accessToken;
  const id = (await call('GET', '/me', undefined, T)).driver.id;
  await call('PATCH', `/admin/drivers/${id}`, { status: 'APPROVED', classes: ['ECONOMY'] }, A);

  console.log('\n1. Без документов');
  let a = await call('GET', '/driver/admission', undefined, T);
  const miss = a.blockers.find((b: any) => b.code === 'DOCS_MISSING');
  ok(!a.canGoOnline && miss?.action === 'documents' && /0 из 8/.test(miss.message) && /селфи/.test(miss.message),
    `понятная причина: «${miss?.message}»`);
  ok(a.blockers.some((b: any) => b.code === 'LICENSE' && b.action === 'license'), 'вторая причина — лицензия, с переходом в раздел «Лицензия»');
  const e1 = await fails(call('POST', '/driver/online', {}, T));
  ok(e1?.status === 403 && e1.json?.code === 'DOCS_MISSING' && e1.json?.action === 'documents' && e1.json?.blockers?.length === 2,
    'выход на линию: отказ с кодом, разделом приложения и списком всех причин');

  console.log('\n2. Фото загружены — на проверке');
  for (const t of REQUIRED.slice(0, 5)) await upload(T, t);
  a = await call('GET', '/driver/admission', undefined, T);
  ok(/5 из 8/.test(a.blockers.find((b: any) => b.code === 'DOCS_MISSING')?.message ?? ''), 'счётчик загруженных фото: 5 из 8');
  for (const t of REQUIRED.slice(5)) await upload(T, t);
  await upload(T, 'CAR_INTERIOR');
  a = await call('GET', '/driver/admission', undefined, T);
  ok(a.blockers.some((b: any) => b.code === 'DOCS_PENDING' && b.action === null), 'все загружены → «на проверке у оператора»');
  const drv = (await call('GET', '/admin/drivers', undefined, A)).find((x: any) => x.id === id);
  ok(drv?.docsStatus === 'PENDING', 'в панели статус «на проверке»');

  console.log('\n3. Отказ в фото и лицензии');
  const docs = await call('GET', `/admin/drivers/${id}/documents`, undefined, A);
  const selfie = docs.find((x: any) => x.type === 'SELFIE');
  await call('PATCH', `/admin/documents/${selfie.id}`, { status: 'REJECTED', comment: 'лицо не видно' }, A);
  a = await call('GET', '/driver/admission', undefined, T);
  const rej = a.blockers.find((b: any) => b.code === 'DOCS_REJECTED');
  ok(rej?.action === 'documents' && /селфи \(лицо не видно\)/.test(rej.message), `причина отказа видна водителю: «${rej?.message}»`);
  await upload(T, 'SELFIE');
  await submitLicense(T);
  await call('POST', `/admin/drivers/${id}/taxi-license`, { status: 'REJECTED', comment: 'не читается' }, A);
  const interior = docs.find((x: any) => x.type === 'CAR_INTERIOR');
  await call('PATCH', `/admin/documents/${interior.id}`, { status: 'REJECTED', comment: 'темно' }, A);
  const r = await call('POST', `/admin/drivers/${id}/documents/approve-all`, {}, A);
  ok(r.docsStatus === 'APPROVED', 'оператор одобрил все фото → документы одобрены, несмотря на отказ в лицензии');
  const list2 = await call('GET', `/admin/drivers/${id}/documents`, undefined, A);
  ok(list2.find((x: any) => x.type === 'TAXI_LICENSE')?.status === 'REJECTED', '«Одобрить все» не трогает лицензию — её проверяют отдельно');
  await call('PATCH', `/admin/documents/${interior.id}`, { status: 'REJECTED', comment: 'темно' }, A);
  a = await call('GET', '/driver/admission', undefined, T);
  ok(!a.blockers.some((b: any) => b.code.startsWith('DOCS')), 'отказ в необязательном фото («салон») не закрывает выход на линию');
  ok(a.blockers.length === 1 && a.blockers[0].code === 'LICENSE' && /не читается/.test(a.blockers[0].message), 'осталась только лицензия, с причиной отказа');

  console.log('\n4. Всё одобрено');
  await submitLicense(T);
  await call('POST', `/admin/drivers/${id}/taxi-license`, { status: 'APPROVED' }, A);
  a = await call('GET', '/driver/admission', undefined, T);
  ok(a.canGoOnline && a.blockers.length === 0, 'препятствий нет');
  const on = await call('POST', '/driver/online', {}, T);
  ok(on?.online === true || on?.ok || on, 'водитель вышел на линию');
  await call('POST', '/driver/offline', {}, T).catch(() => null);

  await call('PUT', '/admin/settings', { requireDocs: before.requireDocs, requireTaxiLicense: before.requireTaxiLicense, minDriverBalance: before.minDriverBalance }, A);
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
