// A reproducible value comparison, not a price forecast. Runs on the loaded catalogue
// without asking any external service about a wine.
const MIN_PEERS = 8, MIN_EFFECTIVE = 6, MAX_LOG_RATIO = Math.log(1.25);
const clean = v => String(v ?? '').trim().toLowerCase();
const centsPer75 = w => Number.isFinite(w.price) && w.price > 0 && Number.isFinite(w.vol) && w.vol > 0
  ? w.price * 750 / w.vol : null;

function prep(w, year) {
  const producer = clean(w.prod), title = clean(w.title || [w.name, w.thin].filter(Boolean).join(' '));
  const names = producer && title ? 'name:' + JSON.stringify([producer, title]) : null;
  const vin = /^(19|20)\d\d$/.test(String(w.vint ?? '')) ? Number(w.vint) : null;
  const age = vin != null && vin <= year ? year - vin : null;
  // Wine-level IDs dedupe variants tied to the same community rating, even if an article changes.
  const key = w.viv ? 'viv:' + w.viv : names;
  const price = centsPer75(w);
  const sugar = w.sugar == null ? null : Number(w.sugar) * 10; // g per 100 ml -> g/L
  const sweet = !Number.isFinite(sugar) ? null : sugar < 5 ? 0 : sugar < 12 ? 1 : sugar < 45 ? 2 : 3;
  const format = w.vol <= 400 ? 'small' : w.vol <= 800 ? 'regular' : 'large';
  const base = price && w.type
    ? JSON.stringify([clean(w.type), format, clean(w.packaging), age === null ? 'unknown' : age >= 10 ? 'mature' : 'younger'])
    : null;
  const rated = Number.isFinite(w.rating) && w.rating >= 1 && w.rating <= 5 && Number.isFinite(w.count) && w.count > 0;
  return { w, key, names, base, price, sweet, rated, style: clean(w.style),
    grape: clean(w.grapes?.[0]), region: clean(w.region), country: clean(w.country) };
}

function tier(a, b) {
  if (a.sweet !== null && b.sweet !== null && a.sweet !== b.sweet) return -1;
  if (a.style && b.style && a.style !== b.style) return -1;
  // No generic "all reds" promotion: a style or a shared grape and country is required.
  const grape = a.grape && a.grape === b.grape;
  const style = a.style && a.style === b.style;
  const country = a.country && a.country === b.country;
  if (style && grape && a.region && a.region === b.region) return 0;
  if (style && country) return 1;
  if (style || (grape && country)) return 2;
  return -1;
}

function dedupe(peers) {
  const byId = new Set(), byName = new Set(), out = [];
  for (const p of peers.sort((a,b) => b.weight - a.weight || String(a.p.w.art ?? '').localeCompare(String(b.p.w.art ?? '')) || a.p.w.rating - b.p.w.rating)) {
    if (byId.has(p.p.key) || (p.p.names && byName.has(p.p.names))) continue;
    byId.add(p.p.key);
    if (p.p.names) byName.add(p.p.names);
    out.push(p);
  }
  return out;
}

function weightedMedian(rows) {
  const ws = rows.reduce((a,b) => a + b.weight,0);
  let half = ws / 2;
  for (const row of [...rows].sort((a,b) => a.p.w.rating - b.p.w.rating)) {
    half -= row.weight;
    if (half <= 0) return row.p.w.rating;
  }
  return rows.at(-1).p.w.rating;
}

const labels = ['same region, grape and style', 'same country and style', 'broader style or grape match'];

export function assessCatalogue(wines, year = new Date().getFullYear()) {
  const rows = wines.map(w => prep(w,year)), groups = new Map(), result = new Map();
  for (const r of rows) {
    if (!r.rated || !r.key || !r.base) continue;
    if (!groups.has(r.base)) groups.set(r.base, []);
    groups.get(r.base).push(r);
  }
  for (const a of rows) {
    if (!a.rated) { result.set(a.w, { state:'unscored', reason:'No usable community rating' }); continue; }
    if (!a.base || !a.key) { result.set(a.w, { state:'unscored', reason:'Missing comparable product details' }); continue; }
    const candidates = [];
    for (const b of groups.get(a.base) || []) {
      if (a.key === b.key || (a.names && a.names === b.names)) continue;
      const t = tier(a,b);
      if (t < 0) continue;
      const d = Math.abs(Math.log(a.price / b.price)) / MAX_LOG_RATIO;
      if (d >= 1) continue;
      const weight = (1 - d*d)**2 * [1,.75,.55][t];
      candidates.push({ p:b, weight, t });
    }
    let comparison;
    for (let t=0; t<=2; t++) {
      const peers = dedupe(candidates.filter(p => p.t <= t));
      if (peers.length < MIN_PEERS) continue;
      const sum = peers.reduce((n,p) => n+p.weight,0);
      const effective = sum**2 / peers.reduce((n,p) => n+p.weight**2,0);
      if (effective >= MIN_EFFECTIVE && sum >= 3) { comparison = { peers, t, effective }; break; }
    }
    if (!comparison) { result.set(a.w, { state:'unscored', reason:'Too few comparable rated wines' }); continue; }
    const { peers, t, effective } = comparison;
    const median = weightedMedian(peers);
    // Current Vivino input is wine-level. Volume of reviews is not evidence that the current vintage was tasted.
    const n = Math.min(a.w.count, 100), edge = (a.w.rating - median) * n/(n+50);
    const promising = t < 2 && effective >= 8 && a.w.rating >= 4 && edge >= .12;
    result.set(a.w, { state:promising ? 'promising' : 'ranked', edge, median, peers:peers.length, level:labels[t] });
  }
  return result;
}

