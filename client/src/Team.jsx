import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MAX_QTY, SIDES, compareOrders, evaluateOrders, quantityLimits, sideRule, exposures, normaliseOrders, valuePortfolio } from '../../shared/calc.js';
import { phaseInfo } from '../../shared/phases.js';
import { api, useLive } from './api.js';
import { Act, AllocationBars, DayLine, Empty, Panel, PhaseRail, Podium, Stat, Tabs, Tag, TopBar, classColor } from './ui.jsx';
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
      <TopBar comp={c} live={live} who={s.team.name} entry={!!s.orderStage} onSignOut={onSignOut} />
      {c.mode === 'sandbox' && <div className="sandbox">Practice sandbox. Nothing here counts towards the live competition.</div>}
      <PhaseRail comp={c} />
      <Tabs tabs={tabs} value={tab} onChange={open} />
      <main className="page">
        {extra > 0 && tab !== 'news' && <div className="banner bonus" role="status"><strong>Extra news</strong><span>SIGFi has given your team {extra} extra news card{extra > 1 ? 's' : ''} today.</span><button type="button" onClick={() => open('news')}>Read now</button></div>}
        {s.attack?.choose && <Attack key={s.attack.choose.day} a={s.attack.choose} live={live} />}
        {s.attack?.by.length > 0 && <div className="banner alarm" role="status"><strong>Your team is under attack</strong><span>{s.attack.by.join(', ')} attacked you, so your team gets only one news card this round.</span></div>}
        {c.status === 'setup' ? <Panel title={c.name}><Empty>The competition has not started. This page will come alive when SIGFi opens Day 1.</Empty></Panel>
          : tab === 'trade' ? <Trade key={c.day} s={s} live={live} news={newsToday} onNews={() => open('news')} />
            : tab === 'news' ? <News s={s} /> : tab === 'rivals' ? <Rivals s={s} /> : tab === 'portfolio' ? <Portfolio s={s} /> : tab === 'board' && s.leaderboard ? <Board s={s} /> : <Ledger s={s} />}
      </main>
    </>
  );
}

/** For the best three teams of a round: choose who gets a single news card in the next one. */
function Attack({ a, live }) {
  const [pick, setPick] = useState(null), name = a.teams.find((t) => t.id === pick)?.name;
  if (a.target) return <div className="banner go" role="status"><strong>You attacked {a.target}</strong><span>They get only one news card in Round {a.day + 1}.</span></div>;
  return <Panel title="Choose a team to attack" className="attack"><p>Your team had one of the best three results of Round {a.day}. The team you choose gets only one news card in Round {a.day + 1}. You can choose once, until that news goes out.</p>
    <div className="targets" role="group" aria-label="Team to attack">{a.teams.map((t) => <button key={t.id} type="button" aria-pressed={pick === t.id} onClick={() => setPick(t.id)}>{t.name}</button>)}</div>
    <div className="row"><Act key={pick} className="primary big" disabled={!pick} confirm={`Attack ${name}? You can’t change this`} run={() => api('POST', '/team/attack', { day: a.day, targetId: pick }).then(() => live.refresh())}>{name ? `Attack ${name}` : 'Choose a team'}</Act></div></Panel>;
}

