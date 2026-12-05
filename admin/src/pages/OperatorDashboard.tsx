// «Панель оператора» SuperTaxi: показатели дня, живая карта с машинами по статусам, список водителей
// (позывной, фото, статус, заряд телефона, время до клиента), активные заказы и аналитика за сегодня.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, auth, fmt, realtime, STATUS } from '../api';
import { Icon } from '../brand';
import { useAsync } from '../ui';
import { MapView } from './LiveMap';
import { NewOrder, OrderModal } from './Orders';
import { MarkerKind, PanelMap } from '../maps';

type DriverPos = {
  driverId: string; lat: number; lng: number; busy: boolean; order: string | null; classes: string[]; heading?: number;
  breakSince?: number | null; battery?: number | null; orderNumber?: number | null; orderStatus?: string | null;
  remainM?: number | null; etaMin?: number | null;
};
const ACTIVE = 'SEARCHING,ASSIGNED,ARRIVED,IN_PROGRESS,SCHEDULED,NO_DRIVERS';
const ORDER_TABS: { id: string; label: string; statuses: string; period?: boolean }[] = [
  { id: 'all', label: 'Все', statuses: `${ACTIVE},COMPLETED`, period: true },
  { id: 'new', label: 'Новые', statuses: 'SEARCHING,SCHEDULED,NO_DRIVERS' },
  { id: 'work', label: 'В работе', statuses: 'ASSIGNED,ARRIVED' },
  { id: 'road', label: 'В пути', statuses: 'IN_PROGRESS' },
  { id: 'done', label: 'Завершённые', statuses: 'COMPLETED', period: true },
];
const PERIODS: Record<string, { label: string; from: () => Date }> = {
  today: { label: 'Сегодня', from: () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; } },
  yesterday: { label: 'Со вчера', from: () => { const d = new Date(); d.setHours(0, 0, 0, 0); return new Date(d.getTime() - 86400_000); } },
  week: { label: '7 дней', from: () => new Date(Date.now() - 7 * 86400_000) },
};
const PILL: Record<string, string> = {
  SEARCHING: '#7c5b0b', SCHEDULED: '#334155', NO_DRIVERS: '#7f1d1d', ASSIGNED: '#7c5b0b', ARRIVED: '#5b21b6',
  IN_PROGRESS: '#1d4ed8', COMPLETED: '#334155', CANCELLED: '#3f3f46',
};
// статус водителя для карты, списка и легенды
type DState = { kind: MarkerKind; label: string; color: string; info: React.ReactNode };
const KIND_COLOR: Record<string, string> = { free: '#22c55e', busy: '#facc15', pause: '#ef4444', offline: '#9ca3af' };
const sinceMin = (ms?: number | string | null) => (ms ? Math.max(0, Math.round((Date.now() - new Date(ms).getTime()) / 60000)) : null);
const kmText = (m?: number | null) => (m == null ? '' : m < 1000 ? `${m} м` : `${(m / 1000).toFixed(1).replace('.', ',')} км`);

function driverState(pos?: DriverPos): DState {
  if (!pos) return { kind: 'offline', label: 'Не в сети', color: '#334155', info: null };
  if (pos.busy) {
    const road = pos.orderStatus === 'IN_PROGRESS';
    const arrived = pos.orderStatus === 'ARRIVED';
    return {
      kind: 'busy', label: road ? 'В пути' : arrived ? 'На месте' : 'На заказе', color: road ? '#1d4ed8' : arrived ? '#5b21b6' : '#7c5b0b',
      info: pos.etaMin ? (road ? `${pos.etaMin} мин • ${kmText(pos.remainM)}` : `доех. ${pos.etaMin} мин`) : arrived ? 'ждёт клиента' : null,
    };
  }
  if (pos.breakSince) return { kind: 'pause', label: 'Перерыв', color: '#4338ca', info: `${sinceMin(pos.breakSince)} мин` };
  return { kind: 'free', label: 'Свободен', color: '#15803d', info: pos.battery != null ? <Battery v={pos.battery} /> : null };
}

