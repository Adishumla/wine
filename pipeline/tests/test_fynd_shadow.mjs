import assert from 'node:assert/strict';
import {precompute,shadowReport} from '../build_fynd.mjs';
import {shadowCatalogue,uncertainty,validatePeers} from '../fynd-shadow.mjs';
import {fyndRowKey} from '../../app/fynd-data.js';
import {assessCatalogue,readSidecar} from '../../app/fynd.js';
import {wineKey} from '../../app/buy.js';

const lookups={country:['Spain','Italy'],region:['Rioja'],type:['Red'],style:['Dry'],packaging:['Glass'],grape:['Tempranillo']};
const wax={generation:'test-build', lookups, wines:Array.from({length:26},(_,i)=>({id:'p'+(i+1),art:i+1,name:'Wine '+i,prod:'Producer '+i,vint:'2010',price:180+i,vol:750,ty:0,pk:0,c:0,r:0,st:0,g:[0],sugar:.2,rat:i===0?undefined:i===8||i===9?4.4:3.85+i*.001,cnt:550,viv:i+1}))};
const meta={generation:'test-build'};
const {wines,baseline,sidecar}=precompute(wax,meta,2026);

// Production rows are unchanged and keyed by product ID; taste keeps its article/vintage key.
assert.equal(fyndRowKey(wines[0]),'p1');
assert.equal(wineKey(wines[0]),JSON.stringify(['1','2010']));
assert.equal(sidecar.rows[fyndRowKey(wines[0])].state,'unscored');
assert.throws(()=>precompute(wax,{generation:'wrong'},2026),/generation mismatch/);
const legacy=assessCatalogue(wines,2026);
for(const w of wines)assert.deepEqual(sidecar.rows[fyndRowKey(w)],legacy.get(w));

const h=shadowCatalogue(wines,2026);
assert.equal(h.has(wines[0]),false,'An unrated wine gets no predicted rating');
assert.equal(h.has(wines[25]),false,'No extrapolation beyond training prices');
assert.equal(h.get(wines[8]).scope,'pooled');

// Catalogue order does not matter.
const reversed=shadowCatalogue([...wines].reverse(),2026);
assert.equal(reversed.size,h.size);
for(const [w,e] of h)assert.deepEqual(reversed.get(w),e);

// A wine's own rating, or a second listing of it, never reaches its expectation.
const changed=wines.map((w,i)=>i===12?{...w,rating:2}:w);
assert.equal(shadowCatalogue(changed,2026).get(changed[12]).expected,h.get(wines[12]).expected);
const copy={...wines[12],id:'copy',art:999,title:'Other label',rating:1};
assert.equal(shadowCatalogue([...wines,copy],2026).get(wines[12]).expected,h.get(wines[12]).expected);
// Another vintage of a peer, under a new Vivino ID, is still one peer.
const twin={...wines[9],id:'twin',art:998,viv:9999,title:wines[9].title+' 2011'};
assert.equal(shadowCatalogue([...wines,twin],2026).get(wines[12]).peers,h.get(wines[12]).peers);

// Sugar 0 is unknown, not dry.
const zero=wines.map((w,i)=>i===12?{...w,sugar:0}:w);
assert.equal(shadowCatalogue(zero,2026).has(zero[12]),false);

// The challenger has no absolute rating cutoff.
const lower=wines.map(w=>Number.isFinite(w.rating)?{...w,rating:w.rating-.8}:w);
const low=shadowCatalogue(lower,2026).get(lower[8]);
assert.ok(low.lower>0&&Math.abs(low.lower-h.get(wines[8]).lower)<1e-9);

// Weaker evidence always means more uncertainty.
const sd=diff=>uncertainty({count:100,spread:.2,peers:20,pooled:false,...diff}).sd;
assert.ok(sd({count:5})>sd({count:50})&&sd({count:50})>sd({}));
assert.ok(sd({spread:.3})>sd({}));
assert.ok(sd({peers:8})>sd({}));
assert.ok(sd({pooled:true})>sd({}));
const few=wines.map((w,i)=>i===8?{...w,count:5}:w), fewer=shadowCatalogue(few,2026).get(few[8]);
assert.ok(fewer.sd>h.get(wines[8]).sd&&fewer.lower<h.get(wines[8]).lower);
const poor=wines.map((w,i)=>i===8?{...w,rating:3.0}:w), poorFew=poor.map((w,i)=>i===8?{...w,count:5}:w);
assert.ok(shadowCatalogue(poorFew,2026).get(poorFew[8]).lower < shadowCatalogue(poor,2026).get(poor[8]).lower);


wines[8].ratingScope='exact-vintage';
const j=shadowCatalogue(wines,2026);
assert.ok(j.get(wines[8]).lower>j.get(wines[9]).lower,'Pooled evidence must be downgraded');
const d=shadowReport(wines,baseline,j,'2026-12-01');
assert.equal(d.unrated.challenger,0);
assert.ok(d.all.challenger>0&&d.top20Overlap<=20);

