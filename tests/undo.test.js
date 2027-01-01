import test from 'node:test';
import assert from 'node:assert/strict';
import { arena } from './helpers.js';

const ok = (r) => { assert.equal(r.status, 200, r.text); return r.data; };
const run = (name, n, config, fn) => test(name, async () => { const x = await arena(n, { manualResults: true, unconfirmedPolicy: 'intent', ...config }); try { await fn(Object.assign(x, kit(x))); } finally { await x.stop(); } });
function kit(x) {
  const post = (u, b) => x.admin.post(x.A + u, b), full = async () => (await x.admin.get(`${x.A}/state`)).data, back = async () => { const { undo } = await full(); return post('/undo', { id: undo?.id ?? 0 }); };
  const settle = async () => { const p = (await x.admin.get(`${x.A}/settlement`)).data; return post('/settle', { day: p.day, fingerprint: p.fingerprint }); };
  /** Everything that counts, for comparing before and after. Clock times, sign-ins and the audit log are left out. */
  const book = async () => {
    const q = (sql) => x.db.all(sql, x.id), c = await x.db.get('SELECT * FROM competitions WHERE id = ?', x.id);
    const out = { c: ['name', 'config', 'day', 'phase', 'closed_day', 'released_day', 'locked_day', 'unlocked_day', 'prices_locked'].map((k) => c[k]), setup: c.status === 'setup', finished: c.status === 'finished' };
    for (const t of ['classes', 'assets', 'news', 'trades', 'adjustments', 'capital_trades', 'margin_events', 'capital_grants', 'executions', 'news_releases']) out[t] = (await q(`SELECT * FROM ${t} WHERE comp_id = ?`)).map((r) => JSON.stringify(r)).sort();
    for (const t of ['order_snapshots', 'round_results', 'snapshots']) out[t] = (await q(`SELECT * FROM ${t} WHERE comp_id = ?`)).map(({ at, ...r }) => JSON.stringify(r)).sort();
    out.teams = await q('SELECT id, name, username, pw, active, cash, realised, dues FROM teams WHERE comp_id = ? ORDER BY id'); out.positions = (await q('SELECT p.* FROM positions p JOIN teams t ON t.id = p.team_id WHERE t.comp_id = ?')).map((r) => JSON.stringify(r)).sort();
    out.prices = await q('SELECT p.* FROM prices p JOIN assets a ON a.id = p.asset_id WHERE a.comp_id = ? ORDER BY 1, 2'); return out;
  };
  return { post, full, back, settle, book };
}

run('initial orders reopen for a team that had not submitted', 2, {}, async (x) => {
  const [a, b] = x.teams, [A] = Object.keys(x.sym); ok(await x.post('/start')); await x.to('INITIAL_ORDERS', 1); ok(await x.submit(a, 1, 'initial', { [A]: { buy: 10 } }));
  await x.to('INTENT_LOCKED', 1); assert.equal((await x.submit(b, 1, 'initial', { [A]: { buy: 5 } })).status, 409);
  const { undo } = await x.full(); assert.equal(undo.label, 'Day 1: Close initial orders'); assert.match(undo.notes.join(' '), /pauses/);
  assert.equal((await a.post(`${x.A}/undo`, { id: undo.id })).status, 403); assert.ok(!JSON.stringify(await x.view(a)).includes('Close initial orders'), 'teams are not told');
  ok(await x.back()); let c = (await x.full()).competition; assert.equal(c.phase, 'INITIAL_ORDERS'); assert.equal(c.status, 'paused'); assert.ok(c.remainingMs >= 60_000);
  assert.equal((await x.post('/undo', { id: undo.id })).status, 409, 'a second click takes nothing else back'); ok(await x.post('/resume'));
  ok(await x.submit(b, 1, 'initial', { [A]: { buy: 5 } })); await x.to('OBSERVATION', 1); const d = (await x.view(a)).disclosures; assert.deepEqual(d.map((r) => r.orders[x.sym[A].id]?.buy), [10, 5], 'the first team’s orders were kept');
  // From final editing all the way back: confirmed final orders no longer fit and are cleared.
  await x.to('FINAL_EDIT', 1); ok(await x.submit(a, 1, 'final', { [A]: { buy: 12 } })); for (let i = 0; i < 3; i++) ok(await x.back()); assert.equal((await x.full()).competition.phase, 'INITIAL_ORDERS'); assert.equal((await x.view(a)).orders.final.submitted, null); assert.equal((await x.view(a)).orders.initial.submitted.orders[x.sym[A].id].buy, 10);
});

