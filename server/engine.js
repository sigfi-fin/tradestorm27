// Competition engine: state machine, news allocation, orders, execution, margin, snapshots.
// Every state change runs in one database transaction holding the competition's row lock.
import crypto from 'node:crypto';
import { PHASES, PHASE_INDEX, DEFAULT_DURATIONS } from '../shared/phases.js';
import { normaliseOrders, evaluateOrders, applyTrade, valuePortfolio, isBreached, squareOff, coverAllShorts, priceLimitErrors, compareOrders, exposures, cloneAccount, SIDES } from '../shared/calc.js';

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (m, extra) => { throw new HttpError(400, m, extra); };
const conflict = (m) => { throw new HttpError(409, m); };

export const DEFAULT_CONFIG = {
  days: 7, initialCapital: 100_000_000, plannedTeams: 15, plannedAssets: 12, newsPerDay: 10, newsPerTeam: 4,
  collateralPct: 120, allowShort: true, closeShortsDaily: true, maxAssetPct: 0, maxOrderQty: 0,
  deviationPct: 50, allowNewOrders: false, allowCancel: false, allowReversal: false, // final orders against the frozen initial ones
  extraAssets: 3, extraCap: 10_000_000, extraCapTotal: false, extraShort: true, // assets added in final editing without an initial order
  marginPolicy: 'auto',            // auto | manual
  unconfirmedPolicy: 'intent',     // none | intent : what executes if a team never confirms final orders
  autoAdvance: true, durations: DEFAULT_DURATIONS,
  leaderboard: 'hidden',           // hidden | ranks | full
  winner: 'portfolio_value',       // portfolio_value | realised_pnl | risk_adjusted
};
export const DEFAULT_CLASSES = [
  ['Indian equities', 0], ['Sovereign debt', 0], ['Investment-grade debt', 0], ['High-yield debt', 0], ['Gold', 1], ['Crude oil', 1], ['Cryptocurrency', 0],
];
const LOCKED_AFTER_START = ['days', 'initialCapital', 'plannedTeams', 'plannedAssets', 'newsPerDay', 'newsPerTeam', 'collateralPct', 'allowShort', 'closeShortsDaily', 'maxAssetPct', 'maxOrderQty', 'deviationPct', 'allowNewOrders', 'allowCancel', 'allowReversal', 'extraAssets', 'extraCap', 'extraCapTotal', 'extraShort'];
const num = (lo, hi, int = true) => (v) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi && (!int || Number.isInteger(v));
const oneOf = (...xs) => (v) => xs.includes(v);
const CONFIG_RULES = {
  days: num(1, 30), initialCapital: num(100, 1e12), plannedTeams: num(1, 100), plannedAssets: num(1, 200), newsPerDay: num(1, 100), newsPerTeam: num(0, 100),
  collateralPct: num(100, 1000, false), allowShort: oneOf(true, false), closeShortsDaily: oneOf(true, false), maxAssetPct: num(0, 1000, false), maxOrderQty: num(0, 1e8),
  deviationPct: num(0, 100, false), allowNewOrders: oneOf(true, false), allowCancel: oneOf(true, false), allowReversal: oneOf(true, false),
  extraAssets: num(0, 200), extraCap: num(100, 1e12), extraCapTotal: oneOf(true, false), extraShort: oneOf(true, false),
  marginPolicy: oneOf('auto', 'manual'), unconfirmedPolicy: oneOf('intent', 'none'), autoAdvance: oneOf(true, false),
  leaderboard: oneOf('hidden', 'ranks', 'full'), winner: oneOf('portfolio_value', 'realised_pnl', 'risk_adjusted'),
  durations: (d) => d && typeof d === 'object' && PHASES.every((p) => num(0, 86400)(d[p.key])) && Object.keys(d).length === PHASES.length,
};

const OUTAGE_MS = 120_000;

export function allocateNews(teamIds, cardIds, k, existing = {}, rnd = (n) => crypto.randomInt(n)) {
  // Always deal the least-used cards, so usage never differs by more than one; retry to avoid repeated hands.
  const missing = teamIds.filter((t) => !existing[t]);
  let best = null;
  for (let attempt = 0; attempt < 300; attempt++) {
    const use = Object.fromEntries(cardIds.map((c) => [c, 0]));
    const hands = new Set();
    for (const cs of Object.values(existing)) { cs.forEach((c) => use[c]++); hands.add([...cs].sort((a, b) => a - b).join()); }
    const out = {};
    let clashes = 0;
    for (const t of missing) {
      const hand = cardIds.map((c) => ({ c, u: use[c], r: rnd(1 << 30) })).sort((a, b) => a.u - b.u || a.r - b.r).slice(0, k).map((x) => x.c);
      hand.forEach((c) => use[c]++);
      const key = [...hand].sort((a, b) => a - b).join();
      if (hands.has(key)) clashes++;
      hands.add(key);
      out[t] = hand;
    }
    if (!best || clashes < best.clashes) best = { out, clashes };
    if (!clashes) break;
  }
  return best.out;
}

