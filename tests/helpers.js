import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { hashPassword } from '../server/auth.js';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const PG = process.env.TEST_DATABASE_URL; // unset: embedded Postgres; set: a real server, one database per test
let seq = 0;
/** A real HTTP server on a real Postgres database, with a clock the test controls. */
export async function boot({ empty = false } = {}) {
  const clock = { t: Date.now(), add(s) { this.t += s * 1000; } };
  let opts, drop = async () => {};
  if (PG) {
    const { default: pg } = await import('pg'), name = `ts_test_${process.pid}_${++seq}`;
    const root = async (q) => { const c = new pg.Client({ connectionString: PG }); await c.connect(); await c.query(q); await c.end(); };
    await root(`CREATE DATABASE ${name}`); opts = { url: PG.replace(/\/[^/?]*(\?|$)/, `/${name}$1`) }; drop = () => root(`DROP DATABASE ${name}`);
  } else opts = { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'ts-')) };
  let x, db, server;
  const up = async (port = 0) => {
    db = await openDb(opts); x = createApp(db, { now: () => clock.t });
    server = await new Promise((r) => { const s = x.app.listen(port, () => r(s)); });
  };
  const down = async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); await db.close(); };
  await up();
  if (!empty) await db.run('INSERT INTO admins(username,pw,created_at) VALUES(?,?,?)', 'sigfi', await hashPassword('organiser-pass'), Date.now());
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const client = (cookie = '') => {
    const call = async (method, url, body, headers = {}) => {
      const raw = Buffer.isBuffer(body);
      const res = await fetch(base + url, { method, headers: { cookie, 'X-Trade-Storm': '1', ...(body !== undefined ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      const buf = Buffer.from(await res.arrayBuffer()); let data = buf;
      try { data = JSON.parse(buf); } catch { /* binary or CSV */ }
      return { status: res.status, data, text: buf.toString(), headers: res.headers };
    };
    return { get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u), call, cookie: () => cookie,
      login: (username, password) => call('POST', '/api/login', { username, password }) };
  };
  const admin = client(); if (!empty) await admin.login('sigfi', 'organiser-pass');
  return { get db() { return db; }, get engine() { return x.engine; }, base, client, admin, clock, restart: async () => { await down(); await up(port); }, stop: async () => { await down(); await drop(); } };
}
/** A sandbox with sample data and signed-in teams. */
export async function arena(n = 3, config = {}, opts) {
  const b = await boot(opts);
  const { id } = (await b.admin.post('/api/admin/competitions', { name: 'Test', mode: 'sandbox' })).data;
  const A = `/api/admin/c/${id}`;
  await b.admin.post(`${A}/sample`);
  await b.admin.patch(`${A}/config`, { config: { autoAdvance: false, manualResults: false, ...config } });
  const creds = (await b.admin.post(`${A}/teams`, { names: Array.from({ length: n }, (_, i) => `Team ${i + 1}`) })).data.credentials;
  const teams = await Promise.all(creds.map(async (c) => { const t = b.client(); const r = await t.login(c.username, c.password); if (r.status !== 200) throw new Error('login failed'); return Object.assign(t, c); }));
  const state = async () => (await b.admin.get(`${A}/state`)).data;
  const next = async () => { const { competition: c } = await state(); return b.admin.post(`${A}/advance`, { day: c.day, phase: c.phase }); };
  const to = async (phase, day) => { for (let i = 0; i < 80; i++) { const { competition: c } = await state(); if (c.phase === phase && (!day || c.day === day)) return; const r = await next(); if (r.status !== 200) throw new Error(r.text); } throw new Error('phase never reached'); };
  const sym = Object.fromEntries((await state()).assets.map((a) => [a.symbol, a]));
  const O = (o) => Object.fromEntries(Object.entries(o).map(([s, q]) => [sym[s].id, q]));
  const submit = (t, day, stage, o) => t.post('/api/team/submit', { day, stage, orders: O(o) });
  /** Submits the same orders in both windows, as a team that changes nothing. */
  const trade = async (t, day, o) => { await to('INITIAL_ORDERS', day); const r = await submit(t, day, 'initial', o); await to('FINAL_EDIT', day); return r.status === 200 ? submit(t, day, 'final', o) : r; };
  const view = async (t) => (await t.get('/api/team/state')).data;
  const tick = () => b.engine.settle(id);
  return Object.assign(Object.create(b), { id, A, teams, state, next, to, sym, O, submit, trade, view, tick });
}
