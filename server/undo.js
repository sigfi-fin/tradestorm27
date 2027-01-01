// The organisers' Back button. Every change an organiser makes, and every step of the clock, first saves a restore
// point. Going back restores the latest one, so steps are always taken back in reverse order.
import { HttpError } from './engine.js';
import { PHASES, PHASE_INDEX } from '../shared/phases.js';

const KEEP = 40, WINDOW_MS = 60_000; // a reopened window always has at least a minute
const conflict = (m) => { throw new HttpError(409, m); };
const TEAM = 'team_id IN (SELECT id FROM teams WHERE comp_id = ?)', ASSET = 'asset_id IN (SELECT id FROM assets WHERE comp_id = ?)', COMP = 'comp_id = ?';
// Small tables are saved whole and put back row by row. Parents first; rows are removed in the opposite order.
const TABLES = [
  ['classes', 'id', 'id, comp_id, name, commodity', COMP],
  ['assets', 'id', 'id, comp_id, class_id, name, symbol, descr, active, shortable', COMP],
  ['teams', 'id', 'id, comp_id, name, username, pw, active, cash, realised, dues, created_at', COMP],
  ['prices', 'asset_id, day', 'asset_id, day, price', ASSET],
  ['news', 'id', 'id, comp_id, day, headline, content, asset_id, class_id', COMP],
  ['news_releases', 'comp_id, day', 'comp_id, day, at', COMP],
  ['news_alloc', 'team_id, day, slot', 'comp_id, team_id, day, slot, news_id', COMP],
  ['capital_grants', 'team_id, day', 'comp_id, team_id, day, amount, active', COMP],
  ['positions', 'team_id, asset_id', 'team_id, asset_id, long_qty, long_cost, short_qty, short_proceeds', TEAM],
  ['executions', 'comp_id, day', 'comp_id, day, at', COMP],
];
// Records that only grow: the point remembers where they ended, or which days they covered.
const GROWING = ['trades', 'margin_events', 'adjustments', 'capital_trades', 'submissions'], DAILY = { order_snapshots: `day || ':' || stage`, snapshots: 'day', round_results: 'day' };
const FIELDS = ['name', 'config', 'status', 'day', 'phase', 'closed_day', 'released_day', 'locked_day', 'unlocked_day', 'prices_locked'];
const split = (s) => s.split(', ');

