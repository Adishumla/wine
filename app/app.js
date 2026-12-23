// Wine by Store: pick a Systembolaget store, filter and sort its wines by Vivino rating.
// A rating shows only for an accepted or hand-set match; anything else is "no rating", never a guess.

import { openSaved, fetchCore, complete, loadStore, loadSidecar, activate, persist, norm } from './data.js';
import { VList } from './vlist.js';
import { assessCatalogue, inFyndScope, launchPhase, marketClock, readSidecar, FYNDS, restoreFyndScope, restoreExploreLane } from './fynd.js';
import { alternatives, tasteFit, wineKey } from './buy.js';
import { explainRank, researchedNote } from './fynd-notes.js';
import { checkLabel, checkText, combineStores, describeSnapshot, km, nearestStores, settleBounded, storeCheck,
  summarizeNearby, specificShelf } from './stock.js';

const $ = s => document.querySelector(s);
const ROW_H = 76;
const RATED = new Set(['accept', 'override', 'checked']);
const DEFAULTS = { q: '', sort: 'adj', type: '', price: 0, rating: 0, count: 0, country: '', style: '', stock: true, rated: false,
  organic: false, limited: false, newdays: 0, gems: false, fynd: false };
const PRICES = [80, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000];
const RATINGS = [3.5, 3.7, 3.8, 3.9, 4.0, 4.1, 4.2, 4.4];
const COUNTS = [25, 100, 500, 1000, 5000, 10000];
const MINE = 'mine'; // the store choice "any of my stores"
const ORDERS = 'orders'; // the store choice "order only": the range ordered to any store for pickup
// Quick picks: one tap sets these filters (everything else back to defaults); tapping again clears them.
const PRESETS = [
  { id: 'under150', label: 'Best under 150 kr', f: { price: 150, sort: 'adj', rated: true } },
  { id: 'top', label: 'Top rated here', f: { sort: 'adj', rated: true } },
  { id: 'value', label: 'Best value', f: { sort: 'value', rated: true } },
  { id: 'new', label: 'New this month', f: { newdays: 30, sort: 'new' } },
  { id: 'crowd', label: 'Crowd favourites', f: { count: 10000, sort: 'adj' } },
  { id: 'gems', label: 'Hidden gems', f: { gems: true, sort: 'adj' } },
];

const nf = new Intl.NumberFormat('sv-SE');
const nf1 = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1 });
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
let clock = marketClock();
let today = clock.today;

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(`wine.${k}`)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(`wine.${k}`, JSON.stringify(v)); } catch { /* private mode: not remembered */ } },
};

const S = { wines: [], stores: [], meta: {}, storeId: null, items: [], orders: {}, f: { ...DEFAULTS, ...store.get('filters'), q: '' },
  favs: new Set(store.get('favs') || []) };
S.fyndScope = restoreFyndScope(store.get('fyndScope'));
S.fyndRank = [];
S.fyndBase = new Map(); // evidence before this phone's reports are applied
S.fyndLeads = new Map(); // unrated wine -> producer evidence, from the nightly sidecar only
S.exploreLane = restoreExploreLane(store.get('exploreLane'));
S.fyndEvidence = new Map();
const PARALLEL = 4;
S.taste = store.get('taste.v1') || {};
S.shelfItems = new Map();
S.fyndReady = false;
S.fyndPending = null;
S.catalogReady = false;
S.snap = null; // the snapshot on screen: S.wines, S.stores, S.meta and all stock belong to it
S.next = null; // a complete newer one, waiting for an open dialog to close
S.loaded = false; // the chosen store's wines are on screen
let authLocked=store.get('authLocked')===true;
const tasteExamples = () => S.wines.flatMap(w => S.taste[wineKey(w)] ? [{w, vote:S.taste[wineKey(w)]}] : []);
const yearNow = () => Number(today.slice(0,4));
const saveFavs = () => store.set('favs', [...S.favs]);

// "Wrong match?" files a prefilled issue in the private repo (meta.issues). The phone remembers the report and
// shows the wine without its rating until a build knows about it (meta.reported: "article:vivino id"), which then
// shows it as reported itself.
S.reports = store.get('reports') || {}; // article -> { viv, at }
const saveReports = () => store.set('reports', S.reports);
const HIDDEN = ['rating', 'count', 'adj', 'value', 'band'];
function hide(w) {
  if (w.saved) return;
  w.saved = Object.fromEntries(HIDDEN.map(k => [k, w[k]]));
  Object.assign(w, { rating: null, count: null, adj: null, value: null, band: w.viv ? 'reported' : w.band });
}
function unhide(w) {
  if (w.saved) Object.assign(w, w.saved);
  delete w.saved;
}
function applyReports() {
  const known = new Set(S.meta.reported || []);
  for (const w of S.wines) {
    const r = S.reports[w.art];
    if (!r) continue;
    if (known.has(`${w.art}:${r.viv ?? ''}`) || (w.viv ?? null) !== r.viv) delete S.reports[w.art];
    else hide(w);
  }
  saveReports();
}
function issueUrl(w) {
  const body = [`Article: ${w.art}`, `Wine: ${[w.title, w.prod, w.vint].filter(Boolean).join(', ')}`,
    `Matched to: ${w.viv ? `https://www.vivino.com/w/${w.viv} (${w.band})` : 'nothing'}`, '',
    "What's wrong (optional):", '', '', "Right wine on Vivino, a link or 'none' (optional):", '', ''].join('\n');
  return `${S.meta.issues}?title=${encodeURIComponent(`Match: ${w.art} ${w.title}`)}&body=${encodeURIComponent(body)}`;
}
function reportLine(w) {
  if (!S.meta.issues) return '';
  const r = S.reports[w.art];
  if (r) {
    return `<p class="report">You reported this match on ${esc(date(r.at))}${w.viv ? '; no rating until it’s checked' : ''}.
      <button type="button" class="linkbtn" data-undo="${w.i}">Undo</button></p>`;
  }
  if (w.band === 'reported') return '';
  const label = w.viv && RATED.has(w.band) ? 'Wrong match?' : 'Know it on Vivino?';
  return `<p class="report"><a href="${esc(issueUrl(w))}" target="_blank" rel="noopener" data-report="${w.i}">${label}</a></p>`;
}

// ---------- formatting

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const price = p => (p == null ? '' : `${Number.isInteger(p) ? nf.format(p) : p.toFixed(2).replace('.', ',')} kr`);
const compact = n => (n < 1000 ? String(n) : n < 10000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);
const volume = ml => (ml >= 1000 ? `${nf1.format(ml / 1000)} l` : `${nf.format(ml)} ml`);
const date = d => (d ? dateFmt.format(new Date(`${d}T12:00:00`)) : '');
const tier = r => (r == null ? 'r0' : r >= 4.2 ? 'r5' : r >= 4.0 ? 'r4' : r >= 3.8 ? 'r3' : r >= 3.5 ? 'r2' : 'r1');
const uncertainStore = s => storeCheck(s, clock.now).state !== 'fresh';
const storeName = id => (id === MINE ? 'Any of my stores' : id === ORDERS ? 'Order only'
  : S.stores.find(s => s.id === id)?.name ?? id);
