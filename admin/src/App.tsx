import { useEffect, useState } from 'react';
import { api, auth, realtime } from './api';
import { useToast } from './ui';
import LiveMap from './pages/LiveMap';
import Orders from './pages/Orders';
import Drivers from './pages/Drivers';
import RoutesPage from './pages/Routes';
import { Analytics, Clients, Dashboard, Promo, Settings, Tariffs } from './pages/Directory';
import { GlobalAlerts, ModeSwitch, PhoneLookup } from './pages/Alerts';
import { Broadcasts, Payouts, Support } from './pages/Ops';
import Zones from './pages/Zones';
import { Apps, System } from './pages/AppsSystem';
import TelegramBot from './pages/TelegramBot';
import Licenses from './pages/Licenses';
import SmsGateway from './pages/SmsGateway';
import Maps from './pages/Maps';
import { AuditLog, Security } from './pages/Security';
import Places from './pages/Places';
import PricingZones from './pages/PricingZones';
import UpdatesButton from './UpdatesButton';

const PAGES = [
  { id: 'dashboard', label: 'Сводка', el: <Dashboard /> },
  { id: 'map', label: 'Карта', el: <LiveMap /> },
  { id: 'orders', label: 'Заказы', el: <Orders /> },
  { id: 'drivers', label: 'Водители', el: <Drivers /> },
  { id: 'licenses', label: 'Лицензии', el: <Licenses /> },
  { id: 'routes', label: 'Межгород и линии', el: <RoutesPage /> },
  { id: 'support', label: 'Поддержка', el: <Support /> },
  { id: 'clients', label: 'Клиенты и бонусы', el: <Clients /> },
  { id: 'payouts', label: 'Выплаты и платежи', el: <Payouts /> },
  { id: 'broadcasts', label: 'Рассылки', el: <Broadcasts /> },
  { id: 'analytics', label: 'Аналитика и Excel', el: <Analytics /> },
  { id: 'tariffs', label: 'Тарифы', el: <Tariffs />, admin: true },
  { id: 'pricing-zones', label: 'Ценовые зоны', el: <PricingZones /> },
  { id: 'zones', label: 'Зоны (надбавки)', el: <Zones />, admin: true },
  { id: 'promo', label: 'Промокоды', el: <Promo />, admin: true },
  { id: 'apps', label: 'Приложения', el: <Apps /> },
  { id: 'telegram', label: 'Telegram-бот', el: <TelegramBot /> },
  { id: 'sms', label: 'SMS-шлюз', el: <SmsGateway /> },
  { id: 'maps', label: 'Карты', el: <Maps /> },
  { id: 'places', label: 'Справочник мест', el: <Places /> },
  { id: 'settings', label: 'Настройки', el: <Settings />, admin: true },
  { id: 'security', label: 'Безопасность', el: <Security /> },
  { id: 'audit', label: 'Журнал аудита', el: <AuditLog />, admin: true },
  { id: 'system', label: 'Система', el: <System />, admin: true },
];

function Login() {
  const toast = useToast();
  const [phone, setPhone] = useState('+998');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState('');
  const [code, setCode] = useState('');
  const done = (r: any) => {
    auth.set(r.accessToken, r.refreshToken, r.role);
    // администратор обязан включить 2FA (настройка requireStaffTotp) — сразу открываем «Безопасность»
    if (r.totpSetupRequired) location.hash = 'security';
    location.reload();
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (mfaToken) return done(await api('/auth/login/totp', { method: 'POST', body: { mfaToken, code } }));
      const r = await api('/auth/login', { method: 'POST', body: { phone, password } });
      if (r.mfaRequired) { setMfaToken(r.mfaToken); return; }
      done(r);
    } catch (err) { toast.err(err); }
  };
  return (
    <div className="login">
      {toast.node}
      <form onSubmit={submit} className="card">
        <h2>TaxiPark · диспетчерская</h2>
        {!mfaToken ? (
          <>
            <label>Телефон<input value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
            <label>Пароль<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          </>
        ) : (
          <label>Код из приложения-аутентификатора
            <input autoFocus inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </label>
        )}
        <button type="submit">{mfaToken ? 'Подтвердить' : 'Войти'}</button>
        <a href="/download" style={{ display: 'block', textAlign: 'center', marginTop: 12, color: '#555' }}>Скачать приложения для пассажиров и водителей</a>
      </form>
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState(() => location.hash.slice(1) || 'dashboard');
  const [connected, setConnected] = useState(false);
  const [licPending, setLicPending] = useState(0);
  useEffect(() => { location.hash = page; }, [page]);
  useEffect(() => {
    if (!auth.token) return;
    const s = realtime();
    const on = () => setConnected(true), off = () => setConnected(false);
    s.on('connect', on); s.on('disconnect', off);
    setConnected(s.connected);
    const lic = () => api('/admin/taxi-licenses', { query: { status: 'PENDING' } }).then((r) => setLicPending(r.counts.pending)).catch(() => null);
    lic(); s.on('license:new', lic); s.on('license:update', lic);
    return () => { s.off('connect', on); s.off('disconnect', off); s.off('license:new', lic); s.off('license:update', lic); };
  }, []);
  if (!auth.token) return <Login />;
  const isAdmin = auth.role === 'ADMIN';
  const pages = PAGES.filter((p) => !p.admin || isAdmin);
  const current = pages.find((p) => p.id === page) ?? pages[0];
  return (
    <div className="layout">
      <aside>
        <div className="logo">TaxiPark</div>
        <nav>{pages.map((p) => <a key={p.id} className={p.id === current.id ? 'active' : ''} onClick={() => setPage(p.id)}>{p.label}{p.id === 'licenses' && licPending > 0 && <span className="nav-count">{licPending}</span>}</a>)}</nav>
        <div className="foot">
          <span className={`conn ${connected ? 'on' : ''}`}>{connected ? 'online' : 'offline'}</span>
          <span>{isAdmin ? 'Администратор' : 'Диспетчер'}</span>
          <a onClick={() => { auth.clear(); location.reload(); }}>Выйти</a>
        </div>
      </aside>
      <main>
        <GlobalAlerts />
        <div className="topbar"><ModeSwitch /><PhoneLookup /><UpdatesButton go={setPage} /></div>
        <div key={current.id}><h1>{current.label}</h1>{current.el}</div>
      </main>
    </div>
  );
}
