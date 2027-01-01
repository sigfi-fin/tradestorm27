import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { arena } from './helpers.js';
import { settleRound, roundOf } from '../server/rounds.js';

const P = { 1: 10000 }, pos = (long, short = 0) => ({ 1: { long, short, longCost: 0, shortProceeds: 0 } });
const one = (day, positions, to, picks = [1], fundTrades = []) => settleRound({ round: roundOf({}, day), positions, before: P, after: { 1: to }, picks, fundTrades });
test('the worked examples: a privilege adds only its own difference', () => {
  let r = one(4, pos(1000), 12000); assert.deepEqual([r.normal, r.extra, r.net], [2_000_000, 0, 2_000_000], 'Free Hit keeps the whole ₹20,000 profit');
  r = one(4, pos(1500), 8000); assert.deepEqual([r.normal, r.extra, r.net], [-3_000_000, 3_000_000, 0], 'Free Hit returns the ₹30,000 loss');
  r = one(4, pos(0, 1500), 12000); assert.equal(r.net, 0, 'short positions too');
  r = one(5, pos(1250), 12000); assert.deepEqual([r.normal, r.extra, r.net], [2_500_000, 2_500_000, 5_000_000]);
  r = one(5, pos(2000), 8000); assert.deepEqual([r.normal, r.extra, r.net], [-4_000_000, -4_000_000, -8_000_000]);
  r = one(5, pos(0, 2000), 8000); assert.equal(r.net, 8_000_000);
  assert.equal(one(5, pos(100), 12000, []).extra, 0, 'nothing selected, nothing added'); assert.equal(one(1, pos(100), 12000).extra, 0, 'no privilege in a normal round');
  r = one(6, {}, 12000, [], [{ assetId: 1, side: 'buy', qty: 800, entry: 10000 }]); assert.deepEqual([r.deployed, r.fundPnl, r.net, r.owed], [8_000_000, 1_600_000, 1_600_000, 0]);
  r = one(6, {}, 8500, [], [{ assetId: 1, side: 'buy', qty: 800, entry: 10000 }]); assert.deepEqual([r.fundPnl, r.extra, r.owed, r.net], [-1_200_000, 0, 1_200_000, -1_200_000]);
});

test('nothing a participant can download mentions the final round’s twist', () => {
  const files = [...fs.readdirSync('client/src').map((f) => `client/src/${f}`), ...fs.readdirSync('shared').map((f) => `shared/${f}`)];
  for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /showdown|restriction|deviation limit|restructure/i, f);
});

const run = (name, n, config, fn) => test(name, async () => { const x = await arena(n, { manualResults: true, ...config }); try { await fn(Object.assign(x, kit(x))); } finally { await x.stop(); } });
function kit(x) {
  const post = (u, b) => x.admin.post(x.A + u, b), get = async (u) => (await x.admin.get(x.A + u)).data;
  const ok = (r) => { assert.equal(r.status, 200, r.text); return r.data; };
  const settle = async (day) => { await x.to('MARKET_OPEN', day); const p = await get('/settlement'); ok(await post('/settle', { day, fingerprint: p.fingerprint })); return p; };
  const release = async (day) => ok(await post('/release', { day }));
  const finish = async (day) => { const p = await settle(day); await release(day); return p; };
  /** Sets the closing price of a day as a percentage move from the day before; every other asset stays flat. */
  const close = async (day, moves) => { const st = await x.state(); ok(await x.admin.put(`${x.A}/prices`, { reason: 'test prices', prices: st.assets.map((a) => ({ assetId: a.id, day, price: Math.round(a.prices[day - 1] * (1 + (moves[a.symbol] ?? 0) / 100)) / 100 })) })); };
  const final = (t, day, o, special) => t.post('/api/team/submit', { day, stage: 'final', orders: x.O(o), special });
  const both = async (t, day, o, special) => { const r = await x.submit(t, day, 'initial', o); assert.equal(r.status, 200, r.text); return () => final(t, day, o, special); };
  const projector = async () => { const { key } = await get('/pulse'); return (await x.client().call('GET', '/api/projector', undefined, { 'X-Projector': key })).data; };
  return { post, read: get, ok, settle, release, finish, close, final, both, projector };
}
const S = (x, s) => x.sym[s].id;

