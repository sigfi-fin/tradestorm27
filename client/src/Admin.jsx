import { useCallback, useEffect, useMemo, useState } from 'react';
import { PHASES, PHASE_INDEX, phaseInfo } from '../../shared/phases.js';
import { SIDES, TRAIL_STATUS, intentTrail, quantityLimits } from '../../shared/calc.js';
import { api, useFetch, useLive } from './api.js';
import Pulse from './Pulse.jsx';
import Rounds, { CapitalPrompt, NextStep } from './Rounds.jsx';
import './pulse.css';
import { Act, AllocationBars, DayLine, Empty, Form, Modal, Panel, PhaseRail, Podium, Spark, Stat, Tabs, Tag, TopBar, classColor, download } from './ui.jsx';
import { adjustName, MARGIN, PositionTable, Rivals } from './Team.jsx';
import { SIDE, STATUS, dateTime, inr, pct, price, qty, ret, signed, time, tone } from './format.js';

export default function Admin({ me, onSignOut }) {
  const [list, setList] = useState(null), [id, setId] = useState(() => Number(localStorage.getItem('ts-comp')) || null), [modal, setModal] = useState(null);
  const load = useCallback(async () => { const l = await api('GET', '/admin/competitions').catch(() => []); setList(l); setId((i) => (l.some((c) => c.id === i) ? i : l[0]?.id ?? null)); }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (id) localStorage.setItem('ts-comp', id); }, [id]);
  const picker = <div className="picker"><select aria-label="Competition" value={id ?? ''} onChange={(e) => setId(Number(e.target.value))}>{list?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.mode === 'sandbox' ? ' (sandbox)' : ''}</option>)}</select><button type="button" onClick={() => setModal('new')}>New</button><button type="button" className="quiet" onClick={() => setModal('account')}>Organisers</button></div>;
  return (
    <>
      {id ? <Console key={id} id={id} me={me} picker={picker} onSignOut={onSignOut} reload={load} />
        : <><TopBar who={me.name} onSignOut={onSignOut}>{picker}</TopBar><main className="page"><Panel title="Create your first competition"><p>Start with a sandbox to rehearse with sample data. When you are happy, create the live competition; you can copy settings, assets, prices and news across.</p><button type="button" className="primary" onClick={() => setModal('new')}>Create a competition</button></Panel></main></>}
      {modal === 'new' && <Modal title="New competition" onClose={() => setModal(null)}><Form initial={{ name: 'Trade Storm', mode: 'sandbox', cloneFrom: '' }} submit="Create" fields={[{ key: 'name', label: 'Name' }, { key: 'mode', label: 'Type', type: 'select', options: [['sandbox', 'Sandbox, for testing'], ['live', 'Live competition']], hint: 'Sandbox and live competitions never share teams, orders or results.' }, { key: 'cloneFrom', label: 'Copy settings, assets, prices and news from', type: 'select', options: [['', 'Nothing, start empty'], ...(list ?? []).map((c) => [String(c.id), c.name + (c.mode === 'sandbox' ? ' (sandbox)' : '')])] }]} onSubmit={(v) => api('POST', '/admin/competitions', { ...v, cloneFrom: Number(v.cloneFrom) || undefined })} onDone={async (r) => { await load(); setId(r.id); setModal(null); }} /></Modal>}
      {modal === 'account' && <Organisers me={me} onClose={() => setModal(null)} />}
    </>
  );
}

function Console({ id, me, picker, onSignOut, reload }) {
  const A = `/admin/c/${id}`, live = useLive(`${A}/state`, `/pulse?c=${id}`), s = live.state;
  const [tab, setTab] = useState('control'), [creds, setCreds] = useState(null), [team, setTeam] = useState(null);
  const post = (url, body = {}, method = 'POST') => api(method, `${A}${url}`, body).then((r) => { live.refresh(); return r; });
  if (!s) return <><TopBar who={me.name} live={live} onSignOut={onSignOut}>{picker}</TopBar><Empty>{live.error ?? 'Loading the control centre…'}</Empty></>;
  const teams = s.teams.map((t) => ({ ...t, online: live.online ? live.online.includes(t.id) : t.online })), breached = teams.filter((t) => t.portfolio?.breached);
  const ctx = { A, s: { ...s, teams }, c: s.competition, post, live, setCreds, setTeam, reload };
  const tabs = [['control', 'Market control'], ['rounds', 'Rounds'], ['pulse', 'Market Pulse'], ['monitor', 'Live portfolios', breached.length], ['exposure', 'Exposure'], ['teams', 'Teams'], ['prices', 'Assets and prices'], ['news', 'News'], ['activity', 'Orders and ledger'], ['settings', 'Settings'], ['exports', 'Exports']];
  const View = { control: Control, rounds: Rounds, pulse: Pulse, monitor: Monitor, exposure: Exposure, teams: TeamsTab, prices: Prices, news: NewsTab, activity: Activity, settings: Settings, exports: Exports }[tab];
  return (
    <>
      <TopBar comp={s.competition} live={live} who={me.name} onSignOut={onSignOut}>{picker}</TopBar>
      {s.competition.mode === 'sandbox' && <div className="sandbox">Sandbox competition. Its data is kept apart from every live competition.</div>}
      <PhaseRail comp={s.competition} />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <main className="page">
        {breached.length > 0 && <div className="banner alarm" role="alert"><strong>Margin breach</strong><span>{breached.map((t) => t.name).join(', ')}</span><button type="button" onClick={() => setTeam(breached[0].id)}>Review</button></div>}
        <Back u={s.undo} post={post} />
        <View {...ctx} />
      </main>
      {creds && <Credentials list={creds} onClose={() => setCreds(null)} />}
      {team && <TeamDetail {...ctx} t={teams.find((t) => t.id === team)} onClose={() => setTeam(null)} />}
    </>
  );
}

