// Заказы: список с фильтрами, карточка заказа (назначение, отмена, перезапуск поиска), заказ по телефону.
import { useEffect, useState } from 'react';
import { api, fmt, realtime, STATUS } from '../api';
import { Badge, Card, Modal, useAsync, useToast } from '../ui';

import { geocode } from '../maps';

export function OrderModal({ id, onClose }: { id: string; onClose: () => void }) {
  const toast = useToast();
  const { data: o, reload } = useAsync(() => api(`/admin/orders/${id}`), [id]);
  const { data: online } = useAsync(() => api<any[]>('/admin/drivers/online'), []);
  const [driverId, setDriverId] = useState('');
  const act = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast.ok(ok); reload(); } catch (e) { toast.err(e); } };
  if (!o) return null;
  const open = !['COMPLETED', 'CANCELLED'].includes(o.status);
  return (
    <Modal title={`Заказ №${o.number}`} onClose={onClose}>
      {toast.node}
      <div className="kv">
        <div>Статус</div><div><Badge status={o.status} /></div>
        <div>Клиент</div><div>{o.client?.name ?? '—'} · {o.client?.phone} · ★{o.client?.rating}</div>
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
        <div>Оплата</div><div>{o.paymentMethod} · {o.paymentStatus}</div>
        <div>Водитель</div><div>{o.driver ? `${o.driver.name} · ${o.driver.phone} · ${o.driver.car?.brand ?? ''} ${o.driver.car?.plate ?? ''}` : '—'}</div>
        <div>Время</div><div>создан {fmt.dt(o.createdAt)}{o.scheduledAt ? ` · подача ${fmt.dt(o.scheduledAt)}` : ''}{o.completedAt ? ` · завершён ${fmt.dt(o.completedAt)}` : ''}</div>
        {o.comment && <><div>Комментарий</div><div>{o.comment}</div></>}
        {o.cancelReason && <><div>Причина отмены</div><div>{o.cancelledBy}: {o.cancelReason}</div></>}
        {o.clientRating && <><div>Оценка клиента</div><div>{'★'.repeat(o.clientRating)} {o.clientReview}</div></>}
      </div>
      {open && (
        <div className="actions">
          {['SEARCHING', 'NO_DRIVERS', 'SCHEDULED'].includes(o.status) && (
            <>
              <select value={driverId} onChange={(e) => setDriverId(e.target.value)}>
                <option value="">— выбрать свободного водителя —</option>
                {(online ?? []).filter((d) => !d.busy).map((d) => <option key={d.driverId} value={d.driverId}>{d.driverId.slice(0, 8)} · {d.classes.join(', ')}</option>)}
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
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { data, reload } = useAsync(() => api<any[]>('/admin/orders', { query: { status, search, limit: 50, offset: page * 50 } }), [status, search, page]);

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
        <input placeholder="№ заказа или телефон" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} />
      </div>
      <table>
        <thead><tr><th>№</th><th>Создан</th><th>Статус</th><th>Клиент</th><th>Маршрут</th><th>Тариф</th><th>Сумма</th><th>Оплата</th></tr></thead>
        <tbody>
          {(data ?? []).map((o) => (
            <tr key={o.id} onClick={() => setOpenId(o.id)} className="clickable">
              <td>{o.number}</td>
              <td>{fmt.dt(o.scheduledAt ?? o.createdAt)}</td>
              <td><Badge status={o.status} />{o.surge > 1 && <span className="muted"> ×{o.surge}</span>}</td>
              <td>{o.clientName ?? ''} {o.clientPhone}</td>
              <td className="ellipsis">{o.fromAddress} → {o.toAddress ?? '…'}</td>
              <td>{o.tariff}</td>
              <td>{fmt.sum(o.finalPrice ?? o.estimatedPrice)}</td>
              <td>{o.paymentMethod}{o.paymentStatus === 'PENDING' ? ' (ожид.)' : ''}</td>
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


export function NewOrder({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const { data: tariffs } = useAsync(() => api<any[]>('/tariffs'), []);
  const [f, setF] = useState({ phone: '+998', name: '', from: '', to: '', tariffId: '', comment: '', scheduledAt: '' });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    try {
      const from = await geocode(f.from);
      const to = f.to ? await geocode(f.to) : undefined;
      const o = await api('/admin/orders', { method: 'POST', body: {
        phone: f.phone, name: f.name || undefined, from, to, tariffId: f.tariffId || tariffs?.[0]?.id,
        comment: f.comment || undefined, scheduledAt: f.scheduledAt ? new Date(f.scheduledAt).toISOString() : undefined,
      } });
      toast.ok(`Заказ №${o.number} создан`);
      setTimeout(onClose, 800);
    } catch (e) { toast.err(e); }
  };
  return (
    <Modal title="Заказ по телефону" onClose={onClose}>
      {toast.node}
      <div className="form">
        <label>Телефон клиента<input value={f.phone} onChange={set('phone')} /></label>
        <label>Имя<input value={f.name} onChange={set('name')} /></label>
        <label>Откуда<input value={f.from} onChange={set('from')} placeholder="Бухара, ул. Бахоуддина Накшбанда, 25" /></label>
        <label>Куда<input value={f.to} onChange={set('to')} placeholder="можно оставить пустым — по счётчику" /></label>
        <label>Тариф<select value={f.tariffId} onChange={set('tariffId')}>{(tariffs ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label>Подача ко времени<input type="datetime-local" value={f.scheduledAt} onChange={set('scheduledAt')} /></label>
        <label>Комментарий<input value={f.comment} onChange={set('comment')} /></label>
        <button onClick={submit}>Создать заказ</button>
      </div>
    </Modal>
  );
}
