import test from 'node:test';
import assert from 'node:assert/strict';
import { arena } from './helpers.js';
import { allocateNews } from '../server/engine.js';
import { readTable } from '../server/files.js';

const run = (name, n, config, fn) => test(name, async () => { const x = await arena(n, config); try { await fn(x); } finally { await x.stop(); } });

test('news allocation is balanced, unique within a hand and varied across teams', () => {
  for (let k = 0; k < 50; k++) {
    const teams = Array.from({ length: 15 }, (_, i) => i + 1), cards = Array.from({ length: 10 }, (_, i) => i + 100), hands = Object.values(allocateNews(teams, cards, 4));
    assert.ok(hands.every((h) => h.length === 4 && new Set(h).size === 4));
    const use = cards.map((c) => hands.filter((h) => h.includes(c)).length);
    assert.deepEqual([...new Set(use)], [6], '15 x 4 / 10 = every card used exactly 6 times');
    assert.equal(new Set(hands.map((h) => h.sort().join())).size, 15);
  }
});

run('15 teams log in at once; roles are enforced on the server', 15, {}, async (x) => {
  await x.admin.post(`${x.A}/start`);
  const views = await Promise.all(x.teams.map(x.view));
  assert.equal(new Set(views.map((v) => v.team.id)).size, 15);
  for (const u of ['state', 'news', 'snapshots', 'activity', 'export']) assert.equal((await x.teams[0].get(`${x.A}/${u}`)).status, 403);
  assert.equal((await x.teams[0].post(`${x.A}/advance`)).status, 403);
  assert.equal((await x.teams[0].get('/api/admin/backup')).status, 403);
  assert.equal((await x.client().get('/api/team/state')).status, 401);
  assert.equal((await x.admin.get('/api/team/state')).status, 403);
  assert.equal((await x.teams[0].call('POST', '/api/team/submit', {}, { 'X-Trade-Storm': '0' })).status, 403, 'cross-site style request');
  assert.equal((await x.client().login(x.teams[0].username, 'wrong')).status, 401);
  assert.ok(!(await x.db.get('SELECT pw FROM teams')).pw.includes(x.teams[0].password));
});

run('future prices, unreleased news and other teams’ data never reach a team', 3, {}, async (x) => {
  await x.admin.post(`${x.A}/start`);
  assert.equal((await x.view(x.teams[0])).news.length, 0);
  await x.admin.post(`${x.A}/news/allocate`, { day: 1 });
  assert.equal((await x.view(x.teams[0])).news.length, 0, 'previewed allocations stay hidden');
  await x.to('INITIAL_ORDERS');
  await x.submit(x.teams[1], 1, 'initial', { RELI: { buy: 77 } });
  let v = await x.view(x.teams[0]);
  assert.equal(v.news.length, 4);
  assert.ok(v.assets.every((a) => a.history.length === 1));
  assert.equal(v.disclosures.length, 0, 'nothing is disclosed while the window is open');
  await x.next(); assert.equal((await x.view(x.teams[0])).disclosures.length, 0, 'frozen, not yet revealed');
  await x.next(); v = await x.view(x.teams[0]);
  assert.deepEqual(v.disclosures.find((d) => d.team === 'Team 2').orders, x.O({ RELI: { buy: 77 } }));
  assert.deepEqual(Object.keys(v.disclosures[0]).sort(), ['day', 'orders', 'source', 'team', 'teamId']);
  assert.equal(v.leaderboard, null);
  const all = (await x.admin.get(`${x.A}/news`)).data, mine = new Set(v.news.map((n) => n.id)), json = JSON.stringify(v);
  for (const c of all.cards.filter((c) => !mine.has(c.id) && !v.news.some((n) => n.headline === c.headline))) assert.ok(!json.includes(`"id":${c.id},"day"`));
  // Re-login and refresh keep the same cards.
  const again = x.client(); await again.login(x.teams[0].username, x.teams[0].password);
  assert.deepEqual((await x.view(again)).news, v.news);
  // Released news is final.
  assert.equal((await x.admin.post(`${x.A}/news/allocate`, { day: 1 })).status, 409);
  assert.equal((await x.admin.patch(`${x.A}/news/${v.news[0].id}`, { headline: 'x', content: 'y' })).status, 409);
});

