// «Межгород и линии»: направления и цены, городские линии с остановками на карте, рейсы, заявки, брони.
// Все цены задаёт оператор здесь; приложения клиента и «SuperTaxi Маршрут» читают их с сервера.
import { useEffect, useRef, useState } from 'react';
import { api, fmt, realtime } from '../api';
import { Card, Modal, Stat, useAsync, useToast } from '../ui';
import type { LL, PanelMap } from '../maps';
import { MapView } from './LiveMap';

const TRIP_RU: Record<string, { label: string; color: string }> = {
  SCHEDULED: { label: 'Запланирован', color: '#6b7280' }, BOARDING: { label: 'Посадка', color: '#f59e0b' },
  ON_ROUTE: { label: 'В пути', color: '#2563eb' }, FINISHED: { label: 'Завершён', color: '#16a34a' }, CANCELLED: { label: 'Отменён', color: '#dc2626' },
};
const BOOK_RU: Record<string, { label: string; color: string }> = {
  REQUESTED: { label: 'Заявка', color: '#f59e0b' }, BOOKED: { label: 'Забронировано', color: '#2563eb' }, BOARDED: { label: 'В машине', color: '#7c3aed' },
  DONE: { label: 'Выполнено', color: '#16a34a' }, CANCELLED: { label: 'Отменено', color: '#dc2626' }, NO_SHOW: { label: 'Неявка', color: '#6b7280' },
};
const Pill = ({ s, map }: { s: string; map: Record<string, { label: string; color: string }> }) =>
  <span className="badge" style={{ background: map[s]?.color ?? '#999' }}>{map[s]?.label ?? s}</span>;

/** Поле datetime-local трактуем как время Ташкента (UTC+5) независимо от часового пояса компьютера оператора. */
const toIso = (v: string) => new Date(`${v}:00+05:00`).toISOString();
const tashkent = (d = new Date()) => new Date(d.getTime() + 5 * 3600_000).toISOString();
const dtTk = (s?: string | null) => (s ? new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tashkent' }) : '—');
const timeTk = (s: string) => new Date(s).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tashkent' });

/** Перезагрузка по событию routes:update (с паузой, чтобы серия событий не дёргала сервер). */
function useRoutesLive(reload: () => void) {
  const ref = useRef(reload); ref.current = reload;
  useEffect(() => {
    const s = realtime();
    let t: any = null;
    const h = () => { clearTimeout(t); t = setTimeout(() => ref.current(), 400); };
    s.on('routes:update', h);
    return () => { s.off('routes:update', h); clearTimeout(t); };
  }, []);
}

/** Водители «Маршрута», допущенные к услуге. */
function useRouteDrivers(service: 'INTERCITY' | 'LINE') {
  const { data } = useAsync(() => api<any[]>('/admin/drivers', { query: { status: 'APPROVED' } }), []);
  return (data ?? []).filter((d) => (d.services ?? []).includes(service));
}

const TABS = [
  { id: 'trips', label: 'Рейсы' }, { id: 'requests', label: 'Заявки межгорода' }, { id: 'bookings', label: 'Журнал броней' },
  { id: 'directions', label: 'Направления и цены' }, { id: 'lines', label: 'Городские линии' },
] as const;

export default function RoutesPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('trips');
  const { data: st, reload } = useAsync(() => api('/admin/routes/stats'), []);
  useRoutesLive(reload);
  return (
    <>
      {st && (
        <div className="stats">
          <Stat label="Броней сегодня" value={st.bookings} hint={`межгород ${st.intercity} · линии ${st.line}`} />
          <Stat label="Выполнено на сумму" value={fmt.sum(st.revenue)} hint="оплата водителю наличными" />
          <Stat label="Открытые заявки" value={st.requestsOpen} hint="межгород без водителя" />
          <Stat label="Машин на линиях" value={st.onLine} hint="сейчас в пути" />
        </div>
      )}
      <div className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : 'ghost'} onClick={() => setTab(t.id)}>
            {t.label}{t.id === 'requests' && st?.requestsOpen > 0 && <span className="count">{st.requestsOpen}</span>}
          </button>
        ))}
      </div>
      {tab === 'trips' && <Trips />}
      {tab === 'requests' && <Requests />}
      {tab === 'bookings' && <Bookings />}
      {tab === 'directions' && <Directions />}
      {tab === 'lines' && <Lines />}
    </>
  );
}

