// Portfolio accounting. Pure functions on integer paise and whole units,
// used by the server (authoritative) and by the browser (live preview).
export const SIDES = ['buy', 'sell', 'short', 'cover'];
export const MAX_QTY = 100_000_000;

/** round(a*b/c) on integers without losing precision. mode: 'half' | 'up' */
export function mulDiv(a, b, c, mode = 'half') {
  const n = BigInt(a) * BigInt(b), d = BigInt(c);
  if (mode === 'up') return Number((n + d - 1n) / d);
  return Number((2n * n + d) / (2n * d));
}
export const toBps = (pct) => Math.round(pct * 100);
export const collateralFor = (shortValue, pct) => mulDiv(shortValue, toBps(pct), 10000, 'up');
export const pctOf = (v, total) => (total > 0 ? (v / total) * 100 : 0);

const emptyPos = () => ({ long: 0, longCost: 0, short: 0, shortProceeds: 0 });

/**
 * account: { cash, realised, positions: { [assetId]: {long,longCost,short,shortProceeds} } }
 * `cash` includes short-sale proceeds; those proceeds are restricted until the short is covered.
 */
export function valuePortfolio(account, prices, collateralPct) {
  let longValue = 0, shortValue = 0, longCost = 0, restricted = 0;
  const rows = {};
  for (const [id, p] of Object.entries(account.positions)) {
    if (!p.long && !p.short) continue;
    const price = prices[id] ?? 0;
    const lv = p.long * price, sv = p.short * price;
    longValue += lv; shortValue += sv; longCost += p.longCost; restricted += p.shortProceeds;
    rows[id] = {
      ...p, price, longValue: lv, shortValue: sv,
      avgCost: p.long ? Math.round(p.longCost / p.long) : 0,
      avgShort: p.short ? Math.round(p.shortProceeds / p.short) : 0,
      longPnl: lv - p.longCost, shortPnl: p.shortProceeds - sv,
    };
  }
  const collateral = collateralFor(shortValue, collateralPct);
  const equity = account.cash + longValue - shortValue;
  for (const r of Object.values(rows)) {
    r.netPct = pctOf(r.longValue - r.shortValue, equity);
    r.grossPct = pctOf(r.longValue + r.shortValue, equity);
  }
  const unrealisedLong = longValue - longCost, unrealisedShort = restricted - shortValue;
  return {
    cash: account.cash, restricted, collateral,
    available: account.cash - restricted - collateral,
    ownCash: account.cash - restricted,
    longValue, shortValue, gross: longValue + shortValue, net: longValue - shortValue,
    equity, realised: account.realised,
    unrealisedLong, unrealisedShort, unrealised: unrealisedLong + unrealisedShort,
    marginRatio: shortValue ? ((account.cash - restricted) / shortValue) * 100 : null,
    rows,
  };
}

export const isBreached = (v) => (v.shortValue > 0 && v.available < 0) || v.ownCash < 0;

/** Keeps only well-formed, non-zero quantities. Throws a message on malformed input. */
export function normaliseOrders(raw) {
  const out = {};
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Orders must be an object keyed by asset.');
  for (const [id, o] of Object.entries(raw)) {
    if (!/^\d+$/.test(id) || o == null || typeof o !== 'object') throw new Error('Malformed order.');
    const clean = {};
    for (const s of SIDES) {
      const q = o[s] ?? 0;
      if (typeof q !== 'number' || !Number.isInteger(q)) throw new Error('Quantities must be whole units.');
      if (q < 0) throw new Error('Quantities cannot be negative.');
      if (q > MAX_QTY) throw new Error('Quantity is too large.');
      if (q) clean[s] = q;
    }
    if (Object.keys(clean).length) out[id] = clean;
  }
  return out;
}

/** Applies one trade to the account in place and returns the ledger line. */
export function applyTrade(account, assetId, side, qty, price) {
  const p = (account.positions[assetId] ??= emptyPos());
  const value = qty * price;
  let realised = 0;
  if (side === 'buy') { p.long += qty; p.longCost += value; account.cash -= value; }
  else if (side === 'sell') {
    if (qty > p.long) throw new Error('Cannot sell more than owned.');
    const cost = qty === p.long ? p.longCost : mulDiv(p.longCost, qty, p.long);
    p.long -= qty; p.longCost -= cost; account.cash += value; realised = value - cost;
  } else if (side === 'short') { p.short += qty; p.shortProceeds += value; account.cash += value; }
  else if (side === 'cover') {
    if (qty > p.short) throw new Error('Cannot cover more than is short.');
    const released = qty === p.short ? p.shortProceeds : mulDiv(p.shortProceeds, qty, p.short);
    p.short -= qty; p.shortProceeds -= released; account.cash -= value; realised = released - value;
  } else throw new Error('Unknown side.');
  account.realised += realised;
  return { assetId: Number(assetId), side, qty, price, value, realised };
}

