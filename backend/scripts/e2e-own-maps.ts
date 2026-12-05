// SuperTaxi 001, фаза «Свои карты» (FR-001–FR-004, Принцип I).
// Запуск: npm run e2e:own-maps — сервер с OSM_API_BASE=http://localhost:3997/nominatim и
// OSRM_API_BASE=http://localhost:3997/osrm (этот тест поднимает мок Nominatim и OSRM на 3997).
// Проверяет: OSM — карта по умолчанию, адреса плиток и стилей в /maps/config, запросы идут на свои серверы,
// язык ответа — язык пользователя, справочник мест идёт раньше Nominatim, пошаговые подсказки маршрута.
import http from 'http';
import 'dotenv/config';

const API = process.env.API_URL ?? 'http://localhost:3000';
const ADMIN = { phone: process.env.ADMIN_PHONE ?? '+998900000000', password: process.env.ADMIN_PASSWORD ?? 'admin12345' };
let failures = 0, passed = 0;
const ok = (c: any, m: string) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); c ? passed++ : failures++; };
const rnd = () => String(Math.floor(Math.random() * 1e9)).padStart(9, '0');

// ---- мок своих серверов: Nominatim (/nominatim/search, /nominatim/reverse) и OSRM (/osrm/route/v1/driving)
const seen: { path: string; lang: string | null; query: URLSearchParams }[] = [];
const mock = http.createServer((req, res) => {
  const u = new URL(req.url!, 'http://x');
  seen.push({ path: u.pathname, lang: (req.headers['accept-language'] as string) ?? null, query: u.searchParams });
  const send = (r: any) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(r)); };
  if (u.pathname === '/nominatim/search') return send([{ lat: '39.7101', lon: '64.5520', name: u.searchParams.get('accept-language') === 'uz' ? 'Buxoro vokzali' : 'Бухарский вокзал', display_name: 'Вокзал, Каган', address: { road: 'Вокзальная', town: 'Каган' } }]);
  if (u.pathname === '/nominatim/reverse') return send({ name: 'Ляби-хауз', display_name: 'Ляби-хауз, Бухара', address: { road: 'Накшбанди', house_number: '1', city: 'Бухара' } });
  if (u.pathname.startsWith('/osrm/route/v1/driving/')) return send({ code: 'Ok', routes: [{ distance: 12345.6, duration: 1080.2,
    geometry: { coordinates: [[64.4286, 39.7747], [64.49, 39.74], [64.552, 39.7101]] },
    legs: [{ steps: [
      { maneuver: { type: 'depart', location: [64.4286, 39.7747] }, name: 'Накшбанди', distance: 400, duration: 60 },
      { maneuver: { type: 'turn', modifier: 'right', location: [64.432, 39.776] }, name: 'Мустакиллик', distance: 11900, duration: 1000 },
      { maneuver: { type: 'arrive', location: [64.552, 39.7101] }, name: '', distance: 0, duration: 0 },
    ] }] }] });
  res.statusCode = 404; res.end('{}');
});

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

