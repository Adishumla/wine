// The manifest, decoded catalogue, and store directory are accepted only as one generation.
export const SCHEMA = 2;
export const norm = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const status = { saved: false };
const CACHE = 'wine-snapshot-v2';
const CORE = 'data/.complete-core';
let generation, wineIndices;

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
    const r = await fetch(path, { cache: 'no-cache', credentials: 'same-origin', signal: controller.signal });
    // In particular, never accept or save the Access sign-in page as application data.
    if (!r.ok || r.redirected) throw new Error(`${path}: HTTP ${r.status}${r.redirected ? ' (redirected)' : ''}`);
    return r.json();
  }, timeoutMs, `${path}: request timed out`, () => controller.abort());
}

async function readSaved(key, timeoutMs = CACHE_TIMEOUT_MS) {
  try {
    return await within(async () => (await (await caches.open(CACHE)).match(key))?.json(),
      timeoutMs, 'saved data timed out');
  } catch { return undefined; } // storage disabled/evicted; network use still works
}

function writeSaved(key, data) {
  return Promise.resolve().then(async () => {
    const cache = await caches.open(CACHE);
    await cache.put(key, new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } }));
  }).catch(() => {});
}

function coreData({ w, directory, meta } = {}) {
  if (!meta?.generation || [w, directory, meta].some(p => p?.schema !== SCHEMA || p.generation !== meta.generation)
      || !Array.isArray(w.wines) || !Array.isArray(directory.stores) || !w.lookups) {
    throw new Error('incomplete catalogue generation');
  }
  const stores = directory.stores;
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

export async function loadAll({ requestTimeoutMs = REQUEST_TIMEOUT_MS, cacheTimeoutMs = CACHE_TIMEOUT_MS } = {}) {
  let decoded;
  try {
    const [w, directory, meta] = await Promise.all(['wines', 'stores', 'meta'].map(n => getJSON(`data/${n}.json`, requestTimeoutMs)));
    const core = { w, directory, meta };
    decoded = coreData(core);
    // One CacheStorage entry is the commit marker: later opens cannot read a half-updated core.
    void writeSaved(CORE, core);
    status.saved = false;
  } catch (error) {
    const saved = await readSaved(CORE, cacheTimeoutMs);
    if (!saved) throw error;
    decoded = coreData(saved);
    status.saved = true;
  }
  const { indices, ...data } = decoded;
  generation = data.meta.generation;
  wineIndices = indices;
  return data;
}

export async function loadStore(id) {
  const sid = String(id), stockGeneration = generation, indices = wineIndices;
  if (!stockGeneration) throw new Error('no catalogue loaded');
  const path = `data/avail/${encodeURIComponent(sid)}.json`;
  // Stable product IDs on disk. Convert to *this catalogue's* indices only after validating identity.
  const translate = payload => {
    if (payload?.schema !== SCHEMA || payload.generation !== stockGeneration || payload.store !== sid
        || !Array.isArray(payload.rows)) throw new Error('stock snapshot does not match the catalogue');
    const seen = new Set();
    return payload.rows.map(([pid, stock, shelf]) => {
      const i = indices.get(String(pid));
      if (i == null || seen.has(i)) throw new Error('invalid product in stock snapshot');
      seen.add(i);
      return [i, stock, shelf];
    });
  };
  try {
    const payload = await getJSON(path);
    const rows = translate(payload);
    if (generation === stockGeneration) void writeSaved(path, payload);
    return { rows, saved: false };
  } catch (error) {
    const saved = await readSaved(path);
    if (!saved) throw error;
    return { rows: translate(saved), saved: true };
  }
}

// Optional sidecars may be missing; stale/cross-generation evidence must be recomputed or withheld.
export async function loadSidecar(name) {
  if (!generation || !/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error('invalid data sidecar');
  const expected = generation;
  const path = `data/${name}.json`;
  const verify = payload => {
    if (payload?.generation !== expected) throw new Error('sidecar does not match the catalogue generation');
    return payload;
  };
  try {
    const payload = verify(await getJSON(path));
    if (generation === expected) void writeSaved(path, payload);
    return payload;
  } catch (error) {
    const saved = await readSaved(path);
    if (!saved) throw error;
    return verify(saved);
  }
}