run('every step of a whole competition can be taken back, and replayed to the same result, in live mode', 3, { autoAdvance: false }, async (x) => {
  await x.db.run(`UPDATE competitions SET mode = 'live' WHERE id = ?`, x.id); await x.admin.patch(`${x.A}/config`, { config: { days: 2 } });
  await x.admin.patch(`${x.A}/rounds/1`, { mechanic: 'multiplier', factor: 2, maxPicks: 1, theme: 'Double Down' }); await x.admin.patch(`${x.A}/rounds/2`, { mechanic: 'capital', theme: 'Extra Capital' });
  const S = Object.keys(x.sym), ids = (await x.full()).teams.map((t) => t.id), seen = new Map(), log = [];
  const act = async () => { // one step forward, whatever the clock needs next
    const { competition: c } = await x.full();
    if (c.status === 'setup') return x.post('/start'); if (c.status === 'paused') ok(await x.post('/resume'));
    if (c.phase === 'DAY_BEGIN' && c.day === 2) ok(await x.admin.put(`${x.A}/capital`, { day: 2, grants: [{ teamId: ids[0], amount: 10_000_000 }] }));
    if (c.phase === 'INITIAL_ORDERS') for (const [i, t] of x.teams.entries()) ok(await x.submit(t, c.day, 'initial', { [S[i]]: i === 2 ? { short: 20 } : { buy: 20 } }));
    if (c.phase === 'FINAL_EDIT') for (const [i, t] of x.teams.entries()) ok(await t.post('/api/team/submit', { day: c.day, stage: 'final', orders: x.O({ [S[i]]: i === 2 ? { short: 20 } : { buy: 25 } }), special: c.day === 1 ? { picks: [x.sym[S[i]].id] } : i ? {} : { fund: x.O({ [S[5]]: { buy: 1 } }) } }));
    if (c.phase === 'MARKET_OPEN') return x.settle(); if (c.phase === 'MARKET_CLOSE' && c.releasedDay < c.day) return x.post('/release', { day: c.day });
    return x.next();
  };
  const strip = (b) => ({ ...b, trades: b.trades.map((t) => { const { id, at, ...r } = JSON.parse(t); return JSON.stringify(r); }).sort(), adjustments: b.adjustments.map((t) => { const { id, at, ...r } = JSON.parse(t); return JSON.stringify(r); }).sort(), capital_trades: b.capital_trades.map((t) => { const { id, at, ...r } = JSON.parse(t); return JSON.stringify(r); }).sort(), margin_events: b.margin_events.length, executions: b.executions.length, news_releases: b.news_releases.length });
  for (let i = 0; i < 60 && (await x.full()).competition.status !== 'finished'; i++) { seen.set(i, await x.book()); log.push(i); const first = ok(await act()); void first; const done = strip(await x.book());
    const clock = (await x.full()).undo; ok(await x.back()); if (clock.label.startsWith('Day 2: Release news')) { /* the grant before it is its own step */ }
    const was = seen.get(i), now = await x.book(); if (!(was.c[2] === 2 && was.c[3] === 'DAY_BEGIN')) assert.deepEqual(now, was, clock.label); ok(await act()); assert.deepEqual(strip(await x.book()), done, `again: ${clock.label}`); }
  assert.equal((await x.full()).competition.status, 'finished'); assert.ok(log.length > 15);
  await assert.rejects(x.db.run('DELETE FROM trades WHERE comp_id = ?', x.id), /live records cannot be deleted/, 'nothing else may delete live records');
  for (let i = 0; i < 60; i++) { const { undo, competition: c } = await x.full(); if (c.status === 'setup') break; assert.ok(undo); ok(await x.back()); } const end = await x.book(); assert.ok(end.setup); assert.equal(end.trades.length + end.snapshots.length + end.executions.length + end.positions.length, 0); assert.ok(end.teams.every((t) => t.cash === 0));
});

run('settings, teams, prices and news go back too, and the projector forgets an undone settlement', 2, {}, async (x) => {
  const same = async (fn) => { const was = await x.book(); await fn(); assert.notDeepEqual(await x.book(), was); ok(await x.back()); assert.deepEqual(await x.book(), was); }, st = await x.full(), a = st.assets[0], t = st.teams[0];
  await same(() => x.admin.patch(`${x.A}/config`, { config: { initialCapital: 5_000_000 } })); await same(() => x.admin.del(`${x.A}/teams/${t.id}`)); assert.equal((await x.client().login(x.teams[0].username, x.teams[0].password)).status, 200, 'its old sign-in works again');
  await same(() => x.admin.post(`${x.A}/teams/import`, Buffer.from('Team Name,Userid,Password\nNew,n1@example.com,123456789'))); await same(() => x.post(`/teams/${t.id}/password`)); await same(() => x.admin.patch(`${x.A}/teams/${t.id}`, { name: 'Other' }));
  await same(() => x.admin.del(`${x.A}/assets/${a.id}`)); await same(() => x.admin.post(`${x.A}/prices/import`, Buffer.from('Symbol,Name,Asset Class,Day 0\nNEWA,N,REITs,10'))); await same(() => x.admin.post(`${x.A}/news/import`, Buffer.from(`Day,Headline,Content,Asset,Asset Class\n1,H,C,,`)));
  const before = (await x.full()).undo?.id; ok(await x.admin.patch(`${x.A}/config`, { config: {} })); assert.equal((await x.full()).undo?.id, before, 'an action that changes nothing leaves nothing to take back');
  ok(await x.teams[0].login(x.teams[0].username, x.teams[0].password)); ok(await x.post('/start')); await x.to('NEWS_RELEASE', 1); const cards = (await x.view(x.teams[0])).news.map((n) => n.id); ok(await x.post('/news/extra', { day: 1, teams: [{ teamId: t.id, count: 2 }] })); assert.equal((await x.view(x.teams[0])).news.length, 6); ok(await x.back()); assert.equal((await x.view(x.teams[0])).news.length, 4);
  ok(await x.back()); assert.equal((await x.view(x.teams[0])).news.length, 0); ok(await x.post('/resume')); await x.to('NEWS_RELEASE', 1); assert.deepEqual((await x.view(x.teams[0])).news.map((n) => n.id), cards, 'the same cards');
  await x.to('MARKET_OPEN', 1); ok(await x.settle()); ok(await x.post('/projector', { op: 'day', day: 1 })); ok(await x.post('/projector', { op: 'reveal', card: 'market' })); await same(() => x.post(`/teams/${t.id}/cash`, { amount: 5000, reason: 'a test' }));
  ok(await x.post('/projector', { op: 'freeze', on: true })); ok(await x.back()); const { key } = (await x.admin.get(`${x.A}/pulse`)).data, f = (await x.client().call('GET', '/api/projector', undefined, { 'X-Projector': key })).data; assert.equal(f.mode, 'waiting'); assert.equal(f.cards, undefined);
});
