// Fictional sample data for sandboxes. Every figure and headline here is invented.
const ASSETS = [
  // symbol, name, class, description, Day 0..7 prices in rupees
  ['RELI', 'Reliance (sample)', 'Indian equities', 'Energy, retail and telecom conglomerate', [2500, 2540, 2610, 2570, 2655, 2720, 2690, 2785]],
  ['TCSX', 'TCS (sample)', 'Indian equities', 'IT services exporter', [3800, 3745, 3690, 3780, 3850, 3795, 3910, 3960]],
  ['HDFB', 'HDFC Bank (sample)', 'Indian equities', 'Private-sector bank', [1650, 1672, 1648, 1690, 1735, 1760, 1722, 1748]],
  ['SUNP', 'Sun Pharma (sample)', 'Indian equities', 'Pharmaceutical manufacturer', [1500, 1488, 1535, 1580, 1562, 1610, 1655, 1630]],
  ['TATM', 'Tata Motors (sample)', 'Indian equities', 'Passenger and commercial vehicles', [900, 928, 955, 912, 874, 895, 940, 982]],
  ['GSEC', 'Sovereign Debt Fund (sample)', 'Sovereign debt', 'Long-dated government bonds', [100, 100.4, 100.1, 100.9, 101.6, 101.2, 101.9, 102.3]],
  ['IGCB', 'Investment-Grade Bond Fund (sample)', 'Investment-grade debt', 'AAA and AA corporate bonds', [100, 100.3, 100.5, 100.2, 100.8, 101.1, 101.4, 101.7]],
  ['HYCB', 'High-Yield Bond Fund (sample)', 'High-yield debt', 'Lower-rated corporate bonds', [100, 101.2, 102.1, 99.4, 97.8, 98.9, 100.6, 101.8]],
  ['GOLD', 'Gold, 1 gram (sample)', 'Gold', 'Physical gold price per gram', [7200, 7260, 7185, 7340, 7455, 7410, 7520, 7480]],
  ['CRUD', 'Crude Oil, 1 barrel (sample)', 'Crude oil', 'Crude oil price per barrel', [6500, 6680, 6905, 6740, 6420, 6310, 6555, 6790]],
  ['BTCM', 'Bitcoin, 1/1000 BTC (sample)', 'Cryptocurrency', 'One thousandth of a bitcoin', [5600, 5880, 5510, 5790, 6340, 6105, 5820, 6260]],
  ['ETHM', 'Ether, 1/100 ETH (sample)', 'Cryptocurrency', 'One hundredth of an ether', [2800, 2905, 2720, 2860, 3090, 2985, 2810, 3055]],
];
const UP = ['{a}: analysts turn more positive before the session', '{a} draws steady institutional interest', 'Supportive data lifts the outlook for {a}'];
const DOWN = ['{a}: analysts flag near-term pressure', '{a} faces cautious positioning from large funds', 'Softer data clouds the outlook for {a}'];

export async function loadSample(db, engine, compId, days = 7) {
  const cls = Object.fromEntries((await engine.classes(compId)).map((c) => [c.name.toLowerCase(), c.id]));
  const ids = [];
  for (const [sym, name, cn, descr, px] of ASSETS) {
    const classId = cls[cn.toLowerCase()] ?? (await db.insert('INSERT INTO classes(comp_id,name) VALUES(?,?)', compId, cn));
    cls[cn.toLowerCase()] = classId;
    const id = (await db.insert('INSERT INTO assets(comp_id,class_id,name,symbol,descr) VALUES(?,?,?,?,?)', compId, classId, name, sym, descr));
    for (let d = 0; d <= days; d++) await db.run('INSERT INTO prices VALUES(?,?,?)', id, d, Math.round((px[d] ?? px.at(-1)) * 100));
    ids.push(id);
  }
  for (let day = 1; day <= days; day++) for (let i = 0; i < 10; i++) {
    const n = (day * 5 + i) % ASSETS.length, [sym, name, , descr, px] = ASSETS[n];
    const from = px[day - 1] ?? 1, to = px[day] ?? from, up = to >= from, clear = Math.abs(to / from - 1) > 0.015;
    const short = name.replace(' (sample)', '');
    await db.run('INSERT INTO news(comp_id,day,headline,content,asset_id) VALUES(?,?,?,?,?)', compId, day,
      (up ? UP : DOWN)[(day + i) % 3].replace('{a}', short),
      `Sample news. ${descr}. ${clear ? 'Several independent sources point the same way' : 'The evidence is mixed'}, and desks expect ${up ? 'buyers' : 'sellers'} to have the upper hand in ${sym} today.`, ids[n]);
  }
}
