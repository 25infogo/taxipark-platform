// Заказ по телефону: оператор оформляет поездку за клиента.
// Адрес выбирается из подсказок (справочник мест, адреса прошлых заказов, карта) или кликом по карте,
// поэтому до создания видно, куда именно поедет водитель. Цена считается до создания заказа.
import { useEffect, useRef, useState } from 'react';
import { api, fmt, STATUS } from '../api';
import { Modal, useAsync, useToast } from '../ui';
import { createMap, geocode, mapsConfig, PanelMap } from '../maps';

type Pt = { address: string; lat: number; lng: number };
type Field = 'from' | 'to';
type Suggest = { title: string; subtitle?: string | null; lat?: number; lng?: number; placeId?: string; source: string };

/** «91 156 05 22», «998911560522», «+998 (91) 156-05-22» → «+998911560522». */
export function normalizePhone(v: string): string {
  const d = v.replace(/\D/g, '');
  if (d.length === 9) return `+998${d}`;
  if (d.length === 12 && d.startsWith('998')) return `+${d}`;
  return v.trim();
}
const phoneOk = (v: string) => /^\+998\d{9}$/.test(v);

const SOURCE: Record<string, string> = { place: 'справочник', history: 'был в заказах', osm: 'карта', google: 'Google' };

function AddressField({ label, placeholder, value, point, onText, onPick, onFocus, recent }: {
  label: string; placeholder: string; value: string; point: Pt | null;
  onText: (v: string) => void; onPick: (p: Pt) => void; onFocus: () => void; recent: Pt[];
}) {
  const [items, setItems] = useState<Suggest[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (point || value.trim().length < 2) { setItems([]); return; }
    const my = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const r = await api<{ items: Suggest[]; error: string | null }>('/admin/address-suggest', { query: { q: value } });
        if (my !== seq.current) return;
        setItems(r.items); setErr(r.error);
      } catch (e: any) { if (my === seq.current) setErr(e.message); }
    }, 300);
    return () => clearTimeout(t);
  }, [value, point]);

  const pick = async (s: Suggest) => {
    setOpen(false);
    try {
      if (s.lat != null && s.lng != null) return onPick({ address: s.title, lat: s.lat, lng: s.lng });
      setBusy(true);
      if (s.placeId) {
        const r = await api<any>(`/geo/place/${encodeURIComponent(s.placeId)}`);
        return onPick({ address: s.title || r.address, lat: r.lat, lng: r.lng });
      }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const searchText = async () => {
    setOpen(false); setBusy(true); setErr(null);
    try { onPick(await geocode(value)); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <label className="addr-field">
      {label}
      <input value={value} placeholder={placeholder} autoComplete="off"
        onChange={(e) => { onText(e.target.value); setOpen(true); }}
        onFocus={() => { onFocus(); setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); items[0] ? pick(items[0]) : value.trim().length >= 3 && searchText(); } }} />
      {open && !point && value.trim().length >= 2 && (
        <div className="suggest">
          {items.map((s, i) => (
            <div key={i} className="suggest-item" onMouseDown={(e) => { e.preventDefault(); pick(s); }}>
              <b>{s.title}</b>{s.subtitle && <span className="muted"> · {s.subtitle}</span>}
              <span className="suggest-src">{SOURCE[s.source] ?? s.source}</span>
            </div>
          ))}
          {value.trim().length >= 3 && (
            <div className="suggest-item" onMouseDown={(e) => { e.preventDefault(); searchText(); }}>
              Найти «{value.trim()}» на карте
            </div>
          )}
        </div>
      )}
      {recent.length > 0 && !point && (
        <div className="chips">
          {recent.slice(0, 4).map((r) => (
            <button key={r.address} type="button" className="chip" onMouseDown={(e) => { e.preventDefault(); onPick(r); }}>{r.address}</button>
          ))}
        </div>
      )}
      <span className={point ? 'addr-ok' : 'muted'} style={{ fontSize: 12 }}>
        {busy ? 'Ищу адрес…' : point ? `✓ Точка на карте выбрана` : value ? 'Выберите адрес из списка или нажмите на карту' : ''}
        {err && !point && <span style={{ color: 'var(--danger, #ef4444)' }}> · {err}</span>}
      </span>
    </label>
  );
}

