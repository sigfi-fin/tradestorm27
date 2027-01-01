import test from 'node:test';
import assert from 'node:assert/strict';
import { arena } from './helpers.js';

const ok = (r) => { assert.equal(r.status, 200, r.text); return r.data; };
const run = (name, n, fn) => test(name, async () => {
  const x = await arena(n, { manualResults: true, unconfirmedPolicy: 'intent' }), post = (u, b) => x.admin.post(x.A + u, b);
  const settle = async () => { const p = ok(await x.admin.get(`${x.A}/settlement`)); return ok(await post('/settle', { day: p.day, fingerprint: p.fingerprint })); };
  /** Trades one round, each team with its own orders, and settles it. */
  const round = async (day, orders) => { await x.to('INITIAL_ORDERS', day); for (const [i, o] of orders.entries()) if (o) ok(await x.submit(x.teams[i], day, 'initial', o)); await x.to('MARKET_OPEN', day); await settle(); };
  const attack = (i, day, target) => x.teams[i].post('/api/team/attack', { day, targetId: target }), back = async () => ok(await post('/undo', { id: (await x.state()).undo.id }));
  try { ok(await post('/start')); await fn(Object.assign(x, { post, settle, round, attack, back, ids: (await x.state()).teams.map((t) => t.id) })); } finally { await x.stop(); }
});
const today = async (x, i) => (await x.view(x.teams[i])).news.filter((n) => n.day === 2).length;

run('the best three results attack, and a team attacked once or three times gets one card in the next round', 6, async (x) => {
  // Everyone loses or stays level, by different amounts: the smallest losses still attack.
  const st = await x.state(), a = st.assets.reduce((p, q) => (q.prices[1] / q.prices[0] < p.prices[1] / p.prices[0] ? q : p)); assert.ok(a.prices[1] < a.prices[0]);
  await x.to('INITIAL_ORDERS', 1); assert.equal((await x.view(x.teams[0])).news.length, 4);
  await x.round(1, [10, 20, 30, 40, 50, 60].map((n) => ({ [a.symbol]: { buy: n } }))); const [A, B, C, D, E] = x.ids;
  let s = await x.state(); assert.deepEqual(s.attacks.rows.map((r) => r.teamId), [A, B, C]); assert.ok(s.attacks.rows.every((r) => r.total < 0)); assert.equal(s.attacks.open, false);
  assert.equal((await x.view(x.teams[0])).attack.choose, null, 'nothing before the release'); assert.equal((await x.attack(0, 1, D)).status, 409);
  ok(await x.post('/release', { day: 1 })); const v = (await x.view(x.teams[0])).attack; assert.equal(v.choose.place, 1); assert.deepEqual(v.choose.teams.map((t) => t.id), x.ids.slice(1));
  assert.equal((await x.view(x.teams[3])).attack.choose, null); assert.equal((await x.attack(3, 1, A)).status, 403); assert.equal((await x.attack(0, 1, A)).status, 400, 'not itself'); assert.equal((await x.attack(0, 1, 9999)).status, 400); assert.equal((await x.attack(0, 2, D)).status, 409);
  ok(await x.attack(0, 1, D)); ok(await x.attack(0, 1, D)); assert.equal((await x.attack(0, 1, E)).status, 409, 'one choice'); ok(await x.attack(1, 1, D)); assert.equal((await x.view(x.teams[0])).attack.choose.target, 'Team 4');
  assert.deepEqual((await x.view(x.teams[3])).attack, { choose: null, by: [] }, 'the target learns it with the news');
  ok(await x.next()); ok(await x.attack(2, 1, D)); // still possible while the next day is being announced
  ok(await x.post('/attacks', { day: 1, teamId: C, targetId: A })); ok(await x.post('/attacks', { day: 1, teamId: C, targetId: null })); ok(await x.attack(2, 1, B)); // organisers can clear a choice; the best three may attack each other
  await x.to('INITIAL_ORDERS', 2); assert.equal((await x.attack(2, 1, E)).status, 409); assert.equal((await x.post('/attacks', { day: 1, teamId: C, targetId: E })).status, 409);
  assert.deepEqual(await Promise.all([0, 1, 2, 3, 4, 5].map((i) => today(x, i))), [4, 1, 4, 1, 4, 4]); const hit = await x.view(x.teams[3]); assert.deepEqual(hit.attack.by, ['Team 1', 'Team 2']);
  assert.equal(hit.news.filter((n) => n.day === 1).length, 4); const all = (await x.admin.get(`${x.A}/news`)).data.allocations.filter((n) => n.day === 2 && n.teamId === D); assert.equal(all.length, 1);
  ok(await x.post('/news/extra', { day: 2, teamId: D, count: 2 })); assert.equal(await today(x, 3), 3, 'organisers can still give extra cards');
  // Projector: one attacker at a time, the winner last.
  const act = (b) => x.post('/projector', b), { key } = ok(await x.admin.get(`${x.A}/pulse`)), frame = async () => (await x.client().call('GET', '/api/projector', undefined, { 'X-Projector': key })).data;
  ok(await act({ op: 'day', day: 1 })); ok(await act({ op: 'reveal', card: 'attackers' })); assert.deepEqual((await frame()).cards[0].rows.map((r) => [r.team, r.target]), [['Team 3', 'Team 2']]);
  ok(await act({ op: 'reveal', card: 'attacked', all: true })); assert.deepEqual((await frame()).cards.find((c) => c.key === 'attacked').rows.map((r) => [r.team, r.by]), [['Team 4', ['Team 1', 'Team 2']], ['Team 2', ['Team 3']]]); ok(await act({ op: 'announce', preset: 'attack' })); assert.equal((await frame()).announce.title, 'ATTACK');
  // The next round is unaffected unless someone attacks again.
  await x.round(2, []); ok(await x.post('/release', { day: 2 })); await x.to('INITIAL_ORDERS', 3); assert.ok((await Promise.all(x.teams.map(x.view))).every((q) => q.news.filter((n) => n.day === 3).length === 4 && !q.attack.by.length));
});

