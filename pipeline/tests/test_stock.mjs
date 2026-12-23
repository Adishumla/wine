import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MAX_AGE, checkLabel, checkText, combineStores, describeSnapshot, km, nearestStores, parseCheck, settleBounded,
  storeCheck, summarizeNearby, specificShelf } from '../../app/stock.js';
import { inFyndScope, marketClock } from '../../app/fynd.js';

const now = Date.parse('2026-12-23T12:00:00Z');
const fresh = { id: '1', chk: '2026-12-22T20:10:00Z' };
const old = { id: '2', chk: '2026-12-19T20:10:00Z' };
const flagged = { ...fresh, id: '3', stale: true };
const partial = { ...fresh, id: '4', partial: true };
const legacy = { id: '5', chk: '2026-12-22 21:10' };
const dateOnly = { id: '6', chk: '2026-12-22' };

// Check times: only a zoned, recent time without flags is trusted.
assert.equal(storeCheck(fresh, now).state, 'fresh');
assert.equal(storeCheck(old, now).state, 'stale');
assert.equal(storeCheck(flagged, now).state, 'stale');
assert.equal(storeCheck(partial, now).state, 'partial');
for (const s of [legacy, dateOnly, {}, undefined, { chk: 'rubbish' }, { chk: '2026-12-22T21:10:00' }])
  assert.equal(storeCheck(s, now).state, 'unknown');
assert.equal(storeCheck({ chk: '2026-12-24T12:00:00Z' }, now).state, 'unknown'); // from the future
assert.equal(storeCheck({ chk: '2026-12-23T12:02:00Z' }, now).state, 'fresh'); // a small clock difference
assert.equal(storeCheck({ ...fresh, saved: true }, now).state, 'fresh'); // a cached copy isn't stale by itself

// Time zones and DST: ages are elapsed time, labels are Swedish time.
assert.equal(parseCheck('2026-12-22T21:10:00+01:00').at, parseCheck('2026-12-22T20:10:00Z').at);
assert.equal(checkLabel(fresh.chk, now), '22 Dec 21:10');
assert.equal(checkLabel('2026-12-22T23:30:00Z', now), '23 Dec 00:30');
assert.equal(checkLabel('2025-12-22T20:10:00Z', now), '22 Dec 2025 21:10');
assert.equal(checkLabel('2026-03-29T00:30:00Z', now), '29 Mar 01:30');
assert.equal(checkLabel('2026-03-29T01:30:00Z', now), '29 Mar 03:30');
assert.equal(checkLabel('2026-10-25T00:30:00Z', now), '25 Oct 02:30');
assert.equal(checkLabel('2026-10-25T01:30:00Z', now), '25 Oct 02:30');
const beforeDst = { chk: '2026-10-24T12:00:00Z' }, start = Date.parse(beforeDst.chk);
assert.equal(storeCheck(beforeDst, start + MAX_AGE).state, 'fresh');
assert.equal(storeCheck(beforeDst, start + MAX_AGE + 1).state, 'stale');
assert.equal(checkLabel(legacy.chk, now), '22 Dec 2026 (exact time unknown)');
assert.equal(checkLabel(dateOnly.chk, now), '22 Dec 2026 (exact time unknown)');
assert.equal(checkLabel(null, now), 'at an unknown time');
assert.equal(checkText(fresh, now), 'Checked 22 Dec 21:10');
assert.equal(checkText(old, now), 'Last checked 19 Dec 21:10 · out of date');
assert.equal(checkText(partial, now), 'Last checked 22 Dec 21:10 · incomplete check');

// One store.
const row = (stock, shelf = null) => ({ ok: true, row: [stock, shelf] });
const yes = describeSnapshot(fresh, row(6, 'A-01'), now);
assert.deepEqual([yes.kind, yes.stock, yes.shelf, yes.text], ['positive', 6, 'A-01', '6 in stock at last check']);
assert.equal(specificShelf('TS-00-00'),null);
assert.equal(specificShelf('TS-01-02'),'TS-01-02');
assert.equal(specificShelf(null),null);
assert.equal(describeSnapshot(fresh,row(6,'TS-00-00'),now).shelf,null);

