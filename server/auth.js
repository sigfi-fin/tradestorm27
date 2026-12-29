import crypto from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(crypto.scrypt);
const SESSION_MS = 18 * 3600_000;
const COOKIE = 'ts_session';

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(pw, salt, 32)).toString('hex')}`;
}
export async function verifyPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(await scrypt(pw, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes: these get read aloud
export const generatePassword = (n = 10) => Array.from({ length: n }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
const digest = (t) => crypto.createHash('sha256').update(t).digest('hex');
const DUMMY = await hashPassword('dummy');

export function createAuth(db, { secureCookie }) {
  const readToken = (req) => /(?:^|;\s*)ts_session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  const cookie = (v, age) => `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secureCookie ? '; Secure' : ''}`;

  return {
    async login(req, res, username, password) {
      username = username.toLowerCase();
      const key = `${req.ip}|${username}`, now = Date.now();
      const f = await db.get('SELECT n FROM login_fails WHERE key = ? AND reset_at > ?', key, now);
      if (f && f.n >= 15) return { error: 'Too many attempts. Wait a minute and try again.', status: 429 };
      const admin = await db.get('SELECT * FROM admins WHERE username = ?', username);
      const team = admin ? null : await db.get('SELECT * FROM teams WHERE username = ?', username);
      const user = admin ?? team;
      const ok = await verifyPassword(password, user?.pw ?? DUMMY);
      if (!user || !ok) {
        await db.run(`INSERT INTO login_fails VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET n = CASE WHEN login_fails.reset_at < ? THEN 1 ELSE login_fails.n + 1 END,
          reset_at = CASE WHEN login_fails.reset_at < ? THEN excluded.reset_at ELSE login_fails.reset_at END`, key, now + 60_000, now, now);
        return { error: 'Wrong username or password.', status: 401 };
      }
      if (team && !team.active) return { error: 'This team is disabled. Please speak to the SIGFi desk.', status: 403 };
      const token = crypto.randomBytes(32).toString('base64url');
      const kind = admin ? 'admin' : 'team';
      await db.tx(async () => {
        await db.run('DELETE FROM sessions WHERE expires_at < ?', now);
        await db.run('INSERT INTO sessions VALUES(?,?,?,?,?)', digest(token), kind, user.id, now, now + SESSION_MS);
        if (team) await db.run('UPDATE teams SET last_login = ?, login_count = login_count + 1 WHERE id = ?', now, team.id);
        await db.run('INSERT INTO audit(comp_id,at,actor,type,detail) VALUES(?,?,?,?,?)', team?.comp_id ?? null, now, user.username, 'login', '{}');
      });
      res.setHeader('Set-Cookie', cookie(token, SESSION_MS / 1000));
      return { user: { kind, name: team?.name ?? user.username }, compId: team?.comp_id };
    },
    async logout(req, res) {
      const t = readToken(req);
      if (t) await db.run('DELETE FROM sessions WHERE token = ?', digest(t));
      res.setHeader('Set-Cookie', cookie('', 0));
    },
    /** Returns { kind, id, username, name, compId } or null. Re-checked against the database on every request. */
    async identify(req) {
      const t = readToken(req);
      if (!t) return null;
      const s = await db.get('SELECT * FROM sessions WHERE token = ? AND expires_at > ?', digest(t), Date.now());
      if (!s) return null;
      if (s.kind === 'admin') {
        const a = await db.get('SELECT * FROM admins WHERE id = ?', s.user_id);
        return a && { kind: 'admin', id: a.id, username: a.username, name: a.username };
      }
      const u = await db.get('SELECT * FROM teams WHERE id = ? AND active = 1', s.user_id);
      return u && { kind: 'team', id: u.id, username: u.username, name: u.name, compId: u.comp_id, lastSeen: u.last_seen };
    },
    revoke: (kind, id) => db.run('DELETE FROM sessions WHERE kind = ? AND user_id = ?', kind, id),
  };
}
