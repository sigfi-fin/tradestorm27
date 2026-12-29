import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SIDES, compareOrders, evaluateOrders, quantityLimits, sideRule, exposures, normaliseOrders, valuePortfolio } from '../../shared/calc.js';
import { phaseInfo } from '../../shared/phases.js';
import { api, useLive } from './api.js';
import { AllocationBars, DayLine, Empty, Panel, PhaseRail, Stat, Tabs, Tag, TopBar, classColor } from './ui.jsx';
import { SIDE, inr, pct, price, qty, ret, signed, time, tone } from './format.js';

const CLIENT = Math.random().toString(36).slice(2);
const same = (a, b) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

export default function Team({ onSignOut }) {
  const live = useLive('/team/state', '/pulse'), s = live.state;
  const [tab, setTab] = useState('trade'), [seen, setSeen] = useState(0);
  const newsToday = s?.news.filter((n) => n.day === s.competition.day) ?? [];
  if (!s) return <><TopBar live={live} who="" onSignOut={onSignOut} /><Empty>{live.error ?? 'Loading your terminal…'}</Empty></>;
  const c = s.competition, unread = newsToday.length && seen !== c.day && c.status !== 'finished' ? newsToday.length : 0;
  const tabs = [['trade', 'Trade'], ['news', 'News', tab === 'news' ? 0 : unread], ['rivals', 'Competitor intelligence'], ['portfolio', 'Portfolio'], ['ledger', 'Trade history'], ...(s.leaderboard ? [['board', 'Leaderboard']] : [])];
  const open = (t) => { setTab(t); if (t === 'news') setSeen(c.day); };
  return (
    <>
      <TopBar comp={c} live={live} who={s.team.name} onSignOut={onSignOut} />
      {c.mode === 'sandbox' && <div className="sandbox">Practice sandbox. Nothing here counts towards the live competition.</div>}
      <PhaseRail comp={c} />
      <Tabs tabs={tabs} value={tab} onChange={open} />
      <main className="page">
        {c.status === 'setup' ? <Panel title={c.name}><Empty>The competition has not started. This page will come alive when SIGFi opens Day 1.</Empty></Panel>
          : tab === 'trade' ? <Trade key={c.day} s={s} live={live} news={newsToday} onNews={() => open('news')} />
            : tab === 'news' ? <News s={s} /> : tab === 'rivals' ? <Rivals s={s} /> : tab === 'portfolio' ? <Portfolio s={s} /> : tab === 'board' && s.leaderboard ? <Board s={s} /> : <Ledger s={s} />}
      </main>
    </>
  );
}

