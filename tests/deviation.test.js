import test from 'node:test';
import assert from 'node:assert/strict';
import { arena } from './helpers.js';
import { compareOrders, intentTrail, quantityLimits } from '../shared/calc.js';

const run = (name, n, config, fn) => test(name, async () => { const x = await arena(n, config); try { await fn(x); } finally { await x.stop(); } });
const RULES = { deviationPct: 50, allowNewOrders: false, allowCancel: false, allowReversal: false };
const AS = { 1: { symbol: 'AAA', active: true, shortable: true }, 2: { symbol: 'BBB', active: true, shortable: true } };
const cmp = (i, f, r = {}) => compareOrders(i, f, AS, { ...RULES, ...r });

test('limits round inwards to whole units and always include the initial quantity', () => {
  assert.deepEqual(quantityLimits(1000, 50), { min: 500, max: 1500 });
  assert.deepEqual([1, 2, 3, 5].map((q) => Object.values(quantityLimits(q, 50))), [[1, 1], [1, 3], [2, 4], [3, 7]]);
  assert.deepEqual(quantityLimits(1000, 0), { min: 1000, max: 1000 }); assert.deepEqual(quantityLimits(10, 100), { min: 1, max: 20 });
  for (const pct of [0, 12.5, 33.33, 50, 100]) for (let q = 1; q < 400; q++) { const l = quantityLimits(q, pct); assert.ok(l.min >= 1 && l.min <= q && l.max >= q && (l.max - q) * 100 <= q * pct + 1e-9 && (q - l.min) * 100 <= q * pct + 1e-9); }
});

test('every side is held to its own range', () => {
  for (const side of ['buy', 'sell', 'short', 'cover']) {
    for (const [q, ok] of [[499, false], [500, true], [1000, true], [1500, true], [1501, false], [0, false]]) assert.equal(cmp({ 1: { [side]: 1000 } }, q ? { 1: { [side]: q } } : {}).ok, ok, `${side} ${q}`);
  }
  assert.equal(cmp({ 1: { buy: 100 }, 2: { buy: 100 } }, { 1: { buy: 150 }, 2: { buy: 49 } }).errors.length, 1);
  assert.equal(cmp({ 1: { sell: 100, short: 40 } }, { 1: { sell: 140 } }).ok, false, 'one side cannot absorb another');
  assert.equal(cmp({ 1: { sell: 100 } }, { 1: { sell: 100, short: 10 } }).ok, false, 'a new order type is a new order');
});

test('new orders, cancellation and reversal follow their settings', () => {
  assert.equal(cmp({}, { 1: { buy: 1 } }).ok, false); assert.equal(cmp({}, { 1: { buy: 1 } }, { allowNewOrders: true }).ok, true);
  assert.equal(cmp({ 1: { buy: 10 } }, {}, { allowCancel: true }).ok, true); assert.equal(cmp({ 1: { buy: 10 } }, { 1: { buy: 4 } }, { allowCancel: true }).ok, false, 'a partial cut still obeys the range');
  const flip = [{ 1: { buy: 100 } }, { 1: { short: 100 } }];
  assert.equal(cmp(...flip).ok, false); assert.equal(cmp(...flip, { allowNewOrders: true, allowCancel: true }).ok, false, 'reversal has its own setting');
  assert.equal(cmp(...flip, { allowReversal: true }).ok, true); assert.equal(cmp({ 1: { buy: 100 } }, { 1: { short: 151 } }, { allowReversal: true }).ok, false);
  const gone = { 1: { symbol: 'AAA', active: false, shortable: true } };
  assert.equal(compareOrders({ 1: { buy: 100 } }, {}, gone, RULES).ok, true, 'a withdrawn asset can be dropped');
});

