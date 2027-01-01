import { useEffect, useId, useRef, useState } from 'react';
import { PHASES, PHASE_INDEX, phaseInfo } from '../../shared/phases.js';
import { STATUS, inr, pct } from './format.js';

export const Brand = ({ big }) => (
  <div className={big ? 'brand big' : 'brand'}>
    <div className="mark">TRADE STORM</div>
    <div className="org">Organised by SIGFi<span>Finance Interest Group, IIM Lucknow</span></div>
  </div>
);
export const Panel = ({ title, actions, children, className = '', flush }) => (
  <section className={`panel ${className}`}>{(title || actions) && <header><h2>{title}</h2>{actions && <div className="row">{actions}</div>}</header>}<div className={flush ? 'scroll' : 'body'}>{children}</div></section>
);
export const Stat = ({ label, value, tone = '', note }) => <div className="stat"><div className="k">{label}</div><div className={`v ${tone}`}>{value}</div>{note && <div className="n">{note}</div>}</div>;
export const Empty = ({ children }) => <p className="empty">{children}</p>;
export const Tag = ({ side, children }) => <span className={`tag ${side}`}>{children}</span>;

/** A button that disables itself while its action runs and reports failures where the person is looking. */
export function Act({ run, children, className = '', confirm, onDone, ...rest }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState(null), [sure, setSure] = useState(false);
  const go = async () => {
    if (confirm && !sure) { setSure(true); setTimeout(() => setSure(false), 4000); return; }
    setSure(false); setBusy(true); setErr(null);
    try { const r = await run(); onDone?.(r); } catch (e) { setErr(e.data?.issues ? `${e.message} ${e.data.issues[0]}` : e.message); }
    setBusy(false);
  };
  return <span className="act"><button type="button" className={`${className} ${sure ? 'sure' : ''}`} onClick={go} {...rest} disabled={busy || rest.disabled}>{busy ? 'Working…' : sure ? confirm : children}</button>{err && <span className="err" role="alert">{err}</span>}</span>;
}
const MEDAL = { 1: ['gold', '1st'], 2: ['silver', '2nd'], 3: ['bronze', '3rd'] };
/** The top three ranks on a podium. Teams that tie stand together, and a rank nobody holds has no step. rows: [{ teamId, name, rank }] */
export function Podium({ rows, mine, detail }) {
  if (rows.length < 2 || rows.every((r) => r.rank === 1)) return <p className="level">All teams are level. The podium appears once someone takes the lead.</p>;
  return <ol className="podium">{[2, 1, 3].map((k) => [k, rows.filter((r) => r.rank === k)]).filter(([, g]) => g.length).map(([k, g]) => <li key={k} className={MEDAL[k][0]} value={k}>
    <div className="winners">{g.slice(0, 3).map((r) => <div key={r.teamId} className={`winner ${r.teamId === mine ? 'mine' : ''}`}><strong>{r.name}</strong>{r.teamId === mine && <small>Your team</small>}{detail && <span>{detail(r)}</span>}</div>)}{g.length > 3 && <small>and {g.length - 3} more</small>}</div>
    <svg className="medal" viewBox="0 0 64 76" aria-hidden="true">{k === 1 && <path className="crown" d="M14 20 10 3l12 8L32 0l10 11 12-8-4 17z" />}<circle className="rim" cx="32" cy="48" r="26" /><circle className="face" cx="32" cy="48" r="20" /><text x="32" y="56" textAnchor="middle">{k}</text></svg>
    <div className="step"><b>{MEDAL[k][1]}</b>{g.length > 1 && <small>{g.length} teams tied</small>}</div>
  </li>)}</ol>;
}
export function Modal({ title, onClose, children, wide }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className={wide ? 'wide' : ''} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label={title}><header><h2>{title}</h2><button type="button" className="quiet" onClick={onClose}>Close</button></header>{children}</dialog>;
}
/** A small form: fields = [{ key, label, type, options, hint }]. */
export function Form({ fields, initial = {}, submit, onSubmit, onDone }) {
  const [v, setV] = useState(initial), [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  const set = (k, x) => setV((o) => ({ ...o, [k]: x }));
  const go = async (e) => { e.preventDefault(); setBusy(true); setErr(null); try { const r = await onSubmit(v); onDone?.(r); } catch (x) { setErr(x.message); } setBusy(false); };
  return (
    <form className="form" onSubmit={go}>
      {fields.map((f) => <label key={f.key} className={f.type === 'checkbox' ? 'check' : ''}><span>{f.label}</span>
        {f.type === 'select' ? <select value={v[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)}>{f.options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          : f.type === 'textarea' ? <textarea rows={f.rows ?? 5} value={v[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)} placeholder={f.placeholder} />
            : f.type === 'checkbox' ? <input type="checkbox" checked={!!v[f.key]} onChange={(e) => set(f.key, e.target.checked)} />
              : <input type={f.type ?? 'text'} value={v[f.key] ?? ''} min={f.min} step={f.step} autoComplete="off" onChange={(e) => set(f.key, e.target.value)} />}
        {f.hint && <small>{f.hint}</small>}</label>)}
      {err && <p className="err" role="alert">{err}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Working…' : submit}</button>
    </form>
  );
}
export const Tabs = ({ tabs, value, onChange }) => <nav className="tabs" aria-label="Sections">{tabs.map(([k, l, badge]) => <button key={k} type="button" aria-current={value === k ? 'page' : undefined} onClick={() => onChange(k)}>{l}{badge ? <b>{badge}</b> : null}</button>)}</nav>;

export function Countdown({ comp, serverTime }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 250); return () => clearInterval(t); }, []);
  if (comp.status === 'setup' || comp.status === 'finished') return <div className="count idle">--:--</div>;
  const ms = comp.status === 'paused' ? comp.remainingMs : comp.endsAt === null ? null : comp.endsAt - serverTime();
  if (ms === null && ['MARKET_OPEN', 'MARKET_CLOSE'].includes(comp.phase)) return <div className="count idle" title="Waiting for the organisers">--:--</div>;
  if (ms === null) return <div className="count idle" title="The organisers move this phase on by hand">No limit</div>;
  const s = Math.max(0, Math.ceil(ms / 1000)), low = s <= 30 && comp.status === 'running';
  return <div className={`count ${low ? 'low' : ''}`} role="timer">{String(Math.floor(s / 60)).padStart(2, '0')}:{String(s % 60).padStart(2, '0')}</div>;
}
export function TopBar({ comp, live, who, onSignOut, children, entry = true }) {
  const p = comp?.phase && phaseInfo(comp.phase), trading = comp?.status === 'running';
  const market = !comp ? null : comp.status !== 'running' ? [STATUS[comp.status], comp.status === 'paused' ? 'warn' : 'off'] : comp.phase === 'MARKET_OPEN' ? ['Market open', 'on'] : entry && ['INITIAL_ORDERS', 'FINAL_EDIT'].includes(comp.phase) ? ['Order entry open', 'on'] : ['Market closed', 'off'];
  return (
    <div className="top">
      <Brand />
      {children}
      {comp && <div className="now">
        <div><div className="k">{comp.status === 'finished' ? 'Competition complete' : comp.day ? `Day ${comp.day} of ${comp.days}` : comp.name}</div><div className="phase">{comp.status === 'finished' ? 'Final results' : p ? p.label : 'Waiting to start'}{trading && p && <small>{p.sim}</small>}</div></div>
        <Countdown comp={comp} serverTime={live.serverTime} />
        <span className={`pill ${market[1]}`}>{market[0]}</span>
      </div>}
      <div className="who"><span className={live?.linked === false ? 'link lost' : 'link'}>{live?.linked === false ? 'Reconnecting…' : 'Live'}</span><strong>{who}</strong><button type="button" className="quiet" onClick={onSignOut}>Sign out</button></div>
    </div>
  );
}
export function PhaseRail({ comp }) {
  if (!comp.phase || comp.status === 'finished') return null;
  const at = PHASE_INDEX[comp.phase];
  return <ol className="rail" aria-label="Trading day progress">{PHASES.map((p, i) => <li key={p.key} className={i < at ? 'done' : i === at ? 'at' : ''} aria-current={i === at ? 'step' : undefined}><span>{p.label}</span></li>)}</ol>;
}

