// The manifest, decoded catalogue, and store directory are accepted only as one generation (a "snapshot"), and stock
// and sidecars only for the snapshot they were built with. A generation's files never change, so a saved copy of the
// same generation is as good as the site's.
//
// On disk every file is stored under its generation. LAST_GOOD names the one to open and is written last, so an
// interrupted, failed or incomplete update leaves the previous complete snapshot in place.
export const SCHEMA = 2;
export const norm = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const CACHE = 'wine-snapshot-v2';
const LAST_GOOD = 'data/.last-good';
const LEGACY_CORE = 'data/.complete-core'; // earlier versions: one core entry, other files under their site paths
const savedKey = (generation, file) => `data/.saved/${encodeURIComponent(generation)}/${file}`;

const REQUEST_TIMEOUT_MS = 15_000;
const CACHE_TIMEOUT_MS = 2_000;

// A stalled response (including a body that never finishes) must not prevent
// fallback. Race explicitly as not every browser/cache implementation settles
// promptly when aborted. Late replies cannot commit a snapshot.
async function within(operation, ms, message, cancel = () => {}) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => { reject(new Error(message)); cancel(); }, ms);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

async function getJSON(path, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  return within(async () => {
    const r = await fetch(path, { cache: 'no-cache', credentials: 'same-origin', redirect:'manual', signal: controller.signal });
    // A redirect/denial is not a network outage. The app must hide locally saved data until authorized again.
    if (r.redirected || r.type==='opaqueredirect' || (r.status>=300 && r.status<400) || r.status===401 || r.status===403) {
      throw Object.assign(new Error(`${path}: sign-in required (redirected or denied)`),{code:'auth'});
    }
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json();
  }, timeoutMs, `${path}: request timed out`, () => controller.abort());
}

const readSaved = (key, timeoutMs = CACHE_TIMEOUT_MS) =>
  within(async () => (await (await caches.open(CACHE)).match(key))?.json(), timeoutMs, 'saved data timed out');

const put = (cache, key, data) =>
  cache.put(key, new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } }));

function coreData({ w, directory, meta } = {}) {
  if (!meta?.generation || [w, directory, meta].some(p => p?.schema !== SCHEMA || p.generation !== meta.generation)
      || !Array.isArray(w.wines) || !Array.isArray(directory.stores) || !w.lookups) {
    throw new Error('incomplete catalogue generation');
  }
  const stores = directory.stores.map(s => ({ ...s })); // the page adds to these; the saved copy stays as published
  const L = w.lookups;
  const at = (k, i) => (i == null ? null : L[k][i]);
  // The build leaves out empty fields (build.py ROW_DEFAULTS): missing means null, no grapes, band "", 0 stores.
  const wines = w.wines.map((r, i) => {
    const x = {
      i, id: r.id, art: r.art, name: r.name, thin: r.thin ?? null, prod: r.prod ?? null, vint: r.vint ?? null,
      price: r.price, vol: r.vol, abv: r.abv ?? null, sugar: r.sugar ?? null, country: at('country', r.c),
      region: at('region', r.r), type: at('type', r.ty), style: at('style', r.st),
      grapes: (r.g ?? []).map(g => L.grape[g]), assortment: at('assortment', r.as), packaging: at('packaging', r.pk),
      organic: !!r.org, launched: r.new ?? null, launchAt: r.launch_at ?? null, viv: r.viv ?? null, band: r.band ?? '', rating: r.rat ?? null,
      count: r.cnt ?? null, adj: r.adj ?? null, value: r.val ?? null, checked: r.rchk ?? null, stores: r.ns ?? 0,
      img: !!r.img,
    };
    x.title = x.thin ? `${x.name} ${x.thin}` : x.name;
    x.hay = norm([x.title, x.prod, x.vint, x.country, x.region, x.style, x.type, x.art, ...x.grapes].join(' '));
    return x;
  });
  // Name order once, as a number, so every sort can break ties cheaply.
  const coll = new Intl.Collator('sv');
  [...wines].sort((a, b) => coll.compare(a.title, b.title)).forEach((x, k) => { x.rank = k; });
  const indices = new Map(wines.map(x => [String(x.id), x.i]));
  if (indices.size !== wines.length || wines.some(x => x.id == null)) throw new Error('invalid catalogue IDs');
  return { wines, stores, meta, indices };
}

