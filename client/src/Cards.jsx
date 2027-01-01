// Result cards shared by the organisers' screen and the projector.
import { useEffect, useRef, useState } from 'react';
import { inr, price, qty, ret, signed, tone } from './format.js';

/** Counts up to a number when it first appears. */
export function Count({ value, format, animate }) {
  const [v, setV] = useState(animate ? 0 : value), raf = useRef();
  useEffect(() => {
    if (!animate) { setV(value); return; }
    const t0 = performance.now(), ms = 1300;
    const tick = (t) => { const k = Math.min(1, (t - t0) / ms); setV(value * (1 - (1 - k) ** 4)); if (k < 1) raf.current = requestAnimationFrame(tick); };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [value, animate]);
  return format(v);
}
const Arrow = ({ up }) => <svg viewBox="0 0 24 24" className="arrow" aria-hidden="true"><path d={up ? 'M12 3 22 19H2z' : 'M12 21 2 5h20z'} /></svg>;

function PriceLine({ history, up }) {
  const W = 640, H = 230, L = 14, R = 14, T = 20, B = 30, lo = Math.min(...history), hi = Math.max(...history), span = hi - lo || 1;
  const x = (i) => L + (i / Math.max(1, history.length - 1)) * (W - L - R), y = (v) => T + (1 - (v - lo) / span) * (H - T - B), d = history.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p).toFixed(1)}`).join('');
  return <svg viewBox={`0 0 ${W} ${H}`} className={`mp-line ${up ? 'up' : 'down'}`} role="img" aria-label={`Closing prices: ${history.map((p, i) => `${i ? `round ${i}` : 'start'} ${price(p)}`).join(', ')}`}>
    <path d={`${d}L${x(history.length - 1)},${H - B}L${x(0)},${H - B}z`} className="area" /><path d={d} className="stroke" pathLength="1" /><circle cx={x(history.length - 1)} cy={y(history.at(-1))} r="7" />
    {history.map((_, i) => <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === history.length - 1 ? 'end' : 'middle'}>{i ? `R${i}` : 'Start'}</text>)}</svg>;
}
function Asset({ a, animate }) {
  if (!a) return <p className="mp-none">No asset moved this way in this round.</p>;
  const up = a.change > 0;
  return <div className="mp-asset"><div className="lead"><h3>{a.name}<small>{a.symbol}</small></h3>
    <div className={`mp-big ${up ? 'up' : 'down'}`}><Arrow up={up} /><span><Count value={a.change} format={ret} animate={animate} /></span></div>
    <dl><div><dt>Previous price</dt><dd>{price(a.before)}</dd></div><div><dt>Price now</dt><dd>{price(a.after)}</dd></div><div><dt>Change</dt><dd className={tone(a.move)}>{a.move > 0 ? '+' : ''}{price(a.move)}</dd></div><div><dt>Teams long</dt><dd>{a.long}</dd></div><div><dt>Teams short</dt><dd>{a.short}</dd></div></dl></div>
    <PriceLine history={a.history} up={up} /></div>;
}
const Heat = ({ assets }) => <div className="mp-heat">{assets.map((a) => { const k = Math.min(1, Math.abs(a.change) / 0.12); return <div key={a.id} style={{ background: a.change ? `color-mix(in srgb, ${a.change > 0 ? '#0d8a4a' : '#b3262e'} ${Math.round(28 + k * 72)}%, #0d1526)` : '#1a263d' }}><b>{a.name}</b><em>{a.symbol}</em><span>{ret(a.change)}</span><small>{price(a.after)}</small></div>; })}</div>;

const Side = ({ side }) => <span className={`tag ${side === 'short' ? 'short' : 'buy'}`}>{side === 'short' ? 'Short' : 'Long'}</span>;
const Money = ({ v }) => <b className={`money ${tone(v)}`}>{signed(v)}</b>;
const extra = (r) => (r.adjust ? `includes ${signed(r.adjust)} from the round’s privilege` : null);
const list = (label, xs) => (xs.length ? `${label} ${xs.join(', ')}` : null);
/** What to say about a team, and the figure to show, for each kind of card. */
const ROW = {
  own: (r) => [<><Side side={r.side} /> {r.asset}</>, [`${qty(r.qty)} units`, r.capital ? 'with additional capital' : null, extra(r)].filter(Boolean).join(', '), <Money v={r.total} />],
  effect: (r) => [r.symbols.length ? r.symbols.join(', ') : 'No trades', r.note === 'without' ? `normal result ${signed(r.normal)}` : r.note === 'covered' ? 'Loss fully covered' : r.note === 'kept' ? 'No loss to cover' : r.note === 'late' ? 'Orders changed in final editing' : r.amount ? `${inr(r.deployed)} of ${inr(r.amount)} used` : null, r.note === 'covered' ? <b className="money up">{inr(r.total)} saved</b> : <Money v={r.total} />],
  position: (r) => [<><Side side={r.side} /> {qty(r.qty)} units</>, extra(r), <Money v={r.total} />],
  short: (r) => [<>{r.asset ?? r.symbol}, {qty(r.qty)} units</>, [`${price(r.entry)} to ${price(r.close)}`, extra(r)].filter(Boolean).join(', '), <Money v={r.total} />],
  net: (r) => [ret(r.change), r.adjust ? `Normal ${signed(r.normal)}, privileges ${signed(r.adjust)}` : null, <Money v={r.total} />],
  shield: (r) => [<><Side side={r.side} /> {r.symbol}</>, r.adjust ? `Loss of ${inr(-r.pnl)} fully covered` : `Profit of ${inr(r.pnl)} kept`, <b className="money">{r.adjust ? `${inr(r.adjust)} saved` : 'Not needed'}</b>],
  boost: (r) => [<><Side side={r.side} /> {r.symbol}</>, `Normal ${signed(r.pnl)}, total ${signed(r.total)}`, <Money v={r.adjust} />],
  capital: (r) => [`${inr(r.amount)} allocated`, `${inr(r.deployed)} deployed`, <Money v={r.total} />],
  attack: (r) => [<>Round result {signed(r.total)}</>, null, <b className="money hit">{r.target ? <><small>attacks</small> {r.target}</> : <small>choosing…</small>}</b>],
  attacked: (r) => [`Attacked by ${r.by.join(', ')}`, null, <b className="money hit">1 news card</b>],
  finale: (r) => [r.total ? `Changed orders worth ${inr(r.total)}` : 'Kept its Order Book unchanged', [list('New:', r.added), list('Reversed:', r.reversed)].filter(Boolean).join('. ') || null, r.moved ? <Move by={r.moved} /> : null],
};
const Move = ({ by }) => <span className={`mp-move ${by > 0 ? 'up' : by < 0 ? 'down' : ''}`}>{by ? <><Arrow up={by > 0} />{Math.abs(by)}</> : '–'}</span>;

function Board({ rows, animate }) {
  const low = Math.min(...rows.map((r) => r.place));
  return <table className="mp-board"><thead><tr><th>Rank</th><th className="l">Team</th><th>Portfolio value</th><th>This round</th><th>Since start</th><th>Was</th><th>Move</th></tr></thead><tbody>{rows.map((r, i) => <tr key={r.teamId} className={r.place <= 3 ? `p${r.place}` : ''} style={animate ? { '--from': r.moved, animationDelay: `${(rows.length - i) * 0.05}s` } : undefined}><th><b>{r.place}</b></th><td className="l"><strong>{r.team}</strong></td><td>{r.place === low ? <Count value={r.equity} format={inr} animate={animate} /> : inr(r.equity)}</td><td className={tone(r.change)}>{ret(r.change)}</td><td className={tone(r.cumulative)}>{ret(r.cumulative)}</td><td>{r.previous ?? '–'}</td><td><Move by={r.moved} /></td></tr>)}</tbody></table>;
}
const Emblem = ({ card }) => card.kind === 'shield' ? <svg className="emblem" viewBox="0 0 64 72" aria-hidden="true"><path d="M32 2 60 12v22c0 18-12 30-28 36C16 64 4 52 4 34V12z" /><path d="m18 36 10 10 19-21" className="tick" /></svg>
  : card.kind === 'boost' ? <span className="emblem times">{card.factor}×</span> : card.kind === 'capital' ? <span className="emblem coin">₹</span> : null;

export function CardBody({ card, animate, limit }) {
  if (card.kind === 'heat') return <Heat assets={card.assets} />;
  if (card.kind === 'asset') return <Asset a={card.asset} animate={animate} />;
  const rows = limit ? card.rows.slice(0, limit) : card.rows;
  if (card.kind === 'board') return <Board rows={rows} animate={animate} />;
  return <>{(card.totals || card.key === 'privilege') && <div className="mp-totals"><Emblem card={card} />{card.totals?.map(([k, v]) => <div key={k}><small>{k}</small><b>{v}</b></div>)}</div>}
    {!rows.length ? <p className="mp-none">{card.kind === 'attacked' ? 'No team has been attacked yet.' : 'No team qualifies in this round.'}</p> : <ol className={`mp-rows ${card.podium ? 'podium-rows' : ''} ${rows.length > 6 ? 'many' : ''} ${['up', 'down', 'crash', 'finale'].includes(card.tone) ? 'flat' : ''}`}>{rows.map((r) => { const [what, more, figure] = ROW[card.kind](r); return <li key={`${r.teamId}:${r.symbol ?? ''}:${r.side ?? ''}:${r.capital ?? ''}`} className={`p${r.place}`}><b className="place">{card.kind === 'attacked' ? '⚔' : r.place}</b><div><strong>{r.team}</strong><span>{what}{more && <small>{more}</small>}</span></div>{figure}</li>; })}</ol>}</>;
}
