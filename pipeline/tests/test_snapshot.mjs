import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const source = await readFile(new URL('../../app/data.js', import.meta.url), 'utf8');
const { openSaved, fetchCore, complete, loadStore, loadSidecar, activate, persist } =
  await import('data:text/javascript,' + encodeURIComponent(source));

// ---------- mocks: a site and a CacheStorage
const ORIGIN = 'https://wine.test/';
const network = new Map(), cache = new Map();
let lastSignal, requests = [], refuseWrite = () => false;
globalThis.fetch = async (path, { signal } = {}) => {
  lastSignal = signal;
  requests.push(path);
  let body = network.get(path);
  if (body instanceof Promise) body = await body;
  if (body === 'stall') return new Promise(() => {});
  if (body === 'stall-body') return { ok:true, redirected:false, status:200, json:() => new Promise(() => {}) };
  if (body === 'redirect') return { ok:true, redirected:true, status:200, json:async () => ({}) };
  if (body === 'opaque') return {ok:false,type:'opaqueredirect',status:0};
  if (body === 'denied') return new Response('',{status:403});
  if (!body) throw new Error('simulated offline');
  return Response.json(body);
};
globalThis.caches = { open: async () => ({
  match: async path => cache.get(path)?.clone(),
  put: async (path, r) => {
    if (refuseWrite(path)) throw new Error('simulated full storage');
    cache.set(path, r.clone());
  },
  keys: async () => [...cache.keys()].map(k => ({ url: ORIGIN + k })),
  delete: async r => cache.delete(r.url.slice(ORIGIN.length)),
}) };
const settle = () => new Promise(resolve => setImmediate(resolve));
const quick = { requestTimeoutMs:20, cacheTimeoutMs:50 };

const envelope = (generation, payload) => ({ schema:2, generation, ...payload });
const Alpha = { id:'A', art:'10001', name:'Alpha' }, Beta = { id:'B', art:'10002', name:'Beta' };
const STORES = ['0113', '0200', 'orders'];
const core = (gen, wines) => ({
  w: envelope(gen, { wines, lookups:{} }),
  directory: envelope(gen, { stores:[{ id:'0113' }, { id:'0200' }] }),
  meta: envelope(gen, { wines:wines.length, stock_checked_at:`${gen} time`, orders:{ wines:1 } }),
});
const stock = (gen, store = '0113', rows = [['A',6,'R-01']]) => envelope(gen, { store, rows });
const publish = (gen, wines) => {
  const c = core(gen, wines);
  network.set('data/wines.json', c.w);
  network.set('data/stores.json', c.directory);
  network.set('data/meta.json', c.meta);
  for (const id of STORES) network.set(`data/avail/${id}.json`, stock(gen, id));
};
const need = (...ids) => () => ids;
const adopt = async snap => { activate(snap); return persist(snap); };
const reopen = (...ids) => openSaved(need(...ids), quick);

// ---------- first visit, then a cached start that makes no request
assert.equal(await reopen('0113'), undefined);
publish('genA', [Alpha, Beta]);
let shown = await fetchCore();
assert.equal(await complete(shown, need('0113')), true);
assert.equal(shown.saved, false);
assert.equal(await adopt(shown), true);
requests = [];
shown = await reopen('0113');
assert.equal(shown.generation, 'genA');
assert.equal(shown.saved, true);
assert.deepEqual([...shown.stock.get('0113')], [[0,[6,'R-01']]]);
assert.deepEqual(requests, []);
activate(shown);

// The site still has this generation: only the manifest is needed to confirm it.
assert.equal(await fetchCore(shown), shown);
assert.deepEqual(requests, ['data/meta.json']);

// ---------- new core B, but its store fails in every way: A stays complete on disk
publish('genB', [Beta, Alpha]);
for (const failure of ['stall', 'stall-body', 'redirect', undefined, stock('genA'), stock('genB', 'WRONG STORE'),
  stock('genB', '0113', [['unknown',500,'X']]), stock('genB', '0113', [['A',1,'X'],['A',2,'X']])]) {
  network.set('data/avail/0113.json', failure);
  const next = await fetchCore(shown, quick);
  assert.equal(next.generation, 'genB');
  if (failure==='redirect') await assert.rejects(complete(next,need('0113'),quick),{code:'auth'});
  else assert.equal(await complete(next, need('0113'), quick), false);
  if (String(failure).startsWith('stall')) assert.equal(lastSignal.aborted, true);
  assert.equal(await persist(next), false); // never shown, so never saved
  const again = await reopen('0113');
  assert.equal(again.generation, 'genA');
  assert.equal(again.meta.stock_checked_at, 'genA time');
  assert.deepEqual([...again.stock.get('0113')], [[0,[6,'R-01']]]);
}

// Expired sign-in, stalls and a half-deployed core are rejected without touching A.
const metaB = network.get('data/meta.json');
for(const denial of ['redirect','opaque','denied']) {
  network.set('data/meta.json',denial);
  await assert.rejects(fetchCore(shown,quick),{code:'auth'});
}
for (const stall of ['stall', 'stall-body']) {
  network.set('data/meta.json', stall);
  await assert.rejects(fetchCore(shown, quick), /request timed out/);
}
network.set('data/meta.json', metaB);
network.set('data/stores.json', core('genA', []).directory);
await assert.rejects(fetchCore(shown, quick), /incomplete catalogue generation/);
assert.equal((await reopen('0113')).generation, 'genA');