run('settlement waits for the organiser, happens once, and stays hidden until released', 2, { autoAdvance: true, leaderboard: 'full' }, async (x) => {
  const [a] = x.teams, [A] = Object.keys(x.sym);
  x.ok(await x.post('/start')); await x.close(1, { [A]: 10 }); await x.close(2, {});
  await x.to('INITIAL_ORDERS', 1); const go = await x.both(a, 1, { [A]: { short: 10 } }); await x.to('FINAL_EDIT', 1); x.ok(await go());
  await x.to('MARKET_OPEN', 1); x.clock.add(100); await x.tick(); for (let i = 0; i < 20; i++) { x.clock.add(60); await x.tick(); }
  let st = await x.state(); assert.equal(st.competition.phase, 'MARKET_OPEN', 'the clock does not settle a round'); assert.equal(st.rounds[0].status, 'Awaiting Settlement');
  assert.equal((await x.next()).status, 409, 'moving on without a confirmed settlement is refused');
  const before = await x.view(a), p = await x.read('/settlement');
  await x.close(1, { [A]: 5 }); assert.equal((await x.post('/settle', { day: 1, fingerprint: p.fingerprint })).status, 409, 'a stale preview cannot be confirmed');
  const q = await x.read('/settlement'), double = await Promise.all([1, 2, 3].map(() => x.post('/settle', { day: 1, fingerprint: q.fingerprint })));
  assert.deepEqual(double.map((r) => r.status).sort(), [200, 409, 409]);
  // Settled, not released: the team sees exactly what it saw before.
  const hidden = await x.view(a); st = await x.state(); assert.equal(st.rounds[0].status, 'Settled');
  assert.equal(hidden.competition.resultsPending, true); for (const k of ['account', 'assets', 'trades', 'snapshots', 'results', 'adjustments', 'marginEvents', 'leaderboard']) assert.deepEqual(hidden[k], before[k], k);
  assert.equal((await x.next()).status, 409, 'the next round needs these results out first');
  await x.release(1); const after = await x.view(a); assert.equal(after.competition.closedDay, 1); assert.equal(after.results[0].net, st.teams[0].portfolio.equity - 100_000_000); assert.ok(after.results[0].net < 0); assert.equal(after.trades.length, 2);
  assert.equal((await x.post('/release', { day: 1 })).status, 409); x.ok(await x.post('/lock', { day: 1 })); assert.equal((await x.post(`/teams/${st.teams[0].id}/cash`, { amount: 100, reason: 'too late' })).status, 409, 'locked');
  assert.equal((await x.next()).status, 200); assert.equal((await x.state()).competition.day, 2);
});