// ---------- charts ----------
/** Fixed colour per asset class (by its position in the competition's list), so a filter never repaints. */
export const CLASS_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
export const classColor = (classes, id) => CLASS_COLORS[classes.findIndex((c) => c.id === id)] ?? '#7f8ea8';

/** Signed bars around a zero line: long to the right, short to the left. rows: [{ key, name, value, share, color }] */
export function AllocationBars({ rows, empty = 'No holdings yet.' }) {
  const shown = rows.filter((r) => r.value);
  if (!shown.length) return <Empty>{empty}</Empty>;
  const hi = Math.max(0, ...shown.map((r) => r.share)), lo = Math.min(0, ...shown.map((r) => r.share)), span = hi - lo || 1, zero = (-lo / span) * 100;
  return <div className="bars">{shown.map((r) => {
    const w = (Math.abs(r.share) / span) * 100;
    return <div key={r.key} className="bar" title={`${r.name}: ${inr(r.value)} (${pct(r.share)} of portfolio)`}><span className="name"><i style={{ background: r.color }} />{r.name}</span><span className="track"><i style={{ left: `${r.share < 0 ? zero - w : zero}%`, width: `${Math.max(w, 0.6)}%`, background: r.color, borderRadius: r.share < 0 ? '4px 0 0 4px' : '0 4px 4px 0' }} />{lo < 0 && <u style={{ left: `${zero}%` }} />}</span><span className="num">{pct(r.share)}</span></div>;
  })}</div>;
}
/** One series over trading days, with crosshair and tooltip. */
export function DayLine({ points, format, label, height = 180 }) {
  const [at, setAt] = useState(null), id = useId(), W = 640, H = height, L = 78, R = 16, T = 14, B = 26;
  if (points.length < 2) return <Empty>The chart appears after the first market close.</Empty>;
  const ys = points.map((p) => p.y), min = Math.min(...ys), max = Math.max(...ys), pad = (max - min || Math.abs(max) * 0.01 || 1) * 0.12, lo = min - pad, hi = max + pad;
  const x = (i) => L + (i / (points.length - 1)) * (W - L - R), y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const move = (e) => { const b = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(points.length - 1, Math.round((((e.clientX - b.left) / b.width) * W - L) / (W - L - R) * (points.length - 1))))); };
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.y)}`).join(''), h = at === null ? null : points[at];
  return (
    <figure className="chart"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={id} onPointerMove={move} onPointerLeave={() => setAt(null)}>
      <title id={id}>{`${label}: ${points.map((p) => `day ${p.x} ${format(p.y)}`).join(', ')}`}</title>
      {[min, (min + max) / 2, max].filter((v, i, a) => a.indexOf(v) === i).map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" /><text x={L - 8} y={y(v) + 4} textAnchor="end">{format(v)}</text></g>)}
      {points.map((p, i) => <text key={p.x} x={x(i)} y={H - 8} textAnchor="middle">{p.x ? `Day ${p.x}` : 'Start'}</text>)}
      {h && <line x1={x(at)} x2={x(at)} y1={T} y2={H - B} className="cross" />}
      <path d={d} className="line" />
      <circle cx={x(at ?? points.length - 1)} cy={y((h ?? points.at(-1)).y)} r="4.5" className="dot" />
    </svg>{h && <div className="tip" style={{ left: `${(x(at) / W) * 100}%` }}><strong>{format(h.y)}</strong> {h.x ? `Day ${h.x}` : 'Start'}</div>}</figure>
  );
}
export function Spark({ values }) {
  const v = values.filter((x) => x != null); if (v.length < 2) return null;
  const lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || 1;
  return <svg className="spark" viewBox="0 0 84 22" aria-hidden="true"><path d={v.map((p, i) => `${i ? 'L' : 'M'}${2 + (i / (v.length - 1)) * 80},${20 - ((p - lo) / r) * 18}`).join('')} className="line" /></svg>;
}
export function download(name, text, type = 'text/csv') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\uFEFF' + text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