// Sidecar: anything that does not match this exact catalogue is rejected, so the app computes locally.
const expected={generation:'test-build',year:2026}, wire=JSON.parse(JSON.stringify(sidecar));
const loaded=readSidecar(wire,wines,expected);
assert.equal(loaded.evidence.size,wines.length);
assert.deepEqual(loaded.evidence.get(wines[8]),JSON.parse(JSON.stringify(legacy.get(wines[8]))));
for(const bad of [{schema:1},{algorithm:'other'},{generation:'other'},{year:2025},{ids:'wrong'},{rows:{}},{rows:null}])
  assert.equal(readSidecar({...wire,...bad},wines,expected),null);
assert.equal(readSidecar(null,wines,expected),null);
assert.equal(readSidecar(wire,wines,{year:2026}),null,'An unknown generation is never trusted');
assert.equal(readSidecar(wire,wines.map((w,i)=>i===3?{...w,id:'moved'}:w),expected),null);
assert.equal(assessCatalogue(wines,2026).size,wines.length);

// A repeated product ID is left unscored without discarding the rest of the sidecar.
const repeated=precompute({...wax,wines:[...wax.wines,wax.wines[1]]},meta,2026);
assert.equal(repeated.sidecar.rows[fyndRowKey(wines[1])],undefined);
const partial=readSidecar(repeated.sidecar,repeated.wines,expected);
assert.equal(partial.evidence.get(repeated.wines[1]).state,'unscored');
assert.deepEqual(partial.evidence.get(repeated.wines[8]),repeated.baseline.get(repeated.wines[8]));

// Producer leads.
const entry=(id,n,diff={})=>({id,art:n,name:'Wine '+n,prod:'Producer '+n,vint:'2020',price:199,vol:750,ty:0,pk:0,c:0,r:0,st:0,g:[0],sugar:.2,rat:3.8,cnt:500,viv:n,...diff});
const background=Array.from({length:120},(_,i)=>entry('b'+i,1000+i,{price:150+i,rat:3.8+(i%5)*.02}));
const sibling=(n,diff={})=>entry('lead-'+n,n,{prod:'Bodega Lead',price:192+3*n,rat:4.2,...diff});
const target=entry('target',50,{prod:'Bodega Lead',rat:undefined,cnt:undefined,viv:undefined});
const build=extra=>precompute({generation:'test-build',lookups,wines:[...background,...extra]},meta,2026);
const leadIds=extra=>Object.keys(build(extra).sidecar.leads);
const good=build([sibling(1),sibling(2),sibling(3),target]);
assert.deepEqual(good.sidecar.leads,{target:{above:3,of:3,from:['lead-1','lead-2','lead-3']}});
assert.equal(good.sidecar.rows.target.state,'unscored','A lead stays outside the rated ranking');
assert.equal(good.challenger.has(good.wines.find(w=>w.id==='target')),false);
assert.deepEqual(leadIds([sibling(1),sibling(2),target]),[],'Three siblings are required');
assert.deepEqual(leadIds([sibling(1),sibling(2),sibling(3,{viv:2}),target]),[],'Duplicates are one sibling');
assert.deepEqual(leadIds([sibling(1),sibling(2),sibling(3,{cnt:5}),target]),[],'Thin evidence does not count');
assert.deepEqual(leadIds([sibling(1,{rat:3.4}),sibling(2,{rat:3.4}),sibling(3,{rat:3.4}),target]),[]);
assert.deepEqual(leadIds([sibling(1),sibling(2),sibling(3),sibling(4,{c:1}),target]),[],'A multi-country name may be an importer');

const goodWire=JSON.parse(JSON.stringify(good.sidecar)), client=readSidecar(goodWire,good.wines,expected);
const clientTarget=good.wines.find(w=>w.id==='target');
assert.deepEqual(client.leads.get(clientTarget).from.map(w=>w.id),['lead-1','lead-2','lead-3']);
for(const from of [['lead-1','lead-2','missing'],['lead-1','lead-2','lead-2'],['lead-1','lead-2','b3'],['lead-1','lead-2','target']]){
  const tampered=readSidecar({...goodWire,leads:{target:{above:3,of:3,from}}},good.wines,expected);
  assert.equal(tampered.leads.size,0);
  assert.equal(tampered.evidence.size,good.wines.length);
}

// Grouped holdout: aggregates only, stable, and duplicates add no groups.
const report=validatePeers(good.wines,2026);
assert.equal(report.groups,123);
assert.ok(report.covered>=20&&report.covered<=report.groups);
for(const key of ['global','typePrice','challenger'])assert.ok(Number.isFinite(report.mae[key]));
assert.ok(Number.isFinite(report.paired.vsTypePrice.meanDifference));
assert.match(report.topPicks,/^unvalidated/);
assert.deepEqual(validatePeers([...good.wines].reverse(),2026),report);
const again=good.wines.filter(w=>Number.isFinite(w.rating)).map(w=>({...w,id:w.id+'-again'}));
assert.equal(validatePeers([...good.wines,...again],2026).groups,report.groups);
assert.ok(!/Producer|Bodega|lead-/.test(JSON.stringify(report)));
assert.equal(validatePeers(good.wines.slice(0,5),2026).mae,null,'Small samples are not reported');
console.log('Fynd precompute, shadow, lead and holdout tests passed');
