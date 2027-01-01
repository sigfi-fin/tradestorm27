// Market Pulse: what happened in a settled round, worked out only from stored prices, orders and settlement records.
import { SIDES } from '../shared/calc.js';
import { inr } from './rounds.js';

const TOP = 3;
const pct = (x) => `${Math.abs(x * 100).toFixed(1)}%`;
const ranked = (rows, by, dir = -1) => { // equal results share a place
  const list = [...rows].sort((a, b) => dir * (a[by] - b[by]) || a.team.localeCompare(b.team));
  list.forEach((r, i) => { r.place = i && list[i - 1][by] === r[by] ? list[i - 1].place : i + 1; });
  return list;
};

/**
 * Returns { day, theme, market, cards }. A card is { key, title, tone, kind, rows } or, for one asset, { asset }.
 * Rows hold every team that qualifies, best first; the projector only ever shows the first few, one at a time.
 */
export function analyse({ day, days, round, unlocked, assets, teams, results, now, prev, orders, grants, attacks = [] }) {
  const A = Object.fromEntries(assets.map((a) => [a.id, a])), name = Object.fromEntries(teams.map((t) => [t.id, t.name])), inPlay = teams.filter((t) => results[t.id]);
  const market = assets.map((a) => { const from = a.history[day - 1], to = a.history[day]; return { id: a.id, symbol: a.symbol, name: a.name, before: from, after: to, change: to / from - 1, move: to - from, history: a.history }; }).sort((x, y) => y.change - x.change);
  const held = (id, side) => inPlay.filter((t) => results[t.id].rows.some((r) => r.assetId === id && r.side === side)).length;
  const onAsset = (id) => inPlay.flatMap((t) => { const r = results[t.id].rows.filter((x) => x.assetId === id); return r.map((x) => ({ teamId: t.id, team: t.name, side: x.side, qty: x.qty, pnl: x.pnl, adjust: x.adjust, total: x.pnl + x.adjust })); });
  const shorts = inPlay.flatMap((t) => results[t.id].rows.filter((r) => r.side === 'short').map((r) => ({ teamId: t.id, team: t.name, symbol: A[r.assetId]?.symbol, asset: A[r.assetId]?.name, qty: r.qty, entry: r.entry, close: r.close, pnl: r.pnl, adjust: r.adjust, total: r.pnl + r.adjust })));
  // Every single position of the round, the additional capital's included: one team may appear several times.
  const positions = inPlay.flatMap((t) => [
    ...results[t.id].rows.map((r) => ({ teamId: t.id, team: t.name, symbol: A[r.assetId]?.symbol, asset: A[r.assetId]?.name, side: r.side, qty: r.qty, pnl: r.pnl, adjust: r.adjust, total: r.pnl + r.adjust })),
    ...(results[t.id].fund ?? []).map((f) => ({ teamId: t.id, team: t.name, symbol: A[f.assetId]?.symbol, asset: A[f.assetId]?.name, side: f.side === 'short' ? 'short' : 'long', qty: f.qty, pnl: f.pnl, adjust: 0, total: f.pnl, capital: true }))]);
  const net = inPlay.map((t) => ({ teamId: t.id, team: t.name, normal: results[t.id].normal, adjust: results[t.id].net - results[t.id].normal, total: results[t.id].net, change: results[t.id].equityBefore ? results[t.id].net / results[t.id].equityBefore : 0 }));
  const board = teams.filter((t) => now[t.id]).map((t) => ({ teamId: t.id, team: t.name, place: now[t.id].rank, previous: day > 1 ? prev[t.id]?.rank ?? null : null, equity: now[t.id].equity, cumulative: now[t.id].cumReturn, change: now[t.id].dailyReturn }))
    .map((r) => ({ ...r, moved: r.previous ? r.previous - r.place : 0 })).sort((a, b) => a.place - b.place || a.team.localeCompare(b.team));

  const best = market[0]?.change > 0 ? market[0] : null, worst = market.at(-1)?.change < 0 ? market.at(-1) : null;
  const one = (m) => m && { ...m, long: held(m.id, 'long'), short: held(m.id, 'short') };
  const cards = [
    { key: 'market', section: 1, title: 'Market Heat Map', tone: 'plain', kind: 'heat', assets: market.map(({ history, ...m }) => m) },
    { key: 'posUp', section: 2, title: 'Top 3 Positive Positions', tone: 'gold', kind: 'own', rows: ranked(positions.filter((r) => r.total > 0), 'total') },
    { key: 'posDown', section: 2, title: 'Top 3 Negative Positions', tone: 'down', kind: 'own', rows: ranked(positions.filter((r) => r.total < 0), 'total', 1) },
    { key: 'roundWinners', section: 3, title: 'Top 3 Overall Gainers', tone: 'gold', kind: 'net', podium: true, rows: ranked(net.filter((r) => r.total > 0), 'total') },
    { key: 'roundLosers', section: 3, title: 'Top 3 Overall Losers', tone: 'down', kind: 'net', rows: ranked(net.filter((r) => r.total < 0), 'total', 1) },
    ...highlights(),
    ...(attacks.length ? [
      { key: 'attackers', section: 5, title: 'Who Attacks Whom', tone: 'crash', kind: 'attack', whole: true, rows: attacks.map(({ teamId, team, place, total, target }) => ({ teamId, team, place, total, target })) },
      { key: 'attacked', section: 5, title: 'Teams Under Attack', tone: 'crash', kind: 'attacked', whole: true, rows: ranked([...new Set(attacks.map((a) => a.targetId).filter(Boolean))].map((id) => { const by = attacks.filter((a) => a.targetId === id); return { teamId: id, team: by[0].target, by: by.map((a) => a.team), hits: by.length }; }), 'hits') },
    ] : []),
    { key: 'gainer', title: 'Biggest Market Gainer', tone: 'up', kind: 'asset', asset: one(best) },
    { key: 'loser', title: 'Biggest Market Loser', tone: round.mechanic === 'shock' ? 'crash' : 'down', kind: 'asset', asset: one(worst) },
    { key: 'gainerTeams', title: best ? `Biggest Winners on ${best.name}` : 'Biggest Winners on the Gaining Asset', tone: 'gold', kind: 'position', rows: best ? ranked(onAsset(best.id).filter((r) => r.total > 0), 'total') : [] },
    { key: 'loserTeams', title: worst ? `Biggest Losers on ${worst.name}` : 'Biggest Losers on the Falling Asset', tone: 'down', kind: 'position', rows: worst ? ranked(onAsset(worst.id).filter((r) => r.total < 0), 'total', 1) : [] },
    { key: 'shortWinners', title: 'Biggest Short-Selling Winners', tone: 'gold', kind: 'short', rows: ranked(shorts.filter((r) => r.total > 0), 'total') },
    { key: 'shortLosers', title: 'Biggest Short-Selling Losses', tone: 'down', kind: 'short', rows: ranked(shorts.filter((r) => r.total < 0), 'total', 1) },
    { key: 'leaderboard', title: day === days ? 'Final Leaderboard' : 'Overall Leaderboard', tone: 'gold', kind: 'board', whole: true, rows: board },
  ];
  const special = privilege();
  if (special) cards.push(special);
  for (const c of cards) if (c.rows) c.show = c.whole ? c.rows.length : Math.min(TOP, c.rows.length);

  /** Section four: only what this round's own mechanic did, as the best and the worst three. */
  function highlights() {
    const T = round.theme, pair = (up, down, rows, by = 'total') => [
      { key: 'hiUp', section: 4, title: up, tone: 'gold', kind: 'effect', rows: ranked(rows.filter((r) => r[by] > 0).map((r) => ({ ...r })), by) },
      { key: 'hiDown', section: 4, title: down, tone: 'down', kind: 'effect', rows: ranked(rows.filter((r) => r[by] < 0).map((r) => ({ ...r })), by, 1) }];
    /** One line per team over some of its positions. `figure` is the part of each position that counts. */
    const perTeam = (use, figure) => inPlay.flatMap((t) => { const rs = results[t.id].rows.filter(use); return rs.length ? [{ teamId: t.id, team: t.name, symbols: rs.map((r) => A[r.assetId]?.symbol), side: new Set(rs.map((r) => r.side)).size === 1 ? rs[0].side : null, normal: rs.reduce((s, r) => s + r.pnl, 0), total: rs.reduce((s, r) => s + figure(r), 0) }] : []; });
    const picks = (r) => r.picked;
    if (round.mechanic === 'multiplier') return pair(`Top 3 ${T} Gains`, `Top 3 ${T} Losses`, perTeam(picks, (r) => r.adjust).map((r) => ({ ...r, note: 'without' })));
    if (round.mechanic === 'shield') {
      const rows = perTeam(picks, (r) => r.adjust);
      return [{ key: 'hiUp', section: 4, title: `Top 3 Losses Covered by ${T}`, tone: 'gold', kind: 'effect', rows: ranked(rows.filter((r) => r.total > 0).map((r) => ({ ...r, note: 'covered' })), 'total') },
        { key: 'hiDown', section: 4, title: `Top 3 Profits Kept on ${T} Positions`, tone: 'up', kind: 'effect', rows: ranked(perTeam((r) => r.picked && r.pnl > 0, (r) => r.pnl).map((r) => ({ ...r, note: 'kept' })), 'total') }];
    }
    if (round.mechanic === 'capital') return pair(`Top 3 ${T} Gains`, `Top 3 ${T} Losses`, grants.filter((g) => results[g.teamId] && name[g.teamId]).map((g) => ({ teamId: g.teamId, team: name[g.teamId], symbols: (results[g.teamId].fund ?? []).map((f) => A[f.assetId]?.symbol), amount: g.amount, deployed: results[g.teamId].deployed, total: results[g.teamId].fundPnl })));
    if (round.mechanic === 'finale' && unlocked) { // what the changes between the two order windows earned or cost, at this round's price moves
      const sign = { buy: 1, cover: 1, sell: -1, short: -1 }, of = (id, stage) => orders.find((o) => o.teamId === id && o.stage === stage)?.orders ?? {}, units = (o = {}) => SIDES.reduce((s, k) => s + sign[k] * (o[k] ?? 0), 0);
      return pair('Top 3 Gains from Late Changes', 'Top 3 Losses from Late Changes', inPlay.map((t) => { const was = of(t.id, 'initial'), is = of(t.id, 'final'), ids = [...new Set([...Object.keys(was), ...Object.keys(is)])].filter((id) => A[id] && units(is[id]) !== units(was[id])); return { teamId: t.id, team: t.name, symbols: ids.map((id) => A[id].symbol), note: 'late', total: ids.reduce((s, id) => s + (units(is[id]) - units(was[id])) * (A[id].history[day] - A[id].history[day - 1]), 0) }; }));
    }
    const fell = (id) => A[id] && A[id].history[day] < A[id].history[day - 1];
    if (round.mechanic === 'shock') return pair(`Top 3 Gains from the ${T}`, `Top 3 Losses in the ${T}`, perTeam((r) => fell(r.assetId), (r) => r.pnl));
    return pair('Top 3 Short-Selling Gains', 'Top 3 Short-Selling Losses', perTeam((r) => r.side === 'short', (r) => r.pnl));
  }
  function privilege() {
    const base = { key: 'privilege', title: `${round.theme}: Impact` }, picked = () => inPlay.flatMap((t) => results[t.id].rows.filter((r) => r.picked).map((r) => ({ teamId: t.id, team: t.name, symbol: A[r.assetId]?.symbol, side: r.side, pnl: r.pnl, adjust: r.adjust, total: r.pnl + r.adjust })));
    if (round.mechanic === 'shield') { const rows = ranked(picked(), 'adjust'); return { ...base, tone: 'shield', kind: 'shield', whole: true, rows, totals: [['Teams that used it', new Set(rows.map((r) => r.teamId)).size], ['Total compensation', inr(rows.reduce((s, r) => s + r.adjust, 0))]] }; }
    if (round.mechanic === 'multiplier') { const rows = ranked(picked(), 'adjust'); return { ...base, tone: 'boost', kind: 'boost', factor: round.factor, whole: true, rows, totals: [['Teams that used it', new Set(rows.map((r) => r.teamId)).size], ['Extra profit earned', inr(rows.reduce((s, r) => s + Math.max(0, r.adjust), 0))], ['Extra loss taken', inr(rows.reduce((s, r) => s + Math.max(0, -r.adjust), 0))]] }; }
    if (round.mechanic === 'capital') { const rows = ranked(grants.filter((g) => results[g.teamId] && name[g.teamId]).map((g) => ({ teamId: g.teamId, team: name[g.teamId], amount: g.amount, deployed: results[g.teamId].deployed, total: results[g.teamId].fundPnl })), 'total'); return { ...base, tone: 'capital', kind: 'capital', whole: true, rows, totals: [['Eligible teams', rows.length], ['Capital allocated', inr(rows.reduce((s, r) => s + r.amount, 0))], ['Capital deployed', inr(rows.reduce((s, r) => s + r.deployed, 0))]] }; }
    if (round.mechanic !== 'finale' || !unlocked) return null;
    const of = (id, stage) => orders.find((o) => o.teamId === id && o.stage === stage)?.orders ?? {}, dir = (o = {}) => Math.sign((o.buy ?? 0) + (o.cover ?? 0) - (o.sell ?? 0) - (o.short ?? 0));
    const rows = ranked(inPlay.map((t) => {
      const was = of(t.id, 'initial'), is = of(t.id, 'final'), ids = [...new Set([...Object.keys(was), ...Object.keys(is)])], moved = board.find((b) => b.teamId === t.id)?.moved ?? 0;
      return { teamId: t.id, team: t.name, total: ids.reduce((s, id) => s + SIDES.reduce((q, k) => q + Math.abs((is[id]?.[k] ?? 0) - (was[id]?.[k] ?? 0)), 0) * (A[id]?.history[day - 1] ?? 0), 0),
        added: ids.filter((id) => !was[id] && is[id]).map((id) => A[id]?.symbol), reversed: ids.filter((id) => dir(was[id]) * dir(is[id]) < 0).map((id) => A[id]?.symbol), moved };
    }).filter((r) => r.total > 0 || r.moved), 'total');
    return { ...base, tone: 'finale', kind: 'finale', whole: true, rows, totals: [['Teams that changed orders', rows.filter((r) => r.total).length], ['Teams with new positions', rows.filter((r) => r.added.length).length], ['Teams that reversed', rows.filter((r) => r.reversed.length).length]] };
  }
  return { day, theme: round.theme, mechanic: round.mechanic, factor: round.factor, market, cards };
}

