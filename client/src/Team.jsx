import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MAX_QTY, SIDES, compareOrders, evaluateOrders, quantityLimits, sideRule, exposures, normaliseOrders, valuePortfolio } from '../../shared/calc.js';
import { phaseInfo } from '../../shared/phases.js';
import { api, useLive } from './api.js';
import { AllocationBars, DayLine, Empty, Panel, PhaseRail, Podium, Stat, Tabs, Tag, TopBar, classColor } from './ui.jsx';
import { SIDE, inr, pct, price, qty, ret, signed, time, tone } from './format.js';

const CLIENT = Math.random().toString(36).slice(2);
const same = (a, b) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

export default function Team({ onSignOut }) {
  const live = useLive('/team/state', '/pulse'), s = live.state;
  const [tab, setTab] = useState('trade'), [seen, setSeen] = useState({ day: 0, count: 0 });
  const newsToday = s?.news.filter((n) => n.day === s.competition.day) ?? [];
  // Reading the News tab marks today's cards as seen, including extra ones that arrive while it is open.
  const today = s?.competition.day, held = newsToday.length;
  useEffect(() => { if (tab === 'news' && today) setSeen({ day: today, count: held }); }, [tab, today, held]);
  if (!s) return <><TopBar live={live} who="" onSignOut={onSignOut} /><Empty>{live.error ?? 'Loading your terminal…'}</Empty></>;
  const c = s.competition, unread = c.status === 'finished' ? 0 : Math.max(0, held - (seen.day === c.day ? seen.count : 0)), extra = unread ? Math.min(unread, newsToday.filter((n) => n.extra).length) : 0;
  const tabs = [['trade', 'Trade'], ['news', 'News', tab === 'news' ? 0 : unread], ['rivals', 'Competitor intelligence'], ['portfolio', 'Portfolio'], ['ledger', 'Trade history'], ...(s.leaderboard ? [['board', 'Leaderboard']] : [])];
  const open = setTab;
  return (
    <>
      <TopBar comp={c} live={live} who={s.team.name} onSignOut={onSignOut} />
      {c.mode === 'sandbox' && <div className="sandbox">Practice sandbox. Nothing here counts towards the live competition.</div>}
      <PhaseRail comp={c} />
      <Tabs tabs={tabs} value={tab} onChange={open} />
      <main className="page">
        {extra > 0 && tab !== 'news' && <div className="banner bonus" role="status"><strong>Extra news</strong><span>SIGFi has given your team {extra} extra news card{extra > 1 ? 's' : ''} today.</span><button type="button" onClick={() => open('news')}>Read now</button></div>}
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
  const dev = useMemo(() => (first ? compareOrders(first, active, assets, c.rules, prices) : { ok: true, errors: [], assetErrors: {}, rows: [], extras: 0 }), [first, active, assets, c.rules, prices]);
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
  const barred = (a, side) => first && !active[a.id]?.[side] && (['new', 'reversal'].includes(sideRule(first[a.id], side, c.rules)) || (sideRule(first[a.id], side, c.rules) === 'extra' && !active[a.id] && dev.extras >= c.rules.extraAssets));
  const [byAmount, setByAmount] = useState(() => { try { return localStorage.getItem('orderBy') === 'amount'; } catch { return false; } });
  const orderBy = (amount) => { setByAmount(amount); try { localStorage.setItem('orderBy', amount ? 'amount' : 'quantity'); } catch { /* private window */ } };
  const input = (a, side, off) => <td className="q"><OrderBox key={byAmount} byAmount={byAmount} label={`${SIDE[side]} ${a.symbol}`} side={side} unitPrice={a.price} value={active[a.id]?.[side]} disabled={!stage || off || barred(a, side)} onSet={(n) => O.set(a.id, side, n)} />{range(a, side)}</td>;
  return (
    <>
      <div className={`banner ${stage ? 'go' : ''}`}><strong>{c.status === 'finished' ? 'The competition has finished.' : c.status === 'paused' ? 'The competition is paused.' : phaseInfo(c.phase).label}</strong><span>{c.status === 'running' ? phaseInfo(c.phase).hint : c.status === 'paused' ? 'The clock is frozen for everyone. Your draft is safe.' : 'Final portfolios are shown below.'}</span></div>
      {news.length > 0 && !done && <div className="ticker">{news.map((n) => <button type="button" key={n.id} onClick={onNews} title={n.content}><small>{n.asset ?? n.assetClass ?? 'Market'}{n.extra && <b className="bonus-tag">Extra</b>}</small>{n.headline}</button>)}</div>}
      <div className="terminal">
        <div className="stack">
        <Panel title={stage === 'final' ? 'Final orders' : 'Order entry'} flush actions={<><span className="muted">{stage ? O.saving : 'Order entry is closed'}</span><div className="seg" role="group" aria-label="Enter orders by"><button type="button" aria-pressed={!byAmount} onClick={() => orderBy(false)}>Quantity</button><button type="button" aria-pressed={byAmount} onClick={() => orderBy(true)}>Amount ₹</button></div></>}>
          {byAmount && stage && <p className="note">Type an amount in rupees. It is rounded down to whole units when you leave the box.</p>}
          <table className={`orders ${daily ? 'daily' : ''} ${byAmount ? 'amounts' : ''}`}><thead><tr><th>Asset</th><th>Price</th><th>Long</th><th>Short</th><th>Value</th><th>Buy</th><th>Sell</th><th>Short</th>{!daily && <th>Cover</th>}<th>Order value</th><th>New qty</th><th>New value</th><th>Share</th></tr></thead>
            <tbody>{s.classes.filter((k) => s.assets.some((a) => a.classId === k.id)).map((k) => <Fragment key={k.id}>
              <tr className="group"><th colSpan={daily ? 12 : 13}><i style={{ background: classColor(s.classes, k.id) }} />{k.name}</th></tr>
              {s.assets.filter((a) => a.classId === k.id).map((a) => {
                const p = b.rows[a.id], n = v.rows[a.id], o = active[a.id] ?? {}, amount = SIDES.reduce((q, sd) => q + (o[sd] ?? 0) * a.price, 0), errs = [...new Set([...(dev.assetErrors[a.id] ?? []), ...(ev.assetErrors[a.id] ?? [])])];
                return <Fragment key={a.id}><tr className={amount ? 'touched' : ''}>
                  <th title={a.descr}><b>{a.symbol}</b><small>{a.name}{!a.active && ' (inactive)'}</small><small className="unit">{price(a.price)}</small></th><td>{price(a.price)}</td><td>{qty(p?.long)}</td><td className={p?.short ? 'down' : ''}>{qty(p?.short)}</td><td>{p ? inr(p.longValue - p.shortValue) : '–'}</td>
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
              <button type="button" className={`primary big ${upToDate ? 'ok' : ''}`} disabled={busy || !ok || upToDate} onClick={send}>{busy ? 'Sending…' : upToDate ? (stage === 'initial' ? 'Order Book submitted' : 'Final orders confirmed') : stage === 'initial' ? 'Submit Order Book' : 'Confirm Final Orders'}</button>
              {msg && <p className="err" role="alert">{msg}</p>}
              <p className="muted small">{upToDate ? `Received at ${time(submitted.at)}. You can still change it until the timer ends.` : submitted ? `You have changes that are not submitted. Your ${time(submitted.at)} version stands until you submit again.`
                : stage === 'initial' ? `Not submitted yet. Drafts are saved but do not count.${c.rules.allowNewOrders ? '' : c.rules.extraAssets ? ` In final editing you can add up to ${c.rules.extraAssets} assets you leave out now, ${capText(c.rules)}.` : ' Anything you leave out now cannot be traded later today.'}` : c.unconfirmedPolicy === 'intent' ? 'Not confirmed yet. If you do not confirm before the timer ends, your Order Book will go ahead unchanged.' : 'Not confirmed yet. If you do not confirm before the timer ends, you will make no trades today.'}</p>
              {first ? !same(first, orders) && <button type="button" className="quiet" onClick={() => O.replace(first)}>Back to my Order Book</button> : count > 0 && <button type="button" className="quiet" onClick={() => O.replace({})}>Clear all orders</button>}
            </>}
            {!stage && !done && c.status === 'running' && <p className="muted small">{s.orders.final.locked ? (count ? `${count} asset${count > 1 ? 's' : ''} in your locked final orders.` : 'You have no final orders today.') : s.orders.initial.submitted ? 'Your Order Book is recorded.' : 'You did not submit an Order Book.'}</p>}
          </Panel>
          <Panel title={count && !done ? 'Allocation after orders' : 'Allocation'}>
            <AllocationBars rows={[...s.classes.map((k) => ({ key: k.id, name: k.name, value: x.classes[k.id].net || x.classes[k.id].gross, share: x.classes[k.id].netPct, color: classColor(s.classes, k.id) })), { key: 'cash', name: 'Cash, less short proceeds', value: v.ownCash, share: v.equity > 0 ? (v.ownCash / v.equity) * 100 : 0, color: '#7f8ea8' }]} />
          </Panel>
        </aside>
      </div>
    </>
  );
}

const capText = (r) => `up to ${inr(r.extraCap)} ${r.extraCapTotal ? 'in total' : 'each'}`;
/** One order quantity, typed as units or as rupees. Rupees become whole units, rounded down; the box shows their exact value once left. */
function OrderBox({ byAmount, label, side, unitPrice, value, disabled, onSet }) {
  const [text, setText] = useState(null), [tooSmall, setTooSmall] = useState(false);
  const shown = byAmount ? (value ? ((value * unitPrice) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '') : value ?? '';
  const change = (e) => {
    if (!byAmount) return onSet(Number(e.target.value.replace(/\D/g, '').slice(0, 9)));
    const t = e.target.value.replace(/[^\d.]/g, '').slice(0, 14), paise = Math.round((Number(t) || 0) * 100);
    setText(t); setTooSmall(paise > 0 && paise < unitPrice); onSet(Math.min(MAX_QTY, Math.floor(paise / unitPrice)));
  };
  return <><input inputMode={byAmount ? 'decimal' : 'numeric'} aria-label={label} className={side} disabled={disabled} value={text ?? shown} placeholder={disabled ? '' : byAmount ? '₹' : '0'} onChange={change} onBlur={() => setText(null)} onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }} />
    {byAmount && value > 0 && <small className="lim">{qty(value)} unit{value > 1 ? 's' : ''}</small>}{byAmount && tooSmall && !value && <small className="lim down">1 unit is {inr(unitPrice)}</small>}</>;
}

function Limits({ s, dev }) {
  const { deviationPct, allowNewOrders, extraAssets } = s.competition.rules, extra = !allowNewOrders && extraAssets > 0, none = !Object.keys(s.orders.initial.locked?.orders ?? {}).length;
  return <Panel flush title="How far you can change each order" actions={<span className="muted">Up to {deviationPct}% from your Order Book</span>}>
    {extra && <p className="note">You can also add up to {extraAssets} assets that were not in your Order Book, {capText(s.competition.rules)}. Added so far: {dev.extras}.</p>}
    {none && !allowNewOrders && !extra && <p className="msgs warn">You did not submit an Order Book, so you cannot trade today.</p>}
    <table className="grid limits"><thead><tr><th>Asset</th><th>Order Book</th><th>Min</th><th>Max</th><th>Now</th><th>Change</th><th>Room left</th></tr></thead>
      <tbody>{s.assets.flatMap((a) => {
        const rows = dev.rows.filter((r) => r.assetId === a.id);
        if (!rows.length) return [<tr key={a.id} className="dim"><th>{a.symbol}</th><td>0</td><td colSpan={5}>{allowNewOrders || (extra && dev.extras < extraAssets) ? 'Not in your Order Book. You can add it.' : extra ? 'Not in your Order Book. No extras left.' : 'Not in your Order Book, so no trade today'}</td></tr>];
        return rows.map((r) => { const bad = r.status.endsWith('barred') || r.status === 'outside', inside = !bad && r.min !== null && r.final >= r.min && r.final <= r.max; return <tr key={a.id + r.side}><th>{a.symbol} <Tag side={r.side}>{SIDE[r.side]}</Tag></th><td>{r.initial ? qty(r.initial) : '0'}</td><td>{r.min === null ? '–' : qty(r.min)}</td><td>{r.max === null ? '–' : qty(r.max)}</td><td className={bad ? 'down strong' : 'strong'}>{r.final ? qty(r.final) : '0'}</td>
          <td>{r.deviation === null ? '–' : `${r.deviation > 0 ? '+' : r.deviation < 0 ? '−' : ''}${Math.abs(r.deviation).toFixed(1)}%`}</td><td>{bad ? <span className="down">Outside</span> : r.status === 'extra' ? 'Extra' : r.min === null ? '–' : inside ? `−${r.final - r.min ? qty(r.final - r.min) : 0} / +${r.max - r.final ? qty(r.max - r.final) : 0}` : <span className="down">Outside</span>}</td></tr>; });
      })}</tbody></table>
  </Panel>;
}

function News({ s }) {
  const days = [...new Set(s.news.map((n) => n.day))];
  if (!days.length) return <Panel title="Your news"><Empty>No news has been released yet.</Empty></Panel>;
  return days.map((d) => <section key={d}><h2 className="day">Day {d}{d === s.competition.day && s.competition.status !== 'finished' ? ' (today)' : ''}</h2><div className="cards">{s.news.filter((n) => n.day === d).map((n) => <article key={n.id}><small>{[n.asset, n.assetClass].filter(Boolean).join(' · ') || 'Market'}{n.extra && <b className="bonus-tag">Extra</b>}</small><h3>{n.headline}</h3><p>{n.content}</p></article>)}</div></section>);
}

export function Rivals({ s }) {
  const days = [...new Set(s.disclosures.map((d) => d.day))].sort((a, b) => b - a), [pick, setPick] = useState(null), day = pick ?? days[0], [view, setView] = useState('team');
  if (!days.length) return <Panel title="Competitor intelligence"><Empty>Every team’s Order Book appears here once SIGFi reveals it.</Empty></Panel>;
  const rows = s.disclosures.filter((d) => d.day === day), used = s.assets.filter((a) => rows.some((r) => r.orders[a.id]));
  const chips = (o) => SIDES.filter((x) => o?.[x]).map((x) => <Tag key={x} side={x}>{SIDE[x]} {qty(o[x])}</Tag>);
  return (
    <Panel flush title="Competitor intelligence" actions={<><select aria-label="Day" value={day} onChange={(e) => setPick(Number(e.target.value))}>{days.map((d) => <option key={d} value={d}>Day {d}</option>)}</select><div className="seg"><button type="button" aria-pressed={view === 'team'} onClick={() => setView('team')}>By team</button><button type="button" aria-pressed={view === 'asset'} onClick={() => setView('asset')}>By asset</button></div></>}>
      <p className="note">Each team’s Order Book as submitted. Teams may have changed their orders since; final orders stay private.</p>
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
/** Profit by asset, best realised return first. Percentages are of what the closed or open units cost, or were shorted for. */
function AssetReturns({ s, v }) {
  const by = {}, of = (id) => (by[id] ??= { realised: 0, basis: 0, open: null, openBasis: 0 });
  for (const t of s.trades) if (t.side === 'sell' || t.side === 'cover') { const r = of(t.assetId); r.realised += t.realised; r.basis += t.side === 'sell' ? t.value - t.realised : t.value + t.realised; }
  for (const [id, p] of Object.entries(v.rows)) { const r = of(id); r.open = p.longPnl + p.shortPnl; r.openBasis = p.longCost + p.shortProceeds; }
  const rows = Object.entries(by).map(([id, r]) => ({ id, ...r, back: r.basis ? r.realised / r.basis : null, openBack: r.openBasis ? r.open / r.openBasis : null })).sort((a, b) => (b.back ?? -Infinity) - (a.back ?? -Infinity) || (b.openBack ?? 0) - (a.openBack ?? 0));
  return <Panel title="Profit by asset" flush>{!rows.length ? <Empty>No trades yet.</Empty> : <><table className="grid"><thead><tr><th>Asset</th><th>Realised %</th><th>Realised P&L</th><th>Unrealised %</th><th>Unrealised P&L</th></tr></thead><tbody>{rows.map((r) => { const a = s.assets.find((q) => q.id === Number(r.id)); return <tr key={r.id}><th>{a?.symbol ?? 'Closed asset'}<small>{a?.name}</small></th><td className={`strong ${tone(r.back)}`}>{ret(r.back)}</td><td className={tone(r.realised)}>{r.back === null ? '–' : signed(r.realised)}</td><td className={tone(r.openBack)}>{ret(r.openBack)}</td><td className={tone(r.open)}>{r.open === null ? '–' : signed(r.open)}</td></tr>; })}</tbody></table><p className="note">Realised covers units you have sold and shorts that have closed. Unrealised covers what you still hold.</p></>}</Panel>;
}
function Portfolio({ s }) {
  const c = s.competition, v = valuePortfolio(s.account, Object.fromEntries(s.assets.map((a) => [a.id, a.price])), c.rules.collateralPct), last = s.snapshots.at(-1), cum = v.equity / c.initialCapital - 1;
  return (
    <>
      {v.available < 0 && <div className="banner alarm" role="alert"><strong>Margin breach</strong><span>You need {inr(-v.available)} more available cash. Cover shorts or sell holdings.</span></div>}
      <div className="stats">
        <Stat label="Portfolio value" value={inr(v.equity)} /><Stat label="Return since start" value={ret(cum)} tone={tone(cum)} /><Stat label="Last day’s return" value={ret(last?.day ? last.dailyReturn : null)} tone={tone(last?.dailyReturn)} />
        <Stat label="Cash left" value={inr(v.available)} /><Stat label="Reserved collateral" value={inr(v.collateral)} note={`${c.rules.collateralPct}% of open shorts`} /><Stat label="Short proceeds held" value={inr(v.restricted)} /><Stat label="Realised P&L" value={signed(v.realised)} tone={tone(v.realised)} /><Stat label="Unrealised P&L" value={signed(v.unrealised)} tone={tone(v.unrealised)} />
      </div>
      <Panel title="Positions" flush><PositionTable v={v} assets={s.assets} /></Panel>
      <AssetReturns s={s} v={v} />
      <Panel title="Portfolio value by day"><DayLine label="Portfolio value" points={s.snapshots.map((p) => ({ x: p.day, y: p.equity }))} format={inr} /></Panel>
      {s.marginEvents.length > 0 && <Panel title="Margin events" flush><table className="grid"><tbody>{s.marginEvents.map((m, i) => <tr key={i}><th>Day {m.day}</th><td>{MARGIN[m.type]}</td><td>{m.type === 'square_off' ? m.detail.trades.map((t) => `${SIDE[t.side]} ${qty(t.qty)} ${s.assets.find((a) => a.id === t.assetId)?.symbol ?? ''}`).join(', ') : m.type === 'orders_rejected' ? m.detail.errors[0] : `Short by ${inr(-m.detail.available)}`}</td><td>{time(m.at)}</td></tr>)}</tbody></table></Panel>}
    </>
  );
}
const SOURCE = { order: 'Your order', day_end: 'Closed at day end', square_off: 'Forced square-off', admin: 'SIGFi correction' };
function Ledger({ s }) {
  if (!s.trades.length) return <Panel title="Trade history"><Empty>No trades have executed yet.</Empty></Panel>;
  const left = valuePortfolio(s.account, Object.fromEntries(s.assets.map((a) => [a.id, a.price])), s.competition.rules.collateralPct).available;
  return <Panel title="Trade history" flush actions={<span>Cash left now: <strong>{inr(left)}</strong></span>}><table className="grid"><thead><tr><th>Day</th><th className="l">Asset</th><th>Side</th><th>Quantity</th><th>Price</th><th>Value</th><th>Realised P&L</th><th>Source</th></tr></thead><tbody>{[...s.trades].reverse().map((t) => <tr key={t.id}><th>Day {t.day}</th><td className="l">{s.assets.find((a) => a.id === t.assetId)?.symbol ?? 'Closed asset'}</td><td><Tag side={t.side}>{SIDE[t.side]}</Tag></td><td>{qty(t.qty)}</td><td>{price(t.price)}</td><td>{inr(t.value)}</td><td className={tone(t.realised)}>{t.realised ? signed(t.realised) : '–'}</td><td title={t.reason ?? ''}>{SOURCE[t.source]}</td></tr>)}</tbody></table></Panel>;
}
function Board({ s }) {
  const full = s.leaderboard.mode === 'full', rows = s.leaderboard.rows, me = rows.find((r) => r.teamId === s.team.id), over = s.competition.status === 'finished', level = rows.length < 2 || rows.every((r) => r.rank === 1), rest = level ? rows : rows.filter((r) => r.rank > 3);
  return <Panel title={over ? 'Final standings' : 'Leaderboard'} flush actions={me && !level && <span>Your rank: <strong>{me.rank}</strong> of {rows.length}</span>}>
    <Podium rows={rows} mine={s.team.id} detail={full ? (r) => <>{inr(r.equity)} <em className={tone(r.cumReturn)}>{ret(r.cumReturn)}</em></> : null} />
    {rest.length > 0 && <ol className="standings">{rest.map((r) => <li key={r.teamId} value={r.rank} className={r.teamId === s.team.id ? 'me' : ''}><b>{r.rank}</b><strong>{r.name}{r.teamId === s.team.id && <small> Your team</small>}</strong>{full && <><span>{inr(r.equity)}</span><span className={tone(r.cumReturn)}>{ret(r.cumReturn)}</span></>}</li>)}</ol>}
  </Panel>;
}