/** Takes back the organisers' latest step, then the one before it, and so on. Teams never see this. */
function Back({ u, post }) {
  const [open, setOpen] = useState(false), [done, setDone] = useState(null);
  if (!u && !done) return null;
  return <div className="back">{u && <><button type="button" onClick={() => { setDone(null); setOpen(true); }}>↶ Back</button><span>Last step: <strong>{u.label}</strong> <small>{u.actor === 'system' ? 'by the clock, ' : ''}{time(u.at)}</small></span></>}{done && <span className="up" role="status">Taken back: {done}</span>}
    {open && u && <Modal title="Take back this step?" onClose={() => setOpen(false)}><p className="strong">{u.label}</p>{u.notes.length > 0 ? <ul className="msgs">{u.notes.map((n) => <li key={n}>{n}</li>)}</ul> : <p>Everything this step changed goes back to how it was.</p>}
      <div className="row"><Act key={u.id} className="primary big" run={() => post('/undo', { id: u.id })} onDone={(r) => { setOpen(false); setDone(r.label); }}>Take it back</Act><button type="button" className="big" onClick={() => setOpen(false)}>Cancel</button></div><p className="muted small">Press Back again afterwards to take back the step before it.</p></Modal>}</div>;
}
function Control({ A, s, c, post, setTeam }) {
  const active = s.teams.filter((t) => t.active), started = c.status !== 'setup', going = c.status === 'running' || c.status === 'paused';
  const at = c.phase ? PHASE_INDEX[c.phase] : -1, stage = at >= PHASE_INDEX.INTENT_LOCKED ? 'final' : 'initial';
  const got = (k) => active.filter((t) => t[k]).length;
  return (
    <>
      <div className="stats">
        <Stat label="Status" value={STATUS[c.status]} /><Stat label="Active teams" value={active.length} note={`${active.filter((t) => t.online).length} connected now`} />
        <Stat label="Initial submissions" value={`${got('initial')} / ${active.length}`} /><Stat label="Final confirmations" value={`${got('final')} / ${active.length}`} />
        <Stat label="Pending now" value={going && ['INITIAL_ORDERS', 'FINAL_EDIT'].includes(c.phase) ? active.length - got(stage) : '–'} /><Stat label="Today’s execution" value={!started ? '–' : s.executed ? 'Done' : 'Not yet'} />
      </div>
      {!started && <Panel title="Before you start">
        {s.preflight.issues.length ? <><p>Fix these first:</p><ul className="msgs bad">{s.preflight.issues.map((i) => <li key={i}>{i}</li>)}</ul></> : <p>Everything needed is in place. Starting locks prices, capital and trading rules.</p>}
        {s.preflight.notes.length > 0 && <ul className="msgs warn">{s.preflight.notes.map((i) => <li key={i}>{i}</li>)}</ul>}
        <div className="row">{c.mode === 'sandbox' && !s.assets.length && <Act run={() => post('/sample')}>Load sample assets, prices and news</Act>}<Act className="primary" disabled={s.preflight.issues.length > 0} confirm={`Start ${c.mode === 'live' ? 'the live competition' : 'the sandbox'}?`} run={() => post('/start')}>Start competition</Act></div>
      </Panel>}
      {going && <Panel title="Controls" actions={<span className="muted">{c.config.autoAdvance ? 'Phases change automatically when the timer ends' : 'Phases change only when you press the button'}</span>}>
        <div className="row controls">
          <NextStep A={A} s={s} c={c} post={post} />
          {c.status === 'running' ? <Act className="big" run={() => post('/pause')}>Pause</Act> : <Act className="big go" run={() => post('/resume')}>Resume</Act>}
          <span className="split" />{[[-60, '−1 min'], [-15, '−15 s'], [30, '+30 s'], [60, '+1 min'], [300, '+5 min']].map(([sec, l]) => <Act key={sec} run={() => post('/time', { seconds: sec })}>{l}</Act>)}
          <span className="split" /><Act run={() => post('/config', { config: { autoAdvance: !c.config.autoAdvance } }, 'PATCH')}>{c.config.autoAdvance ? 'Switch to manual' : 'Switch to automatic'}</Act>
        </div>
        <ol className="steps">{PHASES.map((p, i) => <li key={p.key} className={i < at ? 'done' : i === at ? 'at' : ''}><b>{p.action}</b><span>{p.sim}</span><span>{c.config.manualResults && i >= PHASE_INDEX.MARKET_OPEN ? 'Waits for you' : c.config.durations[p.key] ? `${c.config.durations[p.key]} s` : c.config.autoAdvance ? 'Passes straight through' : 'No limit'}</span></li>)}</ol>
      </Panel>}
      {going && <Attacks s={s} post={post} />}
      <CapitalPrompt s={s} c={c} post={post} />
      {going && <ExtraNews A={A} s={s} c={c} post={post} />}
      {c.status === 'finished' && <Panel title="Final result"><Podium rows={s.leaderboard} detail={(r) => <>{inr(r.equity)} <em className={tone(r.cumReturn)}>{ret(r.cumReturn)}</em></>} /><p>The winner is <strong>{s.leaderboard.filter((r) => r.rank === 1).map((r) => r.name).join(' and ')}</strong>. Full results are under Exports.</p></Panel>}
      {started && <Leaderboard s={s} c={c} post={post} />}
      <Panel title="Team activity" flush><table className="grid"><thead><tr><th>Team</th><th>Connection</th><th>Order Book</th><th>Final orders</th><th>Last sign-in</th></tr></thead><tbody>{s.teams.map((t) => <tr key={t.id} className={t.active ? '' : 'dim'}><th><button type="button" className="textlink" onClick={() => setTeam(t.id)}>{t.name}</button></th><td><span className={`pill ${t.online ? 'on' : 'off'}`}>{!t.active ? 'Disabled' : t.online ? 'Connected' : 'Offline'}</span></td><td>{t.initial ? `Received ${time(t.initial.at)}` : <span className="muted">Pending</span>}</td><td>{t.final ? `Confirmed ${time(t.final.at)}` : <span className="muted">Pending</span>}</td><td>{dateTime(t.lastLogin)}</td></tr>)}</tbody></table>{!s.teams.length && <Empty>No teams yet. Add them under Teams.</Empty>}</Panel>
    </>
  );
}
/** Who attacks whom after the latest settled round. Teams choose on their own screens; organisers can step in until the news goes out. */
function Attacks({ s, post }) {
  const a = s.attacks; if (!a) return null;
  const left = a.rows.filter((r) => !r.targetId).length, names = s.teams.filter((t) => t.active);
  return <Panel flush title={`Attacks after Round ${a.day}`} actions={<span className="muted">{!a.released ? 'Opens when you release the results' : a.open ? (left ? `${left} still to choose` : 'All chosen') : 'Closed'}</span>}>
    <table className="grid"><thead><tr><th>Place</th><th className="l">Team</th><th>Round result</th><th className="l">Attacks</th></tr></thead><tbody>{a.rows.map((r) => <tr key={r.teamId}><th>{r.place}</th><td className="l">{r.team}</td><td className={tone(r.total)}>{signed(r.total)}</td><td className="l">{a.open ? <Target key={r.targetId} r={r} names={names} run={(targetId) => post('/attacks', { day: a.day, teamId: r.teamId, targetId })} /> : r.target ?? 'Nobody'}</td></tr>)}</tbody></table>
    <p className="note">{a.open ? `Teams choose on their own screens until the Round ${a.day + 1} news goes out. You can also choose or change it here.` : `A team under attack gets one news card in Round ${a.day + 1}, however many teams attack it.`}</p></Panel>;
}
function Target({ r, names, run }) {
  const [pick, setPick] = useState(r.targetId ?? '');
  return <div className="row"><select aria-label={`Team attacked by ${r.team}`} value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Not chosen</option>{names.filter((t) => t.id !== r.teamId).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>{String(pick) !== String(r.targetId ?? '') && <Act className="primary" run={() => run(Number(pick) || null)}>Save</Act>}</div>;
}
const WINNER = { portfolio_value: 'Highest portfolio value', realised_pnl: 'Highest realised P&L', risk_adjusted: 'Best risk-adjusted daily return' };
function Leaderboard({ s, c, post }) {
  const vis = c.config.leaderboard, risk = c.config.winner === 'risk_adjusted';
  return <Panel title="Leaderboard" flush actions={<><span className="muted">Teams see:</span><div className="seg">{[['hidden', 'Nothing'], ['ranks', 'Ranks only'], ['full', 'Ranks and values']].map(([k, l]) => <Act key={k} aria-pressed={vis === k} confirm={k !== 'hidden' && vis !== k ? 'Reveal to all teams?' : undefined} run={() => post('/config', { config: { leaderboard: k } }, 'PATCH')}>{l}</Act>)}</div></>}>
    <table className="grid"><thead><tr><th>Rank</th><th className="l">Team</th><th>Portfolio value</th><th>Last day</th><th>Since start</th><th>Realised P&L</th>{risk && <th>Risk-adjusted</th>}</tr></thead><tbody>{s.leaderboard.map((r) => <tr key={r.teamId}><th>{r.rank}</th><td className="l">{r.name}</td><td>{inr(r.equity)}</td><td className={tone(r.dailyReturn)}>{ret(r.dailyReturn)}</td><td className={tone(r.cumReturn)}>{ret(r.cumReturn)}</td><td className={tone(r.realised)}>{signed(r.realised)}</td>{risk && <td>{r.riskAdj.toFixed(3)}</td>}</tr>)}</tbody></table><p className="note">Winning criterion: {WINNER[c.config.winner].toLowerCase()}.</p></Panel>;
}

/** Live values or any saved end-of-day snapshot, in one shape. */
function useBook({ A, s, live }) {
  const [day, setDay] = useState('live'), [team, setTeam] = useState(''), [snaps, setSnaps] = useState([]);
  useEffect(() => { api('GET', `${A}/snapshots`).then(setSnaps).catch(() => {}); }, [A, live.state?.version]);
  const rows = (day === 'live' ? s.teams.filter((t) => t.portfolio).map((t) => ({ id: t.id, name: t.name, p: t.portfolio })) : snaps.filter((x) => x.day === Number(day)).map((x) => ({ id: x.teamId, name: s.teams.find((t) => t.id === x.teamId)?.name, p: { ...x.data, rank: x.rank } }))).filter((r) => !team || r.id === Number(team));
  const filters = <><select aria-label="Trading day" value={day} onChange={(e) => setDay(e.target.value)}><option value="live">Live now</option>{s.snapshotDays.map((d) => <option key={d} value={d}>{d ? `End of Day ${d}` : 'Start'}</option>)}</select><select aria-label="Team" value={team} onChange={(e) => setTeam(e.target.value)}><option value="">All teams</option>{s.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></>;
  return { rows, filters, snaps, day };
}
const heat = (v) => (v ? { background: `color-mix(in srgb, ${v > 0 ? '#338ced' : '#e66767'} ${Math.min(60, 8 + Math.abs(v) * 0.7)}%, transparent)` } : undefined);

/** A separate commodity total only says something when more than one class counts towards it. */
const rollUp = (s) => s.classes.filter((k) => k.commodity).length > 1;
function Monitor(ctx) {
  const { s, setTeam } = ctx, { rows, filters } = useBook(ctx), [cls, setCls] = useState(''), [asset, setAsset] = useState(''), [unit, setUnit] = useState('pct');
  if (s.competition.status === 'setup') return <Panel title="Live portfolios"><Empty>Portfolios appear once the competition starts.</Empty></Panel>;
  const cols = s.assets.filter((a) => (!cls || a.classId === Number(cls)) && (!asset || a.id === Number(asset)));
  const cell = (r, k) => (!r ? '–' : unit === 'pct' ? pct(k) : inr(r));
  return (
    <>
      <div className="filters">{filters}<select aria-label="Asset class" value={cls} onChange={(e) => { setCls(e.target.value); setAsset(''); }}><option value="">All asset classes</option>{s.classes.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select><select aria-label="Asset" value={asset} onChange={(e) => setAsset(e.target.value)}><option value="">All assets</option>{s.assets.filter((a) => !cls || a.classId === Number(cls)).map((a) => <option key={a.id} value={a.id}>{a.symbol}</option>)}</select><div className="seg"><button type="button" aria-pressed={unit === 'pct'} onClick={() => setUnit('pct')}>% of portfolio</button><button type="button" aria-pressed={unit === 'inr'} onClick={() => setUnit('inr')}>₹</button></div></div>
      <Panel title="Portfolios" flush><table className="grid"><thead><tr><th>Team</th><th>Portfolio value</th><th>Cash balance</th><th>Available cash</th><th>Reserved collateral</th><th>Long</th><th>Short</th><th>Gross</th><th>Net</th><th>Realised P&L</th><th>Unrealised P&L</th><th>Day</th><th>Since start</th></tr></thead><tbody>{rows.map(({ id, name, p }) => <tr key={id}><th><button type="button" className="textlink" onClick={() => setTeam(id)}>{name}</button>{p.breached && <Tag side="short">Breach</Tag>}</th><td>{inr(p.equity)}</td><td>{inr(p.cash)}</td><td className={p.available < 0 ? 'down' : ''}>{inr(p.available)}</td><td>{inr(p.collateral)}</td><td>{inr(p.longValue)}</td><td>{inr(p.shortValue)}</td><td>{inr(p.gross)}</td><td>{inr(p.net)}</td><td className={tone(p.realised)}>{signed(p.realised)}</td><td className={tone(p.unrealised)}>{signed(p.unrealised)}</td><td className={tone(p.dailyReturn)}>{ret(p.dailyReturn)}</td><td className={tone(p.cumReturn)}>{ret(p.cumReturn)}</td></tr>)}</tbody></table></Panel>
      <Panel title="Team by asset" flush><table className="grid heat"><thead><tr><th>Team</th>{cols.map((a) => <th key={a.id} title={a.name}>{a.symbol}</th>)}</tr></thead><tbody>{rows.map(({ id, name, p }) => <tr key={id}><th>{name}</th>{cols.map((a) => { const r = p.rows[a.id], net = r ? r.longValue - r.shortValue : 0; return <td key={a.id} style={heat(r?.netPct)} title={r ? `${name}, ${a.symbol}: ${inr(net)} (${pct(r.netPct)})` : ''}>{cell(net, r?.netPct)}</td>; })}</tr>)}</tbody></table><p className="note">Blue is long, red is short. Percentages are of portfolio value.</p></Panel>
      <Panel title="Team by asset class (net)" flush><table className="grid heat"><thead><tr><th>Team</th>{s.classes.filter((k) => !cls || k.id === Number(cls)).map((k) => <th key={k.id}>{k.name}</th>)}{rollUp(s) && <th>Total commodities</th>}</tr></thead><tbody>{rows.map(({ id, name, p }) => <tr key={id}><th>{name}</th>{[...s.classes.filter((k) => !cls || k.id === Number(cls)).map((k) => p.exposure.classes[k.id]), ...(rollUp(s) ? [p.exposure.commodity] : [])].map((e, i) => <td key={i} style={heat(e?.netPct)}>{cell(e?.net, e?.netPct)}</td>)}</tr>)}</tbody></table></Panel>
    </>
  );
}

function Exposure(ctx) {
  const { s } = ctx, { rows, filters, snaps } = useBook(ctx), [measure, setMeasure] = useState('gross'), [limit, setLimit] = useState(''), [hist, setHist] = useState(() => (rollUp(s) ? 'commodity' : String(s.classes[0]?.id)));
  if (s.competition.status === 'setup') return <Panel title="Exposure"><Empty>Exposure appears once the competition starts.</Empty></Panel>;
  const share = (v, e) => (e > 0 ? (v / e) * 100 : 0), cap = limit === '' ? null : Number(limit);
  const two = (v, k, test) => <td className={test && cap !== null && Math.abs(k) >= cap ? 'over' : ''}>{v ? <>{pct(k)}<small>{inr(v)}</small></> : '–'}</td>;
  const days = s.snapshotDays, name = hist === 'commodity' ? 'Total commodities' : s.classes.find((k) => k.id === Number(hist))?.name;
  const M = { gross: 'Gross', net: 'Net', long: 'Long', short: 'Short' };
  return (
    <>
      <div className="filters">{filters}<div className="seg">{Object.entries(M).map(([k, l]) => <button key={k} type="button" aria-pressed={measure === k} onClick={() => setMeasure(k)}>{l}</button>)}</div><label className="inline">Highlight at or above <input type="number" min="0" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="20" /> %</label></div>
      <Panel title={`${M[measure]} exposure by asset class`} flush><table className="grid two"><thead><tr><th>Team</th>{s.classes.map((k) => <th key={k.id}>{k.name}</th>)}{rollUp(s) && <th>Total commodities</th>}<th>Cash balance</th><th>Available cash</th></tr></thead><tbody>{rows.map(({ id, name: n, p }) => <tr key={id}><th>{n}</th>{[...s.classes.map((k) => [k.id, p.exposure.classes[k.id]]), ...(rollUp(s) ? [['c', p.exposure.commodity]] : [])].map(([k, e]) => <Cell key={k}>{two(e?.[measure], e?.[`${measure}Pct`], true)}</Cell>)}{two(p.cash, share(p.cash, p.equity))}{two(p.available, share(p.available, p.equity))}</tr>)}</tbody></table><p className="note">Gross is long plus short. Net is long minus short. Percentages are of portfolio value, so a long and a short in the same class add up in gross and offset in net.</p></Panel>
      <Panel title="Portfolio totals" flush><table className="grid two"><thead><tr><th>Team</th><th>Portfolio value</th><th>Long</th><th>Short</th><th>Gross</th><th>Net</th></tr></thead><tbody>{rows.map(({ id, name: n, p }) => <tr key={id}><th>{n}</th><td>{inr(p.equity)}</td>{['longValue', 'shortValue', 'gross', 'net'].map((k) => <Cell key={k}>{two(p[k], share(p[k], p.equity))}</Cell>)}</tr>)}</tbody></table></Panel>
      <Panel title={`${M[measure]} exposure at each day’s close`} flush actions={<select aria-label="Asset class for history" value={hist} onChange={(e) => setHist(e.target.value)}>{rollUp(s) && <option value="commodity">Total commodities</option>}{s.classes.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>}><table className="grid"><thead><tr><th>{name}</th>{days.map((d) => <th key={d}>{d ? `Day ${d}` : 'Start'}</th>)}</tr></thead><tbody>{s.teams.map((t) => <tr key={t.id}><th>{t.name}</th>{days.map((d) => { const x = snaps.find((q) => q.teamId === t.id && q.day === d)?.data.exposure, e = hist === 'commodity' ? x?.commodity : x?.classes[hist], v = e?.[`${measure}Pct`]; return <td key={d} className={cap !== null && Math.abs(v) >= cap ? 'over' : ''} title={inr(e?.[measure])}>{v ? pct(v) : '–'}</td>; })}</tr>)}</tbody></table></Panel>
    </>
  );
}
const Cell = ({ children }) => children;

/** One team per line: a name, optionally followed by a username and a password, split by commas or tabs. */
const teamLines = (raw) => (raw ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
  const [name, username, password, ...rest] = line.split(line.includes('\t') ? '\t' : ',').map((x) => x.trim());
  if (rest.length) throw new Error(`"${name}" has too many parts. Write: team name, username, password.`);
  return { name, username, password };
});
function TeamsTab({ s, c, post, setCreds, setTeam }) {
  const [modal, setModal] = useState(null), done = (r) => { setModal(null); if (r?.credentials) setCreds(r.credentials); };
  return (
    <Panel title="Teams" flush actions={<><button type="button" onClick={() => setModal('one')}>Add one team</button><Act run={() => pickFile(SHEETS, (b) => post('/teams/import', b))} onDone={done}>Upload team sheet</Act><button type="button" className="primary" onClick={() => setModal('add')}>Add teams</button></>}>
      <table className="grid"><thead><tr><th>Team</th><th className="l">Username</th><th>Status</th><th>Sign-ins</th><th>Last sign-in</th><th>Actions</th></tr></thead><tbody>{s.teams.map((t) => <tr key={t.id} className={t.active ? '' : 'dim'}><th><button type="button" className="textlink" onClick={() => setTeam(t.id)}>{t.name}</button></th><td className="l">{t.username}</td><td><span className={`pill ${t.online ? 'on' : 'off'}`}>{!t.active ? 'Disabled' : t.online ? 'Connected' : 'Offline'}</span></td><td>{t.loginCount}</td><td>{dateTime(t.lastLogin)}</td>
        <td><div className="row end"><button type="button" onClick={() => setModal(t)}>Edit</button><Act confirm="Issue a new password?" run={() => post(`/teams/${t.id}/password`)} onDone={done}>Reset password</Act><Act confirm={t.active ? 'Sign out and disable?' : undefined} run={() => post(`/teams/${t.id}`, { active: !t.active }, 'PATCH')}>{t.active ? 'Disable' : 'Reactivate'}</Act>{c.status === 'setup' && <Act confirm="Delete this team?" run={() => post(`/teams/${t.id}`, undefined, 'DELETE')}>Delete</Act>}</div></td></tr>)}</tbody></table>
      {!s.teams.length && <Empty>No teams yet. Upload a sheet with the columns Team Name, Userid and Password, or paste a list of names and the site makes a username and password for each.</Empty>}
      {modal === 'add' && <Modal title="Add teams" onClose={() => setModal(null)}><Form submit="Create teams" fields={[{ key: 'names', label: 'One team per line', type: 'textarea', rows: 10, placeholder: 'Team Alpha\nTeam Beta, beta, their-password', hint: 'Write only the names and the site creates a username and password for each. To choose your own, write: team name, username, password. You can paste three columns from Excel.' }]} onSubmit={async (v) => post('/teams', { teams: teamLines(v.names) })} onDone={done} /></Modal>}
      {modal === 'one' && <Modal title="Add one team" onClose={() => setModal(null)}><Form submit="Create team" fields={[{ key: 'name', label: 'Team name' }, { key: 'username', label: 'Username', hint: 'Leave empty to have one created.' }, { key: 'password', label: 'Password', hint: 'At least 8 characters. Leave empty to have one created.' }]} onSubmit={(v) => post('/teams', { teams: [v] })} onDone={done} /></Modal>}
      {modal?.id && <Modal title={`Edit ${modal.name}`} onClose={() => setModal(null)}><Form submit="Save" initial={{ name: modal.name, username: modal.username }} fields={[{ key: 'name', label: 'Team name' }, { key: 'username', label: 'Username' }, { key: 'password', label: 'New password', hint: 'Leave empty to keep the current one. A new one signs the team out everywhere.' }]} onSubmit={(v) => post(`/teams/${modal.id}`, v, 'PATCH')} onDone={done} /></Modal>}
    </Panel>
  );
}
function Credentials({ list, onClose }) {
  const text = list.map((c) => `${c.name}\nUsername: ${c.username}\nPassword: ${c.password}`).join('\n\n'), csv = ['Team,Username,Password', ...list.map((c) => `"${c.name.replaceAll('"', '""')}",${c.username},${c.password}`)].join('\r\n');
  return <Modal title="Sign-in details" onClose={onClose}><p>Save these now. Passwords are stored only in scrambled form, so they cannot be shown again; you can always issue a new one.</p><div className="scroll"><table className="grid creds"><thead><tr><th>Team</th><th className="l">Username</th><th>Password</th></tr></thead><tbody>{list.map((c) => <tr key={c.username}><th>{c.name}</th><td className="l">{c.username}</td><td className="l"><code>{c.password}</code></td></tr>)}</tbody></table></div><div className="row"><button type="button" className="primary" onClick={() => download('trade-storm-credentials.csv', csv)}>Download CSV</button><Act run={() => navigator.clipboard.writeText(text)}>Copy all</Act></div></Modal>;
}
function TeamDetail({ t, s, c, post, onClose }) {
  if (!t) return null;
  const p = t.portfolio, id = `/teams/${t.id}`;
  return (
    <Modal wide title={t.name} onClose={onClose}>
      {!p ? <Empty>This team’s portfolio appears once the competition starts.</Empty> : <>
        <div className="stats"><Stat label="Portfolio value" value={inr(p.equity)} note={`Rank ${p.rank}`} /><Stat label="Since start" value={ret(p.cumReturn)} tone={tone(p.cumReturn)} /><Stat label="Cash balance" value={inr(p.cash)} /><Stat label="Available cash" value={inr(p.available)} tone={p.available < 0 ? 'down' : ''} /><Stat label="Reserved collateral" value={inr(p.collateral)} /><Stat label="Short proceeds held" value={inr(p.restricted)} /></div>
        <div className="scroll"><PositionTable v={p} assets={s.assets} /></div>
        <h3>Allocation by asset class (net)</h3><AllocationBars rows={s.classes.map((k) => ({ key: k.id, name: k.name, value: p.exposure.classes[k.id].net || p.exposure.classes[k.id].gross, share: p.exposure.classes[k.id].netPct, color: classColor(s.classes, k.id) }))} />
        <h3>Corrections</h3><p className="muted">For technical problems only. Every correction needs a reason and is written to the audit log.</p>
        <div className="cols">
          <div><h4>Book a trade at the current price</h4><Form submit="Book trade" initial={{ assetId: String(s.assets[0]?.id), side: 'buy' }} fields={[{ key: 'assetId', label: 'Asset', type: 'select', options: s.assets.map((a) => [String(a.id), a.symbol]) }, { key: 'side', label: 'Side', type: 'select', options: SIDES.map((x) => [x, SIDE[x]]) }, { key: 'qty', label: 'Quantity', type: 'number', min: 1 }, { key: 'reason', label: 'Reason' }]} onSubmit={(v) => post(`${id}/trade`, { ...v, assetId: Number(v.assetId), qty: Number(v.qty) })} onDone={onClose} /></div>
          <div><h4>Adjust cash</h4><Form submit="Adjust cash" fields={[{ key: 'amount', label: 'Amount in ₹ (negative to deduct)', type: 'number', step: '0.01' }, { key: 'reason', label: 'Reason' }]} onSubmit={(v) => post(`${id}/cash`, { amount: Math.round(Number(v.amount) * 100), reason: v.reason })} onDone={onClose} /></div>
          {p.breached && <div><h4>Force a square-off</h4><p className="muted">Covers the largest short first, only as far as needed. Short by {inr(-p.available)}.</p><Form submit="Square off now" fields={[{ key: 'reason', label: 'Reason' }]} onSubmit={(v) => post(`${id}/square-off`, v)} onDone={onClose} /></div>}
        </div>
      </>}
      {c.status === 'setup' && <p className="muted">Username: {t.username}</p>}
    </Modal>
  );
}

const pickFile = (accept, run) => new Promise((ok, no) => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.onchange = async () => { try { ok(await run(await i.files[0].arrayBuffer())); } catch (e) { no(e); } }; i.oncancel = () => ok(null); i.click(); });
const SHEETS = '.csv,.xlsx';

function Prices({ A, s, c, post }) {
  const setup = c.status === 'setup', open = setup && !c.pricesLocked, days = Array.from({ length: c.days + 1 }, (_, d) => d);
  const [edit, setEdit] = useState({}), [modal, setModal] = useState(null), [view, setView] = useState(''), dirty = Object.keys(edit).length, chosen = s.assets.find((a) => a.id === Number(view)) ?? s.assets[0];
  const list = () => Object.entries(edit).map(([k, v]) => { const [a, d] = k.split(':').map(Number); return { assetId: a, day: d, price: v }; });
  const save = (reason) => post('/prices', { prices: list(), reason }, 'PUT').then(() => setEdit({}));
  const fields = [{ key: 'symbol', label: 'Trading symbol' }, { key: 'name', label: 'Name' }, { key: 'classId', label: 'Asset class', type: 'select', options: s.classes.map((k) => [String(k.id), k.name]) }, { key: 'descr', label: 'Description', type: 'textarea', rows: 2, hint: 'Teams can read this.' }, { key: 'shortable', label: 'Can be sold short', type: 'checkbox' }];
  return (
    <>
      <Panel flush title="Price matrix (₹)" actions={<>{dirty > 0 && (setup ? <Act className="primary" run={() => save()}>Save {dirty} change{dirty > 1 ? 's' : ''}</Act> : <button type="button" className="primary" onClick={() => setModal('reason')}>Save {dirty} change{dirty > 1 ? 's' : ''}</button>)}{open && <><button type="button" onClick={() => setModal('asset')}>Add asset</button><Act run={() => pickFile(SHEETS, (b) => post('/prices/import', b))}>Import CSV or Excel</Act></>}<a className="btn" href={`/api${A}/template/prices`}>Export Excel</a>{setup && <Act confirm={open ? 'Lock prices?' : undefined} run={() => post('/prices/lock', { locked: open })}>{open ? 'Lock prices' : 'Unlock prices'}</Act>}</>}>
        <p className="note">{open ? 'Day 0 is the price at which Day 1 orders execute. A price can be at most 20% away from the day before. Teams never receive a price before its market close.' : setup ? 'Prices are locked. Unlock to edit.' : 'Prices were locked at the start. A closing price that is still to come can be corrected with a reason.'}</p>
        <table className="grid matrix"><thead><tr><th>Asset</th>{days.map((d) => <th key={d}>Day {d}</th>)}<th>Path</th><th>Total</th><th>Actions</th></tr></thead><tbody>{s.assets.map((a) => <tr key={a.id} className={a.active ? '' : 'dim'}><th>{a.symbol}<small>{a.name}</small></th>{days.map((d) => { const k = `${a.id}:${d}`, ok = setup ? open : d > c.closedDay && c.status !== 'finished'; return <td key={d} className={d <= c.closedDay && !setup ? 'past' : ''}><input inputMode="decimal" aria-label={`${a.symbol} day ${d}`} disabled={!ok} className={k in edit ? 'edited' : ''} value={edit[k] ?? (a.prices[d] ? a.prices[d] / 100 : '')} onChange={(e) => setEdit((o) => ({ ...o, [k]: e.target.value }))} /></td>; })}<td><Spark values={days.map((d) => a.prices[d])} /></td><td className={tone(a.prices[c.days] - a.prices[0])}>{a.prices[0] && a.prices[c.days] ? ret(a.prices[c.days] / a.prices[0] - 1) : '–'}</td>
          <td><div className="row end">{open && <button type="button" onClick={() => setModal(a)}>Edit</button>}{c.status !== 'finished' && <Act run={() => post(`/assets/${a.id}`, { active: !a.active }, 'PATCH')}>{a.active ? 'Deactivate' : 'Activate'}</Act>}{open && <Act confirm="Delete?" run={() => post(`/assets/${a.id}`, undefined, 'DELETE')}>Delete</Act>}</div></td></tr>)}</tbody></table>
        {!s.assets.length && <Empty>No assets yet. Add them one at a time, or import a sheet with the columns Symbol, Name, Asset Class, Description, Day 0 to Day {c.days}.</Empty>}
      </Panel>
      {chosen && <Panel title="Price path" actions={<select aria-label="Asset to preview" value={chosen.id} onChange={(e) => setView(e.target.value)}>{s.assets.map((a) => <option key={a.id} value={a.id}>{a.symbol}</option>)}</select>}><DayLine label={chosen.name} points={days.filter((d) => chosen.prices[d]).map((d) => ({ x: d, y: chosen.prices[d] }))} format={price} /></Panel>}
      <Panel flush title="Asset classes" actions={setup && <button type="button" onClick={() => setModal('class')}>Add class</button>}><table className="grid"><thead><tr><th>Class</th><th>Counts towards total commodities</th><th>Assets</th><th>Actions</th></tr></thead><tbody>{s.classes.map((k) => <tr key={k.id}><th>{k.name}</th><td>{k.commodity ? 'Yes' : 'No'}</td><td>{s.assets.filter((a) => a.classId === k.id).length}</td><td><div className="row end">{setup && <><button type="button" onClick={() => setModal({ ...k, isClass: true })}>Edit</button><Act confirm="Delete?" run={() => post(`/classes/${k.id}`, undefined, 'DELETE')}>Delete</Act></>}</div></td></tr>)}</tbody></table></Panel>
      {modal === 'reason' && <Modal title="Correct locked prices" onClose={() => setModal(null)}><Form submit="Save prices" fields={[{ key: 'reason', label: 'Reason, for the audit log' }]} onSubmit={(v) => save(v.reason)} onDone={() => setModal(null)} /></Modal>}
      {(modal === 'asset' || modal?.symbol) && <Modal title={modal.symbol ? `Edit ${modal.symbol}` : 'Add asset'} onClose={() => setModal(null)}><Form submit="Save asset" initial={modal.symbol ? { ...modal, classId: String(modal.classId) } : { classId: String(s.classes[0]?.id), shortable: true }} fields={fields} onSubmit={({ symbol, name, classId, descr, shortable }) => post(modal.symbol ? `/assets/${modal.id}` : '/assets', { symbol, name, classId: Number(classId), descr, shortable }, modal.symbol ? 'PATCH' : 'POST')} onDone={() => setModal(null)} /></Modal>}
      {(modal === 'class' || modal?.isClass) && <Modal title={modal.isClass ? 'Edit class' : 'Add class'} onClose={() => setModal(null)}><Form submit="Save class" initial={modal.isClass ? modal : {}} fields={[{ key: 'name', label: 'Name' }, { key: 'commodity', label: 'Counts towards total commodities', type: 'checkbox' }]} onSubmit={({ name, commodity }) => post(modal.isClass ? `/classes/${modal.id}` : '/classes', { name, commodity }, modal.isClass ? 'PATCH' : 'POST')} onDone={() => setModal(null)} /></Modal>}
    </>
  );
}

/** Rewards teams with more of today's cards, picked by the site: one window, every team, a number for each. */
function ExtraNews({ A, s, c, post }) {
  const n = useFetch(`${A}/news`, s.version), [show, setShow] = useState(false), [counts, setCounts] = useState({}), [sent, setSent] = useState('');
  const at = PHASE_INDEX[c.phase], open = ['running', 'paused'].includes(c.status) && at >= PHASE_INDEX.NEWS_RELEASE && at <= PHASE_INDEX.FINAL_EDIT;
  if (!n || !open || !c.config.newsPerTeam) return null;
  const pool = n.cards.filter((x) => x.day === c.day).length, rows = s.teams.filter((t) => t.active).map((t) => { const held = n.allocations.filter((a) => a.day === c.day && a.teamId === t.id).length, left = pool - held; return { ...t, held, left, k: Math.min(counts[t.id] ?? 0, left) }; });
  const picked = rows.filter((r) => r.k > 0), total = picked.reduce((q, r) => q + r.k, 0), words = `${total} card${total > 1 ? 's' : ''} to ${picked.length} team${picked.length > 1 ? 's' : ''}`;
  return <Panel title="Extra news" actions={<span className="muted">Until final orders lock on Day {c.day}</span>}>
    <div className="row"><button type="button" className="primary" onClick={() => { setCounts({}); setSent(''); setShow(true); }}>Give extra news</button>{sent && <span className="up" role="status">{sent}</span>}</div>
    {show && <Modal title={`Extra news for Day ${c.day}`} onClose={() => setShow(false)}><p>Choose how many extra cards each team gets. The site picks them from today’s cards the team has not seen.</p>
      <div className="scroll"><table className="grid"><thead><tr><th>Team</th><th>Has today</th><th>Extra cards</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id} className={r.k ? 'touched' : ''}><th>{r.name}</th><td>{r.held}</td><td><div className="row end stepper"><button type="button" aria-label={`One less for ${r.name}`} disabled={!r.k} onClick={() => setCounts({ ...counts, [r.id]: r.k - 1 })}>−</button><output aria-label={`Extra cards for ${r.name}`}>{r.k}</output><button type="button" aria-label={`One more for ${r.name}`} disabled={r.k >= r.left} onClick={() => setCounts({ ...counts, [r.id]: r.k + 1 })}>+</button></div></td></tr>)}</tbody></table></div>
      <div className="row"><Act key={words} className="primary big" disabled={!total} confirm={`Send ${words}? This is final`} run={async () => { await post('/news/extra', { day: c.day, teams: picked.map((r) => ({ teamId: r.id, count: r.k })) }); setSent(`Sent ${words}.`); setShow(false); }}>{total ? `Send ${words}` : 'Choose a number'}</Act></div><p className="muted small">Each team sees only its own cards. Teams without extra cards are not told.</p></Modal>}
  </Panel>;
}
function NewsTab({ A, s, c, post }) {
  const n = useFetch(`${A}/news`, s.version), [day, setDay] = useState(Math.max(1, c.day)), [modal, setModal] = useState(null);
  if (!n) return <Empty>Loading news…</Empty>;
  const days = Array.from({ length: c.days }, (_, i) => i + 1), cards = n.cards.filter((x) => x.day === day), rel = n.releases.find((r) => r.day === day), alloc = n.allocations.filter((a) => a.day === day), no = Object.fromEntries(cards.map((x, i) => [x.id, i + 1]));
  const fields = [{ key: 'headline', label: 'Headline' }, { key: 'content', label: 'Detailed news', type: 'textarea', rows: 6 }, { key: 'assetId', label: 'Related asset', type: 'select', options: [['', 'None'], ...s.assets.map((a) => [String(a.id), a.symbol])], hint: 'Shown to teams on the card.' }, { key: 'classId', label: 'Related asset class', type: 'select', options: [['', 'None'], ...s.classes.map((k) => [String(k.id), k.name])] }];
  const pack = (v) => ({ day, headline: v.headline, content: v.content, assetId: Number(v.assetId) || null, classId: Number(v.classId) || null });
  return (
    <>
      <div className="filters"><div className="seg">{days.map((d) => <button key={d} type="button" aria-pressed={d === day} onClick={() => setDay(d)}>Day {d}<small> {s.newsCounts[d] ?? 0}</small></button>)}</div><a className="btn" href={`/api${A}/template/news`}>Import template</a><Act run={() => pickFile(SHEETS, (b) => post('/news/import', b))}>Import CSV or Excel</Act></div>
      {day === c.day && <ExtraNews A={A} s={s} c={c} post={post} />}
      <Panel flush title={`Day ${day} news pool`} actions={<>{rel ? <span className="pill on">Released {time(rel.at)}</span> : <span className="muted">{cards.length} of {c.config.newsPerDay} cards</span>}{!rel && <button type="button" onClick={() => setModal('new')}>Add card</button>}</>}>
        <table className="grid news"><thead><tr><th>#</th><th className="l">News</th><th>Related to</th><th>Teams holding it</th><th>Actions</th></tr></thead><tbody>{cards.map((x) => <tr key={x.id}><th>{no[x.id]}</th><td className="l wrap"><strong>{x.headline}</strong><br /><span className="muted">{x.content}</span></td><td>{[s.assets.find((a) => a.id === x.assetId)?.symbol, s.classes.find((k) => k.id === x.classId)?.name].filter(Boolean).join(', ') || '–'}</td><td>{alloc.filter((a) => a.newsId === x.id).length || '–'}</td><td><div className="row end">{!rel && <><button type="button" onClick={() => setModal(x)}>Edit</button><Act confirm="Delete?" run={() => post(`/news/${x.id}`, undefined, 'DELETE')}>Delete</Act></>}</div></td></tr>)}</tbody></table>{!cards.length && <Empty>No cards for this day yet.</Empty>}
      </Panel>
      <Panel flush title={rel ? 'Who received what' : 'Allocation preview'} actions={!rel && <Act disabled={cards.length < c.config.newsPerTeam || !s.teams.length} run={() => post('/news/allocate', { day })}>{alloc.length ? 'Shuffle again' : 'Generate allocation'}</Act>}>
        {alloc.length ? <table className="grid"><thead><tr><th>Team</th>{Array.from({ length: Math.max(c.config.newsPerTeam, ...alloc.map((a) => a.slot + 1)) }, (_, i) => <th key={i}>{i < c.config.newsPerTeam ? `Card ${i + 1}` : `Extra ${i + 1 - c.config.newsPerTeam}`}</th>)}</tr></thead><tbody>{s.teams.map((t) => <tr key={t.id}><th>{t.name}</th>{alloc.filter((a) => a.teamId === t.id).map((a) => <td key={a.slot} className="l wrap">{no[a.newsId]}. {cards.find((x) => x.id === a.newsId)?.headline}</td>)}</tr>)}</tbody></table> : <Empty>{cards.length < c.config.newsPerTeam ? `Add at least ${c.config.newsPerTeam} cards first.` : 'Generate it here to check it, or leave it: it is drawn automatically at release.'}</Empty>}
        <p className="note">{rel ? 'These cards are final. You can still add extra cards for one team until final orders lock.' : 'Teams see nothing until you release the news from Market control. Editing the pool clears the preview.'}</p>
      </Panel>
      {modal && <Modal title={modal === 'new' ? `New card for Day ${day}` : 'Edit card'} onClose={() => setModal(null)}><Form submit="Save card" initial={modal === 'new' ? {} : { ...modal, assetId: String(modal.assetId ?? ''), classId: String(modal.classId ?? '') }} fields={fields} onSubmit={(v) => post(modal === 'new' ? '/news' : `/news/${modal.id}`, pack(v), modal === 'new' ? 'POST' : 'PATCH')} onDone={() => setModal(null)} /></Modal>}
    </>
  );
}

