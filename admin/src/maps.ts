// Единый слой карт админ-панели: Яндекс (JS API 2.1), Google (Maps JavaScript API) или OpenStreetMap (Leaflet, без ключа).
// Провайдер и ключи берутся с сервера (/api/maps/config) — переключатель в разделе «Карты», пересборка не нужна.
// Страницы работают только с интерфейсом PanelMap; при смене провайдера достаточно перезагрузить страницу.
import { api } from './api';

export type LL = [number, number]; // [lat, lng]
/** free — свободен, busy — на заказе, pause — перерыв («занят»), offline — не в сети (последняя точка) */
export type MarkerKind = 'free' | 'busy' | 'pause' | 'offline' | 'search' | 'nodrivers' | 'A' | 'B' | 'stop';
export type MarkerOpts = { onClick?: () => void };
const CAR_KINDS: MarkerKind[] = ['free', 'busy', 'pause', 'offline'];
/** Машинка сверху — значок водителя на карте панели (своя иконка, без чужих брендов). */
const carSvg = (c: string) => `<svg width="30" height="30" viewBox="0 0 30 30" xmlns="http://www.w3.org/2000/svg"><circle cx="15" cy="15" r="14" fill="#0b1220" opacity=".55"/><path d="M7 17.5l1.6-4.6A2.5 2.5 0 0 1 11 11h8a2.5 2.5 0 0 1 2.4 1.9L23 17.5v4a1 1 0 0 1-1 1h-1.5a1 1 0 0 1-1-1V21h-9v.5a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1z" fill="${c}" stroke="#fff" stroke-width="1"/><path d="M9.6 16.5l1-3a1 1 0 0 1 1-.7h6.8a1 1 0 0 1 1 .7l1 3z" fill="#0b1220" opacity=".55"/><circle cx="10.5" cy="18.8" r="1.1" fill="#fff"/><circle cx="19.5" cy="18.8" r="1.1" fill="#fff"/></svg>`;
export interface MapsConfig {
  provider: 'yandex' | 'google' | 'osm'; yandexJsKey: string; googleJsKey: string; center: { lat: number; lng: number };
  /** SuperTaxi: свои векторные плитки Protomaps ({z}/{x}/{y}.mvt) */
  tilesUrl?: string;
  fallbackTilesUrl?: string;
}

export interface PanelMap {
  marker(id: string, p: LL, kind: MarkerKind, hint?: string, opts?: MarkerOpts): void;
  remove(id: string): void;
  /** Удалить все объекты, id которых начинается с prefix ('' — все). */
  clear(prefix?: string): void;
  polyline(id: string, pts: LL[], color?: string): void;
  polygon(id: string, pts: LL[], o: { fill: string; stroke: string; hint?: string }): void;
  /** Рисование зоны: клики ставят вершины, двойной клик завершает. finish() возвращает вершины. */
  draw(): { finish(): LL[]; cancel(): void };
  fit(pts: LL[]): void;
  /** Подписка на клик по карте (редактор остановок). Возвращает функцию отписки. */
  onClick(cb: (p: LL) => void): () => void;
  center(p: LL, zoom?: number): void;
  destroy(): void;
}

let cfgPromise: Promise<MapsConfig> | null = null;
let loadPromise: Promise<MapsConfig | null> | null = null;
export const mapsConfig = () => (cfgPromise ??= api<MapsConfig>('/maps/config'));

const script = (src: string) => new Promise<void>((ok, fail) => {
  const s = document.createElement('script');
  s.src = src; s.async = true; s.onload = () => ok(); s.onerror = () => fail(new Error('Не удалось загрузить карту'));
  document.head.appendChild(s);
});

/** Загрузить SDK выбранного провайдера один раз; null — ключ не задан. */
export function loadMaps(): Promise<MapsConfig | null> {
  return (loadPromise ??= (async () => {
    const c = await mapsConfig();
    const w = window as any;
    if (c.provider === 'osm') {
      // Leaflet загружается только в режиме OSM — в остальных случаях не утяжеляет панель
      const [L] = await Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]);
      w.L = (L as any).default ?? L;
      // protomaps-leaflet ищет глобальный L, поэтому грузится после Leaflet
      const pm = await import('protomaps-leaflet');
      osmTiles.leaflet = pm.leafletLayer as any;
      osmTiles.dark = document.documentElement.dataset.theme === 'dark';
      osmTiles.url = await ownTilesUrl(c);
      osmTiles.fallback = c.fallbackTilesUrl || undefined;
      return c;
    }
    if (c.provider === 'google') {
      if (!c.googleJsKey) return null;
      await script(`https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(c.googleJsKey)}&language=ru&region=UZ&v=weekly`);
      return c;
    }
    if (!c.yandexJsKey) return null;
    await script(`https://api-maps.yandex.ru/2.1/?apikey=${encodeURIComponent(c.yandexJsKey)}&lang=ru_RU`);
    await new Promise((r) => w.ymaps.ready(r));
    return c;
  })());
}

