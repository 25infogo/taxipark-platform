// Карты: переключатель OpenStreetMap ↔ Яндекс ↔ Google и серверные геосервисы.
//
// SuperTaxi 001 (Принцип I): по умолчанию — OpenStreetMap с собственными серверами (векторные плитки Protomaps,
// OSRM, Nominatim; адреса — OSM_API_BASE, маршруты — OSRM_API_BASE, плитки — настройка tilesUrl).
// Яндекс и Google — платная опция: администратор включает и выключает их в панели «Карты» в любой момент.
//
// Яндекс: приложения работают с MapKit напрямую, админ-панель — с JS API 2.1 (ключ из настроек или .env).
// Google: карта в приложениях — Maps SDK (ключ Android/iOS вшивается при сборке), а маршруты, поиск адресов
// и геокодер идут через этот сервер — серверный ключ Google не попадает в приложения, считается расход,
// действует месячный предел запросов (googleMonthlyCap) и ограничение частоты на пользователя.
import {
  BadRequestException, Body, Controller, Delete, Get, HttpException, HttpStatus, Injectable, Logger, Module, Param, Post, Put, Query,
} from '@nestjs/common';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, ValidateNested, ArrayMaxSize, ArrayMinSize } from 'class-validator';
import { Type } from 'class-transformer';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb, RedisService, SettingsService } from '../common/infra';
import { and, eq, ilike, or, sql } from 'drizzle-orm';
import { places, users } from '../db/schema';
import { RealtimeService } from '../core/realtime';
import { decryptCard as decrypt, encryptCard as encrypt } from '../finance/payout';

// Цены Google Maps Platform (USD за 1000 запросов сверх бесплатного месячного лимита каждого SKU) — для оценки в панели.
export const GOOGLE_SKUS: Record<string, { label: string; free: number; per1000: number }> = {
  autocomplete: { label: 'Подсказки адресов (Autocomplete)', free: 10000, per1000: 2.83 },
  placeDetails: { label: 'Координаты выбранного адреса (Place Details Essentials)', free: 10000, per1000: 5 },
  geocoding: { label: 'Геокодер (адрес ↔ точка)', free: 10000, per1000: 5 },
  routes: { label: 'Маршруты (Compute Routes Essentials)', free: 10000, per1000: 5 },
  routesTraffic: { label: 'Маршруты с пробками (Compute Routes Pro)', free: 5000, per1000: 10 },
  dynamicMaps: { label: 'Загрузки карты в админ-панели (Dynamic Maps)', free: 10000, per1000: 7 },
};
const BOX = { sw: [39.3, 63.6], ne: [40.4, 65.6] }; // Бухарская область — приоритет поиска
const CENTER = { lat: 39.7747, lng: 64.4286 };

class PointDto { @IsNumber() @Min(-90) @Max(90) lat: number; @IsNumber() @Min(-180) @Max(180) lng: number; }
class RouteDto {
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => PointDto) points: PointDto[];
  @IsOptional() @IsBoolean() steps?: boolean; // пошаговые подсказки манёвров (экран заказа водителя)
}
class PlaceDto {
  @IsOptional() @IsString() @MaxLength(120) nameRu?: string;
  @IsOptional() @IsString() @MaxLength(120) nameUz?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) @ArrayMaxSize(20) aliases?: string[];
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
  @IsOptional() @IsString() @MaxLength(40) kind?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

/** Свои картографические серверы заданы? Без них в режиме OSM используются публичные серверы OpenStreetMap,
 *  чьи правила запрещают нагрузку коммерческого приложения — это видно в «Системе» и в панели. */
export const ownOsmConfigured = () => !!process.env.OSM_API_BASE && !!process.env.OSRM_API_BASE;
class MapsSettingsDto {
  @IsOptional() @IsIn(['yandex', 'google', 'osm']) provider?: 'yandex' | 'google' | 'osm';
  @IsOptional() @IsString() @MaxLength(100) yandexJsKey?: string;
  @IsOptional() @IsString() @MaxLength(100) googleJsKey?: string;
  @IsOptional() @IsString() @MaxLength(100) googleServerKey?: string; // '' — удалить
  @IsOptional() @IsBoolean() googleTraffic?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) googleMonthlyCap?: number;
}

