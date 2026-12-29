// Shared start-up for the Node server and for Vercel.
import { openDb } from './db.js';
import { createApp } from './app.js';
import { hashPassword, generatePassword } from './auth.js';

export async function boot({ dir, distDir, hosted }) {
  const env = process.env;
  const url = env.DATABASE_URL || env.POSTGRES_URL;
  if (hosted && !url) throw new Error('DATABASE_URL is not set.');
  const db = await openDb({ url, dir });
  const username = (env.ADMIN_USERNAME || 'sigfi').trim().toLowerCase(), any = await db.get('SELECT 1 FROM admins LIMIT 1');
  const given = (env.ADMIN_PASSWORD ?? '').trim();
  if (given && given.length < 10) console.error('ADMIN_PASSWORD must have at least 10 characters; ignored.');
  else if (given ? !(await db.get('SELECT 1 FROM admins WHERE username = ?', username)) : !any && !hosted) {
    const password = given || generatePassword(14);
    await db.run('INSERT INTO admins(username,pw,created_at) VALUES(?,?,?) ON CONFLICT(username) DO NOTHING', username, await hashPassword(password), Date.now());
    console.log(given ? `Created organiser account "${username}".` : `Created organiser account "${username}" with password: ${password}  (shown once; save it)`);
  }
  const { app } = createApp(db, {
    distDir, secureCookie: hosted || env.SECURE_COOKIES === '1', trustProxy: hosted ? 1 : Number(env.TRUST_PROXY || 0) || false,
    setupNotice: 'No organiser account exists yet. Set ADMIN_PASSWORD (at least 10 characters) in the hosting settings and redeploy.',
  });
  return { app, db };
}
