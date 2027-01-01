// Postgres access. Works with any hosted Postgres (DATABASE_URL) and, without one,
// with an embedded Postgres (PGlite) that needs no installation.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import { mergeClassesSql } from './classes.js';

const ID = 'id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY';
const COMP = 'comp_id INTEGER NOT NULL REFERENCES competitions(id)';
const TEAM = 'team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE';
const SCHEMA = `
CREATE TABLE IF NOT EXISTS admins(${ID}, username TEXT NOT NULL UNIQUE, pw TEXT NOT NULL, created_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS competitions(
  ${ID}, name TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('live','sandbox')),
  status TEXT NOT NULL DEFAULT 'setup' CHECK(status IN ('setup','running','paused','finished')),
  config TEXT NOT NULL, day INTEGER NOT NULL DEFAULT 0, phase TEXT,
  phase_ends_at BIGINT, remaining_ms BIGINT, closed_day INTEGER NOT NULL DEFAULT 0, prices_locked INTEGER NOT NULL DEFAULT 0,
  heartbeat_at BIGINT, version INTEGER NOT NULL DEFAULT 1, admin_version INTEGER NOT NULL DEFAULT 1, created_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS teams(
  ${ID}, ${COMP}, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE, pw TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  cash BIGINT NOT NULL DEFAULT 0, realised BIGINT NOT NULL DEFAULT 0, last_login BIGINT, login_count INTEGER NOT NULL DEFAULT 0,
  last_seen BIGINT NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at BIGINT NOT NULL, UNIQUE(comp_id, name));
CREATE TABLE IF NOT EXISTS classes(${ID}, ${COMP}, name TEXT NOT NULL, commodity INTEGER NOT NULL DEFAULT 0, UNIQUE(comp_id, name));
CREATE TABLE IF NOT EXISTS assets(
  ${ID}, ${COMP}, class_id INTEGER NOT NULL REFERENCES classes(id), name TEXT NOT NULL, symbol TEXT NOT NULL, descr TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1, shortable INTEGER NOT NULL DEFAULT 1, UNIQUE(comp_id, symbol));
CREATE TABLE IF NOT EXISTS prices(asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE, day INTEGER NOT NULL, price BIGINT NOT NULL CHECK(price > 0), PRIMARY KEY(asset_id, day));
CREATE TABLE IF NOT EXISTS news(
  ${ID}, ${COMP}, day INTEGER NOT NULL, headline TEXT NOT NULL, content TEXT NOT NULL,
  asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL, class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL);
CREATE INDEX IF NOT EXISTS news_ix ON news(comp_id, day);
CREATE TABLE IF NOT EXISTS news_alloc(${COMP}, ${TEAM}, day INTEGER NOT NULL, slot INTEGER NOT NULL, news_id INTEGER NOT NULL REFERENCES news(id), PRIMARY KEY(team_id, day, slot), UNIQUE(team_id, news_id));
CREATE TABLE IF NOT EXISTS news_releases(${COMP}, day INTEGER NOT NULL, at BIGINT NOT NULL, PRIMARY KEY(comp_id, day));
CREATE TABLE IF NOT EXISTS positions(
  ${TEAM}, asset_id INTEGER NOT NULL REFERENCES assets(id), long_qty BIGINT NOT NULL CHECK(long_qty >= 0), long_cost BIGINT NOT NULL,
  short_qty BIGINT NOT NULL CHECK(short_qty >= 0), short_proceeds BIGINT NOT NULL, PRIMARY KEY(team_id, asset_id));
CREATE TABLE IF NOT EXISTS drafts(${TEAM}, day INTEGER NOT NULL, stage TEXT NOT NULL, orders TEXT NOT NULL, rev INTEGER NOT NULL, client TEXT, at BIGINT NOT NULL, PRIMARY KEY(team_id, day, stage));
CREATE TABLE IF NOT EXISTS submissions(${ID}, ${COMP}, ${TEAM}, day INTEGER NOT NULL, stage TEXT NOT NULL, orders TEXT NOT NULL, at BIGINT NOT NULL, actor TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS submissions_ix ON submissions(team_id, day, stage, id);
CREATE TABLE IF NOT EXISTS order_snapshots(${COMP}, ${TEAM}, day INTEGER NOT NULL, stage TEXT NOT NULL, orders TEXT NOT NULL, source TEXT NOT NULL, at BIGINT NOT NULL, PRIMARY KEY(team_id, day, stage));
CREATE TABLE IF NOT EXISTS executions(${COMP}, day INTEGER NOT NULL, at BIGINT NOT NULL, PRIMARY KEY(comp_id, day));
CREATE TABLE IF NOT EXISTS trades(
  ${ID}, ${COMP}, ${TEAM}, day INTEGER NOT NULL, asset_id INTEGER NOT NULL REFERENCES assets(id), side TEXT NOT NULL, qty BIGINT NOT NULL, price BIGINT NOT NULL,
  value BIGINT NOT NULL, realised BIGINT NOT NULL, cash_after BIGINT NOT NULL, source TEXT NOT NULL, reason TEXT, actor TEXT NOT NULL, at BIGINT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS trades_once ON trades(team_id, day, asset_id, side) WHERE source = 'order';
CREATE INDEX IF NOT EXISTS trades_comp ON trades(comp_id, id);
CREATE TABLE IF NOT EXISTS snapshots(${COMP}, ${TEAM}, day INTEGER NOT NULL, data TEXT NOT NULL, rank INTEGER, at BIGINT NOT NULL, PRIMARY KEY(team_id, day));
CREATE TABLE IF NOT EXISTS margin_events(${ID}, ${COMP}, ${TEAM}, day INTEGER NOT NULL, type TEXT NOT NULL, detail TEXT NOT NULL, at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS audit(${ID}, comp_id INTEGER, at BIGINT NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL, detail TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_ix ON audit(comp_id, id);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, kind TEXT NOT NULL, user_id INTEGER NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS login_fails(key TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS ts_meta(version INTEGER NOT NULL);
`;
// Version 2: special rounds, held results, the organisers' commentary and the projector. Only adds, so version 1 code keeps working.
const V2 = `
ALTER TABLE competitions ADD COLUMN released_day INTEGER NOT NULL DEFAULT 0, ADD COLUMN locked_day INTEGER NOT NULL DEFAULT 0, ADD COLUMN unlocked_day INTEGER NOT NULL DEFAULT 0;
UPDATE competitions SET released_day = closed_day;
ALTER TABLE teams ADD COLUMN dues BIGINT NOT NULL DEFAULT 0;
ALTER TABLE drafts ADD COLUMN special TEXT NOT NULL DEFAULT '{}';
ALTER TABLE submissions ADD COLUMN special TEXT NOT NULL DEFAULT '{}';
ALTER TABLE order_snapshots ADD COLUMN special TEXT NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS capital_grants(${COMP}, ${TEAM}, day INTEGER NOT NULL, amount BIGINT NOT NULL CHECK(amount > 0), active INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(team_id, day));
CREATE TABLE IF NOT EXISTS capital_trades(${ID}, ${COMP}, ${TEAM}, day INTEGER NOT NULL, asset_id INTEGER NOT NULL REFERENCES assets(id), side TEXT NOT NULL, qty BIGINT NOT NULL, entry BIGINT NOT NULL, exit BIGINT, pnl BIGINT, at BIGINT NOT NULL, UNIQUE(team_id, day, asset_id));
CREATE TABLE IF NOT EXISTS adjustments(${ID}, ${COMP}, ${TEAM}, day INTEGER NOT NULL, kind TEXT NOT NULL, asset_id INTEGER REFERENCES assets(id), base BIGINT NOT NULL, amount BIGINT NOT NULL, cash_after BIGINT NOT NULL, at BIGINT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS adjustments_once ON adjustments(team_id, day, kind, COALESCE(asset_id, 0));
CREATE TABLE IF NOT EXISTS round_results(${COMP}, ${TEAM}, day INTEGER NOT NULL, data TEXT NOT NULL, pre TEXT NOT NULL, at BIGINT NOT NULL, PRIMARY KEY(team_id, day));
CREATE TABLE IF NOT EXISTS commentary(${ID}, ${COMP}, day INTEGER NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projector(comp_id INTEGER PRIMARY KEY REFERENCES competitions(id), key TEXT NOT NULL UNIQUE, state TEXT NOT NULL, frame TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1);
`;
const names = (sql) => [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
const V1_TABLES = names(SCHEMA);
export const TABLES = [...V1_TABLES, ...names(V2), 'attacks'];
const each = (list, fn) => list.map(fn).join('\n');
const GUARDS = `
CREATE OR REPLACE FUNCTION ts_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is immutable', TG_TABLE_NAME; END $$;
CREATE OR REPLACE FUNCTION ts_keep_live() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF (SELECT mode FROM competitions WHERE id = OLD.comp_id) = 'live' THEN RAISE EXCEPTION 'live records cannot be deleted'; END IF; RETURN OLD; END $$;
${each(['order_snapshots', 'trades', 'audit'], (t) => `CREATE TRIGGER ${t}_immutable BEFORE UPDATE ON ${t} FOR EACH ROW EXECUTE FUNCTION ts_immutable();`)}
${each(['order_snapshots', 'trades', 'executions'], (t) => `CREATE TRIGGER ${t}_keep BEFORE DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION ts_keep_live();`)}
-- Supabase publishes the public schema over its own web API. Row-level security with no policies closes
-- that door; this server connects as the table owner and is unaffected.
${each(V1_TABLES, (t) => `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`)}
INSERT INTO ts_meta VALUES (1);
`;
const UPGRADE = `${V2}
${each(['capital_trades', 'adjustments', 'round_results'], (t) => `CREATE TRIGGER ${t}_keep BEFORE DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION ts_keep_live();`)}
${each(['adjustments', 'round_results'], (t) => `CREATE TRIGGER ${t}_immutable BEFORE UPDATE ON ${t} FOR EACH ROW EXECUTE FUNCTION ts_immutable();`)}
${each(names(V2), (t) => `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`)}
UPDATE ts_meta SET version = 2;
`;

// Version 3: the five broad asset classes, in competitions that have not started.
const V3 = `${mergeClassesSql('TRUE')}
UPDATE ts_meta SET version = 3;
`;

// Version 4: restore points for the organisers' Back button. Live records still cannot be deleted in any other way.
const V4 = `
CREATE TABLE IF NOT EXISTS undo_points(${ID}, ${COMP}, at BIGINT NOT NULL, actor TEXT NOT NULL, label TEXT NOT NULL, left_ms BIGINT, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS undo_ix ON undo_points(comp_id, id);
ALTER TABLE undo_points ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION ts_keep_live() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF COALESCE(current_setting('ts.undo', true), '') <> 'on' AND (SELECT mode FROM competitions WHERE id = OLD.comp_id) = 'live' THEN RAISE EXCEPTION 'live records cannot be deleted'; END IF; RETURN OLD; END $$;
UPDATE ts_meta SET version = 4;
`;

// Version 5: after a round, its best three teams each choose one team that gets a single news card in the next round.
const V5 = `
CREATE TABLE IF NOT EXISTS attacks(${COMP}, ${TEAM}, day INTEGER NOT NULL, target_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE, at BIGINT NOT NULL, actor TEXT NOT NULL, PRIMARY KEY(team_id, day), CHECK(team_id <> target_id));
CREATE INDEX IF NOT EXISTS attacks_ix ON attacks(target_id, day);
ALTER TABLE attacks ENABLE ROW LEVEL SECURITY;
UPDATE ts_meta SET version = 5;
`;

async function connect({ url, dir }) {
  if (url) {
    const { default: pg } = await import('pg');
    pg.types.setTypeParser(20, Number); // bigint: every stored amount is range-checked to stay a safe integer
    const local = /@(localhost|127\.0\.0\.1)[:/]|host=\//.test(url);
    const ca = process.env.DATABASE_CA_CERT;
    // Hosted databases are always reached over TLS. Set DATABASE_CA_CERT to also verify the server certificate.
    const clean = url.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '');
    const pool = new pg.Pool({ connectionString: clean, max: Number(process.env.DB_POOL || 4), idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000, ssl: local ? false : ca ? { ca } : { rejectUnauthorized: false } });
    pool.on('error', (e) => console.error('Database connection lost:', e.message));
    return {
      query: (q, a) => pool.query(q, a),
      async tx(fn) {
        const c = await pool.connect();
        let broken;
        try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
        catch (e) { try { await c.query('ROLLBACK'); } catch (x) { broken = x; } throw e; }
        finally { c.release(broken); }
      },
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const lite = await PGlite.create(dir ? { dataDir: dir } : {});
  return { query: (q, a) => lite.query(q, a), tx: (fn) => lite.transaction(fn), close: () => lite.close() };
}

export async function openDb(opts = {}) {
  const conn = await connect(opts), als = new AsyncLocalStorage(), cache = new Map();
  const sql = (q) => { let s = cache.get(q); if (!s) { let n = 0; s = q.replace(/\?/g, () => `$${++n}`); cache.set(q, s); } return s; };
  // Inside tx(), every query automatically uses that transaction's connection.
  const query = (q, a) => (als.getStore()?.client ?? conn).query(sql(q), a.map((v) => (v === undefined ? null : v)));
  const db = {
    all: async (q, ...a) => (await query(q, a)).rows,
    get: async (q, ...a) => (await query(q, a)).rows[0],
    run: async (q, ...a) => { const r = await query(q, a); return r.rowCount ?? r.affectedRows; },
    insert: async (q, ...a) => (await query(`${q} RETURNING id`, a)).rows[0].id,
    /** Read-write transaction; nested calls join the outer one. */
    tx: (fn) => (als.getStore() ? fn() : conn.tx((client) => als.run({ client, writing: true }, fn))),
    /** Read-only view of one consistent moment. */
    snapshot: (fn) => (als.getStore() ? fn() : conn.tx((client) => als.run({ client }, async () => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return fn();
    }))),
    /** Several statements without parameters, inside the current transaction. */
    exec: (q) => { const c = als.getStore().client; return c.exec ? c.exec(q) : c.query(q); },
    writing: () => !!als.getStore()?.writing,
    close: () => conn.close(),
  };
  const ready = `SELECT to_regclass('ts_meta') IS NOT NULL AS ok`, version = async (q) => ((await q(ready)).rows[0].ok ? (await q('SELECT version FROM ts_meta')).rows[0].version : 0);
  if ((await version((q) => conn.query(q))) < 5) await conn.tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(727001)'); // two cold starts must not both change the schema
    const at = await version((q) => c.query(q)), sql = (at < 1 ? SCHEMA + GUARDS : '') + (at < 2 ? UPGRADE : '') + (at < 3 ? V3 : '') + (at < 4 ? V4 : '') + (at < 5 ? V5 : '');
    if (sql) await (c.exec ? c.exec(sql) : c.query(sql));
  });
  return db;
}
