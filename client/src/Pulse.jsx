// Market Pulse: the organisers' analytics, commentary and remote control for the projector.
import { useState } from 'react';
import { useFetch } from './api.js';
import { CardBody } from './Cards.jsx';
import { Stage } from './Projector.jsx';
import { Act, Empty, Form, Modal, Panel } from './ui.jsx';

const ORD = ['', 'first', 'second', 'third'];
const SECTIONS = [[1, 'Market Heat Map'], [2, 'Position Movers'], [3, 'Overall Team Movers'], [4, 'Round Highlights'], [5, 'Attacks for the Next Round']];
const SOUNDS = [['card', 'Event card'], ['up', 'Positive shock'], ['down', 'Negative shock'], ['crash', 'Market crash'], ['double', 'Double Down'], ['round', 'Round change']];
export default function Pulse({ A, s, c, post }) {
  const [pick, setPick] = useState(null), day = pick ?? c.closedDay, p = useFetch(`${A}/pulse${day ? `?day=${day}` : ''}`, s.version), [custom, setCustom] = useState(false);
  if (!p) return <Empty>Loading Market Pulse…</Empty>;
  const st = p.state, act = (op, x = {}) => post('/projector', { op, ...x }), link = `${window.location.origin}/projector#${p.key}`, mine = st.day === day, shown = st.shown[day] ?? {};
  const rounds = Array.from({ length: c.days }, (_, i) => i + 1), presets = p.presets.filter((x) => x.key === 'attack' || s.rounds.some((r) => r.mechanic === x.key && (r.mechanic !== 'finale' || r.switch.on)));
  return <>
    <div className="pulse-head"><h1>TRADE STORM: MARKET PULSE<small>Only organisers see this page. The projector shows only what you reveal.</small></h1>
      {c.closedDay > 0 && <div className="seg" role="group" aria-label="Round">{rounds.map((d) => <button key={d} type="button" disabled={d > c.closedDay} title={d > c.closedDay ? 'Not settled yet' : undefined} aria-pressed={d === day} onClick={() => setPick(d)}>Round {d}</button>)}</div>}</div>
    <div className="pulse-top">
      <div><Stage f={p.frame} preview /></div>
      <Panel title="Projector" actions={st.frozen ? <span className="pill warn">Frozen</span> : <span className="pill on">Following you</span>}>
        <div className="row"><a className="btn primary" href={link} target="_blank" rel="noreferrer">Open projector screen</a><Act run={() => navigator.clipboard.writeText(link)}>Copy link</Act><span className="muted small">Drag that window to the projector and press F11.</span></div>
        <div className="row"><Act aria-pressed={st.mode === 'waiting'} run={() => act('waiting')}>Waiting screen</Act>{st.day > 0 && st.mode !== 'cards' && <Act run={() => act('cards')}>Back to results</Act>}<Act className={st.frozen ? 'go' : ''} run={() => act('freeze', { on: !st.frozen })}>{st.frozen ? 'Unfreeze and show changes' : 'Freeze the screen'}</Act><Act confirm="Hide everything and start again?" run={() => act('reset')}>Reset presentation</Act></div>
        <div className="row"><Act run={() => act('layout', { layout: st.layout === 'grid' ? 'focus' : 'grid' })}>{st.layout === 'grid' ? 'Show one card at a time' : 'Show all revealed cards'}</Act><Act disabled={!mine} run={() => act('ticker', { on: st.ticker !== day })}>{st.ticker === day && day ? 'Hide price ticker' : 'Reveal price ticker'}</Act><Act run={() => act('animate', { on: !st.animate })}>{st.animate ? 'Turn animations off' : 'Turn animations on'}</Act></div>
        <div className="row"><span className="muted">Announce:</span>{presets.map((x) => <Act key={x.key} confirm={`Show “${x.title}”?`} run={() => act('announce', { preset: x.key })}>{x.title}</Act>)}<button type="button" onClick={() => setCustom(true)}>Your own message</button></div>
        <div className="row"><span className="muted">Announce a round:</span>{rounds.slice(0, 3).map((d) => <Act key={d} aria-label={`Announce round ${d}`} confirm={`Show “ROUND ${d}”?`} run={() => act('announce', { round: d })}>Round {d}</Act>)}</div>
      </Panel>
    </div>
    <Sounds sound={st.sound} act={act} />
    {p.data && p.data.day !== day ? <Empty>Loading round {day}…</Empty> : !p.data ? <Panel title="Results"><Empty>Results appear here once you have settled the first round.</Empty></Panel> : <>
      {!mine && <div className="banner go"><strong>Round {day} is not on the projector</strong><span>{st.day ? `It is set to round ${st.day}.` : 'No round is set yet.'} Nothing is revealed by switching.</span><Act className="primary" run={async () => { await act('day', { day }); }}>Use round {day}</Act></div>}
      {SECTIONS.filter(([n]) => n < 5 || p.data.cards.some((x) => x.section === n)).map(([n, title]) => <section key={n} className="pulse-part" aria-label={title}>{n > 1 && <h2>{title}</h2>}<div className="pulse-grid">{p.data.cards.filter((x) => x.section === n).map((x) => <PulseCard key={x.key} x={x} {...{ st, shown, mine, act }} />)}</div></section>)}
      <details className="pulse-more"><summary>More cards for the projector</summary><div className="pulse-grid">{p.data.cards.filter((x) => !x.section).map((x) => <PulseCard key={x.key} x={x} {...{ st, shown, mine, act }} />)}</div></details>
      <Commentary key={day + p.commentary.map((l) => l.id).join()} day={day} lines={p.commentary} live={st.lines[day] ?? []} mine={mine} act={act} post={post} />
    </>}
    {custom && <Modal title="Your own message" onClose={() => setCustom(false)}><Form submit="Show on projector" fields={[{ key: 'title', label: 'Headline' }, { key: 'text', label: 'Text', type: 'textarea', rows: 3, hint: 'One sentence per line.' }]} onSubmit={(v) => act('announce', v)} onDone={() => setCustom(false)} /></Modal>}
  </>;
}
/** One card: this round's figures for the organisers, and the buttons that put it on the projector. */
function PulseCard({ x, st, shown, mine, act }) {
  const n = shown[x.key] ?? 0, all = x.rows ? x.show : x.kind === 'asset' && !x.asset ? 0 : 1, next = all - n;
  return <section className={`panel pulse-card t-${x.tone} ${['board', 'heat'].includes(x.kind) || x.key === 'privilege' ? 'wide' : ''}`}>
    <header><h2>{x.title}</h2><div className="row">{n > 0 && <span className="on">{x.rows && n < all ? `${n} of ${all} on screen` : 'Revealed'}</span>}
      {all === 0 ? <span className="muted small">Nothing to reveal</span> : <>{n < all && <Act className="primary" disabled={!mine} run={() => act('reveal', { card: x.key })}>{x.rows ? (ORD[next] && !x.whole ? `Reveal ${ORD[next]} place` : `Reveal next (${next} left)`) : 'Reveal'}</Act>}{x.rows && n < all && all > 1 && <Act disabled={!mine} run={() => act('reveal', { card: x.key, all: true })}>Reveal all</Act>}{n > 0 && (st.focus !== x.key || x.section === 5) && <Act disabled={!mine} run={() => act('focus', { card: x.key })}>{st.focus === x.key ? 'Update the screen' : 'Show'}</Act>}{n > 0 && <Act disabled={!mine} run={() => act('hide', { card: x.key })}>Hide</Act>}</>}</div></header>
    <div className="body"><div className="scroll-x"><CardBody card={x} limit={x.rows && !x.whole ? x.show : undefined} /></div></div></section>;
}
/** Sound effects play on the projector screen only, once, when something is revealed. */
function Sounds({ sound, act }) {
  const [level, setLevel] = useState(null), shown = level ?? Math.round(sound.volume * 100), keep = () => level !== null && act('sound', { volume: level / 100 }).then(() => setLevel(null));
  return <Panel title="Sound effects" className="sounds" actions={<span className={`pill ${sound.on && !sound.muted ? 'on' : 'off'}`}>{!sound.on ? 'Disabled' : sound.muted ? 'Muted' : 'On'}</span>}>
    <div className="row"><Act disabled={!sound.on} run={() => act('sound', { muted: !sound.muted })}>{sound.muted ? 'Unmute' : 'Mute'}</Act><label className="inline">Volume <input type="range" min="0" max="100" step="5" value={shown} disabled={!sound.on} onChange={(e) => setLevel(Number(e.target.value))} onPointerUp={keep} onKeyUp={keep} onBlur={keep} /> {shown}%</label><Act run={() => act('sound', { on: !sound.on })}>{sound.on ? 'Disable sound effects' : 'Enable sound effects'}</Act></div>
    <div className="row"><span className="muted">Play now:</span>{SOUNDS.map(([k, l]) => <Act key={k} disabled={!sound.on || sound.muted} run={() => act('cue', { name: k })}>{l}</Act>)}</div>
    <p className="muted small">Sounds come from the projector screen. Click once on that screen after opening it, because browsers stay silent until then.</p>
  </Panel>;
}
function Commentary({ day, lines, live, mine, act, post }) {
  const [on, setOn] = useState(live), [text, setText] = useState({}), [add, setAdd] = useState(''), send = (b) => post('/commentary', { day, ...b });
  return <Panel title={`Commentary for round ${day}`} actions={<><Act confirm="Replace all these lines?" run={() => send({ op: 'regenerate' })}>Write again</Act><Act className="primary" disabled={!mine || !on.length} run={() => act('commentary', { ids: on })}>Reveal ticked lines</Act>{live.length > 0 && <Act disabled={!mine} run={() => act('hide', { card: 'commentary' })}>Hide</Act>}</>}>
    {lines.map((l) => { const v = text[l.id] ?? l.text; return <div key={l.id} className="comment"><input type="checkbox" aria-label="Include this line" checked={on.includes(l.id)} onChange={() => setOn(on.includes(l.id) ? on.filter((x) => x !== l.id) : [...on, l.id])} /><input type="text" aria-label="Commentary line" value={v} onChange={(e) => setText({ ...text, [l.id]: e.target.value })} /><div className="row">{v !== l.text && <Act className="primary" run={() => send({ op: 'edit', id: l.id, text: v })}>Save</Act>}{live.includes(l.id) && <span className="up small">On screen</span>}<Act confirm="Delete?" run={() => send({ op: 'delete', id: l.id })}>Delete</Act></div></div>; })}
    <div className="comment"><span /><input type="text" aria-label="New line" placeholder="Add your own line" value={add} onChange={(e) => setAdd(e.target.value)} /><Act disabled={!add.trim()} run={() => send({ op: 'add', text: add })} onDone={() => setAdd('')}>Add</Act></div>
    <p className="muted small">Written from this round’s real results. Nothing is shown to anyone until you reveal it.</p>
  </Panel>;
}
