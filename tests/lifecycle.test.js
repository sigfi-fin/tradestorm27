import test from 'node:test';
import assert from 'node:assert/strict';
import { arena } from './helpers.js';
import { readTable } from '../server/files.js';
import { quantityLimits } from '../shared/calc.js';

const run = (name, n, config, fn) => test(name, async () => { const x = await arena(n, config); try { await fn(x); } finally { await x.stop(); } });

run('complete seven-day competition with 15 teams reconciles to the paisa', 15, {}, async (x) => {
  let s = 11; const rnd = (n) => (s = (s * 48271) % 2147483647) % n; const syms = Object.keys(x.sym); let accepted = 0, finals = 0;
  await x.admin.post(`${x.A}/start`);
  for (let day = 1; day <= 7; day++) {
    for (const [phase, stage] of [['INITIAL_ORDERS', 'initial'], ['FINAL_EDIT', 'final']]) {
      await x.to(phase, day);
      await Promise.all(x.teams.map(async (t, i) => {
        if (stage === 'final' && i % 5 === 0) return; // some teams never confirm
        const view = await x.view(t), pos = view.account.positions, o = {};
        if (stage === 'final') { // stay inside the 50% limit
          for (const [a, q] of Object.entries(view.orders.initial.locked.orders)) o[a] = Object.fromEntries(Object.entries(q).map(([sd, n]) => { const l = quantityLimits(n, 50); return [sd, l.min + rnd(l.max - l.min + 1)]; }));
          const r = await t.post('/api/team/submit', { day, stage, orders: o }); assert.ok(r.status === 200 || /Insufficient|cannot sell/.test(r.data.error), r.text); finals += r.status === 200; return;
        }
        for (let k = 0; k < 3; k++) {
          const y = syms[rnd(12)], p = pos[x.sym[y].id], q = 1 + rnd(Math.ceil(25_000_000 / x.sym[y].prices[day - 1]));
          o[y] = p?.long ? (rnd(2) ? { sell: 1 + rnd(p.long) } : { buy: q }) : p?.short ? (rnd(2) ? { cover: 1 + rnd(p.short) } : { short: q }) : rnd(3) ? { buy: q } : { short: q };
        }
        const r = await x.submit(t, day, stage, o); assert.ok([200, 422].includes(r.status), r.text); accepted += r.status === 200;
      }));
    }
    await x.to('MARKET_CLOSE', day);
  }
  await x.next(); const f = await x.state(); assert.equal(f.competition.status, 'finished'); assert.ok(accepted > 60); assert.ok(finals > 60);
  assert.equal((await x.next()).status, 409);
  // Rebuild every portfolio independently from the trade ledger.
  const act = (await x.admin.get(`${x.A}/activity`)).data, close = Object.fromEntries(f.assets.map((a) => [a.id, a.prices[7]]));
  for (const t of f.teams) {
    let cash = 100_000_000; const units = {};
    for (const tr of act.trades.filter((z) => z.teamId === t.id)) { const sg = ['buy', 'cover'].includes(tr.side) ? 1 : -1; cash -= sg * tr.value; units[tr.assetId] = (units[tr.assetId] ?? 0) + sg * tr.qty; assert.equal(tr.price, f.assets.find((a) => a.id === tr.assetId).prices[tr.source === 'order' ? tr.day - 1 : tr.day]); }
    const value = cash + Object.entries(units).reduce((q, [a, n]) => q + n * close[a], 0);
    assert.equal(t.portfolio.equity, value); assert.equal(t.portfolio.equity, 100_000_000 + t.portfolio.realised + t.portfolio.unrealised); assert.equal(t.portfolio.breached, false);
    const cls = Object.values(t.portfolio.exposure.classes); assert.equal(cls.reduce((q, c) => q + c.gross, 0), t.portfolio.gross); assert.equal(cls.reduce((q, c) => q + c.net, 0), t.portfolio.net);
  }
  assert.equal((await x.db.get(`SELECT COUNT(*) n FROM margin_events WHERE type = 'orders_rejected'`)).n, 0);
  assert.equal((await x.admin.get(`${x.A}/snapshots`)).data.length, 15 * 8);
  assert.deepEqual(f.leaderboard.map((r) => r.equity), f.leaderboard.map((r) => r.equity).sort((a, b) => b - a));
  const ex = await fetch(`${x.base}${x.A}/export`, { headers: { cookie: x.admin.cookie() } }); assert.equal(ex.status, 200); const buf = Buffer.from(await ex.arrayBuffer()); assert.equal((await readTable(buf)).length, 15);
  for (const n of ['Teams', 'Assets', 'Price matrix', 'News', 'News allocations', 'Initial intentions', 'Final orders', 'Order changes', 'Intended vs executed', 'Executed trades', 'Daily holdings', 'Class allocations', 'Daily portfolios', 'Rankings', 'Margin events', 'Admin log']) assert.ok((await x.admin.get(`${x.A}/export?sheet=${encodeURIComponent(n)}`)).text.split('\n').length > 1, n);
});