run('all seven rounds, with every privilege, reconcile', 4, { unconfirmedPolicy: 'intent', leaderboard: 'full' }, async (x) => {
  const [a, b, c, d] = x.teams, [A, B, C, D, E] = Object.keys(x.sym), ids = (await x.state()).teams.map((t) => t.id);
  const eq = async () => (await x.state()).teams.map((t) => t.portfolio.equity), qtyFor = (s, rupees, st) => Math.floor((rupees * 100) / st.assets.find((z) => z.symbol === s).prices[st.competition.closedDay]);
  assert.equal((await x.projector()).mode, 'waiting');
  x.ok(await x.post('/start'));
  // Rounds 1 and 2: standard.
  await x.close(1, { [A]: 5 }); await x.to('INITIAL_ORDERS', 1); let st = await x.state();
  const go = await Promise.all([a, b, c].map((t) => x.both(t, 1, { [A]: { buy: qtyFor(A, 400_000, st) }, [B]: { buy: qtyFor(B, 550_000, st) } }))); await x.to('FINAL_EDIT', 1);
  for (const g of go) x.ok(await g()); assert.equal((await x.final(a, 1, { [A]: { buy: qtyFor(A, 400_000, st) }, [B]: { buy: qtyFor(B, 550_000, st) } }, { picks: [S(x, A)] })).status, 422, 'no selection in a normal round');
  await x.finish(1); await x.close(2, {}); await x.finish(2);
  // Round 3: a crash entered by hand at the last moment. Teams are not told the theme.
  await x.to('INITIAL_ORDERS', 3); assert.equal((await x.view(a)).special, null); assert.ok(!JSON.stringify(await x.view(a)).includes('Crash')); await x.to('MARKET_OPEN', 3);
  assert.equal((await x.admin.put(`${x.A}/prices`, { reason: 'crash', prices: [{ assetId: S(x, A), day: 3, price: 1 }] })).status, 400, 'the 20% limit holds in round 3 too');
  await x.close(3, { [A]: -20, [B]: -15 }); let was = await eq(); await x.finish(3); let now = await eq(); assert.ok(now[0] < was[0] && now[3] === was[3]);
  // Round 4: Free Hit.
  await x.close(4, { [A]: -10, [B]: 4 }); await x.to('INITIAL_ORDERS', 4); let v = await x.view(a); assert.equal(v.special.pickTitle, 'FREE HIT – Select One Position');
  assert.equal((await a.post('/api/team/submit', { day: 4, stage: 'initial', orders: {}, special: { picks: [S(x, A)] } })).status, 400, 'selections come with final orders');
  await x.to('FINAL_EDIT', 4); assert.equal((await x.final(a, 4, {}, { picks: [S(x, A), S(x, B)] })).status, 422, 'one only'); assert.equal((await x.final(a, 4, {}, { picks: [S(x, C)] })).status, 422, 'must hold it');
  x.ok(await x.final(a, 4, {}, { picks: [S(x, A)] })); assert.equal((await x.final(a, 4, {}, { picks: [S(x, B)] })).status, 409, 'locked once confirmed'); assert.equal((await x.final(a, 4, {})).status, 409, 'and cannot be withdrawn');
  x.ok(await x.final(b, 4, {}, { picks: [S(x, B)] })); x.ok(await x.final(c, 4, {}));
  assert.ok(!JSON.stringify((await x.view(b)).disclosures).includes('picks'), 'the Order Book never shows a selection');
  was = await eq(); await x.finish(4); now = await eq(); v = await x.view(a);
  const lossA = v.results.at(-1).rows.find((r) => r.assetId === S(x, A)); assert.ok(lossA.pnl < 0); assert.equal(v.adjustments[0].amount, -lossA.pnl); assert.equal(now[0] - was[0], now[2] - was[2] - lossA.pnl); assert.equal(now[1] - was[1], now[2] - was[2], 'a profitable pick changes nothing');
  assert.equal((await x.view(c)).adjustments.length, 0);
  // Round 5: Double Down past the team's cash. Nothing is sold.
  await x.close(5, { [A]: -20, [B]: -20 }); await x.to('FINAL_EDIT', 5); x.ok(await x.final(a, 5, {}, { picks: [S(x, A), S(x, B)] })); await x.to('MARKET_OPEN', 5);
  was = await eq(); const held = (await x.view(a)).account.positions; await x.finish(5); now = await eq(); v = await x.view(a);
  assert.equal(now[0] - was[0], 2 * v.results.at(-1).normal); assert.ok(v.account.cash < 0, 'cash went below zero'); assert.deepEqual(v.account.positions, held); assert.equal(v.trades.filter((t) => t.source === 'square_off').length, 0);
  // Round 6: Extra Capital for two teams, one of which still has to cover its shortfall.
  const grant = (list) => x.admin.put(`${x.A}/capital`, { day: 6, grants: list }); x.ok(await grant([{ teamId: ids[0], amount: 10_000_000 }, { teamId: ids[2], amount: 10_000_000 }, { teamId: ids[3], amount: 5_000_000, active: false }]));
  await x.close(6, { [C]: -10, [D]: 10 }); await x.to('INITIAL_ORDERS', 6); assert.equal((await grant([{ teamId: ids[1], amount: 10_000_000 }])).status, 409); st = await x.state();
  assert.equal((await x.view(b)).special, null, 'only chosen teams know'); assert.equal((await x.view(d)).special, null, 'switched off'); assert.equal((await x.view(c)).special.fund.amount, 10_000_000);
  assert.equal((await x.submit(a, 6, 'initial', { [C]: { buy: 1 } })).status, 422, 'no new trades while cash is below zero');
  const need = Math.ceil(-v.account.cash / st.assets.find((z) => z.symbol === B).prices[5]) + 1; assert.equal((await x.submit(a, 6, 'initial', { [B]: { sell: need } })).status, 200); await x.to('FINAL_EDIT', 6);
  const half = qtyFor(C, 80_000, st), up = qtyFor(D, 90_000, st); assert.equal((await x.final(c, 6, {}, { fund: x.O({ [C]: { buy: half * 2 } }) })).status, 422, 'not more than the allocation'); assert.equal((await x.final(b, 6, {}, { fund: x.O({ [C]: { buy: 1 } }) })).status, 422);
  assert.equal((await x.final(c, 6, {}, { fund: x.O({ [C]: { short: Math.ceil(half * 1.1) } }) })).status, 422, 'shorts need 120%');
  x.ok(await x.final(c, 6, {}, { fund: x.O({ [C]: { buy: half } }) })); x.ok(await x.final(a, 6, { [B]: { sell: need } }, { fund: x.O({ [D]: { buy: up } }) }));
  await x.to('MARKET_OPEN', 6); was = await eq(); const cashC = (await x.view(c)).account.cash; await x.finish(6); now = await eq(); v = await x.view(c);
  const lost = -v.fundTrades[0].pnl; assert.ok(lost > 0); assert.equal(now[2] - was[2], -lost, 'the leaderboard counts the loss at once'); assert.equal(v.account.cash, cashC, 'no cash is taken yet'); assert.equal(v.account.dues, lost);
  const va = await x.view(a); assert.ok(va.account.cash >= 0); assert.equal(va.adjustments.at(-1).kind, 'capital_profit'); assert.ok(!va.account.positions[S(x, D)], 'temporary positions never enter the portfolio');
  // Round 7: the change limit is lifted between the two order windows, and nobody hears of it before.
  await x.close(7, { [E]: 10 }); await x.to('INITIAL_ORDERS', 7); assert.equal((await x.post('/unlock', { day: 7, on: true })).status, 409, 'too early');
  assert.equal((await x.submit(b, 7, 'initial', { [B]: { buy: 10 } })).status, 200); await x.to('OBSERVATION', 7);
  const quiet = await b.get('/api/team/state'); assert.doesNotMatch(quiet.text, /showdown|unlock|finale|restriction/i); assert.equal(quiet.data.competition.rules.deviationPct, 50); assert.equal((await b.get(`${x.A}/state`)).status, 403);
  assert.equal((await x.post('/projector', { op: 'announce', preset: 'finale' })).status, 409);
  await x.to('FINAL_EDIT', 7); const flip = { [B]: { sell: 100 }, [C]: { buy: 1 }, [D]: { buy: 1 }, [E]: { buy: 1 }, [A]: { sell: 1 } }; assert.equal((await x.final(b, 7, flip)).status, 422);
  x.ok(await x.post('/unlock', { day: 7, on: true })); v = await x.view(b); assert.match(v.special.text, /restriction has been removed/); assert.equal(v.competition.rules.deviationPct, null); x.ok(await x.final(b, 7, flip));
  assert.equal((await x.final(b, 7, { [E]: { buy: 1e7 } })).status, 422, 'cash rules still apply'); assert.equal((await x.post('/unlock', { day: 7, on: false })).status, 409);
  x.ok(await x.post('/projector', { op: 'announce', preset: 'finale' })); assert.equal((await x.projector()).announce.title, 'FINAL SHOWDOWN');
  await x.to('MARKET_OPEN', 7); assert.ok((await x.view(b)).account.positions[S(x, E)].long === 1); await x.finish(7); await x.next(); st = await x.state(); assert.equal(st.competition.status, 'finished');
  v = await x.view(c); assert.equal(v.account.dues, 0); assert.equal(v.account.cash, cashC - lost, 'deducted after the final round');
  // Every rupee of every team is explained by its trades and its settlement adjustments.
  const act = await x.read('/activity');
  for (const t of st.teams) { let cash = 100_000_000 + act.adjustments.filter((z) => z.teamId === t.id).reduce((s, z) => s + z.amount, 0); for (const z of act.trades.filter((q) => q.teamId === t.id)) cash += ['buy', 'cover'].includes(z.side) ? -z.value : z.value; assert.equal(t.portfolio.cash, cash, t.name); assert.equal(t.portfolio.equity, 100_000_000 + act.results.filter((z) => z.teamId === t.id).reduce((s, z) => s + z.net, 0), t.name); assert.equal(t.portfolio.equity, 100_000_000 + t.portfolio.realised + t.portfolio.unrealised); }
  for (let day = 1; day <= 7; day++) { const p = await x.read(`/pulse?day=${day}`); assert.equal(p.data.day, day); assert.ok(p.commentary.length, `commentary ${day}`); }
  // Market Pulse: every figure comes from that round's settlement records alone.
  for (let day = 1; day <= 7; day++) {
    const { cards } = (await x.read(`/pulse?day=${day}`)).data, card = (k) => cards.find((z) => z.key === k), rs = act.results.filter((z) => z.day === day);
    assert.deepEqual(cards.filter((z) => z.section && z.section < 5).map((z) => `${z.section}${z.key}`), ['1market', '2posUp', '2posDown', '3roundWinners', '3roundLosers', '4hiUp', '4hiDown']);
    assert.deepEqual(card('roundWinners').rows.map((r) => r.total), rs.map((r) => r.net).filter((n) => n > 0).sort((p, q) => q - p)); for (const k of ['posUp', 'posDown', 'hiUp', 'hiDown']) assert.ok(card(k).show <= 3);
    for (const r of [...card('posUp').rows, ...card('posDown').rows]) { const own = rs.find((z) => z.teamId === r.teamId); assert.ok(r.capital ? own.fund.some((f) => f.pnl === r.total) : own.rows.some((z) => S(x, r.symbol) === z.assetId && z.side === r.side && z.pnl + z.adjust === r.total)); }
  }
  const hi = async (day, k) => (await x.read(`/pulse?day=${day}`)).data.cards.find((z) => z.key === k).rows;
  assert.deepEqual((await hi(4, 'hiUp')).map((r) => [r.teamId, r.total]), [[ids[0], -lossA.pnl]]); const dd = (await hi(5, 'hiDown'))[0]; assert.equal(dd.teamId, ids[0]); assert.equal(dd.total, dd.normal, 'only the extra loss from doubling, not the whole of it');
  assert.deepEqual((await hi(6, 'hiDown')).map((r) => [r.teamId, r.total]), [[ids[2], -lost]]); assert.deepEqual((await hi(6, 'hiUp')).map((r) => r.teamId), [ids[0]]); assert.ok((await hi(7, 'hiUp')).every((r) => r.teamId === ids[1]));
  const fin = (await x.read('/pulse?day=7')).data.cards.find((z) => z.key === 'privilege').rows.find((r) => r.teamId === ids[1]); assert.deepEqual(fin.reversed, [B]); assert.equal(fin.added.length, 4);
  assert.equal((await x.admin.get(`${x.A}/export`)).status, 200);
});

