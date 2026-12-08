// SuperTaxi 001: ценовые зоны (фиксированная цена внутри зоны + доплата за км вне зоны), тариф «Вне ценовых зон»,
// зона обслуживания, проверка покрытия и предпросмотр цены. Надбавки за аэропорт/вокзал — в разделе «Зоны».
import { useEffect, useRef, useState } from 'react';
import { api, auth, fmt, CAR_CLASSES, CLASS_LABEL } from '../api';
import { Card, useAsync, useToast } from '../ui';
import { MapView } from './LiveMap';
import { LL, PanelMap } from '../maps';

type Draw = { finish(): LL[]; cancel(): void };
const FALLBACK = '__none__';

export default function PricingZones() {
  const toast = useToast();
  const isAdmin = auth.role === 'ADMIN';
  const { data: zones, reload: reloadZones } = useAsync(() => api<any[]>('/admin/pricing-zones'), []);
  const { data: svc, reload: reloadSvc } = useAsync(() => api<any[]>('/admin/service-zones'), []);
  const { data: zt, reload: reloadZt } = useAsync(() => api<any[]>('/admin/zone-tariffs'), []);
  const { data: cov, reload: reloadCov } = useAsync(() => api('/admin/pricing-zones/coverage'), []);
  const { data: settings, setData: setSettings } = useAsync(() => api('/admin/settings'), []);
  const mapRef = useRef<PanelMap | null>(null);
  const fitted = useRef(false);
  const drawRef = useRef<{ kind: 'pricing' | 'service'; d: Draw } | null>(null);
  const [nz, setNz] = useState({ nameRu: '', nameUz: '', priority: 10 });
  const [svcName, setSvcName] = useState('');
  const [preview, setPreview] = useState<{ pts: LL[]; carClass: string; res?: any }>({ pts: [], carClass: 'ECONOMY' });
  const previewRef = useRef(preview);
  previewRef.current = preview;

  const reloadAll = () => { reloadZones(); reloadSvc(); reloadZt(); reloadCov(); };
  // данные — через ref: onReady карты вызывается один раз и иначе видел бы данные первого рендера
  const dataRef = useRef({ zones, svc, cov });
  dataRef.current = { zones, svc, cov };
  const show = () => {
    const m = mapRef.current;
    if (!m) return;
    const { zones, svc, cov } = dataRef.current;
    m.clear('pz:'); m.clear('sz:'); m.clear('gap:');
    for (const z of svc ?? []) m.polygon(`sz:${z.id}`, z.polygon, { fill: '#2563eb11', stroke: '#2563eb', hint: `Зона обслуживания: ${z.name}` });
    for (const z of zones ?? []) if (z.active) m.polygon(`pz:${z.id}`, z.polygon, { fill: '#ffd40055', stroke: '#21201f', hint: `${z.nameRu} (приоритет ${z.priority})` });
    for (const [i, p] of (cov?.uncoveredSample ?? []).entries()) m.marker(`gap:${i}`, [p.lat, p.lng], 'nodrivers', 'Вне ценовых зон');
    // один раз показать все зоны целиком
    const all: LL[] = [...(svc ?? []), ...(zones ?? []).filter((z) => z.active)].flatMap((z) => z.polygon);
    if (!fitted.current && all.length) { m.fit(all); fitted.current = true; }
  };
  useEffect(show, [zones, svc, cov]);

  const startDraw = (kind: 'pricing' | 'service') => {
    const m = mapRef.current;
    if (!m) return toast.err('Карта не загружена');
    drawRef.current?.d.cancel();
    drawRef.current = { kind, d: m.draw() };
    toast.ok('Кликайте по карте — вершины зоны; двойной клик — завершить, затем «Сохранить»');
  };
  const finishDraw = (kind: 'pricing' | 'service') => {
    if (drawRef.current?.kind !== kind) { toast.err('Сначала нажмите «Нарисовать»'); return null; }
    const pts = drawRef.current.d.finish();
    drawRef.current = null;
    if (pts.length < 3) { toast.err('Нужно минимум 3 точки'); return null; }
    return pts;
  };
  const savePricingZone = async () => {
    const polygon = finishDraw('pricing');
    if (!polygon) return;
    try { await api('/admin/pricing-zones', { method: 'POST', body: { ...nz, polygon } }); toast.ok('Ценовая зона сохранена'); setNz({ nameRu: '', nameUz: '', priority: 10 }); reloadAll(); }
    catch (e) { toast.err(e); }
  };
  const saveServiceZone = async () => {
    const polygon = finishDraw('service');
    if (!polygon) return;
    try { await api('/admin/service-zones', { method: 'POST', body: { name: svcName, polygon } }); toast.ok('Зона обслуживания сохранена'); setSvcName(''); reloadAll(); }
    catch (e) { toast.err(e); }
  };
  const patchZone = async (z: any, body: any) => { try { await api(`/admin/pricing-zones/${z.id}`, { method: 'PATCH', body }); reloadAll(); } catch (e) { toast.err(e); } };
  const delSvc = async (z: any) => { if (confirm(`Удалить зону обслуживания «${z.name}»?`)) { await api(`/admin/service-zones/${z.id}`, { method: 'DELETE' }); reloadAll(); } };

  const tariffOf = (zoneId: string | null, c: string) => (zt ?? []).find((t) => (t.pricingZoneId ?? FALLBACK) === (zoneId ?? FALLBACK) && t.carClass === c);
  const saveTariff = async (zoneId: string | null, carClass: string, v: { zoneFare: number; outsidePerKm: number; nightCoef: number }) => {
    try { await api('/admin/zone-tariffs', { method: 'POST', body: { pricingZoneId: zoneId, carClass, ...v } }); toast.ok('Тариф сохранён — действует для новых заказов'); reloadZt(); reloadCov(); }
    catch (e) { toast.err(e); }
  };

  const saveSettings = async (patch: any) => {
    try { setSettings(await api('/admin/settings', { method: 'PUT', body: patch })); toast.ok('Сохранено'); } catch (e) { toast.err(e); }
  };

  const onMapReady = (m: PanelMap) => {
    mapRef.current = m; show();
    // предпросмотр: Shift не нужен — точки ставятся, только если включён режим предпросмотра
    m.onClick((p) => {
      const cur = previewRef.current;
      if (cur.pts.length >= 2 || drawRef.current || !(window as any).__pzPreview) return;
      const pts = [...cur.pts, p];
      m.marker(`pv:${pts.length}`, p, pts.length === 1 ? 'A' : 'B');
      setPreview({ ...cur, pts });
      if (pts.length === 2) {
        api('/admin/pricing-zones/preview', { method: 'POST', body: { points: pts.map(([lat, lng]) => ({ lat, lng })), carClass: cur.carClass } })
          .then((res) => { setPreview({ ...cur, pts, res }); m.polyline('pv:line', res.route.line.map((x: any) => [x.lat, x.lng]), '#2563eb'); })
          .catch((e) => toast.err(e));
      }
    });
  };
  const resetPreview = (on: boolean) => {
    (window as any).__pzPreview = on;
    mapRef.current?.clear('pv:');
    setPreview({ pts: [], carClass: previewRef.current.carClass });
  };

  if (!settings) return null;
  const zoneRows: { id: string | null; name: string }[] = [
    ...(zones ?? []).filter((z) => z.active).map((z) => ({ id: z.id, name: z.nameRu })),
    { id: null, name: 'Вне ценовых зон' },
  ];

  return (
    <>
      {toast.node}
      <Card title="Режим цены">
        <div className="actions">
          <div className="tabs">
            <button className={settings.pricingMode === 'METER' ? 'active' : 'ghost'} disabled={!isAdmin} onClick={() => saveSettings({ pricingMode: 'METER' })}>По счётчику (как раньше)</button>
            <button className={settings.pricingMode === 'ZONE' ? 'active' : 'ghost'} disabled={!isAdmin || !cov?.pricingZones}
              onClick={() => confirm('Включить ценовые зоны? Новые заказы будут считаться по ценам зон.') && saveSettings({ pricingMode: 'ZONE' })}>Ценовые зоны</button>
          </div>
          <label>Округление, сум <input type="number" step={100} min={100} value={settings.priceRoundTo} disabled={!isAdmin}
            onChange={(e) => setSettings({ ...settings, priceRoundTo: +e.target.value })} onBlur={() => saveSettings({ priceRoundTo: Number(settings.priceRoundTo) })} style={{ width: 90 }} /></label>
          <label className="check"><input type="checkbox" checked={!!settings.zoneSurge} disabled={!isAdmin} onChange={(e) => saveSettings({ zoneSurge: e.target.checked })} />
            <span>Повышающий коэффициент спроса в ценовых зонах</span></label>
        </div>
        {cov && !cov.ok && (
          <p className="danger-text">
            {cov.uncoveredPercent}% зоны обслуживания не входит ни в одну ценовую зону (красные точки на карте), а для классов
            {' '}{cov.missingFallback.map((c: string) => CLASS_LABEL[c] ?? c).join(', ')} нет тарифа «Вне ценовых зон» — там заказ не создастся.
          </p>
        )}
      </Card>

      <div className="grid-map">
        <Card title="Карта: жёлтые — ценовые зоны, синие — зона обслуживания">
          <MapView height={560} onReady={onMapReady} />
          <div className="actions" style={{ marginTop: 8 }}>
            <b>Предпросмотр цены:</b>
            <select value={preview.carClass} onChange={(e) => setPreview({ ...preview, carClass: e.target.value })}>
              {CAR_CLASSES.map((c) => <option key={c} value={c}>{CLASS_LABEL[c]}</option>)}
            </select>
            <button className="ghost" onClick={() => resetPreview(true)}>Поставить А и Б на карте</button>
            {preview.res && (preview.res.quote
              ? <span><b>{fmt.sum(preview.res.quote.price)}</b> · {preview.res.quote.breakdown.zoneName ?? 'вне ценовых зон'} · вне зоны {preview.res.quote.breakdown.outsideKm} км · {(preview.res.route.distanceM / 1000).toFixed(1)} км всего</span>
              : <span className="danger-text">Нет тарифа для этого класса</span>)}
          </div>
        </Card>

        <Card title="Зоны">
          {isAdmin && (
            <div className="form">
              <h4>Новая ценовая зона</h4>
              <label>Название (RU)<input value={nz.nameRu} onChange={(e) => setNz({ ...nz, nameRu: e.target.value })} placeholder="г. Бухара" /></label>
              <label>Название (UZ)<input value={nz.nameUz} onChange={(e) => setNz({ ...nz, nameUz: e.target.value })} placeholder="Buxoro sh." /></label>
              <label>Приоритет (меньше — важнее при пересечении)<input type="number" value={nz.priority} onChange={(e) => setNz({ ...nz, priority: +e.target.value })} /></label>
              <div className="actions">
                <button className="secondary" onClick={() => startDraw('pricing')}>Нарисовать</button>
                <button disabled={!nz.nameRu || !nz.nameUz} onClick={savePricingZone}>Сохранить</button>
              </div>
              <h4>Зона обслуживания</h4>
              <label>Название<input value={svcName} onChange={(e) => setSvcName(e.target.value)} placeholder="Бухара и Караулбазарский район" /></label>
              <div className="actions">
                <button className="secondary" onClick={() => startDraw('service')}>Нарисовать</button>
                <button disabled={!svcName} onClick={saveServiceZone}>Сохранить</button>
              </div>
            </div>
          )}
          <h4>Ценовые зоны</h4>
          {(zones ?? []).map((z) => (
            <div key={z.id} className="list-row">
              <b className={z.active ? '' : 'muted'}>{z.nameRu}</b> <span className="muted">/ {z.nameUz} · приоритет {z.priority}</span>
              {isAdmin && <div className="actions" style={{ marginTop: 4 }}>
                <button className="ghost" onClick={() => patchZone(z, { active: !z.active })}>{z.active ? 'Выключить' : 'Включить'}</button>
              </div>}
            </div>
          ))}
          <h4>Зона обслуживания</h4>
          {(svc ?? []).length === 0 && <div className="muted">Не задана — заказы принимаются из любой точки</div>}
          {(svc ?? []).map((z) => (
            <div key={z.id} className="list-row"><b>{z.name}</b>{isAdmin && <button className="ghost" onClick={() => delSvc(z)}>Удалить</button>}</div>
          ))}
        </Card>
      </div>

      <SurchargesCard zones={zones ?? []} zt={zt ?? []} isAdmin={isAdmin} />

      <Card title="Тарифы ценовых зон">
        <p className="muted">В зоне — фиксированная цена поездки. «За км вне зоны» — доплата за каждый километр пути за границей зоны.
          В строке «Вне ценовых зон»: цена подачи + цена за каждый км всего маршрута. Ожидание и комиссия — из тарифа класса.<br />В каждой ячейке сверху вниз: цена · за км · ночной коэффициент (23:00–06:00).</p>
        <div style={{ overflowX: 'auto' }}>
        <table className="compact">
          <thead><tr><th>Зона</th>{CAR_CLASSES.map((c) => <th key={c}>{CLASS_LABEL[c]}</th>)}</tr></thead>
          <tbody>
            {zoneRows.map((z) => (
              <tr key={z.id ?? FALLBACK}>
                <td><b>{z.name}</b></td>
                {CAR_CLASSES.map((c) => <td key={c}><TariffCell t={tariffOf(z.id, c)} fallback={z.id === null} disabled={!isAdmin}
                  onSave={(v) => saveTariff(z.id, c, v)} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </Card>
    </>
  );
}

function TariffCell({ t, fallback, disabled, onSave }: { t?: any; fallback: boolean; disabled: boolean; onSave: (v: { zoneFare: number; outsidePerKm: number; nightCoef: number }) => void }) {
  const [v, setV] = useState({ zoneFare: t?.zoneFare ?? '', outsidePerKm: t?.outsidePerKm ?? '', nightCoef: t?.nightCoef ?? 1 });
  useEffect(() => setV({ zoneFare: t?.zoneFare ?? '', outsidePerKm: t?.outsidePerKm ?? '', nightCoef: t?.nightCoef ?? 1 }), [t?.id]);
  const changed = String(v.zoneFare) !== String(t?.zoneFare ?? '') || String(v.outsidePerKm) !== String(t?.outsidePerKm ?? '') || Number(v.nightCoef) !== Number(t?.nightCoef ?? 1);
  return (
    <div style={{ display: 'grid', gap: 4, minWidth: 110 }}>
      <input type="number" placeholder={fallback ? 'подача' : 'цена в зоне'} value={v.zoneFare} disabled={disabled} onChange={(e) => setV({ ...v, zoneFare: e.target.value })} />
      <input type="number" placeholder={fallback ? 'за км' : 'за км вне зоны'} value={v.outsidePerKm} disabled={disabled} onChange={(e) => setV({ ...v, outsidePerKm: e.target.value })} />
      <input type="number" step={0.1} min={1} title="Ночной коэффициент 23:00–06:00" value={v.nightCoef} disabled={disabled} onChange={(e) => setV({ ...v, nightCoef: e.target.value as any })} />
      {changed && !disabled && <button disabled={!v.zoneFare || v.outsidePerKm === ''}
        onClick={() => onSave({ zoneFare: Number(v.zoneFare), outsidePerKm: Number(v.outsidePerKm), nightCoef: Number(v.nightCoef) || 1 })}>Сохранить</button>}
    </div>
  );
}

/** Доплаты к поездке (FR-030–FR-032): сумма каждого вида для тарифов по счётчику и для тарифов зон. Водитель только отмечает. */
function SurchargesCard({ zones, zt, isAdmin }: { zones: any[]; zt: any[]; isAdmin: boolean }) {
  const toast = useToast();
  const { data, reload } = useAsync(() => api('/admin/surcharge-types'), []);
  const { data: classTariffs } = useAsync(() => api<any[]>('/admin/tariffs'), []);
  if (!data || !classTariffs) return null;
  const zoneName = (id: string | null) => (id ? zones.find((z) => z.id === id)?.nameRu ?? 'зона' : 'Вне ценовых зон');
  const save = async (body: any) => {
    try { await api('/admin/surcharge-amounts', { method: 'POST', body }); toast.ok('Сумма доплаты сохранена'); reload(); } catch (e) { toast.err(e); }
  };
  const Amount = ({ value, onSave }: { value: number | undefined; onSave: (v: number | null) => void }) => {
    const [v, setV] = useState(value ?? '');
    return <input type="number" min={0} step={500} placeholder="нет" value={v} disabled={!isAdmin} style={{ width: 100 }}
      onChange={(e) => setV(e.target.value)} onBlur={() => String(v) !== String(value ?? '') && onSave(v === '' ? null : Number(v))} />;
  };
  return (
    <Card title="Доплаты к поездке (багаж и др.)">
      {toast.node}
      <p className="muted">Водитель отмечает доплату кнопкой в приложении — сумма берётся только отсюда. Пусто — доплата для тарифа не действует.</p>
      {data.types.filter((t: any) => t.active).map((t: any) => (
        <div key={t.id} style={{ marginBottom: 12 }}>
          <h4 style={{ margin: '6px 0' }}>{t.nameRu} / {t.nameUz}</h4>
          <div className="actions" style={{ marginTop: 0 }}>
            <span className="muted">По счётчику:</span>
            {classTariffs.filter((c) => c.active).map((c) => (
              <label key={c.id} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>{CLASS_LABEL[c.carClass] ?? c.name}
                <Amount value={data.meter.find((m: any) => m.tariffId === c.id && m.surchargeTypeId === t.id)?.amount}
                  onSave={(amount) => save({ tariffId: c.id, surchargeTypeId: t.id, amount })} /></label>
            ))}
          </div>
          {zt.length > 0 && <div className="actions">
            <span className="muted">Ценовые зоны:</span>
            {zt.map((z) => (
              <label key={z.id} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>{zoneName(z.pricingZoneId)} · {CLASS_LABEL[z.carClass]}
                <Amount value={data.zone.find((m: any) => m.zoneTariffId === z.id && m.surchargeTypeId === t.id)?.amount}
                  onSave={(amount) => save({ zoneTariffId: z.id, surchargeTypeId: t.id, amount })} /></label>
            ))}
          </div>}
        </div>
      ))}
    </Card>
  );
}