run('order windows, private revisions, lock and simultaneous execution', 3, {}, async (x) => {
  const [a, b, c] = x.teams;
  await x.admin.post(`${x.A}/start`);
  assert.equal((await x.submit(a, 1, 'initial', { RELI: { buy: 1 } })).status, 409, 'before the window');
  await x.to('INITIAL_ORDERS');
  assert.equal((await x.submit(a, 1, 'final', { RELI: { buy: 1 } })).status, 409, 'wrong stage');
  await x.submit(a, 1, 'initial', { RELI: { buy: 10 } }); await x.submit(a, 1, 'initial', { RELI: { buy: 100 }, GOLD: { short: 25 } });
  await x.submit(b, 1, 'initial', { RELI: { buy: 200 } });
  await c.put('/api/team/draft', { day: 1, stage: 'initial', orders: x.O({ RELI: { buy: 5 } }) });
  await x.to('OBSERVATION');
  assert.equal((await x.submit(a, 1, 'initial', {})).status, 409);
  await x.to('FINAL_EDIT');
  assert.equal((await x.submit(a, 1, 'final', { RELI: { buy: 50 }, GOLD: { short: 20 } })).status, 200);
  const seen = (await x.view(b)).disclosures.find((d) => d.team === 'Team 1');
  assert.deepEqual(seen.orders, x.O({ RELI: { buy: 100 }, GOLD: { short: 25 } }), 'competitors still see the original');
  assert.ok(!JSON.stringify(await x.view(b)).includes('"short":20'));
  await x.to('ORDER_LOCK');
  assert.equal((await x.submit(a, 1, 'final', {})).status, 409);
  await assert.rejects(x.db.run(`UPDATE order_snapshots SET orders = '{}'`), /immutable/);
  // Two organisers press Execute at the same moment.
  const both = await Promise.all([1, 2, 3].map(() => x.admin.post(`${x.A}/advance`, { day: 1, phase: 'ORDER_LOCK' })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409, 409]);
  const [va, vb, vc] = await Promise.all([a, b, c].map(x.view)), R = x.sym.RELI.id, G = x.sym.GOLD.id;
  assert.equal(va.account.positions[R].long, 50); assert.equal(va.account.positions[G].short, 20);
  assert.equal(vb.account.positions[R].long, 200, 'an unconfirmed team trades its initial orders');
  assert.deepEqual(vc.account.positions, {}, 'an unsubmitted draft never trades');
  assert.equal(va.trades[0].price, 250000, 'day 1 trades at the day 0 price'); assert.equal(vb.trades.length, 1);
  await assert.rejects(x.db.run(`INSERT INTO executions VALUES(${x.id},1,0)`), /duplicate key|unique/);
  await assert.rejects(x.db.run(`INSERT INTO trades(comp_id,team_id,day,asset_id,side,qty,price,value,realised,cash_after,source,reason,actor,at) SELECT comp_id,team_id,day,asset_id,side,qty,price,value,realised,cash_after,source,reason,actor,at FROM trades LIMIT 1`), /duplicate key|unique/);
});

run('repeated submits are recorded once and invalid orders are refused', 1, {}, async (x) => {
  const [a] = x.teams; await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS');
  await Promise.all(Array.from({ length: 5 }, () => x.submit(a, 1, 'initial', { RELI: { buy: 10 } })));
  assert.equal((await x.db.get('SELECT COUNT(*) n FROM submissions')).n, 1);
  for (const o of [{ RELI: { buy: 1e6 } }, { RELI: { sell: 1 } }, { GOLD: { cover: 1 } }]) assert.equal((await x.submit(a, 1, 'initial', o)).status, 422);
  for (const o of [{ RELI: { buy: -1 } }, { RELI: { buy: 1.5 } }]) assert.equal((await x.submit(a, 1, 'initial', o)).status, 400);
  assert.equal((await a.post('/api/team/submit', { day: 1, stage: 'initial', orders: { 99999: { buy: 1 } } })).status, 422);
  const r = await x.submit(a, 1, 'initial', { GOLD: { short: 116 } }); // 8,35,200 x 1.2 > 10,00,000
  assert.equal(r.status, 422); assert.equal(r.data.shortfall, 224_000); 
});

