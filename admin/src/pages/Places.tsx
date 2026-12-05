// SuperTaxi 001: справочник мест — ориентиры, которые плохо ищутся в OpenStreetMap
// («Колхозный базар», «Центральная больница», махалли). В поиске адресов приложений они идут первыми.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Card, useAsync, useToast } from '../ui';
import { MapView } from './LiveMap';
import { PanelMap } from '../maps';

const KINDS: Record<string, string> = {
  market: 'Базар, рынок', hospital: 'Больница', school: 'Школа, вуз', transport: 'Вокзал, автостанция',
  mahalla: 'Махалля', shop: 'Магазин, ТЦ', other: 'Другое',
};
const EMPTY = { nameRu: '', nameUz: '', aliases: '', kind: 'other' };

export default function Places() {
  const toast = useToast();
  const [q, setQ] = useState('');
  const { data, reload } = useAsync(() => api<any[]>('/admin/places', { query: { q: q || undefined } }), [q]);
  const mapRef = useRef<PanelMap | null>(null);
  const [f, setF] = useState(EMPTY);
  const [point, setPoint] = useState<[number, number] | null>(null);

  const show = (list: any[]) => {
    const map = mapRef.current;
    if (!map) return;
    map.clear('p:');
    for (const p of list) map.marker(`p:${p.id}`, [p.lat, p.lng], p.active ? 'stop' : 'nodrivers', `${p.nameRu} / ${p.nameUz}`);
  };
  useEffect(() => { if (data) show(data); }, [data]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (point) map.marker('new', point, 'A', 'Новое место'); else map.remove('new');
  }, [point]);

  const save = async () => {
    if (!point) return toast.err('Кликните по карте, чтобы поставить точку');
    try {
      await api('/admin/places', { method: 'POST', body: {
        nameRu: f.nameRu.trim(), nameUz: f.nameUz.trim(), kind: f.kind, lat: point[0], lng: point[1],
        aliases: f.aliases.split(',').map((a) => a.trim()).filter(Boolean),
      } });
      toast.ok('Место добавлено — уже ищется в приложениях'); setF(EMPTY); setPoint(null); reload();
    } catch (e) { toast.err(e); }
  };
  const toggle = async (p: any) => { await api(`/admin/places/${p.id}`, { method: 'PUT', body: { active: !p.active } }); reload(); };
  const del = async (p: any) => { if (confirm(`Удалить «${p.nameRu}»?`)) { await api(`/admin/places/${p.id}`, { method: 'DELETE' }); reload(); } };

  return (
    <div className="grid-map">
      {toast.node}
      <Card title="Места на карте">
        <MapView height={600} onReady={(m) => {
          mapRef.current = m;
          m.onClick((p) => setPoint(p));
          if (data) show(data);
        }} />
      </Card>
      <Card title="Новое место">
        <div className="form">
          <label>Название (русский)<input value={f.nameRu} onChange={(e) => setF({ ...f, nameRu: e.target.value })} placeholder="Колхозный базар" /></label>
          <label>Название (o‘zbekcha)<input value={f.nameUz} onChange={(e) => setF({ ...f, nameUz: e.target.value })} placeholder="Kolxoz bozori" /></label>
          <label>Как ещё называют (через запятую)<input value={f.aliases} onChange={(e) => setF({ ...f, aliases: e.target.value })} placeholder="Центральный рынок, Markaziy bozor" /></label>
          <label>Тип<select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></label>
          <div className="muted">{point ? `Точка: ${point[0].toFixed(5)}, ${point[1].toFixed(5)}` : 'Кликните по карте, чтобы поставить точку'}</div>
          <button disabled={!f.nameRu || !f.nameUz || !point} onClick={save}>Добавить</button>
        </div>
        <h4>Справочник</h4>
        <input placeholder="Поиск" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
        {(data ?? []).map((p) => (
          <div key={p.id} className="list-row">
            <b className={p.active ? '' : 'muted'}>{p.nameRu}</b> <span className="muted">/ {p.nameUz}</span>
            <div className="muted">{KINDS[p.kind] ?? ''}{p.aliases?.length ? ` · ${p.aliases.join(', ')}` : ''}</div>
            <div className="actions" style={{ marginTop: 4 }}>
              <button className="ghost" onClick={() => mapRef.current?.center([p.lat, p.lng], 16)}>Показать</button>
              <button className="ghost" onClick={() => toggle(p)}>{p.active ? 'Выключить' : 'Включить'}</button>
              <button className="ghost" onClick={() => del(p)}>Удалить</button>
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
}
