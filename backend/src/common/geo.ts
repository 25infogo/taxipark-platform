// Гео-утилиты.
const R = 6371000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Расстояние по прямой (haversine), метры. */
export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Оценка дорожного расстояния, если клиент не передал маршрут из MapKit.
 * Коэффициент извилистости городской дорожной сети ~1.35.
 */
export function roadEstimate(points: { lat: number; lng: number }[]) {
  let straight = 0;
  for (let i = 1; i < points.length; i++) {
    straight += haversineM(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
  }
  const distanceM = Math.round(straight * 1.35);
  const durationS = Math.round(distanceM / (28 / 3.6)); // средняя скорость 28 км/ч в городе
  return { distanceM, durationS };
}

/** Валидация координат и отсечение «телепортов» GPS. */
export function isValidCoord(lat: number, lng: number) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

// ---------------------------------------------------------------- SuperTaxi 001: ценовые зоны
export type LatLng = { lat: number; lng: number };

/** Точка внутри полигона (ray casting). Полигон — [[lat, lng], ...]. */
export function inPolygon(p: LatLng, poly: [number, number][]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i]; const [yj, xj] = poly[j];
    if ((yi > p.lat) !== (yj > p.lat) && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Параметры t (0..1) пересечений отрезка a→b с рёбрами полигона (в плоских координатах lat/lng — для города достаточно). */
function crossings(a: LatLng, b: LatLng, poly: [number, number][]) {
  const ts: number[] = [];
  const dx = b.lng - a.lng, dy = b.lat - a.lat;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [y1, x1] = poly[j]; const [y2, x2] = poly[i];
    const ex = x2 - x1, ey = y2 - y1;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-15) continue; // параллельны
    const t = ((x1 - a.lng) * ey - (y1 - a.lat) * ex) / den;
    const u = ((x1 - a.lng) * dy - (y1 - a.lat) * dx) / den;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
  }
  return ts.sort((p, q) => p - q);
}

/**
 * Длина части ломаной вне полигона, метры. Каждый отрезок делится точками пересечения с границей,
 * для каждого куска проверяется, где лежит его середина. Многократное пересечение границы учитывается.
 */
export function lengthOutsidePolygon(line: LatLng[], poly: [number, number][]) {
  let outside = 0;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1], b = line[k];
    const cuts = [0, ...crossings(a, b, poly), 1];
    for (let c = 1; c < cuts.length; c++) {
      const t0 = cuts[c - 1], t1 = cuts[c];
      if (t1 - t0 < 1e-12) continue;
      const at = (t: number) => ({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
      const p0 = at(t0), p1 = at(t1);
      if (!inPolygon(at((t0 + t1) / 2), poly)) outside += haversineM(p0.lat, p0.lng, p1.lat, p1.lng);
    }
  }
  return Math.round(outside);
}

/** Длина ломаной, метры. */
export function lineLength(line: LatLng[]) {
  let m = 0;
  for (let k = 1; k < line.length; k++) m += haversineM(line[k - 1].lat, line[k - 1].lng, line[k].lat, line[k].lng);
  return Math.round(m);
}

/** Ночь по Ташкенту (UTC+5, без перехода на летнее время): 23:00–06:00. */
export function isNightTashkent(d = new Date()) {
  const h = (d.getUTCHours() + 5) % 24;
  return h >= 23 || h < 6;
}
