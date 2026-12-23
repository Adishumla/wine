// Shadow challenger, producer leads and grouped holdout. Nothing here changes the production Fynd score.
// The constants are cautious choices, not calibrated: `lower` is a conservative score, not a confidence bound.
import {textHash} from '../app/fynd.js';

const MIN_STRATUM=20, MIN_NEARBY=8, NEAR=Math.log(1.4), SHRINK=20;
const REVIEW_SD=.6;  // assumed spread of single reviews
const POOLED_SD=.10; // assumed extra error when a rating spans vintages
const HOLDOUT_MIN_REVIEWS=500;
const MIN_AGGREGATE=20; // smaller holdout cells are not reported
const LEAD={siblings:3, reviews:50, maxSd:.12, priceRange:Math.log(2), maxRegions:4};

const clean=x=>String(x??'').trim().toLowerCase();
const compare=(a,b)=>a<b?-1:a>b?1:0;
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const median=xs=>{const s=[...xs].sort((a,b)=>a-b), i=s.length>>1;return s.length%2?s[i]:(s[i-1]+s[i])/2;};
const scale=xs=>{const m=median(xs);return Math.max(.12,1.4826*median(xs.map(x=>Math.abs(x-m))));};

// Robust rating-by-log-price line; returns a predictor.
function robust(rows){
  const x0=median(rows.map(r=>r.x));
  let a=median(rows.map(r=>r.y)),b=0;
  for(let j=0;j<4;j++){
    const res=rows.map(r=>r.y-a-b*(r.x-x0)), s=scale(res);
    let W=0,X=0,Y=0,XX=0,XY=0;
    for(let i=0;i<rows.length;i++){
      const r=rows[i], x=r.x-x0, w=Math.min(1,1.345*s/(Math.abs(res[i])||.00001));
      W+=w;X+=w*x;Y+=w*r.y;XX+=w*x*x;XY+=w*x*r.y;
    }
    const den=XX-X*X/W;
    b=Math.max(0,Math.min(.6,den>.001?(XY-X*Y/W)/den:0));a=(Y-b*X)/W;
  }
  return x=>a+b*(x-x0);
}

function row(w,year){
  const v=/^(19|20)\d\d$/.test(String(w.vint??''))?Number(w.vint):null;
  const age=v===null||v>year?'unknown':year-v>=10?'mature':'younger';
  // A listed 0 can mean "not recorded", so it is unknown rather than dry. Unknown is its own stratum.
  // The production score still reads 0 as dry until a change there is independently validated.
  const g=Number(w.sugar)*10, sweet=!(g>0)?'unknown':g<5?0:g<12?1:g<45?2:3;
  const format=w.vol<=400?'small':w.vol<=800?'regular':'large';
  const producer=clean(w.prod), type=clean(w.type);
  // Another vintage of a cuvée is the same wine for comparison purposes.
  const title=clean(w.title||[w.name,w.thin].filter(Boolean).join(' ')).replace(/\b(19|20)\d\d\b/g,' ').replace(/\s+/g,' ').trim();
  const named=producer&&title?'name:'+JSON.stringify([producer,title]):null;
  const trustedViv=w.viv && (!w.band || ['accept','override','checked'].includes(w.band));
  return {w,producer,type,format,sweet,x:Math.log(w.price*750/w.vol),y:w.rating,
    keys:[w.id&&'id:'+w.id,w.art&&'art:'+w.art,trustedViv&&'viv:'+w.viv,named].filter(Boolean),
    identified:Boolean(trustedViv||named),
    order:JSON.stringify([String(w.id??''),String(w.art??''),String(w.vint??''),w.price??null,w.rating??null]),
    base:type&&w.style&&w.price>0&&w.vol>0?JSON.stringify([type,clean(w.style),clean(w.packaging),format,age,sweet]):null,
    country:clean(w.country),region:clean(w.region),grape:clean(w.grapes?.[0])};
}