run('the server holds final orders to the frozen initial ones, whatever is sent', 3, { extraAssets: 0 }, async (x) => {
  const [a, b, c] = x.teams, R = x.sym.RELI.id, G = x.sym.GOLD.id, fin = (o, t = a) => x.submit(t, 1, 'final', o);
  await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS');
  await x.submit(a, 1, 'initial', { RELI: { buy: 100 }, GOLD: { short: 10 } }); await x.submit(b, 1, 'initial', { RELI: { buy: 100 } });
  await x.to('INTENT_LOCKED'); assert.equal((await x.submit(a, 1, 'initial', { RELI: { buy: 300 } })).status, 409);
  await assert.rejects(x.db.run(`UPDATE order_snapshots SET orders = '{}'`), /immutable/);
  await x.to('FINAL_EDIT');
  const G10 = { GOLD: { short: 10 } };
  for (const [o, why] of [
    [{ RELI: { buy: 49 }, ...G10 }, /50 to 150/], [{ RELI: { buy: 151 }, ...G10 }, /50 to 150/], [{ RELI: { buy: 100 } }, /cannot cancel your short/], [{}, /cannot cancel/],
    [{ RELI: { short: 100 }, ...G10 }, /cannot/], [{ RELI: { buy: 100 }, ...G10, BTCM: { buy: 1 } }, /BTCM: a buy was not in your Order Book/],
  ]) { const r = await fin(o); assert.equal(r.status, 422, JSON.stringify(o)); assert.match(r.data.errors.join(' '), why); }
  // Repeated submissions are each measured from the original 100, so they cannot creep.
  assert.equal((await fin({ RELI: { buy: 150 }, ...G10 })).status, 200);
  assert.equal((await fin({ RELI: { buy: 225 }, ...G10 })).status, 422);
  assert.equal((await fin({ RELI: { buy: 60 }, ...G10 })).status, 200); assert.equal((await fin({ RELI: { buy: 40 }, ...G10 })).status, 422);
  // Splitting one order across several keys, and leaning on a draft, both fail.
  const raw = (orders) => a.post('/api/team/submit', { day: 1, stage: 'final', orders });
  assert.notEqual((await raw({ [R]: { buy: 100 }, [`0${R}`]: { buy: 100 }, [G]: { short: 10 } })).status, 200);
  assert.equal((await raw([{ [R]: { buy: 100 } }, { [R]: { buy: 100 } }])).status, 400);
  await b.put('/api/team/draft', { day: 1, stage: 'final', orders: x.O({ RELI: { buy: 9 } }) }); assert.equal((await x.view(b)).orders.initial.locked.orders[R].buy, 100);
  // Being inside the range does not excuse a team from having the money.
  assert.equal((await fin({ RELI: { buy: 150 }, GOLD: { short: 15 } })).status, 200);
  assert.equal((await fin({ RELI: { buy: 1 } }, c)).status, 422, 'no initial orders, no trades');
  await x.to('MARKET_OPEN');
  const [va, vb, vc] = await Promise.all([a, b, c].map(x.view));
  assert.equal(va.account.positions[R].long, 150); assert.equal(va.account.positions[G].short, 15); assert.equal(va.trades.length, 2);
  assert.equal(vb.account.positions[R].long, 100, 'unconfirmed: the initial orders go ahead, not the draft'); assert.equal(vc.trades.length, 0);
  // The organisers' record, and nobody else's.
  const act = (await x.admin.get(`${x.A}/activity`)).data, trail = intentTrail(act.orders, act.trades, Object.fromEntries((await x.state()).assets.map((z) => [z.id, z])), (await x.state()).competition.config);
  assert.deepEqual(trail.map((r) => [r.initial, r.executed, r.status]), [[100, 150, 'within'], [10, 15, 'within'], [100, 100, 'carried'], [undefined, undefined, 'no_intent']]);
  assert.equal((await a.get(`${x.A}/activity`)).status, 403);
  assert.match((await x.admin.get(`${x.A}/export?sheet=${encodeURIComponent('Order Book vs executed')}`)).text, /1,Team 1,RELI,buy,100,50,150,150,150,50,Within limit/);
});

test('extra assets: up to three, each within its own value limit', () => {
  const R = { ...RULES, extraAssets: 3, extraCap: 10_000_000, extraCapTotal: false, extraShort: true }, P = { 1: 250_000, 2: 100_000, 3: 100_000, 4: 100_000, 5: 100_000 };
  const as = Object.fromEntries(Object.keys(P).map((i) => [i, { symbol: `A${i}`, active: true, shortable: true }])), go = (f, r = {}, i = { 1: { buy: 10 } }) => compareOrders(i, { ...i, ...f }, as, { ...R, ...r }, P);
  assert.equal(go({ 2: { buy: 100 }, 3: { short: 100 }, 4: { buy: 100 } }).ok, true, 'exactly 1 lakh in each'); assert.equal(go({ 2: { buy: 101 } }).ok, false); assert.equal(go({ 2: { short: 101 } }).ok, false);
  const four = go({ 2: { buy: 1 }, 3: { buy: 1 }, 4: { buy: 1 }, 5: { buy: 1 } }); assert.equal(four.ok, false); assert.equal(four.errors.length, 1); assert.equal(four.extras, 4);
  assert.equal(go({ 1: { buy: 10, short: 1 } }).ok, false, 'an asset in the Order Book is not an extra'); assert.equal(go({ 2: { buy: 60, sell: 60 } }).ok, false, 'both sides count towards one limit');
  assert.equal(go({ 2: { buy: 60 }, 3: { buy: 60 } }, { extraCapTotal: true }).ok, false); assert.equal(go({ 2: { short: 1 } }, { extraShort: false }).ok, false); assert.equal(go({ 2: { buy: 1 } }, { extraAssets: 0 }).ok, false);
  assert.equal(go({ 2: { buy: 100 } }, {}, {}).ok, true, 'extras do not need an Order Book');
});