// ================================================================ рейсы
function Trips() {
  const [date, setDate] = useState(tashkent().slice(0, 10));
  const [kind, setKind] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  const { data, reload } = useAsync(() => api('/admin/routes/trips', { query: { date, kind } }), [date, kind]);
  useRoutesLive(reload);
  return (
    <Card title="Рейсы на дату" actions={<button onClick={() => setCreate(true)}>Создать рейс межгорода</button>}>
      <div className="filters">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Межгород и линии</option><option value="INTERCITY">Только межгород</option><option value="LINE">Только линии</option>
        </select>
        <span className="muted">Показываются рейсы с выездом в этот день и все машины, которые сейчас в пути.</span>
      </div>
      <table>
        <thead><tr><th>Выезд</th><th>Маршрут</th><th>Водитель</th><th>Места</th><th>Статус</th><th>Сумма броней</th></tr></thead>
        <tbody>
          {(data?.trips ?? []).map((t: any) => {
            const used = t.kind === 'INTERCITY' ? (t.taken ?? []).length : t.onboard;
            return (
              <tr key={t.id} className="clickable" onClick={() => setOpen(t.id)}>
                <td><b>{timeTk(t.departAt)}</b><div className="muted">{t.kind === 'INTERCITY' ? 'межгород' : `линия, ${t.forward ? 'прямое' : 'обратное'}`}</div></td>
                <td>{t.title}</td>
                <td>{t.driver.name}<div className="muted">{t.driver.phone} · {t.driver.car}</div></td>
                <td>{used} / {t.seatsTotal}{t.kind === 'LINE' && <div className="muted">в машине сейчас</div>}</td>
                <td><Pill s={t.status} map={TRIP_RU} /></td>
                <td>{fmt.sum(t.revenue)}</td>
              </tr>
            );
          })}
          {data && !data.trips.length && <tr><td colSpan={6} className="muted">Рейсов нет</td></tr>}
        </tbody>
      </table>
      {open && <TripModal id={open} onClose={() => { setOpen(null); reload(); }} />}
      {create && <CreateTrip date={date} onClose={() => { setCreate(false); reload(); }} />}
    </Card>
  );
}

function SeatMap({ total, taken }: { total: number; taken: number[] }) {
  // 1 — переднее место рядом с водителем, далее ряды по 3
  const rest = Array.from({ length: total - 1 }, (_, i) => i + 2);
  const cell = (n: number) => <div key={n} className={`seat ${taken.includes(n) ? 'busy' : ''}`}>{n}</div>;
  return (
    <div className="seatmap">
      <div className="seat-row"><div className="seat driver">Вод.</div>{cell(1)}</div>
      {Array.from({ length: Math.ceil(rest.length / 3) }, (_, r) => <div key={r} className="seat-row">{rest.slice(r * 3, r * 3 + 3).map(cell)}</div>)}
    </div>
  );
}