// Rows sharing any product, article, Vivino or producer/title key are one identity, transitively.
function prepare(wines,year){
  const rows=wines.map(w=>row(w,year)), parent=rows.map((_,i)=>i), seen=new Map(), smallest=new Map();
  const find=i=>{while(parent[i]!==i)i=parent[i]=parent[parent[i]];return i;};
  rows.forEach((r,i)=>{
    for(const k of r.keys){
      if(seen.has(k))parent[find(i)]=find(seen.get(k));
      else seen.set(k,i);
    }
  });
  rows.forEach((r,i)=>{
    const root=find(i);
    for(const k of r.keys)if(!smallest.has(root)||k<smallest.get(root))smallest.set(root,k);
  });
  // The smallest key names the identity, so it does not depend on catalogue order.
  rows.forEach((r,i)=>{r.identity=smallest.get(find(i))??'row:'+r.order;});
  return rows;
}

const usable=r=>r.base&&r.identified&&Number.isFinite(r.x)&&Number.isFinite(r.y)&&r.y>=1&&r.y<=5
  &&Number.isFinite(r.w.count)&&r.w.count>0;

function onePerIdentity(rows){
  const seen=new Set();
  return [...rows].sort((a,b)=>compare(a.order,b.order)).filter(r=>!seen.has(r.identity)&&seen.add(r.identity));
}

function strata(rows){
  const groups=new Map();
  for(const r of rows){
    if(!groups.has(r.base))groups.set(r.base,[]);
    groups.get(r.base).push(r);
  }
  return groups;
}

const LEVELS=[
  (a,b)=>a.country&&a.country===b.country,
  (a,b)=>a.region&&a.region===b.region&&a.country===b.country,
  (a,b)=>a.grape&&a.grape===b.grape&&a.country===b.country,
];

// What peers suggest at this price. Never reads the target's own rating; callers exclude its identity.
function expectation(target,peers){
  if(peers.length<MIN_STRATUM)return null;
  const near=peers.filter(p=>Math.abs(p.x-target.x)<NEAR);
  if(near.length<MIN_NEARBY||!peers.some(p=>p.x<=target.x)||!peers.some(p=>p.x>=target.x))return null;
  const curve=robust(peers), rest=near.map(p=>({p,e:p.y-curve(p.x)}));
  let value=curve(target.x);
  // Country, then region, then grape: each explains only what is left, shrunk when few peers match.
  for(const same of LEVELS){
    const hits=rest.filter(r=>same(target,r.p));
    if(!hits.length)continue;
    const step=median(hits.map(h=>h.e))*hits.length/(hits.length+SHRINK);
    for(const h of hits)h.e-=step;
    value+=step;
  }
  return {value,spread:scale(rest.map(r=>r.e)),peers:near.length};
}

// Fewer reviews, more peer dispersion, fewer peers and pooled vintages all increase sd.
export function uncertainty({count,spread,peers,pooled}){
  const noise=REVIEW_SD**2/Math.max(1,count)+spread**2/peers+(pooled?POOLED_SD**2:0);
  const keep=spread**2/(spread**2+noise);
  return {keep,sd:Math.sqrt(keep*noise)};
}

export function shadowCatalogue(wines,year){
  const predictions=new Map();
  for(const group of strata(prepare(wines,year).filter(usable)).values()){
    const reps=onePerIdentity(group);
    for(const r of group){
      const e=expectation(r,reps.filter(p=>p.identity!==r.identity));
      if(!e)continue;
      const pooled=r.w.ratingScope!=='exact-vintage';
      const {keep,sd}=uncertainty({count:r.w.count,spread:e.spread,peers:e.peers,pooled});
      const gap=r.y-e.value, edge=gap*keep;
      // Shrinking a negative gap must not reward less evidence.
      predictions.set(r.w,{edge,sd,lower:Math.min(edge,gap)-sd,expected:e.value,peers:e.peers,scope:pooled?'pooled':'exact-vintage'});
    }
  }
  return predictions;
}

