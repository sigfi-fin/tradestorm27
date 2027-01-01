// What makes each round different, and the arithmetic of the special ones.
// Nothing here is sent to a browser except through the views, so participants never receive a later round's rules.
import { evaluateOrders } from '../shared/calc.js';

export const MECHANICS = {
  standard: 'Standard trading', shock: 'Market shock', shield: 'Free Hit', multiplier: 'Double Down', capital: 'Extra Capital', finale: 'Secret rule change',
};
const DEFAULT_ROUNDS = {
  1: ['Normal Market', 'standard'], 2: ['Normal Market', 'standard'], 3: ['Market Crash', 'shock'], 4: ['Free Hit', 'shield'],
  5: ['Double Down', 'multiplier'], 6: ['Extra Capital', 'capital'], 7: ['Final Showdown', 'finale'],
};
const PARAMS = {
  shield: { maxPicks: 1 }, multiplier: { maxPicks: 2, factor: 2 }, capital: { amount: 10_000_000, maxAssetPct: 0, allowShort: true },
};
const PARAM_RULES = {
  maxPicks: (v) => Number.isInteger(v) && v >= 1 && v <= 50, factor: (v) => typeof v === 'number' && v >= 1 && v <= 10,
  amount: (v) => Number.isSafeInteger(v) && v >= 100 && v <= 1e12, maxAssetPct: (v) => typeof v === 'number' && v >= 0 && v <= 1000, allowShort: (v) => typeof v === 'boolean',
};
export function roundOf(config, day) {
  const saved = config.rounds?.[day] ?? {}, [theme, mechanic] = DEFAULT_ROUNDS[day] ?? ['Normal Market', 'standard'], m = saved.mechanic ?? mechanic;
  return { theme: saved.theme ?? theme, mechanic: m, ...PARAMS[m], ...Object.fromEntries(Object.entries(saved).filter(([k]) => k in (PARAMS[m] ?? {}))) };
}
/** Applies an organiser's edit to one round, or returns a message saying what is wrong. */
export function patchRound(config, day, patch) {
  const now = roundOf(config, day), next = { theme: now.theme, mechanic: now.mechanic };
  if (patch.theme !== undefined) { next.theme = String(patch.theme).trim(); if (!next.theme || next.theme.length > 60) return 'Enter a theme of up to 60 characters.'; }
  if (patch.mechanic !== undefined) { if (!MECHANICS[patch.mechanic]) return 'Choose a special mechanic from the list.'; next.mechanic = patch.mechanic; }
  for (const [k, d] of Object.entries(PARAMS[next.mechanic] ?? {})) {
    next[k] = patch[k] ?? (next.mechanic === now.mechanic ? now[k] : d);
    if (!PARAM_RULES[k](next[k])) return `Invalid value for ${k}.`;
  }
  return next;
}

const OPEN = { allowNewOrders: true, allowCancel: true, allowReversal: true, deviationPct: null };
/** The trading rules in force on a day. unlockedDay is the day on which organisers lifted the change limit. */
export const rulesOn = (config, day, unlockedDay) => (unlockedDay === day && roundOf(config, day).mechanic === 'finale' ? { ...config, ...OPEN } : config);

const words = ['zero', 'one', 'two', 'three', 'four', 'five'], word = (n) => words[n] ?? String(n);
export const inr = (p) => (p < 0 ? '−' : '') + '₹' + Math.round(Math.abs(p) / 100).toLocaleString('en-IN');
/** The card a participant sees. Null whenever there is nothing they may know yet. */
export function teamCard(round, day, { grant, unlocked }) {
  const title = `ROUND ${day} – ${round.theme.toUpperCase()}`, many = round.maxPicks > 1;
  if (round.mechanic === 'shield') return { title, style: 'shield', pickTitle: `${round.theme.toUpperCase()} – Select ${many ? `Up to ${word(round.maxPicks)[0].toUpperCase()}${word(round.maxPicks).slice(1)} Positions` : 'One Position'}`, max: round.maxPicks,
    text: `Select ${many ? `up to ${word(round.maxPicks)} positions` : 'one position'}. Any loss on ${many ? 'these positions' : 'this position'} during the current round will be fully compensated. Profits will remain yours.` };
  if (round.mechanic === 'multiplier') return { title, style: 'boost', pickTitle: `${round.theme.toUpperCase()} – Select ${many ? `Up to ${word(round.maxPicks)[0].toUpperCase()}${word(round.maxPicks).slice(1)} Positions` : 'One Position'}`, max: round.maxPicks,
    text: `Select ${many ? `up to ${word(round.maxPicks)} positions` : 'one position'}. Both profits and losses on the selected position${many ? 's' : ''} will be multiplied by ${round.factor}.`,
    note: 'If a loss takes your cash below zero, nothing is sold for you. You then have to sell holdings in the next round before you can open new trades.' };
  if (round.mechanic === 'capital' && grant?.active) return { title, style: 'capital', fund: { amount: grant.amount, maxAssetPct: round.maxAssetPct, allowShort: round.allowShort },
    text: `You have received additional temporary trading capital of ${inr(grant.amount)} for this round. You keep any profit. A loss counts in your portfolio value straight away and is taken from your cash after the final round. Nothing you hold is sold.` };
  if (round.mechanic === 'finale' && unlocked) return { title, style: 'finale', text: 'The 50% restriction has been removed. You can change, cancel or reverse any order and enter new positions. Cash and collateral rules still apply. Restructure your portfolio and make your final move.' };
  return null;
}

