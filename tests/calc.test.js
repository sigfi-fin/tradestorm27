import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateOrders, valuePortfolio, squareOff, exposures, normaliseOrders, applyTrade, isBreached } from '../shared/calc.js';

const R = 100; // paise per rupee
const assets = { 1: { symbol: 'RELI', active: true, shortable: true, classId: 1 }, 2: { symbol: 'GOLD', active: true, shortable: true, classId: 2 }, 3: { symbol: 'CRUD', active: true, shortable: true, classId: 3 } };
const rules = { collateralPct: 120, allowShort: true, maxAssetPct: 0, maxOrderQty: 0 };
const acct = (cash = 1_000_000 * R) => ({ cash, realised: 0, positions: {} });
const px = { 1: 2500 * R, 2: 1000 * R, 3: 500 * R };

test('spec example: 100 held + 50 bought at 2,500 = 150 worth 3,75,000', () => {
  const a = acct(); applyTrade(a, 1, 'buy', 100, px[1]);
  const e = evaluateOrders(a, { 1: { buy: 50 } }, px, assets, rules);
  assert.equal(e.totals.buy, 125_000 * R); assert.equal(e.after.rows[1].long, 150); assert.equal(e.after.rows[1].longValue, 375_000 * R);
});
test('spec example: shorting 1,00,000 needs 1,20,000 of uninvested cash', () => {
  const order = { 2: { short: 100 } };
  assert.equal(evaluateOrders(acct(120_000 * R), order, px, assets, rules).ok, true);
  const e = evaluateOrders(acct(119_999 * R), order, px, assets, rules);
  assert.equal(e.ok, false); assert.equal(e.shortfall, 1 * R); assert.match(e.errors[0], /collateral/i);
});
test('collateral is not deducted from equity and proceeds are not counted twice', () => {
  const v = evaluateOrders(acct(), { 2: { short: 100 } }, px, assets, rules).after;
  assert.equal(v.equity, 1_000_000 * R); assert.equal(v.cash, 1_100_000 * R); assert.equal(v.restricted, 100_000 * R);
  assert.equal(v.collateral, 120_000 * R); assert.equal(v.available, 880_000 * R);
});
test('proceeds and collateral cannot fund purchases', () => {
  assert.equal(evaluateOrders(acct(), { 2: { short: 100 }, 3: { buy: 1760 } }, px, assets, rules).ok, true);
  assert.equal(evaluateOrders(acct(), { 2: { short: 100 }, 3: { buy: 1761 } }, px, assets, rules).ok, false);
});
test('collateral is assessed across all open shorts together', () => {
  const a = acct(200_000 * R); applyTrade(a, 2, 'short', 100, px[2]);
  const e = evaluateOrders(a, { 3: { short: 200 } }, px, assets, rules); // each alone fits, both do not
  assert.equal(e.ok, false); assert.equal(e.shortfall, 40_000 * R);
});
test('short valuation: P&L, partial and full cover', () => {
  const a = acct(); applyTrade(a, 2, 'short', 100, 1000 * R);
  const up = valuePortfolio(a, { ...px, 2: 1100 * R }, 120);
  assert.equal(up.unrealisedShort, -10_000 * R); assert.equal(up.equity, 990_000 * R); assert.equal(up.collateral, 132_000 * R);
  assert.equal(applyTrade(a, 2, 'cover', 40, 900 * R).realised, 4_000 * R);
  assert.equal(applyTrade(a, 2, 'cover', 60, 1100 * R).realised, -6_000 * R);
  assert.equal(a.cash, 998_000 * R); assert.equal(a.realised, -2_000 * R); assert.equal(a.positions[2].shortProceeds, 0);
});
test('selling a holding is distinct from opening a short', () => {
  const a = acct(); applyTrade(a, 1, 'buy', 10, px[1]);
  assert.match(evaluateOrders(a, { 1: { sell: 11 } }, px, assets, rules).errors[0], /own 10/);
  assert.equal(evaluateOrders(a, { 1: { short: 5 } }, px, assets, rules).ok, false);
  const e = evaluateOrders(a, { 1: { sell: 10, short: 5 } }, px, assets, rules);
  assert.equal(e.ok, true); assert.equal(e.after.rows[1].short, 5); assert.equal(e.after.rows[1].long, 0);
});
test('order quantities must be whole, non-negative and well formed', () => {
  for (const q of [-1, 1.5, '5', NaN, Infinity, 1e12]) assert.throws(() => normaliseOrders({ 1: { buy: q } }));
  assert.throws(() => normaliseOrders([])); assert.throws(() => normaliseOrders({ __proto: { buy: 1 } }));
  assert.deepEqual(normaliseOrders({ 1: { buy: 0 }, 2: { sell: 3 } }), { 2: { sell: 3 } });
});
test('square-off restores the margin with the smallest cover', () => {
  const a = acct(230_000 * R); applyTrade(a, 2, 'short', 100, 1000 * R); applyTrade(a, 3, 'buy', 200, 500 * R);
  const p = { ...px, 2: 1200 * R };
  assert.ok(isBreached(valuePortfolio(a, p, 120)));
  const { trades, after } = squareOff(a, p, 120);
  assert.equal(isBreached(after), false); assert.equal(trades.length, 1); assert.equal(trades[0].side, 'cover');
  applyTrade(a, 2, 'cover', trades[0].qty - 1, 1200 * R);
  assert.ok(isBreached(valuePortfolio(a, p, 120)), 'one unit fewer would not have been enough');
});
test('square-off sells longs when covering alone leaves no cash', () => {
  const a = acct(230_000 * R); applyTrade(a, 2, 'short', 100, 1000 * R); applyTrade(a, 3, 'buy', 220, 500 * R);
  const { trades, after } = squareOff(a, { ...px, 2: 2500 * R }, 120);
  assert.deepEqual(trades.map((t) => t.side), ['cover', 'sell']); assert.ok(after.cash >= 0); assert.equal(after.shortValue, 0);
});
test('a breached team may reduce risk but not add to it', () => {
  const a = acct(230_000 * R); applyTrade(a, 2, 'short', 100, 1000 * R); applyTrade(a, 3, 'buy', 200, 500 * R);
  const p = { ...px, 2: 1300 * R };
  assert.equal(evaluateOrders(a, { 2: { cover: 5 } }, p, assets, rules).ok, true);
  assert.equal(evaluateOrders(a, { 3: { buy: 1 } }, p, assets, rules).ok, false);
});
test('exposures: gross, net and commodity roll-up', () => {
  const a = acct(); applyTrade(a, 1, 'buy', 40, px[1]); applyTrade(a, 2, 'buy', 100, px[2]); applyTrade(a, 3, 'short', 100, px[3]);
  const x = exposures(valuePortfolio(a, px, 120), assets, [{ id: 1, name: 'Eq' }, { id: 2, name: 'Gold', commodity: true }, { id: 3, name: 'Oil', commodity: true }]);
  assert.equal(x.commodity.gross, 150_000 * R); assert.equal(x.commodity.net, 50_000 * R); assert.equal(x.commodity.grossPct, 15); assert.equal(x.classes[1].netPct, 10);
});
test('accounting identity holds over random trading', () => {
  let s = 7; const rnd = (n) => (s = (s * 48271) % 2147483647) % n;
  for (let run = 0; run < 40; run++) {
    let a = acct(); const p = { ...px };
    for (let i = 0; i < 60; i++) {
      const id = 1 + rnd(3), side = ['buy', 'sell', 'short', 'cover'][rnd(4)];
      const e = evaluateOrders(a, { [id]: { [side]: 1 + rnd(200) } }, p, assets, rules);
      if (e.ok) { assert.equal(e.after.equity, e.before.equity, 'trading at the mark never changes equity'); a = e.next; }
      p[id] = Math.max(100, p[id] + rnd(20001) - 10000);
      const v = valuePortfolio(a, p, 120);
      assert.equal(v.equity, 1_000_000 * R + v.realised + v.unrealised);
      if (isBreached(v)) a = squareOff(a, p, 120).next;
    }
  }
});