function useOrders(s, live) {
  const { orderStage: stage, orders: srv, competition: c } = s, day = c.day;
  const base = stage === 'final' ? srv.final.draft?.orders ?? srv.final.submitted?.orders ?? srv.initial.locked?.orders ?? {}
    : stage === 'initial' ? srv.initial.draft?.orders ?? srv.initial.submitted?.orders ?? {}
      : srv.final.locked?.orders ?? srv.initial.locked?.orders ?? srv[c.phase === 'FINAL_EDIT' ? 'final' : 'initial'].draft?.orders ?? {};
  // Selections and temporary-capital orders are saved and sent together with final orders.
  const f = srv.final, baseSp = (stage === 'final' ? f.draft?.special ?? f.submitted?.special : f.locked?.special) ?? {}, [localSp, setLocalSp] = useState(null), special = localSp ?? baseSp;
  const [local, setLocal] = useState(null), [saving, setSaving] = useState('');
  const timer = useRef(), seq = useRef(0), key = `${day}:${stage}`, was = useRef(key);
  // A new window starts from the server's copy.
  useEffect(() => { if (was.current !== key) { was.current = key; clearTimeout(timer.current); seq.current++; setLocal(null); setLocalSp(null); setSaving(''); } }, [key]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const orders = local ?? base;
  const flush = useCallback(async (o, sp) => {
    const n = ++seq.current; setSaving('Saving draft…');
    try { await api('PUT', '/team/draft', { day, stage, orders: normaliseOrders(o), special: stage === 'final' ? sp : undefined, client: CLIENT }); if (n === seq.current) { setSaving('Draft saved'); live.refresh(); } }
    catch (e) { if (n === seq.current) { setSaving(e.status === 0 ? 'Draft not saved. Retrying…' : e.message); if (e.status === 0) timer.current = setTimeout(() => flush(o, sp), 2500); } }
  }, [day, stage]); // eslint-disable-line
  // Once the server holds exactly what is on screen, follow the server again (a teammate may be editing too).
  useEffect(() => { if (local && saving === 'Draft saved' && same(normaliseOrders(local), base)) setLocal(null); if (localSp && saving === 'Draft saved' && same(localSp, baseSp)) setLocalSp(null); }, [local, saving, base, localSp, baseSp]);
  const set = (id, side, v) => {
    const o = { ...orders, [id]: { ...orders[id], [side]: v } }; if (!v) delete o[id][side]; if (!Object.keys(o[id]).length) delete o[id];
    setLocal(o); setSaving('Editing…'); clearTimeout(timer.current); timer.current = setTimeout(() => flush(o, special), 450);
  };
  const setSpecial = (sp) => { setLocalSp(sp); setSaving('Editing…'); clearTimeout(timer.current); timer.current = setTimeout(() => flush(orders, sp), 450); };
  const replace = (o) => { setLocal(o); clearTimeout(timer.current); flush(o, special); };
  return { stage, orders: useMemo(() => normaliseOrders(orders), [orders]), special, setSpecial, set, replace, saving, stop: () => clearTimeout(timer.current), sent: () => { seq.current++; setSaving('Draft saved'); } };
}

function Trade({ s, live, news, onNews }) {
  const c = s.competition, daily = c.rules.closeShortsDaily, O = useOrders(s, live), { stage, orders } = O;
  const assets = useMemo(() => Object.fromEntries(s.assets.map((a) => [a.id, a])), [s.assets]);
  const prices = useMemo(() => Object.fromEntries(s.assets.map((a) => [a.id, a.price])), [s.assets]);
  // After execution the orders are already in the holdings, so nothing further is proposed.
  const done = c.closedDay === c.day || c.phase === 'MARKET_OPEN' || c.phase === 'MARKET_CLOSE' || c.status === 'finished';
  const active = done ? {} : orders;
  const ev = useMemo(() => evaluateOrders(s.account, active, prices, assets, c.rules), [s.account, active, prices, assets, c.rules]);
  // Final editing is judged against the frozen initial orders, never against later edits.
  const first = stage === 'final' ? s.orders.initial.locked?.orders ?? {} : null;
  const dev = useMemo(() => (first ? compareOrders(first, active, assets, c.rules, prices) : { ok: true, errors: [], assetErrors: {}, rows: [], extras: 0 }), [first, active, assets, c.rules, prices]);
  const sp = s.special, eligible = Object.entries(ev.after.rows).filter(([, r]) => r.long || r.short), chosen = s.orders.final.picksLocked ?? O.special.picks ?? [], picks = stage === 'final' && sp?.max ? chosen.filter((id) => eligible.some(([k]) => Number(k) === id)) : [];
  const fund = stage === 'final' && sp?.fund ? normaliseOrders(O.special.fund ?? {}) : {}, fundEv = useMemo(() => (sp?.fund ? evaluateOrders({ cash: sp.fund.amount, realised: 0, positions: {} }, fund, prices, assets, { ...c.rules, maxAssetPct: sp.fund.maxAssetPct, allowShort: c.rules.allowShort && sp.fund.allowShort }) : { ok: true, errors: [] }), [sp, JSON.stringify(fund), prices, assets, c.rules]); // eslint-disable-line
  const special = { ...(picks.length ? { picks: [...picks].sort((p, q) => p - q) } : {}), ...(Object.keys(fund).length ? { fund } : {}) };
  const ok = ev.ok && dev.ok && fundEv.ok, problems = [...new Set([...dev.errors, ...ev.errors, ...fundEv.errors])], [sure, setSure] = useState(false);
  const [msg, setMsg] = useState(null), [busy, setBusy] = useState(false);
  const submitted = stage && s.orders[stage].submitted, upToDate = submitted && same(submitted.orders, orders) && same(submitted.special, special), locksPick = stage === 'final' && sp?.max > 0 && !submitted;
  // In an order phase whose window has just shut, the screen must not go on inviting changes.
  const shut = c.status === 'running' && !stage && ['INITIAL_ORDERS', 'FINAL_EDIT'].includes(c.phase);
  const send = async () => {
    if (locksPick && !sure) { setSure(true); setTimeout(() => setSure(false), 6000); return; }
    setSure(false);
    setBusy(true); setMsg(null); O.stop();
    try { await api('POST', '/team/submit', { day: c.day, stage, orders, special: stage === 'final' ? special : undefined, client: CLIENT }); O.sent(); setMsg(null); live.refresh(); } catch (e) { setMsg(e.message); live.refresh(); }
    setBusy(false);
  };
  const x = exposures(ev.after, assets, s.classes), v = ev.after, b = ev.before, count = Object.keys(orders).length;
  const range = (a, side) => { const q = first?.[a.id]?.[side]; if (!q || c.rules.deviationPct === null) return null; const l = quantityLimits(q, c.rules.deviationPct); return <small className="lim">{l.min === l.max ? qty(l.min) : `${qty(l.min)}–${qty(l.max)}`}</small>; };
  // A barred box stays usable while it holds a number, so the number can be removed.
  const rule = (a, side) => sideRule(first[a.id], side, c.rules);
  const barred = (a, side) => first && !active[a.id]?.[side] && (['new', 'reversal'].includes(rule(a, side)) || (rule(a, side) === 'extra' && !active[a.id] && dev.extras >= c.rules.extraAssets));
  const why = (a, side) => (!stage || !barred(a, side) ? undefined : rule(a, side) === 'reversal' ? 'You cannot reverse the direction of this order' : rule(a, side) === 'extra' ? `You have added ${dev.extras} assets already. Clear one to add this` : 'This was not in your Order Book');
  const [byAmount, setByAmount] = useState(() => { try { return localStorage.getItem('orderBy') === 'amount'; } catch { return false; } });
  const orderBy = (amount) => { setByAmount(amount); try { localStorage.setItem('orderBy', amount ? 'amount' : 'quantity'); } catch { /* private window */ } };
  const input = (a, side, off) => <td className="q" title={off ? undefined : why(a, side)}><OrderBox key={byAmount} byAmount={byAmount} label={`${SIDE[side]} ${a.symbol}`} side={side} unitPrice={a.price} value={active[a.id]?.[side]} disabled={!stage || off || barred(a, side)} onSet={(n) => O.set(a.id, side, n)} />{range(a, side)}</td>;
  return (
    <>
      <div className={`banner ${stage ? 'go' : ''}`}><strong>{c.status === 'finished' ? 'The competition has finished.' : c.status === 'paused' ? 'The competition is paused.' : shut ? 'Time is up.' : phaseInfo(c.phase).label}</strong><span>{c.resultsPending ? 'The market has closed. Your results appear here when SIGFi releases them.' : shut ? 'Orders are closing and can no longer be changed.' : c.status === 'running' ? phaseInfo(c.phase).hint : c.status === 'paused' ? 'The clock is frozen for everyone. Your draft is safe.' : 'Final portfolios are shown below.'}</span></div>
      {sp && <div className={`privilege pv-${sp.style}`}><strong>{sp.title}</strong><p>{sp.text}</p>{sp.note && <small>{sp.note}</small>}</div>}
      {b.available < 0 && c.status !== 'finished' && <div className="banner alarm" role="alert"><strong>Your cash is {inr(-b.available)} short</strong><span>Sell holdings to cover it. You can’t open new trades until you do.</span></div>}
      {done && !c.resultsPending && c.phase === 'MARKET_CLOSE' && s.results.at(-1)?.day === c.day && <Result r={s.results.at(-1)} s={s} />}
      {news.length > 0 && !done && <div className="ticker">{news.map((n) => <button type="button" key={n.id} onClick={onNews} title={n.content}><small>{n.asset ?? n.assetClass ?? 'Market'}{n.extra && <b className="bonus-tag">Extra</b>}</small>{n.headline}</button>)}</div>}
      <div className="terminal">
        <div className="stack">
        <Panel title={stage === 'final' ? 'Final orders' : 'Order entry'} flush actions={<><span className="muted">{stage ? O.saving : 'Order entry is closed'}</span><div className="seg" role="group" aria-label="Enter orders by"><button type="button" aria-pressed={!byAmount} onClick={() => orderBy(false)}>Quantity</button><button type="button" aria-pressed={byAmount} onClick={() => orderBy(true)}>Amount ₹</button></div></>}>
          {first && <p className="note editable">{c.rules.deviationPct === null ? 'Every order can be changed, cancelled or reversed, and you can add any asset.' : `Type over any quantity to change it, by up to ${c.rules.deviationPct}%.${!c.rules.allowNewOrders && c.rules.extraAssets ? ` You can also add up to ${c.rules.extraAssets} other assets, ${capText(c.rules)}. Added so far: ${dev.extras}.` : ''}`} Confirm again after every change, as often as you like, until the window closes.</p>}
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
        {sp?.max > 0 && !done && <Picks s={s} sp={sp} stage={stage} eligible={eligible} assets={assets} picks={stage === 'final' ? picks : s.orders.final.locked?.special.picks ?? []} fixed={!!submitted} onSet={(p) => O.setSpecial({ ...O.special, picks: p })} />}
        {sp?.fund && !done && <Fund sp={sp} s={s} stage={stage} ev={fundEv} fund={stage === 'final' ? fund : s.orders.final.locked?.special.fund ?? {}} byAmount={byAmount} onSet={(id, side, n) => { const o = { ...O.special.fund, [id]: { [side]: n } }; if (!n) delete o[id]; O.setSpecial({ ...O.special, fund: o }); }} />}
        {first && c.rules.deviationPct !== null && <Limits s={s} dev={dev} />}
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
              <button type="button" className={`primary big ${upToDate ? 'ok' : ''} ${sure ? 'sure' : ''}`} disabled={busy || !ok || upToDate} onClick={send}>{busy ? 'Sending…' : sure ? (picks.length ? `Lock ${picks.map((id) => assets[id].symbol).join(' and ')}? Press again` : 'No position selected. Press again') : upToDate ? (stage === 'initial' ? 'Order Book submitted' : 'Final orders confirmed') : stage === 'initial' ? 'Submit Order Book' : 'Confirm Final Orders'}</button>
              {msg && <p className="err" role="alert">{msg}</p>}
              <p className="muted small">{upToDate ? `Received at ${time(submitted.at)}. You can still change it until the window closes.` : submitted ? `You have changes that are not submitted. Your ${time(submitted.at)} version stands until you submit again.`
                : stage === 'initial' ? `Not submitted yet. Drafts are saved but do not count.${c.rules.allowNewOrders ? '' : c.rules.extraAssets ? ` In final editing you can add up to ${c.rules.extraAssets} assets you leave out now, ${capText(c.rules)}.` : ' Anything you leave out now cannot be traded later today.'}` : c.unconfirmedPolicy === 'intent' ? 'Not confirmed yet. If you do not confirm before the window closes, your Order Book will go ahead unchanged.' : 'Not confirmed yet. If you do not confirm before the window closes, you will make no trades today.'}</p>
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

/** Choosing which positions a privilege applies to. Fixed once final orders are confirmed. */
function Picks({ s, sp, stage, eligible, assets, picks, fixed, onSet }) {
  const open = stage === 'final' && !fixed;
  return <Panel title={sp.pickTitle} actions={<span className="muted">{picks.length} of {sp.max} selected</span>}>
    {stage !== 'final' && !s.orders.final.locked ? <p className="muted">You choose during final editing. Other teams never see your choice.</p> : !eligible.length ? <p className="muted">You will hold no position after these orders, so there is nothing to select.</p>
      : <div className="picks">{eligible.map(([id, r]) => { const n = Number(id), on = picks.includes(n); return <label key={id}><input type="checkbox" checked={on} disabled={!open || (!on && picks.length >= sp.max && sp.max > 1)} onChange={() => onSet(on ? picks.filter((x) => x !== n) : sp.max === 1 ? [n] : [...picks, n])} /><span><strong>{assets[n]?.symbol}</strong> <Tag side={r.short ? 'short' : 'buy'}>{r.short ? 'Short' : 'Long'}</Tag><small>{qty(r.short || r.long)} units, {inr(r.shortValue || r.longValue)}</small></span></label>; })}</div>}
    {stage === 'final' && <p className="muted small">{fixed ? 'Your selection is locked.' : 'Your selection locks when you confirm your final orders. Other teams never see it.'}</p>}
  </Panel>;
}
/** The temporary trading capital, kept apart from the team's own portfolio. */
function Fund({ sp, s, stage, ev, fund, byAmount, onSet }) {
  const open = stage === 'final', left = ev.after?.available ?? sp.fund.amount, rows = open ? s.assets.filter((a) => a.active) : s.assets.filter((a) => fund[a.id]);
  return <Panel flush title={sp.title.split(' – ').at(-1)} actions={<span>{inr(left)} of {inr(sp.fund.amount)} left</span>}>
    <p className="note">{open ? 'These trades use only this capital and close by themselves at the end of the round. Your own holdings are not touched. Shorts need 120% of their value.' : s.orders.final.locked ? 'Your locked trades with this capital.' : 'You can trade with it during final editing. Other teams never see these trades.'}</p>
    {rows.length > 0 && <table className="orders fund"><thead><tr><th>Asset</th><th>Price</th><th>Buy</th>{sp.fund.allowShort && <th>Short</th>}<th>Value</th></tr></thead><tbody>{rows.map((a) => { const o = fund[a.id] ?? {}, n = (o.buy ?? 0) + (o.short ?? 0), errs = ev.assetErrors?.[a.id]; return <Fragment key={a.id}><tr className={n ? 'touched' : ''}><th><b>{a.symbol}</b><small>{a.name}</small></th><td>{price(a.price)}</td>{['buy', ...(sp.fund.allowShort ? ['short'] : [])].map((side) => <td key={side} className="q"><OrderBox key={byAmount} byAmount={byAmount} label={`${SIDE[side]} ${a.symbol} with additional capital`} side={side} unitPrice={a.price} value={o[side]} disabled={!open || (side === 'short' && !a.shortable)} onSet={(q) => onSet(a.id, side, q)} /></td>)}<td>{n ? inr(n * a.price) : '–'}</td></tr>{errs && <tr className="rowerr"><td colSpan={5}>{errs.join(' ')}</td></tr>}</Fragment>; })}</tbody></table>}
  </Panel>;
}
const ADJUST = { shield: 'Loss covered', multiplier: 'Multiplied profit or loss', capital_profit: 'Profit on additional capital', capital_loss_recorded: 'Loss on additional capital, taken after the last round', capital_loss: 'Earlier loss on additional capital' };
export const adjustName = (t) => (t.kind === 'shield' && t.base >= 0 ? 'Protected, no loss to cover' : ADJUST[t.kind]);
function Result({ r, s }) {
  const own = r.rows.filter((x) => x.adjust), sym = (id) => s.assets.find((a) => a.id === id)?.symbol;
  return <Panel title={`Round ${r.day} result`} actions={<strong className={tone(r.net)}>{signed(r.net)}</strong>}><dl className="sum result"><dt>Value before</dt><dd>{inr(r.equityBefore)}</dd><dt>Profit or loss on your positions</dt><dd className={tone(r.normal)}>{signed(r.normal)}</dd>
    {own.map((x) => <Fragment key={x.assetId}><dt>{x.pnl < 0 && x.adjust > 0 ? 'Loss covered' : 'Multiplied'}: {sym(x.assetId)}</dt><dd className={tone(x.adjust)}>{signed(x.adjust)}</dd></Fragment>)}{r.deployed > 0 && <><dt>Additional capital</dt><dd className={tone(r.fundPnl)}>{signed(r.fundPnl)}</dd></>}<dt className="strong">Value after</dt><dd className="strong">{inr(r.equityAfter)}</dd></dl></Panel>;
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
export const MARGIN = { breach: 'Margin breach', square_off: 'Forced square-off', insolvent: 'Still short of cash after square-off', orders_rejected: 'Orders rejected at execution', cash_below_zero: 'Cash below zero' };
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
      {v.available < 0 && <div className="banner alarm" role="alert"><strong>Your cash is {inr(-v.available)} short</strong><span>Sell holdings to cover it. You can’t open new trades until you do.</span></div>}
      <div className="stats">
        <Stat label="Portfolio value" value={inr(v.equity)} /><Stat label="Return since start" value={ret(cum)} tone={tone(cum)} /><Stat label="Last day’s return" value={ret(last?.day ? last.dailyReturn : null)} tone={tone(last?.dailyReturn)} />
        <Stat label="Cash left" value={inr(v.available)} /><Stat label="Reserved collateral" value={inr(v.collateral)} note={`${c.rules.collateralPct}% of open shorts`} /><Stat label="Short proceeds held" value={inr(v.restricted)} /><Stat label="Realised P&L" value={signed(v.realised)} tone={tone(v.realised)} /><Stat label="Unrealised P&L" value={signed(v.unrealised)} tone={tone(v.unrealised)} />
        {v.dues > 0 && <Stat label="Loss to be taken after the last round" value={inr(v.dues)} note="Already counted in your portfolio value" />}
      </div>
      {s.results.length > 0 && <Result r={s.results.at(-1)} s={s} />}
      <Panel title="Positions" flush><PositionTable v={v} assets={s.assets} /></Panel>
      <AssetReturns s={s} v={v} />
      <Panel title="Portfolio value by day"><DayLine label="Portfolio value" points={s.snapshots.map((p) => ({ x: p.day, y: p.equity }))} format={inr} /></Panel>
      {s.marginEvents.length > 0 && <Panel title="Margin events" flush><table className="grid"><tbody>{s.marginEvents.map((m, i) => <tr key={i}><th>Day {m.day}</th><td>{MARGIN[m.type]}</td><td>{m.type === 'square_off' ? m.detail.trades.map((t) => `${SIDE[t.side]} ${qty(t.qty)} ${s.assets.find((a) => a.id === t.assetId)?.symbol ?? ''}`).join(', ') : m.type === 'orders_rejected' ? m.detail.errors[0] : `Short by ${inr(-m.detail.available)}`}</td><td>{time(m.at)}</td></tr>)}</tbody></table></Panel>}
    </>
  );
}
const SOURCE = { order: 'Your order', day_end: 'Closed at day end', square_off: 'Forced square-off', admin: 'SIGFi correction' };
function Ledger({ s }) {
  if (!s.trades.length && !s.fundTrades.length) return <Panel title="Trade history"><Empty>No trades have executed yet.</Empty></Panel>;
  const left = valuePortfolio(s.account, Object.fromEntries(s.assets.map((a) => [a.id, a.price])), s.competition.rules.collateralPct).available;
  const sym = (id) => s.assets.find((a) => a.id === id)?.symbol ?? '–';
  return <><Panel title="Trade history" flush actions={<span>Cash left now: <strong>{inr(left)}</strong></span>}><table className="grid"><thead><tr><th>Day</th><th className="l">Asset</th><th>Side</th><th>Quantity</th><th>Price</th><th>Value</th><th>Realised P&L</th><th>Source</th></tr></thead><tbody>{[...s.trades].reverse().map((t) => <tr key={t.id}><th>Day {t.day}</th><td className="l">{s.assets.find((a) => a.id === t.assetId)?.symbol ?? 'Closed asset'}</td><td><Tag side={t.side}>{SIDE[t.side]}</Tag></td><td>{qty(t.qty)}</td><td>{price(t.price)}</td><td>{inr(t.value)}</td><td className={tone(t.realised)}>{t.realised ? signed(t.realised) : '–'}</td><td title={t.reason ?? ''}>{SOURCE[t.source]}</td></tr>)}</tbody></table></Panel>
    {s.adjustments.length > 0 && <Panel title="Settlement adjustments" flush><table className="grid"><thead><tr><th>Day</th><th className="l">Type</th><th className="l">Asset</th><th>Based on P&L of</th><th>Cash change</th></tr></thead><tbody>{[...s.adjustments].reverse().map((t, i) => <tr key={i}><th>Day {t.day}</th><td className="l">{adjustName(t)}</td><td className="l">{sym(t.assetId)}</td><td>{signed(t.base)}</td><td className={tone(t.amount)}>{signed(t.amount)}</td></tr>)}</tbody></table></Panel>}
    {s.fundTrades.length > 0 && <Panel title="Additional capital trades" flush><table className="grid"><thead><tr><th>Day</th><th className="l">Asset</th><th>Side</th><th>Quantity</th><th>Bought or shorted at</th><th>Closed at</th><th>P&L</th></tr></thead><tbody>{[...s.fundTrades].reverse().map((t, i) => <tr key={i}><th>Day {t.day}</th><td className="l">{sym(t.assetId)}</td><td><Tag side={t.side}>{SIDE[t.side]}</Tag></td><td>{qty(t.qty)}</td><td>{price(t.entry)}</td><td>{price(t.exit)}</td><td className={tone(t.pnl)}>{t.pnl == null ? '–' : signed(t.pnl)}</td></tr>)}</tbody></table></Panel>}</>;
}
function Board({ s }) {
  const full = s.leaderboard.mode === 'full', rows = s.leaderboard.rows, me = rows.find((r) => r.teamId === s.team.id), over = s.competition.status === 'finished', level = rows.length < 2 || rows.every((r) => r.rank === 1), rest = level ? rows : rows.filter((r) => r.rank > 3);
  return <Panel title={over ? 'Final standings' : 'Leaderboard'} flush actions={me && !level && <span>Your rank: <strong>{me.rank}</strong> of {rows.length}</span>}>
    <Podium rows={rows} mine={s.team.id} detail={full ? (r) => <>{inr(r.equity)} <em className={tone(r.cumReturn)}>{ret(r.cumReturn)}</em></> : null} />
    {rest.length > 0 && <ol className="standings">{rest.map((r) => <li key={r.teamId} value={r.rank} className={r.teamId === s.team.id ? 'me' : ''}><b>{r.rank}</b><strong>{r.name}{r.teamId === s.team.id && <small> Your team</small>}</strong>{full && <><span>{inr(r.equity)}</span><span className={tone(r.cumReturn)}>{ret(r.cumReturn)}</span></>}</li>)}</ol>}
  </Panel>;
}
