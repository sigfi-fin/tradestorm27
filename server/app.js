import express from 'express';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createAuth, hashPassword, generatePassword } from './auth.js';
import { createEngine, HttpError } from './engine.js';
import { createViews, ONLINE_MS } from './views.js';
import { createUndo } from './undo.js';
import { findClass } from './classes.js';
import { readTable, toCsv, toXlsx, buildExports, priceSheet } from './files.js';
import { loadSample } from './sample.js';
import { createProjector } from './projector.js';
import { TABLES } from './db.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const text = (v, max, label, { optional = false } = {}) => {
  const s = String(v ?? '').trim();
  if (!s && !optional) throw new HttpError(400, `${label} is required.`);
  if (s.length > max) throw new HttpError(400, `${label} is too long (maximum ${max} characters).`);
  return s;
};
const intId = (v) => { const n = Number(v); if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(400, 'Invalid id.'); return n; };
const paise = (v, label = 'Price') => {
  const s = String(v).replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) throw new HttpError(400, `${label}: "${v}" is not a valid amount.`);
  const p = Math.round(Number(s) * 100);
  if (p < 1 || p > 1e12) throw new HttpError(400, `${label}: ${v} is out of range.`);
  return p;
};

export function createApp(db, { secureCookie = false, trustProxy = false, distDir, now, setupNotice } = {}) {
  const engine = createEngine(db, { now });
  const views = createViews(db, engine);
  const auth = createAuth(db, { secureCookie });
  const projector = createProjector(db, engine, { now });
  const undo = createUndo(db, engine, projector, { now }); engine.onStep(undo.recorded);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      ...(secureCookie ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    });
    if (req.path.startsWith('/api')) {
      res.set('Cache-Control', 'no-store');
      // A custom header cannot be sent cross-site without CORS, which is never granted.
      if (req.method !== 'GET' && req.get('X-Trade-Storm') !== '1') return res.status(403).json({ error: 'Request blocked.' });
    }
    next();
  });
  app.use('/api', express.json({ limit: '1mb' }));
  const upload = express.raw({ type: 'application/octet-stream', limit: '10mb' });

  app.get('/healthz', async (_q, r) => r.json({ ok: !!(await db.get('SELECT 1 AS x')) }));
  app.post('/api/login', async (req, res) => {
    const r = await auth.login(req, res, text(req.body?.username, 60, 'Username'), String(req.body?.password ?? '').slice(0, 200));
    if (r.status === 401 && setupNotice && !(await db.get('SELECT 1 FROM admins LIMIT 1'))) return res.status(503).json({ error: setupNotice });
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json(r.user);
  });
  app.post('/api/logout', async (req, res) => { await auth.logout(req, res); res.json({ ok: true }); });

  // The projector signs in with nothing but its link, and can read nothing but what organisers have put on screen.
  app.get('/api/projector', async (req, res) => res.json(await projector.frameFor(req.get('X-Projector'))));

  app.use('/api', async (req, res, next) => {
    req.user = await auth.identify(req);
    if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
    next();
  });
  app.get('/api/me', async (req, res) => res.json({ kind: req.user.kind, name: req.user.name }));
  /**
   * The heartbeat of live updates. Browsers call this every couple of seconds and refetch their own view only when
   * the version changes. It also moves the clock and records who is connected.
   */
  app.get('/api/pulse', async (req, res) => {
    const u = req.user, id = u.kind === 'team' ? u.compId : intId(req.query.c);
    await engine.settle(id);
    if (u.kind === 'team' && u.lastSeen < Date.now() - 6000) await db.run('UPDATE teams SET last_seen = ? WHERE id = ?', Date.now(), u.id);
    const c = await db.get('SELECT version, admin_version, status, phase_ends_at AS "endsAt", remaining_ms AS "remainingMs" FROM competitions WHERE id = ?', id);
    if (!c) throw new HttpError(404, 'Competition not found.');
    const out = { status: c.status, endsAt: c.endsAt, remainingMs: c.remainingMs, serverNow: Date.now() };
    if (u.kind === 'team') out.version = `${c.version}.${(await db.get('SELECT version FROM teams WHERE id = ?', u.id)).version}`;
    else {
      out.version = `${c.version}.${c.admin_version}`;
      out.online = (await db.all('SELECT id FROM teams WHERE comp_id = ? AND last_seen > ?', id, Date.now() - ONLINE_MS)).map((t) => t.id);
    }
    res.json(out);
  });

  // ---------- team ----------
  const team = express.Router();
  team.use((req, res, next) => (req.user.kind === 'team' ? next() : res.status(403).json({ error: 'Team accounts only.' })));
  team.get('/state', async (req, res) => { await engine.settle(req.user.compId); res.json(await views.teamView(req.user)); });
  team.put('/draft', async (req, res) => res.json(await engine.saveDraft(req.user.id, req.body ?? {})));
  team.post('/submit', async (req, res) => { await engine.settle(req.user.compId); res.json(await engine.submit(req.user.id, req.body ?? {}, req.user.username)); });
  team.post('/attack', async (req, res) => { await engine.settle(req.user.compId); const b = req.body ?? {}; await engine.setAttack(req.user.compId, { day: b.day, teamId: req.user.id, targetId: b.targetId }, req.user.username, true); res.json({ ok: true }); });
  app.use('/api/team', team);

  // ---------- admin ----------
  const admin = express.Router();
  admin.use((req, res, next) => (req.user.kind === 'admin' ? next() : res.status(403).json({ error: 'Organisers only.' })));
  app.use('/api/admin', admin);
  /** Runs an organiser action, its checks and its audit entry in one transaction. */
  const act = (fn) => async (req, res) => {
    const r = await db.tx(() => fn(req.params.id ? intId(req.params.id) : null, req.body ?? {}, req.user.username, req));
    res.json(r ?? { ok: true });
  };
  /** An organiser action that the Back button can take back. */
  const step = (label, fn) => act((id, b, by, req) => undo.recorded(id, by, label, () => fn(id, b, by, req)));
  const setupOnly = async (id, what) => { const c = await engine.comp(id); if (c.status !== 'setup') throw new HttpError(409, `${what} cannot be changed after the competition has started.`); return c; };

  admin.get('/admins', async (_q, res) => res.json(await db.all('SELECT id, username, created_at AS "createdAt" FROM admins ORDER BY id')));
  admin.post('/admins', act(async (_i, b, by) => {
    const username = userName(b.username), password = generatePassword(14);
    await unique(username);
    await db.run('INSERT INTO admins(username,pw,created_at) VALUES(?,?,?)', username, await hashPassword(password), Date.now());
    await engine.audit(null, by, 'admin_created', { username });
    return { username, password };
  }));
  admin.delete('/admins/:id', act(async (id, _b, by, req) => {
    if (id === req.user.id) throw new HttpError(400, 'You cannot remove your own account.');
    const a = await db.get('SELECT username FROM admins WHERE id = ?', id); if (!a) throw new HttpError(404, 'Not found.');
    await db.run('DELETE FROM admins WHERE id = ?', id); await auth.revoke('admin', id);
    await engine.audit(null, by, 'admin_removed', { username: a.username });
  }));
  admin.post('/password', act(async (_i, b, by, req) => {
    const pw = String(b.password ?? ''); if (pw.length < 10 || pw.length > 200) throw new HttpError(400, 'Use at least 10 characters.');
    await db.run('UPDATE admins SET pw = ? WHERE id = ?', await hashPassword(pw), req.user.id);
    await engine.audit(null, by, 'admin_password_changed');
  }));
  const userName = (v) => { const s = text(v, 60, 'Username').toLowerCase(); if (!/^[a-z0-9._+@-]{3,60}$/.test(s)) throw new HttpError(400, 'A username is an email address, or 3 to 60 letters, digits, dots, dashes or underscores.'); return s; };
  const chosenPassword = (v, team) => { const s = String(v).trim(); if (s.length < 8 || s.length > 200) throw new HttpError(400, `${team}: use a password of at least 8 characters.`); return s; };
  const taken = async (u) => await db.get('SELECT 1 FROM admins WHERE username = ? UNION SELECT 1 FROM teams WHERE username = ?', u, u);
  const unique = async (u) => { if (await taken(u)) { const at = await db.get('SELECT t.name, c.name AS comp FROM teams t JOIN competitions c ON c.id = t.comp_id WHERE t.username = ?', u); throw new HttpError(409, `The username "${u}" is already in use${at ? `, by ${at.name} in "${at.comp}"` : ''}.`); } };

  admin.get('/competitions', async (_q, res) => res.json((await db.all(`SELECT c.id, c.name, c.mode, c.status, c.day, (SELECT COUNT(*) FROM teams t WHERE t.comp_id = c.id) AS teams FROM competitions c ORDER BY c.id DESC`))));
  admin.post('/competitions', act(async (_i, b, by) => {
    const id = b.cloneFrom ? (await engine.cloneCompetition(intId(b.cloneFrom), b, by)) : (await engine.createCompetition(b, by));
    return { id };
  }));
  /** Everything needed to rebuild the database with `npm run restore`. */
  admin.get('/backup', async (req, res) => {
    const dump = await db.snapshot(async () => {
      const t = {};
      for (const name of TABLES) if (!['sessions', 'login_fails', 'ts_meta'].includes(name)) t[name] = await db.all(`SELECT * FROM ${name}`);
      return { app: 'trade-storm', version: 1, at: new Date().toISOString(), tables: t };
    });
    await engine.audit(null, req.user.username, 'backup_downloaded');
    res.set({ 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="trade-storm-backup-${dump.at.slice(0, 16).replace(':', '')}.json.gz"` }).send(gzipSync(JSON.stringify(dump)));
  });

  const C = '/c/:id';
  admin.get(`${C}/state`, async (req, res) => { const id = intId(req.params.id); await engine.settle(id); res.json({ ...await views.adminView(id), undo: await undo.view(id) }); });
  admin.get(`${C}/news`, async (req, res) => res.json((await views.newsView(intId(req.params.id)))));
  admin.get(`${C}/snapshots`, async (req, res) => res.json((await views.snapshotsView(intId(req.params.id)))));
  admin.get(`${C}/activity`, async (req, res) => res.json((await views.activityView(intId(req.params.id)))));
  admin.patch(`${C}/config`, step('Change settings', async (id, b, by) => await engine.updateConfig(id, b, by)));
  admin.post(`${C}/start`, step('Start competition', async (id, _b, by) => await engine.start(id, by)));
  admin.post(`${C}/advance`, step('Next step', async (id, b, by) => { await engine.advance(id, { day: b.day, phase: b.phase }, by); }));
  admin.get(`${C}/settlement`, async (req, res) => res.json(await engine.previewSettlement(intId(req.params.id))));
  admin.post(`${C}/settle`, step('Confirm settlement', async (id, b, by) => await engine.settleDay(id, b, by)));
  admin.post(`${C}/release`, step('Release results to teams', async (id, b, by) => await engine.releaseResults(id, b, by)));
  admin.post(`${C}/lock`, step('Lock round', async (id, b, by) => await engine.lockRound(id, b, by)));
  admin.patch(`${C}/rounds/:day`, step('Edit a round', async (id, b, by, req) => await engine.setRound(id, Number(req.params.day), b, by)));
  admin.put(`${C}/capital`, step('Extra Capital amounts', async (id, b, by) => await engine.setGrants(id, b, by)));
  admin.post(`${C}/unlock`, step('Round 7 rule switch', async (id, b, by) => await engine.setUnlocked(id, b, by)));
  admin.get(`${C}/pulse`, async (req, res) => res.json(await projector.view(intId(req.params.id), req.query.day ? intId(req.query.day) : 0)));
  admin.post(`${C}/projector`, act(async (id, b, by) => await projector.act(id, b, by)));
  admin.post(`${C}/commentary`, act(async (id, b, by) => await projector.commentary(id, b, by)));
  admin.post(`${C}/attacks`, act(async (id, b, by) => await engine.setAttack(id, { day: b.day, teamId: b.teamId, targetId: b.targetId }, by)));
  admin.post(`${C}/undo`, act(async (id, b, by) => await undo.back(id, b.id, by)));
  admin.post(`${C}/pause`, act(async (id, _b, by) => await engine.pause(id, by)));
  admin.post(`${C}/resume`, act(async (id, _b, by) => await engine.resume(id, by)));
  admin.post(`${C}/time`, act(async (id, b, by) => await engine.adjustTime(id, b.seconds, by)));
  admin.post(`${C}/reset`, act(async (id, _b, by) => await engine.resetSandbox(id, by)));
  admin.post(`${C}/sample`, step('Load sample data', async (id, _b, by) => {
    const c = await setupOnly(id, 'Sample data');
    if (c.mode !== 'sandbox') throw new HttpError(403, 'Sample data can only be loaded into a sandbox.');
    if ((await engine.assets(id)).length || (await db.get('SELECT 1 FROM news WHERE comp_id = ?', id))) throw new HttpError(409, 'This sandbox already has assets or news.');
    await db.tx(async () => { await loadSample(db, engine, id, c.config.days); await engine.audit(id, by, 'sample_loaded'); });
  }));

  // Teams
  const addTeams = async (id, b, by) => {
    await engine.comp(id);
    // Each team may bring its own username and password; whatever is left out is generated.
    const list = (Array.isArray(b.teams) ? b.teams : (Array.isArray(b.names) ? b.names : [b.name]).map((name) => ({ name })))
      .map((t) => { const name = text(t?.name, 60, 'Team name'); return { name, username: t.username ? userName(t.username) : null, password: t.password ? chosenPassword(t.password, name) : null }; });
    if (!list.length || list.length > 100) throw new HttpError(400, 'Add between 1 and 100 teams.');
    const made = [];
    for (const { name, username, password: own } of list) {
      const base = (name.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'team').padEnd(3, '0');
      const password = own ?? generatePassword(); made.push({ name, base, chosen: username, password, pw: await hashPassword(password) });
    }
    await db.tx(async () => {
      const c = await engine.comp(id);
      // Chosen usernames are placed first, so a generated one can never take them.
      for (const m of [...made].sort((p, q) => !!q.chosen - !!p.chosen)) {
        if (await db.get('SELECT 1 FROM teams WHERE comp_id = ? AND name = ?', id, m.name)) throw new HttpError(409, `A team called "${m.name}" already exists.`);
        if (m.chosen) { await unique(m.chosen); m.username = m.chosen; } else { m.username = m.base; for (let i = 2; await taken(m.username); i++) m.username = `${m.base}${i}`; }
        const tid = await db.insert('INSERT INTO teams(comp_id,name,username,pw,cash,created_at) VALUES(?,?,?,?,?,?)', id, m.name, m.username, m.pw, c.status === 'setup' ? 0 : c.config.initialCapital, Date.now());
        await engine.audit(id, by, 'team_created', { team: m.name, username: m.username, teamId: tid });
      }
      // A late team still gets the cards for a day already released.
      if (c.status !== 'setup' && (await engine.released(id, c.day))) await engine.ensureAllocation(c, c.day);
    });

    return { credentials: made.map(({ name, username, password }) => ({ name, username, password })) };
  };
  admin.post(`${C}/teams`, step('Add teams', addTeams));
  // A sheet with one team per row: its name and, if wanted, its own username and password.
  admin.post(`${C}/teams/import`, upload, step('Upload team sheet', async (id, _b, by, req) => {
    const rows = await table(req), col = (r, names) => names.map((n) => r[n]).find(Boolean) || undefined;
    const teams = rows.map((r) => ({ line: r.line, name: col(r, ['team name', 'team', 'name']), username: col(r, ['userid', 'user id', 'username', 'user name', 'email', 'email id', 'login']), password: col(r, ['password', 'pass']) }));
    for (const t of teams) if (!t.name) throw new HttpError(400, `Row ${t.line}: the Team Name is missing. The sheet needs the columns Team Name, Userid and Password.`);
    for (const k of ['name', 'username']) { const seen = new Map(); for (const t of teams) { const v = t[k]?.toLowerCase(); if (!v) continue; if (seen.has(v)) throw new HttpError(400, `Rows ${seen.get(v)} and ${t.line} have the same ${k === 'name' ? 'team name' : 'user ID'}.`); seen.set(v, t.line); } }
    return addTeams(id, { teams }, by);
  }));
  const teamOf = async (id, tid) => { const t = await db.get('SELECT * FROM teams WHERE id = ? AND comp_id = ?', intId(tid), id); if (!t) throw new HttpError(404, 'Team not found.'); return t; };
  admin.patch(`${C}/teams/:tid`, step('Edit a team', async (id, b, by, req) => {
    const t = await teamOf(id, req.params.tid);
    const pw = b.password ? await hashPassword(chosenPassword(b.password, t.name)) : null;
    await db.tx(async () => {
      if (pw) { await db.run('UPDATE teams SET pw = ? WHERE id = ?', pw, t.id); await auth.revoke('team', t.id); await engine.audit(id, by, 'team_password_set', { team: t.name }); }
      if (b.name !== undefined) {
        const name = text(b.name, 60, 'Team name');
        if (await db.get('SELECT 1 FROM teams WHERE comp_id = ? AND name = ? AND id <> ?', id, name, t.id)) throw new HttpError(409, 'That team name is taken.');
        await db.run('UPDATE teams SET name = ? WHERE id = ?', name, t.id);
      }
      if (b.username !== undefined) { const u = userName(b.username); if (u !== t.username.toLowerCase()) await unique(u); await db.run('UPDATE teams SET username = ? WHERE id = ?', u, t.id); }
      if (b.active !== undefined) { await db.run('UPDATE teams SET active = ? WHERE id = ?', b.active ? 1 : 0, t.id); if (!b.active) { await auth.revoke('team', t.id); } }
      await engine.audit(id, by, 'team_edited', { team: t.name, name: b.name, username: b.username, active: b.active });
    });
  }));
  admin.post(`${C}/teams/:tid/password`, step('New team password', async (id, _b, by, req) => {
    const t = await teamOf(id, req.params.tid), password = generatePassword();
    await db.run('UPDATE teams SET pw = ? WHERE id = ?', await hashPassword(password), t.id);
    await auth.revoke('team', t.id);
    await engine.audit(id, by, 'team_password_reset', { team: t.name });
    return { credentials: [{ name: t.name, username: t.username, password }] };
  }));
  admin.delete(`${C}/teams/:tid`, step('Delete a team', async (id, _b, by, req) => {
    await setupOnly(id, 'The team list'); const t = await teamOf(id, req.params.tid);
    await db.tx(async () => { await auth.revoke('team', t.id); await db.run('DELETE FROM teams WHERE id = ?', t.id); await engine.audit(id, by, 'team_deleted', { team: t.name }); });
  }));
  admin.post(`${C}/teams/:tid/trade`, step('Book a correction trade', async (id, b, by, req) => await engine.adminTrade(id, intId(req.params.tid), b, b.reason, by)));
  admin.post(`${C}/teams/:tid/cash`, step('Adjust a team’s cash', async (id, b, by, req) => await engine.adminCash(id, intId(req.params.tid), b.amount, b.reason, by)));
  admin.post(`${C}/teams/:tid/square-off`, step('Force a square-off', async (id, b, by, req) => await engine.adminSquareOff(id, intId(req.params.tid), b.reason, by)));

  // Asset classes, assets, prices
  const unlocked = async (id) => { const c = await setupOnly(id, 'Prices'); if (c.prices_locked) throw new HttpError(409, 'Prices are locked. Unlock them first.'); return c; };
  admin.post(`${C}/classes`, step('Add asset class', async (id, b, by) => {
    await setupOnly(id, 'Asset classes'); const name = text(b.name, 60, 'Class name');
    if ((await db.get('SELECT 1 FROM classes WHERE comp_id = ? AND lower(name) = lower(?)', id, name))) throw new HttpError(409, 'That class already exists.');
    await db.run('INSERT INTO classes(comp_id,name,commodity) VALUES(?,?,?)', id, name, b.commodity ? 1 : 0); await engine.audit(id, by, 'class_created', { name });
  }));
  admin.patch(`${C}/classes/:cid`, step('Edit asset class', async (id, b, by, req) => {
    await setupOnly(id, 'Asset classes'); const name = text(b.name, 60, 'Class name'), cid = intId(req.params.cid);
    if ((await db.get('SELECT 1 FROM classes WHERE comp_id = ? AND lower(name) = lower(?) AND id <> ?', id, name, cid))) throw new HttpError(409, 'That class already exists.');
    await db.run('UPDATE classes SET name = ?, commodity = ? WHERE id = ? AND comp_id = ?', name, b.commodity ? 1 : 0, cid, id); await engine.audit(id, by, 'class_edited', { name, commodity: !!b.commodity });
  }));
  admin.delete(`${C}/classes/:cid`, step('Delete asset class', async (id, _b, by, req) => {
    await setupOnly(id, 'Asset classes'); const cid = intId(req.params.cid);
    if (await db.get('SELECT 1 FROM assets WHERE class_id = ?', cid)) throw new HttpError(409, 'Move or delete the assets in this class first.');
    await db.run('DELETE FROM classes WHERE id = ? AND comp_id = ?', cid, id); await engine.audit(id, by, 'class_deleted', { classId: cid });
  }));
  const classIn = async (id, cid) => { if (!(await db.get('SELECT 1 FROM classes WHERE id = ? AND comp_id = ?', intId(cid), id))) throw new HttpError(400, 'Choose an asset class.'); return cid; };
  const symbol = (v) => { const s = text(v, 15, 'Symbol').toUpperCase(); if (!/^[A-Z0-9][A-Z0-9.&_-]*$/.test(s)) throw new HttpError(400, `"${s}" is not a valid symbol.`); return s; };
  const symFree = async (id, s, except = 0) => { if (await db.get('SELECT 1 FROM assets WHERE comp_id = ? AND symbol = ? AND id <> ?', id, s, except)) throw new HttpError(409, `${s} already exists.`); return s; };
  admin.post(`${C}/assets`, step('Add asset', async (id, b, by) => {
    await unlocked(id);
    const s = await symFree(id, symbol(b.symbol));
    await db.run('INSERT INTO assets(comp_id,class_id,name,symbol,descr,shortable) VALUES(?,?,?,?,?,?)', id, (await classIn(id, b.classId)), text(b.name, 80, 'Name'), s, text(b.descr, 300, 'Description', { optional: true }), b.shortable === false ? 0 : 1);
    await engine.audit(id, by, 'asset_created', { symbol: s });
  }));
  admin.patch(`${C}/assets/:aid`, step('Edit asset', async (id, b, by, req) => {
    const aid = intId(req.params.aid), c = await engine.comp(id), a = await db.get('SELECT * FROM assets WHERE id = ? AND comp_id = ?', aid, id);
    if (!a) throw new HttpError(404, 'Asset not found.');
    if (c.status !== 'setup' && ['name', 'symbol', 'classId', 'descr'].some((k) => b[k] !== undefined)) throw new HttpError(409, 'After the start only the active and shortable switches can change.');
    await db.run('UPDATE assets SET name=?, symbol=?, class_id=?, descr=?, active=?, shortable=? WHERE id=?', b.name === undefined ? a.name : text(b.name, 80, 'Name'), b.symbol === undefined ? a.symbol : (await symFree(id, symbol(b.symbol), aid)),
      b.classId === undefined ? a.class_id : (await classIn(id, b.classId)), b.descr === undefined ? a.descr : text(b.descr, 300, 'Description', { optional: true }), +(b.active ?? !!a.active), +(b.shortable ?? !!a.shortable), aid);
    await engine.audit(id, by, 'asset_edited', { symbol: a.symbol, ...b });
  }));
  admin.delete(`${C}/assets/:aid`, step('Delete asset', async (id, _b, by, req) => {
    await unlocked(id); const a = await db.get('SELECT * FROM assets WHERE id = ? AND comp_id = ?', intId(req.params.aid), id); if (!a) throw new HttpError(404, 'Asset not found.');
    await db.run('DELETE FROM assets WHERE id = ?', a.id); await engine.audit(id, by, 'asset_deleted', { symbol: a.symbol });
  }));
  const withinLimit = (errors) => { if (errors.length) throw new HttpError(400, errors[0], { errors }); };
  admin.put(`${C}/prices`, step('Change prices', async (id, b, by) => {
    const c = await engine.comp(id), list = Array.isArray(b.prices) ? b.prices : [];
    if (c.status === 'setup') await unlocked(id);
    const reason = c.status === 'setup' ? undefined : text(b.reason, 500, 'A reason for changing a locked price');
    return await db.tx(async () => {
      for (const p of list) {
        const a = await db.get('SELECT symbol FROM assets WHERE id = ? AND comp_id = ?', intId(p.assetId), id);
        if (!a || !Number.isInteger(p.day) || p.day < 0 || p.day > c.config.days) throw new HttpError(400, 'Invalid price cell.');
        if (c.status !== 'setup' && p.day <= c.closed_day) throw new HttpError(409, `Day ${p.day} has already closed; its price is final.`);
        const old = (await db.get('SELECT price FROM prices WHERE asset_id = ? AND day = ?', p.assetId, p.day))?.price, value = paise(p.price, `${a.symbol} day ${p.day}`);
        await db.run('INSERT INTO prices VALUES(?,?,?) ON CONFLICT(asset_id, day) DO UPDATE SET price = excluded.price', p.assetId, p.day, value);
        if (old !== value) await engine.audit(id, by, c.status === 'setup' ? 'price_set' : 'intervention_price', { symbol: a.symbol, day: p.day, from: old ?? null, to: value, reason });
      }
      // Checked once every cell is in place, so a whole row can be changed together.
      // After the start only the edited days are judged: a changed close may need the later days entered again.
      const later = [];
      for (const assetId of new Set(list.map((p) => Number(p.assetId)))) {
        const days = c.status === 'setup' ? undefined : list.filter((p) => Number(p.assetId) === assetId).map((p) => p.day);
        withinLimit(await engine.pricesOutsideLimit(c, assetId, days));
        if (days) later.push(...await engine.pricesOutsideLimit(c, assetId));
      }
      return { later };
    });
  }));
  admin.post(`${C}/prices/lock`, step('Price lock', async (id, b, by) => { await setupOnly(id, 'The price lock'); await db.run('UPDATE competitions SET prices_locked = ? WHERE id = ?', b.locked ? 1 : 0, id); await engine.audit(id, by, b.locked ? 'prices_locked' : 'prices_unlocked'); }));
  const table = async (req) => { if (!Buffer.isBuffer(req.body)) throw new HttpError(400, 'Choose a CSV or Excel file.'); try { return await readTable(req.body); } catch (e) { throw new HttpError(400, `Could not read the file. ${e.message}`); } };
  admin.post(`${C}/prices/import`, upload, step('Import prices', async (id, _b, by, req) => {
    const rows = await table(req);
    return await db.tx(async () => {
      const c = await unlocked(id);
      if (!('symbol' in rows[0])) throw new HttpError(400, 'The file needs a Symbol column.');
      let created = 0, updated = 0;
      for (const r of rows) {
        const at = (m) => new HttpError(400, `Row ${r.line}: ${m}`);
        try {
          const s = symbol(r.symbol); let a = await db.get('SELECT * FROM assets WHERE comp_id = ? AND symbol = ?', id, s);
          let classId = a?.class_id;
          if (r['asset class']) classId = await findClass(db, id, text(r['asset class'], 60, 'Asset class'), true);
          if (!classId) throw at('Asset Class is required for a new asset.');
          if (a) { updated++; await db.run('UPDATE assets SET name=?, class_id=?, descr=? WHERE id=?', text(r.name || a.name, 80, 'Name'), classId, text('description' in r ? r.description : a.descr, 300, 'Description', { optional: true }), a.id); }
          else { created++; a = { id: (await db.insert('INSERT INTO assets(comp_id,class_id,name,symbol,descr) VALUES(?,?,?,?,?)', id, classId, text(r.name || s, 80, 'Name'), s, text(r.description, 300, 'Description', { optional: true }))) }; }
          for (let d = 0; d <= c.config.days; d++) if (r[`day ${d}`]) await db.run('INSERT INTO prices VALUES(?,?,?) ON CONFLICT(asset_id, day) DO UPDATE SET price = excluded.price', a.id, d, paise(r[`day ${d}`], `Day ${d}`));
          withinLimit(await engine.pricesOutsideLimit(c, a.id));
        } catch (e) { throw e.message.startsWith('Row ') ? e : at(e.message); }
      }
      await engine.audit(id, by, 'prices_imported', { created, updated });
      return { created, updated };
    });
  }));

  // News
  const editableDay = async (id, day) => { const c = await engine.comp(id); if (!Number.isInteger(day) || day < 1 || day > c.config.days) throw new HttpError(400, `Day must be between 1 and ${c.config.days}.`); if (await engine.released(id, day)) throw new HttpError(409, `Day ${day} news has been released and can no longer change.`); return c; };
  const clearAlloc = async (id, day) => await db.run('DELETE FROM news_alloc WHERE comp_id = ? AND day = ?', id, day);
  const ref = async (tbl, id, v) => { if (!v) return null; if (!(await db.get(`SELECT 1 FROM ${tbl} WHERE id = ? AND comp_id = ?`, intId(v), id))) throw new HttpError(400, 'Unknown related asset or class.'); return v; };
  const newsFields = async (id, b) => [text(b.headline, 200, 'Headline'), text(b.content, 4000, 'News content'), (await ref('assets', id, b.assetId)), (await ref('classes', id, b.classId))];
  admin.post(`${C}/news`, step('Add news card', async (id, b, by) => { await editableDay(id, b.day); const f = await newsFields(id, b); await db.tx(async () => { await clearAlloc(id, b.day); await db.run('INSERT INTO news(comp_id,day,headline,content,asset_id,class_id) VALUES(?,?,?,?,?,?)', id, b.day, ...f); await engine.audit(id, by, 'news_created', { day: b.day, headline: f[0] }); }); }));
  const cardIn = async (id, nid) => { const n = await db.get('SELECT * FROM news WHERE id = ? AND comp_id = ?', intId(nid), id); if (!n) throw new HttpError(404, 'News card not found.'); await editableDay(id, n.day); return n; };
  admin.patch(`${C}/news/:nid`, step('Edit news card', async (id, b, by, req) => { const n = await cardIn(id, req.params.nid), f = await newsFields(id, b); await db.run('UPDATE news SET headline=?, content=?, asset_id=?, class_id=? WHERE id=?', ...f, n.id); await engine.audit(id, by, 'news_edited', { newsId: n.id, headline: f[0] }); }));
  admin.delete(`${C}/news/:nid`, step('Delete news card', async (id, _b, by, req) => { const n = await cardIn(id, req.params.nid); await db.tx(async () => { await clearAlloc(id, n.day); await db.run('DELETE FROM news WHERE id = ?', n.id); await engine.audit(id, by, 'news_deleted', { day: n.day, headline: n.headline }); }); }));
  admin.post(`${C}/news/import`, upload, step('Import news', async (id, _b, by, req) => {
    const rows = await table(req);
    return await db.tx(async () => {
      for (const r of rows) {
        try {
          const day = Number(String(r.day).replace(/^day\s*/i, '')); await editableDay(id, day);
          const unknown = (label, v) => { throw new Error(`unknown ${label} "${v}".`); };
          const find = async (tbl, col, v, label) => { if (!v) return null; return (await db.get(`SELECT id FROM ${tbl} WHERE comp_id = ? AND lower(${col}) = lower(?)`, id, v))?.id ?? unknown(label, v); };
          await clearAlloc(id, day);
          await db.run('INSERT INTO news(comp_id,day,headline,content,asset_id,class_id) VALUES(?,?,?,?,?,?)', id, day, text(r.headline, 200, 'Headline'), text(r.content, 4000, 'Content'), await find('assets', 'symbol', r.asset.toUpperCase(), 'asset'), r['asset class'] ? await findClass(db, id, r['asset class']) ?? unknown('asset class', r['asset class']) : null);
        } catch (e) { throw new HttpError(400, `Row ${r.line}: ${e.message}`); }
      }
      await engine.audit(id, by, 'news_imported', { cards: rows.length });
      return { created: rows.length };
    });
  }));
  admin.post(`${C}/news/allocate`, step('Deal news again', async (id, b, by) => { const c = await editableDay(id, b.day); await db.tx(async () => { await engine.ensureAllocation(c, b.day, { regenerate: true }); await engine.audit(id, by, 'news_allocated', { day: b.day }); }); }));

  admin.post(`${C}/news/extra`, step('Give extra news', async (id, b, by) => {
    if (!Array.isArray(b.teams)) return engine.sendExtraNews(id, b, by);
    if (!b.teams.length || b.teams.length > 200 || new Set(b.teams.map((t) => t?.teamId)).size !== b.teams.length) throw new HttpError(400, 'Choose at least one team.');
    let sent = 0; for (const t of b.teams) sent += (await engine.sendExtraNews(id, { teamId: t.teamId, count: t.count, day: b.day }, by)).sent; // all or none
    return { sent };
  }));

  // Exports
  const file = (res, name, type, body) => res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"` }).send(body);
  admin.get(`${C}/template/:kind`, async (req, res) => {
    const v = await views.adminView(intId(req.params.id));
    const rows = req.params.kind === 'news' ? [['Day', 'Headline', 'Content', 'Asset', 'Asset Class'], [1, 'Example headline', 'Example news text. Replace this row.', '', '']] : priceSheet(v.assets, v.classes, v.competition.days);
    file(res, `${req.params.kind === 'news' ? 'news-template' : 'price-matrix'}.xlsx`, XLSX, await toXlsx({ Sheet1: rows }));
  });
  admin.get(`${C}/export`, async (req, res) => {
    const id = intId(req.params.id), sheets = await buildExports(db, engine, views, id), slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const base = `${slug((await engine.comp(id)).name)}-${(await engine.comp(id)).mode}`;
    if (req.query.sheet) {
      const s = sheets[req.query.sheet]; if (!s) throw new HttpError(404, 'Unknown dataset.');
      return file(res, `${base}-${slug(req.query.sheet)}.csv`, 'text/csv; charset=utf-8', toCsv(s));
    }
    file(res, `${base}.xlsx`, XLSX, await toXlsx(sheets));
  });

  app.use('/api', (_q, res) => res.status(404).json({ error: 'Not found.' }));
  if (distDir) {
    app.use('/assets', express.static(path.join(distDir, 'assets'), { immutable: true, maxAge: '1y' }));
    app.use(express.static(distDir, { index: false }));
    app.get(/.*/, (_q, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(distDir, 'index.html')));
  }
  app.use((err, _req, res, _next) => {
    if (res.headersSent) return res.end();
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That file is too large.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed request.' });
    if (err.code === '23505') return res.status(409).json({ error: 'That already exists or has already been done.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Nothing was changed.' });
  });
  return { app, engine, views };
}