export const cloneAccount = (a) => ({
  cash: a.cash, realised: a.realised,
  positions: Object.fromEntries(Object.entries(a.positions).map(([k, p]) => [k, { ...p }])),
});

const rupees = (p) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Validates a whole order set against the whole portfolio and returns the projection.
 * assets: { [id]: { symbol, active, shortable } }
 * rules: { collateralPct, allowShort, maxAssetPct, maxOrderQty }
 */
export function evaluateOrders(account, orders, prices, assets, rules) {
  const errors = [], warnings = [], assetErrors = {};
  const fail = (id, msg) => { errors.push(msg); if (id) (assetErrors[id] ??= []).push(msg); };
  const totals = { buy: 0, sell: 0, short: 0, cover: 0 };
  const next = cloneAccount(account), trades = [];
  const before = valuePortfolio(account, prices, rules.collateralPct);

  for (const [id, o] of Object.entries(orders)) {
    const a = assets[id], price = prices[id];
    if (!a || !price) { fail(id, 'Unknown asset in order.'); continue; }
    const pos = account.positions[id] ?? emptyPos();
    const { buy = 0, sell = 0, short = 0, cover = 0 } = o;
    const n = errors.length, S = a.symbol;
    if (Object.values(o).some((q) => !Number.isSafeInteger(q * price * 100))) fail(id, `${S}: order value is too large.`);
    if (buy && sell) fail(id, `${S}: enter either a buy or a sell, not both.`);
    if (short && cover) fail(id, `${S}: enter either a short or a cover, not both.`);
    if (sell > pos.long) fail(id, `${S}: you own ${pos.long} and cannot sell ${sell}. Use Short to go below zero.`);
    if (cover > pos.short) fail(id, `${S}: you are short ${pos.short} and cannot cover ${cover}.`);
    if (short && !rules.allowShort) fail(id, `${S}: short selling is disabled in this competition.`);
    else if (short && !a.shortable) fail(id, `${S}: this asset cannot be shorted.`);
    if ((buy || short) && !a.active) fail(id, `${S}: this asset is inactive; positions can only be closed.`);
    if (short && pos.long - sell + buy > 0) fail(id, `${S}: sell your whole long holding before opening a short.`);
    if (buy && pos.short - cover > 0) fail(id, `${S}: cover your whole short before buying.`);
    if (rules.maxOrderQty && Math.max(buy, sell, short, cover) > rules.maxOrderQty) fail(id, `${S}: maximum order size is ${rules.maxOrderQty} units.`);
    if (errors.length > n) continue;
    // Closing trades first, so the ledger reads naturally.
    for (const side of ['sell', 'cover', 'buy', 'short']) {
      if (!o[side]) continue;
      const t = applyTrade(next, id, side, o[side], price);
      totals[side] += t.value; trades.push(t);
    }
  }

  const after = valuePortfolio(next, prices, rules.collateralPct);
  let shortfall = 0;
  if (after.available < 0) {
    const curing = !totals.buy && !totals.short && before.available < 0
      && (after.ownCash >= 0 || after.ownCash >= before.ownCash);
    if (curing) {
      warnings.push(`Margin breach: you still need ${rupees(-after.available)} more available cash.`);
    } else {
      shortfall = -after.available;
      errors.push(after.shortValue > 0
        ? `Insufficient collateral: open shorts need ${rupees(after.collateral)} reserved. Additional cash required: ${rupees(shortfall)}.`
        : `Insufficient cash: these orders need ${rupees(shortfall)} more than you have available.`);
    }
  } else if (!rules.closeShortsDaily && after.shortValue > 0 && after.available < after.collateral * 0.1) {
    warnings.push('Thin margin: a small rise in your shorted assets could trigger a margin breach.');
  }
  if (rules.maxAssetPct) {
    for (const [id, r] of Object.entries(after.rows)) {
      const o = orders[id];
      if (o && (o.buy || o.short) && r.grossPct > rules.maxAssetPct) fail(id, `${assets[id].symbol}: position would be ${r.grossPct.toFixed(1)}% of the portfolio; the limit is ${rules.maxAssetPct}%.`);
    }
  }
  return { ok: errors.length === 0, errors, assetErrors, warnings, shortfall, totals, trades, before, after, next };
}

