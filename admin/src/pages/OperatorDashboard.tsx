// «Панель оператора» SUPERTAXI: показатели дня, живая карта с водителями, список водителей,
// активные заказы и аналитика за сегодня. Данные — те же API, что у разделов «Карта», «Заказы», «Водители».
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, fmt, realtime, STATUS } from '../api';
import { Icon } from '../brand';
import { useAsync } from '../ui';
import { MapView } from './LiveMap';
import { PanelMap } from '../maps';

type DriverPos = { driverId: string; lat: number; lng: number; busy: boolean; order: string | null; classes: string[] };
const ACTIVE = 'SEARCHING,ASSIGNED,ARRIVED,IN_PROGRESS,SCHEDULED,NO_DRIVERS';
const ORDER_TABS: { id: string; label: string; statuses: string }[] = [
  { id: 'all', label: 'Все', statuses: `${ACTIVE},COMPLETED` },
  { id: 'new', label: 'Новые', statuses: 'SEARCHING,SCHEDULED,NO_DRIVERS' },
  { id: 'work', label: 'В работе', statuses: 'ASSIGNED,ARRIVED' },
  { id: 'road', label: 'В пути', statuses: 'IN_PROGRESS' },
  { id: 'done', label: 'Завершённые', statuses: 'COMPLETED' },
];
// цвета статусов в стиле макета
const PILL: Record<string, string> = {
  SEARCHING: '#7c5b0b', SCHEDULED: '#334155', NO_DRIVERS: '#7f1d1d', ASSIGNED: '#7c5b0b', ARRIVED: '#5b21b6',
  IN_PROGRESS: '#1d4ed8', COMPLETED: '#334155', CANCELLED: '#3f3f46',
};
const sinceMin = (iso?: string) => (iso ? Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000)) : null);