export default function OperatorDashboard({ go }: { go: (page: string) => void }) {
  const { data: d, reload } = useAsync(() => api('/admin/dashboard'), []);
  const { data: allDrivers } = useAsync(() => api<any[]>('/admin/drivers', { query: { status: 'APPROVED' } }), []);
  const [online, setOnline] = useState<Record<string, DriverPos>>({});
  const [tab, setTab] = useState('all');
  const [period, setPeriod] = useState('today');
  const [dTab, setDTab] = useState<'all' | 'on' | 'off'>('all');
  const [q, setQ] = useState('');
  const [onlyOnline, setOnlyOnline] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [openOrder, setOpenOrder] = useState<string | null>(null);
  const mapRef = useRef<PanelMap | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const mapCard = useRef<HTMLDivElement>(null);

  const query = (t: typeof ORDER_TABS[number], limit: number) =>
    ({ status: t.statuses, limit, ...(t.period ? { from: PERIODS[period].from().toISOString() } : {}) });
  const { data: orderList, reload: reloadOrders } = useAsync(
    () => api<any[]>('/admin/orders', { query: query(ORDER_TABS.find((t) => t.id === tab)!, 8) }), [tab, period]);
  const { data: counts, reload: reloadCounts } = useAsync(async () => {
    const res: Record<string, number> = {};
    await Promise.all(ORDER_TABS.map(async (t) => { res[t.id] = (await api<any[]>('/admin/orders', { query: query(t, 100) })).length; }));
    return res;
  }, [period]);

  // водители на линии: начальная загрузка, realtime и обновление статусов/ETA раз в 15 секунд
  useEffect(() => {
    const load = () => api<DriverPos[]>('/admin/drivers/online').then((list) => setOnline(Object.fromEntries(list.map((x) => [x.driverId, x])))).catch(() => null);
    load();
    const timer = setInterval(load, 15_000);
    const s = realtime();
    const loc = (x: any) => setOnline((cur) => ({ ...cur, [x.driverId]: { ...(cur[x.driverId] ?? { busy: false, order: null, classes: [] }), ...x } }));
    const st = (x: any) => {
      if (!x.online) { setOnline((cur) => { const n = { ...cur }; delete n[x.driverId]; return n; }); return; }
      if ('breakSince' in x) setOnline((cur) => (cur[x.driverId] ? { ...cur, [x.driverId]: { ...cur[x.driverId], breakSince: x.breakSince } } : cur));
      else load();
    };
    const upd = () => { reloadOrders(); reloadCounts(); reload(); load(); };
    s.on('driver:location', loc); s.on('driver:status', st); s.on('order:update', upd);
    return () => { clearInterval(timer); s.off('driver:location', loc); s.off('driver:status', st); s.off('order:update', upd); };
  }, [reloadOrders, reloadCounts, reload]);

  const byId = useMemo(() => Object.fromEntries((allDrivers ?? []).map((x) => [x.id, x])), [allDrivers]);
  const name = (id: string) => byId[id]?.callsign ?? byId[id]?.name ?? 'Водитель';

  // машины на карте: онлайн по статусу; офлайн — серым в последней точке (за сутки), если выключен фильтр «Онлайн»
  const drawMarkers = (m: PanelMap) => {
    m.clear('d:');
    for (const x of Object.values(online)) {
      const s = driverState(x);
      m.marker(`d:${x.driverId}`, [x.lat, x.lng], s.kind, `${name(x.driverId)} · ${s.label}`, { onClick: () => setPicked(x.driverId) });
    }
    if (!onlyOnline) {
      for (const x of allDrivers ?? []) {
        if (online[x.id] || !x.lastLat || (sinceMin(x.lastSeenAt) ?? 1e9) > 24 * 60) continue;
        m.marker(`d:${x.id}`, [x.lastLat, x.lastLng], 'offline', `${x.callsign ?? x.name} · не в сети`, { onClick: () => setPicked(x.id) });
      }
    }
  };
  useEffect(() => { if (mapRef.current) drawMarkers(mapRef.current); }, [online, onlyOnline, allDrivers, mapReady]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = Object.values(online);
  const onCount = list.length;
  const cnt = {
    free: list.filter((x) => !x.busy && !x.breakSince).length,
    busy: list.filter((x) => x.busy).length,
    pause: list.filter((x) => !x.busy && x.breakSince).length,
  };
  const offCount = Math.max(0, (d?.drivers.approved ?? 0) - onCount);
  const driversShown = (allDrivers ?? [])
    .filter((x) => dTab === 'all' || (dTab === 'on' ? !!online[x.id] : !online[x.id]))
    .filter((x) => !q || `${x.callsign ?? ''} ${x.name ?? ''} ${x.phone} ${x.car?.plate ?? ''} ${x.id}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(!!online[b.id]) - Number(!!online[a.id]))
    .slice(0, 40);

  const pick = (id: string) => {
    setPicked(id);
    const p = online[id] ?? (byId[id]?.lastLat ? { lat: byId[id].lastLat, lng: byId[id].lastLng } : null);
    if (p) mapRef.current?.center([p.lat, p.lng], 15);
  };
  const fitAll = () => { const pts = list.map((x) => [x.lat, x.lng] as [number, number]); if (pts.length) mapRef.current?.fit(pts); };

  if (!d) return null;
  const t = d.today;
  const hours = Array.from({ length: 18 }, (_, i) => d.byHour.find((x: any) => x.hour === i + 6)?.orders ?? 0); // 06:00–23:00
  const yMax = Math.max(4, Math.ceil(Math.max(...hours) / 4) * 4);
  const done = t.completed, inproc = t.inProgress, canc = t.cancelled + t.noDrivers;
  const totalDonut = Math.max(1, done + inproc + canc);
  const pct = (v: number) => Math.round((v / totalDonut) * 100);
  const arc = (v: number) => (v / totalDonut) * 2 * Math.PI * 42;
  const pickedPos = picked ? online[picked] : undefined;
  const pickedSt = driverState(pickedPos);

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
        <div className="card" ref={mapCard}>
          <div className="pill-tabs" style={{ marginBottom: 10, alignItems: 'center' }}>
            <button className="active">Карта в реальном времени</button>
            <button onClick={() => go('pricing-zones')}>Зоны / Маршруты</button>
            <span style={{ marginLeft: 'auto', color: 'var(--muted)' }} title="Включено — только водители на линии; выключено — ещё и последние точки офлайн-водителей">Онлайн</span>
            <button className={`switch ${onlyOnline ? 'on' : ''}`} aria-label="Только онлайн" onClick={() => setOnlyOnline(!onlyOnline)} />
            <button className="icon-btn" title="Карта на весь экран" onClick={() => mapCard.current?.requestFullscreen?.().catch(() => null)}><Icon name="expand" size={18} /></button>
          </div>
          <div style={{ position: 'relative' }}>
            <MapView height={420} onReady={(m) => { mapRef.current = m; setMapReady(true); }} />
            <button className="map-fab" title="Показать всех водителей" onClick={fitAll}><Icon name="target" size={18} /></button>
            {picked && (
              <div className="map-pop">
                <div className="mp-ic" style={{ background: KIND_COLOR[pickedSt.kind] }}><Icon name="car" size={22} /></div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <b>Водитель: {name(picked)}</b>
                  {pickedPos?.orderNumber && <div>Заказ №{pickedPos.orderNumber}</div>}
                  <div style={{ color: KIND_COLOR[pickedSt.kind] }}>{pickedPos?.orderStatus === 'ASSIGNED' ? 'В пути к клиенту' : pickedSt.label}</div>
                  {pickedPos?.etaMin && <div><b>{pickedPos.etaMin} мин • {kmText(pickedPos.remainM)}</b></div>}
                  {!pickedPos && byId[picked]?.lastSeenAt && <div className="muted">был на связи {fmt.dt(byId[picked].lastSeenAt)}</div>}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <button className="mini-x" title="Закрыть" onClick={() => setPicked(null)}>×</button>
                  {byId[picked]?.phone && <a className="mini-x" href={`tel:${byId[picked].phone}`} title="Позвонить водителю"><Icon name="phone" size={14} /></a>}
                </div>
              </div>
            )}
          </div>
          <div className="legend">
            <span><CarIcon c={KIND_COLOR.free} />Свободен ({cnt.free})</span>
            <span><CarIcon c={KIND_COLOR.busy} />На заказе ({cnt.busy})</span>
            <span><CarIcon c={KIND_COLOR.pause} />Занят (перерыв) ({cnt.pause})</span>
            <span><CarIcon c={KIND_COLOR.offline} />Не в сети ({offCount})</span>
          </div>
        </div>

        <div className="card">
          <header><h3 style={{ fontSize: 20 }}>Водители ({d.drivers.approved})</h3>
            <button className="icon-btn" title="Фильтры и все водители" onClick={() => go('drivers')}><Icon name="filter" size={18} /></button></header>
          <div className="pill-tabs" style={{ marginBottom: 10 }}>
            <button className={dTab === 'all' ? 'active' : ''} onClick={() => setDTab('all')}>Все</button>
            <button className={dTab === 'on' ? 'active' : ''} onClick={() => setDTab('on')}>Онлайн <span className="n ok">{onCount}</span></button>
            <button className={dTab === 'off' ? 'active' : ''} onClick={() => setDTab('off')}>Офлайн <span className="n">{offCount}</span></button>
          </div>
          <div className="search" style={{ marginBottom: 6 }}><Icon name="search" size={16} />
            <input placeholder="Поиск по позывному, имени, телефону или номеру…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <div style={{ maxHeight: 380, overflowY: 'auto' }}>
            {driversShown.map((x) => {
              const pos = online[x.id];
              const st = driverState(pos);
              return (
                <div key={x.id} className={`drv-row clickable ${picked === x.id ? 'picked' : ''}`} onClick={() => pick(x.id)}>
                  <div className="ava">
                    {x.photoDocId ? <img src={`/api/admin/documents/${x.photoDocId}/file?token=${auth.token}`} alt="" /> : <Icon name="user" size={20} />}
                    <i className={pos ? 'on' : ''} />
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="ellipsis">{x.callsign && <b className="callsign">{x.callsign}</b>} <b>{x.name ?? x.phone}</b></div>
                    <div className="sub ellipsis">{x.car ? `${x.car.brand} ${x.car.model} · ${x.car.plate}` : x.phone}</div>
                  </div>
                  <div className="drv-st">
                    <span className="st-pill" style={{ background: st.color }}>{st.label}</span>
                    {st.info && <span className="sub">{st.info}</span>}
                  </div>
                  <span className="chev">›</span>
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
            <select value={period} onChange={(e) => setPeriod(e.target.value)} title="Период для вкладок «Все» и «Завершённые»">
              {Object.entries(PERIODS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
            <button className="icon-btn" title="Обновить" onClick={() => { reloadOrders(); reloadCounts(); }}><Icon name="refresh" size={18} /></button>
            <button onClick={() => setCreating(true)}><span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><Icon name="plus" size={16} /> Создать заказ</span></button>
          </div>
        </header>
        <div className="pill-tabs" style={{ marginBottom: 10 }}>
          {ORDER_TABS.map((x) => <button key={x.id} className={tab === x.id ? 'active' : ''} onClick={() => setTab(x.id)}>{x.label} <span className="n">{counts?.[x.id] ?? '…'}</span></button>)}
        </div>
        <div className="scroll-x">
          <table>
            <thead><tr><th>№ заказа</th><th>Клиент</th><th>Откуда</th><th /><th>Куда</th><th>Водитель</th><th>Статус</th><th title="До клиента или до точки назначения; для заказов в поиске — сколько ждут">Время</th><th>Сумма</th><th /></tr></thead>
            <tbody>
              {(orderList ?? []).map((o) => {
                const pos = o.driverId ? online[o.driverId] : undefined;
                const eta = pos && pos.order === o.id ? pos.etaMin : null;
                const time = o.status === 'COMPLETED' || o.status === 'CANCELLED' ? '—'
                  : eta ? `${eta} мин` : ['SEARCHING', 'NO_DRIVERS'].includes(o.status) ? `ждёт ${sinceMin(o.createdAt)} мин` : '—';
                return (
                  <tr key={o.id} className="clickable" onClick={() => setOpenOrder(o.id)}>
                    <td><span className="ord-no">№{o.number}</span></td>
                    <td>{o.clientPhone}</td>
                    <td className="ellipsis">{o.fromAddress}</td>
                    <td style={{ color: 'var(--muted)' }}>→</td>
                    <td className="ellipsis">{o.toAddress ?? '—'}</td>
                    <td>{o.driverId ? name(o.driverId) : '—'}</td>
                    <td><span className="st-pill" style={{ background: PILL[o.status] ?? '#334155' }}>{STATUS[o.status]?.label ?? o.status}</span></td>
                    <td style={{ whiteSpace: 'nowrap' }}>{time}</td>
                    <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{fmt.sum(o.finalPrice ?? o.estimatedPrice)}</td>
                    <td style={{ whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                      {o.status === 'COMPLETED'
                        ? <button className="mini-act alt" title="Чек и детали поездки" onClick={() => setOpenOrder(o.id)}><Icon name="file" size={16} /></button>
                        : <a className="mini-act" href={`tel:${o.clientPhone}`} title="Позвонить клиенту"><Icon name="phone" size={16} /></a>}{' '}
                      <button className="mini-act alt" title="Показать на карте" onClick={() => { if (o.driverId && online[o.driverId]) pick(o.driverId); else mapRef.current?.center([o.fromLat, o.fromLng], 16); }}><Icon name="pin" size={16} /></button>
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
            <div className="chart">
              <div className="y-axis">{[4, 3, 2, 1, 0].map((k) => <span key={k}>{(yMax / 4) * k}</span>)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="bars" style={{ gridTemplateColumns: `repeat(${hours.length}, 1fr)` }}>
                  {hours.map((v, i) => <div key={i} data-tip={`${String(i + 6).padStart(2, '0')}:00 · заказов: ${v}`} style={{ height: `${(v / yMax) * 100}%` }} />)}
                </div>
                <div className="bars-x" style={{ gridTemplateColumns: `repeat(${hours.length / 2}, 1fr)` }}>
                  {Array.from({ length: hours.length / 2 }, (_, i) => <span key={i}>{String(6 + i * 2).padStart(2, '0')}:00</span>)}
                </div>
              </div>
            </div>
            <div className="donut-wrap">
              <svg viewBox="0 0 100 100" width="140" height="140" style={{ transform: 'rotate(-90deg)' }}>
                <circle cx="50" cy="50" r="42" fill="none" stroke="#1f2c45" strokeWidth="12" />
                <circle cx="50" cy="50" r="42" fill="none" stroke="#22c55e" strokeWidth="12" strokeDasharray={`${arc(done)} 999`} />
                <circle cx="50" cy="50" r="42" fill="none" stroke="#facc15" strokeWidth="12" strokeDasharray={`0 ${arc(done)} ${arc(inproc)} 999`} />
                <circle cx="50" cy="50" r="42" fill="none" stroke="#3b82f6" strokeWidth="12" strokeDasharray={`0 ${arc(done) + arc(inproc)} ${arc(canc)} 999`} />
                <g transform="rotate(90 50 50)">
                  <text x="50" y="47" textAnchor="middle" fill="#fff" fontSize="18" fontWeight="800">{t.total}</text>
                  <text x="50" y="60" textAnchor="middle" fill="#94a3b8" fontSize="8">заказов</text>
                </g>
              </svg>
              <div className="donut-legend">
                <div><i style={{ background: '#22c55e' }} />Завершено<b>{done} <small>({pct(done)}%)</small></b></div>
                <div><i style={{ background: '#facc15' }} />В процессе<b>{inproc} <small>({pct(inproc)}%)</small></b></div>
                <div><i style={{ background: '#3b82f6' }} />Отменено<b>{canc} <small>({pct(canc)}%)</small></b></div>
              </div>
            </div>
          </div>
        </div>
        <div className="card">
          <header><h3 style={{ fontSize: 20, display: 'flex', gap: 10, alignItems: 'center' }}><Icon name="chart" size={22} /> Ключевые показатели</h3></header>
          <div className="metric"><Icon name="car" /> Средний чек <b>{fmt.sum(t.avgCheck)}</b></div>
          <div className="metric"><Icon name="clock" /> Среднее время подачи <b>{t.avgPickupMin ? `${String(t.avgPickupMin).replace('.', ',')} мин` : '—'}</b></div>
          <div className="metric"><Icon name="swap" /> Средняя поездка <b>{t.avgTripKm ? `${String(t.avgTripKm).replace('.', ',')} км` : '—'}</b></div>
          <div className="metric"><Icon name="star" /> Рейтинг сервиса <b>{d.rating30d ? `${String(d.rating30d).replace('.', ',')} / 5` : '—'}</b></div>
        </div>
      </div>
      {creating && <NewOrder onClose={() => { setCreating(false); reloadOrders(); reloadCounts(); }} />}
      {openOrder && <OrderModal id={openOrder} onClose={() => setOpenOrder(null)} />}
    </>
  );
}

function Battery({ v }: { v: number }) {
  const c = v <= 15 ? '#ef4444' : v <= 35 ? '#facc15' : '#22c55e';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} title="Заряд телефона водителя">
      <svg width="20" height="11" viewBox="0 0 20 11"><rect x=".5" y=".5" width="17" height="10" rx="2" fill="none" stroke={c} /><rect x="18" y="3.5" width="1.5" height="4" rx=".5" fill={c} /><rect x="2" y="2" width={Math.max(1, (14 * v) / 100)} height="7" rx="1" fill={c} /></svg>
      {v}%
    </span>
  );
}

function CarIcon({ c }: { c: string }) {
  return (
    <svg width="22" height="14" viewBox="4 9 22 15" style={{ marginRight: 6, verticalAlign: '-2px' }}>
      <path d="M7 17.5l1.6-4.6A2.5 2.5 0 0 1 11 11h8a2.5 2.5 0 0 1 2.4 1.9L23 17.5v4a1 1 0 0 1-1 1h-1.5a1 1 0 0 1-1-1V21h-9v.5a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1z" fill={c} />
    </svg>
  );
}

function Kpi({ icon, color, label, value, grow }: { icon: string; color: string; label: string; value: React.ReactNode; grow?: number | null }) {
  return (
    <div className="kpi">
      <div className="k-ic" style={{ background: `${color}22`, color }}><Icon name={icon} size={26} /></div>
      <div style={{ minWidth: 0 }}>
        <div className="k-label">{label}</div>
        <div className="k-value">{value}{grow !== undefined && grow !== null && <span className={`k-grow ${grow < 0 ? 'neg' : ''}`}>{grow >= 0 ? '↑' : '↓'} {grow >= 0 ? '+' : '−'}{Math.abs(grow)}%</span>}</div>
      </div>
    </div>
  );
}
