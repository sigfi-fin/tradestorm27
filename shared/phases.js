// The trading-day state machine, in order. Shared by server and browser.
export const PHASES = [
  { key: 'DAY_BEGIN', label: 'Day begins', sim: '8:30 AM', action: 'Start trading day', secs: 30, hint: 'The trading day has been announced. News arrives next.' },
  { key: 'NEWS_RELEASE', label: 'News release', sim: '9:00 AM', action: 'Release news', secs: 0, hint: 'Your private news cards are out. Order entry opens next.' },
  { key: 'INITIAL_ORDERS', label: 'Initial orders', sim: '9:00 – 9:03 AM', action: 'Open initial orders', secs: 300, hint: 'Enter your intended trades and submit them. They will be disclosed to every team.' },
  { key: 'INTENT_LOCKED', label: 'Intentions locked', sim: '9:03 AM', action: 'Close initial orders', secs: 0, hint: 'Initial intentions are frozen and about to be disclosed.' },
  { key: 'OBSERVATION', label: 'Competitor observation', sim: '9:03 – 9:12 AM', action: 'Reveal intentions', secs: 240, hint: 'Study what other teams intend to trade. Orders cannot be changed.' },
  { key: 'FINAL_EDIT', label: 'Final editing', sim: '9:12 – 9:14 AM', action: 'Open final editing', secs: 180, hint: 'Revise your orders privately, then confirm them.' },
  { key: 'ORDER_LOCK', label: 'Orders locked', sim: '9:14 AM', action: 'Lock orders', secs: 30, hint: 'Final orders are locked and waiting for the market to open.' },
  { key: 'MARKET_OPEN', label: 'Market open', sim: '9:16 AM', action: 'Execute orders', secs: 90, hint: 'All valid orders have been executed at the previous closing price.' },
  { key: 'MARKET_CLOSE', label: 'Market close', sim: '3:30 PM', action: 'Close market', secs: 120, hint: 'Closing prices are in and portfolios have been revalued.' },
];
export const PHASE_INDEX = Object.fromEntries(PHASES.map((p, i) => [p.key, i]));
export const phaseAtLeast = (phase, key) => PHASE_INDEX[phase] >= PHASE_INDEX[key];
export const phaseInfo = (key) => PHASES[PHASE_INDEX[key]];
export const DEFAULT_DURATIONS = Object.fromEntries(PHASES.map((p) => [p.key, p.secs]));
