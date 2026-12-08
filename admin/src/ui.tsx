// Небольшой набор UI-компонентов без внешних зависимостей.
import { ReactNode, useEffect, useState, useCallback } from 'react';
import { STATUS } from './api';
import { errorText } from './maps';

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    setLoading(true);
    fn().then((d) => { setData(d); setError(null); }).catch((e) => setError(e.message)).finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}

export const Badge = ({ status }: { status: string }) => (
  <span className="badge" style={{ background: STATUS[status]?.color ?? '#999' }}>{STATUS[status]?.label ?? status}</span>
);

export const Card = ({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) => (
  <section className="card">
    {(title || actions) && <header><h3>{title}</h3><div>{actions}</div></header>}
    {children}
  </section>
);

export const Stat = ({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) => (
  <div className="stat"><div className="stat-label">{label}</div><div className="stat-value">{value}</div>{hint && <div className="stat-hint">{hint}</div>}</div>
);

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className={wide ? 'modal wide' : 'modal'} onClick={(e) => e.stopPropagation()}>
        <header><h3>{title}</h3><button className="ghost" onClick={onClose}>×</button></header>
        {children}
      </div>
    </div>
  );
}

/** Столбчатая диаграмма на SVG. */
export function BarChart({ data, valueKey, labelKey, color = '#f5c400', format = (v: number) => String(v) }:
  { data: any[]; valueKey: string; labelKey: string; color?: string; format?: (v: number) => string }) {
  const max = Math.max(1, ...data.map((d) => d[valueKey]));
  const w = 100 / Math.max(data.length, 12); // не растягиваем столбцы при малом числе точек
  return (
    <svg viewBox="0 0 100 50" preserveAspectRatio="none" className="chart">
      {data.map((d, i) => {
        const h = (d[valueKey] / max) * 42;
        return (
          <g key={i}>
            <rect x={i * w + w * 0.15} y={45 - h} width={w * 0.7} height={h} fill={color} rx={0.6}>
              <title>{`${d[labelKey]}: ${format(d[valueKey])}`}</title>
            </rect>
            {data.length <= 31 && <text x={i * w + w / 2} y={49.5} fontSize={2} textAnchor="middle" fill="#888">{String(d[labelKey]).slice(-2)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

export function useToast() {
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => { if (msg) { const t = setTimeout(() => setMsg(null), 3500); return () => clearTimeout(t); } }, [msg]);
  const node = msg ? <div className={`toast ${msg.error ? 'error' : ''}`}>{msg.text}</div> : null;
  return {
    node,
    ok: (text: string) => setMsg({ text }),
    err: (e: unknown) => setMsg({ text: errorText(e), error: true }),
  };
}
