// Round management: what each round is, its privileges, prices, settlement and release.
import { useState } from 'react';
import { PHASES, PHASE_INDEX } from '../../shared/phases.js';
import { api } from './api.js';
import { Act, Empty, Form, Modal, Panel } from './ui.jsx';
import { inr, pct, price, signed, tone } from './format.js';

const TONE = { Upcoming: 'off', 'Results Released': 'on', Settled: 'warn', 'Awaiting Settlement': 'warn' };
/** The one button that moves the competition on, whatever it is waiting for. */
export function NextStep({ A, s, c, post }) {
  const [preview, setPreview] = useState(null), at = PHASE_INDEX[c.phase], last = at === PHASES.length - 1, manual = c.config.manualResults, key = `${c.day}${c.phase}${c.releasedDay}`;
  const next = last ? (c.day === c.days ? 'Finish competition' : `Start Day ${c.day + 1}`) : PHASES[at + 1]?.action, early = c.phase === 'INITIAL_ORDERS' || c.phase === 'FINAL_EDIT';
  if (manual && c.phase === 'MARKET_OPEN') return <><Act key={key} className="primary big" run={async () => setPreview(await api('GET', `${A}/settlement`))}>Preview settlement</Act>{preview && <Settlement p={preview} post={post} onClose={() => setPreview(null)} />}</>;
  if (manual && last && c.releasedDay < c.day) return <Act key={key} className="primary big" confirm="Show every team its results?" run={() => post('/release', { day: c.day })}>Release results to teams</Act>;
  return <Act key={key} className="primary big" run={() => post('/advance', { day: c.day, phase: c.phase })} confirm={early && c.status === 'running' ? `Close this window early? ${next}` : last && c.day === c.days ? 'Finish for good?' : undefined}>{next}</Act>;
}
const KIND = { shield: 'covered', multiplier: 'extra', capital_profit: 'additional capital', capital_loss_recorded: 'additional capital, recorded' };
function Settlement({ p, post, onClose }) {
  return <Modal wide title={`Settlement preview, round ${p.day}: ${p.theme}`} onClose={onClose}>
    <p>Nothing has been booked yet. Check the closing prices and results, then confirm. A round can be settled only once, and its prices are then final.</p>
    <div className="scroll"><table className="grid"><thead><tr><th>Rank</th><th className="l">Team</th><th>Value before</th><th>Normal P&L</th><th className="l">Privileges</th><th>Net P&L</th><th>Value after</th></tr></thead><tbody>{p.rows.map((r) => <tr key={r.teamId}><th>{r.rank}</th><td className="l">{r.name}</td><td>{inr(r.before)}</td><td className={tone(r.normal)}>{signed(r.normal)}</td><td className="l wrap">{r.adjustments.map((a) => `${a.symbol ? `${a.symbol} ` : ''}${KIND[a.kind]} ${signed(a.kind.startsWith('capital') ? a.base : a.amount)}`).join('; ') || '–'}{r.due > 0 && `; ${inr(r.due)} earlier loss taken from cash`}</td><td className={tone(r.net)}>{signed(r.net)}</td><td className="strong">{inr(r.after)}</td></tr>)}</tbody></table></div>
    <h3>Closing prices</h3><div className="scroll"><table className="grid"><thead><tr><th>Asset</th><th>Previous</th><th>Closing</th><th>Change</th></tr></thead><tbody>{p.prices.map((a) => <tr key={a.symbol}><th>{a.symbol}<small>{a.name}</small></th><td>{price(a.before)}</td><td>{price(a.after)}</td><td className={tone(a.after - a.before)}>{pct((a.after / a.before - 1) * 100)}</td></tr>)}</tbody></table></div>
    <div className="row"><Act className="primary big" confirm="Settle this round for good?" run={() => post('/settle', { day: p.day, fingerprint: p.fingerprint })} onDone={onClose}>Confirm settlement</Act><button type="button" className="quiet" onClick={onClose}>Go back</button></div>
  </Modal>;
}

