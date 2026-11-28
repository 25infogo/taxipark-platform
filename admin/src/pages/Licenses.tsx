// Лицензии на такси: очередь проверки, сроки действия, подтверждение и отказ.
import { useEffect, useState } from 'react';
import { api, auth, fmt, realtime } from '../api';
import { Card, Modal, useAsync, useToast } from '../ui';

export const LIC_RU: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'На проверке', cls: 'lic-pending' },
  APPROVED: { label: 'Действует', cls: 'lic-ok' },
  REJECTED: { label: 'Отклонена', cls: 'lic-bad' },
  EXPIRED: { label: 'Истекла', cls: 'lic-bad' },
  NONE: { label: 'Не загружена', cls: 'lic-none' },
};

const TABS = [
  { id: 'PENDING', label: 'На проверке', count: 'pending' },
  { id: 'EXPIRING', label: 'Истекают', count: 'expiring' },
  { id: 'EXPIRED', label: 'Истекли', count: 'expired' },
  { id: 'REJECTED', label: 'Отклонены' },
  { id: 'NONE', label: 'Без лицензии', count: 'none' },
  { id: '', label: 'Все' },
];

const dateOnly = (s?: string | null) => (s ? new Date(s).toLocaleDateString('ru-RU', { timeZone: 'Asia/Tashkent' }) : '—');
const isoDate = (s?: string | null) => (s ? new Date(new Date(s).getTime() + 5 * 3600e3).toISOString().slice(0, 10) : '');

/** Срок действия с подсветкой: красный — истёк или меньше недели, жёлтый — меньше месяца. */
export function Expiry({ at, days }: { at?: string | null; days?: number | null }) {
  if (!at) return <span className="muted">—</span>;
  const cls = days == null ? '' : days < 0 ? 'neg' : days <= 7 ? 'neg' : days <= 30 ? 'warn' : '';
  return <span className={cls}>{dateOnly(at)}{days != null && <div className="muted">{days < 0 ? 'истекла' : `осталось ${days} дн.`}</div>}</span>;
}

export default function Licenses() {
  const [tab, setTab] = useState('PENDING');
  const [open, setOpen] = useState<any | null>(null);
  const { data, reload } = useAsync(() => api<any>('/admin/taxi-licenses', { query: { status: tab } }), [tab]);
  useEffect(() => {
    const s = realtime();
    s.on('license:new', reload); s.on('license:update', reload);
    return () => { s.off('license:new', reload); s.off('license:update', reload); };
  }, [reload]);
  const counts = data?.counts ?? {};
  return (
    <Card title="Лицензии на такси">
      <p className="muted" style={{ marginTop: 0 }}>
        Водитель загружает фото лицензии, номер и срок действия в приложении. Без подтверждённой и действующей лицензии выход на линию закрыт
        (Настройки → «Выпускать на линию только с действующей лицензией»). За 14, 7, 3 и 1 день до окончания водитель получает напоминание,
        после окончания — снимается с линии автоматически.
      </p>
      <div className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : 'ghost'} onClick={() => setTab(t.id)}>
            {t.label}{t.count && counts[t.count] > 0 && <span className="count">{counts[t.count]}</span>}
          </button>
        ))}
      </div>
      <table>
        <thead><tr><th>Водитель</th><th>Автомобиль</th><th>Номер лицензии</th><th>Действует до</th><th>Статус</th><th>Отправлена</th><th>Проверил</th></tr></thead>
        <tbody>
          {(data?.items ?? []).map((r: any) => (
            <tr key={r.driverId} className="clickable" onClick={() => setOpen(r)}>
              <td>{r.online && <span className="dot-online" />}{r.name}<div className="muted">{r.phone}</div></td>
              <td>{r.car}<div className="muted">{r.plate}</div></td>
              <td><b>{r.number ?? '—'}</b>{r.duplicate && <div className="neg">номер есть у другого водителя</div>}</td>
              <td><Expiry at={r.expiresAt} days={r.daysLeft} /></td>
              <td><span className={`lic ${LIC_RU[r.status ?? 'NONE'].cls}`}>{LIC_RU[r.status ?? 'NONE'].label}</span>
                {r.status === 'REJECTED' && r.comment && <div className="muted">{r.comment}</div>}</td>
              <td className="muted">{fmt.dt(r.submittedAt)}</td>
              <td className="muted">{r.reviewedBy ?? '—'}{r.reviewedAt && <div>{fmt.dt(r.reviewedAt)}</div>}</td>
            </tr>
          ))}
          {data && !data.items.length && <tr><td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 24 }}>Пусто</td></tr>}
        </tbody>
      </table>
      {open && <ReviewModal row={open} onClose={() => { setOpen(null); reload(); }} />}
    </Card>
  );
}

export function ReviewModal({ row, onClose }: { row: any; onClose: () => void }) {
  const toast = useToast();
  const [number, setNumber] = useState(row.number ?? '');
  const [expiresAt, setExpiresAt] = useState(isoDate(row.expiresAt));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (status: 'APPROVED' | 'REJECTED') => {
    setBusy(true);
    try {
      await api(`/admin/drivers/${row.driverId}/taxi-license`, { method: 'POST',
        body: status === 'APPROVED' ? { status, number, expiresAt } : { status, comment: reason } });
      onClose();
    } catch (e) { toast.err(e); } finally { setBusy(false); }
  };
  const src = row.docId ? `/api/admin/documents/${row.docId}/file?token=${auth.token}` : null;
  return (
    <Modal title={`Лицензия: ${row.name}`} onClose={onClose}>
      {toast.node}
      <div className="lic-review">
        <div className="lic-photo">
          {src ? <a href={src} target="_blank" rel="noreferrer"><img src={src} alt="Лицензия на такси" /></a>
            : <div className="muted">Фото не загружено. Можно подтвердить по оригиналу, предъявленному в офисе.</div>}
        </div>
        <div className="form">
          <div className="muted">{row.car} · {row.plate} · {row.phone}</div>
          <div>Статус: <span className={`lic ${LIC_RU[row.status ?? 'NONE'].cls}`}>{LIC_RU[row.status ?? 'NONE'].label}</span></div>
          {row.duplicate && <div className="neg">Этот номер указан ещё у одного водителя — проверьте внимательно.</div>}
          <label>Номер лицензии<input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="как на фото" /></label>
          <label>Действует до<input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} /></label>
          <p className="muted" style={{ margin: 0 }}>Сверьте номер и дату с фото; при ошибке водителя исправьте их перед подтверждением.</p>
          <button disabled={busy || !number || !expiresAt} onClick={() => send('APPROVED')}>Подтвердить лицензию</button>
          <hr />
          <label>Причина отказа (увидит водитель)
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например: фото размыто, номер не читается" />
          </label>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {['Фото размыто, номер не читается', 'Срок действия истёк', 'Данные не совпадают с водителем', 'Это не лицензия на такси'].map((x) =>
              <button key={x} className="ghost small" onClick={() => setReason(x)}>{x}</button>)}
          </div>
          <button className="danger" disabled={busy || !reason.trim()} onClick={() => send('REJECTED')}>Отклонить</button>
        </div>
      </div>
    </Modal>
  );
}