run('holdings carry forward: 100, 150, 150, 70 (spec section 8)', 1, {}, async (x) => {
  const [a] = x.teams, R = x.sym.RELI.id, plan = { 1: { buy: 100 }, 2: { buy: 50 }, 4: { sell: 80 } }, want = [100, 150, 150, 70];
  await x.admin.post(`${x.A}/start`);
  for (let d = 1; d <= 4; d++) {
    if (plan[d]) assert.equal((await x.trade(a, d, { RELI: plan[d] })).status, 200);
    await x.to('MARKET_CLOSE', d); assert.equal((await x.view(a)).account.positions[R].long, want[d - 1]);
  }
  const v = await x.view(a);
  assert.deepEqual(v.trades.map((t) => t.price), [250000, 254000, 257000], 'each day trades at the previous close');
  const cost = 100 * 250000 + 50 * 254000; assert.equal(v.trades[2].realised, 80 * 257000 - Math.round((cost * 80) / 150));
});

run('every short is covered at the closing price and never carries over', 2, {}, async (x) => {
  const [a, b] = x.teams, G = x.sym.GOLD, R = x.sym.RELI.id; await x.admin.post(`${x.A}/start`);
  assert.equal((await x.trade(a, 1, { GOLD: { short: 20 }, RELI: { buy: 10 } })).status, 200);
  await x.to('MARKET_OPEN'); assert.equal((await x.view(a)).account.positions[G.id].short, 20);
  await x.to('MARKET_CLOSE');
  const v = await x.view(a), t = v.trades.filter((z) => z.side === 'cover'); assert.equal(t.length, 1);
  assert.deepEqual([t[0].qty, t[0].price, t[0].source, t[0].realised], [20, G.prices[1], 'day_end', 20 * (G.prices[0] - G.prices[1])]);
  assert.equal(v.account.positions[G.id], undefined); assert.equal(v.account.positions[R].long, 10, 'long holdings carry over');
  assert.equal(v.marginEvents.length, 0); assert.equal((await x.admin.get(`${x.A}/snapshots`)).data.at(-2).data.shortValue, 0);
  assert.equal((await x.view(b)).trades.length, 0);
  const team = (await x.state()).teams[0];
  assert.equal((await x.admin.post(`${x.A}/teams/${team.id}/trade`, { assetId: G.id, side: 'short', qty: 1, reason: 'late short' })).status, 409);
  await x.to('FINAL_EDIT', 2); assert.equal((await x.view(a)).trades.length, 3, 'nothing is covered twice');
});

for (const policy of ['auto', 'manual']) run(`margin breach with ${policy} policy`, 1, { marginPolicy: policy, closeShortsDaily: false }, async (x) => {
  const [a] = x.teams; await x.admin.post(`${x.A}/start`);
  // Nearly all cash is tied up, then the shorted asset rises 5% at the close.
  assert.equal((await x.trade(a, 1, { BTCM: { short: 60 }, RELI: { buy: 238 } })).status, 200);
  await x.to('MARKET_CLOSE');
  const t = (await x.state()).teams[0], ev = (await x.view(a)).marginEvents;
  assert.equal(ev[0].type, 'breach');
  if (policy === 'auto') {
    assert.equal(t.portfolio.breached, false); assert.equal(ev[1].type, 'square_off');
    const f = (await x.view(a)).trades.at(-1); assert.equal(f.source, 'square_off'); assert.equal(f.side, 'cover');
  } else {
    assert.equal(t.portfolio.breached, true);
    assert.equal((await x.admin.post(`${x.A}/teams/${t.id}/square-off`, {})).status, 400, 'a reason is required');
    assert.equal((await x.admin.post(`${x.A}/teams/${t.id}/square-off`, { reason: 'Margin call unpaid' })).status, 200);
    const after = await x.state(); assert.equal(after.teams[0].portfolio.breached, false);
    const snap = (await x.admin.get(`${x.A}/snapshots`)).data.at(-1).data; assert.equal(snap.shortValue, after.teams[0].portfolio.shortValue);
  }
});