export function createUndo(db, engine, projector, { now = Date.now } = {}) {
  async function capture(id) {
    const c = await db.get('SELECT * FROM competitions WHERE id = ? FOR UPDATE', id); if (!c) throw new HttpError(404, 'Competition not found.');
    const data = { comp: Object.fromEntries(FIELDS.map((k) => [k, c[k]])), rows: {}, marks: {}, days: {} };
    for (const [t, key, cols, where] of TABLES) data.rows[t] = await db.all(`SELECT ${cols} FROM ${t} WHERE ${where} ORDER BY ${key}`, id);
    for (const t of GROWING) data.marks[t] = (await db.get(`SELECT COALESCE(MAX(id), 0) AS id FROM ${t} WHERE comp_id = ?`, id)).id;
    for (const [t, k] of Object.entries(DAILY)) data.days[t] = (await db.all(`SELECT DISTINCT ${k} AS k FROM ${t} WHERE comp_id = ? ORDER BY 1`, id)).map((r) => r.k);
    return { data, left: c.status === 'running' ? (c.phase_ends_at === null ? null : Math.max(0, c.phase_ends_at - now())) : c.remaining_ms };
  }
  const moved = (a, b) => a.day !== b.day || a.phase !== b.phase || (a.status === 'setup') !== (b.status === 'setup') || (a.status === 'finished') !== (b.status === 'finished');
  /** The step that left `was`. One press may pass through several phases; the first is the one the organiser knows. */
  const stepName = (was, is) => { const i = PHASE_INDEX[was.phase]; return was.status === 'setup' ? 'Start competition' : is.status === 'finished' ? 'Finish competition' : i < PHASES.length - 1 ? `Day ${was.day}: ${PHASES[i + 1].action}` : `Day ${was.day + 1}: ${PHASES[0].action}`; };

  /** Runs one organiser action and, if it changed anything, remembers how things stood before it. */
  async function recorded(id, actor, label, fn) {
    return db.tx(async () => {
      const before = await capture(id), out = await fn(), after = (await capture(id)).data;
      const { submissions: _a, ...was } = before.data.marks, { submissions: _b, ...is } = after.marks;
      if (JSON.stringify({ ...before.data, marks: was }) === JSON.stringify({ ...after, marks: is })) return out;
      const clock = moved(before.data.comp, after.comp), name = clock ? stepName(before.data.comp, after.comp) : label;
      await db.run('INSERT INTO undo_points(comp_id,at,actor,label,left_ms,data) VALUES(?,?,?,?,?,?)', id, now(), actor, name, before.left, JSON.stringify(before.data));
      await db.run('DELETE FROM undo_points WHERE comp_id = ? AND id NOT IN (SELECT id FROM undo_points WHERE comp_id = ? ORDER BY id DESC LIMIT ?)', id, id, KEEP);
      return out;
    });
  }

  async function last(id) {
    const p = await db.get('SELECT * FROM undo_points WHERE comp_id = ? ORDER BY id DESC LIMIT 1', id);
    if (!p) return null;
    const was = JSON.parse(p.data), c = await db.get('SELECT * FROM competitions WHERE id = ?', id);
    return { p, was, c, clock: moved(was.comp, c) };
  }
  /** What the button says before it is pressed. */
  async function view(id) {
    const u = await last(id); if (!u) return null;
    const { p, was, c, clock } = u, notes = [], n = async (sql, ...a) => Number((await db.get(sql, id, ...a)).n), at = PHASE_INDEX[was.comp.phase];
    if (clock) {
      notes.push(was.comp.status === 'setup' ? 'The competition goes back to not started. Teams, prices and news stay.' : `The clock goes back to Day ${was.comp.day}, ${PHASES[at].label}, and pauses. Press Resume when you are ready.`);
      if (['INITIAL_ORDERS', 'FINAL_EDIT'].includes(was.comp.phase)) notes.push('Teams can change and submit orders again. What they already submitted is kept.');
      if (was.comp.phase === 'INITIAL_ORDERS' && await n(`SELECT COUNT(*) AS n FROM submissions WHERE comp_id = ? AND day = ? AND stage = 'final'`, was.comp.day)) notes.push('Final orders already confirmed for this day are cleared, because they depend on the Order Book.');
      if (c.day === was.comp.day && PHASE_INDEX[c.phase] >= PHASE_INDEX.OBSERVATION && at < PHASE_INDEX.OBSERVATION) notes.push('Teams may already have seen each other’s Order Books.');
      const news = was.rows.news_releases.length; if (await n('SELECT COUNT(*) AS n FROM news_releases WHERE comp_id = ?') > news) notes.push('Teams may already have read this news. They get the same cards when you release it again.');
    }
    const trades = await n('SELECT COUNT(*) AS n FROM trades WHERE comp_id = ? AND id > ?', was.marks.trades); if (trades) notes.push(`${trades} trade${trades > 1 ? 's are' : ' is'} taken back, with the cash and holdings.`);
    if (c.closed_day > was.comp.closed_day) notes.push('This settlement is taken back. The projector returns to the waiting screen.');
    if (c.closed_day > was.comp.closed_day && await n('SELECT COUNT(*) AS n FROM attacks WHERE comp_id = ? AND day > ?', was.comp.closed_day)) notes.push('The attacks teams chose after this round are cleared.');
    if (c.released_day > was.comp.released_day) notes.push('Teams may already have seen these results.');
    if (c.unlocked_day !== was.comp.unlocked_day && c.unlocked_day) notes.push('Teams may already know about this rule. Final orders confirmed since then are cleared and need confirming again.');
    return { id: p.id, label: p.label, at: p.at, actor: p.actor, notes };
  }

  async function restoreRows(id, was, clock) {
    const live = {}, text = (r, cols) => JSON.stringify(cols.map((c) => r[c] ?? null));
    for (const [t, key, cols, where] of TABLES) live[t] = await db.all(`SELECT ${cols} FROM ${t} WHERE ${where}`, id);
    const keyOf = (r, key) => split(key).map((k) => r[k]).join(':');
    for (const [t, key] of [...TABLES].reverse()) {
      if (t === 'news_alloc' && clock) continue; // the cards stay dealt, so a second release brings the same ones
      const keep = new Set(was[t].map((r) => keyOf(r, key)));
      for (const r of live[t]) if (!keep.has(keyOf(r, key))) await db.run(`DELETE FROM ${t} WHERE ${split(key).map((k) => `${k} = ?`).join(' AND ')}`, ...split(key).map((k) => r[k]));
    }
    for (const [t, key, list] of TABLES) {
      const cols = split(list), have = new Map(live[t].map((r) => [keyOf(r, key), r]));
      for (const r of was[t]) {
        const h = have.get(keyOf(r, key));
        if (!h) await db.run(`INSERT INTO ${t}(${list}) ${cols[0] === 'id' ? 'OVERRIDING SYSTEM VALUE' : ''} VALUES(${cols.map(() => '?').join(',')}) ${t === 'news_alloc' ? 'ON CONFLICT DO NOTHING' : ''}`, ...cols.map((c) => r[c]));
        else if (text(h, cols) !== text(r, cols)) await db.run(`UPDATE ${t} SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = ?`).join(', ')} WHERE ${split(key).map((k) => `${k} = ?`).join(' AND ')}`, ...[...cols.filter((c) => c !== 'id'), ...split(key)].map((c) => r[c]));
      }
    }
  }
  /** Takes back the latest step. `point` must be the one the organiser was shown. */
  async function back(id, point, actor) {
    try {
      return await db.tx(async () => {
        await engine.comp(id); // locks the competition
        const u = await last(id); if (!u) conflict('There is nothing to take back.');
        if (u.p.id !== point) conflict('Something else has happened since. Look at the last step again.');
        const { p, was, c, clock } = u, w = was.comp;
        await db.exec(`SET LOCAL ts.undo = 'on'`); // the only way past the rule that live records are never deleted
        const gone = (await db.all('SELECT team_id, day, asset_id, side, qty, price, source FROM trades WHERE comp_id = ? AND id > ? ORDER BY id', id, was.marks.trades)).length;
        for (const t of GROWING) if (t !== 'submissions') await db.run(`DELETE FROM ${t} WHERE comp_id = ? AND id > ?`, id, was.marks[t]);
        for (const [t, k] of Object.entries(DAILY)) await db.run(`DELETE FROM ${t} WHERE comp_id = ? AND NOT (${k} = ANY(?))`, id, was.days[t]);
        await db.run('UPDATE capital_trades SET exit = NULL, pnl = NULL WHERE comp_id = ? AND day > ? AND exit IS NOT NULL', id, w.closed_day);
        await db.run('DELETE FROM attacks WHERE comp_id = ? AND day > ?', id, w.closed_day);
        await db.run('DELETE FROM commentary WHERE comp_id = ? AND day > ?', id, w.closed_day);
        if (clock) { // orders that rest on something now taken back
          const at = PHASE_INDEX[w.phase] ?? -1, mine = `team_id IN (SELECT id FROM teams WHERE comp_id = ?)`;
          for (const [t, where] of [['submissions', 'comp_id = ?'], ['drafts', mine]]) {
            await db.run(`DELETE FROM ${t} WHERE ${where} AND day > ?`, id, w.day);
            if (at <= PHASE_INDEX.INITIAL_ORDERS) await db.run(`DELETE FROM ${t} WHERE ${where} AND day = ? AND stage = 'final'`, id, w.day);
          }
          if (at < PHASE_INDEX.INITIAL_ORDERS) await db.run('DELETE FROM submissions WHERE comp_id = ? AND day = ?', id, w.day);
        }
        if (c.unlocked_day && !w.unlocked_day) await db.run(`DELETE FROM submissions WHERE comp_id = ? AND stage = 'final' AND day = ? AND id > ?`, id, c.unlocked_day, was.marks.submissions);
        await restoreRows(id, was.rows, clock);
        await db.run(`UPDATE competitions SET ${['name', 'config', 'closed_day', 'released_day', 'locked_day', 'unlocked_day', 'prices_locked'].map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, w.name, w.config, w.closed_day, w.released_day, w.locked_day, w.unlocked_day, w.prices_locked, id);
        if (clock) await db.run('UPDATE competitions SET status = ?, day = ?, phase = ?, phase_ends_at = NULL, remaining_ms = ? WHERE id = ?', w.status === 'setup' ? 'setup' : 'paused', w.day, w.phase, p.left_ms === null ? null : Math.max(WINDOW_MS, p.left_ms), id);
        await engine.refreshSnapshot(await engine.comp(id));
        if (c.closed_day > w.closed_day) await projector.forget(id, w.closed_day);
        await db.exec(`SET LOCAL ts.undo = 'off'`);
        await db.run('DELETE FROM undo_points WHERE id = ?', p.id);
        await engine.audit(id, actor, 'step_taken_back', { step: p.label, ...(clock ? { from: c.status === 'finished' ? 'FINISHED' : `Day ${c.day} ${c.phase}`, to: w.phase ? `Day ${w.day} ${w.phase}` : 'NOT STARTED' } : {}), ...(gone ? { tradesRemoved: gone } : {}) });
        return { label: p.label };
      });
    } catch (e) {
      if (e.code === '23505') conflict('This cannot be taken back, because the same user ID or name is now used elsewhere.');
      throw e;
    }
  }
  return { recorded, view, back };
}
