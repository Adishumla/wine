// Shadow challenger: robust price curve + partly pooled geographic offsets.
// Bounds are conservative scores, not calibrated confidence intervals.
const clean=x=>String(x??'').trim().toLowerCase();
const median=xs=>{const s=[...xs].sort((a,b)=>a-b), i=s.length>>1;return s.length%2?s[i]:(s[i-1]+s[i])/2;};
const scale=xs=>{const m=median(xs);return Math.max(.12,1.4826*median(xs.map(x=>Math.abs(x-m))));};
function robust(rows){
  const x0=median(rows.map(r=>r.x)), y0=median(rows.map(r=>r.y));
  let a=y0,b=0,s=.18;
  for(let j=0;j<4;j++){
    const res=rows.map(r=>r.y-a-b*(r.x-x0)); s=scale(res);
    let W=0,X=0,Y=0,XX=0,XY=0;
    for(let i=0;i<rows.length;i++){
      const r=rows[i], x=r.x-x0,w=Math.min(1,1.345*s/(Math.abs(res[i])||.00001));W+=w;X+=w*x;Y+=w*r.y;XX+=w*x*x;XY+=w*x*r.y;
    }
    const den=XX-X*X/W;
    b=Math.max(0,Math.min(.6,den>.001?(XY-X*Y/W)/den:0));a=(Y-b*X)/W;
  }
  return {predict:x=>a+b*(x-x0),s};
}
function row(w,year){
  const v=Number(w.vint), age=v>=1900&&v<=year?(year-v>=10?'mature':'younger'):'unknown';
  const g=Number(w.sugar)*10, sweet=w.sugar==null?'unknown':g<5?0:g<12?1:g<45?2:3;
  const format=w.vol<=400?'small':w.vol<=800?'regular':'large';
  const producer=clean(w.prod), title=clean(w.title||[w.name,w.thin].filter(Boolean).join(' '));
  const names=producer&&title?JSON.stringify([producer,title]):null;
  const key=w.viv?'viv:'+w.viv:names;
  return {w,key,names,x:Math.log(w.price*750/w.vol),y:w.rating,
    base:w.type&&w.style&&w.price>0&&w.vol>0?JSON.stringify([clean(w.type),clean(w.style),clean(w.packaging),format,age,sweet]):null,
    country:clean(w.country),region:clean(w.region),grape:clean(w.grapes?.[0])};
}
export function shadowCatalogue(wines,year){
  const rows=wines.map(w=>row(w,year)), groups=new Map(), predictions=new Map();
  for(const r of rows){
    if(!r.base||!r.key||!Number.isFinite(r.x)||!Number.isFinite(r.y)||r.y<1||r.y>5||!Number.isFinite(r.w.count)||r.w.count<=0)continue;
    if(!groups.has(r.base))groups.set(r.base,[]);
    groups.get(r.base).push(r);
  }
  for(const group of groups.values()){
    const sorted=[...group].sort((a,b)=>String(a.w.art??'').localeCompare(String(b.w.art??''),'en'));
    for(const r of group){
      const ids=new Set(),names=new Set();
      const others=sorted.filter(o=>{
        if(o.key===r.key || (r.names&&o.names===r.names)||ids.has(o.key)||(o.names&&names.has(o.names))) return false;
        ids.add(o.key); if(o.names)names.add(o.names); return true;
      });
      if(others.length<20)continue;
      const nearby=others.filter(o=>Math.abs(o.x-r.x)<Math.log(1.4));
      if(nearby.length<8 || !others.some(o=>o.x<=r.x) || !others.some(o=>o.x>=r.x))continue;
      const fit=robust(others), bias=ss=>ss.length?median(ss.map(o=>o.y-fit.predict(o.x))):0;
      const country=nearby.filter(o=>r.country&&r.country===o.country);
      const region=country.filter(o=>r.region&&r.region===o.region&&r.grape&&r.grape===o.grape);
      const pool=(parent,s)=>parent+(bias(s)-parent)*s.length/(s.length+20);
      const expected=fit.predict(r.x)+pool(pool(0,country),region);
      const exact=r.w.ratingScope==='exact-vintage', n=Math.min(r.w.count,exact?500:30);
      const edge=(r.y-expected)*n/(n+50);
      const penalty=fit.s*Math.sqrt(1/nearby.length+1/Math.max(1,n))+(exact?0:.10);
      predictions.set(r.w,{edge,expected,lower:edge-penalty,peers:nearby.length,scope:exact?'exact-vintage':'pooled'});
    }
  }
  return predictions;
}