run('the projector receives only what is revealed, one team at a time', 4, {}, async (x) => {
  const [A, B] = Object.keys(x.sym); x.ok(await x.post('/start')); await x.close(1, { [A]: 10, [B]: -10 }); await x.to('INITIAL_ORDERS', 1);
  const go = await Promise.all(x.teams.map((t, i) => x.both(t, 1, i < 3 ? { [A]: { buy: 10 + i } } : { [B]: { short: 5 } }))); await x.to('FINAL_EDIT', 1); for (const g of go) x.ok(await g());
  assert.equal((await x.post('/projector', { op: 'day', day: 1 })).status, 400, 'not settled'); await x.finish(1);
  assert.deepEqual(await x.projector().then(({ rev, audio, ...f }) => f), { mode: 'waiting', animate: true }, 'settling and releasing show nothing by themselves');
  const act = (b) => x.post('/projector', b); x.ok(await act({ op: 'day', day: 1 })); x.ok(await act({ op: 'cards' })); let f = await x.projector(); assert.deepEqual([f.cards, f.lines, f.ticker], [[], [], null]);
  x.ok(await act({ op: 'reveal', card: 'gainer' })); f = await x.projector(); assert.deepEqual(f.cards.map((c) => c.key), ['gainer']); assert.equal(f.cards[0].asset.symbol, A); assert.equal(f.cards[0].asset.long, 3); assert.doesNotMatch(JSON.stringify(f), /Team \d/);
  for (const [n, seen] of [[1, ['Team 1']], [2, ['Team 2', 'Team 1']], [3, ['Team 3', 'Team 2', 'Team 1']], [3, ['Team 3', 'Team 2', 'Team 1']]]) { x.ok(await act({ op: 'reveal', card: 'gainerTeams' })); f = await x.projector(); assert.deepEqual(f.cards[1].rows.map((r) => r.team), seen, `after ${n}`); }
  x.ok(await act({ op: 'freeze', on: true })); x.ok(await act({ op: 'reveal', card: 'leaderboard', all: true })); assert.equal((await x.projector()).cards.length, 2, 'frozen'); x.ok(await act({ op: 'freeze', on: false })); assert.equal((await x.projector()).cards[2].rows.length, 4);
  x.ok(await act({ op: 'hide', card: 'gainer' })); assert.ok(!(await x.projector()).cards.some((c) => c.key === 'gainer'));
  const { commentary, key } = await x.read('/pulse?day=1'); assert.ok(commentary.some((l) => l.text.includes('10.0%'))); x.ok(await x.post('/commentary', { day: 1, op: 'edit', id: commentary[0].id, text: 'Edited line' })); x.ok(await act({ op: 'commentary', ids: [commentary[0].id] })); assert.deepEqual((await x.projector()).lines, ['Edited line']);
  x.ok(await act({ op: 'ticker', on: true })); assert.equal((await x.projector()).ticker.length, 12); x.ok(await act({ op: 'waiting' })); assert.deepEqual(Object.keys(await x.projector()).sort(), ['animate', 'audio', 'mode', 'rev']); x.ok(await act({ op: 'reset' })); x.ok(await act({ op: 'cards' })); assert.equal((await x.projector()).cards.length, 0);
  // Teams get none of this, and the link gives access to nothing else.
  for (const u of ['/pulse', '/settlement', '/activity']) assert.equal((await x.teams[0].get(x.A + u)).status, 403); for (const u of ['/projector', '/unlock', '/settle', '/release']) assert.equal((await x.teams[0].post(x.A + u, {})).status, 403);
  const guest = x.client(); assert.equal((await guest.call('GET', '/api/projector', undefined, { 'X-Projector': 'wrong-key-wrong' })).status, 404); assert.equal((await guest.call('GET', `${x.A}/state`, undefined, { 'X-Projector': key })).status, 401);
  assert.ok((await x.read('/activity')).audit.some((e) => e.type === 'projector' && e.detail.card));
});

