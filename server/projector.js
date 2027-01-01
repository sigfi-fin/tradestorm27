// The projector shows a stored "frame" and nothing else. A frame is rebuilt only by an organiser's action,
// holds only what has been revealed, and stays as it is while the display is frozen.
import crypto from 'node:crypto';
import { HttpError } from './engine.js';
import { PRESETS, roundOf } from './rounds.js';

const J = JSON.parse;
const FRESH = { mode: 'waiting', day: 0, layout: 'focus', focus: null, shown: {}, lines: {}, ticker: 0, animate: true, frozen: false, announce: null, sound: { on: true, muted: false, volume: 0.7 }, cue: { id: 0, name: null, at: 0 } };
export const CUES = ['card', 'up', 'down', 'crash', 'double', 'round'];
const CUE_MS = 15_000; // an older cue is never played late, for instance after the connection was lost
const bad = (m) => { throw new HttpError(400, m); };

export function createProjector(db, engine, { now = Date.now } = {}) {
  async function row(id) {
    let r = await db.get('SELECT * FROM projector WHERE comp_id = ?', id);
    if (!r) {
      await db.run('INSERT INTO projector(comp_id,key,state,frame) VALUES(?,?,?,?) ON CONFLICT(comp_id) DO NOTHING', id, crypto.randomBytes(18).toString('base64url'), JSON.stringify(FRESH), JSON.stringify({ mode: 'waiting', animate: true }));
      r = await db.get('SELECT * FROM projector WHERE comp_id = ?', id);
    }
    return { key: r.key, rev: r.rev, state: { ...FRESH, ...J(r.state) }, frame: J(r.frame) };
  }
  async function buildFrame(c, s) {
    const base = { mode: s.mode, animate: s.animate };
    if (s.mode === 'waiting') return base;
    if (s.mode === 'announce') return { ...base, announce: s.announce };
    if (!s.day) return { ...base, mode: 'waiting' };
    const data = await engine.roundData(c, s.day), shown = s.shown[s.day] ?? {}, picked = s.lines[s.day] ?? [];
    const cards = data.cards.filter((x) => shown[x.key]).map((x) => {
      const { whole, show, rows, ...card } = x;
      return rows ? { ...card, rows: rows.slice(0, show).slice(-Math.min(shown[x.key], show)) } : card; // third place first, the winner last
    });
    const lines = picked.length ? (await db.all('SELECT id, text FROM commentary WHERE comp_id = ? AND day = ? ORDER BY id', c.id, s.day)).filter((l) => picked.includes(l.id)).map((l) => l.text) : [];
    return { ...base, day: s.day, theme: data.theme, layout: s.layout, focus: shown[s.focus] ? s.focus : s.focus === 'commentary' && lines.length ? s.focus : null, cards, lines,
      ticker: s.ticker === s.day ? data.market.map(({ symbol, after, change }) => ({ symbol, price: after, change })) : null };
  }
  async function save(c, s, r) {
    const frame = s.frozen ? r.frame : await buildFrame(c, s);
    await db.run('UPDATE projector SET state = ?, frame = ?, rev = rev + 1 WHERE comp_id = ?', JSON.stringify(s), JSON.stringify(frame), c.id);
  }
  /** Asks the projector page to play one sound, once. Frozen screens stay silent, as nothing new appears on them. */
  const play = (s, name) => { if (!s.frozen) s.cue = { id: s.cue.id + 1, name, at: now() }; };
  /** One organiser action on the presentation. */
  async function act(id, b, actor) {
    return db.tx(async () => {
      const c = await engine.comp(id), r = await row(id), s = structuredClone(r.state), day = s.day, settled = () => { if (!day || day > c.closed_day) bad('Choose a settled round first.'); };
      const detail = { action: b.op, round: day || undefined };
      if (b.op === 'day') { if (!Number.isInteger(b.day) || b.day < 1 || b.day > c.closed_day) bad('That round has not been settled yet.'); s.day = detail.round = b.day; s.focus = null; if (s.mode === 'announce') s.mode = 'cards'; }
      else if (b.op === 'reveal') {
        settled();
        const card = (await engine.roundData(c, day)).cards.find((x) => x.key === b.card); if (!card) bad('Unknown card.');
        const all = card.rows ? card.show : 1; if (!all || (card.kind === 'asset' && !card.asset)) bad('This card has nothing to show in this round.');
        const shown = (s.shown[day] ??= {}); const had = shown[card.key] ?? 0; shown[card.key] = b.all || !card.rows ? all : Math.min(all, had + 1);
        if (shown[card.key] > had) play(s, card.key === 'gainer' ? 'up' : card.section === 5 ? 'down' : card.key === 'loser' ? (card.tone === 'crash' ? 'crash' : 'down') : 'card');
        s.focus = card.key; s.mode = 'cards'; Object.assign(detail, { card: card.title, rows: card.rows ? `${shown[card.key]} of ${all}` : undefined });
      } else if (b.op === 'focus') { settled(); if (!s.shown[day]?.[b.card] && b.card !== 'commentary') bad('Reveal the card first.'); s.focus = b.card; s.mode = 'cards'; detail.card = b.card; }
      else if (b.op === 'hide') { settled(); delete s.shown[day]?.[b.card]; if (b.card === 'commentary') s.lines[day] = []; if (s.focus === b.card) s.focus = null; detail.card = b.card; }
      else if (b.op === 'commentary') {
        settled(); const ids = (await db.all('SELECT id FROM commentary WHERE comp_id = ? AND day = ?', id, day)).map((x) => x.id);
        if (!Array.isArray(b.ids) || !b.ids.length || b.ids.some((x) => !ids.includes(x))) bad('Choose at least one line.');
        s.lines[day] = b.ids; s.focus = 'commentary'; s.mode = 'cards'; detail.lines = b.ids.length;
      } else if (b.op === 'announce') {
        if (b.round !== undefined) { // only that a round begins: its special rule keeps its own announcement
          if (!Number.isInteger(b.round) || b.round < 1 || b.round > Math.min(3, c.config.days)) bad('Only rounds 1 to 3 have this announcement.');
          s.announce = { style: 'round', title: `ROUND ${b.round}`, lines: ['Get ready to trade.'] }; play(s, 'round');
        } else if (b.preset) {
          const p = PRESETS[b.preset]; if (!p) bad('Unknown announcement.');
          if (b.preset === 'finale' && (!c.unlocked_day || roundOf(c.config, c.unlocked_day).mechanic !== 'finale')) throw new HttpError(409, 'Switch the rule on first, so the screen never announces it early.');
          s.announce = p; play(s, { shock: 'crash', multiplier: 'double', attack: 'down' }[b.preset] ?? 'card');
        } else {
          const title = String(b.title ?? '').trim().slice(0, 80), text = String(b.text ?? '').trim().slice(0, 400); if (!title && !text) bad('Type an announcement.');
          s.announce = { style: 'plain', title, lines: text.split('\n').map((l) => l.trim()).filter(Boolean) }; play(s, 'card');
        }
        s.mode = 'announce'; detail.title = s.announce.title;
      } else if (b.op === 'waiting') s.mode = 'waiting';
      else if (b.op === 'cards') { settled(); s.mode = 'cards'; }
      else if (b.op === 'reset') { const { frozen, animate, sound, cue } = s; Object.assign(s, structuredClone(FRESH), { day, frozen, animate, sound, cue }); }
      else if (b.op === 'ticker') { settled(); s.ticker = b.on ? day : 0; s.mode = b.on ? 'cards' : s.mode; detail.on = !!b.on; }
      else if (b.op === 'layout') { if (!['focus', 'grid'].includes(b.layout)) bad('Unknown layout.'); s.layout = b.layout; detail.layout = b.layout; }
      else if (b.op === 'animate') { s.animate = !!b.on; detail.on = s.animate; }
      else if (b.op === 'freeze') { s.frozen = !!b.on; detail.on = s.frozen; }
      else if (b.op === 'sound') {
        for (const k of ['on', 'muted']) if (b[k] !== undefined) s.sound[k] = !!b[k];
        if (b.volume !== undefined) { if (typeof b.volume !== 'number' || !(b.volume >= 0 && b.volume <= 1)) bad('Choose a volume from 0 to 100.'); s.sound.volume = b.volume; }
        detail.sound = s.sound;
      } else if (b.op === 'cue') { if (!CUES.includes(b.name)) bad('Unknown sound.'); s.cue = { id: s.cue.id + 1, name: b.name, at: now() }; detail.sound = b.name; }
      else if (b.op === 'newLink') await db.run('UPDATE projector SET key = ? WHERE comp_id = ?', crypto.randomBytes(18).toString('base64url'), id);
      else bad('Unknown action.');
      await save(c, s, r);
      await engine.note(id, actor, 'projector', { ...detail, frozen: s.frozen || undefined });
    });
  }
  /** Commentary edits. A line on screen changes with the next action, unless it is deleted. */
  async function commentary(id, b, actor) {
    return db.tx(async () => {
      const c = await engine.comp(id); if (!Number.isInteger(b.day) || b.day < 1 || b.day > c.closed_day) bad('That round has not been settled yet.');
      const r = await row(id), s = r.state;
      if (b.op === 'regenerate') { await engine.writeCommentary(c, b.day); s.lines[b.day] = []; }
      else {
        const text = String(b.text ?? '').trim().slice(0, 500);
        if (b.op === 'add') { if (!text) bad('Type a line.'); await db.run('INSERT INTO commentary(comp_id,day,text) VALUES(?,?,?)', id, b.day, text); }
        else if (b.op === 'edit') { if (!text) bad('Type a line.'); await db.run('UPDATE commentary SET text = ? WHERE id = ? AND comp_id = ? AND day = ?', text, b.id, id, b.day); }
        else if (b.op === 'delete') { await db.run('DELETE FROM commentary WHERE id = ? AND comp_id = ? AND day = ?', b.id, id, b.day); s.lines[b.day] = (s.lines[b.day] ?? []).filter((x) => x !== b.id); }
        else bad('Unknown action.');
      }
      await save(c, s, r);
      await engine.note(id, actor, 'commentary', { action: b.op, round: b.day });
    });
  }
  /** Organisers' view: full analytics for one round plus the presentation's state. */
  async function view(id, day) {
    return db.tx(async () => {
      const c = await engine.comp(id), r = await row(id), d = day || r.state.day || c.closed_day;
      return { key: r.key, state: r.state, frame: r.frame, closedDay: c.closed_day, presets: Object.entries(PRESETS).map(([key, p]) => ({ key, ...p })),
        data: d >= 1 && d <= c.closed_day ? await engine.roundData(c, d) : null, commentary: d ? await db.all('SELECT id, text FROM commentary WHERE comp_id = ? AND day = ? ORDER BY id', id, d) : [] };
    });
  }
  /** What the projector itself may read: the stored frame for a valid link. */
  async function frameFor(key) {
    const r = typeof key === 'string' && key.length > 10 ? await db.get('SELECT p.frame, p.rev, p.state, c.day FROM projector p JOIN competitions c ON c.id = p.comp_id WHERE p.key = ?', key) : null;
    if (!r) throw new HttpError(404, 'This projector link is not valid. Open it again from the organiser console.');
    const { sound, cue } = { ...FRESH, ...J(r.state) };
    return { rev: r.rev, ...J(r.frame), audio: { ...sound, round: r.day, cue: { id: cue.id, name: cue.name, late: now() - cue.at > CUE_MS } } };
  }
  /** After a settlement is taken back: nothing of that round may stay on screen, frozen or not. */
  async function forget(id, closedDay) {
    const r = await row(id), s = structuredClone(r.state); for (const k of ['shown', 'lines']) for (const d of Object.keys(s[k])) if (Number(d) > closedDay) delete s[k][d];
    if (s.day > closedDay) Object.assign(s, { day: 0, mode: 'waiting', focus: null, ticker: 0 });
    await db.run('UPDATE projector SET state = ?, frame = ?, rev = rev + 1 WHERE comp_id = ?', JSON.stringify(s), JSON.stringify(s.day ? r.frame : { mode: 'waiting', animate: s.animate }), id);
  }
  return { act, view, commentary, frameFor, forget };
}