function useOrders(s, live) {
  const { orderStage: stage, orders: srv, competition: c } = s, day = c.day;
  const base = stage === 'final' ? srv.final.draft?.orders ?? srv.final.submitted?.orders ?? srv.initial.locked?.orders ?? {}
    : stage === 'initial' ? srv.initial.draft?.orders ?? srv.initial.submitted?.orders ?? {}
      : srv.final.locked?.orders ?? srv.initial.locked?.orders ?? srv[c.phase === 'FINAL_EDIT' ? 'final' : 'initial'].draft?.orders ?? {};
  const [local, setLocal] = useState(null), [saving, setSaving] = useState('');
  const timer = useRef(), seq = useRef(0), key = `${day}:${stage}`, was = useRef(key);
  // A new window starts from the server's copy.
  useEffect(() => { if (was.current !== key) { was.current = key; clearTimeout(timer.current); seq.current++; setLocal(null); setSaving(''); } }, [key]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const orders = local ?? base;
  const flush = useCallback(async (o) => {
    const n = ++seq.current; setSaving('Saving draft…');
    try { await api('PUT', '/team/draft', { day, stage, orders: normaliseOrders(o), client: CLIENT }); if (n === seq.current) { setSaving('Draft saved'); live.refresh(); } }
    catch (e) { if (n === seq.current) { setSaving(e.status === 0 ? 'Draft not saved. Retrying…' : e.message); if (e.status === 0) timer.current = setTimeout(() => flush(o), 2500); } }
  }, [day, stage]); // eslint-disable-line
  // Once the server holds exactly what is on screen, follow the server again (a teammate may be editing too).
  useEffect(() => { if (local && saving === 'Draft saved' && same(normaliseOrders(local), base)) setLocal(null); }, [local, saving, base]);
  const set = (id, side, v) => {
    const o = { ...orders, [id]: { ...orders[id], [side]: v } }; if (!v) delete o[id][side]; if (!Object.keys(o[id]).length) delete o[id];
    setLocal(o); setSaving('Editing…'); clearTimeout(timer.current); timer.current = setTimeout(() => flush(o), 450);
  };
  const replace = (o) => { setLocal(o); clearTimeout(timer.current); flush(o); };
  return { stage, orders: useMemo(() => normaliseOrders(orders), [orders]), set, replace, saving, stop: () => clearTimeout(timer.current), sent: () => { seq.current++; setSaving('Draft saved'); } };
}

function Trade({ s, live, news, onNews }) {
  const c = s.competition, daily = c.rules.closeShortsDaily, O = useOrders(s, live), { stage, orders } = O;
  const assets = useMemo(() => Object.fromEntries(s.assets.map((a) => [a.id, a])), [s.assets]);
  const prices = useMemo(() => Object.fromEntries(s.assets.map((a) => [a.id, a.price])), [s.assets]);
  // After execution the orders are already in the holdings, so nothing further is proposed.
  const done = c.closedDay === c.day || c.phase === 'MARKET_OPEN' || c.status === 'finished';
  const active = done ? {} : orders;
  const ev = useMemo(() => evaluateOrders(s.account, active, prices, assets, c.rules), [s.account, active, prices, assets, c.rules]);
  // Final editing is judged against the frozen initial orders, never against later edits.
  const first = stage === 'final' ? s.orders.initial.locked?.orders ?? {} : null;
  const dev = useMemo(() => (first ? compareOrders(first, active, assets, c.rules) : { ok: true, errors: [], assetErrors: {}, rows: [] }), [first, active, assets, c.rules]);
  const ok = ev.ok && dev.ok, problems = [...new Set([...dev.errors, ...ev.errors])];
  const [msg, setMsg] = useState(null), [busy, setBusy] = useState(false);
  const submitted = stage && s.orders[stage].submitted, upToDate = submitted && same(submitted.orders, orders);
  const send = async () => {
    setBusy(true); setMsg(null); O.stop();
    try { await api('POST', '/team/submit', { day: c.day, stage, orders, client: CLIENT }); O.sent(); setMsg(null); live.refresh(); } catch (e) { setMsg(e.message); live.refresh(); }
    setBusy(false);
  };
  const x = exposures(ev.after, assets, s.classes), v = ev.after, b = ev.before, count = Object.keys(orders).length;
  const range = (a, side) => { const q = first?.[a.id]?.[side]; if (!q) return null; const l = quantityLimits(q, c.rules.deviationPct); return <small className="lim">{l.min === l.max ? qty(l.min) : `${qty(l.min)}–${qty(l.max)}`}</small>; };
  // A barred box stays usable while it holds a number, so the number can be removed.
  const barred = (a, side) => first && !active[a.id]?.[side] && ['new', 'reversal'].includes(sideRule(first[a.id], side, c.rules));
  const input = (a, side, off) => <td className="q"><input inputMode="numeric" aria-label={`${SIDE[side]} ${a.symbol}`} className={side} disabled={!stage || off || barred(a, side)} value={active[a.id]?.[side] ?? ''} placeholder={off || !stage || barred(a, side) ? '' : '0'}
    onChange={(e) => { const t = e.target.value.replace(/\D/g, '').slice(0, 9); O.set(a.id, side, Number(t)); }} />{range(a, side)}</td>;
  return (
    <>
      <div className={`banner ${stage ? 'go' : ''}`}><strong>{c.status === 'finished' ? 'The competition has finished.' : c.status === 'paused' ? 'The competition is paused.' : phaseInfo(c.phase).label}</strong><span>{c.status === 'running' ? phaseInfo(c.phase).hint : c.status === 'paused' ? 'The clock is frozen for everyone. Your draft is safe.' : 'Final portfolios are shown below.'}</span></div>
      {news.length > 0 && !done && <div className="ticker">{news.map((n) => <button type="button" key={n.id} onClick={onNews} title={n.content}><small>{n.asset ?? n.assetClass ?? 'Market'}</small>{n.headline}</button>)}</div>}
      <div className="terminal">
        <div className="stack">
        <Panel title={stage === 'final' ? 'Final orders' : 'Order entry'} flush actions={<span className="muted">{stage ? O.saving : 'Order entry is closed'}</span>}>
          <table className={`orders ${daily ? 'daily' : ''}`}><thead><tr><th>Asset</th><th>Price</th><th>Long</th><th>Short</th><th>Value</th><th>Buy</th><th>Sell</th><th>Short</th>{!daily && <th>Cover</th>}<th>Order value</th><th>New qty</th><th>New value</th><th>Share</th></tr></thead>
            <tbody>{s.classes.filter((k) => s.assets.some((a) => a.classId === k.id)).map((k) => <Fragment key={k.id}>
              <tr className="group"><th colSpan={daily ? 12 : 13}><i style={{ background: classColor(s.classes, k.id) }} />{k.name}</th></tr>
              {s.assets.filter((a) => a.classId === k.id).map((a) => {
                const p = b.rows[a.id], n = v.rows[a.id], o = active[a.id] ?? {}, amount = SIDES.reduce((q, sd) => q + (o[sd] ?? 0) * a.price, 0), errs = [...new Set([...(dev.assetErrors[a.id] ?? []), ...(ev.assetErrors[a.id] ?? [])])];
                return <Fragment key={a.id}><tr className={amount ? 'touched' : ''}>
                  <th title={a.descr}><b>{a.symbol}</b><small>{a.name}{!a.active && ' (inactive)'}</small></th><td>{price(a.price)}</td><td>{qty(p?.long)}</td><td className={p?.short ? 'down' : ''}>{qty(p?.short)}</td><td>{p ? inr(p.longValue - p.shortValue) : '–'}</td>
                  {input(a, 'buy', !a.active)}{input(a, 'sell', !p?.long)}{input(a, 'short', !a.active || !a.shortable || !c.rules.allowShort)}{!daily && input(a, 'cover', !p?.short)}
                  <td>{amount ? inr(amount) : '–'}</td><td className={n?.short ? 'down' : ''}>{n ? (n.short ? `−${qty(n.short)}` : qty(n.long)) : '–'}</td><td>{n ? inr(n.longValue - n.shortValue) : '–'}</td><td>{n ? pct(n.netPct) : '–'}</td>
                </tr>{errs.length > 0 && <tr className="rowerr"><td colSpan={daily ? 12 : 13}>{errs.join(' ')}</td></tr>}</Fragment>;
              })}</Fragment>)}</tbody></table>
        </Panel>
        {first && <Limits s={s} dev={dev} />}
        </div>
        <aside>
          <Panel title="Order summary">
            <dl className="sum">
              <dt>Portfolio value now</dt><dd>{inr(b.equity)}</dd>
              <dt>Available cash now</dt><dd>{inr(b.available)}</dd>
              <dt className="gap">Purchases</dt><dd className="gap">{inr(ev.totals.buy)}</dd>
              <dt>Sales</dt><dd>{inr(ev.totals.sell)}</dd>
              <dt>Short sales</dt><dd>{inr(ev.totals.short)}</dd>
              {!daily && <><dt>Cost to cover shorts</dt><dd>{inr(ev.totals.cover)}</dd></>}
              <dt className="gap">Collateral required</dt><dd className="gap">{inr(v.collateral)}</dd>
              <dt>Short proceeds held</dt><dd>{inr(v.restricted)}</dd>
              <dt>Cash left to use</dt><dd className={`strong ${v.available < 0 ? 'down' : ''}`}>{inr(v.available)}</dd>
              <dt>Portfolio value after</dt><dd className="strong">{inr(v.equity)}</dd>
            </dl>
            {problems.length > 0 && <ul className="msgs bad" role="alert">{problems.slice(0, 4).map((e) => <li key={e}>{e}</li>)}</ul>}
            {daily && ev.totals.short > 0 && <p className="muted small">Shorts are closed automatically at today’s closing price.</p>}
            {ev.warnings.map((w) => <p key={w} className="msgs warn">{w}</p>)}
            {stage && <>
              <button type="button" className={`primary big ${upToDate ? 'ok' : ''}`} disabled={busy || !ok || upToDate} onClick={send}>{busy ? 'Sending…' : upToDate ? (stage === 'initial' ? 'Intent submitted' : 'Final orders confirmed') : stage === 'initial' ? 'Submit Intent' : 'Confirm Final Orders'}</button>
              {msg && <p className="err" role="alert">{msg}</p>}
              <p className="muted small">{upToDate ? `Received at ${time(submitted.at)}. You can still change it until the timer ends.` : submitted ? `You have changes that are not submitted. Your ${time(submitted.at)} version stands until you submit again.`
                : stage === 'initial' ? `Not submitted yet. Drafts are saved but do not count.${c.rules.allowNewOrders ? '' : ' Anything you leave out now cannot be traded later today.'}` : c.unconfirmedPolicy === 'intent' ? 'Not confirmed yet. If you do not confirm before the timer ends, your initial orders will go ahead unchanged.' : 'Not confirmed yet. If you do not confirm before the timer ends, you will make no trades today.'}</p>
              {first ? !same(first, orders) && <button type="button" className="quiet" onClick={() => O.replace(first)}>Back to my initial orders</button> : count > 0 && <button type="button" className="quiet" onClick={() => O.replace({})}>Clear all orders</button>}
            </>}
            {!stage && !done && c.status === 'running' && <p className="muted small">{s.orders.final.locked ? (count ? `${count} asset${count > 1 ? 's' : ''} in your locked final orders.` : 'You have no final orders today.') : s.orders.initial.submitted ? 'Your initial intentions are recorded.' : 'You did not submit initial intentions.'}</p>}
          </Panel>
          <Panel title={count && !done ? 'Allocation after orders' : 'Allocation'}>
            <AllocationBars rows={[...s.classes.map((k) => ({ key: k.id, name: k.name, value: x.classes[k.id].net || x.classes[k.id].gross, share: x.classes[k.id].netPct, color: classColor(s.classes, k.id) })), { key: 'cash', name: 'Cash, less short proceeds', value: v.ownCash, share: v.equity > 0 ? (v.ownCash / v.equity) * 100 : 0, color: '#7f8ea8' }]} />
          </Panel>
        </aside>
      </div>
    </>
  );
}

function Limits({ s, dev }) {
  const { deviationPct, allowNewOrders } = s.competition.rules, none = !Object.keys(s.orders.initial.locked?.orders ?? {}).length;
  return <Panel flush title="How far you can change each order" actions={<span className="muted">Up to {deviationPct}% from your initial quantity</span>}>
    {none && !allowNewOrders && <p className="msgs warn">You did not submit any initial orders, so you cannot trade today.</p>}
    <table className="grid limits"><thead><tr><th>Asset</th><th>Initial</th><th>Min</th><th>Max</th><th>Now</th><th>Change</th><th>Room left</th></tr></thead>
      <tbody>{s.assets.flatMap((a) => {
        const rows = dev.rows.filter((r) => r.assetId === a.id);
        if (!rows.length) return [<tr key={a.id} className="dim"><th>{a.symbol}</th><td>0</td><td colSpan={5}>{allowNewOrders ? 'No initial order. You can add one.' : 'No initial order, so no trade today'}</td></tr>];
        return rows.map((r) => { const inside = r.min !== null && r.final >= r.min && r.final <= r.max; return <tr key={a.id + r.side}><th>{a.symbol} <Tag side={r.side}>{SIDE[r.side]}</Tag></th><td>{r.initial ? qty(r.initial) : '0'}</td><td>{r.min === null ? '–' : qty(r.min)}</td><td>{r.max === null ? '–' : qty(r.max)}</td><td className={r.status.endsWith('barred') || r.status === 'outside' ? 'down strong' : 'strong'}>{r.final ? qty(r.final) : '0'}</td>
          <td>{r.deviation === null ? '–' : `${r.deviation > 0 ? '+' : r.deviation < 0 ? '−' : ''}${Math.abs(r.deviation).toFixed(1)}%`}</td><td>{r.min === null ? '–' : inside ? `−${r.final - r.min ? qty(r.final - r.min) : 0} / +${r.max - r.final ? qty(r.max - r.final) : 0}` : <span className="down">Outside</span>}</td></tr>; });
      })}</tbody></table>
  </Panel>;
}

function News({ s }) {
  const days = [...new Set(s.news.map((n) => n.day))];
  if (!days.length) return <Panel title="Your news"><Empty>No news has been released yet.</Empty></Panel>;
  return days.map((d) => <section key={d}><h2 className="day">Day {d}{d === s.competition.day && s.competition.status !== 'finished' ? ' (today)' : ''}</h2><div className="cards">{s.news.filter((n) => n.day === d).map((n) => <article key={n.id}><small>{[n.asset, n.assetClass].filter(Boolean).join(' · ') || 'Market'}</small><h3>{n.headline}</h3><p>{n.content}</p></article>)}</div></section>);
}

export function Rivals({ s }) {
  const days = [...new Set(s.disclosures.map((d) => d.day))].sort((a, b) => b - a), [pick, setPick] = useState(null), day = pick ?? days[0], [view, setView] = useState('team');
  if (!days.length) return <Panel title="Competitor intelligence"><Empty>Every team’s intended trades appear here once SIGFi reveals them.</Empty></Panel>;
  const rows = s.disclosures.filter((d) => d.day === day), used = s.assets.filter((a) => rows.some((r) => r.orders[a.id]));
  const chips = (o) => SIDES.filter((x) => o?.[x]).map((x) => <Tag key={x} side={x}>{SIDE[x]} {qty(o[x])}</Tag>);
  return (
    <Panel flush title="Competitor intelligence" actions={<><select aria-label="Day" value={day} onChange={(e) => setPick(Number(e.target.value))}>{days.map((d) => <option key={d} value={d}>Day {d}</option>)}</select><div className="seg"><button type="button" aria-pressed={view === 'team'} onClick={() => setView('team')}>By team</button><button type="button" aria-pressed={view === 'asset'} onClick={() => setView('asset')}>By asset</button></div></>}>
      <p className="note">Intended trades as submitted in the initial window. Teams may have changed them since; final orders stay private.</p>
      {!used.length ? <Empty>No team disclosed a trade on this day.</Empty> : view === 'team'
        ? <table className="grid"><thead><tr><th>Team</th>{used.map((a) => <th key={a.id} title={a.name}>{a.symbol}</th>)}</tr></thead><tbody>{rows.map((r) => <tr key={r.teamId} className={r.teamId === s.team?.id ? 'me' : ''}><th>{r.team}{r.teamId === s.team?.id && ' (you)'}</th>{r.source === 'none' || !Object.keys(r.orders).length ? <td colSpan={used.length} className="muted">{r.source === 'none' ? 'No submission' : 'No trades'}</td> : used.map((a) => <td key={a.id}>{chips(r.orders[a.id])}</td>)}</tr>)}</tbody></table>
        : <table className="grid"><thead><tr><th>Asset</th>{SIDES.map((x) => <th key={x}>Total {SIDE[x].toLowerCase()}</th>)}<th>Net units</th><th>Teams</th></tr></thead><tbody>{used.map((a) => { const t = (x) => rows.reduce((q, r) => q + (r.orders[a.id]?.[x] ?? 0), 0), net = t('buy') + t('cover') - t('sell') - t('short'); return <tr key={a.id}><th>{a.symbol}<small>{a.name}</small></th>{SIDES.map((x) => <td key={x}>{qty(t(x))}</td>)}<td className={tone(net)}>{net > 0 ? '+' : net < 0 ? '−' : ''}{qty(Math.abs(net))}</td><td>{rows.filter((r) => r.orders[a.id]).map((r) => <div key={r.teamId} className="who-line">{r.team} {chips(r.orders[a.id])}</div>)}</td></tr>; })}</tbody></table>}
    </Panel>
  );
}

export function PositionTable({ v, assets }) {
  const rows = Object.entries(v.rows);
  if (!rows.length) return <Empty>No open positions.</Empty>;
  return <table className="grid"><thead><tr><th>Asset</th><th>Position</th><th>Quantity</th><th>Average price</th><th>Price now</th><th>Market value</th><th>Unrealised P&L</th><th>Share</th></tr></thead><tbody>{rows.map(([id, r]) => { const a = assets.find((q) => q.id === Number(id)), pnl = r.longPnl + r.shortPnl; return <tr key={id}><th>{a?.symbol}<small>{a?.name}</small></th><td><Tag side={r.short ? 'short' : 'buy'}>{r.short ? 'Short' : 'Long'}</Tag></td><td>{qty(r.short || r.long)}</td><td>{price(r.short ? r.avgShort : r.avgCost)}</td><td>{price(r.price)}</td><td>{inr(r.longValue - r.shortValue)}</td><td className={tone(pnl)}>{signed(pnl)}</td><td>{pct(r.netPct)}</td></tr>; })}</tbody></table>;
}
export const MARGIN = { breach: 'Margin breach', square_off: 'Forced square-off', insolvent: 'Still short of cash after square-off', orders_rejected: 'Orders rejected at execution' };
function Portfolio({ s }) {
  const c = s.competition, v = valuePortfolio(s.account, Object.fromEntries(s.assets.map((a) => [a.id, a.price])), c.rules.collateralPct), last = s.snapshots.at(-1), cum = v.equity / c.initialCapital - 1;
  return (
    <>
      {v.available < 0 && <div className="banner alarm" role="alert"><strong>Margin breach</strong><span>You need {inr(-v.available)} more available cash. Cover shorts or sell holdings.</span></div>}
      <div className="stats">
        <Stat label="Portfolio value" value={inr(v.equity)} /><Stat label="Return since start" value={ret(cum)} tone={tone(cum)} /><Stat label="Last day’s return" value={ret(last?.day ? last.dailyReturn : null)} tone={tone(last?.dailyReturn)} />
        <Stat label="Available cash" value={inr(v.available)} /><Stat label="Reserved collateral" value={inr(v.collateral)} note={`${c.rules.collateralPct}% of open shorts`} /><Stat label="Short proceeds held" value={inr(v.restricted)} /><Stat label="Realised P&L" value={signed(v.realised)} tone={tone(v.realised)} /><Stat label="Unrealised P&L" value={signed(v.unrealised)} tone={tone(v.unrealised)} />
      </div>
      <Panel title="Positions" flush><PositionTable v={v} assets={s.assets} /></Panel>
      <Panel title="Portfolio value by day"><DayLine label="Portfolio value" points={s.snapshots.map((p) => ({ x: p.day, y: p.equity }))} format={inr} /></Panel>
      {s.marginEvents.length > 0 && <Panel title="Margin events" flush><table className="grid"><tbody>{s.marginEvents.map((m, i) => <tr key={i}><th>Day {m.day}</th><td>{MARGIN[m.type]}</td><td>{m.type === 'square_off' ? m.detail.trades.map((t) => `${SIDE[t.side]} ${qty(t.qty)} ${s.assets.find((a) => a.id === t.assetId)?.symbol ?? ''}`).join(', ') : m.type === 'orders_rejected' ? m.detail.errors[0] : `Short by ${inr(-m.detail.available)}`}</td><td>{time(m.at)}</td></tr>)}</tbody></table></Panel>}
    </>
  );
}
const SOURCE = { order: 'Your order', day_end: 'Closed at day end', square_off: 'Forced square-off', admin: 'SIGFi correction' };
function Ledger({ s }) {
  if (!s.trades.length) return <Panel title="Trade history"><Empty>No trades have executed yet.</Empty></Panel>;
  return <Panel title="Trade history" flush><table className="grid"><thead><tr><th>Day</th><th className="l">Asset</th><th>Side</th><th>Quantity</th><th>Price</th><th>Value</th><th>Realised P&L</th><th>Cash after</th><th>Source</th></tr></thead><tbody>{[...s.trades].reverse().map((t) => <tr key={t.id}><th>Day {t.day}</th><td className="l">{s.assets.find((a) => a.id === t.assetId)?.symbol ?? 'Closed asset'}</td><td><Tag side={t.side}>{SIDE[t.side]}</Tag></td><td>{qty(t.qty)}</td><td>{price(t.price)}</td><td>{inr(t.value)}</td><td className={tone(t.realised)}>{t.realised ? signed(t.realised) : '–'}</td><td>{inr(t.cashAfter)}</td><td title={t.reason ?? ''}>{SOURCE[t.source]}</td></tr>)}</tbody></table></Panel>;
}
function Board({ s }) {
  const full = s.leaderboard.mode === 'full';
  return <Panel title="Leaderboard" flush><table className="grid"><thead><tr><th>Rank</th><th className="l">Team</th>{full && <><th>Portfolio value</th><th>Last day</th><th>Since start</th></>}</tr></thead><tbody>{s.leaderboard.rows.map((r) => <tr key={r.teamId} className={r.teamId === s.team.id ? 'me' : ''}><th>{r.rank}</th><td className="l">{r.name}{r.teamId === s.team.id && ' (you)'}</td>{full && <><td>{inr(r.equity)}</td><td className={tone(r.dailyReturn)}>{ret(r.dailyReturn)}</td><td className={tone(r.cumReturn)}>{ret(r.cumReturn)}</td></>}</tr>)}</tbody></table></Panel>;
}
