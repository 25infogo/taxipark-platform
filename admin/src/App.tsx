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
import OperatorDashboard from './pages/OperatorDashboard';
import { Reports, Topups } from './pages/Reports';
import Radio from './pages/Radio';
import { BRAND, GreenItMark, Icon, Logo } from './brand';

type Page = { id: string; label: string; el: JSX.Element | null; icon: string; admin?: boolean; group?: string; sub?: string };
const PAGES: Page[] = [
  { id: 'dashboard', label: 'Панель оператора', el: null, icon: 'home', sub: 'Управление заказами, водителями и клиентами в реальном времени' },
  { id: 'map', label: 'Карта и заказы', el: <LiveMap />, icon: 'map' },
  { id: 'orders', label: 'Заказы', el: <Orders />, icon: 'orders' },
  { id: 'drivers', label: 'Водители', el: <Drivers />, icon: 'drivers' },
  { id: 'clients', label: 'Клиенты', el: <Clients />, icon: 'user' },
  { id: 'payouts', label: 'Расчёты и комиссия', el: <Payouts />, icon: 'coins' },
  { id: 'topups', label: 'Пополнения', el: <Topups />, icon: 'topup' },
  { id: 'analytics', label: 'Аналитика', el: <Analytics />, icon: 'chart' },
  { id: 'radio', label: 'Рация', el: <Radio />, icon: 'radio', sub: 'Голосовая связь с водителями: общий эфир и личные каналы' },
  { id: 'support', label: 'Сообщения и поддержка', el: <Support />, icon: 'chat' },
  { id: 'broadcasts', label: 'Уведомления', el: <Broadcasts />, icon: 'bell' },
  { id: 'licenses', label: 'Лицензии', el: <Licenses />, icon: 'shield' },
  { id: 'routes', label: 'Межгород и линии', el: <RoutesPage />, icon: 'route' },
  { id: 'reports', label: 'Отчёты', el: <Reports />, icon: 'report' },
  { id: 'tariffs', label: 'Тарифы', el: <Tariffs />, admin: true, icon: 'tag', group: 'Тарифы и настройки' },
  { id: 'pricing-zones', label: 'Ценовые зоны', el: <PricingZones />, icon: 'zone', group: 'Тарифы и настройки' },
  { id: 'zones', label: 'Зоны (надбавки)', el: <Zones />, admin: true, icon: 'zone', group: 'Тарифы и настройки' },
  { id: 'promo', label: 'Промокоды', el: <Promo />, admin: true, icon: 'tag', group: 'Тарифы и настройки' },
  { id: 'places', label: 'Справочник мест', el: <Places />, icon: 'pin', group: 'Тарифы и настройки' },
  { id: 'maps', label: 'Карты', el: <Maps />, icon: 'map', group: 'Тарифы и настройки' },
  { id: 'settings', label: 'Настройки', el: <Settings />, admin: true, icon: 'gear', group: 'Тарифы и настройки' },
  { id: 'apps', label: 'Приложения', el: <Apps />, icon: 'apps', group: 'Система' },
  { id: 'telegram', label: 'Telegram-бот', el: <TelegramBot />, icon: 'send', group: 'Система' },
  { id: 'sms', label: 'SMS-шлюз', el: <SmsGateway />, icon: 'sms', group: 'Система' },
  { id: 'security', label: 'Безопасность', el: <Security />, icon: 'shield', group: 'Система' },
  { id: 'audit', label: 'Журнал аудита', el: <AuditLog />, admin: true, icon: 'file', group: 'Система' },
  { id: 'system', label: 'Система', el: <System />, admin: true, icon: 'server', group: 'Система' },
  { id: 'old-dashboard', label: 'Сводка (графики 30 дней)', el: <Dashboard />, icon: 'chart', group: 'Система' },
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
        <div style={{ textAlign: 'center', marginBottom: 6 }}><Logo size={1.3} /></div>
        <h2 style={{ textAlign: 'center', margin: '4px 0 8px' }}>Операторская</h2>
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
  const [navCounts, setNavCounts] = useState({ orders: 0, drivers: 0 });
  const [meName, setMeName] = useState('');
  const [menu, setMenu] = useState(false);
  useEffect(() => { location.hash = page; }, [page]);
  useEffect(() => {
    if (!auth.token) return;
    const s = realtime();
    const on = () => setConnected(true), off = () => setConnected(false);
    s.on('connect', on); s.on('disconnect', off);
    setConnected(s.connected);
    const lic = () => api('/admin/taxi-licenses', { query: { status: 'PENDING' } }).then((r) => setLicPending(r.counts.pending)).catch(() => null);
    lic(); s.on('license:new', lic); s.on('license:update', lic);
    const nav = () => Promise.all([
      api<any[]>('/admin/orders', { query: { status: 'SEARCHING,ASSIGNED,ARRIVED,IN_PROGRESS,NO_DRIVERS', limit: 100 } }),
      api<any[]>('/admin/drivers', { query: { status: 'APPROVED' } }),
    ]).then(([o, d]) => setNavCounts({ orders: o.length, drivers: d.length })).catch(() => null);
    nav(); s.on('order:update', nav); s.on('driver:status', nav);
    api('/me').then((m) => setMeName(m.name ?? m.phone)).catch(() => null);
    return () => { s.off('connect', on); s.off('disconnect', off); s.off('license:new', lic); s.off('license:update', lic); s.off('order:update', nav); s.off('driver:status', nav); };
  }, []);
  if (!auth.token) return <Login />;
  const isAdmin = auth.role === 'ADMIN';
  const pages = PAGES.filter((p) => !p.admin || isAdmin);
  const current = pages.find((p) => p.id === page) ?? pages[0];
  const counts = navCounts;
  let lastGroup: string | undefined;
  return (
    <div className="layout">
      <aside>
        <div className="logo"><Logo /></div>
        <nav>{pages.map((p) => {
          const head = p.group !== lastGroup && p.group ? <div key={`g-${p.group}`} className="nav-group">{p.group}</div> : null;
          lastGroup = p.group;
          const count = p.id === 'licenses' ? licPending : p.id === 'orders' ? counts.orders : p.id === 'drivers' ? counts.drivers : 0;
          return [head, (
            <a key={p.id} className={p.id === current.id ? 'active' : ''} onClick={() => setPage(p.id)}>
              <Icon name={p.icon} size={19} />{p.label}
              {p.id === 'radio' && connected && <i className="nav-dot" title="Связь с сервером есть — сообщения приходят сразу" />}
              {count > 0 && <span className={`nav-count ${p.id === 'drivers' ? 'muted-count' : ''}`}>{count}</span>}
            </a>
          )];
        })}</nav>
        <div className="nav-group">Приложения</div>
        <a className="app-link" href="/download" target="_blank" rel="noreferrer"><Icon name="android" size={18} /> APK для водителей</a>
        <a className="app-link" href="/download" target="_blank" rel="noreferrer"><Icon name="link" size={18} /> Ссылка для клиентов</a>
        <div className="foot">
          <div className="company"><GreenItMark /><div><b>{BRAND.company}</b><span>{BRAND.product}</span><span>v{__APP_VERSION__} · {connected ? '● online' : '○ offline'}</span></div></div>
          <a onClick={() => { auth.clear(); location.reload(); }}>Выйти</a>
        </div>
      </aside>
      <main>
        <GlobalAlerts />
        <div className="page-head">
          <span className="ph-icon"><Icon name={current.id === 'dashboard' ? 'headset' : current.icon} size={34} /></span>
          <div>
            <h1>{current.id === 'dashboard' ? 'Такси-парк — Оператор' : current.label}</h1>
            {current.sub && <p>{current.sub}</p>}
          </div>
          <div className="ph-right">
            <button className="icon-btn" title="Уведомления и рассылки" onClick={() => setPage('broadcasts')}><Icon name="bell" size={20} />{licPending > 0 && <span className="dot">{licPending}</span>}</button>
            <button className="icon-btn" title="Во весь экран" onClick={() => document.documentElement.requestFullscreen?.().catch(() => null)}><Icon name="apps" size={18} /></button>
            <div className="who" onClick={() => setMenu(!menu)}>
              <div className="ava"><Icon name="user" size={20} /></div>
              <div><b>{isAdmin ? 'Администратор' : 'Оператор'}</b><span>{meName}</span></div>
              <span className="chev-d">▾</span>
              {menu && (
                <div className="who-menu" onClick={(e) => e.stopPropagation()}>
                  <a onClick={() => { setMenu(false); setPage('security'); }}><Icon name="shield" size={16} /> Безопасность и 2FA</a>
                  <a onClick={() => { setMenu(false); setPage('apps'); }}><Icon name="apps" size={16} /> Приложения</a>
                  <a onClick={() => { auth.clear(); location.reload(); }}><Icon name="link" size={16} /> Выйти</a>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="topbar"><ModeSwitch /><PhoneLookup /><UpdatesButton go={setPage} /></div>
        <div key={current.id}>{current.id === 'dashboard' ? <OperatorDashboard go={setPage} /> : current.el}</div>
      </main>
    </div>
  );
}
