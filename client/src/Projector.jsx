// The big screen. It polls one read-only address with the link's key and draws whatever organisers have released.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CardBody } from './Cards.jsx';
import { price, ret } from './format.js';
import { playSound, soundReady, wakeSound } from './sound.js';
import './pulse.css';

export default function Projector() {
  const [f, setF] = useState(null), [audio, setAudio] = useState(null), [awake, setAwake] = useState(true), [error, setError] = useState(null), key = window.location.hash.slice(1);
  useEffect(() => {
    let on = true, timer, rev, heard, round;
    /** Plays what is new since the last look. The first look after opening or refreshing the page only takes note. */
    const listen = (a) => {
      const fresh = heard !== undefined && a.cue.id > heard && !a.cue.late ? a.cue.name : round !== undefined && a.round > round ? 'round' : null;
      heard = a.cue.id; round = a.round; setAudio(a); setAwake(soundReady());
      if (fresh && a.on && !a.muted) playSound(fresh, a.volume);
    };
    const wake = () => wakeSound().then((ok) => on && setAwake(ok)); wake();
    window.addEventListener('pointerdown', wake); window.addEventListener('keydown', wake);
    const beat = async () => {
      try {
        const r = await fetch('/api/projector', { headers: { 'X-Projector': key }, signal: AbortSignal.timeout(8000) }), d = await r.json().catch(() => null);
        if (!on) return;
        if (r.status === 404) setError(d?.error); else if (r.ok) { setError(null); listen(d.audio); if (d.rev !== rev) { rev = d.rev; setF(d); } }
      } catch { /* keep the last picture on screen until the connection returns */ }
      if (on) timer = setTimeout(beat, 1000);
    };
    beat(); document.title = 'Trade Storm';
    return () => { on = false; clearTimeout(timer); window.removeEventListener('pointerdown', wake); window.removeEventListener('keydown', wake); };
  }, [key]);
  if (error || !f) return <main className="stage"><p className="mp-none">{error ?? 'Connecting…'}</p></main>;
  return <><Stage f={f} />{audio?.on && !audio.muted && !awake && <button type="button" className="wake">Click anywhere to turn sound on</button>}</>;
}

export function Stage({ f, preview }) {
  const full = () => { if (!preview) (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())?.catch?.(() => {}); };
  const grid = f.layout === 'grid', cards = f.cards ?? [], focus = cards.find((c) => c.key === f.focus), lines = f.lines ?? [], showLines = lines.length > 0 && (grid || f.focus === 'commentary');
  const blank = f.mode === 'waiting' || (f.mode === 'cards' && !cards.length && !lines.length);
  return <main className={`stage ${f.animate ? 'moving' : 'still'} ${preview ? 'mini' : ''}`} onDoubleClick={full}>
    <header><div className="mark">TRADE STORM</div>{f.mode === 'cards' && f.day ? <div className="which">Round {f.day}<strong>{f.theme}</strong></div> : <span />}<div className="org">SIGFi, IIM Lucknow</div></header>
    {f.mode === 'announce' ? <section key={f.announce.title + f.announce.lines.join()} className={`announce a-${f.announce.style}`}><h1>{f.announce.title}</h1>{f.announce.lines.map((l) => <p key={l}>{l}</p>)}</section>
      : blank ? <section className="wait"><h1>TRADE STORM</h1><p>{f.mode === 'cards' ? `Round ${f.day} results are coming up` : 'The market will be back shortly'}</p><Waves /></section>
        : grid ? <section className="tiles">{cards.map((c) => <Tile key={c.key} c={c} f={f} />)}{showLines && <Lines lines={lines} />}</section>
          : <section className="solo">{showLines ? <Lines lines={lines} /> : focus ? <Tile key={focus.key} c={focus} f={f} /> : <div className="wait"><h1>ROUND {f.day}</h1><p>{f.theme}</p><Waves /></div>}</section>}
    {f.mode === 'cards' && f.ticker && <Ticker items={f.ticker} still={!f.animate} />}
  </main>;
}
/** Shrinks a card that is taller than the screen, so that a long list is never cut off. */
function useFit(on, content) {
  const ref = useRef();
  useLayoutEffect(() => {
    const el = ref.current, box = el?.parentElement; if (!on || !box) return;
    const fit = () => { const css = getComputedStyle(box), room = box.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom); let k = 1; for (let i = 0; i < 6; i++) { el.style.fontSize = `calc(var(--size) * ${k})`; if (el.offsetHeight <= room) break; k *= Math.max(0.5, (room / el.offsetHeight) * 0.98); } };
    fit(); const watch = new ResizeObserver(fit); watch.observe(box); return () => watch.disconnect();
  }, [on, content]);
  return ref;
}
const Tile = ({ c, f }) => <article ref={useFit(f.layout !== 'grid', f.rev)} className={`tile t-${c.tone} k-${c.kind}`}><h2>{c.title}</h2><CardBody card={c} animate={f.animate} /></article>;
const Lines = ({ lines }) => <article className="tile lines"><h2>Market Commentary</h2>{lines.map((l, i) => <p key={l} style={{ animationDelay: `${i * 0.35}s` }}>{l}</p>)}</article>;
const Waves = () => <svg className="waves" viewBox="0 0 1200 160" preserveAspectRatio="none" aria-hidden="true"><path d="M0 110 60 96 120 118 180 70 240 88 300 52 360 84 420 60 480 104 540 76 600 92 660 40 720 66 780 30 840 74 900 48 960 82 1020 36 1080 58 1140 22 1200 44" pathLength="1" /></svg>;
function Ticker({ items, still }) {
  const row = (k) => <div key={k} aria-hidden={k > 0}>{items.map((a) => <span key={a.symbol}><b>{a.symbol}</b> {price(a.price)} <i className={a.change > 0 ? 'up' : a.change < 0 ? 'down' : ''}>{a.change > 0 ? '▲' : a.change < 0 ? '▼' : ''} {ret(a.change)}</i></span>)}</div>;
  return <footer className={`tape ${still ? 'still' : ''}`}>{row(0)}{!still && row(1)}</footer>;
}
