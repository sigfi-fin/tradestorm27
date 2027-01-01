// What each role is allowed to see. The team view is built up field by field from an allow-list.
import { valuePortfolio, exposures, isBreached } from '../shared/calc.js';
import { phaseAtLeast } from '../shared/phases.js';
import { FINALE_SWITCH, MECHANICS, roundOf, roundStatus, rulesOn, teamCard } from './rounds.js';

const J = JSON.parse;
export const ONLINE_MS = 20_000;
/** A team attacked after one round sees only the first of its dealt cards in the next. The deal itself is never changed. */
const WITHHELD = 'a.slot > 0 AND a.slot < ? AND EXISTS (SELECT 1 FROM attacks x WHERE x.target_id = a.team_id AND x.day = a.day - 1)';

export function createViews(db, engine) {
  const clock = (c) => ({
    id: c.id, name: c.name, mode: c.mode, status: c.status, day: c.day, days: c.config.days, phase: c.phase, closedDay: c.closed_day,
    endsAt: c.phase_ends_at, remainingMs: c.remaining_ms, autoAdvance: c.config.autoAdvance, serverNow: Date.now(),
  });
  const latest = async (teamId, day, stage) => {
    const s = await db.get('SELECT orders, special, at FROM submissions WHERE team_id=? AND day=? AND stage=? ORDER BY id DESC LIMIT 1', teamId, day, stage);
    return s ? { orders: J(s.orders), special: J(s.special), at: s.at } : null;
  };
  const revealedThrough = (c) => (c.status === 'finished' ? c.day : c.phase && phaseAtLeast(c.phase, 'OBSERVATION') ? c.day : c.day - 1);
  async function disclosures(c, maxDay) {
    return (await db.all(`SELECT s.team_id AS "teamId", t.name AS team, s.day, s.orders, s.source FROM order_snapshots s JOIN teams t ON t.id = s.team_id
      WHERE s.comp_id = ? AND s.stage = 'initial' AND s.day <= ? ORDER BY s.day, t.id`, c.id, maxDay)).map((r) => ({ ...r, orders: J(r.orders) }));
  }
  const trades = (where, ...a) => db.all(`SELECT id, team_id AS "teamId", day, asset_id AS "assetId", side, qty, price, value, realised, cash_after AS "cashAfter", source, reason, actor, at FROM trades WHERE ${where} ORDER BY id`, ...a);

  /** What a team may know about the results: nothing newer than the last round organisers have released. */
  const waiting = (c) => c.released_day < c.closed_day;
  async function publicLeaderboard(c) {
    if (c.config.leaderboard === 'hidden') return null;
    const full = c.config.leaderboard === 'full';
    const board = !waiting(c) ? await engine.leaderboard(c) : (await db.all('SELECT s.team_id AS "teamId", t.name, t.active, s.data, s.rank FROM snapshots s JOIN teams t ON t.id = s.team_id WHERE s.comp_id = ? AND s.day = ? ORDER BY s.rank, t.id', c.id, c.released_day)).map((r) => { const d = J(r.data); return { ...r, equity: d.equity, dailyReturn: d.dailyReturn, cumReturn: d.cumReturn }; });
    return { mode: c.config.leaderboard, winner: c.config.winner, rows: board.filter((r) => r.active).map((r) => ({
      teamId: r.teamId, name: r.name, rank: r.rank, ...(full ? { equity: r.equity, dailyReturn: r.dailyReturn, cumReturn: r.cumReturn } : {}) })) };
  }

  /** What one team may know of the attacks: its own choice while choosing is open, and who attacked it once the news is out. */
  async function attackView(c, teamId) {
    const a = await engine.attackRound(c), me = a?.open ? a.rows.find((r) => r.teamId === teamId) : null;
    const by = c.day > 1 && c.status !== 'finished' && await engine.released(c.id, c.day) ? (await db.all('SELECT t.name FROM attacks a JOIN teams t ON t.id = a.team_id WHERE a.target_id = ? AND a.day = ? ORDER BY t.id', teamId, c.day - 1)).map((r) => r.name) : [];
    return { choose: me ? { day: a.day, place: me.place, target: me.target, teams: me.target ? [] : (await engine.teams(c.id)).filter((t) => t.active && t.id !== teamId).map((t) => ({ id: t.id, name: t.name })) } : null, by };
  }

  const teamView = (user) => db.snapshot(async () => {
    const c = await engine.comp(user.compId), tv = (await db.get('SELECT version FROM teams WHERE id = ?', user.id)).version, setup = c.status === 'setup';
    // Between settlement and release the team keeps seeing its portfolio as it stood before the close.
    const shown = c.released_day, pre = waiting(c) ? J((await db.get('SELECT pre FROM round_results WHERE team_id = ? AND day = ?', user.id, c.closed_day)).pre) : null;
    const acct = pre ? pre.account : await engine.account(user.id), upTo = pre ?? { trades: 2147483647, events: 2147483647 };
    const held = new Set(Object.keys(acct.positions).map(Number));
    // Prices are queried only up to the last published close; later days never leave the database.
    const hist = {};
    if (!setup) for (const p of (await db.all('SELECT p.asset_id, p.day, p.price FROM prices p JOIN assets a ON a.id=p.asset_id WHERE a.comp_id=? AND p.day<=? ORDER BY p.day', c.id, shown))) (hist[p.asset_id] ??= []).push(p.price);
    const stage = engine.openStage(c);
    const day = c.day, rules = rulesOn(c.config, day, c.unlocked_day), round = day ? roundOf(c.config, day) : null, grant = day ? await engine.grantOf(user.id, day) : null;
    const fundTrades = await db.all('SELECT day, asset_id AS "assetId", side, qty, entry, exit, pnl FROM capital_trades WHERE team_id = ? ORDER BY id', user.id);
    const initialSnap = await db.get(`SELECT orders, source FROM order_snapshots WHERE team_id=? AND day=? AND stage='initial'`, user.id, day);
    const finalSnap = await db.get(`SELECT orders, source, special FROM order_snapshots WHERE team_id=? AND day=? AND stage='final'`, user.id, day);
    const draft = async (s) => { const d = await db.get('SELECT orders, special, rev, client, at FROM drafts WHERE team_id=? AND day=? AND stage=?', user.id, day, s); return d ? { ...d, orders: J(d.orders), special: J(d.special) } : null; };
    return {
      version: `${c.version}.${tv}`,
      competition: { ...clock(c), closedDay: shown, resultsPending: waiting(c), rules: { collateralPct: c.config.collateralPct, allowShort: c.config.allowShort, closeShortsDaily: c.config.closeShortsDaily, maxAssetPct: c.config.maxAssetPct, maxOrderQty: c.config.maxOrderQty, deviationPct: rules.deviationPct, allowNewOrders: rules.allowNewOrders, allowCancel: rules.allowCancel, allowReversal: rules.allowReversal, extraAssets: c.config.extraAssets, extraCap: c.config.extraCap, extraCapTotal: c.config.extraCapTotal, extraShort: c.config.extraShort }, initialCapital: c.config.initialCapital, unconfirmedPolicy: c.config.unconfirmedPolicy, marginPolicy: c.config.marginPolicy },
      team: { id: user.id, name: user.name },
      classes: (await engine.classes(c.id)).map(({ id, name, commodity }) => ({ id, name, commodity: !!commodity })),
      assets: setup ? [] : (await engine.assets(c.id)).filter((a) => a.active || held.has(a.id)).map((a) => ({ ...a, history: hist[a.id] ?? [], price: hist[a.id]?.[shown] })),
      account: acct, orderStage: stage,
      special: round && c.status !== 'finished' ? teamCard(round, day, { grant, unlocked: c.unlocked_day === day }) : null,
      fundTrades: fundTrades.map((t) => (t.day <= shown ? t : { ...t, exit: null, pnl: null })),
      adjustments: await db.all('SELECT day, kind, asset_id AS "assetId", base, amount, cash_after AS "cashAfter" FROM adjustments WHERE team_id = ? AND day <= ? ORDER BY id', user.id, shown),
      results: (await db.all('SELECT day, data FROM round_results WHERE team_id = ? AND day <= ? ORDER BY day', user.id, shown)).map((r) => { const { rows, normal, extra, net, fundPnl, deployed, due, equityBefore, equityAfter } = J(r.data); return { day: r.day, theme: roundOf(c.config, r.day).theme, rows, normal, extra, net, fundPnl, deployed, due, equityBefore, equityAfter }; }),
      orders: {
        initial: { draft: await draft('initial'), submitted: (await latest(user.id, day, 'initial')), locked: initialSnap ? { orders: J(initialSnap.orders), source: initialSnap.source } : null },
        final: { picksLocked: day && round?.maxPicks ? await engine.lockedPicks(user.id, day) : null, draft: await draft('final'), submitted: (await latest(user.id, day, 'final')), locked: finalSnap ? { orders: J(finalSnap.orders), source: finalSnap.source, special: J(finalSnap.special) } : null },
      },
      news: (await db.all(`SELECT n.id, a.day, a.slot, n.headline, n.content, s.symbol AS asset, k.name AS "assetClass" FROM news_alloc a
        JOIN news_releases r ON r.comp_id = a.comp_id AND r.day = a.day JOIN news n ON n.id = a.news_id
        LEFT JOIN assets s ON s.id = n.asset_id LEFT JOIN classes k ON k.id = n.class_id WHERE a.team_id = ? AND NOT (${WITHHELD}) ORDER BY a.day DESC, a.slot`, user.id, c.config.newsPerTeam)).map(({ slot, ...n }) => ({ ...n, extra: slot >= c.config.newsPerTeam })),
      attack: await attackView(c, user.id),
      disclosures: await disclosures(c, revealedThrough(c)),
      trades: (await trades('team_id = ? AND id <= ?', user.id, upTo.trades)).map(({ actor, teamId, ...t }) => t),
      snapshots: (await db.all('SELECT day, data FROM snapshots WHERE team_id = ? AND day <= ? ORDER BY day', user.id, shown)).map((s) => { const d = J(s.data); return { day: s.day, equity: d.equity, dailyReturn: d.dailyReturn, cumReturn: d.cumReturn }; }),
      marginEvents: (await db.all('SELECT day, type, detail, at FROM margin_events WHERE team_id = ? AND id <= ? ORDER BY id', user.id, upTo.events)).map((m) => ({ ...m, detail: J(m.detail) })),
      leaderboard: setup ? null : await publicLeaderboard(c),
    };
  });

  const adminView = (id) => db.snapshot(async () => {
    const c = await engine.comp(id), as = await engine.assets(id), am = Object.fromEntries(as.map((a) => [a.id, a])), cl = await engine.classes(id);
    const prices = await engine.currentPrices(c), setup = c.status === 'setup';
    const board = setup ? [] : (await engine.leaderboard(c)), rank = Object.fromEntries(board.map((r) => [r.teamId, r]));
    const matrix = {};
    for (const p of (await db.all('SELECT p.* FROM prices p JOIN assets a ON a.id=p.asset_id WHERE a.comp_id=?', id))) (matrix[p.asset_id] ??= {})[p.day] = p.price;
    const acc = await engine.accounts(id), subs = { initial: {}, final: {} };
    for (const x of await db.all('SELECT DISTINCT ON (team_id, stage) team_id, stage, orders, special, at FROM submissions WHERE comp_id=? AND day=? ORDER BY team_id, stage, id DESC', id, c.day)) subs[x.stage][x.team_id] = { orders: J(x.orders), special: J(x.special), at: x.at };
    const teams = (await engine.teams(id)).map((t) => {
      const v = setup ? null : valuePortfolio(acc[t.id], prices, c.config.collateralPct);
      const r = rank[t.id];
      return { id: t.id, name: t.name, username: t.username, active: !!t.active, lastLogin: t.last_login, loginCount: t.login_count, online: t.last_seen > Date.now() - ONLINE_MS,
        initial: subs.initial[t.id] ?? null, final: subs.final[t.id] ?? null, portfolio: v && { ...v, exposure: exposures(v, am, cl), breached: isBreached(v), dailyReturn: r.dailyReturn, cumReturn: r.cumReturn, rank: r.rank } };
    });
    const { rounds: _saved, ...config } = c.config, grants = await db.all('SELECT team_id AS "teamId", day, amount, active FROM capital_grants WHERE comp_id = ?', id), used = {};
    for (const x of await db.all('SELECT team_id, day, SUM(qty * entry) AS deployed, SUM(pnl) AS pnl FROM capital_trades WHERE comp_id = ? GROUP BY team_id, day', id)) used[`${x.team_id}:${x.day}`] = { deployed: Number(x.deployed), pnl: x.pnl === null ? null : Number(x.pnl) };
    const rounds = Array.from({ length: c.config.days }, (_, i) => i + 1).map((day) => { const r = roundOf(c.config, day); return { day, ...r, status: roundStatus(c, day), locked: day <= c.locked_day, begun: engine.roundBegun(c, day),
      ...(r.mechanic === 'capital' ? { grants: grants.filter((g) => g.day === day).map((g) => ({ teamId: g.teamId, amount: g.amount, active: !!g.active, ...used[`${g.teamId}:${day}`] })) } : {}),
      ...(r.mechanic === 'finale' ? { switch: { ...FINALE_SWITCH, on: c.unlocked_day === day } } : {}) }; });
    return {
      version: `${c.version}.${c.admin_version}`, rounds, mechanics: MECHANICS,
      competition: { ...clock(c), releasedDay: c.released_day, lockedDay: c.locked_day, config, pricesLocked: !!c.prices_locked }, preflight: setup ? (await engine.preflight(c)) : null,
      executed: !!(await db.get('SELECT 1 FROM executions WHERE comp_id=? AND day=?', id, c.day)),
      classes: cl.map((x) => ({ ...x, commodity: !!x.commodity })), assets: as.map((a) => ({ ...a, prices: matrix[a.id] ?? {} })), teams, leaderboard: board,
      marginEvents: (await db.all('SELECT * FROM margin_events WHERE comp_id=? ORDER BY id DESC LIMIT 200', id)).map((m) => ({ ...m, detail: J(m.detail) })),
      attacks: await engine.attackRound(c),
      newsCounts: Object.fromEntries((await db.all('SELECT day, COUNT(*) n FROM news WHERE comp_id=? GROUP BY day', id)).map((r) => [r.day, r.n])),
      snapshotDays: (await db.all('SELECT DISTINCT day FROM snapshots WHERE comp_id=? ORDER BY day', id)).map((r) => r.day),
    };
  });
  const newsView = async (id) => ({
    cards: await db.all('SELECT id, day, headline, content, asset_id AS "assetId", class_id AS "classId" FROM news WHERE comp_id=? ORDER BY day, id', id),
    allocations: await db.all(`SELECT a.team_id AS "teamId", a.day, a.slot, a.news_id AS "newsId" FROM news_alloc a WHERE a.comp_id=? AND NOT (${WITHHELD}) ORDER BY a.day, a.team_id, a.slot`, id, (await engine.comp(id)).config.newsPerTeam),
    releases: await db.all('SELECT day, at FROM news_releases WHERE comp_id=? ORDER BY day', id),
  });
  const snapshotsView = async (id) => (await db.all('SELECT team_id AS "teamId", day, data, rank FROM snapshots WHERE comp_id=? ORDER BY day, team_id', id)).map((s) => ({ ...s, data: J(s.data) }));
  const activityView = async (id) => ({
    trades: await trades('comp_id = ?', id), rules: Object.fromEntries(await engine.comp(id).then((c) => Array.from({ length: c.config.days }, (_, i) => [i + 1, rulesOn(c.config, i + 1, c.unlocked_day)]))),
    adjustments: await db.all('SELECT id, team_id AS "teamId", day, kind, asset_id AS "assetId", base, amount, cash_after AS "cashAfter", at FROM adjustments WHERE comp_id = ? ORDER BY id', id),
    fundTrades: await db.all('SELECT id, team_id AS "teamId", day, asset_id AS "assetId", side, qty, entry, exit, pnl, at FROM capital_trades WHERE comp_id = ? ORDER BY id', id),
    results: (await db.all('SELECT team_id AS "teamId", day, data FROM round_results WHERE comp_id = ? ORDER BY day, team_id', id)).map((r) => ({ teamId: r.teamId, day: r.day, ...J(r.data) })),
    orders: (await db.all('SELECT team_id AS "teamId", day, stage, orders, source, special FROM order_snapshots WHERE comp_id=? ORDER BY day, team_id', id)).map((o) => ({ ...o, orders: J(o.orders), special: J(o.special) })),
    audit: (await db.all('SELECT * FROM audit WHERE comp_id=? ORDER BY id DESC LIMIT 500', id)).map((a) => ({ ...a, detail: J(a.detail) })),
  });
  return { teamView, adminView, newsView, snapshotsView, activityView };
}