export async function createMap(el: HTMLElement, center: LL | null, zoom = 13): Promise<PanelMap | null> {
  const c = await loadMaps();
  if (!c) return null;
  const at: LL = center ?? [c.center.lat, c.center.lng];
  if (c.provider === 'osm') return osmMap(el, at, zoom);
  if (c.provider === 'google') { api('/maps/config', { query: { load: 1 } }).catch(() => null); return googleMap(el, at, zoom); }
  return yandexMap(el, at, zoom);
}

/** Адрес → точка: Яндекс — в браузере, Google — через сервер (серверный ключ, учёт расхода). */
export async function geocode(text: string): Promise<{ address: string; lat: number; lng: number }> {
  const c = await loadMaps();
  if (!c) throw new Error('Карты не настроены: раздел «Карты» → ключ');
  if (c.provider === 'osm') {
    const r = await api<any>('/geo/osm', { query: { q: text } });
    if (!r) throw new Error(`Адрес не найден: «${text}». Напишите полнее, например «Бухара, махалля Тинчлик» или «Бухара, ул. Джамбула»`);
    return r;
  }
  if (c.provider === 'google') {
    const r = await api<any>('/geo/geocode', { query: { q: text } });
    if (!r) throw new Error(`Адрес не найден: ${text}`);
    return r;
  }
  const ym = (window as any).ymaps;
  let yandexError = '';
  try {
    const res = await ym.geocode(text, { results: 1, boundedBy: [[39.4, 63.8], [40.2, 65.2]], strictBounds: false });
    const obj = res.geoObjects.get(0);
    if (obj) {
      const [lat, lng] = obj.geometry.getCoordinates();
      return { address: obj.getAddressLine().replace(/^Узбекистан, /, ''), lat, lng };
    }
  } catch (e) {
    // Яндекс отклоняет промис объектом, а не Error: чаще всего ключ без доступа к «HTTP Геокодеру»
    yandexError = errorText(e);
    console.warn('Яндекс геокодер:', e);
  }
  // резерв: OpenStreetMap через сервер (без ключа)
  const r = await api<any>('/geo/osm', { query: { q: text } }).catch(() => null);
  if (r) return r;
  throw new Error(yandexError
    ? `Яндекс не дал найти адрес (${yandexError}). Проверьте, что в разделе «Карты» указан ключ «JavaScript API и HTTP Геокодер», а не MapKit`
    : `Адрес не найден: «${text}». Напишите полнее, например «Бухара, махалля Тинчлик» или «Бухара, ул. Джамбула»`);
}

// ---------------- Яндекс
const Y_PRESET: Record<MarkerKind, string> = {
  free: 'islands#greenAutoIcon', busy: 'islands#yellowAutoIcon', pause: 'islands#redAutoIcon', offline: 'islands#grayAutoIcon', search: 'islands#orangeCircleDotIcon',
  nodrivers: 'islands#redCircleDotIcon', A: 'islands#yellowIcon', B: 'islands#blackIcon', stop: 'islands#blueCircleDotIcon',
};