run('leaderboard privacy follows the organiser setting', 2, {}, async (x) => {
  await x.admin.post(`${x.A}/start`); assert.equal((await x.view(x.teams[0])).leaderboard, null);
  await x.admin.patch(`${x.A}/config`, { config: { leaderboard: 'ranks' } });
  let l = (await x.view(x.teams[0])).leaderboard; assert.deepEqual(Object.keys(l.rows[0]).sort(), ['name', 'rank', 'teamId']);
  await x.admin.patch(`${x.A}/config`, { config: { leaderboard: 'full' } }); assert.ok('equity' in (await x.view(x.teams[0])).leaderboard.rows[0]);
});

run('interventions need a reason and are audited; locked settings stay locked', 1, {}, async (x) => {
  const tid = (await x.state()).teams[0].id;
  await x.admin.post(`${x.A}/start`);
  assert.equal((await x.admin.patch(`${x.A}/config`, { config: { initialCapital: 5 } })).status, 400);
  assert.equal((await x.admin.patch(`${x.A}/config`, { config: { collateralPct: 150 } })).status, 409);
  assert.equal((await x.admin.post(`${x.A}/teams/${tid}/cash`, { amount: 5000 })).status, 400);
  assert.equal((await x.admin.post(`${x.A}/teams/${tid}/cash`, { amount: 5000, reason: 'Correction' })).status, 200);
  assert.equal((await x.admin.post(`${x.A}/teams/${tid}/trade`, { assetId: x.sym.GOLD.id, side: 'buy', qty: 2, reason: 'Desk error' })).status, 200);
  const cell = { assetId: x.sym.GOLD.id, day: 3, price: '7,350.50' };
  assert.equal((await x.admin.put(`${x.A}/prices`, { prices: [cell] })).status, 400); assert.equal((await x.admin.put(`${x.A}/prices`, { prices: [cell], reason: 'Typo' })).status, 200);
  assert.equal((await x.admin.put(`${x.A}/prices`, { prices: [{ ...cell, day: 0 }], reason: 'Typo' })).status, 409);
  const types = (await x.admin.get(`${x.A}/activity`)).data.audit.map((a) => a.type);
  for (const t of ['intervention_cash', 'intervention_trade', 'intervention_price']) assert.ok(types.includes(t));
  // Disabling a team ends its session at once.
  await x.admin.patch(`${x.A}/teams/${tid}`, { active: false }); assert.equal((await x.teams[0].get('/api/team/state')).status, 401);
});

run('sandbox and live data are separate', 1, {}, async (x) => {
  const { id } = (await x.admin.post('/api/admin/competitions', { name: 'Live', mode: 'live', cloneFrom: x.id })).data, L = `/api/admin/c/${id}`;
  const before = (await x.admin.get(`${L}/state`)).data; assert.equal(before.teams.length, 0); assert.equal(before.assets.length, 12);
  assert.equal((await x.admin.post(`${L}/sample`)).status, 403);
  await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS'); await x.submit(x.teams[0], 1, 'initial', { RELI: { buy: 5 } }); await x.to('MARKET_CLOSE');
  const { competition, ...after } = (await x.admin.get(`${L}/state`)).data, { competition: _c, ...b0 } = before; assert.deepEqual(after, b0);
  assert.equal((await x.admin.post(`${L}/reset`)).status, 403);
  assert.equal((await x.admin.post(`${x.A}/reset`)).status, 200); assert.equal((await x.state()).competition.status, 'setup'); assert.equal((await x.db.get('SELECT COUNT(*) n FROM trades')).n, 0);
});