// saved:   not confirmed as the site's current generation (the page updates this after each check)
// onDisk:  offline opens already use this generation
// stock:   store id -> Map(wine index -> [stock, shelf]), loaded stores only (stock null = not stocked yet)
// unsaved: files fetched but not yet written to disk
function makeSnapshot(core, fromDisk) {
  const data = coreData(core);
  return { ...data, generation: data.meta.generation, saved: fromDisk, onDisk: fromDisk, core: fromDisk ? null : core,
    stock: new Map(), loading: new Map(), unsaved: new Map() };
}

// ---------- stock and sidecars of one snapshot

function stockEntry(snap, sid) {
  const name = encodeURIComponent(sid);
  return {
    file: `avail/${name}`,
    path: `data/avail/${name}.json`,
    // Stable product IDs on disk. Convert to *this catalogue's* indices only after validating identity.
    verify(payload) {
      if (payload?.generation !== snap.generation) {
        throw Object.assign(new Error('stock snapshot does not match the catalogue'), { code: 'generation' });
      }
      if (payload.schema !== SCHEMA || payload.store !== sid || !Array.isArray(payload.rows)) {
        throw new Error('invalid stock snapshot');
      }
      const rows = new Map();
      for (const [pid, stock, shelf] of payload.rows) {
        const i = snap.indices.get(String(pid));
        if (i == null || rows.has(i)) throw new Error('invalid product in stock snapshot');
        rows.set(i, [stock, shelf]);
      }
      return rows;
    },
  };
}

async function fromDisk(snap, { file, path, verify }, timeoutMs) {
  for (const key of [savedKey(snap.generation, file), path]) { // path: where earlier versions saved it
    try {
      const payload = await readSaved(key, timeoutMs);
      if (payload) return verify(payload);
    } catch { /* unreadable, or another generation's: as if it weren't there */ }
  }
  return undefined;
}

async function load(snap, entry, { requestTimeoutMs, cacheTimeoutMs } = {}) {
  const network = async () => {
    const payload = await getJSON(entry.path, requestTimeoutMs);
    const result = entry.verify(payload);
    snap.unsaved.set(entry.file, payload);
    if (snap.onDisk) void persist(snap);
    return result;
  };
  if (snap.onDisk) return (await fromDisk(snap, entry, cacheTimeoutMs)) ?? network();
  try {
    return await network();
  } catch (error) {
    if (error.code==='auth') throw error;
    const saved = await fromDisk(snap, entry, cacheTimeoutMs);
    if (saved) return saved;
    throw error;
  }
}

// Rejects with code 'generation' when the site has moved on from this snapshot.
export function loadStore(snap, id, options) {
  const sid = String(id);
  if (snap.stock.has(sid)) return Promise.resolve(snap.stock.get(sid));
  if (!snap.loading.has(sid)) {
    snap.loading.set(sid, load(snap, stockEntry(snap, sid), options)
      .then(rows => { snap.stock.set(sid, rows); return rows; })
      .finally(() => snap.loading.delete(sid)));
  }
  return snap.loading.get(sid);
}

// Optional sidecars may be missing; stale/cross-generation evidence must be recomputed or withheld.
export async function loadSidecar(snap, name, options) {
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error('invalid data sidecar');
  return load(snap, {
    file: `sidecar/${name}`,
    path: `data/${name}.json`,
    verify(payload) {
      if (payload?.generation !== snap.generation) throw new Error('sidecar does not match the catalogue generation');
      return payload;
    },
  }, options);
}