// A store not saved for A cannot take B's stock, and says why.
await assert.rejects(loadStore(shown, '0200', quick), { code:'generation' });
assert.equal(shown.stock.has('0200'), false);
console.log('Incomplete, stalled, redirected and mismatched updates keep the last good snapshot');

// ---------- a write that fails before the commit leaves A as the last good snapshot
publish('genB', [Beta, Alpha]);
let next = await fetchCore(shown);
assert.equal(await complete(next, need('0113')), true);
refuseWrite = path => path === 'data/.last-good';
assert.equal(await adopt(next), false);
assert.equal((await reopen('0113')).generation, 'genA');
refuseWrite = () => false;

// ---------- complete B replaces A; a late reply for A changes nothing
activate(shown);
let release;
network.set('data/avail/0200.json', new Promise(resolve => { release = resolve; }));
const late = loadStore(shown, '0200');
await settle();
assert.equal(await adopt(next), true);
release(stock('genA', '0200'));
await late;
await settle();
assert.equal(await persist(shown), false);
assert.equal([...cache.keys()].some(k => k.includes('genA')), false);
network.clear();
shown = await reopen('0113');
assert.equal(shown.generation, 'genB');
assert.deepEqual([...shown.stock.get('0113')], [[1,[6,'R-01']]]); // the same bottle at its new index
assert.equal(next.stock.has('0200'), false);
console.log('A complete update swaps atomically and late replies are ignored');

// ---------- the latest store choice wins while an update is loading
publish('genC', [Alpha, Beta]);
let selection = '0113', fail;
network.set('data/avail/0113.json', new Promise((_, reject) => { fail = reject; }));
next = await fetchCore(shown);
let done = complete(next, () => [selection], quick);
await settle();
selection = '0200';
fail(new Error('simulated failure'));
assert.equal(await done, true);
assert.deepEqual([...next.stock.keys()], ['0200']);
network.set('data/avail/0113.json', 'stall');
next = await fetchCore(shown);
selection = '0200';
done = complete(next, () => [selection], quick);
selection = '0113'; // chosen after the request went out, and it can't be loaded
assert.equal(await done, false);

// Several pinned stores need all of them; order-only and no store at all are complete views too.
assert.equal(await complete(next, need('0113', '0200'), quick), false);
assert.equal(await complete(next, need('orders'), quick), true);
next = await fetchCore(shown);
assert.equal(await complete(next, need(), quick), true);
assert.equal(await adopt(next), true);
assert.equal((await reopen()).generation, 'genC');

// A store opened later joins the saved snapshot by itself.
await loadStore(next, 'orders');
await persist(next);
assert.equal((await reopen('orders')).stock.has('orders'), true);
assert.equal((await reopen('0113')).stock.size, 0);
console.log('Store selection races, pinned stores, order-only and no store passed');

// ---------- sidecars
shown = await reopen();
activate(shown);
network.set('data/fynd.json', { schema:1, generation:'genB', rows:{} });
await assert.rejects(loadSidecar(shown, 'fynd'), /does not match/);
await assert.rejects(loadSidecar(shown, '../meta'), /invalid data sidecar/);
network.set('data/fynd.json', { schema:1, generation:'genC', rows:{} });
assert.equal((await loadSidecar(shown, 'fynd')).generation, 'genC');
await persist(shown);
network.clear();
assert.equal((await loadSidecar(await reopen(), 'fynd')).generation, 'genC');
console.log('Generation-qualified sidecars passed');

// ---------- data saved by earlier versions of the app
cache.clear();
cache.set('data/.complete-core', Response.json(core('old', [Alpha, Beta])));
cache.set('data/avail/0113.json', Response.json(stock('old')));
cache.set('data/avail/0200.json', Response.json(stock('older', '0200')));
cache.set('data/fynd.json', Response.json({ schema:1, generation:'old', rows:{} }));
shown = await reopen('0113', '0200');
assert.equal(shown.generation, 'old');
assert.deepEqual([...shown.stock.keys()], ['0113']); // the other store's copy is from another generation
assert.equal((await loadSidecar(shown, 'fynd')).generation, 'old');
publish('genD', [Beta, Alpha]);
next = await fetchCore(shown);
assert.equal(await complete(next, need('0113')), true);
assert.equal(await adopt(next), true);
assert.equal(cache.has('data/.complete-core'), false);
assert.equal((await reopen('0113')).generation, 'genD');

// A mixed saved core is never accepted.
cache.clear();
cache.set('data/.complete-core', Response.json({ ...core('left', [Alpha]), directory:core('right', []).directory }));
assert.equal(await reopen(), undefined);

// ---------- stalled storage is bounded, and the network still works
const realCaches = globalThis.caches;
globalThis.caches = { open:() => new Promise(() => {}) };
assert.equal(await reopen('0113'), undefined);
next = await fetchCore(undefined, quick);
assert.equal(await complete(next, need('0113'), quick), true);
globalThis.caches = realCaches;
console.log('Earlier saved data and stalled storage passed');