function TripModal({ id, onClose }: { id: string; onClose: () => void }) {
  const toast = useToast();
  const { data: trip, reload } = useAsync(() => api(`/admin/routes/trips/${id}`), [id]);
  useRoutesLive(reload);
  if (!trip) return null;
  const cancel = async () => {
    const reason = prompt('Причина отмены (увидят пассажиры и водитель)');
    if (!reason) return;
    try { await api(`/admin/routes/trips/${id}/cancel`, { method: 'POST', body: { reason } }); toast.ok('Рейс отменён'); onClose(); } catch (e) { toast.err(e); }
  };
  return (
    <Modal title={`${trip.title} · ${dtTk(trip.departAt)}`} onClose={onClose}>
      {toast.node}
      <div className="kv">
        <div>Водитель</div><div>{trip.driver?.name} · {trip.driver?.phone}<div className="muted">{trip.driver?.car}</div></div>
        <div>Статус</div><div><Pill s={trip.status} map={TRIP_RU} /></div>
        <div>Мест</div><div>{trip.seatsTotal}{trip.kind === 'INTERCITY' && (trip.wholeCarAllowed ? ' · можно выкупить всю машину' : ' · только по местам')}</div>
        <div>Сумма броней</div><div>{fmt.sum(trip.revenue)}</div>
        {trip.comment && <><div>Комментарий</div><div>{trip.comment}</div></>}
      </div>
      {trip.kind === 'INTERCITY' && <><h4>Места</h4><SeatMap total={trip.seatsTotal} taken={trip.taken ?? []} /></>}
      {trip.kind === 'LINE' && (
        <>
          <h4>Остановки (в машине сейчас: {trip.onboard})</h4>
          <div className="list">
            {(trip.stops ?? []).map((s: any) => (
              <div key={s.idx} className={`list-row ${s.current ? 'sel' : ''}`} style={{ opacity: s.passed ? 0.5 : 1 }}>
                {s.idx + 1}. {s.name}
                <span className="muted"> · сядут {s.pickups} · выйдут {s.dropoffs} · загрузка участка {trip.load?.[s.idx] ?? 0}/{trip.seatsTotal}</span>
              </div>
            ))}
          </div>
        </>
      )}
      <h4>Пассажиры</h4>
      <table>
        <thead><tr><th>№</th><th>Пассажир</th><th>{trip.kind === 'INTERCITY' ? 'Места / адрес' : 'Участок'}</th><th>Цена</th><th>Статус</th></tr></thead>
        <tbody>
          {(trip.bookings ?? []).map((b: any) => (
            <tr key={b.id}>
              <td>{b.number}</td>
              <td>{b.name}<div className="muted">{b.phone ?? ''}</div></td>
              <td>{trip.kind === 'INTERCITY'
                ? <>{b.wholeCar ? 'вся машина' : `места ${b.seats.join(', ')}`}<div className="muted">{b.pickupAddress ?? ''}{b.dropoffAddress ? ` → ${b.dropoffAddress}` : ''}</div></>
                : `${trip.stops?.[b.fromStop]?.name ?? b.fromStop} → ${trip.stops?.[b.toStop]?.name ?? b.toStop} · ${b.seatCount} мест`}</td>
              <td>{fmt.sum(b.price)}</td>
              <td><Pill s={b.status} map={BOOK_RU} /></td>
            </tr>
          ))}
          {!(trip.bookings ?? []).length && <tr><td colSpan={5} className="muted">Броней нет</td></tr>}
        </tbody>
      </table>
      {['SCHEDULED', 'BOARDING', 'ON_ROUTE'].includes(trip.status) && trip.kind === 'INTERCITY' && (
        <div className="actions"><button className="danger" onClick={cancel}>Отменить рейс</button>
          <span className="muted">Брони вернутся в заявки — их сможет взять другой водитель.</span></div>
      )}
    </Modal>
  );
}

function CreateTrip({ date, onClose }: { date: string; onClose: () => void }) {
  const toast = useToast();
  const { data: dirs } = useAsync(() => api<any[]>('/admin/routes/directions'), []);
  const drivers = useRouteDrivers('INTERCITY');
  const [f, setF] = useState({ directionId: '', driverId: '', at: `${date}T08:00`, seatsTotal: '', wholeCarAllowed: true, comment: '' });
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const drv = drivers.find((d) => d.id === f.driverId);
  const save = async () => {
    try {
      await api('/admin/routes/trips', { method: 'POST', body: {
        directionId: f.directionId, driverId: f.driverId, departAt: toIso(f.at), wholeCarAllowed: f.wholeCarAllowed,
        seatsTotal: f.seatsTotal ? Number(f.seatsTotal) : undefined, comment: f.comment || undefined } });
      onClose();
    } catch (e) { toast.err(e); }
  };
  return (
    <Modal title="Новый рейс межгорода" onClose={onClose}>
      {toast.node}
      <div className="form">
        <label>Направление<select value={f.directionId} onChange={(e) => set('directionId', e.target.value)}>
          <option value="">— выберите —</option>
          {(dirs ?? []).filter((d) => d.active).map((d) => <option key={d.id} value={d.id}>{d.fromCity} → {d.toCity}</option>)}
        </select></label>
        <label>Водитель<select value={f.driverId} onChange={(e) => set('driverId', e.target.value)}>
          <option value="">— выберите —</option>
          {drivers.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.car?.plate} · мест {d.seats ?? 4}</option>)}
        </select></label>
        {!drivers.length && <p className="muted">Нет допущенных водителей с услугой «Межгород» — включите её в карточке водителя.</p>}
        <label>Выезд (время Ташкента)<input type="datetime-local" value={f.at} onChange={(e) => set('at', e.target.value)} /></label>
        <label>Мест для пассажиров<input type="number" min={1} max={20} placeholder={String(drv?.seats ?? 4)} value={f.seatsTotal} onChange={(e) => set('seatsTotal', e.target.value)} /></label>
        <label className="chk"><input type="checkbox" checked={f.wholeCarAllowed} onChange={(e) => set('wholeCarAllowed', e.target.checked)} /> Разрешить выкуп всей машины</label>
        <label>Комментарий для пассажиров<input value={f.comment} maxLength={200} placeholder="Например: выезд от Алмазара, багажник свободен" onChange={(e) => set('comment', e.target.value)} /></label>
      </div>
      <div className="actions"><button disabled={!f.directionId || !f.driverId} onClick={save}>Создать</button></div>
    </Modal>
  );
}

