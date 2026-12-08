// Дашборд, аналитика, клиенты, тарифы, промокоды, настройки.
import { useRef, useState } from 'react';
import { api, auth, fmt, CLASS_LABEL } from '../api';
import { BarChart, Card, Stat, useAsync, useToast } from '../ui';
import { ClientCard } from './ClientCard';
import { OrderModal } from './Orders';

export function Dashboard() {
  const { data: d, reload } = useAsync(() => api('/admin/dashboard'), []);
  const { data: a } = useAsync(() => api('/admin/analytics'), []);
  if (!d) return null;
  return (
    <>
      <div className="stats">
        <Stat label="Заказов сегодня" value={d.today.total} hint={`выполнено ${d.today.completed} · отмен ${d.today.cancelled} · без машин ${d.today.noDrivers}`} />
        <Stat label="Оборот за день" value={fmt.sum(d.today.revenue)} hint={`средний чек ${fmt.sum(d.today.avgCheck)}`} />
        <Stat label="Доход парка" value={fmt.sum(d.today.commission)} hint="комиссия с выполненных" />
        <Stat label="Сейчас" value={`${d.active.searching} / ${d.active.inWork}`} hint={`в поиске / в работе · предзаказов ${d.active.scheduled}`} />
        <Stat label="Водители на линии" value={`${d.drivers.free} / ${d.drivers.online}`} hint={`свободны / всего · ждут проверки ${d.drivers.pendingApproval}`} />
      </div>
      {a && (
        <div className="two">
          <Card title="Выручка по дням (30 дней)" actions={<button className="ghost" onClick={reload}>Обновить</button>}>
            <BarChart data={a.daily} valueKey="revenue" labelKey="day" format={fmt.sum} />
          </Card>
          <Card title="Заказы по часам суток">
            <BarChart data={a.byHour} valueKey="orders" labelKey="hour" color="#21201f" />
          </Card>
        </div>
      )}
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

export function Analytics() {
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(today);
  const { data: a } = useAsync(() => api('/admin/analytics', { query: { from: new Date(from).toISOString(), to: new Date(to + 'T23:59:59').toISOString() } }), [from, to]);
  const total = (a?.daily ?? []).reduce((s: any, d: any) => ({
    orders: s.orders + d.orders, completed: s.completed + d.completed, revenue: s.revenue + d.revenue,
    commission: s.commission + d.commission, discounts: s.discounts + d.discounts,
  }), { orders: 0, completed: 0, revenue: 0, commission: 0, discounts: 0 });
  return (
    <>
      <div className="filters">
        <label>с <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>по <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button className="secondary" onClick={() => download(`/admin/export/orders.xlsx?from=${from}&to=${to}`, `Заказы_${from}_${to}.xlsx`)}>Excel: заказы</button>
        <button className="secondary" onClick={() => download(`/admin/export/settlements.xlsx?from=${from}&to=${to}`, `Сверка_${from}_${to}.xlsx`)}>Excel: сверка с водителями</button>
      </div>
      <div className="stats">
        <Stat label="Заказов" value={total.orders} hint={`выполнено ${total.completed} (${total.orders ? Math.round((total.completed / total.orders) * 100) : 0}%)`} />
        <Stat label="Оборот" value={fmt.sum(total.revenue)} />
        <Stat label="Комиссия парка" value={fmt.sum(total.commission)} />
        <Stat label="Скидки и бонусы" value={fmt.sum(total.discounts)} hint="расходы парка на маркетинг" />
        <Stat label="Чистый доход" value={fmt.sum(total.commission - total.discounts)} />
      </div>
      <div className="two">
        <Card title="По тарифам">
          <table><thead><tr><th>Тариф</th><th>Заказов</th><th>Оборот</th></tr></thead>
            <tbody>{(a?.byTariff ?? []).map((t: any) => <tr key={t.tariff}><td>{t.tariff}</td><td>{t.orders}</td><td>{fmt.sum(t.revenue)}</td></tr>)}</tbody></table>
        </Card>
        <Card title="Топ-10 водителей">
          <table><thead><tr><th>Водитель</th><th>Заказов</th><th>Оборот</th><th>Рейтинг</th></tr></thead>
            <tbody>{(a?.topDrivers ?? []).map((t: any) => <tr key={t.driverId}><td>{t.name}<div className="muted">{t.phone}</div></td><td>{t.orders}</td><td>{fmt.sum(t.revenue)}</td><td>★ {t.rating}</td></tr>)}</tbody></table>
        </Card>
      </div>
    </>
  );
}

export function Clients() {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const isAdmin = auth.role === 'ADMIN'; // блокировка — только администратор (сервер проверяет так же)
  const { data, reload } = useAsync(() => api<any[]>('/admin/clients', { query: { search, offset: page * 200 } }), [search, page]);
  const block = async (id: string, blocked: boolean) => {
    const reason = blocked ? prompt('Причина блокировки (обязательно)') : undefined;
    if (blocked && reason === null) return;
    try { await api(`/admin/clients/${id}`, { method: 'PATCH', body: { blocked, reason } }); reload(); } catch (e) { toast.err(e); }
  };
  const bonus = async (id: string) => {
    const v = prompt('Сколько бонусов начислить? (отрицательное число — списать)');
    if (!v) return;
    const amount = Number(v.replace(/\s/g, ''));
    if (!Number.isInteger(amount) || amount === 0) return toast.err(new Error('Введите целое число, например 5000 или -2000'));
    const comment = prompt('Комментарий (увидит клиент)') ?? undefined;
    try { const r = await api(`/admin/clients/${id}/bonus`, { method: 'POST', body: { amount, comment } }); toast.ok(`Баланс бонусов: ${r.balance}`); reload(); }
    catch (e) { toast.err(e); }
  };
  return (
    <Card title="Клиенты">
      {toast.node}
      <div className="filters"><input placeholder="Телефон или имя" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} /></div>
      <table>
        <thead><tr><th>Клиент</th><th>Заказов</th><th>Последний заказ</th><th>Рейтинг</th><th>Бонусы</th><th>Регистрация</th><th /></tr></thead>
        <tbody>{(data ?? []).map((c) => (
          <tr key={c.id} className="clickable" onClick={() => setOpenId(c.id)} style={c.blocked ? { opacity: 0.65 } : undefined} title={c.blocked && c.blockReason ? `Причина блокировки: ${c.blockReason}` : 'Открыть карточку клиента'}>
            <td>{c.name ?? '—'}{c.blocked && <span className="badge" style={{ background: '#dc2626', marginLeft: 8 }}>заблокирован</span>}<div className="muted">{c.phone}</div></td>
            <td>{c.orders}</td><td>{c.lastOrderAt ? fmt.dt(c.lastOrderAt) : <span className="muted">—</span>}</td><td>★ {c.rating}</td>
            <td>{c.bonusBalance}</td><td>{fmt.dt(c.createdAt)}</td>
            <td><div className="actions" style={{ marginTop: 0 }} onClick={(e) => e.stopPropagation()}>
              <button className="secondary" onClick={() => bonus(c.id)}>Бонусы</button>
              {isAdmin && <button className={c.blocked ? 'secondary' : 'danger'} onClick={() => block(c.id, !c.blocked)}>{c.blocked ? 'Разблокировать' : 'Заблокировать'}</button>}
            </div></td>
          </tr>
        ))}</tbody>
      </table>
      {!data?.length && <p className="muted">Клиентов не найдено</p>}
      {openId && !orderId && <ClientCard id={openId} onClose={() => { setOpenId(null); reload(); }} onOpenOrder={setOrderId} />}
      {orderId && <OrderModal id={orderId} onClose={() => setOrderId(null)} />}
      <div className="pager">
        <button className="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>← Назад</button>
        <span>стр. {page + 1}</span>
        <button className="ghost" disabled={(data?.length ?? 0) < 200} onClick={() => setPage(page + 1)}>Вперёд →</button>
      </div>
    </Card>
  );
}

const TARIFF_FIELDS: [string, string][] = [
  ['baseFare', 'Посадка'], ['perKm', 'За км'], ['perMin', 'За мин'], ['minFare', 'Минималка'], ['freeWaitMin', 'Беспл. ожид., мин'],
  ['waitPerMin', 'Ожидание/мин'], ['cancelFee', 'Плата за отмену'], ['commissionPercent', 'Комиссия, %'],
];

export function Tariffs() {
  const toast = useToast();
  const { data, reload, setData } = useAsync(() => api<any[]>('/admin/tariffs'), []);
  const save = async (t: any) => {
    const body: any = { name: t.name, description: t.description, active: t.active };
    for (const [k] of TARIFF_FIELDS) body[k] = Number(t[k]);
    try { await api(`/admin/tariffs/${t.id}`, { method: 'PATCH', body }); toast.ok(`Тариф «${t.name}» сохранён`); reload(); } catch (e) { toast.err(e); }
  };
  const upd = (id: string, k: string, v: any) => setData((data ?? []).map((t) => (t.id === id ? { ...t, [k]: v } : t)));
  return (
    <Card title="Тарифы (цены в сумах)">
      {toast.node}
      <div className="scroll-x">
        <table>
          <thead><tr><th>Класс</th><th>Название</th>{TARIFF_FIELDS.map(([, l]) => <th key={l}>{l}</th>)}<th>Активен</th><th /></tr></thead>
          <tbody>{(data ?? []).map((t) => (
            <tr key={t.id}>
              <td>{CLASS_LABEL[t.carClass]}</td>
              <td><input value={t.name} onChange={(e) => upd(t.id, 'name', e.target.value)} /></td>
              {TARIFF_FIELDS.map(([k]) => <td key={k}><input className="num" type="number" value={t[k]} onChange={(e) => upd(t.id, k, e.target.value)} /></td>)}
              <td><input type="checkbox" checked={t.active} onChange={(e) => upd(t.id, 'active', e.target.checked)} /></td>
              <td><button onClick={() => save(t)}>Сохранить</button></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="muted">Формула: max(минималка, посадка + км × за км + мин × за мин) × сурдж, округление до 100 сум вверх. Цена фиксируется при заказе; при отклонении маршрута больше допустимого — пересчёт по факту.</p>
    </Card>
  );
}

export function Promo() {
  const toast = useToast();
  const { data, reload } = useAsync(() => api<any[]>('/admin/promo'), []);
  const [f, setF] = useState<any>({ code: '', type: 'PERCENT', value: 20, maxDiscount: 10000, minOrder: 0, usageLimit: '', perUserLimit: 1, onlyNewUsers: false, validTo: '' });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const create = async () => {
    try {
      await api('/admin/promo', { method: 'POST', body: {
        code: f.code, type: f.type, value: Number(f.value), maxDiscount: f.maxDiscount ? Number(f.maxDiscount) : null,
        minOrder: Number(f.minOrder), usageLimit: f.usageLimit ? Number(f.usageLimit) : null, perUserLimit: Number(f.perUserLimit),
        onlyNewUsers: f.onlyNewUsers, validTo: f.validTo ? new Date(f.validTo).toISOString() : null,
      } });
      toast.ok('Промокод создан'); reload();
    } catch (e) { toast.err(e); }
  };
  const toggle = async (p: any) => { await api(`/admin/promo/${p.id}`, { method: 'PATCH', body: { active: !p.active } }); reload(); };
  return (
    <div className="two">
      <Card title="Промокоды">
        {toast.node}
        <table>
          <thead><tr><th>Код</th><th>Скидка</th><th>Использовано</th><th>До</th><th /></tr></thead>
          <tbody>{(data ?? []).map((p) => (
            <tr key={p.id} className={p.active ? '' : 'muted'}>
              <td><b>{p.code}</b>{p.onlyNewUsers && <div className="muted">первая поездка</div>}</td>
              <td>{p.type === 'PERCENT' ? `${p.value}%${p.maxDiscount ? ` (до ${fmt.sum(p.maxDiscount)})` : ''}` : fmt.sum(p.value)}</td>
              <td>{p.usedCount}{p.usageLimit ? ` / ${p.usageLimit}` : ''}</td>
              <td>{p.validTo ? fmt.dt(p.validTo) : 'бессрочно'}</td>
              <td><button className="ghost" onClick={() => toggle(p)}>{p.active ? 'Выключить' : 'Включить'}</button></td>
            </tr>
          ))}</tbody>
        </table>
      </Card>
      <Card title="Новый промокод">
        <div className="form">
          <label>Код<input value={f.code} onChange={set('code')} placeholder="BUXORO20" /></label>
          <label>Тип<select value={f.type} onChange={set('type')}><option value="PERCENT">Процент</option><option value="FIXED">Фиксированная сумма</option></select></label>
          <label>Значение<input type="number" value={f.value} onChange={set('value')} /></label>
          {f.type === 'PERCENT' && <label>Максимальная скидка, сум<input type="number" value={f.maxDiscount} onChange={set('maxDiscount')} /></label>}
          <label>Минимальная сумма заказа<input type="number" value={f.minOrder} onChange={set('minOrder')} /></label>
          <label>Лимит использований (всего)<input type="number" value={f.usageLimit} onChange={set('usageLimit')} placeholder="без лимита" /></label>
          <label>На одного клиента<input type="number" value={f.perUserLimit} onChange={set('perUserLimit')} /></label>
          <label>Действует до<input type="datetime-local" value={f.validTo} onChange={set('validTo')} /></label>
          <label className="row"><input type="checkbox" checked={f.onlyNewUsers} onChange={set('onlyNewUsers')} /> Только для первой поездки</label>
          <button onClick={create}>Создать</button>
        </div>
      </Card>
    </div>
  );
}

const SETTINGS_META: Record<string, string> = {
  searchRadiiM: 'Радиусы поиска, м (через запятую)',
  offerTimeoutSec: 'Время на принятие заказа, сек',
  maxSearchSec: 'Круг поиска, сек (после — отказавшие водители получают заказ снова)',
  noDriversAlertSec: 'Сигнал оператору: заказ без водителя дольше, сек',
  noDriversAutoCancelSec: 'Автоотмена после сигнала через, сек (0 — выкл.)',
  supportPhone: 'Телефон диспетчерской для SMS клиентам',
  radioEnabled: 'Рация: голосовая связь с водителями включена',
  radioDriversToAll: 'Рация: водители могут говорить в общий эфир',
  radioMaxSec: 'Рация: максимальная длина сообщения, сек',
  radioRetentionDays: 'Рация: хранить записи, дней',
  smsNoDriversText: 'SMS клиенту при автоотмене ({number}, {phone})',
  driversPerRound: 'Водителей в одном раунде',
  preorderLeadMin: 'Начинать поиск предзаказа за, мин',
  cashbackPercent: 'Кэшбэк бонусами, %',
  maxBonusSpendPercent: 'Оплата бонусами, макс. % заказа',
  referralBonus: 'Бонус за приглашённого друга',
  minDriverBalance: 'Мин. баланс водителя для выхода на линию',
  surgeEnabled: 'Повышающий коэффициент включён',
  surgeMax: 'Максимальный коэффициент',
  routeDeviationPercent: 'Допустимое отклонение маршрута, %',
  clientFreeCancelSec: 'Бесплатная отмена после назначения, сек',
  driverLocationStaleSec: 'Исключать из поиска без GPS дольше, сек',
  airDelaySec: 'Режим «Авто + эфир»: в эфир через, сек',
  airRadiusM: 'Радиус эфира вокруг водителя, м',
  broadcastRadiusM: 'Режим «Всем сразу»: радиус от клиента, м (0 — все водители на линии)',
  priorityWeight: 'Вес приоритета (0–1): 0.5 — приоритет 100 «сокращает» путь вдвое',
  favoriteBoostM: 'Избранный водитель клиента ближе на, м',
  chainRadiusM: 'Цепочка: подача не дальше от точки высадки, м',
  chainRemainingM: 'Цепочка: до конца текущей поездки меньше, м',
  withdrawMin: 'Минимальная сумма вывода, сум',
  withdrawDailyMax: 'Лимит вывода в сутки, сум',
  withdrawAuto: 'Автоматическая выплата на карту (без оператора)',
  withdrawFeePercent: 'Комиссия за вывод, %',
  requireDocs: 'Выпускать на линию только с одобренными документами',
  requireTaxiLicense: 'Выпускать на линию только с действующей лицензией на такси',
  taxiLicenseWarnDays: 'Предупреждать об окончании лицензии за, дней',
  lineMinSeats: 'Городские линии: машины не меньше чем на, пассажирских мест',
  telegramDriversGroupId: 'ID Telegram-группы водителей (для рассылки APK)',
  telegramClientsGroupId: 'ID Telegram-группы клиентов',
  autoSendReleases: 'Новую версию водительского приложения сразу отправлять в группу',
};

export function Settings() {
  const toast = useToast();
  const { data, setData } = useAsync(() => api('/admin/settings').then((d) => { initial.current = d; return d; }), []);
  const initial = useRef<any>(null);
  if (!data) return null;
  const save = async () => {
    const body: any = {};
    for (const [k, v] of Object.entries(data)) {
      const orig = initial.current?.[k];
      body[k] = Array.isArray(v) ? v.map(Number) : typeof v === 'boolean' ? v : typeof orig === 'string' ? String(v) : Number(v);
    }
    try { setData(await api('/admin/settings', { method: 'PUT', body })); toast.ok('Настройки сохранены'); } catch (e) { toast.err(e); }
  };
  return (
    <Card title="Настройки парка">
      {toast.node}
      <div className="form">
        {Object.entries(SETTINGS_META).map(([k, label]) => (
          <label key={k} className={typeof data[k] === 'boolean' ? 'row' : ''}>
            {typeof data[k] === 'boolean'
              ? <><input type="checkbox" checked={data[k]} onChange={(e) => setData({ ...data, [k]: e.target.checked })} /> {label}</>
              : <>{label}<input value={Array.isArray(data[k]) ? data[k].join(',') : data[k]}
                  onChange={(e) => setData({ ...data, [k]: Array.isArray(data[k]) ? e.target.value.split(',').map((x) => x.trim()) : e.target.value })} /></>}
          </label>
        ))}
        <button onClick={save}>Сохранить</button>
      </div>
    </Card>
  );
}