export function createEngine(db, { now = Date.now } = {}) {
  /** Every organiser action and phase change passes through here, which is also what tells browsers to refetch. */
  async function audit(compId, actor, type, detail = {}) {
    await db.run('INSERT INTO audit(comp_id,at,actor,type,detail) VALUES(?,?,?,?,?)', compId, now(), actor, type, JSON.stringify(detail));
    if (compId) await db.run('UPDATE competitions SET version = version + 1 WHERE id = ?', compId);
  }

  async function comp(id) {
    const c = await db.get(`SELECT * FROM competitions WHERE id = ? ${db.writing() ? 'FOR UPDATE' : ''}`, id); // one writer at a time per competition
    if (!c) throw new HttpError(404, 'Competition not found.');
    return { ...c, config: { ...DEFAULT_CONFIG, ...JSON.parse(c.config) } };
  }
  const teams = async (compId) => await db.all('SELECT * FROM teams WHERE comp_id = ? ORDER BY id', compId);
  const classes = async (compId) => await db.all('SELECT * FROM classes WHERE comp_id = ? ORDER BY id', compId);
  const assets = async (compId) => (await db.all('SELECT id, class_id AS "classId", name, symbol, descr, active, shortable FROM assets WHERE comp_id = ? ORDER BY id', compId))
    .map((a) => ({ ...a, active: !!a.active, shortable: !!a.shortable }));
  const assetMap = async (compId) => Object.fromEntries((await assets(compId)).map((a) => [a.id, a]));
  const pricesOn = async (compId, day) => Object.fromEntries(
    (await db.all('SELECT p.asset_id, p.price FROM prices p JOIN assets a ON a.id = p.asset_id WHERE a.comp_id = ? AND p.day = ?', compId, day)).map((r) => [r.asset_id, r.price]));
  /** The only price a participant may see or trade at: the latest published close. */
  const currentPrices = async (c) => await pricesOn(c.id, c.closed_day);

  async function account(teamId) {
    const t = await db.get('SELECT cash, realised FROM teams WHERE id = ?', teamId);
    const positions = {};
    for (const p of (await db.all('SELECT * FROM positions WHERE team_id = ?', teamId)))
      positions[p.asset_id] = { long: p.long_qty, longCost: p.long_cost, short: p.short_qty, shortProceeds: p.short_proceeds };
    return { cash: t.cash, realised: t.realised, positions };
  }
  /** Every team's account in two queries. */
  async function accounts(compId) {
    const out = {};
    for (const t of await teams(compId)) out[t.id] = { cash: t.cash, realised: t.realised, positions: {} };
    for (const p of await db.all('SELECT p.* FROM positions p JOIN teams t ON t.id = p.team_id WHERE t.comp_id = ?', compId))
      out[p.team_id].positions[p.asset_id] = { long: p.long_qty, longCost: p.long_cost, short: p.short_qty, shortProceeds: p.short_proceeds };
    return out;
  }
  async function saveAccount(teamId, a) {
    await db.run('UPDATE teams SET cash = ?, realised = ? WHERE id = ?', a.cash, a.realised, teamId);
    for (const [id, p] of Object.entries(a.positions)) {
      if (!p.long && !p.short) await db.run('DELETE FROM positions WHERE team_id = ? AND asset_id = ?', teamId, Number(id));
      else (await db.run(`INSERT INTO positions VALUES(?,?,?,?,?,?) ON CONFLICT(team_id, asset_id) DO UPDATE SET
        long_qty = excluded.long_qty, long_cost = excluded.long_cost, short_qty = excluded.short_qty, short_proceeds = excluded.short_proceeds`,
      teamId, Number(id), p.long, p.longCost, p.short, p.shortProceeds));
    }
  }
  /** Books trades one by one so every ledger line carries the running cash balance. */
  async function book(c, teamId, acct, trades, source, reason, actor) {
    for (const t of trades) {
      applyTrade(acct, t.assetId, t.side, t.qty, t.price);
      await db.run(`INSERT INTO trades(comp_id,team_id,day,asset_id,side,qty,price,value,realised,cash_after,source,reason,actor,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        c.id, teamId, c.day, t.assetId, t.side, t.qty, t.price, t.value, t.realised, acct.cash, source, reason, actor, now());
    }
    await saveAccount(teamId, acct);
  }
  const marginEvent = async (c, teamId, type, detail) =>
    await db.run('INSERT INTO margin_events(comp_id,team_id,day,type,detail,at) VALUES(?,?,?,?,?,?)', c.id, teamId, c.day, type, JSON.stringify(detail), now());
  const brief = (v) => ({ available: v.available, collateral: v.collateral, restricted: v.restricted, cash: v.cash, shortValue: v.shortValue, equity: v.equity });

  // ---------- news ----------
  const newsPool = async (compId, day) => (await db.all('SELECT id FROM news WHERE comp_id = ? AND day = ? ORDER BY id', compId, day)).map((n) => n.id);
  const released = async (compId, day) => !!(await db.get('SELECT 1 FROM news_releases WHERE comp_id = ? AND day = ?', compId, day));
  async function ensureAllocation(c, day, { regenerate = false } = {}) {
    if (regenerate) {
      if (await released(c.id, day)) conflict('This day’s news has been released. Allocations are final.');
      await db.run('DELETE FROM news_alloc WHERE comp_id = ? AND day = ?', c.id, day);
    }
    const k = c.config.newsPerTeam;
    if (!k) return;
    const existing = {};
    for (const r of await db.all('SELECT team_id, news_id FROM news_alloc WHERE comp_id = ? AND day = ? ORDER BY slot', c.id, day)) (existing[r.team_id] ??= []).push(r.news_id);
    const pool = await newsPool(c.id, day);
    if (pool.length < k) bad(`Day ${day} has ${pool.length} news cards; each team needs ${k}.`);
    const hands = allocateNews((await teams(c.id)).map((t) => t.id), pool, k, existing);
    for (const [t, cards] of Object.entries(hands)) for (const [i, n] of cards.entries()) await db.run('INSERT INTO news_alloc VALUES(?,?,?,?,?)', c.id, Number(t), day, i, n);
  }

  /** Deals one team more of today's cards at random after the release. Later days are dealt as usual. */
  async function sendExtraNews(id, { teamId, day, count }, actor) {
    if (!Number.isInteger(count) || count < 1) bad('Choose how many cards to send.');
    return db.tx(async () => {
      const c = await comp(id), t = await db.get('SELECT * FROM teams WHERE id = ? AND comp_id = ?', Number.isInteger(teamId) ? teamId : 0, id);
      if (!t) throw new HttpError(404, 'Team not found.');
      if (!t.active) bad(`${t.name} is disabled.`);
      if (!['running', 'paused'].includes(c.status) || c.day !== day) conflict('Extra news can only be sent for the current day.');
      if (!(await released(id, day))) conflict('Release the day’s news first.');
      if (PHASE_INDEX[c.phase] > PHASE_INDEX.FINAL_EDIT) conflict('Orders are locked for today, so extra news can no longer help.');
      const pool = await db.all('SELECT id, headline FROM news WHERE comp_id = ? AND day = ?', id, day), held = await db.all('SELECT news_id, slot FROM news_alloc WHERE team_id = ? AND day = ?', teamId, day);
      const left = pool.filter((n) => !held.some((h) => h.news_id === n.id));
      if (count > left.length) bad(left.length ? `${t.name} can receive at most ${left.length} more card${left.length > 1 ? 's' : ''} today.` : `${t.name} already has all of today’s cards.`);
      const cards = Array.from({ length: count }, () => left.splice(crypto.randomInt(left.length), 1)[0]);
      let slot = Math.max(c.config.newsPerTeam - 1, ...held.map((h) => h.slot));
      for (const n of cards) await db.run('INSERT INTO news_alloc VALUES(?,?,?,?,?)', id, teamId, day, ++slot, n.id);
      await audit(id, actor, 'extra_news_sent', { team: t.name, day, cards: cards.map((n) => n.headline) });
      return { sent: cards.length };
    });
  }

  // ---------- readiness ----------
  async function pricesOutsideLimit(c, assetId) {
    const by = {};
    for (const r of await db.all('SELECT a.id, a.symbol, p.day, p.price FROM prices p JOIN assets a ON a.id = p.asset_id WHERE a.comp_id = ? ORDER BY a.id, p.day', c.id)) if (!assetId || r.id === assetId) (by[r.id] ??= { symbol: r.symbol, prices: {} }).prices[r.day] = r.price;
    return Object.values(by).flatMap((a) => priceLimitErrors(a.symbol, a.prices, c.config.days));
  }
  async function preflight(c) {
    const issues = [], as = (await assets(c.id)).filter((a) => a.active), ts = (await teams(c.id)).filter((t) => t.active);
    if (!ts.length) issues.push('Add at least one team.');
    if (!as.length) issues.push('Add at least one active asset.');
    const have = new Set((await db.all('SELECT p.asset_id, p.day FROM prices p JOIN assets a ON a.id = p.asset_id WHERE a.comp_id = ?', c.id)).map((r) => `${r.asset_id}:${r.day}`));
    for (const a of await assets(c.id)) {
      const miss = [];
      for (let d = 0; d <= c.config.days; d++) if (!have.has(`${a.id}:${d}`)) miss.push(d);
      if (miss.length) issues.push(`${a.symbol} has no price for day ${miss.join(', ')}.`);
    }
    issues.push(...await pricesOutsideLimit(c));
    for (let d = 1; d <= c.config.days; d++) {
      const n = (await newsPool(c.id, d)).length;
      if (n < c.config.newsPerTeam) issues.push(`Day ${d} has ${n} news cards; each team needs ${c.config.newsPerTeam}.`);
    }
    const notes = [];
    for (let d = 1; d <= c.config.days; d++) {
      const n = (await newsPool(c.id, d)).length;
      if (n >= c.config.newsPerTeam && n !== c.config.newsPerDay) notes.push(`Day ${d} has ${n} news cards; you planned ${c.config.newsPerDay}.`);
    }
    if (ts.length !== c.config.plannedTeams) notes.push(`${ts.length} active teams; you planned ${c.config.plannedTeams}.`);
    if (as.length !== c.config.plannedAssets) notes.push(`${as.length} active assets; you planned ${c.config.plannedAssets}.`);
    return { issues, notes };
  }

  // ---------- phase effects ----------
  async function snapshotOrders(c, stage) {
    for (const t of await teams(c.id)) {
      const sub = await db.get('SELECT orders FROM submissions WHERE team_id = ? AND day = ? AND stage = ? ORDER BY id DESC LIMIT 1', t.id, c.day, stage);
      let orders = sub?.orders, source = 'submitted';
      if (!sub && stage === 'final' && c.config.unconfirmedPolicy === 'intent') {
        const i = await db.get(`SELECT orders, source FROM order_snapshots WHERE team_id = ? AND day = ? AND stage = 'initial'`, t.id, c.day);
        if (i && i.source === 'submitted') { orders = i.orders; source = 'carried_from_intent'; }
      }
      if (!orders) { orders = '{}'; source = 'none'; }
      await db.run('INSERT INTO order_snapshots VALUES(?,?,?,?,?,?,?)', c.id, t.id, c.day, stage, orders, source, now());
    }
  }
  /** The team's intentions exactly as frozen when the initial window closed. */
  async function frozenIntent(teamId, day) {
    const i = await db.get(`SELECT orders FROM order_snapshots WHERE team_id = ? AND day = ? AND stage = 'initial'`, teamId, day);
    return i ? JSON.parse(i.orders) : {};
  }
  async function executeDay(c) {
    // Primary key on (competition, day) makes a second execution impossible.
    await db.run('INSERT INTO executions VALUES(?,?,?)', c.id, c.day, now());
    const prices = await currentPrices(c), am = await assetMap(c.id);
    for (const t of await teams(c.id)) {
      const snap = await db.get(`SELECT orders FROM order_snapshots WHERE team_id = ? AND day = ? AND stage = 'final'`, t.id, c.day);
      const orders = snap ? JSON.parse(snap.orders) : {};
      if (!Object.keys(orders).length) continue;
      const acct = await account(t.id), ev = evaluateOrders(acct, orders, prices, am, c.config);
      const errors = [...compareOrders(await frozenIntent(t.id, c.day), orders, am, c.config, prices).errors, ...ev.errors];
      if (errors.length) {
        await marginEvent(c, t.id, 'orders_rejected', { errors, orders });
        await audit(c.id, 'system', 'orders_rejected', { team: t.name, errors });
        continue;
      }
      await book(c, t.id, acct, ev.trades, 'order', null, t.username);
    }
  }
  async function doSquareOff(c, t, prices, reason, actor) {
    const acct = await account(t.id), before = valuePortfolio(acct, prices, c.config.collateralPct);
    const { trades, after } = squareOff(acct, prices, c.config.collateralPct);
    if (!trades.length) return trades;
    await book(c, t.id, acct, trades, 'square_off', reason, actor);
    await marginEvent(c, t.id, 'square_off', { before: brief(before), after: brief(after), trades });
    if (isBreached(after)) await marginEvent(c, t.id, 'insolvent', brief(after));
    return trades;
  }
  async function closeDay(c) {
    await db.run('UPDATE competitions SET closed_day = ? WHERE id = ?', c.day, c.id);
    c.closed_day = c.day;
    const prices = await currentPrices(c);
    for (const t of await teams(c.id)) {
      const acct = await account(t.id);
      if (c.config.closeShortsDaily) {
        const { trades } = coverAllShorts(acct, prices);
        if (trades.length) await book(c, t.id, acct, trades, 'day_end', 'Shorts close at the end of each day', 'system');
      }
      const v = valuePortfolio(acct, prices, c.config.collateralPct);
      if (!isBreached(v)) continue;
      await marginEvent(c, t.id, 'breach', { policy: c.config.marginPolicy, ...brief(v) });
      if (c.config.marginPolicy === 'auto') await doSquareOff(c, t, prices, 'Margin breach at market close', 'system');
    }
    await saveSnapshots(c);
  }
  async function saveSnapshots(c) {
    const prices = await currentPrices(c), am = await assetMap(c.id), cl = await classes(c.id), day = c.closed_day, acc = await accounts(c.id);
    for (const t of await teams(c.id)) {
      const v = valuePortfolio(acc[t.id], prices, c.config.collateralPct);
      const prev = await db.get('SELECT data FROM snapshots WHERE team_id = ? AND day < ? ORDER BY day DESC LIMIT 1', t.id, day);
      const base = prev ? JSON.parse(prev.data).equity : c.config.initialCapital;
      const data = { ...v, exposure: exposures(v, am, cl), dailyReturn: base > 0 ? v.equity / base - 1 : 0, cumReturn: v.equity / c.config.initialCapital - 1 };
      await db.run('INSERT INTO snapshots VALUES(?,?,?,?,NULL,?) ON CONFLICT(team_id, day) DO UPDATE SET data = excluded.data, at = excluded.at', c.id, t.id, day, JSON.stringify(data), now());
    }
    for (const r of await leaderboard(c)) await db.run('UPDATE snapshots SET rank = ? WHERE team_id = ? AND day = ?', r.rank, r.teamId, day);
  }
  /** Admin corrections made after the close must be reflected in that day's stored snapshot. */
  const refreshSnapshot = async (c) => { if (c.status !== 'setup' && c.phase === 'MARKET_CLOSE') await saveSnapshots(c); };

  async function leaderboard(c) {
    const prices = await currentPrices(c);
    const acc = await accounts(c.id), hist = {};
    for (const h of await db.all('SELECT team_id, data FROM snapshots WHERE comp_id = ? AND day >= 1 AND day <= ? ORDER BY day', c.id, c.closed_day)) (hist[h.team_id] ??= []).push(JSON.parse(h.data).dailyReturn);
    const rows = (await teams(c.id)).map((t) => {
      const v = valuePortfolio(acc[t.id], prices, c.config.collateralPct), daily = hist[t.id] ?? [];
      const mean = daily.length ? daily.reduce((a, b) => a + b, 0) / daily.length : 0;
      const sd = daily.length > 1 ? Math.sqrt(daily.reduce((a, b) => a + (b - mean) ** 2, 0) / (daily.length - 1)) : 0;
      const riskAdj = sd > 1e-12 ? mean / sd : 0;
      const score = { portfolio_value: v.equity, realised_pnl: v.realised, risk_adjusted: riskAdj }[c.config.winner];
      return { teamId: t.id, name: t.name, active: !!t.active, equity: v.equity, realised: v.realised, riskAdj, score,
        dailyReturn: daily.at(-1) ?? 0, cumReturn: v.equity / c.config.initialCapital - 1 };
    }).sort((a, b) => b.score - a.score || a.teamId - b.teamId);
    rows.forEach((r, i) => { r.rank = i && rows[i - 1].score === r.score ? rows[i - 1].rank : i + 1; });
    return rows;
  }

  // ---------- state machine ----------
  async function setPhase(c, day, phase) {
    const secs = c.config.durations[phase], ms = secs ? secs * 1000 : null;
    c.day = day; c.phase = phase;
    c.phase_ends_at = c.status === 'running' && ms ? now() + ms : null;
    c.remaining_ms = c.status === 'paused' ? ms : null;
    await db.run('UPDATE competitions SET day=?, phase=?, phase_ends_at=?, remaining_ms=?, heartbeat_at=? WHERE id=?', day, phase, c.phase_ends_at, c.remaining_ms, now(), c.id);
    if (phase === 'NEWS_RELEASE') { await ensureAllocation(c, day); await db.run('INSERT INTO news_releases VALUES(?,?,?)', c.id, day, now()); }
    if (phase === 'INTENT_LOCKED') await snapshotOrders(c, 'initial');
    if (phase === 'ORDER_LOCK') await snapshotOrders(c, 'final');
    if (phase === 'MARKET_OPEN') await executeDay(c);
    if (phase === 'MARKET_CLOSE') await closeDay(c);
  }
  /** Moves exactly one step; returns false once the competition has finished. */
  async function step(c, actor) {
    const i = PHASE_INDEX[c.phase], from = `Day ${c.day} ${c.phase}`;
    if (i < PHASES.length - 1) await setPhase(c, c.day, PHASES[i + 1].key);
    else if (c.day < c.config.days) await setPhase(c, c.day + 1, PHASES[0].key);
    else {
      await db.run(`UPDATE competitions SET status='finished', phase_ends_at=NULL, remaining_ms=NULL WHERE id=?`, c.id);
      c.status = 'finished';
      await saveSnapshots(c);
    }
    await audit(c.id, actor, c.status === 'finished' ? 'competition_finished' : 'phase', { from, to: c.status === 'finished' ? 'FINISHED' : `Day ${c.day} ${c.phase}` });
    return c.status !== 'finished';
  }
  async function advance(id, expect, actor) {
    return db.tx(async () => {
      const c = await comp(id);
      if (!['running', 'paused'].includes(c.status)) conflict('The competition is not running.');
      if (expect && (expect.day !== c.day || expect.phase !== c.phase)) conflict('The competition has already moved on.');
      // In automatic mode a zero-second phase is passed straight through.
      while ((await step(c, actor)) && c.config.autoAdvance && !c.config.durations[c.phase]) actor = 'system';
      return c;
    });
  }
  /**
   * Brings the clock up to date. There is no background process: every request calls this first, and deadlines are
   * judged against the stored end time, so an order is late the moment the timer runs out even if nobody has asked yet.
   */
  async function settle(id) {
    const c = await comp(id), t = now();
    if (c.status !== 'running') return;
    const gap = t - (c.heartbeat_at ?? t);
    if (gap > OUTAGE_MS) return db.tx(async () => {
      // Nobody could reach the site: freeze where it stopped instead of racing through missed phases.
      const x = await comp(id);
      if (x.status !== 'running' || x.heartbeat_at !== c.heartbeat_at) return;
      const rem = x.phase_ends_at === null ? null : Math.max(0, x.phase_ends_at - x.heartbeat_at);
      await db.run(`UPDATE competitions SET status='paused', phase_ends_at=NULL, remaining_ms=? WHERE id=?`, rem, id);
      await audit(id, 'system', 'paused_after_outage', { outageSeconds: Math.round(gap / 1000), remainingMs: rem });
    });
    if (c.config.autoAdvance && (c.phase_ends_at === null || c.phase_ends_at <= t)) {
      try {
        await db.tx(async () => {
          // Dozens of browsers arrive at zero together; one moves the clock and the rest carry on.
          const mine = await db.get(`SELECT id FROM competitions WHERE id=? AND status='running' AND day=? AND phase=? FOR UPDATE SKIP LOCKED`, id, c.day, c.phase);
          if (mine) await advance(id, { day: c.day, phase: c.phase }, 'system');
        });
      } catch (e) {
        if (e.status === 409) return;
        console.error('Automatic step failed:', e.message);
        await db.tx(async () => {
          const x = await comp(id);
          if (x.status !== 'running' || x.day !== c.day || x.phase !== c.phase) return;
          await audit(id, 'system', 'auto_advance_failed', { error: e.message });
          await pause(id, 'system');
        });
      }
    } else if (gap > 5000) await db.run('UPDATE competitions SET heartbeat_at = ? WHERE id = ?', t, id);
  }
  async function start(id, actor) {
    await db.tx(async () => {
      const c = await comp(id);
      if (c.status !== 'setup') conflict('The competition has already started.');
      const { issues } = await preflight(c);
      if (issues.length) bad('The competition is not ready to start.', { issues });
      await db.run(`UPDATE teams SET cash = ?, realised = 0 WHERE comp_id = ?`, c.config.initialCapital, id);
      await db.run(`UPDATE competitions SET status='running', prices_locked=1 WHERE id=?`, id);
      c.status = 'running';
      await saveSnapshots(c); // Day 0
      await audit(id, actor, 'competition_started', { config: c.config });
      await setPhase(c, 1, 'DAY_BEGIN');
    });
  }
  async function pause(id, actor) {
    await db.tx(async () => {
      const c = await comp(id);
      if (c.status !== 'running') conflict('The competition is not running.');
      const rem = c.phase_ends_at === null ? null : Math.max(0, c.phase_ends_at - now());
      await db.run(`UPDATE competitions SET status='paused', phase_ends_at=NULL, remaining_ms=? WHERE id=?`, rem, id);
      await audit(id, actor, 'paused', { remainingMs: rem });
    });
  }
  async function resume(id, actor) {
    await db.tx(async () => {
      const c = await comp(id);
      if (c.status !== 'paused') conflict('The competition is not paused.');
      await db.run(`UPDATE competitions SET status='running', phase_ends_at=?, remaining_ms=NULL, heartbeat_at=? WHERE id=?`, c.remaining_ms === null ? null : now() + c.remaining_ms, now(), id);
      await audit(id, actor, 'resumed', {});
    });
  }
  async function adjustTime(id, seconds, actor) {
    if (!Number.isInteger(seconds) || Math.abs(seconds) > 86400) bad('Enter a whole number of seconds.');
    await db.tx(async () => {
      const c = await comp(id), t = now();
      if (c.status === 'running') await db.run('UPDATE competitions SET phase_ends_at = ? WHERE id = ?', Math.max(t, Math.max(c.phase_ends_at ?? t, t) + seconds * 1000), id);
      else if (c.status === 'paused') await db.run('UPDATE competitions SET remaining_ms = ? WHERE id = ?', Math.max(0, (c.remaining_ms ?? 0) + seconds * 1000), id);
      else conflict('The competition is not running.');
      await audit(id, actor, 'time_adjusted', { seconds, day: c.day, phase: c.phase });
    });
  }
  async function updateConfig(id, patch, actor) {
    await db.tx(async () => {
      const c = await comp(id), before = {};
      if (patch.name !== undefined) {
        const name = String(patch.name).trim();
        if (!name || name.length > 80) bad('Enter a competition name of up to 80 characters.');
        await db.run('UPDATE competitions SET name = ? WHERE id = ?', name, id);
      }
      const cfg = { ...c.config };
      for (const [k, v] of Object.entries(patch.config ?? {})) {
        if (!CONFIG_RULES[k]) bad(`Unknown setting: ${k}`);
        if (!CONFIG_RULES[k](v)) bad(`Invalid value for ${k}.`);
        if (JSON.stringify(cfg[k]) === JSON.stringify(v)) continue;
        if (c.status !== 'setup' && LOCKED_AFTER_START.includes(k)) conflict(`${k} cannot be changed after the competition has started.`);
        before[k] = cfg[k]; cfg[k] = v;
      }
      if (cfg.newsPerTeam > cfg.newsPerDay) bad('News cards per team cannot exceed the daily pool.');
      if (before.newsPerTeam !== undefined) await db.run('DELETE FROM news_alloc WHERE comp_id = ?', id);
      await db.run('UPDATE competitions SET config = ? WHERE id = ?', JSON.stringify(cfg), id);
      await audit(id, actor, 'settings_changed', { name: patch.name, from: before, to: Object.fromEntries(Object.keys(before).map((k) => [k, cfg[k]])) });
    });
  }

  // ---------- orders ----------
  /** The stage open for order entry right now, or null. Uses only the server clock. */
  function openStage(c) {
    if (c.status !== 'running') return null;
    if (c.phase_ends_at !== null && c.phase_ends_at <= now()) return null;
    return { INITIAL_ORDERS: 'initial', FINAL_EDIT: 'final' }[c.phase] ?? null;
  }
  function parse(raw) { try { return normaliseOrders(raw); } catch (e) { bad(e.message); } }
  async function saveDraft(teamId, { day, stage, orders, client }) {
    const clean = parse(orders);
    return await db.tx(async () => {
      const t = await db.get('SELECT * FROM teams WHERE id = ?', teamId), c = await comp(t.comp_id);
      if (openStage(c) !== stage || c.day !== day) conflict('The order window is closed.');
      const am = await assetMap(c.id);
      if (Object.keys(clean).some((id) => !am[id])) bad('Unknown asset in order.');
      await db.run(`INSERT INTO drafts VALUES(?,?,?,?,1,?,?) ON CONFLICT(team_id, day, stage) DO UPDATE SET orders=excluded.orders, rev=drafts.rev+1, client=excluded.client, at=excluded.at`,
        teamId, day, stage, JSON.stringify(clean), String(client ?? '').slice(0, 40), now());
      await db.run('UPDATE teams SET version = version + 1 WHERE id = ?', teamId); // teammates pick up the change
      return { rev: (await db.get('SELECT rev FROM drafts WHERE team_id=? AND day=? AND stage=?', teamId, day, stage)).rev };
    });
  }
  async function submit(teamId, { day, stage, orders, client }, actor) {
    const clean = parse(orders);
    return db.tx(async () => {
      const t = await db.get('SELECT * FROM teams WHERE id = ?', teamId), c = await comp(t.comp_id);
      if (openStage(c) !== stage || c.day !== day) conflict('The order window is closed. Your orders were not changed.');
      const am = await assetMap(c.id);
      if (stage === 'final') {
        const dev = compareOrders(await frozenIntent(teamId, day), clean, am, c.config, await currentPrices(c));
        if (!dev.ok) throw new HttpError(422, dev.errors[0], { errors: dev.errors, assetErrors: dev.assetErrors });
      }
      const ev = evaluateOrders(await account(teamId), clean, await currentPrices(c), am, c.config);
      if (!ev.ok) throw new HttpError(422, ev.errors[0], { errors: ev.errors, assetErrors: ev.assetErrors, shortfall: ev.shortfall });
      await saveDraft(teamId, { day, stage, orders: clean, client });
      const text = JSON.stringify(clean);
      const last = await db.get('SELECT id, orders, at FROM submissions WHERE team_id=? AND day=? AND stage=? ORDER BY id DESC LIMIT 1', teamId, day, stage);
      if (last?.orders === text) return { at: last.at }; // retry or double click
      const at = now();
      await db.run('INSERT INTO submissions(comp_id,team_id,day,stage,orders,at,actor) VALUES(?,?,?,?,?,?,?)', c.id, teamId, day, stage, text, at, actor);
      await db.run('UPDATE competitions SET admin_version = admin_version + 1 WHERE id = ?', c.id);
      return { at };
    });
  }

  // ---------- audited interventions ----------
  function needReason(r) { const s = String(r ?? '').trim(); if (s.length < 3) bad('Give a reason; it is kept in the audit log.'); return s.slice(0, 500); }
  async function teamIn(c, teamId) { const t = await db.get('SELECT * FROM teams WHERE id = ? AND comp_id = ?', teamId, c.id); if (!t) throw new HttpError(404, 'Team not found.'); return t; }
  function started(c) { if (c.status === 'setup') conflict('The competition has not started.'); if (c.phase === 'ORDER_LOCK' && c.status !== 'finished') conflict('Orders are locked. Wait until they have executed.'); }
  async function adminTrade(id, teamId, { assetId, side, qty }, reason, actor) {
    reason = needReason(reason);
    if (!SIDES.includes(side)) bad('Choose buy, sell, short or cover.');
    await db.tx(async () => {
      const c = await comp(id), t = await teamIn(c, teamId); started(c);
      if (side === 'short' && c.config.closeShortsDaily && c.closed_day === c.day) conflict('The market has closed and all shorts were closed with it. Open a short on the next day.');
      const orders = parse({ [assetId]: { [side]: qty } });
      if (!Object.keys(orders).length) bad('Enter a quantity.');
      const acct = await account(teamId), ev = evaluateOrders(acct, orders, await currentPrices(c), await assetMap(id), c.config);
      if (!ev.ok) throw new HttpError(422, ev.errors[0], { errors: ev.errors });
      await book(c, teamId, acct, ev.trades, 'admin', reason, actor);
      await audit(id, actor, 'intervention_trade', { team: t.name, assetId, side, qty, reason });
      await refreshSnapshot(c);
    });
  }
  async function adminCash(id, teamId, amount, reason, actor) {
    reason = needReason(reason);
    if (!Number.isSafeInteger(amount) || !amount || Math.abs(amount) > 1e13) bad('Enter a non-zero amount.');
    await db.tx(async () => {
      const c = await comp(id), t = await teamIn(c, teamId); started(c);
      const acct = cloneAccount((await account(teamId))); acct.cash += amount;
      if (valuePortfolio(acct, await currentPrices(c), c.config.collateralPct).available < 0) bad('That would leave the team without enough available cash.');
      await saveAccount(teamId, acct);
      await audit(id, actor, 'intervention_cash', { team: t.name, amount, reason });
      await refreshSnapshot(c);
    });
  }
  async function adminSquareOff(id, teamId, reason, actor) {
    reason = needReason(reason);
    await db.tx(async () => {
      const c = await comp(id), t = await teamIn(c, teamId); started(c);
      if (!(await doSquareOff(c, t, await currentPrices(c), reason, actor)).length) bad('This team is not in margin breach.');
      await audit(id, actor, 'intervention_square_off', { team: t.name, reason });
      await refreshSnapshot(c);
    });
  }

  // ---------- creation, cloning, sandbox reset ----------
  async function createCompetition({ name, mode }, actor) {
    if (!['live', 'sandbox'].includes(mode)) bad('Choose live or sandbox.');
    name = String(name ?? '').trim(); if (!name || name.length > 80) bad('Enter a competition name of up to 80 characters.');
    return await db.tx(async () => {
      const id = (await db.insert('INSERT INTO competitions(name,mode,config,created_at) VALUES(?,?,?,?)', name, mode, JSON.stringify(DEFAULT_CONFIG), now()));
      for (const [n, com] of DEFAULT_CLASSES) await db.run('INSERT INTO classes(comp_id,name,commodity) VALUES(?,?,?)', id, n, com);
      await audit(id, actor, 'competition_created', { name, mode });
      return id;
    });
  }
  /** Copies settings, assets, prices and news (never teams or results) into a new competition. */
  async function cloneCompetition(srcId, { name, mode }, actor) {
    return await db.tx(async () => {
      const src = await comp(srcId), id = await createCompetition({ name, mode }, actor);
      await db.run('UPDATE competitions SET config = ? WHERE id = ?', JSON.stringify(src.config), id);
      await db.run('DELETE FROM classes WHERE comp_id = ?', id);
      const cm = {}, am = {};
      for (const c of await classes(srcId)) cm[c.id] = (await db.insert('INSERT INTO classes(comp_id,name,commodity) VALUES(?,?,?)', id, c.name, c.commodity));
      for (const a of await assets(srcId)) {
        am[a.id] = (await db.insert('INSERT INTO assets(comp_id,class_id,name,symbol,descr,active,shortable) VALUES(?,?,?,?,?,?,?)', id, cm[a.classId], a.name, a.symbol, a.descr, +a.active, +a.shortable));
        for (const p of await db.all('SELECT day, price FROM prices WHERE asset_id = ?', a.id)) await db.run('INSERT INTO prices VALUES(?,?,?)', am[a.id], p.day, p.price);
      }
      for (const n of (await db.all('SELECT * FROM news WHERE comp_id = ? ORDER BY id', srcId)))
        await db.run('INSERT INTO news(comp_id,day,headline,content,asset_id,class_id) VALUES(?,?,?,?,?,?)', id, n.day, n.headline, n.content, am[n.asset_id] ?? null, cm[n.class_id] ?? null);
      return id;
    });
  }
  async function resetSandbox(id, actor) {
    await db.tx(async () => {
      const c = await comp(id);
      if (c.mode !== 'sandbox') throw new HttpError(403, 'Only a sandbox competition can be reset.');
      for (const t of ['news_alloc', 'news_releases', 'submissions', 'order_snapshots', 'executions', 'trades', 'snapshots', 'margin_events']) await db.run(`DELETE FROM ${t} WHERE comp_id = ?`, id);
      for (const t of ['positions', 'drafts']) await db.run(`DELETE FROM ${t} WHERE team_id IN (SELECT id FROM teams WHERE comp_id = ?)`, id);
      await db.run('UPDATE teams SET cash = 0, realised = 0 WHERE comp_id = ?', id);
      await db.run(`UPDATE competitions SET status='setup', day=0, phase=NULL, phase_ends_at=NULL, remaining_ms=NULL, closed_day=0, prices_locked=0 WHERE id=?`, id);
      await audit(id, actor, 'sandbox_reset', {});
    });
  }

  return {
    comp, teams, classes, assets, assetMap, currentPrices, account, accounts, audit, released, ensureAllocation, sendExtraNews, preflight, pricesOutsideLimit, leaderboard, openStage,
    start, pause, resume, advance, settle, adjustTime, updateConfig, saveDraft, submit, adminTrade, adminCash, adminSquareOff,
    createCompetition, cloneCompetition, resetSandbox,
  };
}
