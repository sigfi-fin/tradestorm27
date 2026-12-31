import { StrictMode, Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, setSignedOut } from './api.js';
import { Brand } from './ui.jsx';
import Team from './Team.jsx';
import './styles.css';

const Admin = lazy(() => import('./Admin.jsx')), Projector = lazy(() => import('./Projector.jsx'));

function Login({ onIn, note }) {
  const [u, setU] = useState(''), [p, setP] = useState(''), [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  const go = async (e) => { e.preventDefault(); setBusy(true); setErr(null); try { onIn(await api('POST', '/login', { username: u.trim(), password: p.trim() })); } catch (x) { setErr(x.message); setBusy(false); } };
  return (
    <main className="login">
      <Brand big />
      <form onSubmit={go} className="form">
        <label><span>Username</span><input autoFocus autoComplete="username" autoCapitalize="none" value={u} onChange={(e) => setU(e.target.value)} required /></label>
        <label><span>Password</span><input type="password" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} required /></label>
        {(err || note) && <p className="err" role="alert">{err ?? note}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <small>Teams sign in with the credentials issued by SIGFi.</small>
      </form>
    </main>
  );
}
function App() {
  const [me, setMe] = useState(undefined), [note, setNote] = useState(null);
  useEffect(() => { setSignedOut(() => setMe((m) => { if (m) setNote('You have been signed out. Please sign in again.'); return null; })); api('GET', '/me').then(setMe).catch((e) => { setMe(null); if (e.status !== 401) setNote(e.message); }); }, []);
  if (me === undefined) return <main className="login"><Brand big /></main>;
  if (!me) return <Login note={note} onIn={(m) => { setNote(null); setMe(m); }} />;
  const signOut = async () => { await api('POST', '/logout', {}).catch(() => {}); setNote(null); setMe(null); };
  return me.kind === 'admin' ? <Admin me={me} onSignOut={signOut} /> : <Team onSignOut={signOut} />;
}
createRoot(document.getElementById('root')).render(<StrictMode><Suspense fallback={<main className="login"><Brand big /></main>}>{window.location.pathname === '/projector' ? <Projector /> : <App />}</Suspense></StrictMode>);