const SOURCE = { submitted: 'Submitted', carried_from_intent: 'Order Book used', none: 'Nothing submitted' };
const detail = (d) => Object.entries(d).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');
function Activity({ A, s }) {
  const a = useFetch(`${A}/activity`, s.version), [view, setView] = useState('intent'), [team, setTeam] = useState('');
  const sym = useMemo(() => Object.fromEntries(s.assets.map((x) => [x.id, x.symbol])), [s.assets]), name = Object.fromEntries(s.teams.map((t) => [t.id, t.name]));
  if (!a) return <Empty>Loading…</Empty>;
  const mine = (r) => !team || (r.teamId ?? r.team_id) === Number(team), text = (o) => Object.entries(o).flatMap(([i, q]) => SIDES.filter((x) => q[x]).map((x) => <Tag key={i + x} side={x}>{SIDE[x]} {qty(q[x])} {sym[i]}</Tag>));
  const pairs = a.orders.filter((o) => o.stage === 'initial' && mine(o)).reverse().map((o) => ({ o, f: a.orders.find((x) => x.stage === 'final' && x.day === o.day && x.teamId === o.teamId) }));
  const trail = intentTrail(a.orders.filter(mine), a.trades, Object.fromEntries(s.assets.map((x) => [x.id, x])), (d) => a.rules[d]).reverse();
  return (
    <>
      <div className="filters"><div className="seg">{[['intent', 'Order Books'], ['orders', 'Order Book and final orders'], ['trail', 'Order Book vs executed'], ['trades', 'Executed trades'], ['settled', 'Settlements'], ['margin', 'Margin events'], ['audit', 'Audit log']].map(([k, l]) => <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>)}</div>{view !== 'intent' && view !== 'audit' && <select aria-label="Team" value={team} onChange={(e) => setTeam(e.target.value)}><option value="">All teams</option>{s.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</div>
      {view === 'intent' && <Rivals s={{ assets: s.assets, disclosures: a.orders.filter((o) => o.stage === 'initial').map((o) => ({ ...o, team: name[o.teamId] })) }} />}
      {view === 'orders' && <Panel flush title="Order Book and final orders"><table className="grid"><thead><tr><th>Day</th><th className="l">Team</th><th className="l">Order Book</th><th className="l">Final orders</th><th className="l">Final source</th><th>Changed</th></tr></thead><tbody>{pairs.map(({ o, f }) => <tr key={`${o.day}${o.teamId}`}><th>Day {o.day}</th><td className="l">{name[o.teamId]}</td><td className="l wrap">{Object.keys(o.orders).length ? text(o.orders) : SOURCE[o.source]}</td><td className="l wrap">{!f ? 'Not locked yet' : Object.keys(f.orders).length ? text(f.orders) : 'No trades'}</td><td className="l">{f ? SOURCE[f.source] : '–'}</td><td>{f ? (JSON.stringify(o.orders) === JSON.stringify(f.orders) ? 'No' : 'Yes') : '–'}</td></tr>)}</tbody></table>{!pairs.length && <Empty>No orders have been locked yet.</Empty>}</Panel>}
      {view === 'trail' && <Panel flush title="Order Book vs executed"><table className="grid"><thead><tr><th>Day</th><th className="l">Team</th><th className="l">Asset</th><th>Side</th><th>Initial</th><th>Allowed</th><th>Confirmed</th><th>Executed</th><th>Change</th><th className="l">Result</th></tr></thead><tbody>{trail.map((r) => <tr key={`${r.day}:${r.teamId}:${r.assetId}:${r.side}`}><th>Day {r.day}</th><td className="l">{name[r.teamId]}</td>{r.side ? <><td className="l">{sym[r.assetId]}</td><td><Tag side={r.side}>{SIDE[r.side]}</Tag></td><td>{qty(r.initial)}</td><td>{r.min == null ? '–' : `${qty(r.min)} to ${qty(r.max)}`}</td><td>{r.final == null ? '–' : r.final || '0'}</td><td>{r.status === 'pending' ? '–' : r.executed || '0'}</td><td>{r.status === 'pending' || r.deviation == null ? '–' : `${r.deviation > 0 ? '+' : r.deviation < 0 ? '−' : ''}${Math.abs(r.deviation).toFixed(1)}%`}</td></> : <td colSpan={7} />}<td className="l">{TRAIL_STATUS[r.status]}</td></tr>)}</tbody></table>{!trail.length && <Empty>No orders have been locked yet.</Empty>}<p className="note">Only organisers see this. Initial quantities are frozen when the initial window closes and can’t be edited by anyone.</p></Panel>}
      {view === 'trades' && <Panel flush title="Executed trades"><table className="grid"><thead><tr><th>Day</th><th className="l">Team</th><th className="l">Asset</th><th>Side</th><th>Quantity</th><th>Price</th><th>Value</th><th>Realised P&L</th><th>Source</th><th>Time</th></tr></thead><tbody>{a.trades.filter(mine).reverse().map((t) => <tr key={t.id}><th>Day {t.day}</th><td className="l">{name[t.teamId]}</td><td className="l">{sym[t.assetId]}</td><td><Tag side={t.side}>{SIDE[t.side]}</Tag></td><td>{qty(t.qty)}</td><td>{price(t.price)}</td><td>{inr(t.value)}</td><td className={tone(t.realised)}>{t.realised ? signed(t.realised) : '–'}</td><td title={t.reason ?? ''}>{{ order: 'Team order', day_end: 'Closed at day end', square_off: 'Square-off', admin: `Correction by ${t.actor}` }[t.source]}</td><td>{time(t.at)}</td></tr>)}</tbody></table>{!a.trades.length && <Empty>No trades yet.</Empty>}</Panel>}
      {view === 'settled' && <><Panel flush title="Round results"><table className="grid"><thead><tr><th>Round</th><th className="l">Team</th><th>Value before</th><th>Normal P&L</th><th>Privileges</th><th>Additional capital</th><th>Net P&L</th><th>Value after</th></tr></thead><tbody>{a.results.filter(mine).reverse().map((r) => <tr key={`${r.day}:${r.teamId}`}><th>{r.day}</th><td className="l">{name[r.teamId]}</td><td>{inr(r.equityBefore)}</td><td className={tone(r.normal)}>{signed(r.normal)}</td><td>{r.extra ? signed(r.extra) : '–'}</td><td className={tone(r.fundPnl)}>{r.deployed ? signed(r.fundPnl) : '–'}</td><td className={tone(r.net)}>{signed(r.net)}</td><td>{inr(r.equityAfter)}</td></tr>)}</tbody></table>{!a.results.length && <Empty>No round has been settled yet.</Empty>}</Panel>
        <Panel flush title="Settlement adjustments"><table className="grid"><thead><tr><th>Round</th><th className="l">Team</th><th className="l">Type</th><th className="l">Asset</th><th>P&L it is based on</th><th>Cash change</th><th>Cash after</th></tr></thead><tbody>{a.adjustments.filter(mine).reverse().map((r) => <tr key={r.id}><th>{r.day}</th><td className="l">{name[r.teamId]}</td><td className="l">{adjustName(r)}</td><td className="l">{sym[r.assetId] ?? '–'}</td><td>{signed(r.base)}</td><td className={tone(r.amount)}>{signed(r.amount)}</td><td>{inr(r.cashAfter)}</td></tr>)}</tbody></table>{!a.adjustments.length && <Empty>No adjustments yet.</Empty>}</Panel>
        <Panel flush title="Additional capital ledger"><table className="grid"><thead><tr><th>Round</th><th className="l">Team</th><th className="l">Asset</th><th>Side</th><th>Quantity</th><th>Entry</th><th>Exit</th><th>P&L</th></tr></thead><tbody>{a.fundTrades.filter(mine).reverse().map((r) => <tr key={r.id}><th>{r.day}</th><td className="l">{name[r.teamId]}</td><td className="l">{sym[r.assetId]}</td><td><Tag side={r.side}>{SIDE[r.side]}</Tag></td><td>{qty(r.qty)}</td><td>{price(r.entry)}</td><td>{price(r.exit)}</td><td className={tone(r.pnl)}>{r.pnl == null ? '–' : signed(r.pnl)}</td></tr>)}</tbody></table>{!a.fundTrades.length && <Empty>No trades with additional capital yet.</Empty>}</Panel></>}
      {view === 'margin' && <Panel flush title="Margin events"><table className="grid"><thead><tr><th>Day</th><th className="l">Team</th><th className="l">Event</th><th className="l">Detail</th><th>Time</th></tr></thead><tbody>{s.marginEvents.filter(mine).map((m) => <tr key={m.id}><th>Day {m.day}</th><td className="l">{name[m.team_id]}</td><td className="l">{MARGIN[m.type]}</td><td className="l wrap">{m.type === 'square_off' ? m.detail.trades.map((t) => `${SIDE[t.side]} ${qty(t.qty)} ${sym[t.assetId]}`).join(', ') : m.type === 'orders_rejected' ? m.detail.errors.join(' ') : `Short by ${inr(-Math.min(m.detail.available, 0))}`}</td><td>{time(m.at)}</td></tr>)}</tbody></table>{!s.marginEvents.length && <Empty>No margin events.</Empty>}</Panel>}
      {view === 'audit' && <Panel flush title="Audit log"><table className="grid"><thead><tr><th>Time</th><th className="l">By</th><th className="l">Action</th><th className="l">Detail</th></tr></thead><tbody>{a.audit.map((x) => <tr key={x.id}><th>{dateTime(x.at)}</th><td className="l">{x.actor}</td><td className="l">{x.type.replaceAll('_', ' ')}</td><td className="l wrap muted">{detail(x.detail)}</td></tr>)}</tbody></table><p className="note">Latest 500 entries; money is in paise. The full log is in the export.</p></Panel>}
    </>
  );
}

function Settings({ s, c, post, reload }) {
  const g = c.config, lock = c.status !== 'setup', init = () => ({ name: c.name, ...g, initialCapital: g.initialCapital / 100, extraCap: g.extraCap / 100, durations: { ...g.durations } });
  const [v, setV] = useState(init), [saved, setSaved] = useState(false);
  const set = (k, x) => { setSaved(false); setV((o) => ({ ...o, [k]: x })); };
  const num = (k, label, locked = true, hint) => <label key={k}><span>{label}</span><input type="number" min="0" disabled={locked && lock} value={v[k]} onChange={(e) => set(k, e.target.value === '' ? '' : Number(e.target.value))} />{hint && <small>{hint}</small>}</label>;
  const sel = (k, label, options, locked, hint) => <label key={k}><span>{label}</span><select disabled={locked && lock} value={String(v[k])} onChange={(e) => set(k, { true: true, false: false }[e.target.value] ?? e.target.value)}>{options.map(([a, b]) => <option key={String(a)} value={String(a)}>{b}</option>)}</select>{hint && <small>{hint}</small>}</label>;
  const save = async () => { const { name, ...config } = v; config.initialCapital = Math.round(v.initialCapital * 100); config.extraCap = Math.round(v.extraCap * 100); await post('/config', { name, config }, 'PATCH'); await reload(); setSaved(true); };
  const limit = quantityLimits(1000, Number(v.deviationPct) || 0);
  const perDay = PHASES.reduce((q, p) => q + (Number(v.durations[p.key]) || 0), 0);
  return (
    <>
      {lock && <p className="muted">The competition has started, so capital, days, news counts and trading rules are fixed. Timings and visibility can still change; a new duration applies from the next time that phase begins.</p>}
      <div className="cols">
        <Panel title="Competition" className="form"><label><span>Name</span><input value={v.name} onChange={(e) => set('name', e.target.value)} /></label>{num('initialCapital', 'Starting capital per team (₹)')}{num('days', 'Trading days')}{num('plannedTeams', 'Number of teams planned')}{num('plannedAssets', 'Number of assets planned')}{num('newsPerDay', 'News cards per day')}{num('newsPerTeam', 'News cards per team per day')}</Panel>
        <Panel title="Trading rules" className="form">{num('collateralPct', 'Short-selling collateral (%)', true, 'Of the market value of all open shorts. At least 100.')}{sel('allowShort', 'Short selling', [[true, 'Allowed'], [false, 'Not allowed']], true)}{sel('closeShortsDaily', 'Open shorts at the market close', [[true, 'Close all of them automatically'], [false, 'Carry them to the next day']], true)}{num('maxAssetPct', 'Largest position in one asset (% of portfolio)', true, '0 means no limit.')}{num('maxOrderQty', 'Largest single order (units)', true, '0 means no limit.')}{sel('marginPolicy', 'If a team breaches margin at the close', [['auto', 'Square off automatically'], ['manual', 'Alert organisers to decide']])}{sel('unconfirmedPolicy', 'If a team does not confirm final orders', [['intent', 'Execute its Order Book'], ['none', 'Make no trades that day']])}</Panel>
        <Panel title="Changes between Order Book and final orders" className="form">{num('deviationPct', 'Largest change allowed (%)', true, `0 to 100. An initial order of 1,000 can become ${limit.min.toLocaleString('en-IN')} to ${limit.max.toLocaleString('en-IN')}.`)}{sel('allowNewOrders', 'Assets that were not in the Order Book', [[false, 'Limited, as set below'], [true, 'No limit']], true)}{!v.allowNewOrders && <>{num('extraAssets', 'Extra assets a team can add', true, '0 means none.')}{num('extraCap', 'Largest value of extra assets (₹)')}{sel('extraCapTotal', 'That value applies to', [[false, 'Each extra asset'], [true, 'All extra assets together']], true)}{sel('extraShort', 'Shorting an extra asset', [[true, 'Allowed'], [false, 'Not allowed']], true)}</>}{sel('allowCancel', 'Cancelling an initial order', [[false, 'Not allowed'], [true, 'Allowed']], true)}{sel('allowReversal', 'Reversing direction', [[false, 'Not allowed'], [true, 'Allowed']], true, 'For example, from buying to selling. The limit above still applies to the quantity.')}</Panel>
        <Panel title="Visibility and winner" className="form">{sel('leaderboard', 'Teams see on the leaderboard', [['hidden', 'Nothing'], ['ranks', 'Ranks only'], ['full', 'Ranks and values']])}{sel('winner', 'Winning criterion', Object.entries(WINNER))}{sel('manualResults', 'Settling a round and showing its results', [[true, 'When an organiser confirms'], [false, 'Automatic, with the timer']], true)}{sel('autoAdvance', 'Phase changes', [[true, 'Automatic, when the timer ends'], [false, 'Manual, by an organiser']])}</Panel>
        <Panel title="Real-time length of each phase (seconds)" className="form">{PHASES.map((p) => <label key={p.key} className="line"><span>{p.label}<small> {p.sim}</small></span><input type="number" min="0" value={v.durations[p.key]} onChange={(e) => set('durations', { ...v.durations, [p.key]: e.target.value === '' ? '' : Number(e.target.value) })} /></label>)}<small>{(perDay / 60).toFixed(1)} minutes per day, {Math.round((perDay * v.days) / 60)} minutes for {v.days} days. Zero passes straight through in automatic mode and waits for you in manual mode.</small></Panel>
      </div>
      <div className="row"><Act className="primary big" run={save}>Save settings</Act>{saved && <span className="up">Saved</span>}{c.mode === 'sandbox' && c.status !== 'setup' && <Act confirm="Erase all sandbox results?" run={() => post('/reset')}>Reset this sandbox</Act>}</div>
      <p className="muted">Brokerage, transaction charges, market impact and slippage are zero by design.</p>
    </>
  );
}
const DATA = ['Teams', 'Assets', 'Price matrix', 'News', 'News allocations', 'Order Book', 'Final orders', 'Order changes', 'Order Book vs executed', 'Executed trades', 'Round results', 'Settlement adjustments', 'Extra Capital ledger', 'Daily holdings', 'Class allocations', 'Daily portfolios', 'Rankings', 'Margin events', 'Admin log'];
function Exports({ A }) {
  return <><Panel title="Everything in one Excel workbook"><p>One sheet per dataset, ready for judging and bonus-point checks.</p><a className="btn primary" href={`/api${A}/export`}>Download Excel workbook</a></Panel><Panel title="Single datasets as CSV"><div className="row">{DATA.map((d) => <a key={d} className="btn" href={`/api${A}/export?sheet=${encodeURIComponent(d)}`}>{d}</a>)}</div></Panel><Panel title="Full backup"><p>A complete copy of every competition, for recovery. It contains future prices and scrambled passwords, so keep it private. Take one before the event and after each trading day.</p><a className="btn" href="/api/admin/backup">Download backup</a></Panel></>;
}
function Organisers({ me, onClose }) {
  const [list, setList] = useState([]), [made, setMade] = useState(null), [ok, setOk] = useState(false), load = () => api('GET', '/admin/admins').then(setList);
  useEffect(() => { load(); }, []);
  return <Modal title="Organiser accounts" onClose={onClose}><table className="grid"><tbody>{list.map((a) => <tr key={a.id}><th>{a.username}</th><td>{a.username === me.name ? 'You' : <Act confirm="Remove?" run={() => api('DELETE', `/admin/admins/${a.id}`).then(load)}>Remove</Act>}</td></tr>)}</tbody></table>
    {made && <p className="msgs warn">Username <code>{made.username}</code>, password <code>{made.password}</code>. Save it now; it is not shown again.</p>}
    <div className="cols"><div><h3>Add an organiser</h3><Form submit="Create account" fields={[{ key: 'username', label: 'Username' }]} onSubmit={(v) => api('POST', '/admin/admins', v)} onDone={(r) => { setMade(r); load(); }} /></div><div><h3>Change your password</h3><Form submit="Change password" fields={[{ key: 'password', label: 'New password', type: 'password', hint: 'At least 10 characters.' }]} onSubmit={(v) => api('POST', '/admin/password', v)} onDone={() => setOk(true)} />{ok && <p className="up">Password changed.</p>}</div></div></Modal>;
}
