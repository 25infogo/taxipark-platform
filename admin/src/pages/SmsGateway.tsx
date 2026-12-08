// SMS-шлюз: свои Android-телефоны с SIM-картой, выбор провайдера, тексты SMS клиентам, журнал отправок.
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, auth, fmt, realtime } from '../api';
import { Card, Modal, Stat, useAsync, useToast } from '../ui';

const PROVIDERS = [
  { id: 'gateway', label: 'Свои телефоны', hint: 'SMS уходят с SIM-карт ваших Android-телефонов' },
  { id: 'eskiz', label: 'Eskiz.uz', hint: 'платный SMS-провайдер (данные в .env)' },
  { id: 'console', label: 'Тестовый режим', hint: 'SMS не отправляются, код показывается в приложении' },
];
const ST: Record<string, { label: string; cls: string }> = {
  QUEUED: { label: 'В очереди', cls: 'lic-pending' }, SENDING: { label: 'Отправляется', cls: 'lic-pending' },
  SENT: { label: 'Отправлено', cls: 'lic-ok' }, DELIVERED: { label: 'Доставлено', cls: 'lic-ok' },
  FAILED: { label: 'Ошибка', cls: 'lic-bad' }, EXPIRED: { label: 'Истекло', cls: 'lic-none' },
};
const KIND: Record<string, string> = { OTP: 'Код входа', NOTICE: 'Уведомление', TEST: 'Проверка' };
const ago = (d?: string | null) => {
  if (!d) return 'никогда';
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  return s < 60 ? `${s} с назад` : s < 3600 ? `${Math.round(s / 60)} мин назад` : fmt.dt(d);
};
const bars = (n?: number | null) => (n == null ? '—' : '▮'.repeat(n) + '▯'.repeat(4 - n));

