// Глобальные оповещения диспетчерской: карточка входящего звонка, тревога SOS, события выплат и обращений.
import { useEffect, useState } from 'react';
import { geocode } from '../maps';
import { api, fmt, realtime } from '../api';
import { Modal, useAsync, useToast } from '../ui';
import { OrderModal } from './Orders';

/** Короткий звуковой сигнал (Web Audio) — без файлов. */
export function beep(times = 1, freq = 880) {
  try {
    const ctx = new AudioContext();
    for (let i = 0; i < times; i++) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = freq; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.25, ctx.currentTime + i * 0.35);
      o.start(ctx.currentTime + i * 0.35); o.stop(ctx.currentTime + i * 0.35 + 0.2);
    }
  } catch { /* браузер заблокировал звук до первого клика */ }
}

/** Быстрый заказ по звонку: адреса клиента — в один клик, тариф последней поездки. */
export function CallCard({ card, onClose }: { card: any; onClose: () => void }) {
  const toast = useToast();
  const { data: tariffs } = useAsync(() => api<any[]>('/tariffs'), []);
  const [from, setFrom] = useState<any>(card.addresses?.[0] ?? null);
  const [to, setTo] = useState<any>(null);
  const [tariffId, setTariffId] = useState<string>(card.lastTariffId ?? '');
  const [name, setName] = useState(card.client?.name ?? '');
  const [comment, setComment] = useState('');
  const [fromText, setFromText] = useState('');
  const [toText, setToText] = useState('');


  const create = async () => {
    try {
      const f = from ?? (fromText ? await geocode(fromText) : null);
      if (!f) throw new Error('Укажите адрес подачи');
      const t = to ?? (toText ? await geocode(toText) : undefined);
      const o = await api('/admin/orders', { method: 'POST', body: {
        phone: card.phone, name: name || undefined, from: { address: f.address, lat: f.lat, lng: f.lng },
        to: t ? { address: t.address, lat: t.lat, lng: t.lng } : undefined, tariffId: tariffId || tariffs?.[0]?.id, comment: comment || undefined,
      } });
      toast.ok(`Заказ №${o.number} создан, идёт поиск`);
      setTimeout(onClose, 900);
    } catch (e) { toast.err(e); }
  };

  const chip = (a: any, sel: any, set: (x: any) => void) => (
    <button key={a.address} className={sel?.address === a.address ? '' : 'secondary'} onClick={() => set(sel?.address === a.address ? null : a)}>
      {a.address}{a.count > 1 ? ` · ${a.count}` : ''}
    </button>
  );

  return (
    <Modal title={`Входящий звонок · ${card.phone}${card.ext ? ` → доб. ${card.ext}` : ''}`} onClose={onClose}>
      {toast.node}
      {card.client ? (
        <div className="kv">
          <div>Клиент</div><div><b>{card.client.name ?? 'без имени'}</b> · ★{card.client.rating} · бонусы {card.client.bonusBalance}{card.client.blocked && <span className="neg"> · ЗАБЛОКИРОВАН</span>}</div>
          <div>Поездок</div><div>{card.stats?.completed} выполнено из {card.stats?.total}, отмен клиентом {card.stats?.cancelled}</div>
          {card.active && <><div>Активный заказ</div><div className="neg">№{card.active.number} · {card.active.status} · {card.active.fromAddress}</div></>}
        </div>
      ) : <p className="muted">Новый клиент — будет зарегистрирован при оформлении заказа.</p>}
      <div className="form" style={{ marginTop: 12 }}>
        <label>Имя<input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Откуда</label>
        <div className="actions" style={{ marginTop: 0 }}>{(card.addresses ?? []).map((a: any) => chip(a, from, setFrom))}</div>
        {!from && <input placeholder="Адрес подачи" value={fromText} onChange={(e) => setFromText(e.target.value)} />}
        <label>Куда</label>
        <div className="actions" style={{ marginTop: 0 }}>{(card.addresses ?? []).filter((a: any) => a.address !== from?.address).map((a: any) => chip(a, to, setTo))}</div>
        {!to && <input placeholder="Адрес назначения (можно пусто — по счётчику)" value={toText} onChange={(e) => setToText(e.target.value)} />}
        <label>Тариф<select value={tariffId} onChange={(e) => setTariffId(e.target.value)}>
          {(tariffs ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label>Комментарий<input value={comment} onChange={(e) => setComment(e.target.value)} /></label>
        <button onClick={create}>Создать заказ</button>
      </div>
    </Modal>
  );
}

export function GlobalAlerts() {
  const [call, setCall] = useState<any | null>(null);
  const [sos, setSos] = useState<any[]>([]);
  const [waiting, setWaiting] = useState<any[]>([]); // FR-012: заказы без водителя
  const [openOrder, setOpenOrder] = useState<string | null>(null);
  const [, tick] = useState(0);
  const toast = useToast();

  useEffect(() => {
    api<any[]>('/admin/orders-waiting').then((l) => setWaiting(l.map((w) => ({ ...w, _at: Date.now() })))).catch(() => null);
    const s = realtime();
    const onAlert = (w: any) => { beep(3, 520); setWaiting((list) => [{ ...w, _at: Date.now() }, ...list.filter((x) => x.orderId !== w.orderId)]); };
    const onUpd = (o: any) => { if (o?.id && !['SEARCHING', 'NO_DRIVERS'].includes(o.status)) setWaiting((list) => list.filter((x) => x.orderId !== o.id)); };
    const onClosed = (x: any) => setWaiting((list) => list.filter((w) => w.orderId !== x.orderId));
    s.on('order:alert', onAlert); s.on('order:update', onUpd); s.on('order:alert:closed', onClosed);
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => { s.off('order:alert', onAlert); s.off('order:update', onUpd); s.off('order:alert:closed', onClosed); clearInterval(t); };
  }, []);
  const left = (iso: string | null) => {
    if (!iso) return null;
    const sec = Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 1000));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  };

  useEffect(() => {
    const s = realtime();
    const onCall = (c: any) => { beep(2, 660); setCall(c); };
    const onSos = (x: any) => { beep(5, 1200); setSos((list) => [x, ...list]); };
    const onSosResolved = (x: any) => setSos((list) => list.filter((i) => i.incident.id !== x.id));
    const onWd = (w: any) => toast.ok(`Заявка на вывод №${w.number}: ${fmt.sum(w.amount)}`);
    const onTicket = (t: any) => { beep(1); toast.ok(`Новое обращение №${t.number}: ${t.subject}`); };
    const onDocs = () => toast.ok('Водитель загрузил все документы — нужна проверка');
    s.on('call:incoming', onCall); s.on('sos', onSos); s.on('sos:resolved', onSosResolved);
    // голосовое водителя, пока оператор не на странице «Рация»
    const onRadio = (m: any) => { if (!m.fromStaff && location.hash !== '#radio') { beep(1, 740); toast.ok(`Рация: ${m.fromCallsign ?? ''} ${m.fromName} — голосовое (${Math.round(m.durationMs / 1000)} с)`); } };
    s.on('radio:message', onRadio);
    s.on('withdrawal:new', onWd); s.on('ticket:new', onTicket); s.on('documents:ready', onDocs);
    return () => { s.off('call:incoming', onCall); s.off('sos', onSos); s.off('sos:resolved', onSosResolved);
      s.off('withdrawal:new', onWd); s.off('radio:message', onRadio); s.off('ticket:new', onTicket); s.off('documents:ready', onDocs); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resolve = async (id: string) => { await api(`/admin/incidents/${id}/resolve`, { method: 'POST', body: {} }); };

  return (
    <>
      {toast.node}
      {sos.length > 0 && (
        <div className="sos-bar">
          {sos.map((x) => (
            <div key={x.incident.id} className="sos-item">
              <b>SOS</b> · заказ №{x.order.number} · {x.role === 'DRIVER' ? 'водитель' : 'пассажир'} {x.who?.name ?? ''} {x.who?.phone}
              {x.incident.lat && <a href={`https://yandex.uz/maps/?pt=${x.incident.lng},${x.incident.lat}&z=17`} target="_blank" rel="noreferrer"> · на карте</a>}
              {x.incident.comment && <span> · {x.incident.comment}</span>}
              <button className="secondary" onClick={() => resolve(x.incident.id)}>Отработано</button>
            </div>
          ))}
        </div>
      )}
      {waiting.length > 0 && (
        <div className="sos-bar">
          {waiting.map((w) => (
            <div key={w.orderId} className="wait-item">
              <b>Нет машины</b> · заказ №{w.number} ждёт {Math.max(1, Math.round(((w.waitingSec ?? 0) + (Date.now() - w._at) / 1000) / 60))} мин · {w.fromAddress} · {w.clientPhone}
              {w.autoCancelAt && <span> · автоотмена через <b>{left(w.autoCancelAt)}</b></span>}
              <button onClick={() => setOpenOrder(w.orderId)}>Назначить водителя</button>
              <button className="secondary" onClick={() => setWaiting((list) => list.filter((x) => x.orderId !== w.orderId))}>Скрыть</button>
            </div>
          ))}
        </div>
      )}
      {openOrder && <OrderModal id={openOrder} onClose={() => setOpenOrder(null)} />}
      {call && <CallCard card={call} onClose={() => setCall(null)} />}
    </>
  );
}

/** Переключатель режима приёма заказов — всегда в шапке у оператора. */
export function ModeSwitch() {
  const [mode, setMode] = useState<string | null>(null);
  const toast = useToast();
  useEffect(() => {
    api('/admin/dispatch-mode').then((r) => setMode(r.mode)).catch(() => null);
    const s = realtime();
    const h = (x: any) => setMode(x.dispatchMode);
    s.on('settings:update', h);
    return () => { s.off('settings:update', h); };
  }, []);
  const set = async (m: string) => {
    try { const r = await api('/admin/dispatch-mode', { method: 'PUT', body: { mode: m } }); setMode(r.mode); toast.ok(`Режим: ${LABEL[m]}`); }
    catch (e) { toast.err(e); }
  };
  const LABEL: Record<string, string> = { AUTO: 'Авто-распределение', HYBRID: 'Авто + эфир', AIR: 'Эфир', ALL: 'Всем сразу' };
  const HINT: Record<string, string> = {
    AUTO: 'Система сама предлагает заказ лучшему водителю, водители ожидают',
    AIR: 'Водители сами выбирают и берут заказы из эфира',
    HYBRID: 'Сначала предложение водителю, неразобранные заказы уходят в эфир',
    ALL: 'Заказ мгновенно приходит на телефон всем свободным водителям на линии, получает первый принявший',
  };
  return (
    <div className="mode-switch" title={mode ? HINT[mode] : ''}>
      {toast.node}
      <span className="muted">Приём заказов:</span>
      {['AUTO', 'HYBRID', 'AIR', 'ALL'].map((m) => (
        <button key={m} className={mode === m ? '' : 'secondary'} title={HINT[m]} onClick={() => set(m)}>{LABEL[m]}</button>
      ))}
    </div>
  );
}

/** Поиск по номеру — открыть карточку клиента вручную (если АТС не подключена). */
export function PhoneLookup() {
  const [phone, setPhone] = useState('');
  const [card, setCard] = useState<any | null>(null);
  const toast = useToast();
  return (
    <>
      {toast.node}
      <form className="lookup" onSubmit={async (e) => { e.preventDefault(); try { setCard(await api(`/admin/callers/${encodeURIComponent(phone)}`)); } catch (er) { toast.err(er); } }}>
        <input placeholder="Телефон клиента" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <button className="secondary">Найти</button>
      </form>
      {card && <CallCard card={card} onClose={() => setCard(null)} />}
    </>
  );
}
