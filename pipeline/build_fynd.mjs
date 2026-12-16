import {readFile, writeFile, rename} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {assessCatalogue} from '../app/fynd.js';
import {expandForFynd, fyndRowKey} from '../app/fynd-data.js';
import {shadowCatalogue} from './fynd-shadow.mjs';

export function precompute(wire,meta,year) {
  if(typeof meta.generation!=='string'||wire.generation!==meta.generation)throw Error('Fynd snapshot generation mismatch');
  const wines=expandForFynd(wire), baseline=assessCatalogue(wines,year), count=new Map();
  for(const w of wines){const k=fyndRowKey(w);count.set(k,(count.get(k)||0)+1);}
  const rows=Object.fromEntries(wines.filter(w=>count.get(fyndRowKey(w))===1).map(w=>[fyndRowKey(w),baseline.get(w)]));
  return {wines,baseline,sidecar:{schema:1,generation:meta.generation,year,rows}};
}
export function shadowReport(wines,baseline,shadow,today) {
  const b=wines.filter(w=>Number.isFinite(baseline.get(w)?.edge)).sort((a,b)=>baseline.get(b).edge-baseline.get(a).edge);
  const c=[...shadow.keys()].sort((a,b)=>shadow.get(b).lower-shadow.get(a).lower);
  const get=(xs,n)=>new Set(xs.slice(0,n).map(fyndRowKey));
  const b20=get(b,20), c20=get(c,20);
  const coverage=xs=>({wines:xs.length,baseline:xs.filter(w=>Number.isFinite(baseline.get(w)?.edge)).length,challenger:xs.filter(w=>shadow.has(w)).length});
  return {all:coverage(wines), upcoming:coverage(wines.filter(w=>w.launched&&w.launched>=today)),
    unrated:coverage(wines.filter(w=>!Number.isFinite(w.rating))), exactVintage:coverage(wines.filter(w=>w.ratingScope==='exact-vintage')),
    top20Overlap:[...c20].filter(k=>b20.has(k)).length, top20Baseline:b20.size, top20Challenger:c20.size};
}
async function main() {
  const dir=process.argv[2]||'data/app';
  const read=async n=>JSON.parse(await readFile(join(dir,n+'.json'),'utf8'));
  const [wire,meta]=await Promise.all([read('wines'),read('meta')]);
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const year=Number(today.slice(0,4)), {wines,baseline,sidecar}=precompute(wire,meta,year);
  const path=join(dir,'fynd.json');await writeFile(path+'.tmp',JSON.stringify(sidecar));await rename(path+'.tmp',path);
  const challenger=shadowCatalogue(wines,year);
  // Public CI logs must never expose item identifiers, names, ratings, or private evaluations.
  console.log('Fynd shadow aggregate: '+JSON.stringify(shadowReport(wines,baseline,challenger,today)));
}

if (process.argv[1] && new URL(import.meta.url).pathname === resolve(process.argv[1])) {
  try { await main(); }
  catch { console.error('Fynd precompute failed; the saved snapshot was not updated.'); process.exitCode = 1; }
}