export default function SmsGateway() {
  const toast = useToast();
  const isAdmin = auth.role === 'ADMIN';
  const { data, reload } = useAsync(() => api<any>('/admin/sms'), []);
  const { data: settings, reload: reloadSettings } = useAsync(() => api<any>('/admin/settings'), []);
  const [filter, setFilter] = useState('');
  const { data: log, reload: reloadLog } = useAsync(() => api<any[]>('/admin/sms/messages', { query: { status: filter, limit: 100 } }), [filter]);
  const [connect, setConnect] = useState<any | null>(null);
  const [newName, setNewName] = useState('');
  const [testPhone, setTestPhone] = useState('+998');
  const [tpl, setTpl] = useState<Record<string, string>>({});

  useEffect(() => {
    const s = realtime();
    const r = () => { reload(); reloadLog(); };
    const a = (x: any) => toast.err(new Error(x.message));
    s.on('sms:gateway', r); s.on('sms:message', r); s.on('sms:alert', a);
    const t = setInterval(r, 15000);
    return () => { s.off('sms:gateway', r); s.off('sms:message', r); s.off('sms:alert', a); clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (settings) setTpl({ smsOtpText: settings.smsOtpText, smsAssignText: settings.smsAssignText, smsArriveText: settings.smsArriveText });
  }, [settings]);

  const save = async (body: any, msg = 'Сохранено') => {
    try { await api('/admin/settings', { method: 'PUT', body }); reloadSettings(); reload(); toast.ok(msg); } catch (e) { toast.err(e); }
  };
  const add = async () => {
    try {
      const r = await api<any>('/admin/sms/gateways', { method: 'POST', body: { name: newName || `Телефон ${(data?.gateways.length ?? 0) + 1}` } });
      setNewName(''); setConnect(r); reload();
    } catch (e) { toast.err(e); }
  };
  const patch = async (id: string, body: any) => { try { await api(`/admin/sms/gateways/${id}`, { method: 'PATCH', body }); reload(); } catch (e) { toast.err(e); } };
  const rotate = async (g: any) => {
    if (!confirm(`Выпустить новый QR для «${g.name}»? Телефон отключится, пока не отсканирует новый код.`)) return;
    try { setConnect(await api(`/admin/sms/gateways/${g.id}/token`, { method: 'POST' })); reload(); } catch (e) { toast.err(e); }
  };
  const remove = async (g: any) => {
    if (!confirm(`Удалить «${g.name}»? Неотправленные сообщения перейдут другим телефонам.`)) return;
    try { await api(`/admin/sms/gateways/${g.id}`, { method: 'DELETE' }); reload(); } catch (e) { toast.err(e); }
  };
  const test = async () => {
    try { const r = await api<any>('/admin/sms/test', { method: 'POST', body: { phone: testPhone } }); toast.ok(`Проверочное SMS поставлено (${r.provider})`); reloadLog(); } catch (e) { toast.err(e); }
  };

  if (!data || !settings) return null;
  const provider = settings.smsProvider || data.provider;
  const online = data.gateways.filter((g: any) => g.online && g.enabled).length;
  const t = data.today;

  return (
    <>
      {toast.node}
      <div className="stats">
        <Stat label="Отправка SMS" value={PROVIDERS.find((p) => p.id === provider)?.label ?? provider}
          hint={provider === 'gateway' ? `телефонов на связи: ${online} из ${data.gateways.length}` : ''} />
        <Stat label="Сегодня отправлено" value={t.sent} hint={`доставлено ${t.delivered}`} />
        <Stat label="Ошибки / истекли" value={`${t.failed} / ${t.expired}`} hint="истекли — код устарел до отправки" />
        <Stat label="В очереди" value={t.queued} hint={t.queued > 0 && online === 0 && provider === 'gateway' ? 'нет телефонов на связи!' : ''} />
      </div>

      {provider === 'gateway' && online === 0 && (
        <div className="alert-bar">Ни один телефон-шлюз не на связи — клиенты и водители не получат коды входа. Проверьте, что телефон включён,
          на зарядке и приложение «SuperTaxi SMS-шлюз» запущено{data.eskizConfigured ? ', или включите запасной Eskiz' : ''}.</div>
      )}

      <div className="two">
        <Card title="Чем отправлять SMS">
          <div className="radio-cards">
            {PROVIDERS.map((p) => (
              <label key={p.id} className={provider === p.id ? 'active' : ''}>
                <input type="radio" disabled={!isAdmin} checked={provider === p.id} onChange={() => save({ smsProvider: p.id }, `Отправка SMS: ${p.label}`)} />
                <b>{p.label}</b><span className="muted">{p.hint}</span>
              </label>
            ))}
          </div>
          <label className="check">
            <input type="checkbox" disabled={!isAdmin || !data.eskizConfigured} checked={!!settings.smsFallbackEskiz}
              onChange={(e) => save({ smsFallbackEskiz: e.target.checked })} />
            <span>Запасной канал: если телефоны недоступны или не смогли отправить — отправить через Eskiz
              {!data.eskizConfigured && <span className="muted"> (Eskiz не настроен в .env)</span>}</span>
          </label>
          <h4>Проверка</h4>
          <div className="row">
            <input value={testPhone} onChange={(e) => setTestPhone(e.target.value)} placeholder="+998901234567" style={{ maxWidth: 200 }} />
            <button disabled={!isAdmin} onClick={test}>Отправить проверочное SMS</button>
          </div>
        </Card>

        <Card title="SMS клиентам">
          <label className="check"><input type="checkbox" disabled={!isAdmin} checked={!!settings.smsOnAssign} onChange={(e) => save({ smsOnAssign: e.target.checked })} />
            Когда водитель взял заказ</label>
          <textarea rows={2} value={tpl.smsAssignText ?? ''} onChange={(e) => setTpl({ ...tpl, smsAssignText: e.target.value })} />
          <label className="check"><input type="checkbox" disabled={!isAdmin} checked={!!settings.smsOnArrive} onChange={(e) => save({ smsOnArrive: e.target.checked })} />
            Когда водитель на месте</label>
          <textarea rows={2} value={tpl.smsArriveText ?? ''} onChange={(e) => setTpl({ ...tpl, smsArriveText: e.target.value })} />
          <div className="muted" style={{ margin: '4px 0 10px' }}>Код входа (<code>{'{code}'}</code> — место для кода):</div>
          <textarea rows={2} value={tpl.smsOtpText ?? ''} onChange={(e) => setTpl({ ...tpl, smsOtpText: e.target.value })} />
          <p className="muted" style={{ fontSize: 12 }}>
            Подстановки: <code>{'{car}'}</code> машина, <code>{'{plate}'}</code> госномер, <code>{'{eta}'}</code> минут до подачи,
            <code>{' {driver}'}</code> имя водителя, <code>{'{driverPhone}'}</code>, <code>{'{number}'}</code> номер заказа,
            <code>{' {link}'}</code> ссылка отслеживания (если заказ оформлен для другого человека). Если заказ для другого человека, SMS получает пассажир.
            Кириллица занимает 70 символов на одно SMS, латиница — 160.
          </p>
          <button disabled={!isAdmin || !tpl.smsOtpText?.includes('{code}')} onClick={() => save(tpl, 'Тексты SMS сохранены')}>Сохранить тексты</button>
        </Card>
      </div>

      <Card title="Телефоны-шлюзы" actions={isAdmin && (
        <div className="row"><input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Название, например «Beeline 1»" style={{ maxWidth: 240 }} />
          <button onClick={add}>+ Добавить телефон</button></div>)}>
        <table>
          <thead><tr><th>Телефон</th><th>Связь</th><th>Батарея</th><th>Сигнал / оператор</th><th>SIM</th><th>Лимит в мин</th><th>Сегодня</th><th></th></tr></thead>
          <tbody>
            {data.gateways.map((g: any) => (
              <tr key={g.id} className={g.enabled ? '' : 'muted'}>
                <td><b>{g.name}</b><div className="muted">{g.phoneModel ?? 'ещё не подключался'}{g.appVersion ? ` · v${g.appVersion}` : ''}</div></td>
                <td>{g.online ? <span className="lic lic-ok">на связи</span> : <span className="lic lic-bad">нет связи</span>}
                  <div className="muted">{g.socket ? 'мгновенно' : g.online ? 'опрос' : ago(g.lastSeenAt)}</div></td>
                <td className={g.battery != null && g.battery < 20 && !g.charging ? 'neg' : ''}>{g.battery != null ? `${g.battery}%` : '—'}{g.charging ? ' ⚡' : ''}</td>
                <td>{bars(g.signal)}<div className="muted">{g.simOperator ?? ''}</div></td>
                <td>
                  <select disabled={!isAdmin} value={g.simSlot ?? ''} onChange={(e) => patch(g.id, { simSlot: e.target.value === '' ? null : Number(e.target.value) })}>
                    <option value="">по умолчанию</option><option value="0">SIM 1</option><option value="1">SIM 2</option>
                  </select>
                </td>
                <td><input type="number" min={1} max={120} disabled={!isAdmin} defaultValue={g.perMinuteLimit} style={{ width: 70 }}
                  onBlur={(e) => Number(e.target.value) !== g.perMinuteLimit && patch(g.id, { perMinuteLimit: Number(e.target.value) })} /></td>
                <td>{g.sentToday}{g.failedToday > 0 && <div className="neg">ошибок {g.failedToday}</div>}{g.lastError && <div className="muted">{g.lastError}</div>}</td>
                <td className="row" style={{ gap: 6 }}>
                  {isAdmin && <>
                    <button className="ghost small" onClick={() => patch(g.id, { enabled: !g.enabled })}>{g.enabled ? 'Выключить' : 'Включить'}</button>
                    <button className="ghost small" onClick={() => rotate(g)}>Новый QR</button>
                    <button className="ghost small" onClick={() => remove(g)}>Удалить</button>
                  </>}
                </td>
              </tr>
            ))}
            {!data.gateways.length && <tr><td colSpan={8} className="muted" style={{ padding: 20, textAlign: 'center' }}>
              Телефонов пока нет. Нажмите «Добавить телефон» и отсканируйте QR-код в приложении «SuperTaxi SMS-шлюз».</td></tr>}
          </tbody>
        </table>
      </Card>

      <Card title="Журнал SMS" actions={
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">Все</option><option value="QUEUED,SENDING">В очереди</option><option value="SENT,DELIVERED">Отправленные</option>
          <option value="FAILED">Ошибки</option><option value="EXPIRED">Истекшие</option>
        </select>}>
        <table>
          <thead><tr><th>Время</th><th>Кому</th><th>Тип</th><th>Текст</th><th>Статус</th><th>Через</th></tr></thead>
          <tbody>
            {(log ?? []).map((m) => (
              <tr key={m.id}>
                <td className="muted">{fmt.dt(m.createdAt)}</td>
                <td>{m.phone}</td>
                <td>{KIND[m.kind]}</td>
                <td style={{ maxWidth: 380 }}>{m.text}{m.error && <div className="muted">{m.error}</div>}</td>
                <td><span className={`lic ${ST[m.status].cls}`}>{ST[m.status].label}</span>{m.attempts > 1 && <div className="muted">попыток {m.attempts}</div>}</td>
                <td className="muted">{m.provider === 'gateway' ? (m.gateway ?? '—') : m.provider === 'eskiz' ? 'Eskiz' : 'тестовый режим'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted" style={{ fontSize: 12 }}>Коды входа в журнале всегда скрыты звёздочками.</p>
      </Card>

      {connect && <ConnectModal c={connect} onClose={() => { setConnect(null); reload(); }} />}
    </>
  );
}

const isLocal = (u: string) => /\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i.test(u);
/** Адрес сервера для телефона: из ответа сервера, а если там localhost — адрес, по которому открыта панель, или прошлый введённый. */
function guessUrl(serverUrl: string) {
  if (!isLocal(serverUrl)) return serverUrl;
  try { const saved = localStorage.getItem('gw_url'); if (saved) return saved; } catch { /* */ }
  const h = window.location.hostname;
  return h && !/^(localhost|127\.0\.0\.1)$/.test(h) ? `${window.location.protocol}//${h}:3000` : '';
}

function ConnectModal({ c, onClose }: { c: any; onClose: () => void }) {
  const [url, setUrl] = useState(() => guessUrl(c.url));
  const [qr, setQr] = useState('');
  const clean = url.trim().replace(/\/+$/, '');
  const valid = /^https?:\/\/[^\s/]+/.test(clean) && !isLocal(clean);
  useEffect(() => {
    if (!valid) { setQr(''); return; }
    try { localStorage.setItem('gw_url', clean); } catch { /* */ }
    // QR собирается здесь, чтобы адрес можно было поправить без перезапуска сервера
    QRCode.toDataURL(JSON.stringify({ taxipark_sms_gateway: 1, url: clean, token: c.token }), { width: 300, margin: 1 }).then(setQr);
  }, [clean, valid, c.token]);
  return (
    <Modal title={`Подключить: ${c.name}`} onClose={onClose}>
      <div className="lic-review">
        <label style={{ display: 'block', marginBottom: 10 }}>
          <b>Адрес сервера для телефона</b>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://192.168.1.5:3000" style={{ width: '100%', marginTop: 6 }} />
          <span className="muted" style={{ fontSize: 12 }}>
            Компьютер с сервером в той же Wi-Fi сети: http://IP-компьютера:3000 (IP — команда <code>ipconfig</code>, строка «IPv4-адрес»).
            Сервер в интернете: https://ваш-домен.
          </span>
        </label>
        {!valid && (
          <div className="note warn" style={{ background: '#7f1d1d', color: '#fff', padding: 10, borderRadius: 8, marginBottom: 10 }}>
            {isLocal(clean)
              ? <><b>localhost не подойдёт:</b> для телефона localhost — это сам телефон. Впишите IP-адрес компьютера, например http://192.168.1.5:3000.</>
              : <>Впишите адрес вида http://192.168.1.5:3000 — тогда появится QR-код.</>}
          </div>
        )}
        <div style={{ textAlign: 'center' }}>{qr && <img src={qr} alt="QR-код подключения" style={{ width: 300 }} />}</div>
        <div>
          <ol className="steps-list">
            <li>Установите на Android-телефон с SIM-картой приложение «SuperTaxi SMS-шлюз» (APK собирается из папки mobile/sms_gateway_app).</li>
            <li>Откройте приложение и нажмите «Сканировать QR». Разрешите отправку SMS и уведомления.</li>
            <li>Наведите камеру на этот код — телефон подключится и появится в списке «на связи».</li>
            <li>Поставьте телефон на зарядку, отключите для приложения экономию батареи.</li>
          </ol>
          <p className="muted">Без камеры: в приложении «Подключить вручную» — адрес <b>{clean || 'http://IP-компьютера:3000'}</b> и токен:</p>
          <code style={{ wordBreak: 'break-all', display: 'block', background: '#0b1220', padding: 8, borderRadius: 8 }}>{c.token}</code>
          <p className="neg" style={{ fontSize: 13 }}>Код показывается один раз. Если потеряете — нажмите «Новый QR».</p>
        </div>
      </div>
    </Modal>
  );
}
