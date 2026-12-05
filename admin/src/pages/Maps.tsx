// Карты: переключатель Яндекс ↔ Google, ключи, проверка, расход запросов Google за месяц.
import { useEffect, useState } from 'react';
import { api, auth } from '../api';
import { Card, Stat, useAsync, useToast } from '../ui';

const usd = (n: number) => `$${n.toFixed(2)}`;

export default function Maps() {
  const toast = useToast();
  const isAdmin = auth.role === 'ADMIN';
  const { data, reload } = useAsync(() => api<any>('/admin/maps'), []);
  const [f, setF] = useState<any>({});
  const [serverKey, setServerKey] = useState('');
  const [test, setTest] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setF({ yandexJsKey: data.yandexJsKey, googleJsKey: data.googleJsKey, googleTraffic: data.googleTraffic, googleMonthlyCap: data.googleMonthlyCap });
  }, [data]);
  if (!data) return null;

  const save = async (body: any, msg = 'Сохранено') => {
    setBusy(true);
    try {
      await api('/admin/maps', { method: 'PUT', body });
      setServerKey(''); reload(); toast.ok(msg);
      if (body.provider || body.yandexJsKey !== undefined || body.googleJsKey !== undefined)
        toast.ok(`${msg}. Обновите страницу (F5), чтобы карта панели переключилась`);
    } catch (e) { toast.err(e); } finally { setBusy(false); }
  };
  const runTest = async () => {
    setBusy(true); setTest(null);
    try {
      if (serverKey) await api('/admin/maps', { method: 'PUT', body: { googleServerKey: serverKey } });
      setServerKey(''); reload();
      setTest(await api('/admin/maps/test', { method: 'POST' }));
    } catch (e) { toast.err(e); } finally { setBusy(false); }
  };
  const switchTo = (provider: 'yandex' | 'google' | 'osm') => {
    const msg = provider === 'google'
      ? 'Переключить на Google Maps?\n\nАдмин-панель переключится сразу (после F5). Приложения переключатся при следующем запуске — в их сборке должен быть ключ Google Maps SDK (Android/iOS).'
      : provider === 'osm'
        ? 'Вернуться на свои карты OpenStreetMap?\n\nБесплатно, без ключей и без платы за запросы: плитки, поиск адресов и маршруты — на вашем сервере. Приложения переключатся при следующем запуске.'
        : 'Переключить на Яндекс Карты?\n\nПлатный сервис: нужен ключ и коммерческая лицензия. Свои карты OpenStreetMap можно вернуть здесь же в любой момент. Приложения переключатся при следующем запуске.';
    const names = { yandex: 'Яндекс Карты', google: 'карты Google', osm: 'карты OpenStreetMap' };
    if (confirm(msg)) save({ provider }, `Включены ${names[provider]}`);
  };

  const u = data.usage;
  return (
    <>
      {toast.node}
      <div className="stats">
        <Stat label="Сейчас используются" value={({ google: 'Google Maps', osm: 'OpenStreetMap', yandex: 'Яндекс Карты' } as any)[data.provider] ?? 'Яндекс Карты'} hint="админ-панель и приложения" />
        <Stat label={`Запросы Google за ${u.month}`} value={u.total.toLocaleString('ru-RU')} hint={`предел ${data.googleMonthlyCap.toLocaleString('ru-RU')}`} />
        <Stat label="Оценка счёта Google за месяц" value={usd(u.cost)} hint="сверх бесплатных лимитов каждого SKU" />
      </div>

      <Card title="Какие карты использовать">
        <div className="provider-switch">
          {(['osm', 'yandex', 'google'] as const).map((p) => (
            <button key={p} disabled={!isAdmin || busy} className={data.provider === p ? 'active' : 'ghost'} onClick={() => data.provider !== p && switchTo(p)}>
              <b>{({ yandex: 'Яндекс Карты', google: 'Google Maps', osm: 'OpenStreetMap — свои карты' })[p]}</b>
              <span>{({
                yandex: 'Лучшие адреса и пробки в Узбекистане. Для рабочего такси нужна коммерческая лицензия.',
                google: 'Карта в приложениях бесплатна, маршруты и поиск адресов — по факту, с бесплатным лимитом.',
                osm: 'По умолчанию. Бесплатно: плитки, адреса и маршруты на вашем сервере, без ключей и платы за запросы. Без пробок.',
              })[p]}</span>
              {data.provider === p && <em>включено</em>}
            </button>
          ))}
        </div>
        <p className="muted" style={{ fontSize: 13 }}>
          Переключение действует сразу для новых сеансов: админ-панель — после обновления страницы, приложения — при следующем запуске.
          Заказы, зоны и история не зависят от провайдера карт.
        </p>
      </Card>

      <div className="two">
        <Card title="Яндекс">
          <div className="form">
            <label>Ключ «JavaScript API и HTTP Геокодер» (для панели)
              <input value={f.yandexJsKey ?? ''} onChange={(e) => setF({ ...f, yandexJsKey: e.target.value.trim() })}
                placeholder={data.yandexEnvKey ? 'используется ключ из .env (YANDEX_JS_KEY)' : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'} />
            </label>
            <p className="muted" style={{ fontSize: 13, margin: 0 }}>Ключ MapKit для приложений вшивается при сборке (MainApplication.kt / AppDelegate.swift).</p>
            <button disabled={!isAdmin || busy} onClick={() => save({ yandexJsKey: f.yandexJsKey })}>Сохранить</button>
          </div>
        </Card>

        <Card title="Google">
          <div className="form">
            <label>Браузерный ключ Maps JavaScript API (для панели)
              <input value={f.googleJsKey ?? ''} onChange={(e) => setF({ ...f, googleJsKey: e.target.value.trim() })} placeholder="AIza…" />
            </label>
            <label>Серверный ключ (Routes, Places, Geocoding) {data.googleServerKey && <span className="lic lic-ok">задан: {data.googleServerKey}</span>}
              <input type="password" value={serverKey} onChange={(e) => setServerKey(e.target.value.trim())}
                placeholder={data.googleServerKey ? 'оставьте пустым, чтобы не менять' : 'AIza…'} autoComplete="off" />
            </label>
            <label className="check"><input type="checkbox" checked={!!f.googleTraffic} onChange={(e) => setF({ ...f, googleTraffic: e.target.checked })} />
              <span>Маршруты с учётом пробок <span className="muted">(SKU Pro: 5 000 бесплатно, затем $10 за 1000 вместо $5)</span></span></label>
            <label>Предел платных запросов Google в месяц (0 — без предела)
              <input type="number" min={0} value={f.googleMonthlyCap ?? 0} onChange={(e) => setF({ ...f, googleMonthlyCap: Number(e.target.value) })} />
            </label>
            <div className="row" style={{ gap: 8 }}>
              <button disabled={!isAdmin || busy} onClick={() => save({ googleJsKey: f.googleJsKey, googleTraffic: f.googleTraffic, googleMonthlyCap: f.googleMonthlyCap,
                ...(serverKey ? { googleServerKey: serverKey } : {}) })}>Сохранить</button>
              <button className="secondary" disabled={!isAdmin || busy || (!serverKey && !data.googleServerKey)} onClick={runTest}>Проверить ключи</button>
              {data.googleServerKey && <button className="ghost" disabled={!isAdmin || busy || data.provider === 'google'}
                onClick={() => confirm('Удалить серверный ключ Google?') && save({ googleServerKey: '' }, 'Серверный ключ удалён')}>Удалить ключ</button>}
            </div>
            {test && (
              <div className={test.ok ? 'test-ok' : 'test-bad'}>
                {test.checks.map((c: any) => <div key={c.step}>{c.ok ? '✓' : '✗'} <b>{c.step}</b>: {c.detail}</div>)}
              </div>
            )}
            <details className="muted" style={{ fontSize: 13 }}>
              <summary>Как получить ключи Google</summary>
              <ol className="steps-list">
                <li>console.cloud.google.com → создайте проект → «Billing»: привяжите карту Visa/Mastercard.</li>
                <li>«APIs &amp; Services» → включите: Maps JavaScript API, Maps SDK for Android, Maps SDK for iOS, Routes API, Places API (New), Geocoding API.</li>
                <li>«Credentials» → создайте 3 ключа: <b>браузерный</b> (ограничение — HTTP referrer, домен панели), <b>серверный</b> (ограничение — IP сервера; API: Routes, Places, Geocoding), <b>мобильный</b> (Android: имя пакета + SHA-1; iOS: bundle id).</li>
                <li>Мобильный ключ укажите при сборке приложений (GOOGLE_MAPS_ANDROID_KEY / GOOGLE_MAPS_IOS_KEY), браузерный и серверный — здесь.</li>
                <li>«Quotas» и «Budgets &amp; alerts» в Google Cloud — поставьте дневные квоты и оповещение о бюджете.</li>
              </ol>
            </details>
          </div>
        </Card>
      </div>

      <Card title={`Расход Google Maps за ${u.month}`}>
        <table>
          <thead><tr><th>Услуга</th><th>Запросов</th><th>Бесплатно в месяц</th><th>Цена сверх, за 1000</th><th>Оценка</th></tr></thead>
          <tbody>
            {u.rows.map((r: any) => (
              <tr key={r.sku}>
                <td>{r.label}</td><td>{r.count.toLocaleString('ru-RU')}</td><td className="muted">{r.free.toLocaleString('ru-RU')}</td>
                <td className="muted">{usd(r.per1000)}</td><td className={r.cost > 0 ? 'neg' : ''}>{usd(r.cost)}</td>
              </tr>
            ))}
            <tr><td><b>Итого</b></td><td><b>{u.total.toLocaleString('ru-RU')}</b></td><td /><td /><td><b>{usd(u.cost)}</b></td></tr>
          </tbody>
        </table>
        <p className="muted" style={{ fontSize: 12 }}>Оценка по прайсу Google Maps Platform; точная сумма — в счёте Google Cloud. Показ карты в приложениях (Maps SDK) бесплатен и здесь не учитывается.</p>
      </Card>
    </>
  );
}