run('rounds can be reassigned until they begin', 2, {}, async (x) => {
  const set = (day, b) => x.admin.patch(`${x.A}/rounds/${day}`, b);
  x.ok(await set(1, { mechanic: 'multiplier', factor: 3, maxPicks: 1, theme: 'Triple' })); x.ok(await set(5, { mechanic: 'standard', theme: 'Quiet' })); assert.equal((await set(2, { mechanic: 'nonsense' })).status, 400); assert.equal((await set(9, {})).status, 400);
  const [A] = Object.keys(x.sym); x.ok(await x.post('/start')); await x.close(1, { [A]: 10 }); await x.to('INITIAL_ORDERS', 1); assert.equal((await set(1, { factor: 2 })).status, 409); x.ok(await set(1, { theme: 'Triple Down' }));
  const go = await x.both(x.teams[0], 1, { [A]: { buy: 10 } }, { picks: [S(x, A)] }); await x.to('FINAL_EDIT', 1); x.ok(await go()); await x.finish(1); const r = (await x.view(x.teams[0])).results[0]; assert.equal(r.net, 3 * r.normal); assert.equal((await x.state()).rounds[4].mechanic, 'standard');
  x.ok(await x.post('/reset')); assert.equal((await x.state()).competition.releasedDay, 0); x.ok(await x.post('/start'));
});