async function main() {
  await new Promise<void>((r) => mock.listen(3997, r));
  const A = (await call('POST', '/auth/login', ADMIN)).accessToken;
  // тест мог запускаться на базе, где карту уже переключали — вернуть значение по умолчанию
  await call('PUT', '/admin/maps', { provider: 'osm' }, A);
  // коды входа в ответе API — только с SMS-провайдером console (другие e2e могли переключить шлюз)
  await call('PUT', '/admin/settings', { smsProvider: 'console' }, A);

  console.log('\n1. Конфигурация карты');
  const cfg = await call('GET', '/maps/config');
  ok(cfg.provider === 'osm', 'карта по умолчанию — OpenStreetMap');
  ok(/\/tiles\/\{z\}\/\{x\}\/\{y\}\.mvt$/.test(cfg.tilesUrl), `свои векторные плитки: ${cfg.tilesUrl}`);
  ok(cfg.styleUrls?.light?.uz?.endsWith('/tiles/styles/light-uz.json') && cfg.styleUrls?.dark?.ru?.endsWith('/tiles/styles/dark-ru.json'),
    'стили MapLibre: светлый/тёмный × RU/UZ');
  ok(cfg.ownServers === true, 'сервер знает, что свои Nominatim и OSRM заданы');
  ok(!JSON.stringify(cfg).includes('openstreetmap.org'), 'в конфигурации нет адресов публичных серверов OSM');

  console.log('\n2. Поиск адресов и язык');
  const phone = `+99897${rnd().slice(0, 7)}`;
  const otp = await call('POST', '/auth/otp/request', { phone });
  const client = await call('POST', '/auth/otp/verify', { phone, code: otp.devCode, app: 'CLIENT' });
  seen.length = 0;
  const s1 = await call('GET', '/geo/osm/suggest?q=вокзал', undefined, client.accessToken);
  ok(seen.some((x) => x.path === '/nominatim/search'), 'подсказки адресов идут на свой Nominatim');
  ok(s1[0]?.title === 'Бухарский вокзал' && seen[0]?.query.get('accept-language') === 'ru', 'язык ответа — русский (язык пользователя)');
  await call('PATCH', '/me', { language: 'uz' }, client.accessToken);
  // кэш языка — 10 минут; новый пользователь с узбекским сразу
  const phone2 = `+99899${rnd().slice(0, 7)}`;
  const otp2 = await call('POST', '/auth/otp/request', { phone: phone2 });
  const clientUz = await call('POST', '/auth/otp/verify', { phone: phone2, code: otp2.devCode, app: 'CLIENT' });
  await call('PATCH', '/me', { language: 'uz' }, clientUz.accessToken);
  seen.length = 0;
  const s2 = await call('GET', '/geo/osm/suggest?q=vokzal', undefined, clientUz.accessToken);
  ok(s2[0]?.title === 'Buxoro vokzali' && /^uz/.test(seen[0]?.lang ?? ''), 'для пользователя с узбекским языком — ответ на узбекском');

  console.log('\n3. Справочник мест (ориентиры)');
  const name = `Колхозный базар ${rnd().slice(0, 4)}`;
  const place = await call('POST', '/admin/places', { nameRu: name, nameUz: `Kolxoz bozori ${name.slice(-4)}`, aliases: ['Центральный рынок'], lat: 39.7731, lng: 64.4152, kind: 'market' }, A);
  ok(place.id, 'оператор добавил место в справочник');
  const s3 = await call('GET', `/geo/osm/suggest?q=${encodeURIComponent(name)}`, undefined, client.accessToken);
  ok(s3[0]?.source === 'place' && s3[0]?.lat === 39.7731, 'место из справочника — первым в подсказках');
  const s4 = await call('GET', `/geo/osm/suggest?q=${encodeURIComponent('Центральный рынок')}`, undefined, client.accessToken);
  ok(s4.some((x: any) => x.source === 'place'), 'поиск по синониму места работает');
  await call('DELETE', `/admin/places/${place.id}`, undefined, A);

  console.log('\n4. Маршрут через свой OSRM');
  seen.length = 0;
  const r1 = await call('POST', '/geo/osm/route', { points: [{ lat: 39.7747, lng: 64.4286 }, { lat: 39.7101, lng: 64.5520 }] }, client.accessToken);
  ok(seen.some((x) => x.path.startsWith('/osrm/route/v1/driving/')) && r1.distanceM === 12346 && r1.points.length === 3, 'маршрут построен своим OSRM');
  ok(!('steps' in r1), 'без запроса подсказки манёвров не передаются (экономия трафика)');
  const r2 = await call('POST', '/geo/osm/route', { points: [{ lat: 39.7747, lng: 64.4286 }, { lat: 39.7101, lng: 64.5520 }], steps: true }, client.accessToken);
  ok(r2.steps?.length === 3 && r2.steps[1].type === 'turn' && r2.steps[1].modifier === 'right' && r2.steps[1].name === 'Мустакиллик',
    'пошаговые подсказки: «направо на Мустакиллик»');

  console.log('\n5. Проверки системы');
  const sys = await call('GET', '/admin/system', undefined, A).catch(() => null);
  const own = sys?.checks?.find((c: any) => c.id === 'ownmaps');
  ok(own?.ok === true, 'проверка «Свои серверы карт» в разделе «Система» — пройдена');

  mock.close();
  console.log(`\nИтог: ${passed} пройдено, ${failures} с ошибкой`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); mock.close(); process.exit(1); });