run('going back keeps choices until the settlement itself is taken back; no attacks after the last round', 4, async (x) => {
  await x.admin.patch(`${x.A}/rounds/2`, { mechanic: 'standard', theme: 'Normal Market' }); const S = Object.keys(x.sym); await x.round(1, S.slice(0, 4).map((s) => ({ [s]: { buy: 9 } }))); ok(await x.post('/release', { day: 1 }));
  const r = (await x.state()).attacks.rows, i = x.ids.indexOf(r[0].teamId), target = x.ids.find((t) => t !== r[0].teamId); ok(await x.attack(i, 1, target)); const cards = async () => (await x.view(x.teams[x.ids.indexOf(target)])).news.filter((n) => n.day === 2).map((n) => n.id);
  await x.to('NEWS_RELEASE', 2); const one = await cards(); assert.equal(one.length, 1); await x.back(); assert.equal((await cards()).length, 0); ok(await x.post('/attacks', { day: 1, teamId: r[0].teamId, targetId: null })); ok(await x.post('/resume')); await x.to('NEWS_RELEASE', 2); const four = await cards(); assert.equal(four.length, 4, 'the full hand returns once the attack is cleared'); assert.equal(four[0], one[0]);
  await x.back(); ok(await x.post('/attacks', { day: 1, teamId: r[0].teamId, targetId: target })); for (;;) { const { undo } = await x.state(); await x.back(); if (/Close market/.test(undo.label)) { assert.match(undo.notes.join(' '), /attacks/); break; } }
  assert.equal(Number((await x.db.get('SELECT COUNT(*) AS n FROM attacks')).n), 0); ok(await x.post('/resume')); await x.settle(); assert.equal((await x.state()).attacks.rows[0].target, null);
  const c = { ...JSON.parse((await x.db.get('SELECT config FROM competitions WHERE id = ?', x.id)).config), days: 1 }; await x.db.run('UPDATE competitions SET config = ? WHERE id = ?', JSON.stringify(c), x.id); assert.equal((await x.state()).attacks, null);
  ok(await x.post('/reset')); await x.db.run('UPDATE ts_meta SET version = 3'); await x.restart(); assert.equal((await x.admin.get(`${x.A}/state`)).status, 200);
});