run('confirmed final orders stay editable until the window closes, by hand or by the clock', 2, {}, async (x) => {
  const [A, B, C, D, E] = Object.keys(x.sym), [a] = x.teams; x.ok(await x.post('/start')); await x.to('INITIAL_ORDERS', 1); x.ok(await x.submit(a, 1, 'initial', { [A]: { buy: 10 } })); await x.to('FINAL_EDIT', 1);
  x.ok(await x.final(a, 1, { [A]: { buy: 12 } })); x.ok(await x.final(a, 1, { [A]: { buy: 8 }, [B]: { buy: 1 } })); let v = await x.view(a); assert.deepEqual(v.orders.final.submitted.orders, x.O({ [A]: { buy: 8 }, [B]: { buy: 1 } }), 'the second confirmation is kept');
  // The organisers move the phases by hand: an expired timer leaves the window open, and the team's screen agrees.
  for (let i = 0; i < 3; i++) { x.clock.add(100); await x.tick(); } v = await x.view(a); assert.ok(v.competition.endsAt < x.clock.t); assert.equal(v.orderStage, 'final'); x.ok(await x.final(a, 1, { [A]: { buy: 15 }, [C]: { short: 1 } }));
  assert.equal((await x.final(a, 1, { [A]: { buy: 16 } })).status, 422, 'the 50% limit holds'); assert.equal((await x.final(a, 1, { [A]: { buy: 10 }, [B]: { buy: 1 }, [C]: { buy: 1 }, [D]: { buy: 1 }, [E]: { buy: 1 } })).status, 422, 'three extra assets');
  await x.to('ORDER_LOCK', 1); assert.equal((await x.final(a, 1, { [A]: { buy: 9 } })).status, 409); assert.equal((await x.view(a)).orderStage, null);
  await x.to('MARKET_OPEN', 1); v = await x.view(a); assert.equal(v.account.positions[S(x, A)].long, 15); assert.equal(v.account.positions[S(x, C)].short, 1); assert.equal(v.account.positions[S(x, B)], undefined);
});

