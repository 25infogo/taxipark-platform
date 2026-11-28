// Проверка переключателя карт (Яндекс ↔ Google), серверных геосервисов Google, учёта расхода и кнопки «Обновления».
// Запуск: npm run e2e:maps — сервер с GOOGLE_API_BASE=http://localhost:3998 (этот тест поднимает мок Google на 3998).
import http from 'http';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const rnd = (n = 7) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, '0');
const KEY = 'AIzaTestServerKey000000000000000000000';

// ---- мок Google: Places, Geocoding, Routes
const seen: { path: string; key: string | null; body: any }[] = [];
const mock = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    const u = new URL(req.url!, 'http://x');
    const key = (req.headers['x-goog-api-key'] as string) ?? u.searchParams.get('key');
    let body: any = {};
    try { body = JSON.parse(data || '{}'); } catch { /* GET */ }
    seen.push({ path: u.pathname, key, body });
    const send = (code: number, r: any) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(r)); };
    if (key !== KEY) return send(403, { error: { message: 'API key not valid' } });
    if (u.pathname === '/v1/places:autocomplete') return send(200, { suggestions: [
      { placePrediction: { placeId: 'ChIJ_LyabiHauz_0001', structuredFormat: { mainText: { text: 'Ляби-хауз' }, secondaryText: { text: 'Бухара' } } } },
    ] });
    if (u.pathname.startsWith('/v1/places/')) return send(200, { location: { latitude: 39.7747, longitude: 64.4286 }, shortFormattedAddress: 'Ляби-хауз, Бухара' });
    if (u.pathname === '/maps/api/geocode/json') {
      if (u.searchParams.get('latlng')) return send(200, { status: 'OK', results: [{ formatted_address: 'улица Накшбанди 25, Бухара, Узбекистан',
        address_components: [{ long_name: 'улица Бахоуддина Накшбанди', types: ['route'] }, { long_name: '25', types: ['street_number'] }] }] });
      return send(200, { status: 'OK', results: [{ formatted_address: 'Ляби-хауз, Бухара, Узбекистан', geometry: { location: { lat: 39.7747, lng: 64.4286 } } }] });
    }
    if (u.pathname === '/directions/v2:computeRoutes')
      // «_p~iF~ps|U_ulLnnqC_mqNvxq`@» — пример кодированной линии из документации Google (3 точки)
      return send(200, { routes: [{ distanceMeters: 12345, duration: '1080s', polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' } }] });
    send(404, { error: { message: 'not found' } });
  });
});

async function call(method: string, path: string, body?: any, token?: string, query?: Record<string, any>) {
  const qs = query ? `?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}` : '';
  const res = await fetch(`${API}/api${path}${qs}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} ${res.status} ${text}`), { status: res.status, text });
  return text ? JSON.parse(text) : null;
}
const status = async (p: Promise<any>) => { try { await p; return 200; } catch (e: any) { return e.status; } };

