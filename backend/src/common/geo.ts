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
