// Rebuilds an empty database from a downloaded backup:  DATABASE_URL=... npm run restore -- backup.json.gz
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { openDb, TABLES } from './db.js';

export async function restore(db, dump) {
  if (dump?.app !== 'trade-storm' || !dump.tables) throw new Error('This is not a Trade Storm backup.');
  await db.tx(async () => {
    if (await db.get('SELECT 1 FROM competitions LIMIT 1')) throw new Error('The database is not empty. Restore into a new one.');
    await db.run('DELETE FROM admins');
    for (const t of TABLES) for (const row of dump.tables[t] ?? []) {
      const cols = Object.keys(row);
      if (cols.some((c) => !/^\w+$/.test(c))) throw new Error('Malformed backup.');
      await db.run(`INSERT INTO ${t}(${cols.join(',')}) ${'id' in row ? 'OVERRIDING SYSTEM VALUE' : ''} VALUES(${cols.map(() => '?').join(',')})`, ...Object.values(row));
    }
    for (const t of TABLES) if (dump.tables[t]?.some((r) => 'id' in r))
      await db.get(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), (SELECT MAX(id) FROM ${t})) AS v`);
    // Backups from before results could be held back: every closed day had been published.
    if (dump.tables.competitions?.some((c) => !('released_day' in c))) await db.run('UPDATE competitions SET released_day = closed_day');
    // Anything that was running comes back paused, so the organiser decides when to continue.
    await db.run(`UPDATE competitions SET status='paused', remaining_ms = CASE WHEN phase_ends_at IS NULL THEN NULL ELSE GREATEST(0, phase_ends_at - heartbeat_at) END, phase_ends_at=NULL WHERE status='running'`);
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) { console.error('Usage: npm run restore -- <backup.json.gz>'); process.exit(1); }
  const raw = fs.readFileSync(file), db = await openDb({ url: process.env.DATABASE_URL, dir: process.env.DATA_DIR || 'data' });
  try { await restore(db, JSON.parse(file.endsWith('.gz') ? gunzipSync(raw) : raw)); console.log('Restored.'); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
  await db.close();
}
