// Приложения: публикация APK, ссылка и QR для водителей, отправка в Telegram, принудительное обновление.
// Система: проверки безопасности, аудит зависимостей, обновление сервера одной кнопкой.
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, auth, fmt, realtime } from '../api';
import { Card, Stat, useAsync, useToast } from '../ui';

const APP_NAMES: Record<string, string> = { client: 'Клиент', driver: 'Водитель', route: 'Маршрут', operator: 'Оператор', gateway: 'SMS-шлюз' };

/** Сборки из ветки apk-builds на GitHub: сервер забирает их сам раз в час или по кнопке. */
function GithubCard({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const { data: st, reload } = useAsync(() => api('/admin/apps/github'), []);
  const [busy, setBusy] = useState(false);
  const sync = async () => {
    setBusy(true);
    try {
      const r = await api('/admin/apps/github/sync', { method: 'POST' });
      if (r.error) toast.err(r.error);
      else toast.ok(r.published.length ? `Опубликовано: ${r.published.map((a: string) => APP_NAMES[a] ?? a).join(', ')} (версия ${r.version})` : 'Новых сборок нет — на сервере последние версии');
      reload(); onDone();
    } catch (e) { toast.err(e); } finally { setBusy(false); }
  };
  const last = st?.last;
  return (
    <Card title="Сборки с GitHub">
      {toast.node}
      {!st?.configured ? (
        <p className="muted">
          Чтобы сервер сам забирал новые приложения после сборки «Mobile release», впишите в <code>backend/.env</code> строку
          <code> GITHUB_TOKEN=…</code> (GitHub → Settings → Developer settings → Fine-grained tokens → репозиторий taxipark-platform →
          Contents: Read-only) и перезапустите сервер.
        </p>
      ) : (
        <>
          <p>Репозиторий <b>{st.repo}</b>, ветка <b>{st.branch}</b>. Проверка новых сборок — раз в час.</p>
          {last && (
            <p className={last.error ? 'neg' : 'muted'}>
              Последняя проверка {fmt.dt(last.at)}{last.version ? ` · сборка ${last.build}, версия ${last.version}` : ''}
              {last.published?.length ? ` · опубликовано: ${last.published.map((a: string) => APP_NAMES[a] ?? a).join(', ')}` : ''}
              {last.error ? ` · ошибка: ${last.error}` : ''}
            </p>
          )}
          <button disabled={busy} onClick={sync}>{busy ? 'Загрузка… (большие APK — до пары минут)' : 'Получить новые сборки сейчас'}</button>
        </>
      )}
    </Card>
  );
}

export function Apps() {
  const toast = useToast();
  const { data: rel, reload } = useAsync(() => api<any[]>('/admin/apps/releases'), []);
  const { data: ad, reload: reloadAd } = useAsync(() => api('/admin/apps/adoption'), []);
  const [qr, setQr] = useState('');
  const [f, setF] = useState<any>({ app: 'driver', platform: 'android', version: '', build: '', minBuild: '', changelog: '', storeUrl: '', sendToTelegram: true });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (ad?.downloadPage) QRCode.toDataURL(ad.downloadPage, { width: 220, margin: 1 }).then(setQr); }, [ad]);

  const publish = async () => {
    setBusy(true);
    try {
      const form = new FormData();
      for (const [k, v] of Object.entries(f)) if (v !== '' && v !== null) form.append(k, String(v));
      if (file) form.append('file', file);
      const r = await fetch('/api/admin/apps/releases', { method: 'POST', headers: { Authorization: `Bearer ${auth.token}` }, body: form });
      const j = await r.json();
      if (!r.ok) throw new Error(Array.isArray(j.message) ? j.message.join('; ') : j.message);
      toast.ok(`Версия ${j.version} опубликована — приложения получили уведомление`); setFile(null); reload(); reloadAd();
    } catch (e) { toast.err(e); } finally { setBusy(false); }
  };
  const tg = async (id: string) => { try { await api(`/admin/apps/releases/${id}/telegram`, { method: 'POST' }); toast.ok('Отправлено в Telegram-группу'); reload(); } catch (e) { toast.err(e); } };
  const force = async (r: any) => {
    if (!confirm(`Сделать версию ${r.version} обязательной? Старые сборки не смогут работать без обновления.`)) return;
    try { await api(`/admin/apps/releases/${r.id}`, { method: 'PATCH', body: { minBuild: r.build } }); toast.ok('Обновление стало обязательным'); reload(); } catch (e) { toast.err(e); }
  };
  const stat = (x: any, label: string) => x?.latest
    ? <Stat label={label} value={`${x.latest.version} (${x.latest.build})`} hint={`обновились ${x.current} из ${x.total} · обязаны обновиться ${x.forced}`} />
    : <Stat label={label} value="—" hint="версия не опубликована" />;

  return (
    <>
      {toast.node}
      <div className="stats">
        {stat(ad?.driver?.android, 'Водитель · Android')}{stat(ad?.driver?.ios, 'Водитель · iPhone')}
        {stat(ad?.client?.android, 'Клиент · Android')}{stat(ad?.client?.ios, 'Клиент · iPhone')}
      </div>
      <div className="two">
        <Card title="Раздать приложения">
          <p>Страница скачивания: <a href={ad?.downloadPage} target="_blank" rel="noreferrer"><b>{ad?.downloadPage}</b></a></p>
          <div className="actions">
            <button className="secondary" onClick={() => { navigator.clipboard.writeText(ad?.downloadPage ?? ''); toast.ok('Ссылка скопирована'); }}>Копировать ссылку</button>
            <a className="btn-link" href={qr} download="taxipark-qr.png">Скачать QR</a>
          </div>
          {qr && <img src={qr} alt="QR" style={{ marginTop: 12, borderRadius: 12 }} />}
          <p className="muted">На странице приложения разделены по категориям: пассажирам, водителям, сотрудникам парка (оператор, SMS-шлюз). QR можно распечатать в офисе парка. Android: при установке APK водитель разрешает «Установку из этого источника». Дальше приложение обновляется само по кнопке «Обновить».</p>
        </Card>
        <Card title="Опубликовать новую версию">
          <div className="form">
            <div className="actions" style={{ marginTop: 0 }}>
              <select value={f.app} onChange={(e) => setF({ ...f, app: e.target.value })}><option value="driver">Водитель</option><option value="route">Маршрут (межгород и линии)</option><option value="client">Клиент</option><option value="operator">Оператор</option><option value="gateway">SMS-шлюз</option></select>
              <select value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}><option value="android">Android (APK)</option><option value="ios">iPhone</option></select>
            </div>
            <div className="actions" style={{ marginTop: 0 }}>
              <input placeholder="Версия 1.2.0" value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} />
              <input placeholder="Сборка (build)" type="number" value={f.build} onChange={(e) => setF({ ...f, build: e.target.value })} />
              <input placeholder="Мин. сборка" type="number" value={f.minBuild} onChange={(e) => setF({ ...f, minBuild: e.target.value })} title="Ниже — обязательное обновление" />
            </div>
            {f.platform === 'android'
              ? <label>APK-файл<input type="file" accept=".apk" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
              : <label>Ссылка App Store / TestFlight<input value={f.storeUrl} onChange={(e) => setF({ ...f, storeUrl: e.target.value })} /></label>}
            <label>Что нового<textarea rows={3} value={f.changelog} onChange={(e) => setF({ ...f, changelog: e.target.value })} /></label>
            <label className="row"><input type="checkbox" checked={f.sendToTelegram} onChange={(e) => setF({ ...f, sendToTelegram: e.target.checked })} /> Сразу отправить в Telegram-группу</label>
            <button disabled={busy || !f.version || !f.build} onClick={publish}>{busy ? 'Загрузка…' : 'Опубликовать'}</button>
          </div>
        </Card>
      </div>
      <GithubCard onDone={() => { reload(); reloadAd(); }} />
      <Card title="Версии">
        <table>
          <thead><tr><th>Приложение</th><th>Версия</th><th>Мин. сборка</th><th>Размер</th><th>Опубликована</th><th>Telegram</th><th /></tr></thead>
          <tbody>{(rel ?? []).map((r) => (
            <tr key={r.id}>
              <td>{APP_NAMES[r.app] ?? r.app} · {r.platform}</td>
              <td><b>{r.version}</b> ({r.build}){r.changelog && <div className="muted">{r.changelog}</div>}</td>
              <td className={r.minBuild >= r.build ? 'neg' : ''}>{r.minBuild}{r.minBuild >= r.build && ' · обязательная'}</td>
              <td>{r.size ? `${(r.size / 1048576).toFixed(1)} МБ` : '—'}</td>
              <td>{fmt.dt(r.createdAt)}</td>
              <td>{r.telegramSentAt ? fmt.dt(r.telegramSentAt) : '—'}</td>
              <td><div className="actions" style={{ marginTop: 0 }}>
                {r.url && <a className="btn-link" href={r.url}>Скачать</a>}
                {['client', 'driver', 'route'].includes(r.app) && <button className="secondary" onClick={() => tg(r.id)}>В Telegram</button>}
                {r.minBuild < r.build && <button className="danger" onClick={() => force(r)}>Сделать обязательной</button>}
              </div></td>
            </tr>
          ))}</tbody>
        </table>
      </Card>
    </>
  );
}

