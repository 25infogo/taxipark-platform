// Тарифные зоны: рисование полигона на карте и надбавки (аэропорт, вокзал, межгород).
import { useEffect, useRef, useState } from 'react';
import { api, fmt } from '../api';
import { Card, useAsync, useToast } from '../ui';
import { MapView } from './LiveMap';
import { PanelMap } from '../maps';

export default function Zones() {
  const toast = useToast();
  const { data, reload } = useAsync(() => api<any[]>('/admin/zones'), []);
  const mapRef = useRef<PanelMap | null>(null);
  const drawRef = useRef<{ finish(): [number, number][]; cancel(): void } | null>(null);
  const [f, setF] = useState({ name: '', pickupExtra: 10000, dropoffExtra: 0, multiplier: 1 });

  const show = (list: any[]) => {
    const map = mapRef.current;
    if (!map) return;
    map.clear('z:');
    for (const z of list) map.polygon(`z:${z.id}`, z.polygon, { fill: z.active ? '#ffd40055' : '#99999933', stroke: '#21201f', hint: z.name });
  };

  const startDraw = () => {
    const map = mapRef.current;
    if (!map) return toast.err('Карта не загружена');
    drawRef.current?.cancel();
    drawRef.current = map.draw();
    toast.ok('Кликайте по карте, чтобы поставить вершины; двойной клик — завершить');
  };

  const save = async () => {
    if (!drawRef.current) return toast.err('Нажмите «Нарисовать на карте»');
    const coords = drawRef.current.finish();
    drawRef.current = null;
    if (coords.length < 3) return toast.err('Нарисуйте зону на карте (минимум 3 точки)');
    try {
      await api('/admin/zones', { method: 'POST', body: { ...f, pickupExtra: Number(f.pickupExtra), dropoffExtra: Number(f.dropoffExtra),
        multiplier: Number(f.multiplier), polygon: coords } });
      toast.ok('Зона сохранена'); reload();
    } catch (e) { toast.err(e); }
  };

  const toggle = async (z: any) => { await api(`/admin/zones/${z.id}`, { method: 'PATCH', body: { active: !z.active } }); reload(); };
  const del = async (z: any) => { if (confirm(`Удалить зону «${z.name}»?`)) { await api(`/admin/zones/${z.id}`, { method: 'DELETE' }); reload(); } };
  useEffect(() => { if (data) show(data); }, [data]);

  return (
    <div className="grid-map">
      {toast.node}
      <Card title="Карта зон">
        <MapView height={600} onReady={(m) => { mapRef.current = m; if (data) show(data); }} />
      </Card>
      <Card title="Новая зона">
        <div className="form">
          <label>Название<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Аэропорт Бухара" /></label>
          <label>Надбавка за подачу в зоне, сум<input type="number" value={f.pickupExtra} onChange={(e) => setF({ ...f, pickupExtra: +e.target.value })} /></label>
          <label>Надбавка за поездку в зону, сум<input type="number" value={f.dropoffExtra} onChange={(e) => setF({ ...f, dropoffExtra: +e.target.value })} /></label>
          <label>Множитель цены (межгород)<input type="number" step="0.1" value={f.multiplier} onChange={(e) => setF({ ...f, multiplier: +e.target.value })} /></label>
          <button className="secondary" onClick={startDraw}>Нарисовать на карте</button>
          <button disabled={!f.name} onClick={save}>Сохранить зону</button>
        </div>
        <h4>Зоны</h4>
        {(data ?? []).map((z) => (
          <div key={z.id} className="list-row">
            <b className={z.active ? '' : 'muted'}>{z.name}</b>
            <div className="muted">подача +{fmt.sum(z.pickupExtra)} · высадка +{fmt.sum(z.dropoffExtra)} · ×{z.multiplier}</div>
            <div className="actions" style={{ marginTop: 4 }}>
              <button className="ghost" onClick={() => toggle(z)}>{z.active ? 'Выключить' : 'Включить'}</button>
              <button className="ghost" onClick={() => del(z)}>Удалить</button>
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
}