const daysAgo = n => new Date(Date.parse(`${today}T12:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
// Bottle photos: the 60 px copy on this site when the nightly has one (works offline), else Systembolaget's image
// CDN (widths 20-800 px). The large detail photo always comes from the CDN, online only.
const cdn = (id, width) => `https://product-cdn.systembolaget.se/productimages/${encodeURIComponent(id)}/${encodeURIComponent(id)}_${width}.webp`;
const thumb = w => (w.img ? `data/img/${encodeURIComponent(w.id)}.webp` : cdn(w.id, 60));
// The wine's own page on systembolaget.se (its canonical path: name slug and article number; the slug is optional),
// so the phone can hand it to Systembolaget's app like the Vivino link.
const sbUrl = w => `https://www.systembolaget.se/produkt/vin/${norm(w.name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${encodeURIComponent(w.art)}/`;

// Not launched yet: "arrives", even when bottles are already in the store (they can't be sold before launch day).
const upcoming = it => launchPhase(it.w, clock) !== 'active';
const inStock = it => (it.order || it.stock > 0) && !upcoming(it); // an order wine counts as available
function stockText(it) {
  if (launchPhase(it.w, clock) === 'today-unknown') return 'Launches today · check time';
  if (upcoming(it)) return `Arrives ${date(it.w.launched).replace(/ \d{4}$/, '')}`;
  if (it.fynd && it.elsewhere && !it.order) return 'Check store availability';
  if (it.order) return it.w.stores ? `Order · on shelves in ${nf.format(it.w.stores)}` : 'Order to any store';
  if (it.uncertain) return it.stock == null ? 'Stock unconfirmed' : it.stock > 0
    ? `${nf.format(it.stock)} last seen in stock` : 'Last seen sold out';
  if (it.stock == null) return 'Not in store yet';
  if (it.multi && it.freshStores) {
    const n = it.freshStores;
    return `${nf.format(it.stock)} in stock · ${n} ${n === 1 ? 'store' : 'stores'}`
      + (it.seenStock ? ` · ${nf.format(it.seenStock)} more last seen` : '');
  }
  return it.stock > 0 ? `${nf.format(it.stock)} at last check` : 'Sold out at last check';
}
const stockClass = it => (it.order && !upcoming(it) ? 'order' : upcoming(it) || it.uncertain || it.stock == null ? 'soon' : it.stock > 0 ? 'ok' : 'out');

// ---------- sorting and filtering

const cmp = (key, dir) => (a, b) => {
  const x = a.w[key], y = b.w[key];
  if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1; // missing values last, both ways
  return x < y ? -dir : x > y ? dir : 0;
};
const byName = (a, b) => a.w.rank - b.w.rank;
const SORTS = {
  adj: [cmp('adj', -1), cmp('count', -1)],
  rating: [cmp('rating', -1), cmp('count', -1)],
  count: [cmp('count', -1), cmp('rating', -1)],
  price: [cmp('price', 1)],
  'price-desc': [cmp('price', -1)],
  new: [cmp('launched', -1)],
  value: [cmp('value', -1), cmp('adj', -1)],
};

function order(sort) {
  if (!S.orders[sort]) {
    const cs = [...(SORTS[sort] || SORTS.adj), byName];
    S.orders[sort] = [...S.items].sort((a, b) => { for (const c of cs) { const d = c(a, b); if (d) return d; } return 0; });
  }
  return S.orders[sort];
}

function passes(it, f, toks) {
  const w = it.w;
  if (f.stock && !inStock(it)) return false;
  if (f.rated && w.rating == null) return false;
  if (f.organic && !w.organic) return false;
  if (f.limited && !norm(w.assortment).startsWith('tillfalligt')) return false;
  if (f.type && w.type !== f.type) return false;
  if (f.country && w.country !== f.country) return false;
  if (f.style && w.style !== f.style) return false;
  if (f.price && !(w.price <= f.price)) return false;
  if (f.rating && !(w.rating >= f.rating)) return false;
  if (f.count && !(w.count >= f.count)) return false;
  if (f.newdays && !(w.launched && w.launched <= today && w.launched >= daysAgo(f.newdays))) return false;
  if (f.gems && !(w.rating >= 4.0 && w.count < 500)) return false;
  return !toks.length || toks.every(t => w.hay.includes(t));
}

const DISPUTED = { state:'unscored', reason:'This match is reported and waiting for a check' };

function refreshFynd(saved) {
  if (saved) {
    S.fyndBase = saved.evidence;
    S.fyndLeads = saved.leads;
  } else {
    // Score the catalogue as published, so reporting or undoing a match never needs a second full run.
    const published = S.wines.map(w => w.saved ? { ...w, ...w.saved } : w);
    const scored = assessCatalogue(published, yearNow());
    S.fyndBase = new Map(S.wines.map((w,i) => [w, scored.get(published[i])]));
    S.fyndLeads = new Map();
  }
  S.fyndReady = true;
  rankFynd();
}

// A lead must not rest on a match this phone has reported.
function leadFor(w) {
  const lead = w.rating == null ? S.fyndLeads.get(w) : null;
  return lead && !lead.from.some(x => x.saved) ? lead : null;
}

// Reported wines lose their own evidence at once; as peers they may still count until the nightly update.
function rankFynd() {
  S.fyndEvidence = new Map(S.wines.map(w => [w, w.saved ? DISPUTED : S.fyndBase.get(w)]));
  S.fyndRank = [...S.wines].sort((a,b) => {
    const ea = S.fyndEvidence.get(a), eb = S.fyndEvidence.get(b);
    const group = e => e.state === 'promising' ? 0 : e.state === 'ranked' ? 1 : 2;
    return group(ea) - group(eb) || (eb.edge ?? 0) - (ea.edge ?? 0) || a.rank - b.rank;
  });
}

// A sidecar is tied to the snapshot that initiated the request.
async function fyndRows(snap) {
  try {
    const d = await loadSidecar(snap, 'fynd', snap.saved ? {requestTimeoutMs:1000} : {});
    return readSidecar(d, snap.wines, {generation:snap.generation, year:yearNow()});
  } catch (err) { if(err.code==='auth') throw err; return null; }
}

function ensureFynd() {
  const snap = S.snap;
  if (!S.catalogReady || S.fyndReady || S.fyndPending === snap) return;
  S.fyndPending = snap;
  (async () => {
    const rows = await fyndRows(snap);
    if (S.snap === snap && !S.fyndReady) refreshFynd(rows);
  })().catch(err => {
    if (err.code==='auth' && S.snap===snap) { lockView(); return; }
    if (S.snap === snap && S.f.fynd) $('#summary').textContent = 'Could not load Fynd.';
  }).finally(() => {
    if (S.snap !== snap) return;
    S.fyndPending = null;
    if (S.f.fynd && S.fyndReady) apply({keepScroll:true});
  });
}

function* fyndItems(filters, toks) {
  const local = S.shelfItems;
  const explore = S.fyndScope === 'explore';
  const leadsOnly = explore && S.exploreLane === 'leads';
  const examples = explore && !leadsOnly ? tasteExamples() : []; // leads are never ordered by taste
  const matches = explore ? [] : null;
  for (const w of S.fyndRank) {
    if (!passes({w}, filters, toks)) continue; // filter before constructing visible rows
    if (explore && (w.rating != null || S.taste[wineKey(w)])) continue;
    const lead = leadsOnly ? leadFor(w) : null;
    if (leadsOnly && !lead) continue;
    const it = local.get(w.i);
    if (!inFyndScope(S.fyndScope, w, it, clock)) continue;
    const row = { ...(it || {w, stock:null, shelf:null, order:w.assortment === 'Ordervaror'}),
      fynd:true, elsewhere:!it || !!it.order };
    if (!explore) { yield row; continue; }
    row.lead = lead;
    row.taste = examples.length ? tasteFit(w, examples, yearNow()) : null;
    matches.push(row);
  }
  if (explore) yield* matches.sort((a,b) => (b.taste?.score ?? 0)-(a.taste?.score ?? 0) || a.w.rank-b.w.rank);
}

function apply({ keepScroll = false } = {}) {
  const f = S.f;
  store.set('fyndScope', S.fyndScope);
  store.set('exploreLane', S.exploreLane);
  if (!S.catalogReady) { syncControls(); return; } // the filters apply once there is something to filter
  if (f.fynd && !S.fyndReady) {
    list.setItems([]);
    $('#summary').textContent = 'Loading Fynd…';
    $('#empty').hidden = true;
    syncControls();
    ensureFynd();
    store.set('filters', {...f,q:''});
    return;
  }
  const toks = norm(f.q).split(/\s+/).filter(Boolean);
  const out = [];
  let rated = 0, evaluated = 0;
  const filters = f.fynd ? { ...f, stock:false, newdays:0, ...(S.fyndScope === 'explore' ? {rated:false,rating:0,count:0} : {}) } : f;
  for (const it of f.fynd ? fyndItems(filters,toks) : order(f.sort)) {
    if (!f.fynd && !passes(it, filters, toks)) continue;
    out.push(it);
    if (it.w.rating != null) rated++;
    if (f.fynd && S.fyndEvidence.get(it.w)?.state !== 'unscored') evaluated++;
  }
  if (!keepScroll && scrollY > 0) scrollTo(0, 0);
  list.setItems(out);
  const wineCount = `${nf.format(out.length)} ${out.length === 1 ? 'wine' : 'wines'}`;
  $('#summary').textContent = f.fynd ? `${wineCount} · ${nf.format(evaluated)} ranked`
    : S.storeId ? `${wineCount} · ${nf.format(rated)} rated` : '';
  $('#fynd-note').hidden = !f.fynd;
  $('#fynd-note').textContent = S.fyndScope === 'explore' && S.exploreLane === 'leads'
    ? 'Unrated wines whose listed producer has at least three other rated wines that score above similar bottles. This is a lead to investigate, not a producer identity verification, rating or Fynd pick. Listed by name.'
    : S.fyndScope === 'explore'
    ? 'Unrated bottles, not quality picks. Mark a wine Would buy again to see similar styles first. Taste stays on this device.'
    : 'Fynd compares the whole catalogue. Promising value means better rated than similar wines at a similar price. Ratings may span vintages; wines without enough evidence are listed but not ranked.';
  $('#empty').hidden = out.length > 0 || (!S.storeId && !f.fynd);
  $('#empty-text').textContent = f.fynd && S.fyndScope === 'explore' && S.exploreLane === 'leads'
    ? 'No producer leads match. They come from the nightly update and may be unavailable offline.'
    : f.fynd && S.fyndScope === 'shelf'
    ? (!S.storeId || S.storeId === ORDERS ? 'Pick a store to see what it had on the shelf.' : 'No recent shelf matches in the latest store snapshot.') : 'No wines match.';
  const freshness = $('#fresh');
  freshness.hidden = f.fynd && S.fyndScope !== 'shelf';
  $('#note').hidden = !S.showStockNote || (f.fynd && S.fyndScope !== 'shelf');
  syncControls();
  store.set('filters', { ...f, q: '' });
}

// ---------- controls

function options(sel, opts, value) {
  sel.innerHTML = opts.map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`).join('');
  sel.value = String(value);
}

function countBy(key) {
  const m = new Map();
  const source = S.f.fynd ? S.wines : S.items.map(it => it.w);
  for (const w of source) { const v = w[key]; if (v) m.set(v, (m.get(v) || 0) + 1); }
  if (S.f[key] && !m.has(S.f[key])) m.set(S.f[key], 0);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'sv'));
}

function buildOptions() {
  const types = countBy('type'), countries = countBy('country'), styles = countBy('style');
  options($('#type'), [['', 'All types'], ...types.map(([t, n]) => [t, `${t} (${n})`])], S.f.type);
  options($('#country'), [['', 'All countries'], ...countries.map(([c, n]) => [c, `${c} (${n})`])], S.f.country);
  options($('#style'), [['', 'All styles'], ...styles.map(([t, n]) => [t, `${t} (${n})`])], S.f.style);
  options($('#price'), [[0, 'Any price'], ...PRICES.map(p => [p, `Up to ${nf.format(p)} kr`])], S.f.price);
  options($('#rating'), [[0, 'Any rating'], ...RATINGS.map(r => [r, `★ ${r.toFixed(1)}+`])], S.f.rating);
  options($('#count'), [[0, 'Any no. of ratings'], ...COUNTS.map(c => [c, `${nf.format(c)}+ ratings`])], S.f.count);
}

function syncControls() {
  $('#sort').value = S.f.sort;
  $('#fynd-switch').setAttribute('aria-pressed', String(S.f.fynd));
  $('#fynd-scopes').hidden = !S.f.fynd;
  $('#quick').hidden = S.f.fynd;
  $('#buy-today').setAttribute('aria-pressed',String(S.f.fynd && S.fyndScope === 'shelf'));
  const explore = S.f.fynd && S.fyndScope === 'explore';
  $('#explore-lanes').hidden = !explore;
  for (const b of document.querySelectorAll('[data-explore-lane]'))
    b.setAttribute('aria-pressed', String(b.dataset.exploreLane === S.exploreLane));
  for (const key of ['rating','count']) $('#'+key).closest('label').hidden = explore;
  $('button[data-key=rated]').hidden = explore;
  $('#sort').closest('label').hidden = S.f.fynd;
  $('button[data-key=stock]').hidden = S.f.fynd;
  for (const b of document.querySelectorAll('[data-fynd-scope]'))
    b.setAttribute('aria-pressed', String(b.dataset.fyndScope === S.fyndScope));
  for (const sel of document.querySelectorAll('select[data-key]')) {
    sel.value = String(S.f[sel.dataset.key]);
    sel.parentElement.classList.toggle('on', S.f[sel.dataset.key] !== DEFAULTS[sel.dataset.key]);
  }
  for (const b of document.querySelectorAll('.tog')) b.setAttribute('aria-pressed', String(S.f[b.dataset.key]));
  const active = activePreset();
  for (const b of document.querySelectorAll('.qp')) b.setAttribute('aria-pressed', String(b.dataset.id === active?.id));
  $('#reset').hidden = Object.keys(DEFAULTS).every(k => k === 'sort' || k === 'fynd' || S.f[k] === DEFAULTS[k]);
}

function activePreset() {
  return PRESETS.find(p => Object.keys(DEFAULTS).every(k => k === 'q' || S.f[k] === (k in p.f ? p.f[k] : DEFAULTS[k])));
}

$('#quick').innerHTML = PRESETS.map(p => `<button class="chip qp" type="button" data-id="${p.id}" aria-pressed="false">${esc(p.label)}</button>`).join('');
$('#quick').addEventListener('click', e => {
  const b = e.target.closest('.qp');
  if (!b) return;
  const p = PRESETS.find(x => x.id === b.dataset.id);
  S.f = activePreset() === p ? { ...DEFAULTS } : { ...DEFAULTS, ...p.f };
  $('#q').value = '';
  buildOptions();
  apply();
});
$('#fynd-switch').addEventListener('click', () => {
  S.f = { ...S.f, fynd: !S.f.fynd, gems:false, newdays:0 };
  buildOptions();
  apply();
});
$('#buy-today').addEventListener('click', () => {
  S.f = {...S.f, fynd:true, price:S.f.price || 250, gems:false, newdays:0};
  S.fyndScope = 'shelf';
  buildOptions();
  apply();
  if (!S.storeId || S.storeId === ORDERS) $('#store-btn').click();
});
$('#fynd-scopes').addEventListener('click', e => {
  const b = e.target.closest('[data-fynd-scope]');
  if (!b || !FYNDS.includes(b.dataset.fyndScope)) return;
  S.fyndScope = b.dataset.fyndScope;
  if (S.fyndScope === 'shelf' && !S.storeId) $('#store-btn').click();
  apply();
});

$('#explore-lanes').addEventListener('click', e => {
  const b = e.target.closest('[data-explore-lane]');
  if (!b) return;
  S.exploreLane = b.dataset.exploreLane;
  apply();
});

function reset() {
  S.f = { ...DEFAULTS, sort: S.f.sort, fynd:S.f.fynd };
  $('#q').value = '';
  apply();
}

$('#q').addEventListener('input', e => { S.f.q = e.target.value; apply(); });
$('#sort').addEventListener('change', e => { S.f.sort = e.target.value; apply(); });
for (const sel of document.querySelectorAll('select[data-key]')) {
  sel.addEventListener('change', () => {
    const k = sel.dataset.key;
    S.f[k] = typeof DEFAULTS[k] === 'number' ? Number(sel.value) : sel.value;
    apply();
  });
}
for (const b of document.querySelectorAll('.tog')) {
  b.addEventListener('click', () => { S.f[b.dataset.key] = !S.f[b.dataset.key]; apply(); });
}
$('#reset').addEventListener('click', reset);
$('#empty-reset').addEventListener('click', reset);
addEventListener('keydown', e => {
  if (e.key === '/' && !document.querySelector('dialog[open]') && document.activeElement !== $('#q')) {
    e.preventDefault();
    $('#q').focus();
  }
});

// ---------- list

const rowTpl = $('#row-tpl').content.firstElementChild;
const list = new VList($('#list'), ROW_H, () => {
  const n = rowTpl.cloneNode(true);
  n._f = { avg: n.querySelector('.avg'), cnt: n.querySelector('.cnt'), score: n.querySelector('.score'), n: n.querySelector('.n'),
    t: n.querySelector('.t'), sub: n.querySelector('.sub'), stock: n.querySelector('.stock'), st: n.querySelector('.st'),
    shelf: n.querySelector('.shelf'), price: n.querySelector('.p'), vol: n.querySelector('.vol'),
    img: n.querySelector('.bottle') };
  n._f.img.addEventListener('error', () => n._f.img.classList.add('none')); // no photo: an empty slot, not a broken icon
  return n;
}, (n, it) => {
  const w = it.w, f = n._f;
  const src = thumb(w);
  if (f.img.dataset.src !== src) {
    f.img.dataset.src = src;
    f.img.classList.remove('none');
    f.img.src = src;
  }
  f.score.className = `score ${tier(w.rating)}`;
  f.avg.textContent = w.rating != null ? w.rating.toFixed(1) : '–';
  f.cnt.textContent = w.rating != null ? compact(w.count) : 'no rating';
  f.n.textContent = w.name;
  f.t.textContent = w.thin || '';
  const e = it.fynd ? S.fyndEvidence.get(w) : null;
  const hint = it.lead ? 'Producer lead, unrated' : it.taste ? 'Matches your taste' : e?.state === 'promising' ? 'Promising value' : e?.state === 'unscored' ? 'Not enough evidence' : '';
  f.sub.textContent = [w.prod, w.vint, hint || w.country].filter(Boolean).join(' · ');
  f.stock.className = `stock ${stockClass(it)}`;
  f.st.textContent = stockText(it);
  f.shelf.textContent = it.shelf && !it.uncertain ? `Shelf ${it.shelf}` : '';
  f.price.textContent = price(w.price);
  f.vol.textContent = w.vol && w.vol !== 750 ? volume(w.vol) : ''; // a half bottle or a box shouldn't pass for a bottle
});

$('#list').addEventListener('click', e => { const it = list.itemAt(e.target.closest('.row')); if (it) openDetail(it); });
$('#list').addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const it = list.itemAt(e.target.closest('.row'));
  if (it) { e.preventDefault(); openDetail(it); }
});

// ---------- dialogs (the phone's back button closes them)

history.scrollRestoration = 'manual'; // closing a sheet goes back one entry; that mustn't move the list

function openDialog(dlg) {
  if (dlg.open) return;
  dlg.showModal();
  history.pushState({ dlg: dlg.id }, '');
}
for (const dlg of document.querySelectorAll('dialog')) {
  dlg.addEventListener('close', () => {
    if (history.state?.dlg === dlg.id) history.back();
    void swapWhenClear(); // an update may have waited for this
  });
  dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('.close')) dlg.close(); });
}
addEventListener('popstate', () => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); });

// Report a match (the link opens the prefilled issue in a new tab), or take a report back.
$('#detail').addEventListener('click', e => {
  const it = S.detailItem, w = it?.w;
  if (!w) return;
  if (e.target.closest('[data-near]')) { void findNear(w); return; }
  const alternative = e.target.closest('[data-alternative]');
  if (alternative) {
    const next = S.shelfItems.get(Number(alternative.dataset.alternative));
    if (next && inFyndScope('shelf', next.w, next, clock)) openDetail(next);
    return;
  }
  const vote = e.target.closest('[data-taste]');
  if (vote) {
    const key = wineKey(w), kind = vote.dataset.taste;
    if (S.taste[key] === kind) delete S.taste[key];
    else S.taste[key] = kind;
    store.set('taste.v1', S.taste);
    if (S.f.fynd && S.fyndScope === 'explore') apply({keepScroll:true});
    openDetail(it);
    $('#detail [data-taste="' + kind + '"]')?.focus();
    return;
  }
  if (e.target.closest('[data-report]')) {
    S.reports[w.art] = { viv: w.viv ?? null, at: today };
    hide(w);
  } else if (e.target.closest('[data-undo]')) {
    delete S.reports[w.art];
    unhide(w);
  } else return;
  saveReports();
  S.orders = {};
  if (S.fyndReady) rankFynd();
  apply({ keepScroll: true });
  openDetail(it);
});

// ---------- store picker

function storeRow(s) {
  const fav = S.favs.has(s.id);
  return `<div class="store-row">
    <button type="button" class="store${s.id === S.storeId ? ' current' : ''}" data-id="${esc(s.id)}">
      <span class="sn">${esc(s.name)}</span>
      <span class="sa">${esc([s.name === s.address ? '' : s.address, s.town].filter(Boolean).join(', '))}</span>
      <span class="sw">${nf.format(s.wines)} wines</span>
    </button>
    <button type="button" class="fav${fav ? ' on' : ''}" data-fav="${esc(s.id)}" aria-pressed="${fav}"
      aria-label="${fav ? 'Unpin' : 'Pin'} ${esc(s.name)}">${fav ? '★' : '☆'}</button>
  </div>`;
}

function renderStores() {
  const toks = norm($('#store-q').value).split(/\s+/).filter(Boolean);
  const rows = S.stores.filter(s => toks.every(t => s.hay.includes(t)));
  let html = '';
  const favs = S.stores.filter(s => S.favs.has(s.id));
  const orders = S.meta.orders && toks.every(t => 'order only bestallning'.includes(t)) ? `<div class="store-row">
    <button type="button" class="store${S.storeId === ORDERS ? ' current' : ''}" data-id="${ORDERS}">
      <span class="sn">Order only</span><span class="sa">Order on systembolaget.se, pick up in any store</span>
      <span class="sw">${nf.format(S.meta.orders.wines)} wines</span></button></div>` : '';
  if (!toks.length && favs.length) {
    html += `<h3 class="sl-head">Your stores</h3>
      <div class="store-row"><button type="button" class="store${S.storeId === MINE ? ' current' : ''}" data-id="${MINE}">
        <span class="sn">Any of my stores</span><span class="sa">In stock in at least one of ${favs.length}</span>
        <span class="sw">★</span></button></div>
      ${favs.map(storeRow).join('')}${orders}<h3 class="sl-head">All stores</h3>`;
  } else {
    html += orders;
  }
  html += rows.length ? rows.map(storeRow).join('') : '<p class="empty">No store matches.</p>';
  $('#store-list').innerHTML = html;
}

// Store compare: favourites and the nearest stores (GPS, asked only now), ranked by wines matching the filters.
async function compareStores() {
  const box = $('#store-list'), snap = S.snap; // one snapshot throughout, even if an update arrives meanwhile
  if (!snap) return;
  box.innerHTML = '<p class="empty">Comparing…</p>';
  const pos = await new Promise(res => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition(p => res(p.coords), () => res(null), { maximumAge: 600000, timeout: 10000 });
  });
  const dist = s => (pos && Number.isFinite(s.lat) && Number.isFinite(s.lng) ? km(pos.latitude, pos.longitude, s.lat, s.lng) : null);
  const cands = new Set(snap.stores.filter(s => S.favs.has(s.id)));
  if (pos) for (const s of snap.stores.filter(s => Number.isFinite(s.lat)&&Number.isFinite(s.lng)).sort((a, b) => dist(a) - dist(b)).slice(0, 10)) cands.add(s);
  if (!cands.size) {
    box.innerHTML = '<p class="empty">Allow location, or pin stores with ☆, to compare.</p>';
    return;
  }
  const toks = norm(S.f.q).split(/\s+/).filter(Boolean);
  const fyndMode=S.f.fynd && S.fyndReady && S.fyndScope!=='explore';
  const rows = await Promise.all([...cands].map(async s => {
    const availability = await availOf(s.id, snap).catch(() => null);
    const uncertain = uncertainStore(s);
    let n = null;
    if (availability) {
      n = 0;
      for (const [i, [stock, shelf]] of availability) {
        const w=snap.wines[i], item={w,stock,shelf,uncertain};
        if (passes(item,S.f,toks) && (!fyndMode || (inFyndScope('shelf',w,item,clock) && S.fyndEvidence.get(w)?.state==='promising'))) n++;
      }
    }
    return { s, n, uncertain, d: dist(s) };
  }));
  if (S.snap !== snap || !$('#store-dlg').open) return;
  rows.sort((a, b) => Number(a.n == null) - Number(b.n == null) || Number(!!a.uncertain) - Number(!!b.uncertain)
    || (b.n ?? -1) - (a.n ?? -1) || (a.d ?? 1e9) - (b.d ?? 1e9));
  box.innerHTML = (fyndMode ? '<h3 class="sl-head">Promising Fynd picks at recent checks</h3>' : '<h3 class="sl-head">Wines matching your filters</h3>') + rows.map(({ s, n, d, uncertain }) => `<div class="store-row">
    <button type="button" class="store${s.id === S.storeId ? ' current' : ''}" data-id="${esc(s.id)}">
      <span class="sn">${esc(s.name)}${S.favs.has(s.id) ? ' ★' : ''}</span>
      <span class="sa">${esc([s.town, d != null ? `${nf1.format(d)} km` : ''].filter(Boolean).join(' · '))}</span>
      <span class="sw">${n == null ? 'couldn’t load' : `${nf.format(n)} ${n === 1 ? 'wine' : 'wines'}${uncertain ? ' last seen' : ''}`}</span>
    </button></div>`).join('');
}
$('#compare-btn').addEventListener('click', compareStores);
$('#nearest-store').addEventListener('click', () => {
  const target = $('#store-locate-status');
  const fail = () => { target.textContent = 'Location unavailable. Search by store name instead.'; };
  if (!navigator.geolocation) { fail(); return; }
  target.textContent = 'Finding nearest store…';
  navigator.geolocation.getCurrentPosition(({coords}) => {
    if (!$('#store-dlg').open) return;
    let nearest, best = Infinity;
    for (const s of S.stores) {
      if (!Number.isFinite(s.lat) || !Number.isFinite(s.lng)) continue;
      const d = km(coords.latitude,coords.longitude,s.lat,s.lng);
      if (d < best) { nearest = s; best = d; }
    }
    if (!nearest) { fail(); return; }
    $('#store-dlg').close();
    pickStore(nearest.id);
  }, fail, {maximumAge:600000,timeout:10000});
});

$('#store-btn').addEventListener('click', () => {
  if (!S.catalogReady) return;
  $('#store-q').value = '';
  $('#store-locate-status').textContent = '';
  renderStores();
  openDialog($('#store-dlg'));
  const cur = $('#store-list .current'), box = $('#store-list');
  if (cur) box.scrollTop = cur.offsetTop - box.offsetTop - box.clientHeight / 2; // not scrollIntoView: that scrolls the page too
});
$('#store-q').addEventListener('input', renderStores);
$('#store-q').addEventListener('keydown', e => {
  if (e.key === 'Enter') $('#store-list .store')?.click();
});
$('#store-list').addEventListener('click', e => {
  const f = e.target.closest('.fav');
  if (f) {
    const id = f.dataset.fav;
    if (S.favs.has(id)) S.favs.delete(id);
    else {
      S.favs.add(id);
      availOf(id).catch(() => {}); // saved now, so "Any of my stores" still opens offline
    }
    saveFavs();
    renderStores();
    return;
  }
  const b = e.target.closest('.store');
  if (!b) return;
  $('#store-dlg').close();
  pickStore(b.dataset.id);
});

// The stores whose stock a snapshot must have before the chosen view is complete. Always worked out afresh, so the
// latest choice counts.
function needed(snap) {
  const known = id => snap.stores.some(s => s.id === id);
  if (S.storeId === MINE) return [...S.favs].filter(known);
  if (S.storeId === ORDERS) return snap.meta.orders ? [ORDERS] : [];
  return known(S.storeId) ? [S.storeId] : [];
}
const ready = snap => needed(snap).every(id => snap.stock.has(id));

// A store's wines, loaded once per snapshot: wine index -> [stock, shelf] (stock null = not stocked yet).
function availOf(sid, snap = S.snap) {
  return loadStore(snap, sid).catch(err => {
    if (err.code==='auth' && snap===S.snap) lockView();
    if (err.code === 'generation' && snap === S.snap) void refresh(true); // the site has a newer snapshot
    throw err;
  });
}

// The chosen store's rows, from stock already loaded.
function storeItems() {
  const { stock: loaded } = S.snap, id = S.storeId;
  if (id !== MINE) {
    const uncertain = id !== ORDERS && uncertainStore(S.stores.find(s => s.id === id));
    return [...(loaded.get(id) ?? [])].map(([i, [stock, shelf]]) =>
      ({ w: S.wines[i], stock, shelf:specificShelf(shelf), order: id === ORDERS, uncertain }));
  }
  const by = new Map(), ids=needed(S.snap), incomplete=ids.some(sid=>!loaded.has(sid));
  for (const sid of ids) {
    const uncertain = uncertainStore(S.stores.find(s => s.id === sid));
    for (const [i, [stock, shelf]] of loaded.get(sid) ?? []) {
      if (!by.has(i)) by.set(i,[]);
      by.get(i).push({id:sid,stock,shelf:specificShelf(shelf),uncertain});
    }
  }
  return [...by].map(([i,multi])=>({w:S.wines[i],shelf:null,multi,...combineStores(multi,{incomplete})}));
}

const partialMine = snap => S.storeId === MINE && needed(snap).some(id=>snap.stock.has(id));
async function pickStore(id) {
  const snap = S.snap;
  if (!snap) return;
  S.storeId = id;
  if (ready(snap)) { renderStore(); return; }
  S.loaded = false;
  S.showStockNote = false;
  $('#store-name').textContent = storeName(id);
  $('#summary').textContent = 'Loading…';
  $('#note').hidden = true;
  $('#fresh').textContent = '';
  $('#empty').hidden = true;
  S.items = [];
  S.shelfItems = new Map();
  S.orders = {};
  list.setItems([]);
  // Another store or snapshot took over. Partial pinned results may show immediately, but never replace the
  // complete offline marker until all chosen stores have matching stock.
  const changed=()=>S.storeId!==id||S.snap!==snap;
  if (partialMine(snap)) renderStore();
  const ids=needed(snap).filter(sid=>!snap.stock.has(sid));
  const results=await settleBounded(ids,PARALLEL,sid=>availOf(sid,snap),{active:()=>!changed()});
  if (changed()) return;
  if (results.some(r=>r?.error?.code==='generation')) await refresh(true);
  if (changed()) return;
  if (ready(snap)||partialMine(snap)) { renderStore(); return; }
  if (S.next) return;
  if (S.f.fynd && S.fyndScope !== 'shelf') apply();
  else $('#summary').textContent = "Couldn't load this store. Pick it again to retry.";
}

// Show the chosen store from loaded stock, in one step.
function renderStore({ keepScroll = false } = {}) {
  const id = S.storeId, st = S.stores.find(s => s.id === id), items = storeItems();
  S.loaded = true;
  const failed=id===MINE?needed(S.snap).filter(sid=>!S.snap.stock.has(sid)):[];
  if (ready(S.snap)) store.set('store', id); // don't remember an incomplete selection over a usable offline view
  $('#store-name').textContent = storeName(id);
  S.items = items;
  S.shelfItems = new Map(items.map(item => [item.w.i,item]));
  S.orders = {};
  const notes = [];
  const old = !!st && uncertainStore(st);
  const when = st ? checkLabel(st.chk, clock.now) : '';
  if (old) {
    notes.push(st.partial
      ? `This store’s last check (${when}) was incomplete: wines may be missing, and stock is shown as last seen.`
      : `This store was last checked ${when}. Its stock is shown as last seen, not confirmed.`);
  }
  const unsure = id === MINE
    ? S.stores.filter(s => S.favs.has(s.id) && !failed.includes(s.id) && uncertainStore(s)).map(s => s.name) : [];
  if (unsure.length) notes.push(`No recent complete check for ${unsure.join(', ')}: stock there is shown as last seen, not in the totals.`);
  if (failed.length) notes.push(`Couldn’t load ${failed.map(storeName).join(', ')}; stock there isn’t included.`);
  S.showStockNote = notes.length > 0;
  $('#note').textContent = notes.join(' ');
  $('#fresh').textContent = st ? `${old ? 'Last checked' : 'Checked'} ${when}`
    : id === ORDERS && S.meta.orders?.checked_at ? `Range checked ${checkLabel(S.meta.orders.checked_at, clock.now)}` : '';
  $('button[data-key=stock]').textContent = old ? 'Last seen in stock' : unsure.length ? 'In stock or last seen' : 'In stock';
  buildOptions();
  apply({ keepScroll });
  if (ready(S.snap)) void persist(S.snap); // complete view only
}

// ---------- detail

function ratingCard(w) {
  const vivino = w.viv && RATED.has(w.band);
  if (w.rating != null) {
    return `<div class="card ${tier(w.rating)}">
      <div class="k">Vivino</div>
      <div class="v">★ ${w.rating.toFixed(1)} <small>${nf.format(w.count)} ratings</small></div>
      <div class="s">Across vintages · checked ${esc(date(w.checked))}</div></div>`;
  }
  const why = vivino ? (w.count ? 'Too few ratings on Vivino' : 'Rating not fetched yet')
    : { review: 'Match not confirmed', unchecked: 'Match not checked yet', reject: 'Not found on Vivino', override: 'Not on Vivino',
      reported: 'Reported as wrong' }[w.band] ?? 'Not matched yet';
  return `<div class="card r0"><div class="k">Vivino</div><div class="v">No rating</div><div class="s">${why}</div></div>`;
}

function matchText(w) {
  if (w.band === 'accept') return 'Matched to Vivino automatically (hand-checked samples: ≥ 95 % right).';
  if (w.band === 'override') return w.viv ? 'Matched to Vivino by hand.' : 'Checked by hand: not on Vivino.';
  if (w.band === 'checked') return 'Matched to Vivino and checked by hand.';
  if (w.band === 'reported') return 'Reported as a wrong match: no rating until it’s checked.';
  if (w.band === 'review') return 'A possible Vivino match isn’t confirmed yet, so no rating is shown.';
  if (w.band === 'unchecked') return 'Likely matched to Vivino, but this group of new wines hasn’t been hand-checked yet, so no rating is shown.';
  if (w.band === 'reject') return 'No matching wine found on Vivino.';
  return 'Not matched to Vivino yet.';
}

function openDetail(it) {
  const w = it.w;
  const here = it.fynd && it.elsewhere && !it.order ? 'Catalogue' : storeName(S.storeId);
  const st = S.stores.find(s => s.id === S.storeId);
  const evidence = S.fyndEvidence.get(w);
  const explanation = explainRank(w,evidence), note = researchedNote(w,today), lead = leadFor(w);
  const disputedPeers = !!evidence && evidence.state !== 'unscored' && S.wines.some(x => x.saved);
  const picked = alternatives(w,S.items,{year:yearNow(),maxPrice:S.f.price,
    onShelf:(other,row) => inFyndScope('shelf',other,row,clock), evidence:other => S.fyndEvidence.get(other)});
  const cheaper = picked.find(x => x.it.w.price < w.price);
  const myVote = S.taste[wineKey(w)];
  const taste = it.taste || (!w.rating ? tasteFit(w,tasteExamples(),yearNow()) : null);
  const facts = [
    ['Country', w.country], ['Region', w.region], ['Grapes', w.grapes.join(', ')], ['Style', w.style],
    ['Listed vintage', w.vint], ['Volume', w.vol && volume(w.vol)], ['Alcohol', w.abv != null && `${nf1.format(w.abv)} %`],
    ['Sugar', w.sugar > 0 && `${nf1.format(w.sugar * 10)} g/l`], ['Packaging', w.packaging],
    ['Assortment', w.assortment], ['Organic', w.organic && 'Yes'], ['Launched', date(w.launched)],
    ['Article no.', w.art], ['Stores', w.stores && `Carried by ${nf.format(w.stores)} stores`],
  ].filter(([, v]) => v);
  $('#detail').innerHTML = `
    <div class="sheet-head">
      <p class="kind">${esc([w.type, w.organic ? 'Organic' : ''].filter(Boolean).join(' · '))}</p>
      <button class="close" type="button" aria-label="Close">×</button>
    </div>
    <div class="d-hero">
      <div class="d-text">
        <h2 class="d-name">${esc(w.name)} <span>${esc(w.thin || '')}</span></h2>
        <p class="d-prod">${esc([w.prod, w.vint].filter(Boolean).join(' · '))}</p>
        <p class="d-price">${esc(price(w.price))}${w.vol && w.vol !== 750 ? ` <small>${esc(volume(w.vol))}</small>` : ''}</p>
      </div>
      <img class="d-img" src="${esc(cdn(w.id, 200))}" alt="" width="52" height="184" decoding="async"
        onerror="if (!this.dataset.fb) { this.dataset.fb = 1; this.src = '${esc(thumb(w))}'; } else this.remove()">
    </div>
    <div class="cards">
      <div class="card stock ${stockClass(it)}">
        <div class="k">${esc(here)}</div>
        <div class="v">${esc(stockText(it))}</div>
        <div class="s">${it.order ? `<a href="${esc(sbUrl(w))}" target="_blank" rel="noopener">Order on systembolaget.se</a>, pick up in any store` : (it.uncertain || (it.fynd && it.elsewhere)) ? `${it.uncertain && st ? `${esc(checkText(st, clock.now))}. ` : ''}<a href="${esc(sbUrl(w))}" target="_blank" rel="noopener">Check current stock at Systembolaget</a>` : it.multi ? 'Per store below' : it.shelf ? `Shelf ${esc(it.shelf)}` : it.stock == null ? 'Not stocked yet' : 'No shelf listed'}</div>
      </div>
      ${ratingCard(w)}
    </div>
    <section class="yours near" aria-label="Nearby stores">
      <button class="compare-btn" type="button" data-near>Find near me</button>
      <p class="meta" id="near-status" role="status"></p>
      <div id="near-list"></div>
    </section>
    ${explanation ? `<section class="note"><strong>${esc(explanation.title)}</strong> · ${esc(explanation.text)}
      ${explanation.caveat ? `<p class="meta">${esc(explanation.caveat)}</p>` : ''}
      ${disputedPeers ? '<p class="meta">A match you reported may still count among these peers until the nightly update.</p>' : ''}</section>` : ''}
    ${lead ? `<section class="note"><strong>Producer lead, unrated</strong> · ${lead.above} of ${lead.of} comparable rated wines listed under ${esc(w.prod)} score above similar bottles at similar prices.
      <p class="meta">Compared: ${esc(lead.from.slice(0,5).map(x => x.title || x.name).join(', '))}${lead.of > 5 ? ' and others' : ''}. The listed name may be an importer, and their ratings may span vintages. This wine has no rating of its own, and this is not a Fynd pick.</p></section>` : ''}
    ${note ? `<section class="note"><strong>Research note · ${esc(note.vintage)}</strong>
      <p>${esc(note.text)}</p><p class="meta"><a href="${esc(note.url)}" target="_blank" rel="noopener">${esc(note.source)}</a>
      · Checked ${esc(date(note.checked))}. Not a stock check.</p></section>` : ''}
    ${w.vint && !it.order ? '<p class="meta">Stock is reported by article. The exact vintage on the shelf is not verified.</p>' : ''}
    ${taste ? `<p class="note"><strong>Worth exploring</strong> · Similar to ${esc(taste.title)} (${esc(taste.reasons.join(', '))}). Not a quality rating.</p>` : ''}
    ${picked.length ? `<section class="yours"><h3>Similar bottles at your store</h3>
      ${cheaper ? `<p class="meta">${esc(price(w.price-cheaper.it.w.price))} less for ${esc(cheaper.it.w.title)}. ${esc(cheaper.reasons.join(', '))}.</p>` : ''}
      ${picked.map(({it:alt,reasons}) => `<div class="ys"><button class="linkbtn" type="button" data-alternative="${alt.w.i}">${esc(alt.w.title)}</button><span>${esc(price(alt.w.price))}</span></div><p class="meta">${esc(reasons.join(' · '))} · ${esc(stockText(alt))}</p>`).join('')}</section>` : ''}
    <section class="yours"><h3>Your taste</h3>
      <div class="chips" role="group" aria-label="Your taste, saved on this device">
        <button class="chip" type="button" data-taste="again" aria-pressed="${myVote === 'again'}">Would buy again</button>
        <button class="chip" type="button" data-taste="not-style" aria-pressed="${myVote === 'not-style'}">Not my style</button>
      </div>
      <p class="meta">About your style, not the wine’s quality. It only guides exploring unrated bottles, never ratings or rankings. Saved on this device.</p>
    </section>
    <div class="yours" id="yours" data-w="${w.i}" hidden></div>
    <p class="match">${matchText(w)}</p>
    <dl class="facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <div class="links">
      <a href="${esc(sbUrl(w))}" target="_blank" rel="noopener">systembolaget.se</a>
      ${w.viv && RATED.has(w.band) ? `<a href="https://www.vivino.com/w/${encodeURIComponent(w.viv)}" target="_blank" rel="noopener">vivino.com</a>` : ''}
    </div>
    ${reportLine(w)}
    ${it.fynd && it.elsewhere ? '' : `<p class="meta">${esc(st ? `${checkText(st, clock.now)}. A snapshot, not live stock.`
      : S.storeId === MINE ? 'Each store’s check time is listed under Your stores. Snapshots, not live stock.'
      : `Range checked ${checkLabel(S.meta.orders?.checked_at, clock.now)}.`)}</p>`}`;
  S.detailItem = it;
  if (S.nearby?.w !== w) S.nearby = null; // another wine: drop the old lookup; the same wine redrawn keeps it
  renderNear();
  openDialog($('#detail-dlg'));
  $('#detail').scrollTop = 0;
  fillYours(it);
}

const SNAP_CLASS = { positive: 'ok', seen: 'soon', early: 'soon', unknown: 'soon', out: 'out', absent: 'out' };

function storeStockRow(s, snap, d = null) {
  const place = [d != null ? `${nf1.format(d)} km` : '', s.town].filter(Boolean).join(' · ');
  return `<div class="ys"><span>${esc(s.name)}<small>${esc(place)}</small></span>
    <span class="v ${SNAP_CLASS[snap.kind] ?? ''}">${esc(snap.text + (snap.shelf ? ` · Shelf ${snap.shelf}` : ''))}
      <small>${esc(snap.check)}</small></span></div>`;
}

// "Find near me": this wine's last snapshot in the 10 nearest stores. Location is asked for only on the tap, used on
// the phone to sort the store list, and not kept. Without it, the pinned stores are shown instead.
const NEAR_STORES = 10;

const locate = () => new Promise(resolve => {
  if (!navigator.geolocation) { resolve({ coords: null, denied: false }); return; }
  navigator.geolocation.getCurrentPosition(p => resolve({ coords: p.coords, denied: false }),
    err => resolve({ coords: null, denied: err?.code === 1 }), { maximumAge: 600000, timeout: 10000 });
});

async function findNear(w) {
  const view = { w, generation: S.meta.generation, phase: 'locating', located: false, denied: false, rows: [] };
  S.nearby = view;
  // Another wine, a closed sheet, a second tap or new data: this lookup's late answers no longer count.
  const snap=S.snap;
  const current = () => S.nearby === view && S.snap===snap && S.meta.generation === view.generation && $('#detail-dlg').open;
  renderNear();
  const { coords, denied } = await locate();
  if (!current()) return;
  const near = nearestStores(S.stores, coords, NEAR_STORES);
  view.located = near.length > 0;
  view.denied = denied;
  view.rows = view.located ? near : S.stores.filter(s => S.favs.has(s.id)).map(s => ({ store: s, d: null }));
  view.phase = 'loading';
  renderNear();
  await settleBounded(view.rows, PARALLEL, row => availOf(row.store.id,snap), {
    active: current,
    onSettled: (result, k) => {
      view.rows[k].result = result;
      if (current()) renderNear();
    },
  });
  if (!current()) return;
  view.phase = 'done';
  renderNear();
}

function renderNear() {
  const view = S.nearby, box = $('#near-list');
  if (!view || !box) return;
  const onSale = launchPhase(view.w, clock) === 'active';
  const rows = view.rows.map(({ store: s, d, result }) => ({ s, d, snap: result
    ? describeSnapshot(s, { ok: result.ok, row: result.value?.get(view.w.i) }, clock.now, onSale)
    : { kind: 'loading', text: 'Checking…', shelf: null, check: '' } }));
  const why = view.located ? '' : view.denied ? 'Location access was denied. ' : 'Couldn’t use your location. ';
  $('#near-status').textContent = view.phase === 'locating' ? 'Finding your location…'
    : !rows.length ? `${why}Allow location for this site, or pin stores with ☆ in the store picker to check those.`
    : view.phase === 'loading' ? `${why}Checking ${view.located ? 'the nearest' : 'your pinned'} stores…`
    : `${why}${view.located ? '' : 'Showing your pinned stores. '}${summarizeNearby(rows.map(r => r.snap))}`;
  box.innerHTML = rows.length ? rows.map(r => storeStockRow(r.s, r.snap, r.d)).join('')
    + '<p class="meta">Store snapshots, not live stock. The vintage on the shelf isn’t verified.</p>' : '';
}
$('#detail-dlg').addEventListener('close', () => { S.nearby = null; });

// Stock and shelf for this wine in each pinned store (other than the one shown).
async function fillYours(it) {
  const ids = [...S.favs].filter(id => id !== S.storeId && S.stores.some(s => s.id === id));
  const el = $('#yours');
  if (!ids.length || !el) return;
  el.hidden = false;
  el.innerHTML = '<h3>Your stores</h3><p class="meta">Loading…</p>';
  const snap=S.snap;
  const results=await settleBounded(ids,PARALLEL,id=>availOf(id,snap));
  const maps=results.map(r=>r?.ok?r.value:null);
  if (!el.isConnected || S.detailItem !== it || !$('#detail-dlg').open || el.dataset.w !== String(it.w.i)) return; // another wine opened meanwhile
  const onSale=launchPhase(it.w,clock)==='active';
  el.innerHTML = '<h3>Your stores</h3>' + ids.map((id,k)=>{
    const st=S.stores.find(x=>x.id===id);
    return storeStockRow(st,describeSnapshot(st,{ok:!!maps[k],row:maps[k]?.get(it.w.i)},clock.now,onSale));
  }).join('');
}

// ---------- start

// The saved snapshot opens at once; the site is checked in the background. A newer snapshot replaces the one on screen
// only when its catalogue and the chosen store's stock have both arrived, in one synchronous step.

const CHECK_MS = 30 * 60_000; // how long a successful check lasts
const RETRY_MS = 5 * 60_000; // after a failed or incomplete one
const UNREACHABLE = "Couldn't reach the site (offline or signed out)";
const INCOMPLETE = "The latest update couldn't be loaded completely";
let refreshing = null, nextCheck = 0, booted = false;

// Run a re-render, then put the first visible wine (or the next one that is still listed) back where it was.
function keepPlace(render) {
  const listTop = () => $('#list').getBoundingClientRect().top;
  const top = listTop();
  const from = Math.floor((Math.max(0, $('.top').getBoundingClientRect().bottom) - top) / ROW_H);
  const before = scrollY > 0 && from >= 0
    ? list.items.slice(from, from + 20).map((it, k) => ({ id: it.w.id, y: top + (from + k) * ROW_H })) : [];
  render();
  if (!before.length) return;
  const at = new Map(list.items.map((it, i) => [it.w.id, i]));
  const anchor = before.find(b => at.has(b.id));
  if (anchor) scrollBy(0, listTop() + at.get(anchor.id) * ROW_H - anchor.y);
}

// Explicit denial is different from offline: clear rendered data and require an authenticated request before
// reopening a saved view. The nonsecret flag prevents an offline reload after a known sign-out.
function lockView() {
  authLocked=true;
  store.set('authLocked',true);
  activate(null);
  Object.assign(S,{snap:null,next:null,loaded:false,catalogReady:false,wines:[],stores:[],meta:{},items:[],
    shelfItems:new Map(),orders:{},fyndReady:false,fyndPending:null,fyndRank:[],fyndEvidence:new Map(),
    fyndBase:new Map(),fyndLeads:new Map(),detailItem:null,nearby:null,showStockNote:false});
  for (const dlg of document.querySelectorAll('dialog[open]')) dlg.close();
  list.setItems([]);
  // The virtual rows may be recycled but hidden; remove their previous text as well.
  for (const row of list.pool) row.remove();
  list.pool=[];
  $('#detail').textContent='';
  $('#store-list').textContent='';
  $('#store-meta').textContent='';
  $('#store-name').textContent='Sign in required';
  $('#summary').textContent='Sign in to view the wine catalogue.';
  for (const id of ['#fresh','#offline','#fynd-note','#note','#empty']) $(id).hidden=true;
  const help=$('#startup-help');
  help.hidden=false;
  help.firstChild.textContent='Your session has ended. To see the catalogue, ';
}

function showStatus(problem = '') {
  const note = $('#offline');
  note.hidden = !problem;
  note.textContent = problem ? `${problem}: showing saved data, stock checked ${checkLabel(S.meta.stock_checked_at,clock.now)}. ` : '';
  if (!problem) return;
  const reload = document.createElement('a'); // a real page load, so an expired session gets its sign-in page
  reload.href = './';
  reload.textContent = 'Reload';
  note.append(reload, ' to retry or sign in.');
}

// Put a snapshot on screen. Everything derived from the previous one goes with it.
function show(snap, rows) {
  const first = !S.snap;
  keepPlace(() => {
    for (const s of snap.stores) s.hay = norm(`${s.name} ${s.address || ''} ${s.town} ${s.id}`);
    snap.stores.sort((a, b) => a.town.localeCompare(b.town, 'sv') || a.name.localeCompare(b.name, 'sv'));
    Object.assign(S, { snap, wines: snap.wines, stores: snap.stores, meta: snap.meta, items: [], shelfItems: new Map(),
      orders: {}, loaded: false, detailItem: null, fyndReady: false, fyndPending: null, fyndRank: [],
      fyndEvidence: new Map(), fyndBase:new Map(), fyndLeads:new Map(), catalogReady: true });
    activate(snap);
    if (!snap.saved) { authLocked=false; store.set('authLocked',false); }
    applyReports();
    if (!first && S.f.fynd) refreshFynd(rows); // no "Loading Fynd" gap in a list that is being read
    showStatus(snap.saved ? 'Saved catalogue; checking for updates' : '');
    const m = S.meta, id = S.storeId;
    $('#store-meta').textContent = `${nf.format(m.wines)} wines, ${nf.format(m.rated)} with a confirmed Vivino rating. `
      + `Stock checked ${checkLabel(m.stock_checked_at, clock.now)}; ratings checked ${m.ratings_checked?.join(' to ') ?? '–'}.`;
    syncControls();
    if (id && (S.stores.some(s => s.id === id) || (id === MINE && S.favs.size) || (id === ORDERS && m.orders))) {
      if (ready(snap)) renderStore({ keepScroll: !first });
      else void pickStore(id);
      return;
    }
    S.storeId = null;
    S.showStockNote = false;
    $('#store-name').textContent = 'Pick a store';
    $('#note').hidden = true;
    $('#fresh').textContent = '';
    if (S.f.fynd) { buildOptions(); apply({ keepScroll: !first }); }
    else {
      list.setItems([]);
      $('#summary').textContent = 'Pick a store to see its wines.';
      if (first) $('#store-btn').click();
    }
    void persist(snap);
  });
  $('#startup-help').hidden = true;
}

function showFirst(snap) {
  try { show(snap); } catch (err) {
    S.snap = null;
    S.catalogReady = false;
    throw err;
  }
}

// Swap in the waiting snapshot, unless a dialog is open (closing it tries again) or it lacks a store chosen meanwhile.
async function swapWhenClear() {
  const next = S.next;
  if (!next || document.querySelector('dialog[open]')) return;
  let ok;
  try { ok=await complete(next.snap,needed); } catch(err) {
    if (err.code==='auth') { lockView(); return; }
    throw err;
  }
  if (S.next !== next) return;
  if (!ok) {
    S.next = null;
    nextCheck = Date.now() + RETRY_MS;
    checked(false, INCOMPLETE);
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  S.next = null;
  show(next.snap, next.rows);
}

// A check ended without a swap: say whether what's on screen is what the site has now.
function checked(current, problem = '') {
  const changed = S.snap.saved === current;
  S.snap.saved = !current;
  keepPlace(() => {
    showStatus(problem);
    if (S.storeId && (changed || !S.loaded || partialMine(S.snap)) && (ready(S.snap)||partialMine(S.snap))) renderStore({keepScroll:true});
  });
}

async function check() {
  const shown = S.snap;
  let next, rows, error, ok = false;
  try {
    next = await fetchCore(shown);
    ok = await complete(next, needed);
    if (ok && shown && next !== shown && S.f.fynd) {
      rows = await fyndRows(next);
      ok = await complete(next, needed); // another store may have been picked meanwhile
    }
  } catch (err) {
    if (err.code==='auth') { nextCheck=Date.now()+RETRY_MS; lockView(); return; }
    error = err;
  }
  nextCheck = Date.now() + (ok ? CHECK_MS : RETRY_MS);
  if (!shown) {
    if (!next) throw error;
    showFirst(next); // nothing better to show: even without its store. Saved only once that has loaded.
  } else if (next === shown && ok) checked(true);
  else if (ok) {
    S.next = { snap: next, rows };
    await swapWhenClear();
  } else checked(false, next ? INCOMPLETE : UNREACHABLE);
}

// One check at a time; it follows the store choice, so callers can share it. Never rejects because of the network.
function refresh(force = false) {
  if (refreshing) return refreshing;
  if (S.next) return swapWhenClear();
  if (!force && Date.now() < nextCheck) return Promise.resolve();
  refreshing = check()
    .catch(err => console.warn('Wine catalogue refresh failed', err))
    .finally(() => { refreshing = null; });
  return refreshing;
}

function recheck(resumed) {
  if (!booted || document.visibilityState === 'hidden') return;
  void refresh(resumed && (!S.snap || S.snap.saved)); // unconfirmed data is checked on every return to the app
}

async function start() {
  const help = $('#startup-help');
  S.storeId = store.get('store');
  const open = async options => {
    const saved = await openSaved(needed, options);
    if (!saved) return;
    try { showFirst(saved); } catch (err) { console.warn('Saved wine catalogue could not be shown', err); }
  };
  if (!authLocked) await open();
  if (S.snap) void refresh(true);
  else {
    await refresh(true);
    if (!S.snap && !authLocked) {
      await open({ cacheTimeoutMs: 10_000 }); // no network either: give slow storage a real chance
      if (S.snap) showStatus(UNREACHABLE);
    }
  }
  booted = true;
  if (S.snap) return;
  if (authLocked) { lockView(); return; }
  $('#summary').textContent = 'Could not load the wine catalogue.';
  help.hidden = false;
  // Keep the reload link usable even if app initialization itself failed.
  help.firstChild.textContent = 'The app could not start. If you are connected, ';
}

// How far the shown stores' checks can be trusted at a given time; it changes when a check gets too old.
const checkStates = now => S.stores.filter(s => (S.storeId === MINE ? S.favs.has(s.id) : s.id === S.storeId))
  .map(s => storeCheck(s, now).state).join();

function refreshClock() {
  if (document.visibilityState === 'hidden') return;
  const prev = clock;
  clock = marketClock();
  today = clock.today;
  if ((!S.storeId && !S.f.fynd) || !S.wines.length) return;
  if (S.storeId && (prev.today !== today || checkStates(prev.now) !== checkStates(clock.now))) {
    if (S.loaded) keepPlace(() => renderStore({ keepScroll: true }));
    else void pickStore(S.storeId);
    return;
  }
  // A signed timestamp can cross its launch time while the app stays open.
  if (prev.today !== today || S.wines.some(w => w.launchAt && launchPhase(w, prev) !== launchPhase(w, clock))) {
    apply({ keepScroll: true });
  }
}
document.addEventListener('visibilitychange', () => { refreshClock(); recheck(true); });
addEventListener('online', () => recheck(true));
setInterval(() => { refreshClock(); recheck(false); }, 30_000);

start();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {}); // offline copies
