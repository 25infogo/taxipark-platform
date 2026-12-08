// Карточка клиента: кто это, сколько ездит и тратит, частые адреса, последние заказы, бонусы,
// блокировка с причиной (кто и когда) и заметка операторов.
import { useState } from 'react';
import { api, auth, CANCELLED_BY, driverLabel, fmt, PAY_METHOD } from '../api';
import { Badge, Modal, useAsync, useToast } from '../ui';
import { NewOrder } from './NewOrder';

const BONUS_TYPE: Record<string, string> = { CASHBACK: 'кешбэк', SPEND: 'оплата бонусами', REFERRAL: 'за приглашение', ADMIN: 'оператор', REFUND: 'возврат' };

export function ClientCard({ id, onClose, onOpenOrder }: { id: string; onClose: () => void; onOpenOrder?: (orderId: string) => void }) {
  const toast = useToast();
  const { data: c, reload } = useAsync(() => api<any>(`/admin/clients/${id}`), [id]);
  const [note, setNote] = useState<string | null>(null);
  const [ordering, setOrdering] = useState(false);
  const isAdmin = auth.role === 'ADMIN';
  if (ordering && c) return <NewOrder phone={c.phone} onClose={() => { setOrdering(false); reload(); }} />;
  if (!c) return null;
  const s = c.stats ?? {};
  const noteValue = note ?? c.operatorNote ?? '';

  const saveNote = async () => {
    try { await api(`/admin/clients/${id}/note`, { method: 'PATCH', body: { note: noteValue } }); toast.ok('Заметка сохранена'); setNote(null); reload(); }
    catch (e) { toast.err(e); }
  };
  const block = async (blocked: boolean) => {
    const reason = blocked ? prompt('Причина блокировки (обязательно, не короче 3 символов)') : undefined;
    if (blocked && reason === null) return;
    try { await api(`/admin/clients/${id}`, { method: 'PATCH', body: { blocked, reason } }); toast.ok(blocked ? 'Клиент заблокирован' : 'Клиент разблокирован'); reload(); }
    catch (e) { toast.err(e); }
  };
  const bonus = async () => {
    const v = prompt('Сколько бонусов начислить? (отрицательное число — списать)');
    if (!v) return;
    const amount = Number(v.replace(/\s/g, ''));
    if (!Number.isInteger(amount) || amount === 0) return toast.err(new Error('Введите целое число, например 5000 или -2000'));
    const comment = prompt('Комментарий (увидит клиент)') ?? undefined;
    try { const r = await api(`/admin/clients/${id}/bonus`, { method: 'POST', body: { amount, comment } }); toast.ok(`Баланс бонусов: ${r.balance}`); reload(); }
    catch (e) { toast.err(e); }
  };

  return (
    <Modal title={`Клиент · ${c.name ?? 'без имени'}`} onClose={onClose} wide>
      {toast.node}
      {c.blocked && (
        <div className="block-banner">
          Заблокирован{c.blockedAt ? ` ${fmt.dt(c.blockedAt)}` : ''}{c.blockedBy ? ` · ${c.blockedBy}` : ''}
          {c.blockReason && <div>Причина: {c.blockReason}</div>}
        </div>
      )}
      <div className="client-card">
        <div>
          <div className="kv">
            <div>Телефон</div><div><a href={`tel:${c.phone}`}>{c.phone}</a></div>
            <div>Рейтинг</div><div>★ {Number(c.rating).toFixed(1)} · оценок {c.ratingCount}</div>
            <div>Бонусы</div><div>{c.bonusBalance}</div>
            <div>Регистрация</div><div>{fmt.dt(c.createdAt)}{c.telegram ? ' · вход через Telegram' : ''}</div>
            <div>Приложение</div><div>{c.appVersion ? `${c.appPlatform ?? ''} ${c.appVersion}` : 'версия неизвестна (не входил из приложения)'} · язык {c.language === 'uz' ? 'узбекский' : 'русский'}</div>
            {c.cards?.length > 0 && <><div>Карты</div><div>{c.cards.join(', ')}</div></>}
          </div>
          <div className="stat-row">
            <div><b>{s.total ?? 0}</b><span>заказов</span></div>
            <div><b>{s.completed ?? 0}</b><span>выполнено</span></div>
            <div><b className={s.cancelledByClient ? 'neg' : ''}>{s.cancelledByClient ?? 0}</b><span>отменил сам</span></div>
            <div><b>{fmt.sum(s.spent)}</b><span>потратил</span></div>
            <div><b>{fmt.sum(s.avgCheck)}</b><span>средний чек</span></div>
          </div>
          <p className="muted" style={{ fontSize: 12 }}>
            Первый заказ {fmt.dt(s.firstOrderAt)} · последний {fmt.dt(s.lastOrderAt)} · по телефону через оператора {s.byOperator ?? 0}
            {s.cancelledOther ? ` · отменено водителем, оператором или системой ${s.cancelledOther}` : ''}
          </p>
          <label className="form" style={{ marginTop: 8 }}>
            <span className="muted" style={{ fontSize: 13 }}>Заметка операторов (видна при заказе по телефону)</span>
            <textarea rows={2} value={noteValue} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Например: просит звонить, а не писать; подъезд со двора" />
          </label>
          {note !== null && <div className="actions" style={{ marginTop: 6 }}><button onClick={saveNote}>Сохранить заметку</button><button className="ghost" onClick={() => setNote(null)}>Отмена</button></div>}
          <h4 style={{ margin: '14px 0 6px' }}>Частые адреса</h4>
          {(c.addresses ?? []).length ? (
            <div className="chips">{c.addresses.map((a: any) => <span key={a.address} className="chip">{a.address} · {a.n}</span>)}</div>
          ) : <span className="muted">Пока нет поездок</span>}
          <div className="actions">
            <button onClick={() => setOrdering(true)} disabled={c.blocked}>Заказ для клиента</button>
            <button className="secondary" onClick={bonus}>Бонусы</button>
            {isAdmin && <button className={c.blocked ? 'secondary' : 'danger'} onClick={() => block(!c.blocked)}>{c.blocked ? 'Разблокировать' : 'Заблокировать'}</button>}
          </div>
        </div>
        <div>
          <h4 style={{ margin: '0 0 6px' }}>Последние заказы</h4>
          <table className="compact">
            <thead><tr><th>№</th><th>Когда</th><th>Статус</th><th>Маршрут</th><th>Водитель</th><th>Сумма</th></tr></thead>
            <tbody>{(c.orders ?? []).map((o: any) => (
              <tr key={o.id} className={onOpenOrder ? 'clickable' : ''} onClick={() => onOpenOrder?.(o.id)}>
                <td>{o.number}</td><td>{fmt.dt(o.createdAt)}</td>
                <td><Badge status={o.status} />{o.status === 'CANCELLED' && o.cancelledBy && <div className="muted">{CANCELLED_BY[o.cancelledBy]}</div>}</td>
                <td className="ellipsis">{o.fromAddress} → {o.toAddress ?? '…'}</td>
                <td>{o.driverCallsign || o.driverName ? driverLabel({ callsign: o.driverCallsign, name: o.driverName }) : '—'}</td>
                <td>{fmt.sum(o.price)}<div className="muted">{PAY_METHOD[o.paymentMethod] ?? o.paymentMethod}</div></td>
              </tr>
            ))}</tbody>
          </table>
          {!(c.orders ?? []).length && <p className="muted">Заказов нет</p>}
          {(c.bonus ?? []).length > 0 && <>
            <h4 style={{ margin: '14px 0 6px' }}>Бонусы</h4>
            <table className="compact"><tbody>{c.bonus.map((b: any) => (
              <tr key={b.id}><td>{fmt.dt(b.createdAt)}</td><td>{BONUS_TYPE[b.type] ?? b.type}</td><td className={b.amount < 0 ? 'neg' : ''}>{b.amount > 0 ? '+' : ''}{b.amount}</td><td className="muted">{b.comment ?? ''}</td></tr>
            ))}</tbody></table>
          </>}
        </div>
      </div>
    </Modal>
  );
}