export const MAX_DAILY_MOVE_PCT = 20;
/** One message for each closing price that is further than the limit from the previous day's. prices: { [day]: paise } */
export function priceLimitErrors(symbol, prices, days) {
  const out = [];
  for (let d = 1; d <= days; d++) {
    const from = prices[d - 1], to = prices[d];
    if (!from || !to || Math.abs(to - from) * 100 <= from * MAX_DAILY_MOVE_PCT) continue;
    const lo = Math.ceil(from * (100 - MAX_DAILY_MOVE_PCT) / 100), hi = Math.floor(from * (100 + MAX_DAILY_MOVE_PCT) / 100);
    out.push(`${symbol} day ${d}: ${rupees(to)} is ${(Math.abs(to / from - 1) * 100).toFixed(1)}% ${to > from ? 'above' : 'below'} day ${d - 1}. Prices can move at most ${MAX_DAILY_MOVE_PCT}% a day, so enter ${rupees(lo)} to ${rupees(hi)}.`);
  }
  return out;
}

/** Covers every open short at the given prices, for the end of the trading day. */
export function coverAllShorts(account, prices) {
  const next = cloneAccount(account);
  const trades = Object.entries(account.positions).filter(([, p]) => p.short).map(([id, p]) => applyTrade(next, id, 'cover', p.short, prices[id]));
  return { next, trades };
}

/**
 * Smallest set of forced trades that restores the margin: covers the largest short first,
 * then sells the largest long if covering alone leaves the team without cash.
 */
export function squareOff(account, prices, collateralPct) {
  const next = cloneAccount(account), trades = [];
  for (let guard = 0; guard < 10000; guard++) {
    const v = valuePortfolio(next, prices, collateralPct);
    if (!isBreached(v)) break;
    const need = -Math.min(v.available, v.ownCash);
    const rows = Object.entries(v.rows);
    const s = rows.filter(([, r]) => r.short).sort((a, b) => b[1].shortValue - a[1].shortValue)[0];
    if (s) {
      const [id, r] = s;
      const perUnit = r.shortProceeds / r.short + (collateralPct / 100 - 1) * r.price;
      const qty = Math.max(1, Math.min(r.short, Math.ceil(need / perUnit)));
      trades.push(applyTrade(next, id, 'cover', qty, r.price));
      continue;
    }
    const l = rows.filter(([, r]) => r.long && r.price).sort((a, b) => b[1].longValue - a[1].longValue)[0];
    if (!l) break; // nothing left to sell: insolvent
    const [id, r] = l;
    trades.push(applyTrade(next, id, 'sell', Math.min(r.long, Math.ceil(need / r.price)), r.price));
  }
  // Merge repeated lines for the same asset and side.
  const merged = [];
  for (const t of trades) {
    const m = merged.find((x) => x.assetId === t.assetId && x.side === t.side);
    if (m) { m.qty += t.qty; m.value += t.value; m.realised += t.realised; } else merged.push({ ...t });
  }
  return { next, trades: merged, after: valuePortfolio(next, prices, collateralPct) };
}

/** Exposure by asset class plus roll-ups. assets: {[id]: {classId}}, classes: [{id,name,commodity}] */
export function exposures(valued, assets, classes) {
  const mk = (name) => ({ name, long: 0, short: 0 });
  const by = Object.fromEntries(classes.map((c) => [c.id, mk(c.name)]));
  const commodity = mk('Total commodities');
  for (const [id, r] of Object.entries(valued.rows)) {
    const c = classes.find((x) => x.id === assets[id]?.classId);
    if (!c) continue;
    for (const b of c.commodity ? [by[c.id], commodity] : [by[c.id]]) { b.long += r.longValue; b.short += r.shortValue; }
  }
  const fin = (b) => {
    b.gross = b.long + b.short; b.net = b.long - b.short;
    b.grossPct = pctOf(b.gross, valued.equity); b.netPct = pctOf(b.net, valued.equity);
    b.longPct = pctOf(b.long, valued.equity); b.shortPct = pctOf(b.short, valued.equity);
    return b;
  };
  Object.values(by).forEach(fin);
  return { classes: by, commodity: fin(commodity) };
}
