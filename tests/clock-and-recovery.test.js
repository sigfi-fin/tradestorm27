import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { arena, boot } from './helpers.js';
import { restore } from '../server/restore.js';

const run = (name, n, config, fn) => test(name, async () => { const x = await arena(n, config); try { await fn(x); } finally { await x.stop(); } });

run('pause freezes the clock; timers survive refresh; automatic mode advances', 2, { autoAdvance: true }, async (x) => {
  await x.admin.post(`${x.A}/start`);
  let v = await x.view(x.teams[0]); const ends = v.competition.endsAt;
  x.clock.add(10); assert.equal((await x.view(x.teams[0])).competition.endsAt, ends);
  await x.admin.post(`${x.A}/pause`); x.clock.add(5000); await x.tick();
  v = await x.view(x.teams[0]); assert.equal(v.competition.status, 'paused'); assert.equal(v.competition.remainingMs, 20000); assert.equal(v.competition.phase, 'DAY_BEGIN');
  await x.admin.post(`${x.A}/resume`); x.clock.add(19); await x.tick(); assert.equal((await x.view(x.teams[0])).competition.phase, 'DAY_BEGIN');
  x.clock.add(1); await x.tick(); v = await x.view(x.teams[0]);
  assert.equal(v.competition.phase, 'INITIAL_ORDERS', 'the zero-second news step passes straight through'); assert.equal(v.news.length, 4);
  await x.admin.post(`${x.A}/pause`); assert.equal((await x.submit(x.teams[0], 1, 'initial', { RELI: { buy: 1 } })).status, 409); await x.admin.post(`${x.A}/resume`);
  await x.admin.post(`${x.A}/time`, { seconds: 60 }); x.clock.add(310); await x.tick(); assert.equal((await x.view(x.teams[0])).competition.phase, 'INITIAL_ORDERS');
  x.clock.add(51); assert.equal((await x.submit(x.teams[0], 1, 'initial', { RELI: { buy: 1 } })).status, 409, 'late by the server clock even before the tick');
});

run('an outage pauses the clock instead of skipping phases', 1, { autoAdvance: true }, async (x) => {
  await x.admin.post(`${x.A}/start`); x.clock.add(6); await x.tick(); x.clock.add(3600);
  const c = (await x.state()).competition; assert.equal(c.status, 'paused'); assert.equal(c.phase, 'DAY_BEGIN'); assert.equal(c.remainingMs, 24000);
});

run('drafts, orders and portfolio survive a server restart', 1, {}, async (x) => {
  const [a] = x.teams; await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS');
  await x.submit(a, 1, 'initial', { RELI: { buy: 3 } }); await a.put('/api/team/draft', { day: 1, stage: 'initial', orders: x.O({ RELI: { buy: 9 } }) });
  await x.restart();
  const v = await x.view(a); assert.deepEqual(v.orders.initial.draft.orders, x.O({ RELI: { buy: 9 } })); assert.deepEqual(v.orders.initial.submitted.orders, x.O({ RELI: { buy: 3 } }));
});

run('live updates: versions change only for those affected, and a reconnecting browser catches up', 2, {}, async (x) => {
  const [a, b] = x.teams, pulse = async (t, q = '') => (await t.get(`/api/pulse${q}`)).data;
  await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS');
  const a0 = await pulse(a), b0 = await pulse(b), o0 = await pulse(x.admin, `?c=${x.id}`);
  assert.deepEqual(Object.keys(a0).sort(), ['endsAt', 'remainingMs', 'serverNow', 'status', 'version']); assert.equal(a0.version, (await x.view(a)).version);
  assert.equal(o0.online.length, 2);
  await a.put('/api/team/draft', { day: 1, stage: 'initial', orders: x.O({ RELI: { buy: 1 } }) });
  assert.notEqual((await pulse(a)).version, a0.version, 'a teammate on another laptop sees the draft'); assert.equal((await pulse(b)).version, b0.version);
  await x.submit(a, 1, 'initial', { RELI: { buy: 1 } });
  assert.equal((await pulse(b)).version, b0.version, 'a rival’s submission leaves no trace'); assert.notEqual((await pulse(x.admin, `?c=${x.id}`)).version, o0.version);
  await x.next(); assert.notEqual((await pulse(b)).version, b0.version);
});

run('many browsers hitting zero together advance the clock exactly once', 15, { autoAdvance: true, unconfirmedPolicy: 'intent' }, async (x) => {
  await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS');
  await Promise.all(x.teams.map((t) => x.submit(t, 1, 'initial', { RELI: { buy: 1 } })));
  for (let i = 0; i < 6; i++) { const c = (await x.state()).competition; while (x.clock.t + 60000 < c.endsAt) { x.clock.add(60); await x.tick(); } x.clock.t = c.endsAt + 1; await Promise.all(x.teams.flatMap((t) => [t.get('/api/pulse'), t.get('/api/team/state')])); }
  const c = (await x.state()).competition; assert.equal(`${c.day} ${c.phase}`, '2 DAY_BEGIN');
  assert.equal((await x.db.get('SELECT COUNT(*) n FROM executions')).n, 1); assert.equal((await x.db.get('SELECT COUNT(*) n FROM trades')).n, 15);
});

run('a backup restores into an empty database', 2, {}, async (x) => {
  await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS'); await x.submit(x.teams[0], 1, 'initial', { GOLD: { short: 5 } }); await x.to('MARKET_CLOSE');
  const res = await fetch(`${x.base}/api/admin/backup`, { headers: { cookie: x.admin.cookie() } }), dump = JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())));
  const y = await boot({ empty: true });
  try {
    await restore(y.db, dump); await y.admin.login('sigfi', 'organiser-pass');
    const s = (await y.admin.get(`${x.A}/state`)).data, o = await x.state(); assert.deepEqual(s.teams.map((t) => t.portfolio), o.teams.map((t) => t.portfolio));
    assert.equal((await y.admin.post('/api/admin/competitions', { name: 'After', mode: 'sandbox' })).status, 200, 'new records continue after the restored ids');
    await assert.rejects(restore(y.db, dump), /not empty/);
  } finally { await y.stop(); }
});

