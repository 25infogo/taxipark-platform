// Водители: допуск, тарифы, комиссия, баланс, операции.
import { useState } from 'react';
import { api, auth, fmt, CAR_CLASSES, CLASS_LABEL } from '../api';
import { Card, Modal, useAsync, useToast } from '../ui';
import { Expiry, LIC_RU, ReviewModal } from './Licenses';

const STATUS_RU: Record<string, string> = { PENDING: 'На проверке', APPROVED: 'Допущен', BLOCKED: 'Заблокирован' };
const DOCS_RU: Record<string, string> = { PENDING: 'на проверке', APPROVED: 'одобрены', REJECTED: 'есть отклонённые' };
export const SERVICE_RU: Record<string, string> = { TAXI: 'Такси', INTERCITY: 'Межгород', LINE: 'Линия' };
const MODE_RU: Record<string, string> = { AUTO: 'авто', AIR: 'эфир', HYBRID: 'авто + эфир' };
/** Обязательные фото (как на сервере, common/documents.ts) — без них при настройке «только с документами» на линию не выйти. */
const REQUIRED_DOCS = ['LICENSE_FRONT', 'LICENSE_BACK', 'TECH_PASSPORT_FRONT', 'CAR_FRONT', 'CAR_BACK', 'CAR_LEFT', 'CAR_RIGHT', 'SELFIE'];
const DOC_RU: Record<string, string> = {
  LICENSE_FRONT: 'ВУ — лицевая', LICENSE_BACK: 'ВУ — оборот', TECH_PASSPORT_FRONT: 'Техпаспорт — лицевая', TECH_PASSPORT_BACK: 'Техпаспорт — оборот',
  CAR_FRONT: 'Авто спереди', CAR_BACK: 'Авто сзади', CAR_LEFT: 'Авто слева', CAR_RIGHT: 'Авто справа', CAR_INTERIOR: 'Салон', SELFIE: 'Селфи', TAXI_LICENSE: 'Лицензия на такси',
};

