import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const source = await readFile(new URL('../../app/fynd.js', import.meta.url), 'utf8');
const { assessCatalogue, inFyndScope, marketClock, launchPhase } = await import('data:text/javascript,' + encodeURIComponent(source));

const wine = (id, diff={}) => ({art: String(id), viv:id, prod:'Producer '+id, title:'Wine '+id,
  price:199, vol:750, packaging:'Glass bottle', rating:3.8, count:150, sugar:.2, type:'Red',
  style:'Dry and structured', grapes:['Tempranillo'], region:'Rioja', country:'Spain', vint:2023, ...diff});
const peers = Array.from({length:12},(_,i)=>wine(10+i));
const a=wine(1,{rating:4.1,count:500}), b=wine(2,{rating:4.4,count:8});
const missing=wine(3,{rating:null,count:null,launched:'2026-12-18'});
const sweet=wine(4,{sugar:3, rating:4.6,count:500});
const aged=wine(5,{vint:2000,rating:4.5,count:500});
const format=wine(6,{vol:3000,rating:4.5,price:796});
const results=assessCatalogue([a,b,missing,sweet,aged,format,...peers],2026);
assert.equal(results.size,18);
assert.equal(results.get(a).state,'promising');
assert.ok(Math.abs(results.get(a).edge-.2)<1e-10);
assert.ok(Math.abs(results.get(b).edge-.6*8/58)<1e-10);
for (const w of [missing,sweet,aged,format]) assert.equal(results.get(w).state,'unscored');
assert.equal(assessCatalogue([a,...Array.from({length:10},(_,i)=>wine(10+i,{viv:100,rating:3.2}))],2026).get(a).state,'unscored');
let extra=peers.map(p=>({...p,art:p.art+'02'}));
assert.deepEqual(assessCatalogue([a,b,...peers,...extra,{...a,art:'109',rating:1}],2026).get(a),results.get(a));
assert.ok(Math.abs(assessCatalogue([{...a,price:201},...peers,b],2026).values().next().value.edge-.2)<1e-10);
const generic=peers.map(p=>({...p,region:'Other',country:'Other'}));
assert.equal(assessCatalogue([a,...generic],2026).get(a).state,'ranked');
assert.equal(assessCatalogue([a,...peers.slice(0,4)],2026).get(a).state,'unscored');
const dec16 = marketClock(Date.parse('2026-12-16T12:00:00Z'));
const dec18 = marketClock(Date.parse('2026-12-18T12:00:00Z'));
assert.equal(inFyndScope('all',missing,null,dec16),true);
assert.equal(inFyndScope('upcoming',missing,null,dec16),true);
assert.equal(inFyndScope('upcoming',a,null,dec16),false);
for (const it of [{stock:4,uncertain:true},{stock:4,order:true},{stock:0},null])
  assert.equal(inFyndScope('shelf',a,it,dec16),false);
assert.equal(inFyndScope('shelf',a,{stock:3},dec16),true);
assert.equal(inFyndScope('shelf',missing,{stock:3},dec18),false);
const timed = {...missing, launchAt:'2026-12-18T10:00:00+01:00'};
const before = marketClock(Date.parse('2026-12-18T08:59:00Z'));
const after = marketClock(Date.parse('2026-12-18T09:00:00Z'));
assert.equal(launchPhase(missing, after), 'today-unknown');
assert.equal(inFyndScope('upcoming', timed, null, before), true);
assert.equal(inFyndScope('shelf', timed, {stock:3}, before), false);
assert.equal(inFyndScope('upcoming', timed, null, after), false);
assert.equal(inFyndScope('shelf', timed, {stock:3}, after), true);
assert.equal(marketClock(Date.parse('2026-12-17T23:20:00Z')).today, '2026-12-18');
console.log('Full-catalog Fynd scoring and scope tests passed');