// Unrated wines whose producer does well elsewhere. Returns evidence only: no rating, score or order of merit.
export function producerLeads(wines,predictions,year){
  const producers=new Map(), leads=new Map();
  for(const r of prepare(wines,year)){
    if(!r.producer)continue;
    if(!producers.has(r.producer))producers.set(r.producer,[]);
    producers.get(r.producer).push(r);
  }
  for(const own of producers.values()){
    // A "producer" spanning countries or many regions may be an importer or brand owner, so it is skipped.
    const distinct=key=>new Set(own.map(r=>r[key]).filter(Boolean)).size;
    if(distinct('country')!==1||distinct('region')>LEAD.maxRegions)continue;
    const rated=onePerIdentity(own.filter(r=>{
      const e=predictions.get(r.w);
      return e&&r.w.count>=LEAD.reviews&&e.sd<=LEAD.maxSd;
    }));
    for(const r of own){
      if(Number.isFinite(r.w.rating)||!r.type||!r.country||!Number.isFinite(r.x))continue;
      const siblings=rated.filter(p=>p.identity!==r.identity&&p.type===r.type&&p.country===r.country&&p.format===r.format
        &&(p.sweet===r.sweet||p.sweet==='unknown'||r.sweet==='unknown')&&Math.abs(p.x-r.x)<=LEAD.priceRange);
      const evidence=siblings.map(p=>predictions.get(p.w)), above=evidence.filter(e=>e.edge>0).length;
      if(above<LEAD.siblings)continue;
      // Weaker siblings count too. Errors may be shared, so uncertainty is not divided by the number of wines.
      if(mean(evidence.map(e=>e.edge))<=mean(evidence.map(e=>e.sd)))continue;
      leads.set(r.w,{above,of:siblings.length,from:siblings.map(p=>p.w)});
    }
  }
  return leads;
}

// Hides whole identities, then predicts their pooled rating from the rest. Aggregates only.
// This tests peer prediction. It says nothing about whether the picks shown in the app are good.
export function validatePeers(wines,year,folds=5){
  const reps=onePerIdentity(prepare(wines,year).filter(usable)), losses=[];
  const foldOf=r=>textHash(r.identity)%folds;
  for(let fold=0;fold<folds;fold++){
    const train=reps.filter(r=>foldOf(r)!==fold), held=reps.filter(r=>foldOf(r)===fold&&r.w.count>=HOLDOUT_MIN_REVIEWS);
    if(!train.length||!held.length)continue;
    const groups=strata(train), global=median(train.map(r=>r.y)), curves=new Map();
    for(const r of held){
      const e=expectation(r,groups.get(r.base)??[]);
      if(!e)continue;
      if(!curves.has(r.type))curves.set(r.type,robust(train.filter(t=>t.type===r.type)));
      losses.push({global:Math.abs(r.y-global),typePrice:Math.abs(r.y-curves.get(r.type)(r.x)),challenger:Math.abs(r.y-e.value)});
    }
  }
  const round=x=>Number(x.toFixed(4)), enough=losses.length>=MIN_AGGREGATE;
  const mae=key=>round(mean(losses.map(l=>l[key])));
  // Negative means the challenger predicted better on the same hidden wines.
  const paired=key=>{
    const d=losses.map(l=>l.challenger-l[key]), m=mean(d);
    return {meanDifference:round(m),standardError:round(Math.sqrt(mean(d.map(x=>(x-m)**2))/(d.length-1)))};
  };
  const targets=reps.filter(r=>r.w.count>=HOLDOUT_MIN_REVIEWS).length;
  return {target:'pooled rating, whole identities hidden',minimumReviews:HOLDOUT_MIN_REVIEWS,folds,groups:targets,covered:losses.length,
    coverage:targets?round(losses.length/targets):0,
    mae:enough?{global:mae('global'),typePrice:mae('typePrice'),challenger:mae('challenger')}:null,
    paired:enough?{vsGlobal:paired('global'),vsTypePrice:paired('typePrice')}:null,
    topPicks:'unvalidated: no independent labels'};
}
