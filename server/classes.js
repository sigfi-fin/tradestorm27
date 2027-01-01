// The broad asset classes a new competition starts with, and the older or narrower names that belong to them.
// Organisers can still rename, add and delete classes; these are only the starting point and the import's vocabulary.
export const DEFAULT_CLASSES = [['Indian Equities', 0], ['Debt Funds', 0], ['Real Estate (REITs)', 0], ['Commodities', 1], ['Cryptocurrency', 0]];
const ALIASES = {
  'Indian Equities': ['indian equities', 'indian equity', 'equities', 'equity', 'stocks'],
  'Debt Funds': ['debt funds', 'debt fund', 'debt', 'bond', 'bonds', 'bond funds', 'sovereign debt', 'investment-grade debt', 'investment grade debt', 'high-yield debt', 'high yield debt', 'sovereign debt funds', 'investment-grade debt funds', 'high-yield debt funds'],
  'Real Estate (REITs)': ['real estate (reits)', 'real estate', 'reits', 'reit'],
  Commodities: ['commodities', 'commodity', 'gold', 'silver', 'crude oil', 'crude', 'oil'],
  Cryptocurrency: ['cryptocurrency', 'cryptocurrencies', 'crypto'],
};
/** The broad class a typed name belongs to, or null when it is something else. */
export const broadClass = (name) => { const n = String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' '); return Object.keys(ALIASES).find((k) => ALIASES[k].includes(n)) ?? null; };
/** Finds a class by its own name first, then by what it broadly means. `create` adds a missing one. */
export async function findClass(db, compId, name, create = false) {
  const own = (n) => db.get('SELECT id FROM classes WHERE comp_id = ? AND lower(name) = lower(?)', compId, n), broad = broadClass(name);
  const found = (await own(name))?.id ?? (broad ? (await own(broad))?.id : undefined);
  if (found || !create) return found ?? null;
  return db.insert('INSERT INTO classes(comp_id,name,commodity) VALUES(?,?,?)', compId, broad ?? name, DEFAULT_CLASSES.find(([n]) => n === broad)?.[1] ?? 0);
}

const OLD = [['Indian equities', 'Indian Equities'], ['Sovereign debt', 'Debt Funds'], ['Investment-grade debt', 'Debt Funds'], ['High-yield debt', 'Debt Funds'], ['Gold', 'Commodities'], ['Crude oil', 'Commodities']];
const pairs = OLD.map(([a, b]) => `('${a}','${b}')`).join(',');
/**
 * Moves a competition that still has the first seven classes to the five broad ones. Only for competitions that have
 * not started: nothing recorded depends on their classes yet. `where` picks the competitions (alias c).
 */
export const mergeClassesSql = (where) => `
CREATE TEMP TABLE ts_old ON COMMIT DROP AS SELECT k.id, k.comp_id, m.new FROM classes k JOIN (VALUES ${pairs}) AS m(old, new) ON k.name = m.old
  JOIN competitions c ON c.id = k.comp_id WHERE c.status = 'setup' AND (${where}) AND (SELECT COUNT(*) FROM classes q WHERE q.comp_id = c.id AND q.name IN ('Sovereign debt','Investment-grade debt','High-yield debt','Gold','Crude oil')) >= 3;
INSERT INTO classes(comp_id, name, commodity) SELECT DISTINCT o.comp_id, d.name, d.commodity FROM ts_old o CROSS JOIN (VALUES ${DEFAULT_CLASSES.map(([n, x]) => `('${n}',${x})`).join(',')}) AS d(name, commodity) ON CONFLICT (comp_id, name) DO NOTHING;
UPDATE assets a SET class_id = n.id FROM ts_old o JOIN classes n ON n.comp_id = o.comp_id AND n.name = o.new WHERE a.class_id = o.id;
UPDATE news a SET class_id = n.id FROM ts_old o JOIN classes n ON n.comp_id = o.comp_id AND n.name = o.new WHERE a.class_id = o.id;
DELETE FROM classes k USING ts_old o WHERE k.id = o.id;
`;
/** Broad classes in their fixed order, then the organisers' own in the order they were added. */
export const inOrder = (list) => { const at = (c) => { const i = DEFAULT_CLASSES.findIndex(([n]) => n === c.name); return i < 0 ? 99 : i; }; return [...list].sort((a, b) => at(a) - at(b) || a.id - b.id); };