function yandexMap(el: HTMLElement, center: LL, zoom: number): PanelMap {
  const ym = (window as any).ymaps;
  const map = new ym.Map(el, { center, zoom, controls: ['zoomControl', 'trafficControl', 'searchControl'] });
  const objs = new Map<string, any>();
  const put = (id: string, o: any) => { if (objs.has(id)) map.geoObjects.remove(objs.get(id)); objs.set(id, o); map.geoObjects.add(o); };
  return {
    marker(id, p, kind, hint, opts) {
      const cur = objs.get(id);
      if (cur?.geometry?.setCoordinates && cur.__kind === kind) { cur.geometry.setCoordinates(p); cur.__click = opts?.onClick; return; }
      const o = new ym.Placemark(p, { hintContent: hint, iconContent: kind === 'A' ? 'А' : kind === 'B' ? 'Б' : undefined }, { preset: Y_PRESET[kind] });
      o.__kind = kind; o.__click = opts?.onClick;
      o.events.add('click', () => o.__click?.());
      put(id, o);
    },
    remove(id) { const o = objs.get(id); if (o) { map.geoObjects.remove(o); objs.delete(id); } },
    clear(prefix = '') { for (const id of [...objs.keys()]) if (id.startsWith(prefix)) this.remove(id); },
    polyline(id, pts, color = '#21201f') { put(id, new ym.Polyline(pts, {}, { strokeColor: color, strokeWidth: 4 })); },
    polygon(id, pts, o) { put(id, new ym.Polygon([pts], { hintContent: o.hint }, { fillColor: o.fill, strokeColor: o.stroke, strokeWidth: 2 })); },
    draw() {
      const p = new ym.Polygon([], {}, { editorDrawingCursor: 'crosshair', fillColor: '#2563eb44', strokeColor: '#2563eb', strokeWidth: 3 });
      map.geoObjects.add(p); p.editor.startDrawing();
      return {
        finish() { const c = p.geometry.getCoordinates()?.[0] ?? []; p.editor.stopDrawing(); map.geoObjects.remove(p); return c.slice(0, -1); },
        cancel() { p.editor.stopDrawing(); map.geoObjects.remove(p); },
      };
    },
    fit(pts) {
      if (!pts.length) return;
      if (pts.length === 1) return map.setCenter(pts[0], 15);
      const lat = pts.map((x) => x[0]), lng = pts.map((x) => x[1]);
      map.setBounds([[Math.min(...lat), Math.min(...lng)], [Math.max(...lat), Math.max(...lng)]], { checkZoomRange: true, zoomMargin: 30 });
    },
    onClick(cb) {
      const h = (e: any) => cb(e.get('coords'));
      map.events.add('click', h);
      return () => map.events.remove('click', h);
    },
    center(p, z) { map.setCenter(p, z ?? map.getZoom()); },
    destroy() { map.destroy(); },
  };
}

// ---------------- Google
const G_COLOR: Record<MarkerKind, string> = { free: '#22c55e', busy: '#facc15', pause: '#ef4444', offline: '#9ca3af', search: '#f59e0b', nodrivers: '#dc2626', A: '#FFD400', B: '#21201F', stop: '#2563eb' };