// ================================================================ заявки межгорода
function Requests() {
  const toast = useToast();
  const { data, reload } = useAsync(() => api<any[]>('/admin/routes/bookings', { query: { status: 'REQUESTED', kind: 'INTERCITY' } }), []);
  const drivers = useRouteDrivers('INTERCITY');
  const [pick, setPick] = useState<Record<string, string>>({});
  useRoutesLive(reload);
  const assign = async (b: any) => {
    try {
      await api(`/admin/routes/requests/${b.id}/assign`, { method: 'POST', body: { driverId: pick[b.id] } });
      toast.ok(`Заявка №${b.number} передана водителю, пассажир получил уведомление`); reload();
    } catch (e) { toast.err(e); }
  };
  return (
    <Card title="Заявки без рейса">
      {toast.node}
      <p className="muted" style={{ marginTop: 0 }}>
        Пассажир оставляет заявку, если подходящего рейса нет. Водители «Маршрута» видят заявки в приложении и берут их сами;
        здесь оператор может назначить водителя вручную — создаётся рейс на желаемое время. Заявка без водителя закрывается через 2 часа после желаемого времени.
      </p>
      <table>
        <thead><tr><th>№</th><th>Направление</th><th>Когда</th><th>Пассажир</th><th>Места</th><th>Адрес посадки</th><th>Цена</th><th>Назначить</th></tr></thead>
        <tbody>
          {(data ?? []).map((b) => (
            <tr key={b.id}>
              <td>{b.number}</td><td>{b.title}</td><td>{dtTk(b.wantedAt)}</td>
              <td>{b.client}<div className="muted">{b.clientPhone}</div></td>
              <td>{b.wholeCar ? 'вся машина' : b.seatCount}</td>
              <td className="muted">{b.pickupAddress ?? '—'}{b.comment && <div>{b.comment}</div>}</td>
              <td>{fmt.sum(b.price)}</td>
              <td>
                <select value={pick[b.id] ?? ''} onChange={(e) => setPick({ ...pick, [b.id]: e.target.value })}>
                  <option value="">— водитель —</option>
                  {drivers.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.car?.plate}</option>)}
                </select>
                <button className="secondary" disabled={!pick[b.id]} onClick={() => assign(b)}>Назначить</button>
              </td>
            </tr>
          ))}
          {data && !data.length && <tr><td colSpan={8} className="muted">Открытых заявок нет</td></tr>}
        </tbody>
      </table>
    </Card>
  );
}