async function main() {
  await new Promise<void>((r) => mock.listen(3998, r));
  const A = (await call('POST', '/auth/login', { phone: '+998900000000', password: 'admin12345' })).accessToken;
  await call('PUT', '/admin/maps', { provider: 'yandex', googleServerKey: '', googleMonthlyCap: 50000, googleTraffic: false }, A);
  const phone = `+99890${rnd()}`;
  const otp = await call('POST', '/auth/otp/request', { phone });
  const C = (await call('POST', '/auth/otp/verify', { phone, code: otp.devCode, app: 'CLIENT' })).accessToken;

  console.log('\n1. Переключатель');
  let cfg = await call('GET', '/maps/config');
  ok(cfg.provider === 'yandex' && cfg.center?.lat, 'по умолчанию Яндекс; конфигурация доступна приложениям без входа');
  ok(await status(call('PUT', '/admin/maps', { provider: 'google' }, A)) === 400, 'без серверного ключа Google включить нельзя');
  ok(await status(call('PUT', '/admin/maps', { provider: 'google' }, C)) === 403, 'клиент не может менять настройки карт');
  await call('PUT', '/admin/maps', { googleServerKey: 'AIzaWRONG', googleJsKey: 'AIzaBrowserKey123' }, A);
  let t = await call('POST', '/admin/maps/test', {}, A);
  ok(!t.ok && /not valid/.test(t.checks[0].detail), `неверный ключ: проверка показывает ошибку Google («${t.checks[0].detail}»)`);
  await call('PUT', '/admin/maps', { googleServerKey: KEY }, A);
  t = await call('POST', '/admin/maps/test', {}, A);
  ok(t.ok && /12\.3 км/.test(t.checks[1].detail), `верный ключ: ${t.checks.map((c: any) => c.detail).join('; ')}`);
  const adm = await call('GET', '/admin/maps', undefined, A);
  ok(adm.googleServerKey === 'AIzaTe…0000' && !JSON.stringify(adm).includes(KEY), 'серверный ключ хранится скрыто, в панели — только маска');
  const allSettings = await call('GET', '/admin/settings', undefined, A);
  ok(!JSON.stringify(allSettings).includes(KEY), 'ключ не попадает в общие настройки');
  await call('PUT', '/admin/maps', { provider: 'google' }, A);
  cfg = await call('GET', '/maps/config');
  ok(cfg.provider === 'google' && cfg.googleJsKey === 'AIzaBrowserKey123' && !JSON.stringify(cfg).includes(KEY), 'включён Google: панели отдаётся только браузерный ключ');

  console.log('\n2. Геосервисы через сервер');
  const sug = await call('GET', '/geo/suggest', undefined, C, { q: 'Ляби', session: 'sess1', lat: 39.77, lng: 64.43 });
  ok(sug[0]?.placeId === 'ChIJ_LyabiHauz_0001' && sug[0].title === 'Ляби-хауз', 'подсказки адресов (Places Autocomplete)');
  const ac = seen.find((x) => x.path === '/v1/places:autocomplete')!;
  ok(ac.body.includedRegionCodes?.[0] === 'uz' && ac.body.sessionToken === 'sess1' && ac.key === KEY, 'поиск ограничен Узбекистаном, сессия передаётся, ключ — с сервера');
  const pl = await call('GET', '/geo/place/ChIJ_LyabiHauz_0001', undefined, C, { session: 'sess1' });
  ok(pl.lat === 39.7747 && pl.address === 'Ляби-хауз, Бухара', 'координаты выбранного адреса (Place Details)');
  const rev = await call('GET', '/geo/reverse', undefined, C, { lat: 39.775, lng: 64.43 });
  ok(rev.address === 'улица Бахоуддина Накшбанди, 25', `адрес по точке на карте: «${rev.address}»`);
  const rt = await call('POST', '/geo/route', { points: [{ lat: 39.7747, lng: 64.4286 }, { lat: 39.7105, lng: 64.5524 }] }, C);
  ok(rt.distanceM === 12345 && rt.durationS === 1080 && rt.points.length === 3 && Math.abs(rt.points[0].lat - 38.5) < 1e-6, 'маршрут: длина, время, линия декодирована');
  ok(seen.filter((x) => x.path === '/directions/v2:computeRoutes').at(-1)!.body.routingPreference === 'TRAFFIC_UNAWARE', 'без пробок — дешёвый SKU Essentials');
  ok(await status(call('GET', '/geo/suggest', undefined, undefined, { q: 'Ляби' })) === 401, 'без входа геосервисы недоступны (ключ не расходуют посторонние)');

  console.log('\n3. Расход и защита от перерасхода');
  let u = (await call('GET', '/admin/maps', undefined, A)).usage;
  const cnt = (sku: string) => u.rows.find((r: any) => r.sku === sku).count;
  ok(cnt('autocomplete') >= 1 && cnt('placeDetails') >= 1 && cnt('routes') >= 2 && cnt('geocoding') >= 2, 'панель считает запросы по каждому SKU');
  ok(u.cost === 0, 'в пределах бесплатных лимитов оценка $0');
  await call('PUT', '/admin/maps', { googleMonthlyCap: u.total }, A);
  ok(await status(call('GET', '/geo/reverse', undefined, C, { lat: 39.77, lng: 64.43 })) === 429, 'месячный предел достигнут — запросы к Google остановлены (429)');
  await call('PUT', '/admin/maps', { googleMonthlyCap: 50000 }, A);
  ok(await status(call('GET', '/geo/reverse', undefined, C, { lat: 39.77, lng: 64.43 })) === 200, 'предел увеличен — работает снова');

  console.log('\n4. Кнопка «Обновления»');
  const up = await call('GET', '/admin/system/updates', undefined, A, { force: 1 });
  ok(typeof up.count === 'number' && up.security && Array.isArray(up.security.critical) && up.version, `сводка: версия ${up.version}, замечаний ${up.count}`);
  ok(await status(call('GET', '/admin/system/updates', undefined, C)) === 403, 'сводка обновлений — только администратору');

  await call('PUT', '/admin/maps', { provider: 'yandex', googleServerKey: '' }, A);
  mock.close();
  console.log(`\nИтого: ${passed} ✓, ${failures} ✗`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error('\nОШИБКА:', e.message); process.exit(1); });