run('prices and news round-trip through Excel and CSV', 1, {}, async (x) => {
  const book = await x.admin.call('GET', `${x.A}/template/prices`); const rows = await readTable(Buffer.from(await (await fetch(`${x.base}${x.A}/template/prices`, { headers: { cookie: x.admin.cookie() } })).arrayBuffer()));
  assert.equal(book.status, 200); assert.equal(rows.length, 12); assert.equal(rows[0]['day 7'], '2785');
  const csv = 'Symbol,Name,Asset Class,Description,Day 0,Day 1\nRELI,"Reliance, Ltd",Indian equities,,"2,600.55",2700\nNEWA,New Asset,Alternatives,,10,11\n';
  assert.deepEqual((await x.admin.post(`${x.A}/prices/import`, Buffer.from(csv))).data, { created: 1, updated: 1 });
  const s = await x.state(); assert.equal(s.assets[0].prices[0], 260055); assert.equal(s.assets[0].name, 'Reliance, Ltd'); assert.ok(s.preflight.issues.some((i) => i.startsWith('NEWA')));
  const broken = await x.admin.post(`${x.A}/prices/import`, Buffer.from('Symbol,Day 0\nRELI,2600\nRELI,abc\n')); assert.equal(broken.status, 400); assert.match(broken.data.error, /Row 3/);
  assert.equal((await x.state()).assets[0].prices[0], 260055, 'a failed import changes nothing');
  assert.equal((await x.admin.post(`${x.A}/news/import`, Buffer.from('Day,Headline,Content,Asset\n2,H,"C, with comma",RELI\n'))).data.created, 1);
});


run('organisers can choose team usernames and passwords, or leave them to the site', 1, {}, async (x) => {
  const add = (teams) => x.admin.post(`${x.A}/teams`, { teams });
  const r = await add([{ name: 'Alpha' }, { name: 'Beta', username: 'Alpha', password: 'beta-pass-1' }, { name: 'Gamma', username: 'gamma.g' }]);
  assert.equal(r.status, 200, r.text); const [a, b, g] = r.data.credentials;
  assert.deepEqual([b.username, b.password, g.username, a.username], ['alpha', 'beta-pass-1', 'gamma.g', 'alpha2']);
  for (const c of [a, b, g]) assert.equal((await x.client().login(c.username, c.password)).status, 200);
  assert.equal((await add([{ name: 'Delta', password: 'short' }])).status, 400);
  assert.equal((await add([{ name: 'Delta' }, { name: 'Echo', username: 'gamma.g' }])).status, 409);
  const { teams } = await x.state(); assert.equal(teams.length, 4, 'a refused list adds nobody'); const id = teams.find((t) => t.name === 'Gamma').id;
  const s = x.client(); await s.login('gamma.g', g.password);
  assert.equal((await x.admin.patch(`${x.A}/teams/${id}`, { name: 'Gamma', username: 'gamma.g', password: 'new-pass-22' })).status, 200);
  assert.equal((await s.get('/api/team/state')).status, 401, 'the old session ends'); assert.equal((await x.client().login('gamma.g', g.password)).status, 401); assert.equal((await x.client().login('gamma.g', 'new-pass-22')).status, 200);
  assert.ok(!(await x.admin.get(`${x.A}/activity`)).text.includes('pass-'), 'passwords never reach the audit log');
});