/** Short lines for the hosts. `seed` varies the wording; lines in `avoid` get a different phrasing where one exists. */
export function commentaryLines(data, seed = 0, avoid = []) {
  const card = (k) => data.cards.find((c) => c.key === k), lines = [], say = (...options) => { const fresh = options.filter((o) => !avoid.includes(o)), pool = fresh.length ? fresh : options; lines.push(pool[(seed + lines.length) % pool.length]); };
  const up = card('gainer').asset, down = card('loser').asset, S = (r) => (r.side === 'short' ? 'short' : 'long');
  if (up && down) say(`${up.name} emerged as the strongest asset this round, gaining ${pct(up.change)}, while ${down.name} saw the sharpest decline of ${pct(down.change)}.`, `${up.name} led the market with a ${pct(up.change)} rise. ${down.name} fell the hardest, down ${pct(down.change)}.`);
  else if (up) say(`Every asset held or gained this round, led by ${up.name} with a ${pct(up.change)} rise.`);
  else if (down) say(`No asset gained this round. ${down.name} fell the most, down ${pct(down.change)}.`);
  else say('Prices held steady: no asset moved this round.');
  const fell = data.market.filter((m) => m.change < 0).length;
  if (fell * 2 > data.market.length) say(`${fell} of ${data.market.length} assets closed lower in a difficult round for buyers.`, `Red across the board: ${fell} of ${data.market.length} assets lost value.`);
  const g = card('gainerTeams').rows[0]; if (g) say(`${g.team} made the most of ${up.name}, earning ${inr(g.total)} from its ${S(g)} position.`, `The biggest profit on ${up.name} went to ${g.team}: ${inr(g.total)}.`);
  const l = card('loserTeams').rows[0]; if (l) say(`${down.name} hurt ${l.team} the most, costing it ${inr(-l.total)}.`, `${l.team} took the heaviest hit on ${down.name}, losing ${inr(-l.total)}.`);
  const s = card('shortWinners').rows[0]; if (s) say(`${s.team} capitalised on the fall in ${s.asset} through its short position, generating a profit of ${inr(s.total)}.`, `Betting against ${s.asset} paid off for ${s.team}, with a profit of ${inr(s.total)}.`);
  const x = card('shortLosers').rows[0]; if (x) say(`${x.team}'s short on ${x.asset} went the wrong way and cost ${inr(-x.total)}.`, `${x.asset} rose against ${x.team}'s short, a loss of ${inr(-x.total)}.`);
  const w = card('roundWinners').rows.filter((r) => r.place === 1); if (w.length === 1) say(`${w[0].team} won the round with a net profit of ${inr(w[0].total)}.`, `The round belongs to ${w[0].team}, up ${inr(w[0].total)}.`); else if (w.length) say(`${w.map((r) => r.team).join(' and ')} shared the round win, each with a net profit of ${inr(w[0].total)}.`);
  const p = card('privilege');
  if (p?.kind === 'shield') { const r = p.rows[0]; if (r?.adjust) say(`${data.theme} saved ${r.team} from a loss of ${inr(r.adjust)} on ${r.symbol}.`, `${r.team}'s ${data.theme} on ${r.symbol} paid off, wiping out a ${inr(r.adjust)} loss.`); }
  if (p?.kind === 'boost') {
    const top = p.rows[0], low = p.rows.at(-1);
    if (top?.adjust > 0) say(`${top.team}'s ${data.theme} on ${top.symbol} added an extra ${inr(top.adjust)} in profit.`);
    if (low?.adjust < 0) say(`${low.team}'s ${data.theme} strategy amplified its losses, resulting in an additional deduction of ${inr(-low.adjust)}.`);
  }
  if (p?.kind === 'capital') { const r = p.rows[0], z = p.rows.at(-1); if (r?.total > 0) say(`${r.team} turned its additional capital into a profit of ${inr(r.total)}.`); if (z?.total < 0) say(`${z.team} lost ${inr(-z.total)} on its additional capital.`); }
  if (p?.kind === 'finale') { const r = p.rows[0]; if (r?.total) say(`${r.team} made the boldest late move, changing orders worth ${inr(r.total)}.`); const v = p.rows.find((q) => q.reversed.length); if (v) say(`${v.team} reversed its plan on ${v.reversed.join(' and ')}.`); }
  const climb = [...card('leaderboard').rows].sort((a, b) => b.moved - a.moved)[0];
  if (climb?.moved > 0) say(`${climb.team} climbed ${climb.moved} position${climb.moved > 1 ? 's' : ''} on the leaderboard after this round.`, `The biggest climber is ${climb.team}, up ${climb.moved} place${climb.moved > 1 ? 's' : ''}.`);
  const top = card('leaderboard').rows.filter((r) => r.place === 1); if (top.length === 1) say(`${top[0].team} leads overall with a portfolio of ${inr(top[0].equity)}.`, `At the top of the table: ${top[0].team}, on ${inr(top[0].equity)}.`);
  return lines;
}