// ---------- opening, checking and replacing snapshots

// The last good snapshot with whatever saved stock `needed(snapshot)` asks for. Never touches the network.
export async function openSaved(needed = () => [], { cacheTimeoutMs } = {}) {
  try {
    const marker = await readSaved(LAST_GOOD, cacheTimeoutMs);
    const keys = marker?.schema === SCHEMA && marker.generation ? [savedKey(marker.generation, 'core')] : [];
    for (const key of [...keys, LEGACY_CORE]) {
      const core = await readSaved(key, cacheTimeoutMs);
      if (!core) continue;
      let snap;
      try { snap = makeSnapshot(core, true); } catch { continue; }
      if (key !== LEGACY_CORE && snap.generation !== marker.generation) continue;
      await Promise.all(needed(snap).map(async id => {
        const sid = String(id);
        const rows = await fromDisk(snap, stockEntry(snap, sid), cacheTimeoutMs);
        if (rows) snap.stock.set(sid, rows);
      }));
      return snap;
    }
  } catch { /* storage disabled, evicted or stalled; network use still works */ }
  return undefined;
}

// The site's current catalogue: `current` itself if that is still the one, otherwise a new snapshot. Nothing is saved.
export async function fetchCore(current, { requestTimeoutMs } = {}) {
  const get = name => getJSON(`data/${name}.json`, requestTimeoutMs);
  let known;
  if (current) {
    known = await get('meta');
    if (known?.schema === SCHEMA && known.generation === current.generation) return current;
  }
  const [w, directory, meta] = await Promise.all([get('wines'), get('stores'), known ?? get('meta')]);
  return makeSnapshot({ w, directory, meta }, false);
}

// Load the stock the page needs. `needed` is asked again after every wait, so the latest store choice decides:
// true means everything needed right now is loaded, false that something still needed could not be.
export async function complete(snap, needed, options) {
  for (;;) {
    const missing = needed(snap).map(String).filter(id => !snap.stock.has(id));
    if (!missing.length) return true;
    const results = await Promise.allSettled(missing.map(id => loadStore(snap, id, options)));
    const wanted = new Set(needed(snap).map(String));
    const denied=results.find(r=>r.status==='rejected'&&r.reason?.code==='auth');
    if (denied) throw denied.reason;
    if (results.some((r, k) => r.status === 'rejected' && wanted.has(missing[k]))) return false;
  }
}

let active;
let writes = Promise.resolve();

// Only the snapshot on screen may be written, so late replies for a replaced one cannot reach the disk.
export function activate(snap) { active = snap; }

// Save the active snapshot. Call it only once the shown view is complete: it replaces the last good one.
export function persist(snap) {
  writes = writes.then(async () => {
    if (snap !== active) return false;
    if (snap.onDisk && !snap.unsaved.size) return true;
    const cache = await caches.open(CACHE);
    const files = [...snap.unsaved];
    if (!snap.onDisk) await put(cache, savedKey(snap.generation, 'core'), snap.core);
    for (const [file, payload] of files) await put(cache, savedKey(snap.generation, file), payload);
    if (!snap.onDisk) {
      if (snap !== active) return false; // a newer view took over while the files wrote
      await put(cache, LAST_GOOD, { schema: SCHEMA, generation: snap.generation }); // the commit
      snap.onDisk = true;
      snap.core = null;
      await prune(cache, snap.generation).catch(() => {});
    }
    for (const [file] of files) snap.unsaved.delete(file);
    return true;
  }).catch(() => false); // full or disabled storage: the previous snapshot stays the last good one
  return writes;
}

async function prune(cache, generation) {
  const keep = savedKey(generation, '');
  for (const request of await cache.keys()) {
    if (!request.url.endsWith(LAST_GOOD) && !request.url.includes(keep)) await cache.delete(request);
  }
}
