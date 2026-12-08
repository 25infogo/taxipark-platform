// HTTP-клиент админки и realtime-подключение.
import { io, Socket } from 'socket.io-client';

const BASE = import.meta.env.VITE_API_URL ?? '';

export const auth = {
  get token() { return localStorage.getItem('tp_token'); },
  get role() { return localStorage.getItem('tp_role'); },
  set(token: string, refresh: string, role: string) {
    localStorage.setItem('tp_token', token);
    localStorage.setItem('tp_refresh', refresh);
    localStorage.setItem('tp_role', role);
  },
  clear() { ['tp_token', 'tp_refresh', 'tp_role'].forEach((k) => localStorage.removeItem(k)); },
};

async function refresh(): Promise<boolean> {
  const rt = localStorage.getItem('tp_refresh');
  if (!rt) return false;
  const r = await fetch(`${BASE}/api/auth/refresh`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }),
  });
  if (!r.ok) return false;
  const j = await r.json();
  auth.set(j.accessToken, j.refreshToken, j.role);
  return true;
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; query?: Record<string, any> } = {}): Promise<T> {
  const q = opts.query
    ? '?' + new URLSearchParams(Object.entries(opts.query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]))
    : '';
  const doFetch = () => fetch(`${BASE}/api${path}${q}`, {
    method: opts.method ?? 'GET',
    // FormData (файлы, голосовые «Рации») отправляется как есть: границу multipart браузер ставит сам
    headers: { ...(opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}) },
    body: opts.body instanceof FormData ? opts.body : opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let res = await doFetch();
  if (res.status === 401 && !path.startsWith('/auth') && (await refresh())) res = await doFetch();
  // для /auth/* (вход, код 2FA) 401 — обычная ошибка формы, а не истёкшая сессия
  if (res.status === 401 && !path.startsWith('/auth')) { auth.clear(); location.reload(); }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch {
    // вместо JSON пришла HTML-страница прокси (502/504): сервер API не запущен или перезапускается
    throw new Error(res.status >= 500
      ? `Сервер API недоступен (ошибка ${res.status}). Проверьте: docker compose ps и docker compose logs api`
      : `Неожиданный ответ сервера (ошибка ${res.status})`);
  }
  if (!res.ok) throw new Error(Array.isArray(data?.message) ? data.message.join('; ') : data?.message ?? `Ошибка ${res.status}`);
  return data;
}

let socket: Socket | null = null;
export function realtime(): Socket {
  if (!socket) {
    socket = io(BASE || window.location.origin, { auth: (cb) => cb({ token: auth.token }), transports: ['websocket'] });
  }
  return socket;
}

export const fmt = {
  sum: (v?: number | null) => (v ?? 0).toLocaleString('ru-RU') + ' сум',
  dt: (s?: string | null) => (s ? new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'),
};

/** Подписи вместо служебных кодов оплаты и отмены. */
export const PAY_METHOD: Record<string, string> = { CASH: 'Наличные', CARD: 'Карта', CLICK: 'Click', PAYME: 'Payme' };
export const PAY_STATUS: Record<string, string> = { NOT_REQUIRED: '', PENDING: 'ожидает оплаты', PAID: 'оплачено', FAILED: 'ошибка оплаты', REFUNDED: 'возврат' };
export const CANCELLED_BY: Record<string, string> = { CLIENT: 'клиент', DRIVER: 'водитель', DISPATCHER: 'оператор', SYSTEM: 'система (нет машин)' };
export const payText = (m?: string, s?: string) => [PAY_METHOD[m ?? ''] ?? m ?? '—', PAY_STATUS[s ?? ''] ?? s].filter(Boolean).join(' · ');
/** Имя водителя для списков: «ST-110 · Шухрат Жураев · 80 L 341 DA». */
export const driverLabel = (d: { callsign?: string | null; name?: string | null; plate?: string | null }) =>
  [d.callsign, d.name, d.plate].filter(Boolean).join(' · ') || 'водитель без имени';

export const STATUS: Record<string, { label: string; color: string }> = {
  SCHEDULED: { label: 'Предзаказ', color: '#6b7280' },
  SEARCHING: { label: 'Поиск', color: '#d97706' },
  ASSIGNED: { label: 'Едет к клиенту', color: '#2563eb' },
  ARRIVED: { label: 'На месте', color: '#7c3aed' },
  IN_PROGRESS: { label: 'В пути', color: '#059669' },
  COMPLETED: { label: 'Выполнен', color: '#16a34a' },
  CANCELLED: { label: 'Отменён', color: '#9ca3af' },
  NO_DRIVERS: { label: 'Нет машин', color: '#dc2626' },
};

export const CAR_CLASSES = ['ECONOMY', 'COMFORT', 'BUSINESS', 'MINIVAN', 'DELIVERY'] as const;
export const CLASS_LABEL: Record<string, string> = {
  ECONOMY: 'Эконом', COMFORT: 'Комфорт', BUSINESS: 'Бизнес', MINIVAN: 'Минивэн', DELIVERY: 'Доставка',
};
