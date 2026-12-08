// Приложения по категориям и загрузка сборок с GitHub. Запуск: npm run e2e:apps-github
// (API запущен с GITHUB_API_URL=http://localhost:3998 GITHUB_TOKEN=test GITHUB_REPO=t/r — скрипт поднимает поддельный GitHub).
// Проверяет: новые APK из ветки apk-builds публикуются (склейка частей), повтор той же сборки пропускается,
// /download показывает категории «Пассажирам / Водителям / Сотрудникам парка», файл скачивается целиком,
// служебные приложения не отправляются в Telegram-группы, неверный токен — понятная ошибка.
import http from 'http';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
const ADMIN = { phone: process.env.ADMIN_PHONE ?? '+998900000000', password: process.env.ADMIN_PASSWORD ?? 'admin12345' };
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };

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

const apk = (tag: string, size: number) => Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from(tag), Buffer.alloc(size, 7)]);
async function main() {
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  const existing = await call('GET', '/admin/apps/releases', undefined, A);
  const maxBuild = Math.max(3000, ...existing.map((r: any) => r.build));
  const run = maxBuild - 3000 + 1;
  // поддельная ветка apk-builds: клиент — двумя частями, водитель, оператор, шлюз
  const client = apk('client', 300_000), driver = apk('driver', 1000), operator = apk('operator', 2000), gateway = apk('gateway', 500);
  let authFail = false;
  const files: Record<string, Buffer> = {
    'README.txt': Buffer.from(`Сборка ${run} от 2026-12-06 09:00 UTC\nВерсия: 1.3.${run % 100}\nСервер: http://192.168.1.5:3000\n`),
    'taxipark-client.apk.part-00': client.subarray(0, 150_000), 'taxipark-client.apk.part-01': client.subarray(150_000),
    'taxipark-driver.apk': driver, 'taxipark-operator.apk': operator, 'sms-gateway.apk': gateway, 'something-else.txt': Buffer.from('x'),
  };
  const gh = http.createServer((req, res) => {
    if (authFail || req.headers.authorization !== 'Bearer test') { res.writeHead(401).end(); return; }
    const u = new URL(req.url!, 'http://x');
    const m = /^\/repos\/t\/r\/contents\/?(.*)$/.exec(u.pathname);
    if (!m || u.searchParams.get('ref') !== 'apk-builds') { res.writeHead(404).end(); return; }
    const name = decodeURIComponent(m[1]);
    if (!name) { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(Object.keys(files).map((n) => ({ name: n, type: 'file' })))); return; }
    if (!files[name]) { res.writeHead(404).end(); return; }
    res.writeHead(200).end(files[name]);
  }).listen(3998);

  console.log('\n1. Загрузка сборок с GitHub');
  const st = await call('GET', '/admin/apps/github', undefined, A);
  ok(st.configured && st.repo === 't/r', 'сервер видит настройку GITHUB_TOKEN и репозиторий');
  const r1 = await call('POST', '/admin/apps/github/sync', {}, A);
  ok(!r1.error, `без ошибок${r1.error ? `: ${r1.error}` : ''}`);
  ok(['client', 'driver', 'operator', 'gateway'].every((a) => r1.published.includes(a)), `опубликованы: ${r1.published.join(', ')}`);
  ok(r1.build === run + 3000 && r1.version === `1.3.${run % 100}`, `сборка ${r1.build}, версия ${r1.version} из README.txt`);
  const dl = Buffer.from(await (await fetch(`${API}/download/client.apk`)).arrayBuffer());
  ok(dl.equals(client), `клиентский APK из двух частей склеен и скачивается целиком (${dl.length} байт)`);
  const op = await fetch(`${API}/download/operator.apk`);
  ok(op.ok && op.headers.get('content-disposition')?.includes('supertaxi-operator'), 'приложение оператора скачивается со страницы');
  const r2 = await call('POST', '/admin/apps/github/sync', {}, A);
  ok(!r2.published.length && r2.skipped.length === 4, 'повторная загрузка той же сборки ничего не публикует');
  const st2 = await call('GET', '/admin/apps/github', undefined, A);
  ok(st2.last?.build === run + 3000, 'панель видит время и результат последней загрузки');

  console.log('\n2. Страница /download по категориям');
  const page = await (await fetch(`${API}/download`)).text();
  ok(['Пассажирам', 'Водителям', 'Сотрудникам парка'].every((c) => page.includes(c)), 'есть категории: Пассажирам, Водителям, Сотрудникам парка');
  ok(['SuperTaxi Оператор', 'SuperTaxi SMS-шлюз', 'SuperTaxi Водитель'].every((c) => page.includes(c)), 'карточки оператора, SMS-шлюза и водителя');
  ok(page.includes('/download/operator.apk') && page.includes('/download/gateway.apk'), 'ссылки на APK оператора и шлюза');

  console.log('\n3. Ограничения');
  const rel = await call('GET', '/admin/apps/releases', undefined, A);
  const opRel = rel.find((x: any) => x.app === 'operator');
  const tg = await call('POST', `/admin/apps/releases/${opRel.id}/telegram`, {}, A).then(() => 200, (e) => e.status);
  ok(tg === 400, 'приложение оператора не отправляется в Telegram-группы водителей и клиентов');
  authFail = true;
  files['README.txt'] = Buffer.from(`Сборка ${run + 1}\nВерсия: 1.3.9\n`);
  const r3 = await call('POST', '/admin/apps/github/sync', {}, A);
  ok(/GITHUB_TOKEN/.test(r3.error ?? ''), `неверный токен — понятная ошибка: «${r3.error}»`);

  gh.close();
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