function ClosingPrices({ s, c, post }) {
  const day = c.closedDay + 1, [edit, setEdit] = useState({}), [later, setLater] = useState(null), dirty = Object.keys(edit).length;
  if (day > c.days || c.status === 'finished') return null;
  const save = async () => { const r = await post('/prices', { reason: `Round ${day} closing prices`, prices: Object.entries(edit).map(([a, v]) => ({ assetId: Number(a), day, price: v })) }, 'PUT'); setEdit({}); setLater(r?.later ?? []); };
  return <Panel flush title={`Closing prices for round ${day}`} actions={dirty > 0 && <Act className="primary" run={save}>Save {dirty} price{dirty > 1 ? 's' : ''}</Act>}>
    <p className="note">Change any price until you confirm this round’s settlement. Each can be at most 20% above or below the previous close. Teams see them only when you release the results.</p>
    {later?.length > 0 && <ul className="msgs warn"><li>Later rounds now need new prices too. Set them before you settle those rounds.</li>{later.slice(0, 5).map((x) => <li key={x}>{x}</li>)}</ul>}
    <table className="grid matrix"><thead><tr><th>Asset</th><th>Previous close</th><th>Closing price</th><th>Change</th></tr></thead><tbody>{s.assets.map((a) => { const v = edit[a.id] ?? (a.prices[day] ?? 0) / 100, ch = (Number(v) * 100) / a.prices[day - 1] - 1; return <tr key={a.id}><th>{a.symbol}<small>{a.name}</small></th><td>{price(a.prices[day - 1])}</td><td><input inputMode="decimal" aria-label={`${a.symbol} closing price`} className={a.id in edit ? 'edited' : ''} value={v} onChange={(e) => setEdit({ ...edit, [a.id]: e.target.value })} /></td><td className={Math.abs(ch) > 0.2 ? 'over' : tone(ch)}>{pct(ch * 100)}</td></tr>; })}</tbody></table>
  </Panel>;
}

