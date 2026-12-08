// Фирменный стиль SUPERTAXI QOROVULBOZOR: логотип и набор иконок панели (SVG, без внешних файлов).
import type { ReactNode } from 'react';

export const BRAND = { name: 'SUPERTAXI', place: 'QOROVULBOZOR', company: 'GREEN IT SERVES', product: 'Операторская система' };

/** Логотип: линия крыши машины + «SUPERTAXI» + жёлтая плашка «QOROVULBOZOR». */
export function Logo({ size = 1 }: { size?: number }) {
  return (
    <div className="brand-logo" style={{ fontSize: 16 * size }}>
      <svg viewBox="0 0 120 26" className="brand-roof" aria-hidden>
        <path d="M4 22 C 20 20, 30 6, 52 4 C 72 2, 88 6, 104 14 L 116 16" fill="none" stroke="#FFC400" strokeWidth="4" strokeLinecap="round" />
        <path d="M14 24 C 30 22, 40 12, 56 10" fill="none" stroke="#FFC400" strokeWidth="2.5" strokeLinecap="round" opacity=".8" />
      </svg>
      <div className="brand-name">{BRAND.name}</div>
      <div className="brand-place">{BRAND.place}</div>
    </div>
  );
}

const P: Record<string, ReactNode> = {
  home: <path d="M3 11 12 4l9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  map: <path d="m9 4-6 2v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  filter: <><path d="M3 5h18l-7 8v6l-4 2v-8z" /></>,
  expand: <><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></>,
  target: <><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2.5" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>,
  topup: <><rect x="3" y="6" width="18" height="13" rx="3" /><path d="M12 9v7M8.5 12.5h7" /></>,
  radio: <><rect x="6" y="7" width="12" height="15" rx="2" /><path d="M9 7 15 2M9 12h6M9 15h6" /></>,
  report: <><path d="M6 3h9l4 4v14H6z" /><path d="M14 3v5h5M9 17v-3M12 17v-6M15 17v-4" /></>,
  orders: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="m8 12 3 3 5-6" /></>,
  drivers: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  coins: <><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" /></>,
  wallet: <><rect x="3" y="6" width="18" height="14" rx="3" /><path d="M16 13h2M3 10h18M6 6l9-3 2 3" /></>,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  chat: <path d="M4 5h16v11H9l-5 4z" />,
  bell: <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0" />,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" /></>,
  file: <path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6" />,
  car: <path d="M5 16h14M6 16v3M18 16v3M4 16l2-6h12l2 6v-1M7.5 13h.01M16.5 13h.01M8 10l1-3h6l1 3" />,
  zone: <path d="M4 7l5-3 6 3 5-3v13l-5 3-6-3-5 3z" />,
  tag: <path d="M3 12V4h8l10 10-8 8zM7.5 7.5h.01" />,
  apps: <><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="13" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="7" height="7" rx="2" /><rect x="13" y="13" width="7" height="7" rx="2" /></>,
  send: <path d="M21 3 3 10l7 3 3 7zM10 13l4-4" />,
  sms: <><rect x="6" y="2" width="12" height="20" rx="3" /><path d="M10 18h4" /></>,
  pin: <><path d="M12 22s7-7 7-12a7 7 0 0 0-14 0c0 5 7 12 7 12z" /><circle cx="12" cy="10" r="2.5" /></>,
  shield: <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" />,
  list: <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />,
  server: <><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01" /></>,
  support: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6M12 17h.01" /></>,
  route: <><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="6" r="2.5" /><path d="M8.5 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.5" /></>,
  headset: <path d="M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H5a1 1 0 0 1-1-1zM20 14h-3v6h2a1 1 0 0 0 1-1zM17 20a4 4 0 0 1-4 2h-1" />,
  phone: <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z" />,
  refresh: <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  android: <><path d="M6 10h12v8a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1zM8 10a4 4 0 0 1 8 0M3.5 11v5M20.5 11v5M9 19v2M15 19v2" /></>,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  star: <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  swap: <path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7" />,
};

export function Icon({ name, size = 20, className }: { name: string; size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={className} fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {P[name] ?? P.list}
    </svg>
  );
}

/** Знак GREEN IT SERVES для подвала меню. */
export function GreenItMark() {
  return (
    <svg viewBox="0 0 40 40" width="36" height="36" aria-hidden>
      <path d="M30 6C18 6 9 12 9 20c0 4 2 7 5 9-1-6 4-11 12-12-7 3-10 8-9 14 9 1 17-5 17-14 0-4-1-8-4-11z" fill="#22c55e" />
      <path d="M8 34c6-1 10-4 13-9" stroke="#16a34a" strokeWidth="3" fill="none" strokeLinecap="round" />
    </svg>
  );
}