run('the server applies the extra asset limits by default', 1, {}, async (x) => {
  const [a] = x.teams, fin = (o) => x.submit(a, 1, 'final', { RELI: { buy: 10 }, ...o }), s = Object.keys(x.sym).filter((k) => k !== 'RELI'), cap = (k) => Math.floor(10_000_000 / x.sym[k].prices[0]);
  await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS'); await x.submit(a, 1, 'initial', { RELI: { buy: 10 } }); await x.to('FINAL_EDIT');
  const [p, q, r, t] = s;
  assert.equal((await fin({ [p]: { buy: cap(p) + 1 } })).status, 422); assert.equal((await fin({ [p]: { short: cap(p) + 1 } })).status, 422);
  assert.equal((await fin({ [p]: { buy: 1 }, [q]: { buy: 1 }, [r]: { buy: 1 }, [t]: { buy: 1 } })).status, 422);
  assert.equal((await fin({ [p]: { buy: 1 }, [q]: { buy: 1 }, [r]: { buy: 1 } })).status, 200);
  assert.equal((await fin({ [p]: { buy: cap(p) }, [t]: { short: cap(t) } })).status, 200, 'a new submission replaces the last, so extras never pile up');
  await x.to('MARKET_OPEN'); const pos = (await x.view(a)).account.positions;
  assert.equal(Object.keys(pos).length, 3); assert.equal(pos[x.sym[p].id].long, cap(p)); assert.equal(pos[x.sym[t].id].short, cap(t));
});

run('cash is still checked when the change is inside the limit', 1, {}, async (x) => {
  const [a] = x.teams; await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS');
  assert.equal((await x.submit(a, 1, 'initial', { RELI: { buy: 300 } })).status, 200); await x.to('FINAL_EDIT');
  const r = await x.submit(a, 1, 'final', { RELI: { buy: 450 } }); assert.equal(r.status, 422); assert.match(r.data.error, /Insufficient cash/);
});

run('organisers set the limits before the start and not after', 1, { deviationPct: 20, allowCancel: true, allowNewOrders: true, allowReversal: true }, async (x) => {
  const [a] = x.teams, set = (config) => x.admin.patch(`${x.A}/config`, { config });
  for (const bad of [{ deviationPct: -1 }, { deviationPct: 101 }, { deviationPct: '50' }, { allowCancel: 'yes' }]) assert.equal((await set(bad)).status, 400);
  await x.admin.post(`${x.A}/start`);
  for (const late of [{ deviationPct: 60 }, { allowCancel: false }, { allowNewOrders: false }, { allowReversal: false }]) assert.equal((await set(late)).status, 409);
  await x.to('INITIAL_ORDERS'); await x.submit(a, 1, 'initial', { RELI: { buy: 100 }, GOLD: { buy: 10 } }); await x.to('FINAL_EDIT');
  assert.equal((await x.submit(a, 1, 'final', { RELI: { buy: 79 } })).status, 422);
  assert.equal((await x.submit(a, 1, 'final', { RELI: { short: 80 }, BTCM: { buy: 5 } })).status, 200);
});

run('the older rule, no trades without confirmation, is one setting away', 1, { unconfirmedPolicy: 'none' }, async (x) => {
  await x.admin.post(`${x.A}/start`); await x.to('INITIAL_ORDERS'); await x.submit(x.teams[0], 1, 'initial', { RELI: { buy: 5 } }); await x.to('MARKET_OPEN');
  assert.equal((await x.view(x.teams[0])).trades.length, 0);
});
