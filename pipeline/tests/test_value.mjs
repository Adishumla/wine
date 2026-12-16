import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const source = await readFile(new URL('../../app/value.js', import.meta.url), 'utf8');
const { isValueFind } = await import('data:text/javascript,' + encodeURIComponent(source));

const wine = { rating: 4, count: 100, value: 0.12 };
assert.equal(isValueFind(wine), true);
for (const missing of [
  { rating: null }, { count: null }, { value: null },
  { rating: 3.9 }, { count: 99 }, { value: 0.119 },
  { rating: '4.1' }, { count: Infinity }, { value: NaN }
]) assert.equal(isValueFind({ ...wine, ...missing }), false);
console.log('Fynd: 10 assertions passed');