export function System() {
  const toast = useToast();
  const { data, reload } = useAsync(() => api('/admin/system'), []);
  const [audit, setAudit] = useState<any>(null);
  const [log, setLog] = useState('');
  const [running, setRunning] = useState(false);

  useEffect(() => {
    api('/admin/system/update-log').then((r) => { setLog(r.log); setRunning(r.running); }).catch(() => null);
    const s = realtime();
    const h = (x: any) => { setLog((l) => l + x.line); if (x.done) { setRunning(false); toast.ok(x.code === 0 ? 'Обновление завершено' : 'Обновление завершилось с ошибкой'); setTimeout(() => location.reload(), 4000); } };
    s.on('system:update', h);
    return () => { s.off('system:update', h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = async () => {
    if (!confirm('Обновить сервер? API перезапустится, водители переподключатся автоматически.')) return;
    try { await api('/admin/system/update', { method: 'POST' }); setRunning(true); setLog(''); } catch (e) { toast.err(e); }
  };
  if (!data) return null;
  const bad = data.checks.filter((c: any) => !c.ok);
  return (
    <>
      {toast.node}
      <div className="stats">
        <Stat label="Версия сервера" value={`${data.version}${data.commit ? ` · ${data.commit}` : ''}`} hint={`Node ${data.node}`} />
        <Stat label="Работает без перезапуска" value={`${Math.floor(data.uptimeSec / 3600)} ч ${Math.floor((data.uptimeSec % 3600) / 60)} мин`} />
        <Stat label="Безопасность" value={bad.length ? `${bad.length} замечаний` : 'в порядке'}
          hint={`${bad.filter((c: any) => c.level === 'critical').length} критичных`} />
      </div>
      <div className="two">
        <Card title="Проверки безопасности" actions={<button className="ghost" onClick={reload}>Проверить снова</button>}>
          <table className="compact"><tbody>{data.checks.map((c: any) => (
            <tr key={c.id}>
              <td className={c.ok ? 'pos' : c.level === 'critical' ? 'neg' : 'warn'}>{c.ok ? 'OK' : c.level === 'critical' ? 'Критично' : 'Внимание'}</td>
              <td>{c.text}{!c.ok && <div className="muted">{c.fix}</div>}</td>
            </tr>
          ))}</tbody></table>
          <div className="actions">
            <button className="secondary" onClick={async () => setAudit(await api('/admin/system/audit', { method: 'POST' }))}>Проверить зависимости на уязвимости</button>
            {audit && <span>{audit.error ?? Object.entries(audit.vulnerabilities).map(([k, v]) => `${k}: ${v}`).join(' · ')}</span>}
          </div>
        </Card>
        <Card title="Обновление системы">
          <p className="muted">Получает последнюю версию кода, ставит зависимости и исправления безопасности, применяет миграции базы данных, пересобирает админку и перезапускает API. Новые версии мобильных приложений публикуются в разделе «Приложения».</p>
          {data.selfUpdate
            ? <button disabled={running} onClick={update}>{running ? 'Обновляется…' : 'Обновить систему'}</button>
            : <p className="warn">Обновление из панели выключено. На сервере, развёрнутом из git, задайте ENABLE_SELF_UPDATE=1.</p>}
          {log && <pre className="log">{log}</pre>}
        </Card>
      </div>
    </>
  );
}
