// «Рация» (003-driver-radio): голосовая связь оператора с водителями.
// Слева каналы: «Общий эфир» и водители; справа лента сообщений и кнопка «Удерживайте, чтобы говорить» (мышь или пробел).
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, auth, fmt, realtime } from '../api';
import { Icon } from '../brand';
import { useAsync, useToast } from '../ui';

type Msg = {
  id: string; channel: 'ALL' | 'DRIVER'; driverId: string | null; durationMs: number; createdAt: string;
  fromStaff: boolean; fromName: string; fromCallsign: string | null; toCallsign: string | null; toName: string | null;
};
type Chan = { key: string; channel: 'ALL' | 'DRIVER'; driverId?: string; title: string; sub?: string; online?: boolean };

const audioUrl = (id: string) => `/api/radio/messages/${id}/audio?token=${auth.token}`;
const sec = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} с`;
const AUTO_KEY = 'radio_autoplay';
const readAuto = () => { try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch { return true; } };

export default function Radio() {
  const toast = useToast();
  const { data: drivers } = useAsync(() => api<any[]>('/admin/drivers', { query: { status: 'APPROVED' } }), []);
  const { data: chanList, reload: reloadChans } = useAsync(() => api<any[]>('/radio/channels'), []);
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [cur, setCur] = useState<Chan>({ key: 'ALL', channel: 'ALL', title: 'Общий эфир' });
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [q, setQ] = useState('');
  const [auto, setAuto] = useState(readAuto);
  const [playing, setPlaying] = useState<string | null>(null);
  const [rec, setRec] = useState<{ start: number } | null>(null);
  const [, tick] = useState(0);
  const player = useRef<HTMLAudioElement | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const feed = useRef<HTMLDivElement>(null);
  const curRef = useRef(cur); curRef.current = cur;
  const autoRef = useRef(auto); autoRef.current = auto;

  const keyOf = (m: Msg) => (m.channel === 'ALL' ? 'ALL' : `D:${m.driverId}`);

  // история выбранного канала
  useEffect(() => {
    api<Msg[]>('/radio/messages', { query: { channel: cur.channel, driverId: cur.driverId } }).then(setMsgs).catch((e) => toast.err(e));
    setUnread((u) => ({ ...u, [cur.key]: 0 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur.key]);
  useEffect(() => { feed.current?.scrollTo({ top: feed.current.scrollHeight }); }, [msgs]);

  // входящие сообщения и онлайн водителей
  useEffect(() => {
    api<any[]>('/admin/drivers/online').then((l) => setOnline(new Set(l.map((x) => x.driverId)))).catch(() => null);
    const s = realtime();
    const onMsg = (m: Msg) => {
      if (keyOf(m) === curRef.current.key) {
        setMsgs((l) => (l.some((x) => x.id === m.id) ? l : [...l, m]));
        if (!m.fromStaff && autoRef.current) play(m.id);
      } else setUnread((u) => ({ ...u, [keyOf(m)]: (u[keyOf(m)] ?? 0) + 1 }));
      if (m.channel === 'DRIVER') reloadChans();
    };
    const onStatus = (x: any) => setOnline((set) => { const n = new Set(set); if (x.online) n.add(x.driverId); else n.delete(x.driverId); return n; });
    s.on('radio:message', onMsg); s.on('driver:status', onStatus);
    const t = setInterval(() => tick((n) => n + 1), 200);
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || (e.target as HTMLElement)?.tagName === 'INPUT') return;
      e.preventDefault();
      if (e.type === 'keydown' && !e.repeat) start(); else if (e.type === 'keyup') stop();
    };
    window.addEventListener('keydown', key); window.addEventListener('keyup', key);
    return () => { s.off('radio:message', onMsg); s.off('driver:status', onStatus); clearInterval(t);
      window.removeEventListener('keydown', key); window.removeEventListener('keyup', key); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const play = (id: string) => {
    player.current?.pause();
    const a = new Audio(audioUrl(id));
    player.current = a; setPlaying(id);
    a.onended = () => setPlaying((p) => (p === id ? null : p));
    a.play().catch(() => { setPlaying(null); toast.err('Браузер заблокировал звук — нажмите на сообщение, чтобы прослушать'); });
  };

  const start = async () => {
    if (recorder.current) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '';
      const r = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
      chunks.current = [];
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      recorder.current = r;
      const begun = Date.now();
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        recorder.current = null; setRec(null);
        const ms = Date.now() - begun;
        if (ms < 500) return; // случайное касание
        const blob = new Blob(chunks.current, { type: r.mimeType || 'audio/webm' });
        const fd = new FormData();
        fd.append('channel', curRef.current.channel);
        if (curRef.current.driverId) fd.append('driverId', curRef.current.driverId);
        fd.append('durationMs', String(ms));
        fd.append('file', blob, blob.type.includes('mp4') ? 'msg.m4a' : 'msg.webm');
        try {
          const m = await api<Msg>('/radio/messages', { method: 'POST', body: fd });
          setMsgs((l) => (l.some((x) => x.id === m.id) ? l : [...l, m]));
        } catch (e) { toast.err(e); }
      };
      r.start();
      setRec({ start: begun });
      setTimeout(() => { if (recorder.current === r) r.stop(); }, 60_000); // лимит длины
    } catch {
      toast.err('Нет доступа к микрофону. Разрешите микрофон для этого сайта (значок замка в адресной строке)');
    }
  };
  const stop = () => { if (recorder.current?.state === 'recording') recorder.current.stop(); };

  const chans: Chan[] = useMemo(() => {
    const byId = Object.fromEntries((drivers ?? []).map((d) => [d.id, d]));
    const recent = (chanList ?? []).map((c: any) => c.driverId as string);
    const ids = [...new Set([...recent, ...[...online], ...(q ? (drivers ?? []).map((d) => d.id) : [])])];
    return ids.map((id) => byId[id]).filter(Boolean)
      .filter((d) => !q || `${d.callsign ?? ''} ${d.name ?? ''} ${d.phone}`.toLowerCase().includes(q.toLowerCase()))
      .map((d) => ({ key: `D:${d.id}`, channel: 'DRIVER' as const, driverId: d.id, title: `${d.callsign ?? ''} ${d.name ?? d.phone}`.trim(),
        sub: d.car ? `${d.car.brand} ${d.car.model} · ${d.car.plate}` : d.phone, online: online.has(d.id) }))
      .slice(0, 60);
  }, [drivers, chanList, online, q]);

  const recSec = rec ? Math.floor((Date.now() - rec.start) / 1000) : 0;
  return (
    <div className="radio">
      {toast.node}
      <div className="card radio-chans">
        <div className={`radio-chan ${cur.key === 'ALL' ? 'active' : ''}`} onClick={() => setCur({ key: 'ALL', channel: 'ALL', title: 'Общий эфир' })}>
          <span className="rc-ic all"><Icon name="radio" size={18} /></span>
          <div><b>Общий эфир</b><span>все водители на линии · {online.size}</span></div>
          {!!unread.ALL && <span className="nav-count">{unread.ALL}</span>}
        </div>
        <div className="search" style={{ margin: '10px 0 6px' }}><Icon name="search" size={16} />
          <input placeholder="Водитель: позывной, имя, телефон" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="radio-list">
          {chans.map((c) => (
            <div key={c.key} className={`radio-chan ${cur.key === c.key ? 'active' : ''}`} onClick={() => setCur(c)}>
              <span className="rc-ic"><Icon name="user" size={16} /><i className={c.online ? 'on' : ''} /></span>
              <div style={{ minWidth: 0 }}><b className="ellipsis">{c.title}</b><span className="ellipsis">{c.sub}</span></div>
              {!!unread[c.key] && <span className="nav-count">{unread[c.key]}</span>}
            </div>
          ))}
          {!chans.length && <div className="muted" style={{ padding: 10 }}>Нет водителей на линии. Найдите водителя поиском.</div>}
        </div>
      </div>

      <div className="card radio-main">
        <header>
          <h3 style={{ fontSize: 20 }}>{cur.title}</h3>
          <label className="row" style={{ gap: 8, color: 'var(--muted)' }}>
            <input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); try { localStorage.setItem(AUTO_KEY, e.target.checked ? '1' : '0'); } catch { /* */ } }} />
            Проигрывать входящие сразу
          </label>
        </header>
        <div className="radio-feed" ref={feed}>
          {msgs.map((m) => (
            <div key={m.id} className={`rmsg ${m.fromStaff ? 'staff' : ''}`}>
              <button className={`rplay ${playing === m.id ? 'on' : ''}`} onClick={() => play(m.id)} title="Прослушать">
                {playing === m.id ? '❚❚' : '▶'}
              </button>
              <div className="rwave">{Array.from({ length: Math.min(28, 6 + Math.round(m.durationMs / 600)) }, (_, i) => <i key={i} style={{ height: `${30 + ((i * 37) % 70)}%` }} />)}</div>
              <div className="rmeta">
                <b>{m.fromStaff ? 'Диспетчер' : `${m.fromCallsign ?? ''} ${m.fromName}`.trim()}</b>
                <span>{sec(m.durationMs)} · {fmt.dt(m.createdAt)}</span>
              </div>
            </div>
          ))}
          {!msgs.length && <div className="muted" style={{ padding: 20, textAlign: 'center' }}>Сообщений пока нет. Удерживайте кнопку внизу и говорите.</div>}
        </div>
        <div className="radio-ptt">
          <button
            className={`ptt ${rec ? 'rec' : ''}`}
            onMouseDown={start} onMouseUp={stop} onMouseLeave={stop} onTouchStart={(e) => { e.preventDefault(); start(); }} onTouchEnd={stop}
          >
            <Icon name="radio" size={26} />
            {rec ? `Идёт запись… ${recSec} с — отпустите, чтобы отправить` : `Удерживайте, чтобы говорить ${cur.channel === 'ALL' ? 'всем' : cur.title}`}
          </button>
          <div className="muted" style={{ textAlign: 'center', marginTop: 6, fontSize: 12 }}>Или удерживайте пробел · до 60 секунд</div>
        </div>
      </div>
    </div>
  );
}
