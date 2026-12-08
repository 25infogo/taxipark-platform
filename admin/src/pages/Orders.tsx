// Заказы: список с фильтрами, карточка заказа (назначение, отмена, перезапуск поиска), заказ по телефону.
import { useEffect, useState } from 'react';
import { api, CANCELLED_BY, driverLabel, fmt, payText, realtime, STATUS } from '../api';
import { Badge, Card, Modal, useAsync, useToast } from '../ui';
import { NewOrder } from './NewOrder';
import { ClientCard } from './ClientCard';


/** Расстояние по прямой, км — для сортировки водителей при назначении. */
const dist = (a: number, b: number, c: number, d: number) => {
  const r = Math.PI / 180, x = Math.sin(((c - a) * r) / 2), y = Math.sin(((d - b) * r) / 2);
  return 12742 * Math.asin(Math.sqrt(x * x + Math.cos(a * r) * Math.cos(c * r) * y * y));
};

export function OrderModal({ id, onClose }: { id: string; onClose: () => void }) {
  const toast = useToast();
  const { data: o, reload } = useAsync(() => api(`/admin/orders/${id}`), [id]);
  const { data: online } = useAsync(() => api<any[]>('/admin/drivers/online'), []);
  const [driverId, setDriverId] = useState('');
  const [clientOpen, setClientOpen] = useState(false);
  const act = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast.ok(ok); reload(); } catch (e) { toast.err(e); } };
  if (!o) return null;
  if (clientOpen && o.client?.id) return <ClientCard id={o.client.id} onClose={() => setClientOpen(false)} />;
  const open = !['COMPLETED', 'CANCELLED'].includes(o.status);
  return (
    <Modal title={`Заказ №${o.number}`} onClose={onClose}>
      {toast.node}
      <div className="kv">
        <div>Статус</div><div><Badge status={o.status} /></div>
        <div>Клиент</div><div><a onClick={() => setClientOpen(true)} title="Карточка клиента">{o.client?.name ?? 'без имени'} · {o.client?.phone}</a> · ★{o.client?.rating}</div>
        <div>Откуда</div><div>{o.fromAddress}{o.entrance ? `, подъезд ${o.entrance}` : ''}</div>
        <div>Куда</div><div>{o.toAddress ?? 'по счётчику'}</div>
        <div>Тариф</div><div>{o.tariff?.name} · ×{o.surge}</div>
        <div>Оценка</div><div>{fmt.sum(o.estimatedPrice)} · {(o.estDistanceM / 1000).toFixed(1)} км</div>
        {o.finalPrice != null && <><div>Итог</div><div>{fmt.sum(o.finalPrice)} · скидка {fmt.sum(o.discount)} · бонусы {fmt.sum(o.bonusUsed)} · к оплате {fmt.sum(o.toPay)} · комиссия {fmt.sum(o.commission)}</div></>}
        {o.priceBreakdown?.mode === 'ZONE' && <><div>Цена по зоне</div><div>{o.priceBreakdown.zoneName ?? 'Вне ценовых зон'}: {fmt.sum(o.priceBreakdown.zoneFare)}{o.priceBreakdown.outsideKm ? ` · вне зоны ${o.priceBreakdown.outsideKm} км: +${fmt.sum(o.priceBreakdown.outsideAmount)}` : ''}</div></>}
        {(o.surcharges ?? []).length > 0 && <><div>Доплаты</div><div>{o.surcharges.map((x: any) => (
          <span key={x.id} style={{ marginRight: 10 }}>{x.nameRu} +{fmt.sum(x.amount)}{' '}
            <button className="ghost" onClick={() => {
              const reason = prompt(`Причина снятия доплаты «${x.nameRu}» (обязательно)`);
              if (reason !== null) act(() => api(`/admin/orders/${o.id}/surcharges/${x.id}`, { method: 'DELETE', body: { reason } }), 'Доплата снята, итог и комиссия пересчитаны');
            }}>снять</button></span>))}</div></>}
        <div>Оплата</div><div>{payText(o.paymentMethod, o.paymentStatus)}</div>
        <div>Водитель</div><div>{o.driver ? [o.driver.callsign, o.driver.name, o.driver.phone, [o.driver.car?.brand, o.driver.car?.model, o.driver.car?.plate].filter(Boolean).join(' ')].filter(Boolean).join(' · ') : '—'}</div>
        <div>Время</div><div>создан {fmt.dt(o.createdAt)}{o.scheduledAt ? ` · подача ${fmt.dt(o.scheduledAt)}` : ''}{o.completedAt ? ` · завершён ${fmt.dt(o.completedAt)}` : ''}</div>
        {o.comment && <><div>Комментарий</div><div>{o.comment}</div></>}
        {o.status === 'CANCELLED' && <><div>Отменил</div><div>{CANCELLED_BY[o.cancelledBy] ?? o.cancelledBy ?? '—'}{o.cancelReason ? ` — ${o.cancelReason}` : ' (причина не указана)'}</div></>}
        {o.clientRating && <><div>Оценка клиента</div><div>{'★'.repeat(o.clientRating)} {o.clientReview}</div></>}
      </div>
      {open && (
        <div className="actions">
          {['SEARCHING', 'NO_DRIVERS', 'SCHEDULED'].includes(o.status) && (
            <>
              <select value={driverId} onChange={(e) => setDriverId(e.target.value)}>
                <option value="">— выбрать свободного водителя —</option>
                {(online ?? []).filter((d) => !d.busy && !d.breakSince)
                  .map((d) => ({ ...d, km: o.fromLat != null ? dist(d.lat, d.lng, o.fromLat, o.fromLng) : null }))
                  .sort((a, b) => (a.km ?? 0) - (b.km ?? 0))
                  .map((d) => <option key={d.driverId} value={d.driverId}>{driverLabel(d)}{d.km != null ? ` · ${d.km.toFixed(1)} км` : ''}</option>)}
              </select>
              <button disabled={!driverId} onClick={() => act(() => api(`/admin/orders/${id}/assign`, { method: 'POST', body: { driverId } }), 'Водитель назначен')}>Назначить</button>
            </>
          )}
          {['NO_DRIVERS', 'SEARCHING'].includes(o.status) && (
            <button className="secondary" onClick={() => act(() => api(`/admin/orders/${id}/research`, { method: 'POST' }), 'Поиск перезапущен')}>Искать заново</button>
          )}
          {['ASSIGNED', 'ARRIVED'].includes(o.status) && (
            <button className="secondary" onClick={() => {
              const reason = prompt('Причина снятия водителя (обязательно)');
              if (reason !== null) act(() => api(`/admin/orders/${id}/unassign`, { method: 'POST', body: { reason } }), 'Водитель снят, заказ снова в поиске');
            }}>Снять водителя</button>
          )}
          <button className="danger" onClick={() => {
            const reason = prompt('Причина отмены (обязательно)');
            if (reason !== null) act(() => api(`/admin/orders/${id}/cancel`, { method: 'POST', body: { reason } }), 'Заказ отменён');
          }}>Отменить</button>
        </div>
      )}
    </Modal>
  );
}