/** Декодирование encoded polyline Google в точки. */
export function decodePolyline(s: string) {
  const pts: { lat: number; lng: number }[] = [];
  let i = 0, lat = 0, lng = 0;
  while (i < s.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b: number;
      do { b = s.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += d; else lng += d;
    }
    pts.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return pts;
}

@Injectable()
export class GoogleGeoService {
  private log = new Logger('GoogleGeo');
  private keyCache: { v: string | null; at: number } = { v: null, at: 0 };
  constructor(private settings: SettingsService, private redis: RedisService, private rt: RealtimeService, @InjectDb() private db: DB) {}

  /** Язык ответов геокодера — язык пользователя (ru/uz), кэш в Redis на 10 минут. */
  async userLang(userId?: string): Promise<'ru' | 'uz'> {
    if (!userId) return 'ru';
    const k = `geo:lang:${userId}`;
    const cached = await this.redis.get(k);
    if (cached === 'ru' || cached === 'uz') return cached;
    const [u] = await this.db.select({ l: users.language }).from(users).where(eq(users.id, userId));
    const lang = u?.l === 'uz' ? 'uz' : 'ru';
    await this.redis.set(k, lang, 'EX', 600);
    return lang;
  }

  private month = () => new Date().toISOString().slice(0, 7);

  async serverKey(): Promise<string | null> {
    if (Date.now() - this.keyCache.at < 30_000) return this.keyCache.v;
    const enc = await this.settings.getSecret('googleServerKey');
    let v: string | null = null;
    try { v = enc ? decrypt(enc) : null; } catch { v = null; }
    this.keyCache = { v: v ?? process.env.GOOGLE_MAPS_SERVER_KEY ?? null, at: Date.now() };
    return this.keyCache.v;
  }
  async setServerKey(key: string) {
    await this.settings.setSecret('googleServerKey', key ? encrypt(key.trim()) : null);
    this.keyCache.at = 0;
  }

  async usage() {
    const raw = await this.redis.hgetall(`geo:usage:${this.month()}`);
    const rows = Object.entries(GOOGLE_SKUS).map(([sku, p]) => {
      const count = Number(raw?.[sku] ?? 0);
      const cost = Math.max(0, count - p.free) / 1000 * p.per1000;
      return { sku, label: p.label, count, free: p.free, per1000: p.per1000, cost: Math.round(cost * 100) / 100 };
    });
    return { month: this.month(), rows, total: rows.reduce((a, r) => a + r.count, 0), cost: Math.round(rows.reduce((a, r) => a + r.cost, 0) * 100) / 100 };
  }

  async count(sku: keyof typeof GOOGLE_SKUS, n = 1) {
    const k = `geo:usage:${this.month()}`;
    await this.redis.hincrby(k, sku, n);
    await this.redis.expire(k, 100 * 86400);
  }

  /** Перед платным запросом: месячный предел и частота на пользователя. */
  private async guard(userId?: string) {
    const s = await this.settings.get();
    if (s.googleMonthlyCap > 0) {
      const raw = await this.redis.hgetall(`geo:usage:${this.month()}`);
      const total = Object.values(raw ?? {}).reduce((a, v) => a + Number(v), 0);
      if (total >= s.googleMonthlyCap) {
        if (await this.redis.set(`geo:capalert:${this.month()}`, '1', 'EX', 86400, 'NX'))
          this.rt.toAdmins('maps:alert', { message: `Исчерпан месячный предел запросов Google Maps (${s.googleMonthlyCap}). Увеличьте его в разделе «Карты» или переключитесь на Яндекс.` });
        throw new HttpException('Поиск адресов временно недоступен. Выберите точку на карте', HttpStatus.TOO_MANY_REQUESTS);
      }
    }
    if (userId) {
      const k = `geo:rate:${userId}:${Math.floor(Date.now() / 60_000)}`;
      const n = await this.redis.incr(k);
      if (n === 1) await this.redis.expire(k, 120);
      if (n > 90) throw new HttpException('Слишком много запросов к карте, подождите минуту', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async call(url: string, init: RequestInit & { fieldMask?: string } = {}) {
    const key = await this.serverKey();
    if (!key) throw new BadRequestException('Не указан серверный ключ Google Maps (раздел «Карты»)');
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key };
    if (init.fieldMask) headers['X-Goog-FieldMask'] = init.fieldMask;
    // GOOGLE_API_BASE — подмена адресов Google для тестов (scripts/e2e-maps.ts)
    if (process.env.GOOGLE_API_BASE) url = url.replace(/^https:\/\/[^/]+/, process.env.GOOGLE_API_BASE);
    const res = await fetch(url.includes('maps.googleapis.com') || process.env.GOOGLE_API_BASE && url.includes('/maps/api/') ? `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}` : url,
      { ...init, headers: { ...headers, ...(init.headers as any) } });
    const json: any = await res.json().catch(() => ({}));
    const err = json?.error?.message ?? (json?.status && !['OK', 'ZERO_RESULTS'].includes(json.status) ? `${json.status}: ${json.error_message ?? ''}` : null);
    if (!res.ok || err) {
      this.log.warn(`Google ${res.status}: ${err}`);
      throw new HttpException(`Google Maps: ${err ?? res.status}`, HttpStatus.BAD_GATEWAY);
    }
    return json;
  }

  /** Подсказки адресов (Places API New, Autocomplete). sessionToken объединяет подсказки и выбор адреса в одну сессию. */
  async suggest(q: string, near: { lat?: number; lng?: number }, session: string | undefined, userId?: string) {
    if (q.trim().length < 2) return [];
    await this.guard(userId);
    const center = near.lat && near.lng ? { latitude: near.lat, longitude: near.lng } : { latitude: CENTER.lat, longitude: CENTER.lng };
    const r = await this.call('https://places.googleapis.com/v1/places:autocomplete', {
      method: 'POST',
      body: JSON.stringify({ input: q, languageCode: 'ru', includedRegionCodes: ['uz'], sessionToken: session,
        locationBias: { circle: { center, radius: 50000 } } }),
    });
    await this.count('autocomplete');
    return (r.suggestions ?? []).filter((x: any) => x.placePrediction).slice(0, 8).map((x: any) => ({
      placeId: x.placePrediction.placeId,
      title: x.placePrediction.structuredFormat?.mainText?.text ?? x.placePrediction.text?.text,
      subtitle: x.placePrediction.structuredFormat?.secondaryText?.text ?? null,
    }));
  }

  /** Координаты выбранной подсказки (только поля уровня Essentials — дешевле). */
  async place(placeId: string, session: string | undefined, userId?: string) {
    if (!/^[\w-]{10,300}$/.test(placeId)) throw new BadRequestException('Неверный placeId');
    await this.guard(userId);
    const r = await this.call(`https://places.googleapis.com/v1/places/${placeId}?languageCode=ru${session ? `&sessionToken=${encodeURIComponent(session)}` : ''}`,
      { method: 'GET', fieldMask: 'location,shortFormattedAddress,formattedAddress' });
    await this.count('placeDetails');
    return { address: r.shortFormattedAddress ?? r.formattedAddress, lat: r.location.latitude, lng: r.location.longitude };
  }

  /** Адрес → точка (одна строка, для диспетчера и проверки ключа). */
  async geocode(q: string, userId?: string) {
    await this.guard(userId);
    const r = await this.call(`https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(q)}&language=ru&region=uz`
      + `&bounds=${BOX.sw[0]},${BOX.sw[1]}|${BOX.ne[0]},${BOX.ne[1]}`);
    await this.count('geocoding');
    const g = r.results?.[0];
    if (!g) return null;
    return { address: String(g.formatted_address).replace(/, Узбекистан$/, ''), lat: g.geometry.location.lat, lng: g.geometry.location.lng };
  }

  // ---------- OpenStreetMap: бесплатно и без ключа (Nominatim — адреса, OSRM — маршруты).
  // Публичные серверы OSM рассчитаны на умеренную нагрузку: при росте парка поднимите свои (OSM_API_BASE, OSRM_API_BASE).
  private async osmLimit(userId?: string) {
    if (!userId) return;
    const k = `geo:osm:${userId}:${Math.floor(Date.now() / 60_000)}`;
    const n = await this.redis.incr(k);
    if (n === 1) await this.redis.expire(k, 120);
    if (n > 60) throw new HttpException('Слишком много запросов к поиску адресов, подождите минуту', HttpStatus.TOO_MANY_REQUESTS);
  }

  private async osmGet(url: string, lang: 'ru' | 'uz' = 'ru'): Promise<any> {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'SuperTaxi/1.0 (taxi dispatcher)', Accept: 'application/json', 'Accept-Language': lang === 'uz' ? 'uz,ru' : 'ru,uz' },
        signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new HttpException(`Сервис карт OpenStreetMap ответил ошибкой ${res.status}`, HttpStatus.BAD_GATEWAY);
      return await res.json();
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw new HttpException('Сервис карт OpenStreetMap недоступен (нет интернета на сервере?)', HttpStatus.BAD_GATEWAY);
    }
  }

  private nominatim(path: string) { return `${process.env.OSM_API_BASE ?? 'https://nominatim.openstreetmap.org'}${path}`; }

  /** «улица, дом, махалля» из ответа Nominatim вместо длинной строки со страной и индексом. */
  private osmTitle(r: any) {
    const a = r.address ?? {};
    const street = [a.road ?? a.pedestrian ?? a.neighbourhood ?? a.suburb, a.house_number].filter(Boolean).join(', ');
    const title = r.name || street || String(r.display_name).split(', ')[0];
    const place = a.city ?? a.town ?? a.village ?? a.county ?? '';
    return { title, subtitle: [street !== title ? street : '', place].filter(Boolean).join(', ') || null };
  }

  /** Справочник популярных мест (ориентиры, которые плохо ищутся в OSM): совпадение по названию RU/UZ или синониму. */
  async placesSearch(q: string, limit: number, lang: 'ru' | 'uz' = 'ru') {
    const like = `%${q.trim().replace(/[%_\\]/g, '')}%`;
    const rows = await this.db.select().from(places).where(and(eq(places.active, true), or(
      ilike(places.nameRu, like), ilike(places.nameUz, like),
      sql`exists (select 1 from unnest(${places.aliases}) a where a ilike ${like})`,
    ))).limit(limit);
    return rows.map((p) => ({
      title: lang === 'uz' ? p.nameUz : p.nameRu, subtitle: lang === 'uz' ? p.nameRu : p.nameUz,
      lat: p.lat, lng: p.lng, source: 'place' as const,
    }));
  }

  /** Адреса из прошлых заказов парка («откуда» и «куда»): работают без интернета, самые частые — первыми. */
  async historySearch(q: string, limit: number) {
    const like = `%${q.trim().replace(/[%_\\]/g, '')}%`;
    const rows = (await this.db.execute(sql`
      select address, (array_agg(lat order by at desc))[1] as lat, (array_agg(lng order by at desc))[1] as lng, count(*)::int as n
      from (select from_address address, from_lat lat, from_lng lng, created_at at from orders where from_address ilike ${like}
            union all
            select to_address, to_lat, to_lng, created_at from orders where to_address ilike ${like} and to_lat is not null) t
      group by address order by n desc, max(at) desc limit ${limit}`)).rows as { address: string; lat: number; lng: number; n: number }[];
    return rows.map((r) => ({ title: r.address, subtitle: `заказов по адресу: ${r.n}`, lat: Number(r.lat), lng: Number(r.lng), source: 'history' as const }));
  }

  private async osmSearch(q: string, limit: number, lang: 'ru' | 'uz' = 'ru') {
    const own = await this.placesSearch(q, limit, lang);
    if (own.length >= limit) return own;
    const box = `&viewbox=${BOX.sw[1]},${BOX.ne[0]},${BOX.ne[1]},${BOX.sw[0]}`;
    const url = (bounded: boolean) => this.nominatim(`/search?format=jsonv2&addressdetails=1&limit=${limit}&countrycodes=uz&accept-language=${lang}&q=${encodeURIComponent(q)}${box}${bounded ? '&bounded=1' : ''}`);
    let list: any[];
    try {
      list = await this.osmGet(url(true), lang);                   // сначала Бухарская область
      if (!list.length) list = await this.osmGet(url(false), lang); // затем весь Узбекистан
    } catch (e) {
      if (own.length) return own; // нет интернета, но место есть в справочнике — отвечаем справочником
      throw e;
    }
    const osm = list.map((r) => ({ ...this.osmTitle(r), lat: Number(r.lat), lng: Number(r.lon), source: 'osm' as const }));
    return [...own, ...osm].slice(0, limit);
  }

  /**
   * Подсказки адреса для формы «Заказ по телефону» в панели: справочник мест и адреса прошлых заказов (без интернета),
   * затем карта, выбранная в настройках (OSM — сразу с точкой; Google — placeId, точку даёт /geo/place/:id;
   * Яндекс ищется в браузере). Ошибка внешней карты не прячет местные подсказки — она приходит полем error.
   */
  async panelSuggest(q: string, userId?: string) {
    if (q.trim().length < 2) return { items: [], error: null };
    const lang = await this.userLang(userId);
    const seen = new Set<string>();
    const items: any[] = [];
    const add = (x: any) => { const k = String(x.title).toLowerCase(); if (!seen.has(k)) { seen.add(k); items.push(x); } };
    (await this.placesSearch(q, 5, lang)).forEach(add);
    (await this.historySearch(q, 5)).forEach(add);
    let error: string | null = null;
    if (q.trim().length >= 3) {
      const provider = (await this.settings.get()).mapProvider;
      try {
        if (provider === 'osm') {
          await this.osmLimit(userId);
          (await this.osmSearch(q, 6, lang)).filter((x) => x.source === 'osm').forEach(add);
        } else if (provider === 'google') {
          (await this.suggest(q, {}, undefined, userId)).forEach((x: any) => add({ ...x, source: 'google' }));
        }
      } catch (e: any) {
        error = e?.message ?? 'Сервис карт недоступен';
      }
    }
    return { items: items.slice(0, 12), error };
  }

  /** Адрес → точка (панель: резерв, когда геокодер Яндекса отказал, и основной поиск в режиме OSM). */
  async osm(q: string, userId?: string) {
    await this.osmLimit(userId);
    const [r] = await this.osmSearch(q, 1, await this.userLang(userId));
    return r ? { address: [r.title, r.subtitle].filter(Boolean).join(', '), lat: r.lat, lng: r.lng } : null;
  }

  /** Подсказки адресов для приложений в режиме OSM. */
  async osmSuggest(q: string, userId?: string) {
    if (q.trim().length < 3) return [];
    await this.osmLimit(userId);
    return this.osmSearch(q, 6, await this.userLang(userId));
  }

  /** Точка → адрес. */
  async osmReverse(lat: number, lng: number, userId?: string) {
    await this.osmLimit(userId);
    const lang = await this.userLang(userId);
    const r = await this.osmGet(this.nominatim(`/reverse?format=jsonv2&addressdetails=1&zoom=18&accept-language=${lang}&lat=${lat}&lon=${lng}`), lang);
    if (!r || r.error) return { address: null };
    const t = this.osmTitle(r);
    return { address: t.title };
  }

  /** Автомобильный маршрут через OSRM. */
  async osmRoute(points: { lat: number; lng: number }[], userId?: string, withSteps = false) {
    await this.osmLimit(userId);
    const base = process.env.OSRM_API_BASE ?? 'https://router.project-osrm.org';
    const coords = points.map((p) => `${p.lng},${p.lat}`).join(';');
    const r = await this.osmGet(`${base}/route/v1/driving/${coords}?overview=full&geometries=geojson${withSteps ? '&steps=true' : ''}`);
    const route = r?.routes?.[0];
    if (!route) return null;
    return {
      points: route.geometry.coordinates.map(([lng, lat]: number[]) => ({ lat, lng })),
      distanceM: Math.round(route.distance), durationS: Math.round(route.duration),
      // манёвры для водителя: тип (turn, roundabout…), направление (left, right…), улица, расстояние до следующего
      ...(withSteps ? {
        steps: (route.legs ?? []).flatMap((leg: any) => (leg.steps ?? []).map((st: any) => ({
          type: st.maneuver?.type, modifier: st.maneuver?.modifier ?? null, exit: st.maneuver?.exit ?? null,
          name: st.name || null, distanceM: Math.round(st.distance), durationS: Math.round(st.duration),
          lat: st.maneuver?.location?.[1], lng: st.maneuver?.location?.[0],
        }))),
      } : {}),
    };
  }

  /** Точка → адрес (центр карты при выборе точки подачи). */
  async reverse(lat: number, lng: number, userId?: string) {
    await this.guard(userId);
    const r = await this.call(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&language=ru&result_type=street_address|premise|route`);
    await this.count('geocoding');
    const g = r.results?.[0];
    if (!g) return { address: null };
    // «улица Бахоуддина Накшбанда, 25» вместо полного адреса с областью и страной
    const c = (t: string) => g.address_components?.find((a: any) => a.types.includes(t))?.long_name;
    const short = [c('route'), c('street_number')].filter(Boolean).join(', ');
    return { address: short || String(g.formatted_address).split(',').slice(0, 2).join(',') };
  }

  /** Автомобильный маршрут (Routes API). С пробками — SKU Pro, включается настройкой googleTraffic. */
  async route(points: { lat: number; lng: number }[], userId?: string) {
    await this.guard(userId);
    const s = await this.settings.get();
    const wp = (p: { lat: number; lng: number }) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
    const r = await this.call('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST', fieldMask: 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline',
      body: JSON.stringify({
        origin: wp(points[0]), destination: wp(points[points.length - 1]),
        intermediates: points.slice(1, -1).map(wp), travelMode: 'DRIVE', languageCode: 'ru',
        routingPreference: s.googleTraffic ? 'TRAFFIC_AWARE' : 'TRAFFIC_UNAWARE',
      }),
    });
    await this.count(s.googleTraffic ? 'routesTraffic' : 'routes');
    const rt = r.routes?.[0];
    if (!rt) return null;
    return { distanceM: rt.distanceMeters ?? 0, durationS: parseInt(String(rt.duration ?? '0'), 10), points: decodePolyline(rt.polyline.encodedPolyline) };
  }
}

@Controller()
export class MapsController {
  constructor(private g: GoogleGeoService, private settings: SettingsService, @InjectDb() private db: DB) {}

  /** Публичная конфигурация карты для админ-панели и приложений (браузерные ключи публичны по своей природе). */
  @Get('maps/config')
  async config(@Query('load') load?: string) {
    const s = await this.settings.get();
    if (load && s.mapProvider === 'google') await this.g.count('dynamicMaps');
    // адреса плиток и стилей — абсолютные, чтобы приложения могли грузить их напрямую
    const origin = (process.env.PUBLIC_URL ?? '').replace(/\/+$/, '');
    const abs = (u: string) => (u.startsWith('/') ? `${origin}${u}` : u);
    const tilesUrl = abs(s.tilesUrl || '/tiles/{z}/{x}/{y}.mvt');
    const tilesBase = tilesUrl.replace(/\/\{z\}.*$/, '');
    return {
      provider: s.mapProvider, center: CENTER, box: BOX,
      yandexJsKey: s.yandexJsKey || process.env.YANDEX_JS_KEY || '',
      googleJsKey: s.googleJsKey || '',
      // SuperTaxi: свои векторные плитки Protomaps и стили MapLibre (light/dark × ru/uz)
      tilesUrl, styleUrls: {
        light: { ru: `${tilesBase}/styles/light-ru.json`, uz: `${tilesBase}/styles/light-uz.json` },
        dark: { ru: `${tilesBase}/styles/dark-ru.json`, uz: `${tilesBase}/styles/dark-uz.json` },
      },
      ownServers: ownOsmConfigured(),
      // временная подложка с публичного OSM — только пока свои карты не установлены (Windows-сервер в офисе)
      fallbackTilesUrl: ownOsmConfigured() ? '' : (s.fallbackTilesUrl ?? ''),
    };
  }

  @Get('geo/suggest') @Auth()
  suggest(@CurrentUser() u: JwtUser, @Query('q') q = '', @Query('lat') lat?: string, @Query('lng') lng?: string, @Query('session') session?: string) {
    return this.g.suggest(q.slice(0, 120), { lat: Number(lat) || undefined, lng: Number(lng) || undefined }, session?.slice(0, 64), u.sub);
  }

  @Get('geo/place/:id') @Auth()
  place(@CurrentUser() u: JwtUser, @Param('id') id: string, @Query('session') session?: string) { return this.g.place(id, session?.slice(0, 64), u.sub); }

  @Get('geo/geocode') @Auth()
  geocode(@CurrentUser() u: JwtUser, @Query('q') q = '') {
    if (q.trim().length < 3) throw new BadRequestException('Введите адрес');
    return this.g.geocode(q.slice(0, 200), u.sub);
  }

  @Get('admin/address-suggest') @Auth('ADMIN', 'DISPATCHER')
  addressSuggest(@CurrentUser() u: JwtUser, @Query('q') q = '') { return this.g.panelSuggest(q.slice(0, 120), u.sub); }

  @Get('geo/osm') @Auth()
  osm(@CurrentUser() u: JwtUser, @Query('q') q = '') {
    if (q.trim().length < 3) throw new BadRequestException('Введите адрес');
    return this.g.osm(q.slice(0, 200), u.sub);
  }

  @Get('geo/osm/suggest') @Auth()
  osmSuggest(@CurrentUser() u: JwtUser, @Query('q') q = '') { return this.g.osmSuggest(q.slice(0, 120), u.sub); }

  @Get('geo/osm/reverse') @Auth()
  osmReverse(@CurrentUser() u: JwtUser, @Query('lat') lat: string, @Query('lng') lng: string) {
    const la = Number(lat), lo = Number(lng);
    if (!isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) throw new BadRequestException('Неверные координаты');
    return this.g.osmReverse(la, lo, u.sub);
  }

  @Post('geo/osm/route') @Auth()
  osmRoute(@CurrentUser() u: JwtUser, @Body() dto: RouteDto) { return this.g.osmRoute(dto.points, u.sub, !!dto.steps); }

  // ---------- справочник мест (ориентиры)
  @Get('admin/places') @Auth('ADMIN', 'DISPATCHER')
  listPlaces(@Query('q') q?: string) {
    const like = q ? `%${q.replace(/[%_\\]/g, '')}%` : null;
    return this.db.select().from(places).where(like ? or(ilike(places.nameRu, like), ilike(places.nameUz, like)) : undefined)
      .orderBy(places.nameRu).limit(500);
  }

  @Post('admin/places') @Auth('ADMIN', 'DISPATCHER')
  async addPlace(@CurrentUser() u: JwtUser, @Body() dto: PlaceDto) {
    if (!dto.nameRu || !dto.nameUz || dto.lat === undefined || dto.lng === undefined) {
      throw new BadRequestException('Укажите название на русском и узбекском и точку на карте');
    }
    const [row] = await this.db.insert(places).values({
      nameRu: dto.nameRu, nameUz: dto.nameUz, aliases: dto.aliases ?? [], lat: dto.lat, lng: dto.lng, kind: dto.kind, createdById: u.sub,
    }).returning();
    return row;
  }

  @Put('admin/places/:id') @Auth('ADMIN', 'DISPATCHER')
  async updatePlace(@Param('id') id: string, @Body() dto: PlaceDto) {
    const patch = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined));
    const [row] = await this.db.update(places).set(patch).where(eq(places.id, id)).returning();
    if (!row) throw new BadRequestException('Место не найдено');
    return row;
  }

  @Delete('admin/places/:id') @Auth('ADMIN', 'DISPATCHER')
  async deletePlace(@Param('id') id: string) {
    await this.db.delete(places).where(eq(places.id, id));
    return { ok: true };
  }

  @Get('geo/reverse') @Auth()
  reverse(@CurrentUser() u: JwtUser, @Query('lat') lat: string, @Query('lng') lng: string) {
    const la = Number(lat), lo = Number(lng);
    if (!isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) throw new BadRequestException('Неверные координаты');
    return this.g.reverse(la, lo, u.sub);
  }

  @Post('geo/route') @Auth()
  route(@CurrentUser() u: JwtUser, @Body() dto: RouteDto) { return this.g.route(dto.points, u.sub); }

  // ---------- панель
  @Get('admin/maps') @Auth('ADMIN')
  async admin() {
    const s = await this.settings.get();
    const key = await this.g.serverKey();
    return {
      provider: s.mapProvider, yandexJsKey: s.yandexJsKey, yandexEnvKey: !!process.env.YANDEX_JS_KEY, googleJsKey: s.googleJsKey,
      googleServerKey: key ? `${key.slice(0, 6)}…${key.slice(-4)}` : null, googleTraffic: s.googleTraffic, googleMonthlyCap: s.googleMonthlyCap,
      usage: await this.g.usage(),
    };
  }

  @Put('admin/maps') @Auth('ADMIN')
  async save(@Body() dto: MapsSettingsDto) {
    if (dto.googleServerKey !== undefined) await this.g.setServerKey(dto.googleServerKey);
    if (dto.provider === 'google' && !(await this.g.serverKey()))
      throw new BadRequestException('Сначала укажите серверный ключ Google и нажмите «Проверить ключи»');
    const patch: any = {};
    for (const k of ['yandexJsKey', 'googleJsKey', 'googleTraffic', 'googleMonthlyCap'] as const) if (dto[k] !== undefined) patch[k] = dto[k];
    if (dto.provider) patch.mapProvider = dto.provider;
    await this.settings.update(patch);
    return this.admin();
  }

  /** Проверка серверного ключа: геокодер + маршрут по Бухаре. Расходует 2 запроса. */
  @Post('admin/maps/test') @Auth('ADMIN')
  async test() {
    const out: { step: string; ok: boolean; detail: string }[] = [];
    try {
      const g = await this.g.geocode('Бухара, Ляби-хауз');
      out.push({ step: 'Geocoding API', ok: !!g, detail: g ? `${g.address} (${g.lat.toFixed(4)}, ${g.lng.toFixed(4)})` : 'адрес не найден' });
    } catch (e: any) { out.push({ step: 'Geocoding API', ok: false, detail: e.message }); }
    try {
      const r = await this.g.route([{ lat: 39.7747, lng: 64.4286 }, { lat: 39.7105, lng: 64.5524 }]);
      out.push({ step: 'Routes API', ok: !!r, detail: r ? `Ляби-хауз → вокзал: ${(r.distanceM / 1000).toFixed(1)} км, ${Math.round(r.durationS / 60)} мин` : 'маршрут не найден' });
    } catch (e: any) { out.push({ step: 'Routes API', ok: false, detail: e.message }); }
    return { ok: out.every((x) => x.ok), checks: out };
  }
}

@Module({ controllers: [MapsController], providers: [GoogleGeoService], exports: [GoogleGeoService] })
export class MapsModule {}
