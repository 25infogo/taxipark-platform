// Выплаты водителям и платежи, поддержка (обращения + разбор поездки по треку), рассылки.
import { useEffect, useRef, useState } from 'react';
import { api, fmt, realtime } from '../api';
import { Card, useAsync, useToast } from '../ui';
import { MapView } from './LiveMap';
import { PanelMap } from '../maps';


const WD_STATUS: Record<string, string> = { PENDING: 'Ожидает', PROCESSING: 'В обработке', PAID: 'Выплачено', REJECTED: 'Отклонено', FAILED: 'Ошибка' };
const SRC: Record<string, string> = { APP: 'Приложение', TELEGRAM: 'Telegram', ADMIN: 'Оператор' };

export function Payouts() {
  const toast = useToast();
  const [status, setStatus] = useState('PENDING,PROCESSING');
  const { data, reload } = useAsync(() => api<any[]>('/admin/withdrawals', { query: { status } }), [status]);
  const { data: pays } = useAsync(() => api<any[]>('/admin/payments'), []);
  useEffect(() => {
    const s = realtime(); const h = () => reload();
    s.on('withdrawal:new', h); s.on('withdrawal:update', h);
    return () => { s.off('withdrawal:new', h); s.off('withdrawal:update', h); };
  }, [reload]);
  const act = async (id: string, action: string, body: any = {}) => {
    try { await api(`/admin/withdrawals/${id}/${action}`, { method: 'POST', body }); toast.ok('Готово'); reload(); } catch (e) { toast.err(e); }
  };
  const total = (data ?? []).reduce((s, w) => s + (['PENDING', 'PROCESSING'].includes(w.status) ? w.amount : 0), 0);
  return (
    <>
      <Card title={`Вывод средств водителями${total ? ` · к выплате ${fmt.sum(total)}` : ''}`}>
        {toast.node}
        <div className="filters">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="PENDING,PROCESSING">Ожидают обработки</option>
            <option value="">Все</option>
            {Object.entries(WD_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <span className="muted">Деньги удерживаются с баланса в момент заявки; при отклонении или ошибке — возвращаются автоматически.</span>
        </div>
        <table>
          <thead><tr><th>№</th><th>Дата</th><th>Водитель</th><th>Сумма</th><th>Карта</th><th>Источник</th><th>Статус</th><th /></tr></thead>
          <tbody>{(data ?? []).map((w) => (
            <tr key={w.id}>
              <td>{w.number}</td><td>{fmt.dt(w.createdAt)}</td><td>{w.driverName}<div className="muted">{w.driverPhone}</div></td>
              <td><b>{fmt.sum(w.amount)}</b></td><td>{w.cardMasked}</td><td>{SRC[w.source] ?? w.source}</td>
              <td className={`wd-${w.status}`}>{WD_STATUS[w.status]}{w.comment && <div className="muted">{w.comment}</div>}</td>
              <td>{['PENDING', 'PROCESSING'].includes(w.status) && (
                <div className="actions" style={{ marginTop: 0 }}>
                  <button onClick={() => act(w.id, 'execute')} title="Провести через процессинг выплат">Выплатить</button>
                  <button className="secondary" onClick={() => act(w.id, 'paid', { reason: prompt('Комментарий (номер перевода)') ?? undefined })}>Выплачено вручную</button>
                  <button className="danger" onClick={() => { const r = prompt('Причина отклонения'); if (r) act(w.id, 'reject', { reason: r }); }}>Отклонить</button>
                </div>
              )}</td>
            </tr>
          ))}</tbody>
        </table>
      </Card>
      <Card title="Платежи (Click, Payme, привязанные карты)">
        <table className="compact">
          <thead><tr><th>Дата</th><th>Назначение</th><th>Провайдер</th><th>Сумма</th><th>Статус</th></tr></thead>
          <tbody>{(pays ?? []).map((p) => (
            <tr key={p.id}><td>{fmt.dt(p.createdAt)}</td><td>{p.orderId ? 'Оплата заказа' : 'Пополнение водителя'}</td>
              <td>{PROVIDER_RU[p.provider] ?? p.provider}</td><td>{fmt.sum(p.amount)}</td>
              <td className={p.status === 'PAID' ? 'pos' : p.status === 'FAILED' ? 'neg' : ''}>{PAYMENT_RU[p.status] ?? p.status}</td></tr>
          ))}</tbody>
        </table>
      </Card>
    </>
  );
}

const PROVIDER_RU: Record<string, string> = { CLICK: 'Click', PAYME: 'Payme', CARD: 'Привязанная карта', PAYME_CARD: 'Привязанная карта (Payme)' };
const PAYMENT_RU: Record<string, string> = { PENDING: 'ожидает', PAID: 'оплачено', FAILED: 'ошибка', CANCELLED: 'отменён', REFUNDED: 'возврат' };

const KIND: Record<string, string> = { COMPLAINT: 'Жалоба', QUESTION: 'Вопрос', LOST_ITEM: 'Забытая вещь', PAYMENT: 'Оплата', DRIVER_CHAT: 'Чат с водителем' };

export function Support() {
  const toast = useToast();
  const [filter, setFilter] = useState('OPEN,IN_PROGRESS');
  const [kind, setKind] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const { data, reload } = useAsync(() => api<any[]>('/admin/tickets', { query: { status: filter, kind } }), [filter, kind]);
  const { data: t, reload: reloadT } = useAsync(() => (openId ? api(`/admin/tickets/${openId}`) : Promise.resolve(null)), [openId]);
  const [text, setText] = useState('');
  const mapRef = useRef<PanelMap | null>(null);

  useEffect(() => {
    const s = realtime(); const h = (x: any) => { reload(); if (x.ticketId === openId) reloadT(); };
    s.on('support:message', h); s.on('ticket:new', h);
    return () => { s.off('support:message', h); s.off('ticket:new', h); };
  }, [reload, reloadT, openId]);

  // трек поездки на карте
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !t) return;
    map.clear();
    if (t.route?.length > 1) {
      const pts = t.route.map((p: any) => [p.lat, p.lng] as [number, number]);
      map.polyline('track', pts);
      map.fit(pts);
    }
    if (t.order) {
      map.marker('a', [t.order.fromLat, t.order.fromLng], 'A');
      if (t.order.toLat) map.marker('b', [t.order.toLat, t.order.toLng], 'B');
      if (!t.route?.length) map.center([t.order.fromLat, t.order.fromLng], 14);
    }
  }, [t]);

  const send = async () => {
    if (!text.trim()) return;
    try { await api(`/admin/tickets/${openId}/messages`, { method: 'POST', body: { text } }); setText(''); reloadT(); } catch (e) { toast.err(e); }
  };
  const setStatus = async (status: string) => { await api(`/admin/tickets/${openId}`, { method: 'PATCH', body: { status, assignToMe: true } }); reloadT(); reload(); };

  return (
    <div className="grid-support">
      {toast.node}
      <Card title="Обращения">
        <div className="filters">
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="OPEN,IN_PROGRESS">Открытые</option><option value="CLOSED">Закрытые</option><option value="">Все</option>
          </select>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Все типы</option>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div className="list" style={{ maxHeight: 620 }}>
          {(data ?? []).map((x) => (
            <div key={x.id} className={`list-row clickable ${x.id === openId ? 'sel' : ''}`} onClick={() => setOpenId(x.id)}>
              {x.unreadStaff && <span className="dot-online" />}<b>№{x.number}</b> {KIND[x.kind]} · {x.subject}
              <div className="muted">{x.authorName ?? ''} {x.authorPhone} · {x.authorRole === 'DRIVER' ? 'водитель' : 'клиент'} · {fmt.dt(x.updatedAt)}</div>
            </div>
          ))}
        </div>
      </Card>
      <Card title={t ? `№${t.number} · ${KIND[t.kind]} · ${t.subject}` : 'Выберите обращение'}
        actions={t && <div className="actions" style={{ marginTop: 0 }}>
          <button className="secondary" onClick={() => setStatus('IN_PROGRESS')}>Взять в работу</button>
          <button className="secondary" onClick={() => setStatus('CLOSED')}>Закрыть</button></div>}>
        {t && (
          <>
            <div className="muted">{t.author?.name} · {t.author?.phone}{t.order && ` · заказ №${t.order.number}, ${fmt.sum(t.order.finalPrice ?? t.order.estimatedPrice)}, ${t.order.status}`}</div>
            {t.order && <div style={{ margin: '10px 0' }}><MapView height={260} onReady={(m) => { mapRef.current = m; reloadT(); }} /></div>}
            <div className="thread">
              {t.messages.map((m: any) => (
                <div key={m.id} className={`bubble ${m.fromStaff ? 'staff' : ''}`}>{m.text}<div className="muted">{fmt.dt(m.createdAt)}</div></div>
              ))}
            </div>
            <div className="actions">
              <input style={{ flex: 1 }} placeholder="Ответ" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} />
              <button onClick={send}>Отправить</button>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

export function Broadcasts() {
  const toast = useToast();
  const { data, reload } = useAsync(() => api<any[]>('/admin/broadcasts'), []);
  const [f, setF] = useState({ audience: 'ONLINE_DRIVERS', title: '', text: '' });
  const send = async () => {
    try { const b = await api('/admin/broadcasts', { method: 'POST', body: f }); toast.ok(`Отправлено: ${b.recipients}`); setF({ ...f, title: '', text: '' }); reload(); }
    catch (e) { toast.err(e); }
  };
  const AUD: Record<string, string> = { ONLINE_DRIVERS: 'Водители на линии', ALL_DRIVERS: 'Все водители', CLIENTS: 'Все клиенты' };
  return (
    <div className="two">
      {toast.node}
      <Card title="Новая рассылка">
        <div className="form">
          <label>Кому<select value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })}>
            {Object.entries(AUD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Заголовок<input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Высокий спрос у вокзала" /></label>
          <label>Текст<textarea rows={4} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} /></label>
          <button disabled={!f.title || !f.text} onClick={send}>Отправить push и в приложение</button>
        </div>
      </Card>
      <Card title="История">
        <table className="compact"><tbody>{(data ?? []).map((b) => (
          <tr key={b.id}><td>{fmt.dt(b.createdAt)}</td><td>{AUD[b.audience]}</td><td><b>{b.title}</b><div className="muted">{b.text}</div></td><td>{b.recipients}</td></tr>
        ))}</tbody></table>
      </Card>
    </div>
  );
}
