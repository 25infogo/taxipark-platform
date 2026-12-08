// SuperTaxi 001: двухфакторный вход персонала (FR-007) и журнал аудита (FR-023).
import { useState } from 'react';
import { api, fmt } from '../api';
import { Card, useAsync, useToast } from '../ui';

export function Security() {
  const toast = useToast();
  const { data: me, reload } = useAsync(() => api('/me'), []);
  const [setup, setSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [code, setCode] = useState('');
  if (!me) return null;

  const start = async () => {
    try { setSetup(await api('/me/totp/setup', { method: 'POST' })); setCode(''); } catch (e) { toast.err(e); }
  };
  const enable = async () => {
    try { await api('/me/totp/enable', { method: 'POST', body: { code } }); toast.ok('Двухфакторный вход включён'); setSetup(null); reload(); }
    catch (e) { toast.err(e); }
  };
  const disable = async () => {
    try { await api('/me/totp/disable', { method: 'POST', body: { code } }); toast.ok('Двухфакторный вход отключён'); setCode(''); reload(); }
    catch (e) { toast.err(e); }
  };
  const codeInput = (
    <input inputMode="numeric" maxLength={6} placeholder="6 цифр" value={code} style={{ width: 120 }}
      onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
  );

  return (
    <>
    <LoginCard />
    <PasswordCard />
    <Card title="Двухфакторный вход">
      {toast.node}
      {me.totpEnabled ? (
        <>
          <p>Включён. При входе после пароля панель спрашивает 6-значный код из приложения-аутентификатора.</p>
          <div className="actions">{codeInput}<button className="danger" disabled={code.length !== 6} onClick={disable}>Отключить</button></div>
        </>
      ) : !setup ? (
        <>
          <p>Не включён. Даже если пароль узнают, без телефона с кодом войти в панель будет нельзя.</p>
          <button onClick={start}>Включить</button>
        </>
      ) : (
        <>
          <p>1. Откройте Google Authenticator, Microsoft Authenticator или Яндекс Ключ и отсканируйте QR-код.</p>
          <img src={setup.qrDataUrl} alt="QR-код для приложения-аутентификатора" width={220} height={220} />
          <p>Нет камеры — введите ключ вручную: <code>{setup.secret}</code></p>
          <p>2. Введите код, который показывает приложение:</p>
          <div className="actions">{codeInput}<button disabled={code.length !== 6} onClick={enable}>Подтвердить</button></div>
        </>
      )}
    </Card>
    </>
  );
}

/** Смена своего логина (номер телефона для входа). После смены панель просит войти заново с новым логином. */
function LoginCard() {
  const toast = useToast();
  const { data: me } = useAsync(() => api<any>('/me'), []);
  const [f, setF] = useState({ phone: '+998', password: '' });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const phone = '+' + f.phone.replace(/\D/g, '');
  const valid = /^\+998\d{9}$/.test(phone);
  const save = async () => {
    try {
      await api('/me/login', { method: 'POST', body: { phone, password: f.password } });
      toast.ok(`Логин изменён на ${phone}. Входите с новым номером`);
      setF({ phone: '+998', password: '' });
    } catch (e) { toast.err(e); }
  };
  return (
    <Card title="Логин для входа">
      {toast.node}
      <p className="muted">Текущий логин: <b>{me?.phone ?? '…'}</b>. Логин — номер телефона в формате +998XXXXXXXXX. Заводской +998900000000 лучше заменить своим номером.</p>
      <div className="form" style={{ maxWidth: 420 }}>
        <label>Новый логин (телефон)<input inputMode="tel" autoComplete="username" value={f.phone} onChange={set('phone')} /></label>
        <label>Текущий пароль<input type="password" autoComplete="current-password" value={f.password} onChange={set('password')} /></label>
        <button disabled={!valid || !f.password} onClick={save}>Сменить логин</button>
      </div>
    </Card>
  );
}

/** Смена своего пароля: после смены другие входы под этим аккаунтом сбрасываются. */
function PasswordCard() {
  const toast = useToast();
  const [f, setF] = useState({ current: '', next: '', repeat: '' });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    if (f.next !== f.repeat) return toast.err(new Error('Новый пароль и повтор не совпадают'));
    try {
      await api('/me/password', { method: 'POST', body: { current: f.current, next: f.next } });
      toast.ok('Пароль изменён. На других устройствах нужно войти заново');
      setF({ current: '', next: '', repeat: '' });
    } catch (e) { toast.err(e); }
  };
  return (
    <Card title="Пароль">
      {toast.node}
      <p className="muted">Обязательно смените заводской пароль admin12345, прежде чем открывать панель в интернете (домен).</p>
      <div className="form" style={{ maxWidth: 420 }}>
        <label>Текущий пароль<input type="password" autoComplete="current-password" value={f.current} onChange={set('current')} /></label>
        <label>Новый пароль (от 8 символов)<input type="password" autoComplete="new-password" value={f.next} onChange={set('next')} /></label>
        <label>Повторите новый пароль<input type="password" autoComplete="new-password" value={f.repeat} onChange={set('repeat')} /></label>
        <button disabled={!f.current || f.next.length < 8} onClick={save}>Сменить пароль</button>
      </div>
    </Card>
  );
}

const ENTITY_RU: Record<string, string> = {
  orders: 'Заказы', drivers: 'Водители', clients: 'Клиенты', tariffs: 'Тарифы', settings: 'Настройки', zones: 'Зоны',
  withdrawals: 'Выплаты', promo: 'Промокоды', maps: 'Карты', me: 'Свой профиль',
};

export function AuditLog() {
  const [entity, setEntity] = useState('');
  const [entityId, setEntityId] = useState('');
  const { data } = useAsync(() => api<any[]>('/admin/audit', { query: { entity: entity || undefined, entityId: entityId || undefined, limit: 200 } }), [entity, entityId]);
  return (
    <Card title="Журнал аудита: кто, что и почему изменил">
      <div className="filters">
        <select value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="">Все разделы</option>
          {Object.entries(ENTITY_RU).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input placeholder="ID объекта" value={entityId} onChange={(e) => setEntityId(e.target.value.trim())} />
      </div>
      <table className="compact">
        <thead><tr><th>Время</th><th>Кто</th><th>Действие</th><th>Объект</th><th>Причина</th><th>Данные</th></tr></thead>
        <tbody>
          {(data ?? []).map((a) => (
            <tr key={a.id}>
              <td>{fmt.dt(a.createdAt)}</td>
              <td>{a.actorRole === 'ADMIN' ? 'Админ' : 'Диспетчер'} · {String(a.actorUserId ?? '').slice(0, 8)}</td>
              <td><code>{a.action}</code></td>
              <td>{ENTITY_RU[a.entity] ?? a.entity}{a.entityId ? ` · ${String(a.entityId).slice(0, 8)}` : ''}</td>
              <td>{a.reason ?? '—'}</td>
              <td><code style={{ fontSize: 11 }}>{a.after ? JSON.stringify(a.after).slice(0, 120) : ''}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
