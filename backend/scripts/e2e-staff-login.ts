// SuperTaxi: смена логина и пароля сотрудника в панели («Безопасность»). Запуск: npm run e2e:staff-login.
// Логин меняется только с паролем, занятый номер — отказ, старые входы отзываются,
// повторный seed (start-windows.bat при каждом запуске) не возвращает заводские логин и пароль.
import 'dotenv/config';
import { execSync } from 'child_process';

const API = process.env.API_URL ?? 'http://localhost:3000';
const ADMIN = { phone: process.env.ADMIN_PHONE ?? '+998900000000', password: process.env.ADMIN_PASSWORD ?? 'admin12345' };
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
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
const fails = async (p: Promise<any>) => { try { await p; return null; } catch (e: any) { return e; } };
const login = (phone: string, password: string) => call('POST', '/auth/login', { phone, password });

async function main() {
  const admin = await login(ADMIN.phone, ADMIN.password);
  // отдельный администратор для теста, чтобы не трогать основной вход
  const p1 = `+998${rnd()}`, p2 = `+998${rnd()}`, pass = 'Test-pass-12345';
  await call('POST', '/admin/staff', { phone: p1, name: 'Тест логин', password: pass, role: 'ADMIN' }, admin.accessToken);
  const s = await login(p1, pass);
  ok(s.accessToken, 'новый сотрудник входит');

  ok((await fails(call('POST', '/me/login', { phone: p2, password: 'wrong' }, s.accessToken)))?.status === 400, 'неверный пароль — отказ');
  ok((await fails(call('POST', '/me/login', { phone: '998123', password: pass }, s.accessToken)))?.status === 400, 'неверный формат номера — отказ');
  ok((await fails(call('POST', '/me/login', { phone: ADMIN.phone, password: pass }, s.accessToken)))?.status === 409, 'номер занят другим пользователем — 409');
  ok((await fails(call('POST', '/me/login', { phone: p1, password: pass }, s.accessToken)))?.status === 400, 'тот же номер — отказ');

  const r = await call('POST', '/me/login', { phone: p2, password: pass }, s.accessToken);
  ok(r.phone === p2, 'логин изменён');
  ok((await fails(login(p1, pass)))?.status === 401, 'старый логин больше не входит');
  const s2 = await login(p2, pass);
  ok(s2.accessToken, 'новый логин входит');
  ok((await call('GET', '/me', undefined, s2.accessToken)).phone === p2, '/me показывает новый логин');
  ok((await fails(call('POST', '/auth/refresh', { refreshToken: s.refreshToken })))?.status >= 400, 'старый вход (refresh) отозван');

  // клиент не может менять логин через этот раздел
  const cp = `+998${rnd()}`;
  const otp = await call('POST', '/auth/otp/request', { phone: cp }).catch(() => null);
  if (otp?.devCode) {
    const c = await call('POST', '/auth/otp/verify', { phone: cp, code: otp.devCode }).catch(() => null);
    if (c?.accessToken) ok((await fails(call('POST', '/me/login', { phone: `+998${rnd()}`, password: 'x' }, c.accessToken)))?.status === 403, 'клиенту смена логина запрещена');
  }

  // повторный seed не создаёт заводского администратора и не сбрасывает пароль
  await call('POST', '/me/password', { current: pass, next: 'Another-pass-777' }, s2.accessToken);
  if (process.env.SEED_CMD !== 'skip') {
    execSync(process.env.SEED_CMD ?? 'node dist/seed.js', { stdio: 'ignore' });
    ok((await login(p2, 'Another-pass-777')).accessToken, 'после повторного seed новый пароль сотрудника сохранился');
    ok((await login(ADMIN.phone, ADMIN.password)).accessToken, 'основной администратор после seed входит как прежде');
  }

  console.log(`\nИтого: ${passed} пройдено, ${failures} ошибок`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