run('a locked selection never blocks a later edit', 1, {}, async (x) => {
  const [A, B] = Object.keys(x.sym), [a] = x.teams; x.ok(await x.admin.patch(`${x.A}/rounds/1`, { mechanic: 'multiplier', maxPicks: 2, factor: 2, theme: 'Double Down' })); x.ok(await x.post('/start')); await x.to('INITIAL_ORDERS', 1); x.ok(await x.submit(a, 1, 'initial', { [A]: { buy: 10 } })); await x.to('FINAL_EDIT', 1);
  assert.equal((await x.view(a)).orders.final.picksLocked, null); x.ok(await x.final(a, 1, { [A]: { buy: 10 }, [B]: { buy: 1 } }, { picks: [S(x, A), S(x, B)].sort((p, q) => p - q) }));
  x.ok(await x.final(a, 1, { [A]: { buy: 12 } }, { picks: [S(x, A)] })); assert.equal((await x.view(a)).orders.final.picksLocked.length, 2, 'the first selection is remembered');
  assert.equal((await x.final(a, 1, { [A]: { buy: 12 }, [B]: { buy: 1 } }, { picks: [S(x, A)] })).status, 409, 'and applies again once held'); x.ok(await x.final(a, 1, { [A]: { buy: 12 }, [B]: { buy: 1 } }, { picks: [S(x, A), S(x, B)].sort((p, q) => p - q) }));
});

run('each sound is asked for once, and never late', 2, {}, async (x) => {
  const [A, B] = Object.keys(x.sym), act = async (b) => x.ok(await x.post('/projector', b)), cue = async () => (await x.projector()).audio; x.ok(await x.post('/start')); await x.close(1, { [A]: 10, [B]: -10 }); let n = (await cue()).cue.id; assert.equal((await cue()).round, 1); await x.finish(1);
  assert.equal((await cue()).cue.id, n, 'settling makes no sound'); await act({ op: 'day', day: 1 });
  const heard = async (b) => { await act(b); const q = (await cue()).cue, out = q.id === n ? null : q.name; n = q.id; return out; };
  assert.equal(await heard({ op: 'reveal', card: 'market' }), 'card'); assert.equal(await heard({ op: 'reveal', card: 'market' }), null, 'already on screen'); assert.equal(await heard({ op: 'focus', card: 'market' }), null);
  assert.equal(await heard({ op: 'reveal', card: 'gainer' }), 'up'); assert.equal(await heard({ op: 'reveal', card: 'loser' }), 'down'); assert.equal(await heard({ op: 'announce', preset: 'shock' }), 'crash'); assert.equal(await heard({ op: 'announce', preset: 'multiplier' }), 'double');
  assert.equal(await heard({ op: 'announce', round: 3 }), 'round'); const f = await x.projector(); assert.equal(f.announce.title, 'ROUND 3'); assert.doesNotMatch(JSON.stringify(f), /crash|shock/i, 'the special rule stays hidden'); assert.equal((await x.post('/projector', { op: 'announce', round: 4 })).status, 400);
  await act({ op: 'freeze', on: true }); assert.equal(await heard({ op: 'announce', preset: 'shock' }), null); await act({ op: 'freeze', on: false });
  await act({ op: 'sound', muted: true, volume: 0.25 }); assert.deepEqual((({ on, muted, volume }) => [on, muted, volume])(await cue()), [true, true, 0.25]); assert.equal((await x.post('/projector', { op: 'sound', volume: 9 })).status, 400); await act({ op: 'sound', on: false }); assert.equal((await cue()).on, false);
  assert.equal(await heard({ op: 'cue', name: 'round' }), 'round'); assert.equal((await cue()).cue.late, false); x.clock.add(60); assert.equal((await cue()).cue.late, true); await x.next(); assert.equal((await cue()).round, 2);
});

