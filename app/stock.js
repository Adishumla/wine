// Pure helpers for store stock snapshots: how far a check can be trusted, what it says, and which stores are near.
// Nothing here is live inventory. A snapshot is confirmed only with a zoned, recent check time and no stale/partial flag.

const HOUR = 3600e3;
export const MAX_AGE = 36 * HOUR; // a nightly check plus half a day of slack
const MAX_SKEW = 5 * 60e3; // a phone clock slightly behind is fine; a check from the future is not

const nf = new Intl.NumberFormat('sv-SE');
const swedish = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Stockholm', year: 'numeric', month: 'short',
  day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const read = at => Object.fromEntries(swedish.formatToParts(new Date(at)).map(p => [p.type, p.value]));

const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

// at: the instant, only when the source gave a time zone. day: the Swedish date of an older date-only or unzoned value.
export function parseCheck(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (ZONED.test(s)) {
    const at = Date.parse(s);
    if (Number.isFinite(at)) return { at, day: null };
  }
  const day = /^(\d{4}-\d{2}-\d{2})(?:[ T]|$)/.exec(s)?.[1];
  return { at: null, day: day && Number.isFinite(Date.parse(`${day}T12:00:00Z`)) ? day : null };
}

// Reads after "checked": "22 Dec 21:10", "22 Dec 2026 (exact time unknown)" or "at an unknown time". Swedish time.
export function checkLabel(raw, now = Date.now()) {
  const { at, day } = parseCheck(raw);
  if (at != null) {
    const p = read(at);
    return `${p.day} ${p.month}${p.year === read(now).year ? '' : ` ${p.year}`} ${p.hour}:${p.minute}`;
  }
  if (day) {
    const p = read(Date.parse(`${day}T12:00:00Z`));
    return `${p.day} ${p.month} ${p.year} (exact time unknown)`;
  }
  return 'at an unknown time';
}

// fresh | stale | partial | unknown. Whether the file came from a cache is irrelevant: the check time decides.
export function storeCheck(store, now = Date.now()) {
  const { at } = parseCheck(store?.chk);
  const state = store?.partial ? 'partial' : store?.stale ? 'stale'
    : at == null || at - now > MAX_SKEW ? 'unknown'
    : now - at > MAX_AGE ? 'stale' : 'fresh';
  return { state, at };
}

export function checkText(store, now = Date.now()) {
  const { state, at } = storeCheck(store, now), when = checkLabel(store?.chk, now);
  if (state === 'fresh') return `Checked ${when}`;
  const why = state === 'stale' ? ' · out of date' : state === 'partial' ? ' · incomplete check'
    : at != null ? ' · check time unreliable' : '';
  return `Last checked ${when}${why}`;
}

// A zero/zero aisle/section code is not a usable precise location. Do not infer a shelf from it.
export function specificShelf(raw) {
  const value=typeof raw==='string'?raw.trim():'';
  return value && !/(?:^|[-\s])0+[-\s]+0+$/.test(value) && !/^(?:unknown|none|null|0+)$/i.test(value) ? value : null;
}

// One wine in one store. result: { ok, row } where row is [stock, shelf], or undefined when the store doesn't list it.
// kind: positive (confirmed by a recent check) | seen (old or incomplete check) | early (not confirmed on sale)
//   | out | absent | unknown | failed
export function describeSnapshot(store, result, now = Date.now(), onSale = true) {
  if (!result?.ok) return { kind: 'failed', stock: null, shelf: null, text: 'Couldn’t load', check: '' };
  const fresh = storeCheck(store, now).state === 'fresh';
  const [stock = null, shelf = null] = result.row ?? [];
  const snap = (kind, text, where = null) => ({ kind, stock, shelf: where, text, check: checkText(store, now) });
  if (stock > 0) {
    if (!onSale) return snap('early', `${nf.format(stock)} ${fresh ? 'reported' : 'last seen'}, not confirmed on sale`);
    return fresh ? snap('positive', `${nf.format(stock)} in stock at last check`, specificShelf(shelf))
      : snap('seen', `${nf.format(stock)} last seen in stock`);
  }
  if (!fresh) return snap('unknown', result.row && stock != null ? 'Last seen sold out' : 'Stock unconfirmed');
  if (!result.row) return snap('absent', 'Not listed at last check');
  return stock == null ? snap('unknown', 'Listed, no stock reported') : snap('out', 'Sold out at last check');
}

export function summarizeNearby(snaps) {
  const count = kind => snaps.filter(s => s.kind === kind).length;
  const seen = count('seen'), early = count('early'), failed = count('failed');
  return [
    `In stock at ${count('positive')} of ${snaps.length} ${snaps.length === 1 ? 'store' : 'stores'} at a recent check`,
    seen && `last seen at ${seen} more, not confirmed`,
    early && `${early} stores report stock not confirmed on sale`,
    failed && `${failed} couldn’t be loaded`,
  ].filter(Boolean).join('; ') + '.';
}

// One wine over several stores: [{ stock, uncertain }]. Confirmed stock is totalled on its own, so an old count in one
// store neither inflates nor hides it. incomplete: a store couldn't be loaded, so "sold out" can't be confirmed.
export function combineStores(entries, { incomplete = false } = {}) {
  const positive = entries.filter(e => e.stock > 0);
  const fresh = positive.filter(e => !e.uncertain), seen = positive.filter(e => e.uncertain);
  const total = rows => rows.reduce((n, e) => n + e.stock, 0);
  return {
    stock: fresh.length ? total(fresh) : seen.length ? total(seen) : entries.some(e => e.stock != null) ? 0 : null,
    uncertain: !fresh.length && (incomplete || entries.some(e => e.uncertain)),
    freshStores: fresh.length,
    seenStock: total(seen),
    seenStores: seen.length,
  };
}

export function km(lat1, lng1, lat2, lng2) {
  const r = Math.PI / 180, x = (lng2 - lng1) * r * Math.cos(((lat1 + lat2) / 2) * r), y = (lat2 - lat1) * r;
  return 6371 * Math.hypot(x, y);
}

// The nearest stores with a known position, nearest first: [{ store, d }], d in km.
export function nearestStores(stores, coords, limit = 10) {
  if (!Number.isFinite(coords?.latitude) || !Number.isFinite(coords?.longitude)) return [];
  return stores.filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lng))
    .map(store => ({ store, d: km(coords.latitude, coords.longitude, store.lat, store.lng) }))
    .sort((a, b) => a.d - b.d || String(a.store.id).localeCompare(String(b.store.id)))
    .slice(0, limit);
}

// Runs fn over the items, at most `limit` at a time. A failure only marks its own item: { ok, value } or { ok, error }.
// Once active() is false no further item is started.
export async function settleBounded(items, limit, fn, { active = () => true, onSettled = () => {} } = {}) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length && active()) {
      const k = next++;
      try { out[k] = { ok: true, value: await fn(items[k]) }; }
      catch (error) { out[k] = { ok: false, error }; }
      onSettled(out[k], k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