for (const s of [old, flagged, partial, legacy, dateOnly]) {
  const snap = describeSnapshot(s, row(6, 'A-01'), now);
  assert.deepEqual([snap.kind, snap.shelf, snap.text], ['seen', null, '6 last seen in stock']);
  assert.match(snap.check, /^Last checked /);
  assert.equal(describeSnapshot(s, { ok: true, row: undefined }, now).text, 'Stock unconfirmed');
  assert.equal(describeSnapshot(s, row(0), now).text, 'Last seen sold out');
}
assert.equal(describeSnapshot(fresh, row(0), now).kind, 'out');
assert.equal(describeSnapshot(fresh, row(null), now).kind, 'unknown');
assert.equal(describeSnapshot(fresh, { ok: true, row: undefined }, now).kind, 'absent');
assert.equal(describeSnapshot(fresh, { ok: false }, now).kind, 'failed');
assert.equal(describeSnapshot(fresh, row(6), now, false).kind, 'early');
assert.equal(summarizeNearby([yes, describeSnapshot(old, row(2), now), describeSnapshot(fresh, { ok: false }, now)]),
  'In stock at 1 of 3 stores at a recent check; last seen at 1 more, not confirmed; 1 couldn’t be loaded.');

// Pinned stores together: confirmed and last-seen stock never mix.
const mixed = combineStores([{ stock: 4, uncertain: false }, { stock: 9, uncertain: true }]);
assert.deepEqual(mixed, { stock: 4, uncertain: false, freshStores: 1, seenStock: 9, seenStores: 1 });
assert.equal(combineStores([{ stock: 4, uncertain: false }], { incomplete: true }).uncertain, false);
assert.deepEqual(combineStores([{ stock: 0, uncertain: false }, { stock: 9, uncertain: true }]),
  { stock: 9, uncertain: true, freshStores: 0, seenStock: 9, seenStores: 1 });
assert.equal(combineStores([{ stock: 0, uncertain: false }]).uncertain, false);
assert.equal(combineStores([{ stock: 0, uncertain: false }], { incomplete: true }).uncertain, true);
assert.equal(combineStores([{ stock: null, uncertain: false }]).stock, null);
const wine = { launched: '2026-01-10' }, clock = marketClock(now);
assert.equal(inFyndScope('shelf', wine, mixed, clock), true);
assert.equal(inFyndScope('shelf', wine, combineStores([{ stock: 9, uncertain: true }]), clock), false);

// A date-only release today is upcoming, not something to buy today.
const release = { launched: '2026-12-23' };
assert.equal(inFyndScope('upcoming', release, mixed, clock), true);
assert.equal(inFyndScope('shelf', release, mixed, clock), false);

// Nearest stores.
const malmo = { latitude: 55.605, longitude: 13.0038 };
const places = [
  { id: 'stockholm', lat: 59.3293, lng: 18.0686 }, { id: 'nowhere', lat: null, lng: null },
  { id: 'lund', lat: 55.7047, lng: 13.191 }, { id: 'b', lat: 55.606, lng: 13.0038 }, { id: 'a', lat: 55.606, lng: 13.0038 }];
assert.deepEqual(nearestStores(places, malmo).map(x => x.store.id), ['a', 'b', 'lund', 'stockholm']);
assert.deepEqual(nearestStores(places, malmo, 2).map(x => x.store.id), ['a', 'b']);
assert.deepEqual(nearestStores(places, null), []);
const lund = km(malmo.latitude, malmo.longitude, 55.7047, 13.191);
assert.ok(lund > 15 && lund < 18);
assert.equal(nearestStores(Array.from({ length: 30 }, (_, i) => ({ id: String(i), lat: 55 + i / 10, lng: 13 })), malmo).length, 10);

// Bounded downloads: one failure stays its own, and a closed sheet starts no more.
let running = 0, peak = 0;
const settled = [];
const results = await settleBounded([1, 2, 3, 4, 5, 6, 7], 3, async n => {
  peak = Math.max(peak, ++running);
  await new Promise(done => setTimeout(done, 2));
  running--;
  if (n === 2) throw new Error('offline');
  return n * 10;
}, { onSettled: (_, k) => settled.push(k) });
assert.equal(peak, 3);
assert.deepEqual(results.map(r => r.ok ? r.value : r.error.message), [10, 'offline', 30, 40, 50, 60, 70]);
assert.equal(settled.length, 7);
let open = true, started = 0;
await settleBounded([1, 2, 3, 4], 1, async () => { started++; open = false; }, { active: () => open });
assert.equal(started, 1);
assert.deepEqual(await settleBounded([], 3, async () => 1), []);

// The offline shell must hold the new module, or the installed app can't start.
assert.ok((await readFile(new URL('../../app/sw.js', import.meta.url), 'utf8')).includes("'stock.js'"));
console.log('Stock snapshot, time and nearby store tests passed');