function googleMap(el: HTMLElement, center: LL, zoom: number): PanelMap {
  const g = (window as any).google.maps;
  const map = new g.Map(el, { center: { lat: center[0], lng: center[1] }, zoom, mapTypeControl: false, streetViewControl: false, fullscreenControl: true, clickableIcons: false });
  new g.TrafficLayer().setMap(map);
  const objs = new Map<string, any>();
  const ll = (p: LL) => ({ lat: p[0], lng: p[1] });
  const put = (id: string, o: any) => { objs.get(id)?.setMap(null); objs.set(id, o); };
  const icon = (kind: MarkerKind) => (kind === 'A' || kind === 'B')
    ? { path: 'M12 2C7.6 2 4 5.6 4 10c0 6 8 12 8 12s8-6 8-12c0-4.4-3.6-8-8-8z', fillColor: G_COLOR[kind], fillOpacity: 1, strokeColor: '#21201F', strokeWeight: 1.5, scale: 1.6, anchor: new g.Point(12, 22), labelOrigin: new g.Point(12, 10) }
    : CAR_KINDS.includes(kind)
      ? { url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(carSvg(G_COLOR[kind]))}`, scaledSize: new g.Size(30, 30), anchor: new g.Point(15, 15) }
      : { path: g.SymbolPath.CIRCLE, fillColor: G_COLOR[kind], fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2, scale: kind === 'stop' ? 7 : 9 };
  return {
    marker(id, p, kind, hint, opts) {
      const cur = objs.get(id);
      if (cur?.__kind === kind) { cur.setPosition(ll(p)); cur.__click = opts?.onClick; return; }
      const m = new g.Marker({ map, position: ll(p), title: hint, icon: icon(kind),
        label: kind === 'A' ? { text: 'А', fontWeight: '700' } : kind === 'B' ? { text: 'Б', color: '#FFD400', fontWeight: '700' } : undefined });
      m.__kind = kind; m.__click = opts?.onClick;
      m.addListener('click', () => m.__click?.());
      put(id, m);
    },
    remove(id) { objs.get(id)?.setMap(null); objs.delete(id); },
    clear(prefix = '') { for (const id of [...objs.keys()]) if (id.startsWith(prefix)) this.remove(id); },
    polyline(id, pts, color = '#21201f') { put(id, new g.Polyline({ map, path: pts.map(ll), strokeColor: color, strokeWeight: 4 })); },
    polygon(id, pts, o) {
      const fill = o.fill.slice(0, 7), alpha = o.fill.length === 9 ? parseInt(o.fill.slice(7), 16) / 255 : 0.3;
      const poly = new g.Polygon({ map, paths: pts.map(ll), fillColor: fill, fillOpacity: alpha, strokeColor: o.stroke, strokeWeight: 2 });
      if (o.hint) { const iw = new g.InfoWindow({ content: o.hint }); poly.addListener('click', (e: any) => { iw.setPosition(e.latLng); iw.open({ map }); }); }
      put(id, poly);
    },
    draw() {
      // своё рисование: инструмент DrawingManager Google снят с поддержки
      const path: any[] = [];
      const poly = new g.Polygon({ map, paths: path, fillColor: '#2563eb', fillOpacity: 0.25, strokeColor: '#2563eb', strokeWeight: 3, clickable: false });
      map.setOptions({ draggableCursor: 'crosshair', disableDoubleClickZoom: true });
      const stop = () => { g.event.removeListener(l1); g.event.removeListener(l2); map.setOptions({ draggableCursor: null, disableDoubleClickZoom: false }); };
      const l1 = map.addListener('click', (e: any) => { path.push(e.latLng); poly.setPaths(path); });
      const l2 = map.addListener('dblclick', () => stop());
      return {
        finish() { stop(); poly.setMap(null); return path.map((p) => [p.lat(), p.lng()] as LL); },
        cancel() { stop(); poly.setMap(null); },
      };
    },
    fit(pts) {
      if (!pts.length) return;
      if (pts.length === 1) { map.setCenter(ll(pts[0])); map.setZoom(15); return; }
      const b = new g.LatLngBounds(); pts.forEach((p) => b.extend(ll(p))); map.fitBounds(b, 40);
    },
    onClick(cb) {
      const l = map.addListener('click', (e: any) => cb([e.latLng.lat(), e.latLng.lng()]));
      return () => g.event.removeListener(l);
    },
    center(p, z) { map.setCenter(ll(p)); if (z) map.setZoom(z); },
    destroy() { for (const o of objs.values()) o.setMap?.(null); objs.clear(); el.innerHTML = ''; },
  };
}

// ---------------- OpenStreetMap (Leaflet): бесплатно, без ключа
const osmTiles: { url?: string | null; dark?: boolean; leaflet?: (o: any) => any; fallback?: string } = {};

/** Установлены ли свои плитки: пробуем одну плитку центра города (сначала тот же адрес, что у панели,
 *  потом абсолютный из настроек). null — своих карт нет (Windows, сервер без install-maps.sh). */
async function ownTilesUrl(c: MapsConfig): Promise<string | null> {
  const abs = c.tilesUrl || '/tiles/{z}/{x}/{y}.mvt';
  const rel = abs.replace(/^https?:\/\/[^/]+/, '');
  const z = 12, n = 2 ** z;
  const x = Math.floor(((c.center.lng + 180) / 360) * n);
  const lat = (c.center.lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n);
  for (const url of [...new Set([rel, abs])]) {
    try {
      const r = await fetch(url.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)), { signal: AbortSignal.timeout(4000) });
      // nginx без своих карт отдаёт index.html панели — это не плитка
      if (r.ok && !(r.headers.get('content-type') ?? '').includes('html') && (await r.arrayBuffer()).byteLength > 0) return url;
    } catch { /* нет сервера плиток или CORS — пробуем следующий адрес */ }
  }
  return null;
}
function osmMap(el: HTMLElement, center: LL, zoom: number): PanelMap {
  const L = (window as any).L;
  const map = L.map(el, { zoomControl: true, doubleClickZoom: true }).setView(center, zoom);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank">Leaflet</a>');
  // SuperTaxi (Принцип I): подложка — свои векторные плитки Protomaps через protomaps-leaflet,
  // а не tile.openstreetmap.org (правила OSMF запрещают нагрузку коммерческого приложения)
  if (osmTiles.url) {
    osmTiles.leaflet!({
      url: osmTiles.url, flavor: osmTiles.dark ? 'dark' : 'light', lang: 'ru', maxDataZoom: 15,
      attribution: '<a href="https://github.com/protomaps/basemaps" target="_blank">Protomaps</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
    }).addTo(map);
  } else if (osmTiles.fallback) {
    // своих карт нет — временная растровая подложка (в тёмной теме приглушена фильтром)
    const layer = L.tileLayer(osmTiles.fallback, {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
      className: osmTiles.dark ? 'tiles-dark' : '',
    }).addTo(map);
    void layer;
    const note = L.control({ position: 'bottomleft' });
    note.onAdd = () => {
      const d = L.DomUtil.create('div', 'map-note');
      d.innerHTML = 'Временная подложка OpenStreetMap — свои карты не установлены (раздел «Карты»)';
      return d;
    };
    note.addTo(map);
  }
  const objs = new Map<string, any>();
  const put = (id: string, o: any) => { objs.get(id)?.remove(); objs.set(id, o.addTo(map)); };
  const icon = (kind: MarkerKind) => {
    const c = G_COLOR[kind];
    const html = kind === 'A' || kind === 'B'
      ? `<div style="width:26px;height:26px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${c};border:2px solid #21201F;display:flex;align-items:center;justify-content:center"><b style="transform:rotate(45deg);color:${kind === 'B' ? '#FFD400' : '#21201F'};font:700 13px sans-serif">${kind === 'A' ? 'А' : 'Б'}</b></div>`
      : CAR_KINDS.includes(kind) ? carSvg(c)
      : `<div style="width:16px;height:16px;border-radius:50%;background:${c};border:2px solid #fff;box-shadow:0 0 0 1px #0003"></div>`;
    const big = kind === 'A' || kind === 'B';
    const car = CAR_KINDS.includes(kind);
    return L.divIcon({ html, className: '', iconSize: big ? [26, 26] : car ? [30, 30] : [16, 16], iconAnchor: big ? [3, 26] : car ? [15, 15] : [8, 8] });
  };
  return {
    marker(id, p, kind, hint, opts) {
      const cur = objs.get(id);
      if (cur?.__kind === kind) { cur.setLatLng(p); cur.__click = opts?.onClick; if (hint) cur.setTooltipContent?.(hint); return; }
      const m = L.marker(p, { icon: icon(kind), title: '' });
      if (hint) m.bindTooltip(hint);
      m.__kind = kind; m.__click = opts?.onClick;
      m.on('click', () => m.__click?.());
      put(id, m);
    },
    remove(id) { objs.get(id)?.remove(); objs.delete(id); },
    clear(prefix = '') { for (const id of [...objs.keys()]) if (id.startsWith(prefix)) this.remove(id); },
    polyline(id, pts, color = '#21201f') { put(id, L.polyline(pts, { color, weight: 4 })); },
    polygon(id, pts, o) {
      const fill = o.fill.slice(0, 7), alpha = o.fill.length === 9 ? parseInt(o.fill.slice(7), 16) / 255 : 0.3;
      const poly = L.polygon(pts, { fillColor: fill, fillOpacity: alpha, color: o.stroke, weight: 2 });
      if (o.hint) poly.bindTooltip(o.hint, { sticky: true });
      put(id, poly);
    },
    draw() {
      const path: LL[] = [];
      const poly = L.polygon([], { color: '#2563eb', fillOpacity: 0.25, weight: 3, interactive: false }).addTo(map);
      map.doubleClickZoom.disable(); el.style.cursor = 'crosshair';
      const onClick = (e: any) => { path.push([e.latlng.lat, e.latlng.lng]); poly.setLatLngs(path); };
      const stop = () => { map.off('click', onClick); map.off('dblclick', stop); map.doubleClickZoom.enable(); el.style.cursor = ''; };
      map.on('click', onClick); map.on('dblclick', stop);
      return {
        finish() { stop(); poly.remove(); return path.slice(); },
        cancel() { stop(); poly.remove(); },
      };
    },
    fit(pts) {
      if (!pts.length) return;
      if (pts.length === 1) { map.setView(pts[0], 15); return; }
      map.fitBounds(L.latLngBounds(pts), { padding: [40, 40] });
    },
    onClick(cb) {
      const h = (e: any) => cb([e.latlng.lat, e.latlng.lng]);
      map.on('click', h);
      return () => map.off('click', h);
    },
    center(p, z) { map.setView(p, z ?? map.getZoom()); },
    destroy() { map.remove(); objs.clear(); },
  };
}

/** Понятный текст из любой ошибки: Error, ответ Яндекса ({message}), строка или произвольный объект. */
export function errorText(e: any): string {
  if (!e) return 'неизвестная ошибка';
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  const m = e.message ?? e.error?.message ?? e.statusText ?? e.status;
  if (m) return String(m);
  try { return JSON.stringify(e).slice(0, 200); } catch { return 'неизвестная ошибка'; }
}