/** When the next round hands out capital, asks for every team's amount in one window. */
export function CapitalPrompt({ s, c, post }) {
  const [show, setShow] = useState(false), r = s.rounds.find((x) => x.grants && !x.begun && (x.day === c.day || x.day === c.day + 1));
  if (!r || !['running', 'paused'].includes(c.status)) return null;
  const set = r.grants.filter((g) => g.active), total = set.reduce((q, g) => q + g.amount, 0);
  return <div className="banner go"><strong>Round {r.day} is {r.theme}</strong><span>{set.length ? `${set.length} team${set.length > 1 ? 's' : ''} will get ${inr(total)} in total.` : 'No team has an amount yet.'} Set the amounts before its initial orders open.</span><button type="button" className="primary" onClick={() => setShow(true)}>{set.length ? 'Change amounts' : 'Choose amounts for each team'}</button>
    {show && <Modal wide title={`${r.theme} for round ${r.day}`} onClose={() => setShow(false)}><Grants s={s} r={r} post={post} onSaved={() => setShow(false)} /></Modal>}</div>;
}
function Grants({ s, r, post, onSaved }) {
  const [edit, setEdit] = useState({}), by = Object.fromEntries(r.grants.map((g) => [g.teamId, g])), dirty = Object.keys(edit).length, teams = s.teams.filter((t) => t.active);
  const value = (t) => edit[t.id] ?? { amount: by[t.id] ? String(by[t.id].amount / 100) : '', on: by[t.id]?.active ?? true }, total = teams.reduce((q, t) => { const v = value(t); return q + (v.on ? Math.round((Number(v.amount) || 0) * 100) : 0); }, 0);
  const save = async () => { await post('/capital', { day: r.day, grants: Object.entries(edit).map(([t, e]) => ({ teamId: Number(t), amount: Number(e.amount) > 0 ? Math.round(Number(e.amount) * 100) : null, active: e.on })) }, 'PUT'); setEdit({}); onSaved?.(); };
  return <Panel flush title={`${r.theme}: how much each team gets (round ${r.day})`} actions={<><span className="muted">Total {inr(total)}</span>{!r.begun && <button type="button" onClick={() => setEdit(Object.fromEntries(teams.map((t) => [t.id, { amount: String(r.amount / 100), on: true }])))}>Fill {inr(r.amount)} for all</button>}{dirty > 0 && !r.begun && <><button type="button" className="quiet" onClick={() => setEdit({})}>Undo</button><Act className="primary" run={save}>Save amounts</Act></>}</>}>
    <p className="note">{r.begun ? 'The round has begun, so amounts are final.' : 'Type an amount beside each team that earned it and save once. Leave the others empty. You can change this until the round’s initial orders open.'} Only teams with an amount see it. They keep any profit. A loss counts on the leaderboard at once and is taken from their cash after the last round.</p>
    <table className="grid"><thead><tr><th>Team</th><th>Amount (₹)</th><th>Active</th><th>Deployed</th><th>Profit or loss</th></tr></thead><tbody>{teams.map((t) => { const g = by[t.id], v = value(t), set = (x) => setEdit({ ...edit, [t.id]: { ...v, ...x } }); return <tr key={t.id} className={t.id in edit ? 'touched' : ''}><th>{t.name}</th><td><input inputMode="decimal" className="amount" placeholder="None" aria-label={`${t.name} amount`} disabled={r.begun} value={v.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^\d.]/g, ''), on: true })} />{Number(v.amount) > 0 && <small className="lim">{inr(Number(v.amount) * 100)}</small>}</td><td><input type="checkbox" aria-label={`${t.name} active`} disabled={r.begun || !(Number(v.amount) > 0)} checked={Number(v.amount) > 0 && v.on} onChange={(e) => set({ on: e.target.checked })} /></td><td>{g?.deployed ? inr(g.deployed) : '–'}</td><td className={tone(g?.pnl)}>{g?.pnl == null ? '–' : signed(g.pnl)}</td></tr>; })}</tbody></table>
  </Panel>;
}
function RuleSwitch({ c, r, post }) {
  const at = PHASE_INDEX[c.phase], here = c.day === r.day && ['running', 'paused'].includes(c.status), can = here && at >= PHASE_INDEX.INTENT_LOCKED && at <= PHASE_INDEX.FINAL_EDIT, on = r.switch.on;
  return <Panel title={r.switch.title} actions={<span className={`pill ${on ? 'on' : 'off'}`}>{on ? 'ON' : 'OFF'}</span>}>
    <p>{r.switch.text}</p>
    {!on ? <Act className="primary" disabled={!can} confirm="Switch on for all teams now?" run={() => post('/unlock', { day: r.day, on: true })}>Switch on</Act> : at < PHASE_INDEX.FINAL_EDIT && here ? <Act confirm="Teams have already been told. Switch off?" run={() => post('/unlock', { day: r.day, on: false })}>Switch off</Act> : null}
    {!on && !can && <p className="muted small">Available in round {r.day}, from the moment initial orders close until final orders lock.</p>}
  </Panel>;
}