run('no price may move more than 20% in a day, typed or imported', 1, {}, async (x) => {
  const G = x.sym.GOLD, put = (cells, reason) => x.admin.put(`${x.A}/prices`, { reason, prices: cells.map(([day, price]) => ({ assetId: G.id, day, price })) });
  const px = async () => (await x.state()).assets.find((a) => a.id === G.id).prices;
  const before = await px();
  for (const cell of [[1, '8640.01'], [1, '5759.99'], [7, '20000']]) { const r = await put([cell]); assert.equal(r.status, 400); assert.match(r.data.error, /at most 20% a day/); }
  assert.deepEqual(await px(), before, 'a refused change saves nothing');
  assert.equal((await put([[1, '8640'], [2, '6912']])).status, 200, 'exactly 20% is allowed, up or down');
  const flat = Array.from({ length: 8 }, (_, d) => [d, '100']); assert.equal((await put(flat)).status, 200, 'a whole row can move together');
  const imp = await x.admin.post(`${x.A}/prices/import`, Buffer.from('Symbol,Day 3,Day 4\nBTCM,5790,7000\n')); assert.equal(imp.status, 400); assert.match(imp.data.error, /Row 2: BTCM day 4/);
  await x.admin.post(`${x.A}/start`); assert.equal((await put([[4, '121']], 'Correction')).status, 400); assert.equal((await put([[4, '120']], 'Correction')).status, 200);
});

run('extra news reaches one team only, after the release and before final orders lock', 3, {}, async (x) => {
  const [a, b] = x.teams, st = await x.state(), id = st.teams[0].id, news = async () => (await x.admin.get(`${x.A}/news`)).data;
  const send = (count, day = 1, teamId = id, by = x.admin) => by.post(`${x.A}/news/extra`, { teamId, day, count });
  await x.admin.post(`${x.A}/start`); assert.equal((await send(1)).status, 409, 'before the release');
  await x.to('INITIAL_ORDERS'); const before = await x.view(b), mine = (await x.view(a)).news.map((n) => n.id);
  assert.equal((await send(1, 1, id, a)).status, 403); for (const n of [0, -1, 1.5, '2', 7]) assert.equal((await send(n)).status, 400, `count ${n}`); assert.equal((await send(1, 1, 99999)).status, 404); assert.equal((await send(1, 2)).status, 409);
  assert.equal((await x.view(a)).news.length, 4, 'refusals change nothing');
  assert.equal((await send(2)).status, 200); const today = new Set((await news()).cards.filter((n) => n.day === 1).map((n) => n.id));
  const v = await x.view(a); assert.equal(v.news.length, 6); assert.equal(new Set(v.news.map((n) => n.id)).size, 6, 'no repeats'); assert.ok(v.news.every((n) => today.has(n.id)), 'only today’s cards'); assert.deepEqual(v.news.map((n) => n.extra), [false, false, false, false, true, true]); assert.deepEqual(v.news.slice(0, 4).map((n) => n.id), mine);
  const other = await x.view(b); assert.deepEqual(other.news, before.news); assert.ok(!JSON.stringify(other).includes('"extra":true'), 'other teams get no hint');
  assert.ok((await x.admin.get(`${x.A}/activity`)).data.audit.some((e) => e.type === 'extra_news_sent' && e.detail.cards.length === 2));
  const many = (teams) => x.admin.post(`${x.A}/news/extra`, { day: 1, teams }), third = st.teams[2].id, size = async (t) => (await x.view(t)).news.length;
  assert.equal((await many([{ teamId: third, count: 1 }, { teamId: id, count: 9 }])).status, 400); assert.equal(await size(x.teams[2]), 4, 'one wrong line sends nothing'); assert.equal((await many([])).status, 400);
  assert.equal((await many([{ teamId: third, count: 1 }, { teamId: st.teams[1].id, count: 2 }])).data.sent, 3); assert.deepEqual([await size(x.teams[2]), await size(b)], [5, 6]);
  await x.to('FINAL_EDIT'); assert.equal((await send(4)).status, 200); assert.equal((await send(1)).status, 400, 'nothing left to give'); await x.to('ORDER_LOCK'); assert.equal((await send(1)).status, 409);
  await x.to('INITIAL_ORDERS', 2); assert.equal((await x.view(a)).news.filter((n) => n.day === 2).length, 4, 'the next day is back to normal');
});