run('five broad asset classes: older sheets and older competitions map onto them', 1, {}, async (x) => {
  const five = ['Indian Equities', 'Debt Funds', 'Real Estate (REITs)', 'Commodities', 'Cryptocurrency'], names = async (A) => (await x.admin.get(`${A}/state`)).data.classes.map((c) => c.name);
  assert.deepEqual(await names(x.A), five);
  const { id } = (await x.admin.post('/api/admin/competitions', { name: 'Old', mode: 'live' })).data, A = `/api/admin/c/${id}`, sheet = (t, rows) => x.admin.post(`${A}/${t}/import`, Buffer.from(rows.join('\n')));
  x.ok(await sheet('prices', ['Symbol,Name,Asset Class,Day 0', 'GS,Gov,Sovereign debt,10', 'GO,Gold,Gold,10', 'RE,Reit,REITs,10', 'AR,Art,Fine art,10'])); x.ok(await sheet('news', ['Day,Headline,Content,Asset,Asset Class', '1,H,C,,Crude oil', '1,H2,C2,GS,']));
  assert.deepEqual(await names(A), [...five, 'Fine art']);
  // Put the first seven classes back, as a database from before this version has them, and start the server again.
  const db = x.db, cls = Object.fromEntries((await db.all('SELECT id, name FROM classes WHERE comp_id = ?', id)).map((c) => [c.name, c.id]));
  for (const [old, now] of [['Indian equities', 'Indian Equities'], ['Sovereign debt', 'Debt Funds'], ['Gold', 'Commodities']]) await db.run('UPDATE classes SET name = ? WHERE id = ?', old, cls[now]);
  for (const n of ['Investment-grade debt', 'High-yield debt', 'Crude oil']) await db.run('INSERT INTO classes(comp_id,name) VALUES(?,?)', id, n); await db.run(`DELETE FROM assets WHERE comp_id = ? AND symbol = 'RE'`, id); await db.run('DELETE FROM classes WHERE id = ?', cls['Real Estate (REITs)']);
  await db.run('UPDATE ts_meta SET version = 2'); await x.restart(); const st = (await x.admin.get(`${A}/state`)).data, of = (s) => st.classes.find((c) => c.id === st.assets.find((a) => a.symbol === s).classId).name;
  assert.deepEqual(st.classes.map((c) => c.name), [...five, 'Fine art']); assert.deepEqual(['GS', 'GO', 'AR'].map(of), ['Debt Funds', 'Commodities', 'Fine art']);
  const card = (await x.admin.get(`${A}/news`)).data.cards.find((c) => c.headline === 'H'); assert.equal(st.classes.find((c) => c.id === card.classId).name, 'Commodities');
});

run('a team sheet sets up every team with its own sign-in', 1, {}, async (x) => {
  const { toXlsx } = await import('../server/files.js'), { id } = (await x.admin.post('/api/admin/competitions', { name: 'Real', mode: 'live' })).data, url = `/api/admin/c/${id}/teams/import`;
  const rows = [['Team Name', 'Userid', 'Password'], ['Invented One', 'Invented.One+a@example.com', 123456789], ['Invented Two', 'invented2@example.com', 987654321]];
  const r = await x.admin.post(url, Buffer.from(await toXlsx({ Sheet1: rows }))); assert.equal(r.status, 200, r.text); assert.equal(r.data.credentials.length, 2);
  for (const [, u, p] of rows.slice(1)) { const t = x.client(); assert.equal((await t.login(u, String(p))).status, 200); assert.equal((await t.login(u, '000000000')).status, 401); }
  assert.match((await x.admin.post(url, Buffer.from('Team Name,Userid,Password\nThree,invented2@example.com,123456789'))).data.error, /already in use, by Invented Two in "Real"/);
  assert.match((await x.admin.post(url, Buffer.from('Team Name,Userid\nThree,a@example.com\nFour,A@example.com'))).data.error, /Rows 2 and 3/); assert.equal((await x.teams[0].post(url, {})).status, 403);
});
