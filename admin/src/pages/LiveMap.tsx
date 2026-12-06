// Живая карта: водители (свободные/занятые) и заказы в поиске. Яндекс или Google — по настройке «Карты».
import { useEffect, useRef, useState } from 'react';
import { api, realtime, CLASS_LABEL } from '../api';
import { Card } from '../ui';
import { createMap, LL, PanelMap } from '../maps';

type DriverPos = { driverId: string; lat: number; lng: number; busy: boolean; order: string | null; classes: string[]; heading: number };

/** Карта панели: Яндекс или Google по настройке «Карты». onReady получает единый интерфейс PanelMap. */
export function MapView({ center = null, zoom = 13, onReady, height = 520 }:
  { center?: LL | null; zoom?: number; onReady: (map: PanelMap) => void; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'nokey' | 'error'>('loading');
  const [err, setErr] = useState('');
  useEffect(() => {
    let map: PanelMap | null = null, alive = true;
    createMap(ref.current!, center, zoom)
      .then((m) => { if (!alive) return m?.destroy(); if (!m) return setState('nokey'); map = m; setState('ready'); onReady(m); })
      .catch((e) => { console.error('Карта не загрузилась:', e); if (alive) { setErr(String(e?.message ?? e)); setState('error'); } });
    return () => { alive = false; map?.destroy(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div style={{ position: 'relative', height }}>
      <div ref={ref} style={{ height, borderRadius: 12, overflow: 'hidden' }} />
      {state !== 'ready' && <div className="map-placeholder" style={{ height, position: 'absolute', inset: 0 }}>
        {state === 'loading' ? 'Загрузка карты…' : state === 'nokey' ? 'Укажите ключ карты в разделе «Карты»' : (
          <span>
            Карта не загрузилась{err ? `: ${err}` : ''}.{' '}
            <button className="secondary" onClick={() => location.reload()}>Обновить страницу</button>
          </span>
        )}
      </div>}
    </div>
  );
}

export default function LiveMap() {
  const [drivers, setDrivers] = useState<Record<string, DriverPos>>({});
  const [searching, setSearching] = useState<any[]>([]);
  const mapRef = useRef<PanelMap | null>(null);
  const shown = useRef<Set<string>>(new Set());

  // начальная загрузка + подписка на realtime
  useEffect(() => {
    api<DriverPos[]>('/admin/drivers/online').then((list) => setDrivers(Object.fromEntries(list.map((d) => [d.driverId, d]))));
    const loadOrders = () => api('/admin/orders', { query: { status: 'SEARCHING,NO_DRIVERS', limit: 100 } }).then(setSearching);
    loadOrders();
    const s = realtime();
    const onLoc = (d: any) => setDrivers((prev) => ({ ...prev, [d.driverId]: { ...(prev[d.driverId] ?? { classes: [], busy: false }), ...d, busy: !!d.orderId } }));
    const onStatus = (d: any) => { if (!d.online) setDrivers((prev) => { const n = { ...prev }; delete n[d.driverId]; return n; }); };
    const onOrder = () => loadOrders();
    s.on('driver:location', onLoc); s.on('driver:status', onStatus); s.on('order:update', onOrder);
    const t = setInterval(loadOrders, 15000);
    return () => { s.off('driver:location', onLoc); s.off('driver:status', onStatus); s.off('order:update', onOrder); clearInterval(t); };
  }, []);

  // синхронизация меток водителей
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const d of Object.values(drivers)) map.marker(`d:${d.driverId}`, [d.lat, d.lng], d.busy ? 'busy' : (d as any).breakSince ? 'pause' : 'free', d.busy ? 'На заказе' : (d as any).breakSince ? 'Перерыв' : 'Свободен');
    for (const id of [...shown.current]) if (!drivers[id]) map.remove(`d:${id}`);
    shown.current = new Set(Object.keys(drivers));
  }, [drivers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.clear('o:');
    for (const o of searching) map.marker(`o:${o.id}`, [o.fromLat ?? 0, o.fromLng ?? 0], o.status === 'NO_DRIVERS' ? 'nodrivers' : 'search', `№${o.number} ${o.fromAddress}`);
  }, [searching]);

  const list = Object.values(drivers);
  return (
    <div className="grid-map">
      <Card title={`Карта · на линии ${list.length}, свободно ${list.filter((d) => !d.busy).length}`}>
        <MapView height={640} onReady={(m) => { mapRef.current = m; setDrivers((d) => ({ ...d })); setSearching((s) => [...s]); }} />
      </Card>
      <Card title={`Ожидают машину: ${searching.length}`}>
        <div className="list">
          {searching.map((o) => (
            <div key={o.id} className="list-row">
              <b>№{o.number}</b> {o.fromAddress}
              <div className="muted">{o.tariff} · {o.clientPhone} · {o.status === 'NO_DRIVERS' ? 'нет машин' : 'поиск'}</div>
            </div>
          ))}
          {!searching.length && <div className="muted">Нет заказов в поиске</div>}
        </div>
        <h4 style={{ marginTop: 16 }}>Свободные водители</h4>
        <div className="list">
          {list.filter((d) => !d.busy).map((d) => (
            <div key={d.driverId} className="list-row muted">{d.driverId.slice(0, 8)} · {d.classes.map((c) => CLASS_LABEL[c]).join(', ')}</div>
          ))}
        </div>
      </Card>
    </div>
  );
}
