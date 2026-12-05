// Подключение Telegram-бота из админ-панели: токен от @BotFather → проверка, вебхук, команды, группы.
import { useEffect, useState } from 'react';
import { api, auth, fmt, realtime } from '../api';
import { Card, Stat, useAsync, useToast } from '../ui';

export default function TelegramBot() {
  const toast = useToast();
  const isAdmin = auth.role === 'ADMIN';
  const { data: st, reload, setData } = useAsync(() => api('/admin/telegram'), []);
  const { data: settings, reload: reloadSettings } = useAsync(() => api('/admin/settings'), []);
  const [token, setToken] = useState('');
  // адрес, по которому Telegram достучится до сервера: панель проксирует /api на backend
  const [baseUrl, setBaseUrl] = useState(window.location.origin.startsWith('https://') ? window.location.origin : '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const s = realtime();
    const h = (c: any) => { toast.ok(`Бот добавлен в «${c.title}»`); reload(); };
    s.on('telegram:chat', h);
    return () => { s.off('telegram:chat', h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async () => {
    setBusy(true);
    try {
      const r = await api('/admin/telegram/connect', { method: 'POST', body: { token: token || undefined, baseUrl: baseUrl || undefined } });
      setData(r); setToken('');
      toast.ok(`Бот @${r.username} подключён — ${r.mode === 'webhook' ? 'вебхук' : 'режим опроса'}`);
    } catch (e) { toast.err(e); } finally { setBusy(false); }
  };
  const disconnect = async () => {
    if (!confirm('Отключить бота? Водители не смогут выводить деньги через Telegram, пока бот не подключён снова.')) return;
    try { setData(await api('/admin/telegram/disconnect', { method: 'POST' })); toast.ok('Бот отключён'); } catch (e) { toast.err(e); }
  };
  const setGroup = async (field: 'telegramDriversGroupId' | 'telegramClientsGroupId', id: string) => {
    try { await api('/admin/settings', { method: 'PUT', body: { [field]: id } }); reloadSettings(); toast.ok('Группа сохранена'); } catch (e) { toast.err(e); }
  };
  const test = async (chatId: string) => {
    try { await api('/admin/telegram/test', { method: 'POST', body: { chatId } }); toast.ok('Проверочное сообщение отправлено'); } catch (e) { toast.err(e); }
  };

  if (!st) return null;
  const driversGroup = String(settings?.telegramDriversGroupId ?? '');
  const clientsGroup = String(settings?.telegramClientsGroupId ?? '');
  const modeText = st.mode === 'webhook' ? 'Вебхук (HTTPS)' : st.mode === 'polling' ? 'Опрос (без домена)' : st.mode === 'env' ? 'Токен из .env' : '—';

  return (
    <>
      {toast.node}
      <div className="stats">
        <Stat label="Состояние" value={st.connected ? 'Подключён' : 'Не подключён'} hint={st.username ? `@${st.username}${st.name ? ` · ${st.name}` : ''}` : 'вставьте токен ниже'} />
        <Stat label="Получение сообщений" value={modeText} hint={st.webhook?.lastError ? `ошибка: ${st.webhook.lastError}` : st.webhook ? `в очереди ${st.webhook.pending ?? 0}` : ''} />
        <Stat label="Водителей привязано" value={st.linkedDrivers} hint="открыли бота из приложения" />
        <Stat label="Подключён" value={st.connectedAt ? fmt.dt(st.connectedAt) : '—'} hint={st.link ?? ''} />
      </div>

      <div className="two">
        <Card title={st.connected ? 'Бот подключён' : 'Подключить бота'}>
          {st.connected ? (
            <>
              <div className="kv">
                <div>Бот</div><div><a href={st.link} target="_blank" rel="noreferrer"><b>@{st.username}</b></a></div>
                <div>Режим</div><div>{modeText}</div>
                {st.webhookUrl && <><div>Вебхук</div><div className="muted" style={{ wordBreak: 'break-all' }}>{st.webhookUrl.replace(/webhook\/.+$/, 'webhook/••••••')}</div></>}
                {st.webhook?.lastError && <><div>Последняя ошибка</div><div className="neg">{st.webhook.lastError} ({fmt.dt(st.webhook.lastErrorAt)})</div></>}
              </div>
              {st.mode === 'polling' && <p className="warn">Бот работает в режиме опроса: сервер сам забирает сообщения у Telegram. После подключения домена с HTTPS нажмите «Переподключить» — включится вебхук.</p>}
              {isAdmin && !st.fromEnv && (
                <div className="actions">
                  <button className="secondary" onClick={reload}>Обновить статус</button>
                  <button className="danger" onClick={disconnect}>Отключить бота</button>
                </div>
              )}
              {st.fromEnv && <p className="muted">Токен задан в .env (TELEGRAM_BOT_TOKEN) — управление из панели отключено.</p>}
              {isAdmin && !st.fromEnv && (
                <>
                  <h4>Переподключить или сменить бота</h4>
                  <div className="form">
                    <input placeholder="Новый токен — или оставьте пустым, чтобы переподключить текущего бота" value={token} onChange={(e) => setToken(e.target.value)} />
                    <input placeholder="https://admin.ваш-домен.uz" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
                    <button disabled={busy} onClick={connect}>{busy ? 'Подключение…' : 'Переподключить'}</button>
                  </div>
                </>
              )}
            </>
          ) : isAdmin ? (
            <div className="form">
              <ol className="howto">
                <li>Откройте в Telegram <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a> и отправьте <code>/newbot</code>.</li>
                <li>Введите название (например, «SuperTaxi Водитель») и имя бота, оканчивающееся на <code>bot</code>.</li>
                <li>Скопируйте токен вида <code>123456789:AAF…</code> и вставьте ниже.</li>
              </ol>
              <label>Токен бота<input value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AAH…" autoComplete="off" /></label>
              <label>Публичный адрес панели (HTTPS)
                <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://admin.ваш-домен.uz" />
              </label>
              <p className="muted">С HTTPS-адресом бот работает через вебхук: быстро и надёжно. Без адреса он тоже заработает, в режиме опроса — удобно до подключения домена.</p>
              <button disabled={busy || !token} onClick={connect}>{busy ? 'Проверяем токен…' : 'Подключить бота'}</button>
            </div>
          ) : <p className="muted">Подключить бота может администратор.</p>}
        </Card>

        <Card title="Группы и чаты">
          <p className="muted">Добавьте бота в группу водителей (Telegram → группа → «Добавить участника» → @{st.username ?? 'ваш_бот'}) и сделайте его администратором. Группа появится здесь автоматически.</p>
          {st.chats.length === 0 && <p className="muted">Бот пока не добавлен ни в одну группу.</p>}
          {st.chats.map((c: any) => (
            <div key={c.id} className="list-row">
              <b>{c.title}</b> <span className="muted">· {c.type} · {c.status === 'administrator' ? 'администратор' : c.status === 'left' || c.status === 'kicked' ? 'бот удалён' : 'участник'}</span>
              {c.id === driversGroup && <span className="pos"> · группа водителей</span>}
              {c.id === clientsGroup && <span className="pos"> · группа клиентов</span>}
              <div className="actions" style={{ marginTop: 6 }}>
                {isAdmin && c.id !== driversGroup && <button className="secondary" onClick={() => setGroup('telegramDriversGroupId', c.id)}>Сделать группой водителей</button>}
                {isAdmin && c.id !== clientsGroup && <button className="ghost" onClick={() => setGroup('telegramClientsGroupId', c.id)}>Группа клиентов</button>}
                <button className="ghost" onClick={() => test(c.id)}>Проверочное сообщение</button>
              </div>
            </div>
          ))}
          <h4>Что делает бот</h4>
          <ul className="muted">
            <li>Водителям: баланс, вывод денег на карту, история выплат (RU / UZ).</li>
            <li>В группу водителей: новые версии приложения (APK) с описанием.</li>
            <li>Уведомления о пополнении баланса и статусе выплат.</li>
          </ul>
        </Card>
      </div>
    </>
  );
}