export default function Rounds({ A, s, c, post }) {
  const [edit, setEdit] = useState(null), going = c.status === 'running' || c.status === 'paused', now = s.rounds.find((r) => r.day === c.day);
  const fields = (r) => [{ key: 'theme', label: 'Theme' }, ...(r.begun ? [] : [{ key: 'mechanic', label: 'Special mechanic', type: 'select', options: Object.entries(s.mechanics) }, ...(r.maxPicks ? [{ key: 'maxPicks', label: 'Positions a team can select', type: 'number', min: 1 }] : []), ...(r.factor ? [{ key: 'factor', label: 'Multiply profit and loss by', type: 'number', min: 1, step: '0.1' }] : []),
    ...(r.mechanic === 'capital' ? [{ key: 'amount', label: 'Usual amount per team (₹)', type: 'number', min: 1 }, { key: 'maxAssetPct', label: 'Largest position in one asset (% of the amount)', type: 'number', min: 0, hint: '0 means no limit.' }, { key: 'allowShort', label: 'Teams may short with it', type: 'checkbox' }] : [])])];
  const pack = (r, v) => { const same = v.mechanic === r.mechanic, n = (k) => (same && v[k] !== undefined ? { [k]: Number(v[k]) } : {}); return r.begun ? { theme: v.theme } : { theme: v.theme, mechanic: v.mechanic, ...n('maxPicks'), ...n('factor'), ...n('maxAssetPct'), ...(same && r.mechanic === 'capital' ? { amount: Math.round(Number(v.amount) * 100), allowShort: !!v.allowShort } : {}) }; };
  return <>
    <CapitalPrompt s={s} c={c} post={post} />
    {going && <Panel title={`Round ${c.day}: ${now.theme}`} actions={<span className={`pill ${TONE[now.status] ?? 'on'}`}>{now.status}</span>}>
      <div className="row controls"><NextStep A={A} s={s} c={c} post={post} />{c.closedDay === c.day && c.releasedDay === c.day && !now.locked && c.config.manualResults && <Act confirm="Block corrections to this round?" run={() => post('/lock', { day: c.day })}>Lock this round</Act>}{c.status === 'paused' && <span className="muted">The clock is paused. Resume it in Market control.</span>}</div>
      <p className="muted small">{now.status === 'Awaiting Settlement' ? 'Trades are done. The clock waits here until you confirm the settlement.' : now.status === 'Settled' ? 'Teams still see their old portfolios. You can reveal results on the projector first, then release them here.' : now.status === 'Results Released' ? now.locked ? 'This round is locked. Start the next one when you are ready.' : 'Teams can see their results. Start the next round when you are ready; that also locks this one.' : 'Initial and final orders open and close with the timer, or sooner with the button.'}</p>
    </Panel>}
    <Panel flush title="All rounds"><table className="grid"><thead><tr><th>Round</th><th className="l">Theme</th><th className="l">Special mechanic</th><th className="l">Status</th><th>Actions</th></tr></thead><tbody>{s.rounds.map((r) => <tr key={r.day} className={r.day === c.day ? 'me' : ''}><th>{r.day}</th><td className="l">{r.theme}</td><td className="l">{s.mechanics[r.mechanic]}{r.factor ? ` (${r.factor}×, up to ${r.maxPicks})` : r.maxPicks > 1 ? ` (up to ${r.maxPicks})` : ''}</td><td className="l"><span className={`pill ${TONE[r.status] ?? 'on'}`}>{r.status}{r.locked ? ', locked' : ''}</span></td><td><button type="button" onClick={() => setEdit(r)}>Edit</button></td></tr>)}</tbody></table><p className="note">Teams see a round’s special card only during that round. They are never shown the theme of a crash or of the last round in advance.</p></Panel>
    {s.rounds.filter((r) => r.mechanic === 'finale').map((r) => <RuleSwitch key={r.day} c={c} r={r} post={post} />)}
    {s.rounds.filter((r) => r.grants).map((r) => <Grants key={r.day} s={s} r={r} post={post} />)}
    {going && <ClosingPrices key={c.closedDay} s={s} c={c} post={post} />}
    {!going && c.status === 'setup' && <Panel title="Round controls"><Empty>The controls for opening orders, settling and releasing results appear here once the competition starts.</Empty></Panel>}
    {edit && <Modal title={`Round ${edit.day}`} onClose={() => setEdit(null)}><Form submit="Save round" initial={{ ...edit, amount: edit.amount && edit.amount / 100 }} fields={fields(edit)} onSubmit={(v) => post(`/rounds/${edit.day}`, pack(edit, v), 'PATCH')} onDone={() => setEdit(null)} /></Modal>}
  </>;
}
