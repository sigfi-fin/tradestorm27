// Vercel entry point: one function serves every /api route. Static files come from Vercel's CDN.
import { boot } from '../server/boot.js';

let ready;
export default async function handler(req, res) {
  try {
    ready ??= boot({ hosted: true });
    const { app } = await ready;
    // Drop Vercel's own request helpers so that Express's are the only ones in play.
    for (const k of ['body', 'query', 'cookies']) delete req[k];
    for (const k of ['status', 'send', 'json', 'redirect']) delete res[k];
    app(req, res);
  } catch (e) {
    ready = undefined; // try again on the next request, e.g. while a paused database wakes up
    console.error('Start-up failed:', e.message);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'The database is not reachable. Organisers: check DATABASE_URL and that the Supabase project is not paused.' }));
  }
}