export default function Drivers() {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState<any | null>(null);
  const { data, reload } = useAsync(() => api<any[]>('/admin/drivers', { query: { status, search } }), [status, search]);
  return (
    <Card title="Водители">
      <div className="filters">
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Все</option>
          {Object.entries(STATUS_RU).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input placeholder="Имя, телефон, госномер" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <table>
        <thead><tr><th>Водитель</th><th>Автомобиль</th><th>Тарифы</th><th>Статус</th><th>Лицензия</th><th>Приоритет / режим</th><th>Рейтинг</th><th>Активность</th><th>Заказов</th><th>Баланс</th><th>Приложение</th></tr></thead>
        <tbody>
          {(data ?? []).map((d) => {
            const total = d.acceptedOffers + d.declinedOffers;
            return (
              <tr key={d.id} className="clickable" onClick={() => setEdit(d)}>
                <td>{d.online && <span className="dot-online" />}{d.callsign && <b style={{ color: 'var(--accent)', marginRight: 6 }}>{d.callsign}</b>}{d.name}<div className="muted">{d.phone}</div></td>
                <td>{d.car?.color} {d.car?.brand} {d.car?.model} {d.car?.year}<div className="muted">{d.car?.plate}</div></td>
                <td>{(d.car?.classes ?? []).map((c: string) => CLASS_LABEL[c]).join(', ') || '—'}
                  {(d.services ?? ['TAXI']).some((x: string) => x !== 'TAXI') && <div className="muted">{(d.services ?? []).map((x: string) => SERVICE_RU[x]).join(' · ')} · мест {d.seats ?? 4}</div>}</td>
                <td className={`st-${d.status}`}>{STATUS_RU[d.status]}{d.docsStatus && <div className="muted">документы: {DOCS_RU[d.docsStatus]}</div>}</td>
                <td><span className={`lic ${LIC_RU[d.taxiLicenseStatus ?? 'NONE'].cls}`}>{LIC_RU[d.taxiLicenseStatus ?? 'NONE'].label}</span>
                  {d.taxiLicenseExpiresAt && <Expiry at={d.taxiLicenseExpiresAt} days={Math.ceil((new Date(d.taxiLicenseExpiresAt).getTime() - Date.now()) / 864e5)} />}</td>
                <td>{d.priority > 0 ? <b>{d.priority}</b> : '0'} · {d.acceptMode ? MODE_RU[d.acceptMode] : 'как у парка'}</td>
                <td>★ {d.rating}</td>
                <td>{total ? Math.round((d.acceptedOffers / total) * 100) : 100}%</td>
                <td>{d.completedOrders}</td>
                <td className={d.balance < 0 ? 'neg' : ''}>{fmt.sum(d.balance)}</td>
                <td className="muted">{d.appVersion ? `${d.appVersion} (${d.appBuild}) ${d.appPlatform ?? ''}` : '—'}{d.telegramLinked && <div>Telegram</div>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {edit && <DriverModal driver={edit} onClose={() => { setEdit(null); reload(); }} />}
    </Card>
  );
}

function DriverModal({ driver, onClose }: { driver: any; onClose: () => void }) {
  const toast = useToast();
  const [classes, setClasses] = useState<string[]>(driver.car?.classes ?? []);
  const [commission, setCommission] = useState<string>(driver.commissionPercent?.toString() ?? '');
  const [amount, setAmount] = useState('');
  const [comment, setComment] = useState('');
  const [lic, setLic] = useState(false);
  const { data: tx, reload: reloadTx } = useAsync(() => api<any[]>(`/admin/drivers/${driver.id}/transactions`), [driver.id]);
  const { data: docs, reload: reloadDocs } = useAsync(() => api<any[]>(`/admin/drivers/${driver.id}/documents`), [driver.id]);
  const [priority, setPriority] = useState<number>(driver.priority ?? 0);
  const [callsign, setCallsign] = useState<string>(driver.callsign ?? '');
  const [mode, setMode] = useState<string>(driver.acceptMode ?? '');
  const [msg, setMsg] = useState('');
  const [services, setServices] = useState<string[]>(driver.services ?? ['TAXI']);
  const [lineId, setLineId] = useState<string>(driver.lineId ?? '');
  const [seats, setSeats] = useState<number>(driver.seats ?? 4);
  const { data: lineList } = useAsync(() => api<any[]>('/admin/routes/lines'), []);
  const { data: st } = useAsync(() => api<any>('/admin/settings'), []);
  const lineMin = Number(st?.lineMinSeats ?? 7);
  const lineTooSmall = services.includes('LINE') && seats < lineMin;
  const approveAll = async () => {
    try { const r = await api(`/admin/drivers/${driver.id}/documents/approve-all`, { method: 'POST' }); toast.ok(`Документы: ${DOCS_RU[r.docsStatus] ?? 'загружены не все'}`); reloadDocs(); }
    catch (e) { toast.err(e); }
  };
  const review = async (id: string, status: 'APPROVED' | 'REJECTED') => {
    const comment = status === 'REJECTED' ? prompt('Причина (увидит водитель)') ?? undefined : undefined;
    try { const r = await api(`/admin/documents/${id}`, { method: 'PATCH', body: { status, comment } }); toast.ok(`Документы: ${DOCS_RU[r.docsStatus]}`); reloadDocs(); }
    catch (e) { toast.err(e); }
  };
  const sendMsg = async () => {
    try { await api(`/admin/drivers/${driver.id}/message`, { method: 'POST', body: { text: msg } }); setMsg(''); toast.ok('Сообщение отправлено'); } catch (e) { toast.err(e); }
  };

  const save = async (patch: any, msg: string) => {
    try { await api(`/admin/drivers/${driver.id}`, { method: 'PATCH', body: patch }); toast.ok(msg); } catch (e) { toast.err(e); }
  };
  const balance = async (type: string) => {
    try {
      const r = await api(`/admin/drivers/${driver.id}/balance`, { method: 'POST', body: { type, amount: Number(amount), comment } });
      toast.ok(`Баланс: ${fmt.sum(r.balance)}`); setAmount(''); reloadTx();
    } catch (e) { toast.err(e); }
  };

  return (
    <Modal title={`${driver.name} · ${driver.car?.plate ?? ''}`} onClose={onClose}>
      {toast.node}
      <div className="kv">
        <div>Позывной</div><div style={{ display: 'flex', gap: 8 }}>
          <input value={callsign} onChange={(e) => setCallsign(e.target.value.toUpperCase())} placeholder="ST-101" style={{ width: 120 }} />
          <button className="secondary" disabled={!callsign || callsign === driver.callsign} onClick={() => save({ callsign }, `Позывной ${callsign} сохранён`)}>Сохранить</button>
        </div>
        <div>Телефон</div><div>{driver.phone}</div>
        <div>ВУ</div><div>{driver.licenseNumber}</div>
        <div>Регистрация</div><div>{fmt.dt(driver.createdAt)}</div>
        <div>Последняя активность</div><div>{fmt.dt(driver.lastSeenAt)}</div>
      </div>
      <h4>Допуск</h4>
      <div className="actions">
        <button onClick={() => save({ status: 'APPROVED', classes: classes.length ? classes : ['ECONOMY'] }, 'Водитель допущен')}>Допустить</button>
        <button className="danger" onClick={() => {
          const reason = prompt('Причина блокировки (обязательно)');
          if (reason !== null) save({ status: 'BLOCKED', reason }, 'Водитель заблокирован');
        }}>Заблокировать</button>
      </div>
      <h4>Приоритет и режим приёма заказов</h4>
      <div className="actions">
        <input type="range" min={0} max={100} step={10} value={priority} onChange={(e) => setPriority(+e.target.value)} style={{ width: 200 }} />
        <b style={{ width: 36 }}>{priority}</b>
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="">Как у парка</option>
          <option value="AUTO">Авто — ждёт предложений</option>
          <option value="AIR">Эфир — сам берёт заказы</option>
          <option value="HYBRID">Авто + эфир</option>
        </select>
        <button className="secondary" onClick={() => save({ priority, acceptMode: mode || null }, 'Приоритет и режим сохранены')}>Сохранить</button>
      </div>
      <p className="muted">Приоритет 100 — водитель получает заказы так, будто он вдвое ближе к клиенту. Используйте для проверенных водителей, работающих полную смену.</p>
      <h4>Услуги: такси, межгород, линия</h4>
      <div className="actions">
        {Object.entries(SERVICE_RU).map(([k, v]) => (
          <label key={k} className="chk"><input type="checkbox" checked={services.includes(k)}
            onChange={(e) => setServices(e.target.checked ? [...services, k] : services.filter((x) => x !== k))} /> {v}</label>
        ))}
        {services.includes('LINE') && (
          <select value={lineId} onChange={(e) => setLineId(e.target.value)}>
            <option value="">— линия —</option>
            {(lineList ?? []).map((l) => <option key={l.id} value={l.id}>{l.number} · {l.name}</option>)}
          </select>
        )}
        <label>мест для пассажиров <input type="number" min={1} max={20} value={seats} onChange={(e) => setSeats(+e.target.value)} style={{ width: 64 }} /></label>
        <button className="secondary" disabled={!services.length || (services.includes('LINE') && !lineId) || lineTooSmall}
          onClick={() => save({ services, lineId: services.includes('LINE') ? lineId : null, seats }, 'Услуги сохранены')}>Сохранить</button>
      </div>
      {lineTooSmall && <p style={{ color: '#dc2626', margin: '4px 0' }}>Городские линии — только машины на {lineMin}+ пассажирских мест (у этой машины {seats}). Порог меняется в «Настройках».</p>}
      <p className="muted">Заказы разделены: такси видят только водители с услугой «Такси», заявки межгорода — только водители «Межгорода», линии — только {lineMin}-местные машины.
        Межгород и линия работают в отдельном приложении «SuperTaxi Маршрут». Места — без водителя; место 1 — переднее.</p>
      <h4>Лицензия на такси</h4>
      <div className="actions">
        <span className={`lic ${LIC_RU[driver.taxiLicenseStatus ?? 'NONE'].cls}`}>{LIC_RU[driver.taxiLicenseStatus ?? 'NONE'].label}</span>
        <b>{driver.taxiLicenseNumber ?? ''}</b>
        {driver.taxiLicenseExpiresAt && <Expiry at={driver.taxiLicenseExpiresAt} days={Math.ceil((new Date(driver.taxiLicenseExpiresAt).getTime() - Date.now()) / 864e5)} />}
        <button className="secondary" onClick={() => setLic(true)}>{driver.taxiLicenseStatus === 'PENDING' ? 'Проверить лицензию' : 'Открыть / изменить'}</button>
      </div>
      {lic && <ReviewModal onClose={() => { setLic(false); onClose(); }} row={{
        driverId: driver.id, name: driver.name, phone: driver.phone, plate: driver.car?.plate,
        car: [driver.car?.color, driver.car?.brand, driver.car?.model].filter(Boolean).join(' '),
        number: driver.taxiLicenseNumber, expiresAt: driver.taxiLicenseExpiresAt, status: driver.taxiLicenseStatus,
        docId: (docs ?? []).find((d) => d.type === 'TAXI_LICENSE')?.id }} />}
      <h4>Документы</h4>
      {(() => {
        const missing = REQUIRED_DOCS.filter((t) => !(docs ?? []).some((d) => d.type === t));
        const toApprove = (docs ?? []).filter((d) => d.type !== 'TAXI_LICENSE' && d.status !== 'APPROVED').length;
        return (
          <div className="actions" style={{ marginTop: 0, alignItems: 'center' }}>
            <span className={missing.length ? 'neg' : 'muted'} style={{ fontSize: 13 }}>
              {missing.length ? `Не загружены (${missing.length}): ${missing.map((t) => DOC_RU[t]).join(', ')}` : 'Все обязательные фото загружены'}
            </span>
            {toApprove > 0 && <button onClick={approveAll}>Одобрить все ({toApprove})</button>}
          </div>
        );
      })()}
      <div className="docs">
        {(docs ?? []).length === 0 && <span className="muted">Фото документов не загружены</span>}
        {(docs ?? []).filter((d) => d.type !== 'TAXI_LICENSE').map((d) => (
          <div key={d.id} className={`doc doc-${d.status}`}>
            <a href={`/api/admin/documents/${d.id}/file?token=${auth.token}`} target="_blank" rel="noreferrer">
              <img src={`/api/admin/documents/${d.id}/file?token=${auth.token}`} alt={d.type} />
            </a>
            <div>{DOC_RU[d.type] ?? d.type}</div>
            {d.comment && <div className="muted">{d.comment}</div>}
            <div className="actions" style={{ marginTop: 4 }}>
              <button className="ghost" onClick={() => review(d.id, 'APPROVED')}>Одобрить</button>
              <button className="ghost" onClick={() => review(d.id, 'REJECTED')}>Отклонить</button>
            </div>
          </div>
        ))}
      </div>
      <h4>Сообщение водителю</h4>
      <div className="actions">
        <input style={{ flex: 1 }} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Придёт в приложение и push-уведомлением" />
        <button disabled={!msg} onClick={sendMsg}>Отправить</button>
      </div>
      <h4>Тарифы автомобиля</h4>
      <div className="checks">
        {CAR_CLASSES.map((c) => (
          <label key={c}><input type="checkbox" checked={classes.includes(c)}
            onChange={(e) => setClasses(e.target.checked ? [...classes, c] : classes.filter((x) => x !== c))} /> {CLASS_LABEL[c]}</label>
        ))}
        <button className="secondary" onClick={() => save({ classes }, 'Тарифы обновлены')}>Сохранить</button>
      </div>
      <h4>Персональная комиссия, %</h4>
      <div className="actions">
        <input placeholder="пусто = из тарифа" value={commission} onChange={(e) => setCommission(e.target.value)} />
        <button className="secondary" onClick={() => save({ commissionPercent: commission === '' ? null : Number(commission) }, 'Комиссия сохранена')}>Сохранить</button>
      </div>
      <h4>Баланс: {fmt.sum(driver.balance)}</h4>
      <div className="actions">
        <input type="number" placeholder="Сумма" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <input placeholder="Комментарий (касса, перевод…)" value={comment} onChange={(e) => setComment(e.target.value)} />
        <button disabled={!amount} onClick={() => balance('TOPUP')}>Пополнить</button>
        <button className="secondary" disabled={!amount} onClick={() => balance('PAYOUT')}>Выплатить</button>
      </div>
      <table className="compact">
        <tbody>
          {(tx ?? []).slice(0, 30).map((t) => (
            <tr key={t.id}><td>{fmt.dt(t.createdAt)}</td><td>{t.type}</td><td className={t.amount < 0 ? 'neg' : 'pos'}>{fmt.sum(t.amount)}</td><td>{fmt.sum(t.balanceAfter)}</td><td className="muted">{t.comment}</td></tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
