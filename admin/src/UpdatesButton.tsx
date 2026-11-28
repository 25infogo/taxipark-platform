// Постоянная кнопка «Обновления» в шапке панели: видна на любой странице.
// Счётчик — сколько пунктов требуют внимания: новая версия системы, критичные замечания безопасности,
// уязвимости зависимостей, приложения водителей/клиентов на старых версиях.
import { useEffect, useState } from 'react';
import { api, auth, fmt, realtime } from './api';
import { Modal, useToast } from './ui';

export default function UpdatesButton({ go }: { go: (page: string) => void }) {
  const [sum, setSum] = useState<any>(null);
  const [apps, setApps] = useState<any>(null);
  const [open, setOpen] = useState(false);
  const isAdmin = auth.role === 'ADMIN';

  const load = (force = false) => {
    if (!isAdmin) return Promise.resolve();
    return Promise.all([
      api<any>('/admin/system/updates', { query: force ? { force: 1 } : {} }).then(setSum),
      api<any>('/admin/apps/adoption').then(setApps),
    ]).catch(() => null);
  };
  useEffect(() => {
    load();
    const t = setInterval(() => load(), 10 * 60_000);
    const s = realtime();
    const h = () => load();
    s.on('system:updates', h); s.on('app:update', h);
    return () => { clearInterval(t); s.off('system:updates', h); s.off('app:update', h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!isAdmin) return null;

  // приложения: пользователи на старых сборках (по последней опубликованной версии)
  const appRows: { label: string; old: number; total: number; latest: string }[] = [];
  for (const [app, label] of [['driver', 'Водители'], ['client', 'Клиенты']] as const)
    for (const pl of ['android', 'ios'])
      if (apps?.[app]?.[pl]?.latest) {
        const x = apps[app][pl];
        appRows.push({ label: `${label} · ${pl === 'ios' ? 'iOS' : 'Android'}`, old: x.total - x.current, total: x.total, latest: x.latest.version });
      }
  const oldApps = appRows.reduce((a, r) => a + r.old, 0);
  const count = (sum?.count ?? 0) + (oldApps > 0 ? 1 : 0);

  return (
    <>
      <button className={`updates-btn ${count ? 'has' : ''}`} onClick={() => { setOpen(true); load(true); }} title="Обновления системы, безопасности и приложений">
        ⟳ Обновления{count > 0 && <span className="nav-count">{count}</span>}
      </button>
      {open && <UpdatesModal sum={sum} appRows={appRows} onClose={() => setOpen(false)} reload={() => load(true)} go={(p) => { setOpen(false); go(p); }} />}
    </>
  );
}

function UpdatesModal({ sum, appRows, onClose, reload, go }: { sum: any; appRows: any[]; onClose: () => void; reload: () => Promise<any>; go: (p: string) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const [log, setLog] = useState('');
  useEffect(() => {
    const s = realtime();
    const h = (x: any) => { setLog((l) => (l + x.line).slice(-6000)); if (x.done) { setBusy(''); reload(); } };
    s.on('system:update', h);
    return () => { s.off('system:update', h); };
  }, [reload]);

  const update = async () => {
    if (!confirm('Обновить систему до последней версии? Сервер перезапустится, панель переподключится сама (около минуты).')) return;
    setBusy('update'); setLog('');
    try { await api('/admin/system/update', { method: 'POST' }); } catch (e) { toast.err(e); setBusy(''); }
  };
  const audit = async () => {
    setBusy('audit');
    try { await api('/admin/system/audit', { method: 'POST' }); await reload(); toast.ok('Проверка зависимостей завершена'); } catch (e) { toast.err(e); } finally { setBusy(''); }
  };
  const v = sum?.security?.vulnerabilities;
  const g = sum?.git;

  return (
    <Modal title="Обновления" onClose={onClose}>
      {toast.node}
      {!sum ? <div className="muted">Проверяем…</div> : (
        <div className="updates">
          <section>
            <h4>Система</h4>
            <div>Версия {sum.version}{sum.commit ? ` · ${sum.commit}` : ''} · проверено {fmt.dt(sum.checkedAt)}</div>
            {!g?.available && <div className="muted">Сервер развёрнут не из git — обновление выкладкой новой версии (README, «Обновление»).</div>}
            {g?.available && g.behind > 0 && (
              <>
                <div className="neg"><b>Доступно изменений: {g.behind}</b></div>
                <ul className="muted">{g.changes.map((c: string) => <li key={c}>{c.replace('·', ' — ')}</li>)}</ul>
              </>
            )}
            {g?.available && !g.behind && <div className="pos">Установлена последняя версия{g.fetchError ? ` (${g.fetchError})` : ''}</div>}
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button disabled={!!busy || !sum.selfUpdate || (g?.available && !g.behind)} onClick={update}>
                {busy === 'update' ? 'Обновляется…' : 'Обновить систему'}</button>
              <button className="ghost" disabled={!!busy} onClick={() => reload()}>Проверить снова</button>
            </div>
            {!sum.selfUpdate && <div className="muted" style={{ fontSize: 12 }}>Обновление из панели выключено: задайте ENABLE_SELF_UPDATE=1 на сервере.</div>}
            {log && <pre className="log">{log}</pre>}
          </section>

          <section>
            <h4>Безопасность</h4>
            {sum.security.critical.length === 0
              ? <div className="pos">Критичных замечаний нет</div>
              : sum.security.critical.map((c: any) => <div key={c.id} className="neg">✗ {c.text}<div className="muted">{c.fix}</div></div>)}
            <div style={{ marginTop: 6 }}>
              Уязвимости зависимостей: {v
                ? <b className={sum.security.serious ? 'neg' : 'pos'}>критичных {v.critical ?? 0}, высоких {v.high ?? 0}, средних {v.moderate ?? 0}</b>
                : <span className="muted">ещё не проверялись</span>}
              {sum.security.auditAt && <span className="muted"> · {fmt.dt(sum.security.auditAt)}</span>}
            </div>
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button className="secondary" disabled={!!busy} onClick={audit}>{busy === 'audit' ? 'Проверяем…' : 'Проверить уязвимости'}</button>
              <button className="ghost" onClick={() => go('system')}>Все проверки</button>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>Уязвимости устраняются обновлением системы. Проверка также выполняется автоматически каждую ночь.</div>
          </section>

          <section>
            <h4>Приложения</h4>
            {appRows.length === 0 && <div className="muted">Версии приложений ещё не публиковались.</div>}
            {appRows.map((r) => (
              <div key={r.label}>{r.label}: последняя {r.latest} · {r.old > 0
                ? <span className="neg">на старой версии {r.old} из {r.total}</span> : <span className="pos">все обновились</span>}</div>
            ))}
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button className="secondary" onClick={() => go('apps')}>Опубликовать новую версию</button>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>У водителей и клиентов кнопка обновления всегда есть в меню, а при новой версии — на главном экране.</div>
          </section>
        </div>
      )}
    </Modal>
  );
}
