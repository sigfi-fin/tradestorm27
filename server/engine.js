// Competition engine: state machine, news allocation, orders, execution, margin, snapshots.
// Every state change runs in one database transaction holding the competition's row lock.
import crypto from 'node:crypto';
import { PHASES, PHASE_INDEX, DEFAULT_DURATIONS } from '../shared/phases.js';
import { normaliseOrders, evaluateOrders, applyTrade, valuePortfolio, isBreached, squareOff, coverAllShorts, priceLimitErrors, compareOrders, exposures, cloneAccount, SIDES } from '../shared/calc.js';
import { DEFAULT_CLASSES, inOrder, mergeClassesSql } from './classes.js';
import { checkSpecial, evaluateFund, patchRound, roundOf, rulesOn, settleRound, FINALE_SWITCH } from './rounds.js';
import { analyse, commentaryLines } from './pulse.js';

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
  manualResults: true,             // organisers confirm each settlement and release its results; the clock waits for both
  autoAdvance: true, durations: DEFAULT_DURATIONS,
  leaderboard: 'hidden',           // hidden | ranks | full
  winner: 'portfolio_value',       // portfolio_value | realised_pnl | risk_adjusted
};
const LOCKED_AFTER_START = ['days', 'initialCapital', 'plannedTeams', 'plannedAssets', 'newsPerDay', 'newsPerTeam', 'collateralPct', 'allowShort', 'closeShortsDaily', 'maxAssetPct', 'maxOrderQty', 'deviationPct', 'allowNewOrders', 'allowCancel', 'allowReversal', 'extraAssets', 'extraCap', 'extraCapTotal', 'extraShort', 'manualResults'];
const num = (lo, hi, int = true) => (v) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi && (!int || Number.isInteger(v));
const oneOf = (...xs) => (v) => xs.includes(v);
const CONFIG_RULES = {
  days: num(1, 30), initialCapital: num(100, 1e12), plannedTeams: num(1, 100), plannedAssets: num(1, 200), newsPerDay: num(1, 100), newsPerTeam: num(0, 100),
  collateralPct: num(100, 1000, false), allowShort: oneOf(true, false), closeShortsDaily: oneOf(true, false), maxAssetPct: num(0, 1000, false), maxOrderQty: num(0, 1e8),
  deviationPct: num(0, 100, false), allowNewOrders: oneOf(true, false), allowCancel: oneOf(true, false), allowReversal: oneOf(true, false),
  extraAssets: num(0, 200), extraCap: num(100, 1e12), extraCapTotal: oneOf(true, false), extraShort: oneOf(true, false),
  marginPolicy: oneOf('auto', 'manual'), unconfirmedPolicy: oneOf('intent', 'none'), autoAdvance: oneOf(true, false), manualResults: oneOf(true, false),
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
  let recorded = (_id, _actor, _label, fn) => fn();
  /** Every organiser action and phase change passes through here, which is also what tells browsers to refetch. */
  async function audit(compId, actor, type, detail = {}) {
    await db.run('INSERT INTO audit(comp_id,at,actor,type,detail) VALUES(?,?,?,?,?)', compId, now(), actor, type, JSON.stringify(detail));
    if (compId) await db.run('UPDATE competitions SET version = version + 1 WHERE id = ?', compId);
  }

  /** For the record only: organisers' screens refresh, teams' do not. */
  async function note(compId, actor, type, detail = {}) {
    await db.run('INSERT INTO audit(comp_id,at,actor,type,detail) VALUES(?,?,?,?,?)', compId, now(), actor, type, JSON.stringify(detail));
    await db.run('UPDATE competitions SET admin_version = admin_version + 1 WHERE id = ?', compId);
  }

  async function comp(id) {
    const c = await db.get(`SELECT * FROM competitions WHERE id = ? ${db.writing() ? 'FOR UPDATE' : ''}`, id); // one writer at a time per competition
    if (!c) throw new HttpError(404, 'Competition not found.');
    return { ...c, config: { ...DEFAULT_CONFIG, ...JSON.parse(c.config) } };
  }
  const teams = async (compId) => await db.all('SELECT * FROM teams WHERE comp_id = ? ORDER BY id', compId);
  const classes = async (compId) => inOrder(await db.all('SELECT * FROM classes WHERE comp_id = ? ORDER BY id', compId));
  const mergeClasses = (id) => db.exec(mergeClassesSql(`c.id = ${Number(id)}`));
  const assets = async (compId) => (await db.all('SELECT id, class_id AS "classId", name, symbol, descr, active, shortable FROM assets WHERE comp_id = ? ORDER BY id', compId))
    .map((a) => ({ ...a, active: !!a.active, shortable: !!a.shortable }));
  const assetMap = async (compId) => Object.fromEntries((await assets(compId)).map((a) => [a.id, a]));
  const pricesOn = async (compId, day) => Object.fromEntries(
    (await db.all('SELECT p.asset_id, p.price FROM prices p JOIN assets a ON a.id = p.asset_id WHERE a.comp_id = ? AND p.day = ?', compId, day)).map((r) => [r.asset_id, r.price]));
  /** The only price a participant may see or trade at: the latest published close. */
  const currentPrices = async (c) => await pricesOn(c.id, c.closed_day);

  async function account(teamId) {
    const t = await db.get('SELECT cash, realised, dues FROM teams WHERE id = ?', teamId);
    const positions = {};
    for (const p of (await db.all('SELECT * FROM positions WHERE team_id = ?', teamId)))
      positions[p.asset_id] = { long: p.long_qty, longCost: p.long_cost, short: p.short_qty, shortProceeds: p.short_proceeds };
    return { cash: t.cash, realised: t.realised, dues: t.dues, positions };
  }
  /** Every team's account in two queries. */
  async function accounts(compId) {
    const out = {};
    for (const t of await teams(compId)) out[t.id] = { cash: t.cash, realised: t.realised, dues: t.dues, positions: {} };
    for (const p of await db.all('SELECT p.* FROM positions p JOIN teams t ON t.id = p.team_id WHERE t.comp_id = ?', compId))
      out[p.team_id].positions[p.asset_id] = { long: p.long_qty, longCost: p.long_cost, short: p.short_qty, shortProceeds: p.short_proceeds };
    return out;
  }
  async function saveAccount(teamId, a) {
    await db.run('UPDATE teams SET cash = ?, realised = ?, dues = ? WHERE id = ?', a.cash, a.realised, a.dues ?? 0, teamId);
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

  // ---------- attacks ----------
  /**
   * The attacks that follow a settled round. Its three best results attack, even when they are losses; equal results
   * share a place. Choosing is open from the release of the results until the next round's news goes out.
   */
  async function attackRound(c, day = c.closed_day) {
    if (day < 1 || day >= c.config.days || day > c.closed_day) return null;
    const list = (await db.all('SELECT t.id, t.name, r.data FROM round_results r JOIN teams t ON t.id = r.team_id WHERE r.comp_id = ? AND r.day = ? AND t.active = 1 ORDER BY t.id', c.id, day)).map((r) => ({ teamId: r.id, team: r.name, total: JSON.parse(r.data).net })).sort((a, b) => b.total - a.total);
    list.forEach((r, i) => { r.place = i && list[i - 1].total === r.total ? list[i - 1].place : i + 1; });
    const made = await db.all('SELECT a.team_id, a.target_id, t.name FROM attacks a JOIN teams t ON t.id = a.target_id WHERE a.comp_id = ? AND a.day = ?', c.id, day), of = Object.fromEntries(made.map((m) => [m.team_id, m]));
    const before = (c.day === day && c.phase === 'MARKET_CLOSE') || (c.day === day + 1 && c.phase === 'DAY_BEGIN');
    return { day, released: c.released_day >= day, open: before && c.released_day >= day && ['running', 'paused'].includes(c.status), rows: list.filter((r) => r.place <= 3).map((r) => ({ ...r, targetId: of[r.teamId]?.target_id ?? null, target: of[r.teamId]?.name ?? null })) };
  }
  /** A team chooses once. Organisers can choose for a team, change a choice or clear it (targetId null) while choosing is open. */
  async function setAttack(id, { day, teamId, targetId }, actor, own = false) {
    return db.tx(async () => {
      const c = await comp(id), a = Number.isInteger(day) ? await attackRound(c, day) : null;
      if (!a?.open) conflict(a && !a.released ? 'Release the results of this round first.' : 'Attacks for this round are closed.');
      const from = a.rows.find((r) => r.teamId === teamId); if (!from) throw new HttpError(403, 'Only the best three teams of the round can attack.');
      if (targetId === null && !own) { await db.run('DELETE FROM attacks WHERE team_id = ? AND day = ?', teamId, day); await audit(id, actor, 'attack_cleared', { day, team: from.team }); return; }
      const t = await db.get('SELECT id, name FROM teams WHERE id = ? AND comp_id = ? AND active = 1', Number.isInteger(targetId) ? targetId : 0, id);
      if (!t) bad('Choose a team to attack.'); if (t.id === teamId) bad('A team cannot attack itself.');
      if (from.targetId === t.id) return;
      if (own && from.targetId) conflict(`Your team has already attacked ${from.target}.`);
      await db.run('INSERT INTO attacks VALUES(?,?,?,?,?,?) ON CONFLICT(team_id, day) DO UPDATE SET target_id = excluded.target_id, at = excluded.at, actor = excluded.actor', id, teamId, day, t.id, now(), actor);
      await audit(id, actor, 'team_attacked', { day, team: from.team, target: t.name });
    });
  }

  // ---------- readiness ----------
  async function pricesOutsideLimit(c, assetId, onlyDays) {
    const by = {};
    for (const r of await db.all('SELECT a.id, a.symbol, p.day, p.price FROM prices p JOIN assets a ON a.id = p.asset_id WHERE a.comp_id = ? ORDER BY a.id, p.day', c.id)) if (!assetId || r.id === assetId) (by[r.id] ??= { symbol: r.symbol, prices: {} }).prices[r.day] = r.price;
    return Object.values(by).flatMap((a) => priceLimitErrors(a.symbol, a.prices, c.config.days, onlyDays));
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
      const sub = await db.get('SELECT orders, special FROM submissions WHERE team_id = ? AND day = ? AND stage = ? ORDER BY id DESC LIMIT 1', t.id, c.day, stage);
      let orders = sub?.orders, source = 'submitted';
      if (!sub && stage === 'final' && c.config.unconfirmedPolicy === 'intent') {
        const i = await db.get(`SELECT orders, source FROM order_snapshots WHERE team_id = ? AND day = ? AND stage = 'initial'`, t.id, c.day);
        if (i && i.source === 'submitted') { orders = i.orders; source = 'carried_from_intent'; }
      }
      if (!orders) { orders = '{}'; source = 'none'; }
      await db.run('INSERT INTO order_snapshots(comp_id,team_id,day,stage,orders,source,at,special) VALUES(?,?,?,?,?,?,?,?)', c.id, t.id, c.day, stage, orders, source, now(), sub?.special ?? '{}');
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
    const prices = await currentPrices(c), am = await assetMap(c.id), rules = rulesOn(c.config, c.day, c.unlocked_day), round = roundOf(c.config, c.day);
    for (const t of await teams(c.id)) {
      const snap = await db.get(`SELECT orders, special FROM order_snapshots WHERE team_id = ? AND day = ? AND stage = 'final'`, t.id, c.day);
      const orders = snap ? JSON.parse(snap.orders) : {}, fund = snap ? JSON.parse(snap.special).fund ?? {} : {};
      if (Object.keys(fund).length) {
        const g = await grantOf(t.id, c.day), ev = g?.active && round.mechanic === 'capital' ? evaluateFund(round, g, fund, prices, am, c.config) : { errors: ['The additional capital was withdrawn.'] };
        if (ev.errors.length) { await marginEvent(c, t.id, 'orders_rejected', { errors: ev.errors, orders: fund }); await audit(c.id, 'system', 'orders_rejected', { team: t.name, errors: ev.errors }); }
        else for (const x of ev.trades) await db.run('INSERT INTO capital_trades(comp_id,team_id,day,asset_id,side,qty,entry,at) VALUES(?,?,?,?,?,?,?,?)', c.id, t.id, c.day, x.assetId, x.side, x.qty, x.price, now());
      }
      if (!Object.keys(orders).length) continue;
      const acct = await account(t.id), ev = evaluateOrders(acct, orders, prices, am, rules);
      const errors = [...compareOrders(await frozenIntent(t.id, c.day), orders, am, rules, prices).errors, ...ev.errors];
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
  const grantOf = async (teamId, day) => { const g = await db.get('SELECT amount, active FROM capital_grants WHERE team_id = ? AND day = ?', teamId, day); return g && { amount: g.amount, active: !!g.active }; };
  /**
   * Works out the whole settlement of the current round without writing anything. The organisers' preview shows
   * exactly this, and closeDay() then books exactly this.
   */
  async function planClose(c) {
    const missing = (await assets(c.id)).length - Object.keys(await pricesOn(c.id, c.day)).length;
    if (missing) bad(`${missing} asset${missing > 1 ? 's have' : ' has'} no closing price for Day ${c.day}.`);
    const outside = await pricesOutsideLimit(c, undefined, [c.day]);
    if (outside.length) bad(outside[0], { errors: outside });
    const before = await pricesOn(c.id, c.day - 1), after = await pricesOn(c.id, c.day), round = roundOf(c.config, c.day), acc = await accounts(c.id), last = c.day === c.config.days, funds = {};
    for (const x of await db.all('SELECT team_id, asset_id AS "assetId", side, qty, entry FROM capital_trades WHERE comp_id = ? AND day = ? ORDER BY id', c.id, c.day)) (funds[x.team_id] ??= []).push({ assetId: x.assetId, side: x.side, qty: x.qty, entry: x.entry });
    const specials = Object.fromEntries((await db.all(`SELECT team_id, special FROM order_snapshots WHERE comp_id = ? AND day = ? AND stage = 'final'`, c.id, c.day)).map((r) => [r.team_id, JSON.parse(r.special)]));
    const list = (await teams(c.id)).map((t) => {
      const acct = acc[t.id], r = settleRound({ round, positions: acct.positions, before, after, picks: specials[t.id]?.picks ?? [], fundTrades: funds[t.id] ?? [] });
      const owed = t.dues + r.owed, due = last ? owed : 0; // taken from cash once, after the final round
      const equityBefore = valuePortfolio(acct, before, c.config.collateralPct).equity;
      return { t, acct, r, due, equityBefore, equityAfter: equityBefore + r.net };
    });
    return { list, before, after, round, last, fingerprint: crypto.createHash('sha256').update(JSON.stringify(after)).digest('hex').slice(0, 16) };
  }
  async function closeDay(c) {
    const plan = await planClose(c), prices = plan.after, mark = async (table, teamId) => (await db.get(`SELECT COALESCE(MAX(id), 0) AS id FROM ${table} WHERE team_id = ?`, teamId)).id;
    await db.run('UPDATE competitions SET closed_day = ? WHERE id = ?', c.day, c.id);
    c.closed_day = c.day;
    for (const { t, r, due, equityBefore, equityAfter } of plan.list) {
      const acct = await account(t.id);
      // What the team may keep seeing until the results are released.
      const pre = { account: cloneAccount(acct), trades: await mark('trades', t.id), events: await mark('margin_events', t.id) };
      await db.run('INSERT INTO round_results VALUES(?,?,?,?,?,?)', c.id, t.id, c.day, JSON.stringify({ rows: r.rows, normal: r.normal, extra: r.extra, net: r.net, fund: r.fund, fundPnl: r.fundPnl, deployed: r.deployed, due, equityBefore, equityAfter }), JSON.stringify(pre), now());
      if (c.config.closeShortsDaily) {
        const { trades } = coverAllShorts(acct, prices);
        if (trades.length) await book(c, t.id, acct, trades, 'day_end', 'Shorts close at the end of each day', 'system');
      }
      // Cash already below zero was carried in from a multiplied loss; the team deals with that itself.
      const carried = pre.account.cash < 0, v = valuePortfolio(acct, prices, c.config.collateralPct);
      if (isBreached(v) && !carried) {
        await marginEvent(c, t.id, 'breach', { policy: c.config.marginPolicy, ...brief(v) });
        if (c.config.marginPolicy === 'auto') await doSquareOff(c, t, prices, 'Margin breach at market close', 'system');
      }
      if (!r.adjustments.length && !due) continue;
      // Privileges come after the margin check, so neither a multiplied nor a recorded loss ever sells a holding.
      const own = await account(t.id);
      const adjust = async (kind, assetId, base, amount) => {
        own.cash += amount; own.realised += amount;
        await db.run('INSERT INTO adjustments(comp_id,team_id,day,kind,asset_id,base,amount,cash_after,at) VALUES(?,?,?,?,?,?,?,?,?)', c.id, t.id, c.day, kind, assetId, base, amount, own.cash, now());
      };
      for (const a of r.adjustments) await adjust(a.kind, a.assetId, a.base, a.amount);
      for (const f of r.fund) await db.run('UPDATE capital_trades SET exit = ?, pnl = ? WHERE team_id = ? AND day = ? AND asset_id = ?', f.exit, f.pnl, t.id, c.day, f.assetId);
      own.dues = (own.dues ?? 0) + r.owed;
      if (due) { own.dues = 0; await adjust('capital_loss', null, -due, -due); }
      await saveAccount(t.id, own);
      if (own.cash < 0) await marginEvent(c, t.id, 'cash_below_zero', { available: valuePortfolio(own, prices, c.config.collateralPct).available });
    }
    await saveSnapshots(c);
    await audit(c.id, 'system', 'settlement_calculated', { day: c.day, teams: plan.list.map((x) => ({ team: x.t.name, normal: x.r.normal, adjustments: x.r.extra, net: x.r.net, recordedLoss: x.r.owed, deducted: x.due })) });
    await writeCommentary(c, c.day);
    if (!c.config.manualResults) await db.run('UPDATE competitions SET released_day = ? WHERE id = ?', c.day, c.id);
  }
  async function previewSettlement(id) {
    return db.snapshot(async () => {
      const c = await comp(id);
      if (c.phase !== 'MARKET_OPEN') conflict('There is no round waiting to be settled.');
      const p = await planClose(c), am = await assetMap(id), rows = p.list.map((x) => ({ teamId: x.t.id, name: x.t.name, before: x.equityBefore, normal: x.r.normal, extra: x.r.extra, net: x.r.net, recorded: x.r.owed, due: x.due, after: x.equityAfter,
        adjustments: x.r.adjustments.map((a) => ({ ...a, symbol: am[a.assetId]?.symbol ?? null })) })).sort((a, b) => b.after - a.after);
      rows.forEach((r, i) => { r.rank = i && rows[i - 1].after === r.after ? rows[i - 1].rank : i + 1; });
      return { day: c.day, theme: p.round.theme, fingerprint: p.fingerprint, rows, prices: Object.values(am).map((a) => ({ symbol: a.symbol, name: a.name, before: p.before[a.id], after: p.after[a.id] })) };
    });
  }
  /** The organisers' confirmation. A second click finds the round already settled and is refused. */
  async function settleDay(id, { day, fingerprint }, actor) {
    return db.tx(async () => {
      const c = await comp(id);
      if (c.day !== day || c.phase !== 'MARKET_OPEN') conflict('This round has already been settled.');
      if (!['running', 'paused'].includes(c.status)) conflict('The competition is not running.');
      if (fingerprint !== (await planClose(c)).fingerprint) conflict('Prices changed after this preview. Open the preview again.');
      await audit(id, actor, 'settlement_confirmed', { day });
      await step(c, actor);
    });
  }
  async function releaseResults(id, { day }, actor) {
    return db.tx(async () => {
      const c = await comp(id);
      if (c.closed_day !== day || c.released_day >= day) conflict(c.released_day >= day ? 'These results are already released.' : 'Settle the round first.');
      await db.run('UPDATE competitions SET released_day = ? WHERE id = ?', day, id);
      await audit(id, actor, 'results_released', { day });
    });
  }
  async function lockRound(id, { day }, actor) {
    return db.tx(async () => {
      const c = await comp(id);
      if (c.closed_day !== day || c.released_day < day) conflict('Settle the round and release its results first.');
      if (c.locked_day >= day) conflict('This round is already locked.');
      await db.run('UPDATE competitions SET locked_day = ? WHERE id = ?', day, id);
      await audit(id, actor, 'round_locked', { day });
    });
  }

  // ---------- special rounds ----------
  /** A round's mechanic is settled once teams can start planning for it; its name can change at any time. */
  const roundBegun = (c, day) => c.status === 'finished' || day < c.day || (day === c.day && PHASE_INDEX[c.phase] >= PHASE_INDEX.INITIAL_ORDERS);
  const dayIn = (c, day) => { if (!Number.isInteger(day) || day < 1 || day > c.config.days) bad('Unknown round.'); return day; };
  async function setRound(id, day, patch, actor) {
    return db.tx(async () => {
      const c = await comp(id); dayIn(c, day);
      const next = patchRound(c.config, day, patch); if (typeof next === 'string') bad(next);
      const was = roundOf(c.config, day), { theme: a, ...x } = was, { theme: b, ...y } = next;
      if (roundBegun(c, day) && Object.keys({ ...x, ...y }).some((k) => x[k] !== y[k])) conflict('This round has begun, so only its theme can change.');
      const { rounds = {}, ...cfg } = c.config;
      await db.run('UPDATE competitions SET config = ? WHERE id = ?', JSON.stringify({ ...cfg, rounds: { ...rounds, [day]: next } }), id);
      await audit(id, actor, 'round_configured', { day, from: was, to: next });
    });
  }
  async function setGrants(id, { day, grants }, actor) {
    if (!Array.isArray(grants) || grants.length > 200) bad('Choose at least one team.');
    return db.tx(async () => {
      const c = await comp(id); dayIn(c, day);
      if (roundOf(c.config, day).mechanic !== 'capital') conflict('This round has no additional capital.');
      if (roundBegun(c, day)) conflict('This round has begun, so allocations are final.');
      for (const g of grants) {
        const t = await teamIn(c, Number.isInteger(g.teamId) ? g.teamId : 0);
        if (g.amount === null) { await db.run('DELETE FROM capital_grants WHERE team_id = ? AND day = ?', t.id, day); await note(id, actor, 'capital_removed', { day, team: t.name }); continue; }
        if (!Number.isSafeInteger(g.amount) || g.amount < 100 || g.amount > 1e12) bad(`${t.name}: enter an amount in rupees.`);
        await db.run('INSERT INTO capital_grants VALUES(?,?,?,?,?) ON CONFLICT(team_id, day) DO UPDATE SET amount = excluded.amount, active = excluded.active', id, t.id, day, g.amount, g.active === false ? 0 : 1);
        await note(id, actor, 'capital_allocated', { day, team: t.name, amount: g.amount, active: g.active !== false });
      }
      if (day === c.day) await db.run('UPDATE competitions SET version = version + 1 WHERE id = ?', id);
    });
  }
  /** Lifts the change limit for all teams, between the initial orders closing and the final orders locking. */
  async function setUnlocked(id, { day, on }, actor) {
    return db.tx(async () => {
      const c = await comp(id), at = PHASE_INDEX[c.phase];
      if (roundOf(c.config, dayIn(c, day)).mechanic !== 'finale') conflict('This round has no such switch.');
      if (!['running', 'paused'].includes(c.status) || c.day !== day || at < PHASE_INDEX.INTENT_LOCKED) conflict('This opens once the round’s initial orders have closed.');
      if (at > PHASE_INDEX.FINAL_EDIT) conflict('Final orders are locked for this round.');
      if (!on && at === PHASE_INDEX.FINAL_EDIT) conflict('Teams are already changing their orders under this rule, so it stays on for this round.');
      if ((c.unlocked_day === day) === !!on) return;
      await db.run('UPDATE competitions SET unlocked_day = ? WHERE id = ?', on ? day : 0, id);
      await audit(id, actor, on ? 'change_limit_removed' : 'change_limit_restored', { day, rule: FINALE_SWITCH.title });
    });
  }

  // ---------- round analytics ----------
  /** Everything Market Pulse knows about one settled round, from stored prices, orders and settlement records only. */
  async function roundData(c, day) {
    if (day < 1 || day > c.closed_day) conflict('That round has not been settled yet.');
    const hist = {}; for (const p of await db.all('SELECT p.asset_id, p.day, p.price FROM prices p JOIN assets a ON a.id = p.asset_id WHERE a.comp_id = ? AND p.day <= ? ORDER BY p.day', c.id, day)) (hist[p.asset_id] ??= []).push(p.price);
    const rows = (sql) => db.all(sql, c.id, day), snaps = await db.all('SELECT team_id AS "teamId", day, data, rank FROM snapshots WHERE comp_id = ? AND day IN (?, ?)', c.id, day, day - 1);
    return analyse({
      day, days: c.config.days, round: roundOf(c.config, day), unlocked: c.unlocked_day === day, assets: (await assets(c.id)).filter((a) => hist[a.id]?.length === day + 1).map((a) => ({ id: a.id, symbol: a.symbol, name: a.name, history: hist[a.id] })),
      teams: (await teams(c.id)).filter((t) => t.active).map((t) => ({ id: t.id, name: t.name })),
      results: Object.fromEntries((await rows('SELECT team_id, data FROM round_results WHERE comp_id = ? AND day = ?')).map((r) => [r.team_id, JSON.parse(r.data)])),
      now: Object.fromEntries(snaps.filter((s) => s.day === day).map((s) => [s.teamId, { ...JSON.parse(s.data), rank: s.rank }])), prev: Object.fromEntries(snaps.filter((s) => s.day === day - 1).map((s) => [s.teamId, { ...JSON.parse(s.data), rank: s.rank }])),
      orders: (await rows('SELECT team_id AS "teamId", stage, orders FROM order_snapshots WHERE comp_id = ? AND day = ?')).map((o) => ({ ...o, orders: JSON.parse(o.orders) })),
      attacks: (await attackRound(c, day))?.rows ?? [],
      grants: await rows('SELECT team_id AS "teamId", amount FROM capital_grants WHERE comp_id = ? AND day = ? AND active = 1'),
    });
  }
  async function writeCommentary(c, day) {
    const old = (await db.all('SELECT text FROM commentary WHERE comp_id = ? AND day = ?', c.id, day)).map((x) => x.text), lines = commentaryLines(await roundData(c, day), crypto.randomInt(1000), old);
    await db.run('DELETE FROM commentary WHERE comp_id = ? AND day = ?', c.id, day);
    for (const l of lines) await db.run('INSERT INTO commentary(comp_id,day,text) VALUES(?,?,?)', c.id, day, l);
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
  /** With results in the organisers' hands, the clock never passes these phases by itself. */
  const held = (c, phase = c.phase) => c.config.manualResults && (phase === 'MARKET_OPEN' || phase === 'MARKET_CLOSE');
  async function setPhase(c, day, phase) {
    const secs = held(c, phase) ? 0 : c.config.durations[phase], ms = secs ? secs * 1000 : null;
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
    else if (c.day < c.config.days) { await db.run('UPDATE competitions SET locked_day = ? WHERE id = ?', c.day, c.id); await setPhase(c, c.day + 1, PHASES[0].key); }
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
      if (held(c) && c.phase === 'MARKET_OPEN') conflict('Preview the settlement and confirm it to close this round.');
      if (held(c) && (await db.get('SELECT released_day FROM competitions WHERE id = ?', id)).released_day < c.day) conflict('Release this round’s results before you go on.');
      // In automatic mode a zero-second phase is passed straight through.
      while ((await step(c, actor)) && c.config.autoAdvance && !c.config.durations[c.phase] && !held(c)) actor = 'system';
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
    if (c.config.autoAdvance && !held(c) && (c.phase_ends_at === null || c.phase_ends_at <= t)) {
      try {
        await db.tx(async () => {
          // Dozens of browsers arrive at zero together; one moves the clock and the rest carry on.
          const mine = await db.get(`SELECT id FROM competitions WHERE id=? AND status='running' AND day=? AND phase=? FOR UPDATE SKIP LOCKED`, id, c.day, c.phase);
          if (mine) await recorded(id, 'system', 'Clock step', () => advance(id, { day: c.day, phase: c.phase }, 'system'));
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
  /**
   * The stage open for order entry right now, or null. Uses only the server clock. When the organisers move the
   * phases themselves, the timer is a guide and the window stays open until they close it.
   */
  function openStage(c) {
    if (c.status !== 'running') return null;
    if (c.config.autoAdvance && c.phase_ends_at !== null && c.phase_ends_at <= now()) return null;
    return { INITIAL_ORDERS: 'initial', FINAL_EDIT: 'final' }[c.phase] ?? null;
  }
  function parse(raw) { try { return normaliseOrders(raw); } catch (e) { bad(e.message); } }
  /** Selected positions and temporary-capital orders, which travel with final orders. */
  function parseSpecial(raw, stage) {
    const picks = raw?.picks ?? [], fund = parse(raw?.fund ?? {});
    if (!Array.isArray(picks) || picks.length > 50 || picks.some((p) => !Number.isInteger(p)) || new Set(picks).size !== picks.length) bad('Malformed selection.');
    if (stage !== 'final' && (picks.length || Object.keys(fund).length)) bad('That can only be entered with your final orders.');
    return { ...(picks.length ? { picks: [...picks].sort((a, b) => a - b) } : {}), ...(Object.keys(fund).length ? { fund } : {}) };
  }
  /** What the team selected when it first confirmed final orders, or null before that. */
  async function lockedPicks(teamId, day) {
    const first = await db.get(`SELECT special FROM submissions WHERE team_id = ? AND day = ? AND stage = 'final' ORDER BY id LIMIT 1`, teamId, day);
    return first ? JSON.parse(first.special).picks ?? [] : null;
  }
  async function saveDraft(teamId, { day, stage, orders, special, client }) {
    const clean = parse(orders), sp = parseSpecial(special, stage);
    return await db.tx(async () => {
      const t = await db.get('SELECT * FROM teams WHERE id = ?', teamId), c = await comp(t.comp_id);
      if (openStage(c) !== stage || c.day !== day) conflict('The order window is closed.');
      const am = await assetMap(c.id);
      if ([...Object.keys(clean), ...Object.keys(sp.fund ?? {}), ...(sp.picks ?? [])].some((id) => !am[id])) bad('Unknown asset in order.');
      await db.run(`INSERT INTO drafts VALUES(?,?,?,?,1,?,?,?) ON CONFLICT(team_id, day, stage) DO UPDATE SET orders=excluded.orders, special=excluded.special, rev=drafts.rev+1, client=excluded.client, at=excluded.at`,
        teamId, day, stage, JSON.stringify(clean), String(client ?? '').slice(0, 40), now(), JSON.stringify(sp));
      await db.run('UPDATE teams SET version = version + 1 WHERE id = ?', teamId); // teammates pick up the change
      return { rev: (await db.get('SELECT rev FROM drafts WHERE team_id=? AND day=? AND stage=?', teamId, day, stage)).rev };
    });
  }
  async function submit(teamId, { day, stage, orders, special, client }, actor) {
    const clean = parse(orders), sp = parseSpecial(special, stage);
    return db.tx(async () => {
      const t = await db.get('SELECT * FROM teams WHERE id = ?', teamId), c = await comp(t.comp_id);
      if (openStage(c) !== stage || c.day !== day) conflict('The order window is closed. Your orders were not changed.');
      const am = await assetMap(c.id), rules = rulesOn(c.config, day, stage === 'final' ? c.unlocked_day : 0), round = roundOf(c.config, day), prices = await currentPrices(c);
      if (stage === 'final') {
        const dev = compareOrders(await frozenIntent(teamId, day), clean, am, rules, prices);
        if (!dev.ok) throw new HttpError(422, dev.errors[0], { errors: dev.errors, assetErrors: dev.assetErrors });
      }
      const ev = evaluateOrders(await account(teamId), clean, prices, am, rules);
      if (!ev.ok) throw new HttpError(422, ev.errors[0], { errors: ev.errors, assetErrors: ev.assetErrors, shortfall: ev.shortfall });
      // Selections lock at the first confirmation. One falls away only while an edited order leaves nothing to apply it to.
      if (stage === 'final' && round.maxPicks) {
        const locked = await lockedPicks(teamId, day), due = locked?.filter((p) => ev.next.positions[p]?.long || ev.next.positions[p]?.short);
        if (locked && String(due) !== String(sp.picks ?? [])) conflict(`${round.theme}: your selection was locked when you confirmed your final orders.`);
      }
      const picks = sp.picks ?? [], wrong = checkSpecial({ round, grant: sp.fund && await grantOf(teamId, day), picks, fund: sp.fund ?? {}, ev, prices, assets: am, rules });
      if (wrong.length) throw new HttpError(422, wrong[0], { errors: wrong });
      const text = JSON.stringify(clean), spText = JSON.stringify(sp);
      const last = await db.get('SELECT id, orders, special, at FROM submissions WHERE team_id=? AND day=? AND stage=? ORDER BY id DESC LIMIT 1', teamId, day, stage);
      await saveDraft(teamId, { day, stage, orders: clean, special: sp, client });
      if (last?.orders === text && last.special === spText) return { at: last.at }; // retry or double click
      const at = now();
      await db.run('INSERT INTO submissions(comp_id,team_id,day,stage,orders,at,actor,special) VALUES(?,?,?,?,?,?,?,?)', c.id, teamId, day, stage, text, at, actor, spText);
      await note(c.id, actor, last ? 'orders_modified' : 'orders_submitted', { team: t.name, day, stage, orders: Object.keys(clean).length, ...(picks.length ? { selected: picks.map((p) => am[p].symbol) } : {}), ...(sp.fund ? { capitalOrders: Object.keys(sp.fund).length } : {}) });
      return { at };
    });
  }

  // ---------- audited interventions ----------
  function needReason(r) { const s = String(r ?? '').trim(); if (s.length < 3) bad('Give a reason; it is kept in the audit log.'); return s.slice(0, 500); }
  async function teamIn(c, teamId) { const t = await db.get('SELECT * FROM teams WHERE id = ? AND comp_id = ?', teamId, c.id); if (!t) throw new HttpError(404, 'Team not found.'); return t; }
  function started(c) { if (c.status === 'setup') conflict('The competition has not started.'); if (c.phase === 'ORDER_LOCK' && c.status !== 'finished') conflict('Orders are locked. Wait until they have executed.'); if (c.locked_day >= c.day) conflict('This round is locked. Corrections open again with the next round.'); }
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
      await mergeClasses(id);
      return id;
    });
  }
  async function resetSandbox(id, actor) {
    await db.tx(async () => {
      const c = await comp(id);
      if (c.mode !== 'sandbox') throw new HttpError(403, 'Only a sandbox competition can be reset.');
      for (const t of ['attacks', 'news_alloc', 'news_releases', 'submissions', 'order_snapshots', 'executions', 'trades', 'snapshots', 'margin_events', 'capital_grants', 'capital_trades', 'adjustments', 'round_results', 'commentary', 'undo_points']) await db.run(`DELETE FROM ${t} WHERE comp_id = ?`, id);
      for (const t of ['positions', 'drafts']) await db.run(`DELETE FROM ${t} WHERE team_id IN (SELECT id FROM teams WHERE comp_id = ?)`, id);
      await db.run('UPDATE teams SET cash = 0, realised = 0, dues = 0 WHERE comp_id = ?', id);
      await db.run(`UPDATE competitions SET status='setup', day=0, phase=NULL, phase_ends_at=NULL, remaining_ms=NULL, closed_day=0, released_day=0, locked_day=0, unlocked_day=0, prices_locked=0 WHERE id=?`, id);
      await db.run('DELETE FROM projector WHERE comp_id = ?', id);
      await mergeClasses(id);
      await audit(id, actor, 'sandbox_reset', {});
    });
  }

  return {
    note, planClose, previewSettlement, settleDay, releaseResults, lockRound, setRound, setGrants, setUnlocked, roundData, writeCommentary, roundBegun, grantOf,
    comp, teams, classes, assets, assetMap, currentPrices, account, accounts, audit, released, attackRound, setAttack, ensureAllocation, sendExtraNews, preflight, pricesOutsideLimit, leaderboard, openStage, lockedPicks, refreshSnapshot,
    /** Set by the app: wraps a step of the clock so that it can be taken back. */
    onStep: (wrap) => { recorded = wrap; },
    start, pause, resume, advance, settle, adjustTime, updateConfig, saveDraft, submit, adminTrade, adminCash, adminSquareOff,
    createCompetition, cloneCompetition, resetSandbox,
  };
}
