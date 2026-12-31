import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error { constructor(status, data) { super(data?.error ?? 'Request failed.'); this.status = status; this.data = data ?? {}; } }
let onSignedOut = () => {};
export const setSignedOut = (fn) => { onSignedOut = fn; };

export async function api(method, url, body) {
  const raw = body instanceof ArrayBuffer;
  let res;
  try {
    res = await fetch(`/api${url}`, {
      method, headers: { 'X-Trade-Storm': '1', ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }) },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
  } catch { throw new ApiError(0, { error: 'No connection. Check your internet and try again.' }); }
  const data = await res.json().catch(() => null);
  if (!res.ok) { if (res.status === 401 && url !== '/login') onSignedOut(); throw new ApiError(res.status, data); }
  return data;
}

/**
 * Keeps one role-scoped view in step with the server: a light pulse every couple of seconds, a refetch when the
 * version changes, and an immediate catch-up when the tab wakes or the network returns.
 */
export function useLive(stateUrl, pulseUrl) {
  const [state, setState] = useState(null), [online, setOnline] = useState(null), [linked, setLinked] = useState(true), [error, setError] = useState(null);
  const offset = useRef(0), version = useRef(null), clock = useRef({}), kick = useRef(() => {});
  useEffect(() => {
    let alive = true, timer, busy = false, again = false, fails = 0;
    setState(null); version.current = null;
    const sync = (d, t0) => { const c = d.competition ?? d; offset.current = c.serverNow - (t0 + Date.now()) / 2; clock.current = c; };
    const load = async () => { const t0 = Date.now(), d = await api('GET', stateUrl); if (!alive) return; sync(d, t0); version.current = d.version; setState(d); };
    const beat = async () => {
      clearTimeout(timer);
      if (busy) { again = true; return; }
      busy = true;
      try {
        if (version.current === null) await load();
        else {
          const t0 = Date.now(), p = await api('GET', pulseUrl);
          if (!alive) return;
          sync(p, t0); if (p.online) setOnline(p.online);
          if (p.version !== version.current) await load();
        }
        fails = 0; setLinked(true); setError(null);
      } catch (e) { fails++; if (alive) { if (e.status === 0 || e.status >= 500) { if (fails > 1) setLinked(false); } setError(e.message); } }
      busy = false;
      if (!alive) return;
      const c = clock.current, left = c.status === 'running' && c.endsAt ? c.endsAt - (Date.now() + offset.current) : Infinity;
      let wait = fails ? Math.min(1000 * fails, 5000) : document.hidden ? 8000 : 2000;
      if (!fails && left < wait) wait = Math.max(left + 150, 600); // be there when the phase ends
      if (again) { again = false; wait = 0; }
      timer = setTimeout(beat, wait);
    };
    kick.current = beat;
    const wake = () => { if (!document.hidden) beat(); };
    document.addEventListener('visibilitychange', wake); window.addEventListener('online', beat);
    beat();
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', beat); };
  }, [stateUrl, pulseUrl]);
  const refresh = useCallback(() => kick.current(), []);
  return { state, online, linked, error, refresh, serverTime: () => Date.now() + offset.current };
}

/** Loads an address, and loads it again whenever the version changes. */
export function useFetch(url, version) {
  const [d, set] = useState(null);
  useEffect(() => { let on = true; api('GET', url).then((x) => on && set(x)).catch(() => {}); return () => { on = false; }; }, [url, version]);
  return d;
}
