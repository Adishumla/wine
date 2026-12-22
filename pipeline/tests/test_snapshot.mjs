import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const source = await readFile(new URL('../../app/data.js', import.meta.url), 'utf8');
const { loadAll, loadStore, loadSidecar, status } = await import('data:text/javascript,' + encodeURIComponent(source));
const network = new Map(), cache = new Map();
let lastSignal;
globalThis.fetch = async (path, { signal } = {}) => {
  lastSignal = signal;
  const body = network.get(path);
  if (body === 'stall') return new Promise(() => {});
  if (body === 'stall-body') return { ok:true, redirected:false, status:200, json:() => new Promise(() => {}) };
  if (body === 'redirect') return { ok:true, redirected:true, status:200, json:async () => ({}) };
  if (!body) throw new Error('simulated offline');
  return Response.json(body);
};
globalThis.caches = { open: async () => ({ match: async path => cache.get(path)?.clone(), put: async (path,r) => cache.set(path,r.clone()) }) };
const settle = () => new Promise(resolve => setImmediate(resolve));
const envelope = (generation, payload) => ({ schema:2, generation, ...payload });
const A = { id:'A', art:'10001', name:'Alpha' }, B = { id:'B', art:'10002', name:'Beta' };
const core = (gen, wines) => {
  network.set('data/wines.json', envelope(gen, { wines, lookups:{}, }));
  network.set('data/stores.json', envelope(gen, { stores:[{id:'0113'}] }));
  network.set('data/meta.json', envelope(gen, { wines:wines.length }));
};
const stock = (gen, rows = [['A',6,'R-01']], store = '0113') => {
  network.set('data/avail/0113.json', envelope(gen, { store, rows }));
};
core('old', [A,B]); stock('old');
assert.deepEqual((await loadAll()).wines.map(w=>w.id), ['A','B']);
assert.deepEqual(await loadStore('0113'), {rows:[[0,6,'R-01']],saved:false});
await settle();
// A mixed deploy is rejected, and the prior *complete* core and store remain usable.
core('new', [B,A]); network.set('data/stores.json', envelope('old', { stores:[] }));
assert.deepEqual((await loadAll()).wines.map(w=>w.id), ['A','B']);
assert.equal(status.saved,true);
network.delete('data/avail/0113.json');
assert.deepEqual(await loadStore('0113'), {rows:[[0,6,'R-01']],saved:true});
// If the core advances before stock, cached old stock cannot attach to the new catalogue's first bottle.
core('new', [B,A]); stock('old');
assert.deepEqual((await loadAll()).wines.map(w=>w.id), ['B','A']);
assert.equal(status.saved,false);
await assert.rejects(loadStore('0113'), /does not match/);
stock('new');
assert.deepEqual(await loadStore('0113'), {rows:[[1,6,'R-01']],saved:false});
await settle();
stock('new', [['unknown',500,'X']]);
assert.deepEqual(await loadStore('0113'), {rows:[[1,6,'R-01']],saved:true});
stock('new', [['B',50,'X']], 'WRONG STORE');
assert.deepEqual(await loadStore('0113'), {rows:[[1,6,'R-01']],saved:true});
network.set('data/fynd.json',{schema:1,generation:'old',rows:{}});
await assert.rejects(loadSidecar('fynd'), /does not match/);
network.set('data/fynd.json',{schema:1,generation:'new',rows:{}});
assert.equal((await loadSidecar('fynd')).generation,'new');
await settle();
for (const path of network.keys()) network.set(path,'redirect');
assert.equal((await loadAll()).meta.generation,'new');
assert.equal(status.saved,true);
assert.deepEqual(await loadStore('0113'), {rows:[[1,6,'R-01']],saved:true});
// Both the response and response-body stalls must resolve through the coherent saved core.
for (const stall of ['stall', 'stall-body']) {
  core('fresh', [A,B]);
  network.set('data/meta.json', stall);
  const old = await loadAll({requestTimeoutMs:20,cacheTimeoutMs:50});
  assert.equal(old.meta.generation, 'new');
  assert.equal(status.saved,true);
  assert.equal(lastSignal.aborted,true);
}
// First visit with no saved data: reject instead of hanging and allow a fresh attempt.
cache.clear();
await assert.rejects(loadAll({requestTimeoutMs:20,cacheTimeoutMs:50}), /request timed out/);
core('recovered', [A,B]);
assert.equal((await loadAll()).meta.generation,'recovered');
assert.equal(status.saved,false);
await settle();
// A stalled cache lookup is bounded too; a bad generation is never accepted.
const realCaches = globalThis.caches;
globalThis.caches = { open:() => new Promise(() => {}) };
network.set('data/meta.json','redirect');
await assert.rejects(loadAll({requestTimeoutMs:20,cacheTimeoutMs:20}), /redirected/);
globalThis.caches = realCaches;
cache.set('data/.complete-core',Response.json({
  w:envelope('left',{wines:[A],lookups:{}}),
  directory:envelope('right',{stores:[]}),
  meta:envelope('left',{wines:1}),
}));
await assert.rejects(loadAll({requestTimeoutMs:20,cacheTimeoutMs:20}), /incomplete catalogue generation/);
// Retry restores valid data rather than accepting a mismatched snapshot.
core('recovered-again',[B,A]);
assert.equal((await loadAll()).meta.generation,'recovered-again');
assert.equal(status.saved,false);
console.log('Bounded fetch/body/cache fallback and retry passed');
console.log('Atomic core cache, stable stock IDs, wrong generation/store rejection and Access fallback passed');
