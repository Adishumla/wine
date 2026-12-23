// Decode only fields used by the nightly Fynd engine; no DOM or request dependency.
// Sidecar rows use the stable product ID. Taste feedback keeps its own article/vintage key in buy.js.
export { fyndRowKey } from './fynd.js';
export function expandForFynd(snapshot) {
  const {lookups:L,wines}=snapshot;
  const at=(k,i)=>i == null ? null : L[k][i];
  return wines.map(r=>({
    art:r.art, id:r.id, name:r.name, thin:r.thin, prod:r.prod, vint:r.vint,
    price:r.price, vol:r.vol, sugar:r.sugar, packaging:at('packaging',r.pk),
    title:r.thin ? `${r.name} ${r.thin}` : r.name,
    country:at('country',r.c), region:at('region',r.r), type:at('type',r.ty), style:at('style',r.st),
    grapes:(r.g ?? []).map(i=>L.grape[i]), viv:r.viv, band:r.band, rating:r.rat, count:r.cnt,
    launched:r.new, ratingScope:'pooled',
  }));
}
