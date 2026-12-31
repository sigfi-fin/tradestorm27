// CSV / Excel reading, and every export dataset.
import ExcelJS from 'exceljs';
import { SIDES, TRAIL_STATUS, intentTrail } from '../shared/calc.js';

export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
/** Reads the first sheet of an .xlsx, or a CSV, into objects keyed by lower-case header. */
export async function readTable(buf) {
  let rows;
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
    rows = [];
    const ws = wb.worksheets[0];
    if (!ws) throw new Error('The workbook has no sheets.');
    ws.eachRow({ includeEmpty: false }, (r) => { const out = []; for (let i = 1; i <= ws.columnCount; i++) out.push(r.getCell(i).text ?? ''); rows.push(out); });
  } else rows = parseCsv(buf.toString('utf8'));
  rows = rows.filter((r) => r.some((c) => String(c).trim()));
  if (rows.length < 2) throw new Error('The file has no data rows.');
  const head = rows[0].map((h) => String(h).trim().toLowerCase());
  return rows.slice(1).map((r, i) => ({ line: i + 2, ...Object.fromEntries(head.map((h, j) => [h, String(r[j] ?? '').trim()])) }));
}
// A leading formula character would run when the file is opened in a spreadsheet.
const safe = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
export function toCsv(rows) {
  const esc = (v) => { v = safe(v ?? ''); return /[",\n\r]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v); };
  return '\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}
export async function toXlsx(sheets) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'Trade Storm';
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name.slice(0, 31), { views: [{ state: 'frozen', ySplit: 1 }] });
    rows.forEach((r) => ws.addRow(r.map(safe)));
    ws.getRow(1).font = { bold: true };
    (rows[0] ?? []).forEach((h, i) => { ws.getColumn(i + 1).width = Math.min(60, Math.max(12, String(h).length + 2)); });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const priceSheet = (assets, classes, days) => {
  const cn = Object.fromEntries(classes.map((c) => [c.id, c.name]));
  const D = Array.from({ length: days + 1 }, (_, d) => d);
  return [['Symbol', 'Name', 'Asset Class', 'Description', ...D.map((d) => `Day ${d}`)],
    ...assets.map((a) => [a.symbol, a.name, cn[a.classId], a.descr, ...D.map((d) => (a.prices[d] ? a.prices[d] / 100 : ''))])];
};

const ADJUSTMENT = { shield: 'Free Hit compensation', multiplier: 'Double Down adjustment', capital_profit: 'Extra Capital profit', capital_loss_recorded: 'Extra Capital loss, recorded', capital_loss: 'Extra Capital loss, deducted' };
export async function buildExports(db, engine, views, id) {
  const c = await engine.comp(id), v = await views.adminView(id), news = await views.newsView(id), snaps = await views.snapshotsView(id), act = await views.activityView(id);
  const T = Object.fromEntries(v.teams.map((t) => [t.id, t.name])), A = Object.fromEntries(v.assets.map((a) => [a.id, a])), C = Object.fromEntries(v.classes.map((x) => [x.id, x.name]));
  const r = (p) => (p == null ? '' : p / 100), pct = (f) => Math.round(f * 1e6) / 1e4, p2 = (x) => Math.round(x * 1e4) / 1e4, iso = (t) => (t ? new Date(t).toISOString() : '');
  const sheets = {};
  sheets['Teams'] = [['Team', 'Username', 'Active', 'Login count', 'Last login (UTC)'], ...v.teams.map((t) => [t.name, t.username, t.active ? 'Yes' : 'No', t.loginCount, iso(t.lastLogin)])];
  sheets['Assets'] = [['ID', 'Symbol', 'Name', 'Asset Class', 'Description', 'Active', 'Can be shorted'], ...v.assets.map((a) => [a.id, a.symbol, a.name, C[a.classId], a.descr, a.active ? 'Yes' : 'No', a.shortable ? 'Yes' : 'No'])];
  sheets['Price matrix'] = priceSheet(v.assets, v.classes, c.config.days);
  sheets['News'] = [['ID', 'Day', 'Headline', 'Content', 'Asset', 'Asset Class'], ...news.cards.map((n) => [n.id, n.day, n.headline, n.content, A[n.assetId]?.symbol ?? '', C[n.classId] ?? ''])];
  const N = Object.fromEntries(news.cards.map((n) => [n.id, n]));
  sheets['News allocations'] = [['Day', 'Team', 'Card', 'News ID', 'Headline', 'Extra'], ...news.allocations.map((x) => [x.day, T[x.teamId], x.slot + 1, x.newsId, N[x.newsId]?.headline, x.slot >= c.config.newsPerTeam ? 'Yes' : ''])];
  const sheet = (stage) => [['Day', 'Team', 'Asset', 'Side', 'Quantity', 'Order source'], ...act.orders.filter((o) => o.stage === stage).flatMap((o) => {
    const lines = Object.entries(o.orders).flatMap(([a, q]) => SIDES.filter((s) => q[s]).map((s) => [o.day, T[o.teamId], A[a]?.symbol, s, q[s], o.source]));
    return lines.length ? lines : [[o.day, T[o.teamId], '', 'none', 0, o.source]];
  })];
  sheets['Order Book'] = sheet('initial'); sheets['Final orders'] = sheet('final');
  const diff = [['Day', 'Team', 'Asset', 'Side', 'Initial quantity', 'Final quantity', 'Change']];
  for (const f of act.orders.filter((o) => o.stage === 'final')) {
    const i = act.orders.find((o) => o.stage === 'initial' && o.day === f.day && o.teamId === f.teamId)?.orders ?? {};
    for (const a of new Set([...Object.keys(i), ...Object.keys(f.orders)])) for (const s of SIDES) {
      const x = i[a]?.[s] ?? 0, y = f.orders[a]?.[s] ?? 0;
      if (x !== y) diff.push([f.day, T[f.teamId], A[a]?.symbol, s, x, y, y - x]);
    }
  }
  sheets['Order changes'] = diff;
  sheets['Order Book vs executed'] = [['Day', 'Team', 'Asset', 'Side', 'Initial quantity', 'Minimum allowed', 'Maximum allowed', 'Confirmed quantity', 'Executed quantity', 'Executed against initial %', 'Result'],
    ...intentTrail(act.orders, act.trades, A, (d) => act.rules[d]).map((x) => [x.day, T[x.teamId], A[x.assetId]?.symbol ?? '', x.side ?? '', x.initial ?? '', x.min ?? '', x.max ?? '', x.final ?? '', x.executed ?? '', x.deviation == null ? '' : p2(x.deviation), TRAIL_STATUS[x.status]])];
  sheets['Executed trades'] = [['Trade ID', 'Day', 'Team', 'Asset', 'Side', 'Quantity', 'Price', 'Value', 'Realised P&L', 'Cash after', 'Source', 'Reason', 'By', 'Time (UTC)'],
    ...act.trades.map((t) => [t.id, t.day, T[t.teamId], A[t.assetId]?.symbol, t.side, t.qty, r(t.price), r(t.value), r(t.realised), r(t.cashAfter), t.source, t.reason ?? '', t.actor, iso(t.at)])];
  sheets['Round results'] = [['Round', 'Team', 'Value before', 'Normal P&L', 'Privilege adjustments', 'Extra Capital P&L', 'Net P&L', 'Value after'], ...act.results.map((x) => [x.day, T[x.teamId], r(x.equityBefore), r(x.normal), r(x.extra), r(x.fundPnl), r(x.net), r(x.equityAfter)])];
  sheets['Settlement adjustments'] = [['Round', 'Team', 'Type', 'Asset', 'P&L it is based on', 'Cash credited or debited', 'Cash after'], ...act.adjustments.map((x) => [x.day, T[x.teamId], ADJUSTMENT[x.kind] ?? x.kind, A[x.assetId]?.symbol ?? '', r(x.base), r(x.amount), r(x.cashAfter)])];
  sheets['Extra Capital ledger'] = [['Round', 'Team', 'Asset', 'Side', 'Quantity', 'Entry price', 'Exit price', 'P&L'], ...act.fundTrades.map((x) => [x.day, T[x.teamId], A[x.assetId]?.symbol, x.side, x.qty, r(x.entry), r(x.exit), r(x.pnl)])];
  const hold = [['Day', 'Team', 'Asset', 'Asset Class', 'Long qty', 'Short qty', 'Price', 'Long value', 'Short value', 'Average cost', 'Average short price', 'Unrealised P&L', 'Gross % of portfolio', 'Net % of portfolio']];
  const cls = [['Day', 'Team', 'Asset Class', 'Long value', 'Short value', 'Gross exposure', 'Net exposure', 'Long %', 'Short %', 'Gross %', 'Net %']];
  const daily = [['Day', 'Team', 'Portfolio value', 'Cash balance', 'Available cash', 'Restricted short proceeds', 'Reserved collateral', 'Long exposure', 'Short exposure', 'Gross exposure', 'Net exposure', 'Gross %', 'Net %', 'Cash %', 'Realised P&L', 'Unrealised P&L', 'Daily return %', 'Cumulative return %', 'Rank']];
  for (const s of snaps) {
    const d = s.data, t = T[s.teamId], e = d.equity;
    for (const [a, x] of Object.entries(d.rows)) hold.push([s.day, t, A[a]?.symbol, C[A[a]?.classId], x.long, x.short, r(x.price), r(x.longValue), r(x.shortValue), r(x.avgCost), r(x.avgShort), r(x.longPnl + x.shortPnl), p2(x.grossPct), p2(x.netPct)]);
    for (const x of [...Object.values(d.exposure.classes), d.exposure.commodity]) cls.push([s.day, t, x.name, r(x.long), r(x.short), r(x.gross), r(x.net), p2(x.longPct), p2(x.shortPct), p2(x.grossPct), p2(x.netPct)]);
    const q = (n) => (e > 0 ? p2((n / e) * 100) : '');
    daily.push([s.day, t, r(e), r(d.cash), r(d.available), r(d.restricted), r(d.collateral), r(d.longValue), r(d.shortValue), r(d.gross), r(d.net), q(d.gross), q(d.net), q(d.cash), r(d.realised), r(d.unrealised), pct(d.dailyReturn), pct(d.cumReturn), s.rank]);
  }
  sheets['Daily holdings'] = hold; sheets['Class allocations'] = cls; sheets['Daily portfolios'] = daily;
  sheets['Rankings'] = [['Rank', 'Team', 'Portfolio value', 'Realised P&L', 'Cumulative return %', 'Risk-adjusted score', 'Winning criterion'], ...v.leaderboard.map((x) => [x.rank, x.name, r(x.equity), r(x.realised), pct(x.cumReturn), p2(x.riskAdj), c.config.winner])];
  sheets['Margin events'] = [['Day', 'Team', 'Event', 'Detail (money in paise)', 'Time (UTC)'], ...(await db.all('SELECT * FROM margin_events WHERE comp_id=? ORDER BY id', id)).map((m) => [m.day, T[m.team_id], m.type, m.detail, iso(m.at)])];
  sheets['Admin log'] = [['Time (UTC)', 'By', 'Action', 'Detail (money in paise)'], ...(await db.all('SELECT * FROM audit WHERE comp_id=? ORDER BY id', id)).map((a) => [iso(a.at), a.actor, a.type, a.detail])];
  return sheets;
}