export default function OperatorDashboard({ go }: { go: (page: string) => void }) {
  const { data: d, reload } = useAsync(() => api('/admin/dashboard'), []);
  const { data: allDrivers } = useAsync(() => api<any[]>('/admin/drivers', { query: { status: 'APPROVED' } }), []);
  const [online, setOnline] = useState<Record<string, DriverPos>>({});
  const [tab, setTab] = useState('all');
  const [dTab, setDTab] = useState<'all' | 'on' | 'off'>('all');
  const [q, setQ] = useState('');
  const { data: orderList, reload: reloadOrders } = useAsync(
    () => api<any[]>('/admin/orders', { query: { status: ORDER_TABS.find((t) => t.id === tab)!.statuses, limit: 8 } }), [tab]);
  const { data: counts, reload: reloadCounts } = useAsync(async () => {
    const res: Record<string, number> = {};
    await Promise.all(ORDER_TABS.map(async (t) => {
      res[t.id] = (await api<any[]>('/admin/orders', { query: { status: t.statuses, limit: 100 } })).length;
    }));
    return res;
  }, []);
  const mapRef = useRef<PanelMap | null>(null);

  // водители на линии + обновления в реальном времени
  useEffect(() => {
    api<DriverPos[]>('/admin/drivers/online').then((list) => setOnline(Object.fromEntries(list.map((x) => [x.driverId, x])))).catch(() => null);
    const s = realtime();
    const loc = (x: any) => setOnline((cur) => ({ ...cur, [x.driverId]: { ...(cur[x.driverId] ?? { busy: false, order: null, classes: [] }), ...x } }));
    const off = (x: any) => { if (x.online) return; setOnline((cur) => { const n = { ...cur }; delete n[x.driverId]; return n; }); };
    const upd = () => { reloadOrders(); reloadCounts(); reload(); };
    s.on('driver:location', loc); s.on('driver:status', off); s.on('order:update', upd);
    return () => { s.off('driver:location', loc); s.off('driver:status', off); s.off('order:update', upd); };
  }, [reloadOrders, reloadCounts, reload]);

  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    m.clear('d:');
    for (const x of Object.values(online)) m.marker(`d:${x.driverId}`, [x.lat, x.lng], x.busy ? 'busy' : 'free', x.busy ? 'На заказе' : 'Свободен');
  }, [online]);

  const byId = useMemo(() => Object.fromEntries((allDrivers ?? []).map((x) => [x.id, x])), [allDrivers]);
  const driversShown = (allDrivers ?? [])
    .filter((x) => dTab === 'all' || (dTab === 'on' ? !!online[x.id] : !online[x.id]))
    .filter((x) => !q || `${x.name ?? ''} ${x.phone} ${x.car?.plate ?? ''} ${x.id}`.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 30);
  const onCount = Object.keys(online).length;
  const freeCount = Object.values(online).filter((x) => !x.busy).length;

  if (!d) return null;
  const t = d.today;
  const hours = Array.from({ length: 24 }, (_, h) => d.byHour.find((x: any) => x.hour === h)?.orders ?? 0);
  const maxH = Math.max(1, ...hours);
  const done = t.completed, inproc = t.inProgress, canc = t.cancelled + t.noDrivers;
  const totalDonut = Math.max(1, done + inproc + canc);
  const arc = (v: number) => (v / totalDonut) * 2 * Math.PI * 42;

  return (
    <>
      <div className="kpis">
        <Kpi icon="car" color="#22c55e" label="Активных заказов" value={d.active.searching + d.active.inWork} grow={d.growth.orders} />
        <Kpi icon="user" color="#22c55e" label="Водителей онлайн" value={`${onCount} / ${d.drivers.approved}`} />
        <Kpi icon="drivers" color="#38bdf8" label="Клиентов сегодня" value={t.clients} grow={d.growth.clients} />
        <Kpi icon="coins" color="#facc15" label="Комиссия сегодня" value={fmt.sum(t.commission)} />
        <Kpi icon="wallet" color="#a78bfa" label="Доход (сегодня)" value={fmt.sum(t.revenue)} />
      </div>

      <div className="dash-top">
        <div className="card">
          <div className="pill-tabs" style={{ marginBottom: 10, alignItems: 'center' }}>
            <button className="active">Карта в реальном времени</button>
            <button onClick={() => go('pricing-zones')}>Зоны / Маршруты</button>
            <span style={{ marginLeft: 'auto', color: 'var(--muted)' }}>Онлайн</span>
            <span className={`switch ${onCount ? 'on' : ''}`} />
            <button className="icon-btn" title="Открыть карту на весь экран" onClick={() => go('map')}><Icon name="map" size={18} /></button>
          </div>
          <MapView height={360} onReady={(m) => {
            mapRef.current = m;
            for (const x of Object.values(online)) m.marker(`d:${x.driverId}`, [x.lat, x.lng], x.busy ? 'busy' : 'free');
          }} />
          <div className="legend">
            <span><i style={{ background: '#16a34a' }} />Свободен ({freeCount})</span>
            <span><i style={{ background: '#2563eb' }} />На заказе ({onCount - freeCount})</span>
            <span><i style={{ background: '#6b7280' }} />Не в сети ({Math.max(0, d.drivers.approved - onCount)})</span>
          </div>
        </div>

        <div className="card">
          <header><h3 style={{ fontSize: 20 }}>Водители ({d.drivers.approved})</h3>
            <button className="icon-btn" title="Все водители" onClick={() => go('drivers')}><Icon name="list" size={18} /></button></header>
          <div className="pill-tabs" style={{ marginBottom: 10 }}>
            <button className={dTab === 'all' ? 'active' : ''} onClick={() => setDTab('all')}>Все</button>
            <button className={dTab === 'on' ? 'active' : ''} onClick={() => setDTab('on')}>Онлайн <span className="n">{onCount}</span></button>
            <button className={dTab === 'off' ? 'active' : ''} onClick={() => setDTab('off')}>Офлайн <span className="n">{Math.max(0, d.drivers.approved - onCount)}</span></button>
          </div>
          <div className="search" style={{ marginBottom: 6 }}><Icon name="list" size={16} />
            <input placeholder="Поиск по имени, телефону или номеру…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <div style={{ maxHeight: 380, overflowY: 'auto' }}>
            {driversShown.map((x) => {
              const pos = online[x.id];
              const st = !pos ? { t: 'Не в сети', c: '#334155' } : pos.busy ? { t: 'На заказе', c: '#7c5b0b' } : { t: 'Свободен', c: '#15803d' };
              return (
                <div key={x.id} className="drv-row clickable" onClick={() => go('drivers')}>
                  <div className="ava"><Icon name="user" size={20} /><i className={pos ? 'on' : ''} /></div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div><b>{x.name ?? x.phone}</b></div>
                    <div className="sub">{x.car ? `${x.car.brand} ${x.car.model} · ${x.car.plate}` : x.phone}</div>
                  </div>
                  <span className="st-pill" style={{ background: st.c }}>{st.t}</span>
                </div>
              );
            })}
            {!driversShown.length && <div className="muted" style={{ padding: 12 }}>Нет водителей</div>}
          </div>
        </div>
      </div>

      <div className="card">
        <header>
          <h3 style={{ fontSize: 20, display: 'flex', gap: 10, alignItems: 'center' }}><Icon name="car" size={24} /> Активные заказы ({(counts?.new ?? 0) + (counts?.work ?? 0) + (counts?.road ?? 0)})</h3>
          <div className="actions" style={{ marginTop: 0 }}>
            <button className="icon-btn" title="Обновить" onClick={() => { reloadOrders(); reloadCounts(); }}><Icon name="refresh" size={18} /></button>
            <button onClick={() => go('orders')}><span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><Icon name="plus" size={16} /> Все заказы</span></button>
          </div>
        </header>
        <div className="pill-tabs" style={{ marginBottom: 10 }}>
          {ORDER_TABS.map((x) => <button key={x.id} className={tab === x.id ? 'active' : ''} onClick={() => setTab(x.id)}>{x.label} <span className="n">{counts?.[x.id] ?? '…'}</span></button>)}
        </div>
        <div className="scroll-x">
          <table>
            <thead><tr><th>№ заказа</th><th>Клиент</th><th>Откуда</th><th /><th>Куда</th><th>Водитель</th><th>Статус</th><th>Время</th><th>Сумма</th><th /></tr></thead>
            <tbody>
              {(orderList ?? []).map((o) => {
                const drv = o.driverId ? byId[o.driverId] : null;
                const m = sinceMin(o.createdAt);
                return (
                  <tr key={o.id} className="clickable" onClick={() => go('orders')}>
                    <td><span className="ord-no">№{o.number}</span></td>
                    <td>{o.clientPhone}</td>
                    <td className="ellipsis">{o.fromAddress}</td>
                    <td style={{ color: 'var(--muted)' }}>→</td>
                    <td className="ellipsis">{o.toAddress ?? '—'}</td>
                    <td>{drv ? (drv.car?.plate ?? drv.name) : '—'}</td>
                    <td><span className="st-pill" style={{ background: PILL[o.status] ?? '#334155' }}>{STATUS[o.status]?.label ?? o.status}</span></td>
                    <td>{o.status === 'COMPLETED' ? '—' : m !== null ? `${m} мин` : '—'}</td>
                    <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{fmt.sum(o.finalPrice ?? o.estimatedPrice)}</td>
                    <td style={{ whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      <a className="mini-act" href={`tel:${o.clientPhone}`} title="Позвонить клиенту"><Icon name="phone" size={16} /></a>{' '}
                      <button className="mini-act alt" title="Показать на карте" onClick={() => mapRef.current?.center([o.fromLat, o.fromLng], 16)}><Icon name="pin" size={16} /></button>
                    </td>
                  </tr>
                );
              })}
              {!orderList?.length && <tr><td colSpan={10} className="muted">Заказов нет</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="dash-bottom">
        <div className="card">
          <header><h3 style={{ fontSize: 20, display: 'flex', gap: 10, alignItems: 'center' }}><Icon name="chart" size={22} /> Аналитика <span className="muted" style={{ fontSize: 14 }}>(сегодня)</span></h3></header>
          <div className="analytics">
            <div>
              <div className="bars">{hours.map((v, h) => <div key={h} data-tip={`${String(h).padStart(2, '0')}:00 · заказов: ${v}`} style={{ height: `${(v / maxH) * 100}%` }} />)}</div>
              <div className="bars-x">{Array.from({ length: 12 }, (_, i) => <span key={i}>{String(i * 2).padStart(2, '0')}:00</span>)}</div>
            </div>
            <div className="donut-wrap">
              <svg viewBox="0 0 100 100" width="130" height="130" style={{ transform: 'rotate(-90deg)' }}>
                <circle cx="50" cy="50" r="42" fill="none" stroke="#1f2c45" strokeWidth="12" />
                <circle cx="50" cy="50" r="42" fill="none" stroke="#22c55e" strokeWidth="12" strokeDasharray={`${arc(done)} 999`} />
                <circle cx="50" cy="50" r="42" fill="none" stroke="#facc15" strokeWidth="12" strokeDasharray={`0 ${arc(done)} ${arc(inproc)} 999`} />
                <circle cx="50" cy="50" r="42" fill="none" stroke="#3b82f6" strokeWidth="12" strokeDasharray={`0 ${arc(done) + arc(inproc)} ${arc(canc)} 999`} />
                <text x="50" y="50" textAnchor="middle" dominantBaseline="middle" fill="#fff" fontSize="20" fontWeight="800" transform="rotate(90 50 50)">{t.total}</text>
              </svg>
              <div className="donut-legend">
                <div><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: '#22c55e', marginRight: 6 }} />Завершено <b>{done}</b></div>
                <div><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: '#facc15', marginRight: 6 }} />В процессе <b>{inproc}</b></div>
                <div><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: '#3b82f6', marginRight: 6 }} />Отменено <b>{canc}</b></div>
              </div>
            </div>
          </div>
        </div>
        <div className="card">
          <header><h3 style={{ fontSize: 20, display: 'flex', gap: 10, alignItems: 'center' }}><Icon name="chart" size={22} /> Ключевые показатели</h3></header>
          <div className="metric"><Icon name="car" /> Средний чек <b>{fmt.sum(t.avgCheck)}</b></div>
          <div className="metric"><Icon name="clock" /> Среднее время подачи <b>{t.avgPickupMin ? `${t.avgPickupMin} мин` : '—'}</b></div>
          <div className="metric"><Icon name="swap" /> Средняя поездка <b>{t.avgTripKm ? `${t.avgTripKm} км` : '—'}</b></div>
          <div className="metric"><Icon name="star" /> Рейтинг сервиса (30 дн.) <b>{d.rating30d ? `${d.rating30d} / 5` : '—'}</b></div>
        </div>
      </div>
    </>
  );
}

function Kpi({ icon, color, label, value, grow }: { icon: string; color: string; label: string; value: React.ReactNode; grow?: number | null }) {
  return (
    <div className="kpi">
      <div className="k-ic" style={{ background: `${color}22`, color }}><Icon name={icon} size={26} /></div>
      <div style={{ minWidth: 0 }}>
        <div className="k-label">{label}</div>
        <div className="k-value">{value}{grow !== undefined && grow !== null && <span className={`k-grow ${grow < 0 ? 'neg' : ''}`}>{grow >= 0 ? '↑' : '↓'} {Math.abs(grow)}%</span>}</div>
      </div>
    </div>
  );
}