export default function Orders() {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [day, setDay] = useState('');
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { data, reload } = useAsync(() => api<any[]>('/admin/orders', { query: {
    status, search, limit: 50, offset: page * 50,
    ...(day ? { from: new Date(`${day}T00:00:00`).toISOString(), to: new Date(`${day}T23:59:59.999`).toISOString() } : {}),
  } }), [status, search, day, page]);

  useEffect(() => {
    const s = realtime();
    const h = () => reload();
    s.on('order:update', h);
    return () => { s.off('order:update', h); };
  }, [reload]);

  return (
    <Card title="Заказы" actions={<button onClick={() => setCreating(true)}>+ Заказ по телефону</button>}>
      <div className="filters">
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }}>
          <option value="">Все статусы</option>
          <option value="SEARCHING,ASSIGNED,ARRIVED,IN_PROGRESS">Активные</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <input type="date" value={day} title="Заказы за день" onChange={(e) => { setDay(e.target.value); setPage(0); }} />
        <input placeholder="№ заказа, телефон или имя клиента" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} />
      </div>
      <table>
        <thead><tr><th>№</th><th>Создан</th><th>Статус</th><th>Клиент</th><th>Маршрут</th><th>Водитель</th><th>Тариф</th><th>Сумма</th><th>Оплата</th></tr></thead>
        <tbody>
          {(data ?? []).map((o) => (
            <tr key={o.id} onClick={() => setOpenId(o.id)} className="clickable">
              <td>{o.number}</td>
              <td>{fmt.dt(o.createdAt)}{o.scheduledAt && <div className="muted">подача {fmt.dt(o.scheduledAt)}</div>}</td>
              <td><Badge status={o.status} />{o.surge > 1 && <span className="muted"> ×{o.surge}</span>}</td>
              <td>{o.clientName ?? ''} {o.clientPhone}</td>
              <td className="ellipsis">{o.fromAddress} → {o.toAddress ?? '…'}</td>
              <td>{o.driverId ? driverLabel({ callsign: o.driverCallsign, name: o.driverName }) : <span className="muted">—</span>}</td>
              <td>{o.tariff}</td>
              <td>{fmt.sum(o.finalPrice ?? o.estimatedPrice)}</td>
              <td>{payText(o.paymentMethod, o.paymentStatus)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="pager">
        <button className="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>← Назад</button>
        <span>стр. {page + 1}</span>
        <button className="ghost" disabled={(data?.length ?? 0) < 50} onClick={() => setPage(page + 1)}>Вперёд →</button>
      </div>
      {openId && <OrderModal id={openId} onClose={() => setOpenId(null)} />}
      {creating && <NewOrder onClose={() => { setCreating(false); reload(); }} />}
    </Card>
  );
}

export { NewOrder };