export function NewOrder({ onClose, phone: initialPhone }: { onClose: () => void; phone?: string }) {
  const toast = useToast();
  const { data: tariffs } = useAsync(() => api<any[]>('/tariffs'), []);
  const [f, setF] = useState({ phone: initialPhone ?? '+998', name: '', entrance: '', tariffId: '', paymentMethod: 'CASH', comment: '', scheduledAt: '' });
  const [text, setText] = useState<Record<Field, string>>({ from: '', to: '' });
  const [pts, setPts] = useState<Record<Field, Pt | null>>({ from: null, to: null });
  const [active, setActive] = useState<Field>('from');
  const [lookup, setLookup] = useState<any>(null);
  const [estimate, setEstimate] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<PanelMap | null>(null);
  const activeRef = useRef<Field>('from');
  activeRef.current = active;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });

  const phone = normalizePhone(f.phone);
  // у другого клиента может не быть привязанной карты — оплата возвращается на наличные
  useEffect(() => { if (f.paymentMethod === 'CARD' && !lookup?.client?.card) setF((x) => ({ ...x, paymentMethod: 'CASH' })); }, [lookup, f.paymentMethod]);

  // кто звонит: имя, активные заказы, частые адреса
  useEffect(() => {
    if (!phoneOk(phone)) { setLookup(null); return; }
    let live = true;
    api('/admin/clients/lookup', { query: { phone } }).then((r) => {
      if (!live) return;
      setLookup(r);
      if (r.client?.name) setF((x) => (x.name ? x : { ...x, name: r.client.name }));
    }).catch(() => live && setLookup(null));
    return () => { live = false; };
  }, [phone]);

  const ptsRef = useRef(pts);
  ptsRef.current = pts;
  const pick = (k: Field, p: Pt) => {
    setPts((x) => ({ ...x, [k]: p }));
    setText((x) => ({ ...x, [k]: p.address }));
    if (k === 'from' && !ptsRef.current.to) setActive('to'); // после «Откуда» клик по карте ставит «Куда»
  };

  // карта: клик ставит точку в поле, которое сейчас выбрано
  useEffect(() => {
    let off: (() => void) | undefined;
    let cancelled = false;
    createMap(mapEl.current!, null, 13).then((m) => {
      if (cancelled || !m) { m?.destroy(); return; }
      map.current = m;
      off = m.onClick(async (ll) => {
        const k = activeRef.current;
        const [lat, lng] = ll;
        let address = `Точка на карте (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
        try {
          const c = await mapsConfig();
          const r = await api<any>(c.provider === 'osm' ? '/geo/osm/reverse' : '/geo/reverse', { query: { lat, lng } });
          if (r?.address) address = r.address;
        } catch { /* без адреса — остаются координаты */ }
        pick(k, { address, lat, lng });
      });
    }).catch(() => null);
    return () => { cancelled = true; off?.(); map.current?.destroy(); map.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    m.clear('pt-');
    const list: [number, number][] = [];
    if (pts.from) { m.marker('pt-A', [pts.from.lat, pts.from.lng], 'A', pts.from.address); list.push([pts.from.lat, pts.from.lng]); }
    if (pts.to) { m.marker('pt-B', [pts.to.lat, pts.to.lng], 'B', pts.to.address); list.push([pts.to.lat, pts.to.lng]); }
    if (list.length === 1) m.center(list[0], 15); else if (list.length > 1) m.fit(list);
  }, [pts]);

  // цена до создания заказа
  useEffect(() => {
    if (!pts.from) { setEstimate(null); return; }
    let live = true;
    api('/orders/estimate', { method: 'POST', body: { from: pts.from, ...(pts.to ? { to: pts.to } : {}) } })
      .then((r) => live && setEstimate(r)).catch(() => live && setEstimate(null));
    return () => { live = false; };
  }, [pts]);

  const tariffId = f.tariffId || tariffs?.[0]?.id || '';
  const priceOf = (id: string) => estimate?.tariffs?.find((t: any) => t.tariffId === id);
  const chosen = priceOf(tariffId);
  const recent: Pt[] = (lookup?.recent ?? []).map((r: any) => ({ address: r.address, lat: Number(r.lat), lng: Number(r.lng) }));

  const submit = async () => {
    if (!phoneOk(phone)) return toast.err(new Error('Телефон клиента: +998 и 9 цифр, например +998 91 123 45 67'));
    try {
      setSaving(true);
      // адрес введён, но не выбран — находим, показываем на карте и просим подтвердить вторым нажатием
      for (const k of ['from', 'to'] as Field[]) {
        if (!pts[k] && text[k].trim()) {
          const p = await geocode(text[k]);
          pick(k, p);
          setSaving(false);
          return toast.ok(`Найден адрес: ${p.address}. Проверьте точку на карте и нажмите «Создать заказ» ещё раз`);
        }
      }
      if (!pts.from) { setSaving(false); return toast.err(new Error('Укажите, откуда забрать клиента')); }
      const o = await api('/admin/orders', { method: 'POST', body: {
        phone, name: f.name.trim() || undefined, from: pts.from, to: pts.to ?? undefined, tariffId,
        paymentMethod: f.paymentMethod, entrance: f.entrance.trim() || undefined, comment: f.comment.trim() || undefined,
        scheduledAt: f.scheduledAt ? new Date(f.scheduledAt).toISOString() : undefined,
      } });
      toast.ok(`Заказ №${o.number} создан`);
      setTimeout(onClose, 800);
    } catch (e) { toast.err(e); setSaving(false); }
  };

  return (
    <Modal title="Заказ по телефону" onClose={onClose} wide>
      {toast.node}
      <div className="neworder">
        <div className="form">
          <label>Телефон клиента
            <input value={f.phone} onChange={set('phone')} onBlur={() => setF((x) => ({ ...x, phone: normalizePhone(x.phone) }))} placeholder="+998 91 123 45 67" autoFocus />
          </label>
          {lookup && (
            <div className="client-info">
              {lookup.client
                ? <>{lookup.client.role === 'CLIENT' ? 'Постоянный клиент' : 'Номер сотрудника или водителя'}: <b>{lookup.client.name ?? 'без имени'}</b> · заказов {lookup.client.orders} · ★{lookup.client.rating}</>
                : <>Новый клиент — будет зарегистрирован при создании заказа</>}
              {lookup.client?.blocked && <div className="warn danger">Клиент заблокирован — заказ создать нельзя{lookup.client.blockReason ? `. Причина: ${lookup.client.blockReason}` : ''}</div>}
              {lookup.client?.operatorNote && <div className="note">Заметка: {lookup.client.operatorNote}</div>}
              {(lookup.active ?? []).map((a: any) => (
                <div key={a.id} className="warn">Уже есть заказ №{a.number} ({STATUS[a.status]?.label ?? a.status}) — будет отправлена ещё одна машина</div>
              ))}
            </div>
          )}
          <label>Имя<input value={f.name} onChange={set('name')} /></label>
          <AddressField label="Откуда" placeholder="Ляби-хауз, ул. Накшбанди 25, махалля…" value={text.from} point={pts.from}
            onText={(v) => { setText((x) => ({ ...x, from: v })); setPts((x) => ({ ...x, from: null })); }}
            onPick={(p) => pick('from', p)} onFocus={() => setActive('from')} recent={recent} />
          <label>Подъезд, ориентир<input value={f.entrance} onChange={set('entrance')} placeholder="подъезд 2, у аптеки" /></label>
          <AddressField label="Куда" placeholder="можно оставить пустым — по счётчику" value={text.to} point={pts.to}
            onText={(v) => { setText((x) => ({ ...x, to: v })); setPts((x) => ({ ...x, to: null })); }}
            onPick={(p) => pick('to', p)} onFocus={() => setActive('to')} recent={recent} />
          <div className="two">
            <label>Тариф
              <select value={tariffId} onChange={set('tariffId')}>
                {(tariffs ?? []).map((t) => {
                  const p = priceOf(t.id);
                  return <option key={t.id} value={t.id}>{t.name}{p ? ` — ${fmt.sum(p.priceWithDiscount ?? p.price)}` : ''}</option>;
                })}
              </select>
            </label>
            <label>Оплата
              <select value={f.paymentMethod} onChange={set('paymentMethod')}>
                <option value="CASH">Наличные</option>
                {lookup?.client?.card && <option value="CARD">Карта клиента {lookup.client.card} (автосписание)</option>}
              </select>
            </label>
          </div>
          <div className="two">
            <label>Подача ко времени<input type="datetime-local" value={f.scheduledAt} onChange={set('scheduledAt')} /></label>
            <label>Комментарий водителю<input value={f.comment} onChange={set('comment')} /></label>
          </div>
          <div className="price-line">
            {chosen
              ? <><b>{fmt.sum(chosen.priceWithDiscount ?? chosen.price)}</b> · {(estimate.distanceM / 1000).toFixed(1)} км · ~{Math.max(1, Math.round(estimate.durationS / 60))} мин{!pts.to && ' · без «Куда» — итог по счётчику'}{estimate.surge > 1 && ` · повышенный спрос ×${estimate.surge}`}</>
              : <span className="muted">Цена появится, когда будет выбрана точка «Откуда»</span>}
          </div>
          <button onClick={submit} disabled={saving || lookup?.client?.blocked}>{saving ? 'Создаю…' : 'Создать заказ'}</button>
        </div>
        <div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
            Нажмите на карту, чтобы поставить точку <b>{active === 'from' ? '«Откуда» (A)' : '«Куда» (B)'}</b>
            {' · '}<a onClick={() => setActive(active === 'from' ? 'to' : 'from')}>переключить на {active === 'from' ? '«Куда»' : '«Откуда»'}</a>
          </div>
          <div ref={mapEl} className="neworder-map" />
        </div>
      </div>
    </Modal>
  );
}