/** Checks picks and temporary-capital orders sent with final orders. `ev` is the evaluated regular order set. Returns messages. */
export function checkSpecial({ round, grant, picks, fund, ev, prices, assets, rules }) {
  const errors = [];
  if (picks.length) {
    if (!round.maxPicks) errors.push('Positions cannot be selected in this round.');
    else {
      if (picks.length > round.maxPicks) errors.push(`${round.theme}: select at most ${round.maxPicks} position${round.maxPicks > 1 ? 's' : ''}.`);
      for (const id of picks) { const p = ev.next.positions[id]; if (!p?.long && !p?.short) errors.push(`${round.theme}: you will have no position in ${assets[id]?.symbol ?? 'that asset'}. Choose one you will hold after these orders.`); }
    }
  }
  if (Object.keys(fund).length) {
    if (round.mechanic !== 'capital' || !grant?.active) errors.push('Your team has no additional capital in this round.');
    else if (Object.values(fund).some((o) => o.sell || o.cover)) errors.push(`${round.theme}: you can only buy or short with it.`);
    else if (ev.after.available < 0) errors.push(`${round.theme}: sell enough to bring your own cash back above zero first.`);
    else errors.push(...evaluateFund(round, grant, fund, prices, assets, rules).errors.map((e) => `${round.theme}: ${e}`));
  }
  return errors;
}
export const evaluateFund = (round, grant, fund, prices, assets, rules) =>
  evaluateOrders({ cash: grant.amount, realised: 0, positions: {} }, fund, prices, assets, { ...rules, maxAssetPct: round.maxAssetPct, allowShort: rules.allowShort && round.allowShort });

/**
 * One team's round, from the prices it traded at to the closing ones. Pure: the preview and the real settlement both use it.
 * Normal profit is measured once per position; a privilege then adds only its own difference.
 */
export function settleRound({ round, positions, before, after, picks, fundTrades }) {
  const rows = [], adjustments = [], move = (id) => after[id] - before[id];
  for (const [id, p] of Object.entries(positions)) for (const side of ['long', 'short']) {
    if (!p[side]) continue;
    const assetId = Number(id), pnl = p[side] * move(id) * (side === 'long' ? 1 : -1), row = { assetId, side, qty: p[side], entry: before[id], close: after[id], pnl, adjust: 0, picked: picks.includes(assetId) };
    if (row.picked && round.mechanic === 'shield') row.adjust = Math.max(0, -pnl);
    if (row.picked && round.mechanic === 'multiplier') row.adjust = Math.round(pnl * (round.factor - 1));
    if (row.picked && round.maxPicks) adjustments.push({ kind: round.mechanic, assetId, base: pnl, amount: row.adjust });
    rows.push(row);
  }
  const fund = fundTrades.map((t) => ({ ...t, exit: after[t.assetId], pnl: t.qty * (after[t.assetId] - t.entry) * (t.side === 'buy' ? 1 : -1) }));
  const fundPnl = fund.reduce((s, t) => s + t.pnl, 0), deployed = fund.reduce((s, t) => s + t.qty * t.entry, 0);
  if (fund.length) adjustments.push({ kind: fundPnl < 0 ? 'capital_loss_recorded' : 'capital_profit', assetId: null, base: fundPnl, amount: Math.max(0, fundPnl) });
  const normal = rows.reduce((s, r) => s + r.pnl, 0), extra = adjustments.reduce((s, a) => s + a.amount, 0);
  const owed = Math.max(0, -fundPnl); // counted in the result now, taken from cash after the last round
  return { rows, adjustments, normal, extra, net: normal + extra - owed, fund, fundPnl, deployed, owed };
}

export const STATUS_OF = { DAY_BEGIN: 'Upcoming', NEWS_RELEASE: 'Upcoming', INITIAL_ORDERS: 'Initial Orders Open', INTENT_LOCKED: 'Initial Orders Closed', OBSERVATION: 'Initial Orders Closed', FINAL_EDIT: 'Final Orders Open', ORDER_LOCK: 'Final Orders Closed', MARKET_OPEN: 'Awaiting Settlement', MARKET_CLOSE: 'Settled' };
export const roundStatus = (c, day) => (day <= c.released_day ? 'Results Released' : day > c.day || !c.phase ? 'Upcoming' : day < c.day ? 'Settled' : STATUS_OF[c.phase]);
export const FINALE_SWITCH = { title: 'Final Showdown – Remove Initial Order Deviation Limit', text: 'Lifts only the limit on changing orders, for all teams at once. Cash, collateral, position and order checks stay. Teams learn of it the moment you switch it on.' };
export const PRESETS = {
  shock: { style: 'crash', title: 'MARKET CRASH', lines: ['The market is in free fall.'] },
  shield: { style: 'shield', title: 'FREE HIT', lines: ['One position. No loss.', 'Profits are yours to keep.'] },
  multiplier: { style: 'boost', title: 'DOUBLE DOWN', lines: ['Up to two positions.', 'Twice the profit. Twice the loss.'] },
  capital: { style: 'capital', title: 'EXTRA CAPITAL', lines: ['Selected teams receive additional capital for this round.'] },
  attack: { style: 'crash', title: 'ATTACK', lines: ['The best three teams of the round each choose a target.', 'A team under attack gets only one news card next round.'] },
  finale: { style: 'finale', title: 'FINAL SHOWDOWN', lines: ['THE 50% RESTRICTION HAS BEEN REMOVED.', 'RESTRUCTURE YOUR PORTFOLIO. MAKE YOUR FINAL MOVE.'] },
};