// Nightly sidecar contract, shared by the pipeline and the app. Bump the algorithm when results can change.
export const FYND_SCHEMA = 2;
export const FYND_ALGORITHM = 'value-1+producer-leads-1';
export const fyndRowKey = w => w.id == null || w.id === '' ? null : String(w.id);

// FNV-1a: detects a mismatched catalogue; not a security check.
export function textHash(text, h = 0x811c9dc5) {
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

export function catalogueHash(wines) {
  const ids = wines.map(w => JSON.stringify([String(w.id ?? ''), String(w.art), String(w.vint ?? '')])).sort();
  return ids.reduce((h, id) => textHash(id, h), 0x811c9dc5).toString(16).padStart(8, '0');
}

const validRow = e => (e?.state === 'unscored' && typeof e.reason === 'string')
  || (['ranked','promising'].includes(e?.state) && Number.isFinite(e.edge) && Number.isFinite(e.median));

// Returns evidence and producer leads by wine, or null when the sidecar is not for exactly this catalogue.
export function readSidecar(d, wines, { generation, year }) {
  if (d?.schema !== FYND_SCHEMA || d.algorithm !== FYND_ALGORITHM || d.year !== year
    || typeof generation !== 'string' || d.generation !== generation || !d.rows || d.ids !== catalogueHash(wines)) return null;
  const byId = new Map(), evidence = new Map(), leads = new Map();
  for (const w of wines) {
    const key = fyndRowKey(w);
    if (key !== null) byId.set(key, byId.has(key) ? null : w); // null: repeated, so never matched
  }
  for (const w of wines) {
    const key = fyndRowKey(w);
    if (byId.get(key) !== w) { evidence.set(w, { state:'unscored', reason:'Product record is ambiguous' }); continue; }
    if (!validRow(d.rows[key])) return null;
    evidence.set(w, d.rows[key]);
  }
  for (const [key, lead] of Object.entries(d.leads ?? {})) {
    const w = byId.get(key);
    const from = Array.isArray(lead?.from) ? lead.from.map(id => byId.get(String(id))) : [];
    if (!w || Number.isFinite(w.rating) || from.length < 3 || new Set(from).size !== from.length) continue;
    if (from.some(x => !x || x === w || clean(x.prod) !== clean(w.prod)
      || !clean(w.country) || clean(x.country) !== clean(w.country) || !clean(w.type) || clean(x.type) !== clean(w.type)
      || !Number.isFinite(x.saved?.rating ?? x.rating) || (x.saved?.count ?? x.count) < 50)) continue;
    const distinct = new Set(from.map(x=>x.viv ? 'viv:'+x.viv : 'name:'+clean(x.title||x.name).replace(/\b(19|20)\d\d\b/g,'').trim()));
    if (distinct.size !== from.length) continue;
    if (!Number.isInteger(lead.above) || lead.above < 3 || lead.above > from.length || lead.of !== from.length) continue;
    leads.set(w, { above:lead.above, of:lead.of, from });
  }
  return { evidence, leads };
}

export const FYNDS = ['all','shelf','upcoming','explore'];
export const restoreFyndScope = scope => FYNDS.includes(scope) ? scope : 'all';
export const restoreExploreLane = lane => lane === 'leads' ? 'leads' : 'all';

const swedishDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' });

export function marketClock(now = Date.now()) {
  return { now, today: swedishDate.format(new Date(now)) };
}

export function launchPhase(w, clock = marketClock()) {
  const { today, now } = clock;
  const instant = w.launchAt ? Date.parse(w.launchAt) : NaN;
  if (Number.isFinite(instant)) return now < instant ? 'upcoming' : 'active';
  if (w.launched && w.launched >= today) return w.launched === today ? 'today-unknown' : 'upcoming';
  return 'active';
}

export function inFyndScope(scope, w, it, clock) {
  const phase = launchPhase(w, clock);
  if (scope === 'upcoming') return phase !== 'active';
  // Without a release hour, day-of stock can be a delivery ahead of the start. Don't call it on sale.
  if (scope === 'shelf') return phase === 'active' && !!it && !it.order && !it.uncertain && it.stock > 0;
  return true;
}
