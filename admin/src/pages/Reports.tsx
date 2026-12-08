// «Пополнения» и «Отчёты» — разделы бокового меню панели оператора (макет SuperTaxi).
import { useState } from 'react';
import { api, auth, fmt } from '../api';
import { Card, Stat, useAsync } from '../ui';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400_000));

function Period({ from, to, set }: { from: string; to: string; set: (f: string, t: string) => void }) {
  return (
    <div className="filters">
      <div className="pill-tabs">
        <button onClick={() => set(iso(new Date()), iso(new Date()))}>Сегодня</button>
        <button onClick={() => set(daysAgo(6), iso(new Date()))}>7 дней</button>
        <button onClick={() => set(daysAgo(29), iso(new Date()))}>30 дней</button>
      </div>
      <label>с <input type="date" value={from} onChange={(e) => set(e.target.value, to)} /></label>
      <label>по <input type="date" value={to} onChange={(e) => set(from, e.target.value)} /></label>
    </div>
  );
}

export function Topups() {
  const [[from, to], setP] = useState<[string, string]>([daysAgo(6), iso(new Date())]);
  const { data } = useAsync(() => api('/admin/topups', { query: { from: new Date(from).toISOString(), to: new Date(`${to}T23:59:59`).toISOString() } }), [from, to]);
  return (
    <>
      <Period from={from} to={to} set={(f, t) => setP([f, t])} />
      <div className="stats">
        <Stat label="Пополнений" value={data?.count ?? '…'} />
        <Stat label="Сумма" value={fmt.sum(data?.total ?? 0)} />
        <Stat label="Картой (Click / Payme)" value={fmt.sum(data?.card ?? 0)} />
        <Stat label="Оператором" value={fmt.sum(data?.operator ?? 0)} hint="наличные в кассу парка" />
      </div>
      <Card title="Пополнения балансов водителей">
        <table>
          <thead><tr><th>Дата</th><th>Водитель</th><th>Сумма</th><th>Источник</th><th>Баланс после</th><th>Комментарий</th></tr></thead>
          <tbody>
            {(data?.rows ?? []).map((r: any) => (
              <tr key={r.id}>
                <td>{fmt.dt(r.createdAt)}</td>
                <td>{r.callsign && <b style={{ color: 'var(--accent)' }}>{r.callsign} </b>}{r.name ?? ''}<div className="muted">{r.phone}</div></td>
                <td className="pos"><b>+{fmt.sum(r.amount)}</b></td>
                <td>{r.source === 'CARD' ? 'Карта' : 'Оператор'}</td>
                <td>{fmt.sum(r.balanceAfter)}</td>
                <td className="muted">{r.comment}</td>
              </tr>
            ))}
            {data && !data.rows.length && <tr><td colSpan={6} className="muted">За период пополнений нет</td></tr>}
          </tbody>
        </table>
      </Card>
    </>
  );
}

async function download(path: string, name: string) {
  const r = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${auth.token}` } });
  if (!r.ok) return alert('Не удалось сформировать отчёт');
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

export function Reports() {
  const [[from, to], setP] = useState<[string, string]>([daysAgo(29), iso(new Date())]);
  const { data: a } = useAsync(() => api('/admin/analytics', { query: { from: new Date(from).toISOString(), to: new Date(`${to}T23:59:59`).toISOString() } }), [from, to]);
  const total = (a?.daily ?? []).reduce((s: any, d: any) => ({
    orders: s.orders + d.orders, completed: s.completed + d.completed, revenue: s.revenue + d.revenue, commission: s.commission + d.commission,
  }), { orders: 0, completed: 0, revenue: 0, commission: 0 });
  return (
    <>
      <Period from={from} to={to} set={(f, t) => setP([f, t])} />
      <div className="stats">
        <Stat label="Заказов" value={total.orders} hint={`выполнено ${total.completed}`} />
        <Stat label="Оборот" value={fmt.sum(total.revenue)} />
        <Stat label="Комиссия парка" value={fmt.sum(total.commission)} />
      </div>
      <Card title="Выгрузки в Excel">
        <div className="actions">
          <button onClick={() => download(`/admin/export/orders.xlsx?from=${from}&to=${to}`, `Заказы_${from}_${to}.xlsx`)}>Заказы за период</button>
          <button className="secondary" onClick={() => download(`/admin/export/settlements.xlsx?from=${from}&to=${to}`, `Сверка_${from}_${to}.xlsx`)}>Сверка с водителями</button>
        </div>
        <p className="muted">Файлы открываются в Excel и Google Таблицах. Сверка включает поездки, наличные у водителя, комиссию, компенсации, оплаты картой, пополнения и выплаты.</p>
      </Card>
    </>
  );
}