// ================================================================ журнал
function Bookings() {
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const { data, reload } = useAsync(() => api<any[]>('/admin/routes/bookings', { query: { status, kind } }), [status, kind]);
  useRoutesLive(reload);
  return (
    <Card title="Журнал броней (последние 300)">
      <div className="filters">
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Все</option><option value="INTERCITY">Межгород</option><option value="LINE">Линии</option>
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Любой статус</option>
          {Object.entries(BOOK_RU).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      </div>
      <table>
        <thead><tr><th>№</th><th>Создана</th><th>Маршрут</th><th>Пассажир</th><th>Мест</th><th>Цена</th><th>Статус</th></tr></thead>
        <tbody>
          {(data ?? []).map((b) => (
            <tr key={b.id}>
              <td>{b.number}</td><td>{dtTk(b.createdAt)}</td><td>{b.title}</td>
              <td>{b.client}<div className="muted">{b.clientPhone ?? ''}</div></td>
              <td>{b.wholeCar ? 'вся машина' : b.seatCount}</td><td>{fmt.sum(b.price)}</td>
              <td><Pill s={b.status} map={BOOK_RU} />{b.cancelReason && <div className="muted">{b.cancelReason}</div>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

// ================================================================ направления
const EMPTY_DIR = { fromCity: '', toCity: '', fromLat: 41.3111, fromLng: 69.2797, toLat: 0, toLng: 0, distanceKm: 0, durationMin: 0,
  seatPrice: 0, carPrice: 0, frontSeatExtra: 0, commissionPercent: 10, active: true, sort: 0 };

function Directions() {
  const toast = useToast();
  const { data, reload } = useAsync(() => api<any[]>('/admin/routes/directions'), []);
  const [edit, setEdit] = useState<any | null>(null);
  const reverse = async (d: any) => {
    try { await api(`/admin/routes/directions/${d.id}/reverse`, { method: 'POST' }); toast.ok(`Создано: ${d.toCity} → ${d.fromCity}`); reload(); } catch (e) { toast.err(e); }
  };
  const toggle = async (d: any) => {
    try { await api(`/admin/routes/directions/${d.id}`, { method: 'PATCH', body: { active: !d.active } }); reload(); } catch (e) { toast.err(e); }
  };
  return (
    <Card title="Направления межгорода" actions={<button onClick={() => setEdit({ ...EMPTY_DIR })}>Добавить направление</button>}>
      {toast.node}
      <table>
        <thead><tr><th>Направление</th><th>Расстояние / время</th><th>Место</th><th>Переднее +</th><th>Вся машина</th><th>Комиссия</th><th>Статус</th><th /></tr></thead>
        <tbody>
          {(data ?? []).map((d) => (
            <tr key={d.id}>
              <td><b>{d.fromCity} → {d.toCity}</b></td>
              <td>{d.distanceKm} км · {Math.floor(d.durationMin / 60)} ч {d.durationMin % 60} мин</td>
              <td>{fmt.sum(d.seatPrice)}</td><td>{fmt.sum(d.frontSeatExtra)}</td><td>{fmt.sum(d.carPrice)}</td>
              <td>{d.commissionPercent}%</td>
              <td>{d.active ? 'продаётся' : <span className="muted">скрыто</span>}</td>
              <td className="actions" style={{ marginTop: 0 }}>
                <button className="ghost" onClick={() => setEdit(d)}>Изменить</button>
                <button className="ghost" onClick={() => toggle(d)}>{d.active ? 'Скрыть' : 'Включить'}</button>
                {!(data ?? []).some((x) => x.fromCity === d.toCity && x.toCity === d.fromCity) && <button className="ghost" onClick={() => reverse(d)}>Создать обратное</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && <DirectionModal dir={edit} onClose={() => { setEdit(null); reload(); }} />}
    </Card>
  );
}

function DirectionModal({ dir, onClose }: { dir: any; onClose: () => void }) {
  const toast = useToast();
  const [f, setF] = useState<any>(dir);
  const num = (k: string) => ({ value: f[k] ?? '', onChange: (e: any) => setF({ ...f, [k]: e.target.value === '' ? '' : Number(e.target.value) }) });
  const save = async () => {
    const { id, createdAt, ...body } = f;
    try {
      await api(id ? `/admin/routes/directions/${id}` : '/admin/routes/directions', { method: id ? 'PATCH' : 'POST', body });
      onClose();
    } catch (e) { toast.err(e); }
  };
  const hint = f.seatPrice && f.carPrice ? `Вся машина = ${(f.carPrice / f.seatPrice).toFixed(1)} места` : '';
  return (
    <Modal title={dir.id ? `${dir.fromCity} → ${dir.toCity}` : 'Новое направление'} onClose={onClose}>
      {toast.node}
      <div className="form two-cols">
        <label>Откуда<input value={f.fromCity} onChange={(e) => setF({ ...f, fromCity: e.target.value })} /></label>
        <label>Куда<input value={f.toCity} onChange={(e) => setF({ ...f, toCity: e.target.value })} /></label>
        <label>Точка отправления: широта<input type="number" step="0.0001" {...num('fromLat')} /></label>
        <label>долгота<input type="number" step="0.0001" {...num('fromLng')} /></label>
        <label>Точка прибытия: широта<input type="number" step="0.0001" {...num('toLat')} /></label>
        <label>долгота<input type="number" step="0.0001" {...num('toLng')} /></label>
        <label>Расстояние, км<input type="number" {...num('distanceKm')} /></label>
        <label>Время в пути, мин<input type="number" {...num('durationMin')} /></label>
        <label>Цена места, сум<input type="number" step={1000} {...num('seatPrice')} /></label>
        <label>Доплата за переднее место<input type="number" step={1000} {...num('frontSeatExtra')} /></label>
        <label>Вся машина, сум<input type="number" step={1000} {...num('carPrice')} /></label>
        <label>Комиссия парка, %<input type="number" step={0.5} {...num('commissionPercent')} /></label>
        <label>Порядок в списке<input type="number" {...num('sort')} /></label>
      </div>
      <p className="muted">{hint}. Точки — центры городов: по ним приложение строит маршрут и показывает направление на карте. Новые цены действуют для новых броней; уже оформленные брони сохраняют свою цену.</p>
      <div className="actions"><button onClick={save}>Сохранить</button></div>
    </Modal>
  );
}

// ================================================================ линии
function Lines() {
  const { data, reload } = useAsync(() => api<any[]>('/admin/routes/lines'), []);
  const [edit, setEdit] = useState<any | null>(null);
  const toast = useToast();
  const toggle = async (l: any) => {
    try { await api(`/admin/routes/lines/${l.id}`, { method: 'PATCH', body: { active: !l.active } }); reload(); } catch (e) { toast.err(e); }
  };
  return (
    <Card title="Городские линии" actions={<button onClick={() => setEdit({ number: '', name: '', color: '#2563eb', stops: [], seatPrice: 5000, commissionPercent: 10, active: true })}>Добавить линию</button>}>
      {toast.node}
      <p className="muted" style={{ marginTop: 0 }}>
        Линия — постоянный маршрут с остановками. Машина идёт от первой остановки к последней или обратно; пассажир бронирует место
        на участке между двумя остановками, место освобождается на остановке выхода. Прибытие на остановку отмечается автоматически по GPS (радиус 70 м).
      </p>
      <table>
        <thead><tr><th>№</th><th>Название</th><th>Остановки</th><th>Цена места</th><th>Комиссия</th><th>Статус</th><th /></tr></thead>
        <tbody>
          {(data ?? []).map((l) => (
            <tr key={l.id}>
              <td><span className="badge" style={{ background: l.color }}>{l.number}</span></td>
              <td>{l.name}</td>
              <td>{l.stops.length}<div className="muted">{l.stops[0]?.name} → {l.stops[l.stops.length - 1]?.name}</div></td>
              <td>{fmt.sum(l.seatPrice)}</td><td>{l.commissionPercent}%</td>
              <td>{l.active ? 'работает' : <span className="muted">скрыта</span>}</td>
              <td className="actions" style={{ marginTop: 0 }}>
                <button className="ghost" onClick={() => setEdit(l)}>Изменить</button>
                <button className="ghost" onClick={() => toggle(l)}>{l.active ? 'Скрыть' : 'Включить'}</button>
              </td>
            </tr>
          ))}
          {data && !data.length && <tr><td colSpan={7} className="muted">Линий пока нет</td></tr>}
        </tbody>
      </table>
      {edit && <LineEditor line={edit} onClose={() => { setEdit(null); reload(); }} />}
    </Card>
  );
}

function LineEditor({ line, onClose }: { line: any; onClose: () => void }) {
  const toast = useToast();
  const [f, setF] = useState<any>({ ...line });
  const [stops, setStops] = useState<{ name: string; lat: number; lng: number }[]>(line.stops ?? []);
  const mapRef = useRef<PanelMap | null>(null);
  const stopsRef = useRef(stops); stopsRef.current = stops;

  // перерисовка: остановки + линия маршрута в цвете линии
  useEffect(() => {
    const m = mapRef.current; if (!m) return;
    m.clear('st:'); m.remove('path');
    stops.forEach((s, i) => m.marker(`st:${i}`, [s.lat, s.lng], i === 0 ? 'A' : i === stops.length - 1 ? 'B' : 'stop', `${i + 1}. ${s.name}`));
    if (stops.length > 1) m.polyline('path', stops.map((s) => [s.lat, s.lng] as LL), f.color);
  }, [stops, f.color]);

  const ready = (m: PanelMap) => {
    mapRef.current = m;
    if (stopsRef.current.length) m.fit(stopsRef.current.map((s) => [s.lat, s.lng] as LL));
    m.onClick((p) => {
      const name = prompt(`Название остановки №${stopsRef.current.length + 1}`);
      if (name && name.trim().length >= 2) setStops([...stopsRef.current, { name: name.trim(), lat: +p[0].toFixed(6), lng: +p[1].toFixed(6) }]);
    });
    setStops([...stopsRef.current]); // первая отрисовка после загрузки карты
  };
  const move = (i: number, d: number) => {
    const j = i + d; if (j < 0 || j >= stops.length) return;
    const n = [...stops]; [n[i], n[j]] = [n[j], n[i]]; setStops(n);
  };
  const rename = (i: number) => {
    const name = prompt('Новое название', stops[i].name);
    if (name && name.trim().length >= 2) setStops(stops.map((s, k) => (k === i ? { ...s, name: name.trim() } : s)));
  };
  const save = async () => {
    const body = { number: f.number, name: f.name, color: f.color, stops, seatPrice: Number(f.seatPrice), commissionPercent: Number(f.commissionPercent), active: f.active };
    try {
      await api(f.id ? `/admin/routes/lines/${f.id}` : '/admin/routes/lines', { method: f.id ? 'PATCH' : 'POST', body });
      onClose();
    } catch (e) { toast.err(e); }
  };
  return (
    <Modal title={f.id ? `Линия ${line.number}` : 'Новая линия'} onClose={onClose}>
      {toast.node}
      <div className="form two-cols">
        <label>Номер<input value={f.number} maxLength={10} onChange={(e) => setF({ ...f, number: e.target.value })} /></label>
        <label>Название<input value={f.name} maxLength={80} placeholder="Чиланзар — Юнусабад" onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label>Цена места, сум<input type="number" step={500} value={f.seatPrice} onChange={(e) => setF({ ...f, seatPrice: e.target.value })} /></label>
        <label>Комиссия парка, %<input type="number" step={0.5} value={f.commissionPercent} onChange={(e) => setF({ ...f, commissionPercent: e.target.value })} /></label>
        <label>Цвет на карте<input type="color" className="color-in" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></label>
      </div>
      <h4>Остановки — щёлкните по карте, чтобы добавить следующую</h4>
      <div className="line-editor">
        <MapView height={420} center={stops[0] ? [stops[0].lat, stops[0].lng] : null} onReady={ready} />
        <div className="list" style={{ maxHeight: 420, overflow: 'auto' }}>
          {stops.map((s, i) => (
            <div key={`${i}-${s.lat}`} className="list-row stop-row">
              <b>{i + 1}.</b> {s.name}
              <span className="stop-tools">
                <button className="ghost sm" title="Выше" onClick={() => move(i, -1)} disabled={i === 0}>↑</button>
                <button className="ghost sm" title="Ниже" onClick={() => move(i, 1)} disabled={i === stops.length - 1}>↓</button>
                <button className="ghost sm" title="Переименовать" onClick={() => rename(i)}>✎</button>
                <button className="ghost sm" title="Удалить" onClick={() => setStops(stops.filter((_, k) => k !== i))}>×</button>
              </span>
            </div>
          ))}
          {!stops.length && <div className="muted">Остановок нет. Минимум две: начальная и конечная.</div>}
        </div>
      </div>
      <p className="muted">Порядок остановок — порядок движения в прямом направлении; обратное направление строится автоматически.
        Если на линии уже есть машины в пути, меняйте остановки после окончания их рейсов: индексы остановок в текущих бронях не пересчитываются.</p>
      <div className="actions">
        <button disabled={stops.length < 2 || !f.number || f.name.length < 2} onClick={save}>Сохранить линию</button>
      </div>
    </Modal>
  );
}
