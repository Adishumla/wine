// Buying choices are separate from Fynd quality. Never infer freshness or a wine rating here.
const clean = v => String(v ?? '').trim().toLowerCase();
const same = (a,b) => !!clean(a) && clean(a) === clean(b);
const yearOf = w => /^(19|20)\d\d$/.test(String(w.vint ?? '')) ? Number(w.vint) : null;
const pack = w => w.vol <= 400 ? 'small' : w.vol <= 800 ? 'regular' : 'large';
// A listed 0 can mean "not recorded", so treat it as unknown rather than dry.
const sugar = w => Number.isFinite(w.sugar) && w.sugar > 0 ? w.sugar < .5 ? 0 : w.sugar < 1.2 ? 1 : w.sugar < 4.5 ? 2 : 3 : null;
const names = w => [clean(w.prod), clean(w.title || w.name)];
export const wineKey = w => JSON.stringify([String(w.art), String(w.vint ?? '')]);

function fit(a, b, year) {
  if (!same(a.type,b.type)) return null;
  if (a.style && b.style && !same(a.style,b.style)) return null;
  const as = sugar(a), bs = sugar(b);
  if (as != null && bs != null && as !== bs) return null;
  const grapes = new Set((a.grapes ?? []).map(clean).filter(Boolean));
  const grape = (b.grapes ?? []).some(g => grapes.has(clean(g)));
  const style = same(a.style,b.style);
  const region = same(a.region,b.region) && same(a.country,b.country);
  if (!(style || grape || region)) return null;
  const ay = yearOf(a), by = yearOf(b);
  const age = ay != null && by != null && ay <= year && by <= year && (year - ay >= 10) === (year - by >= 10);
  return { score: 3*style + 3*grape + 2*region + Number(age),
    reasons: [style && 'same style', grape && 'shared grape', region && 'same region', age && 'similar maturity group'].filter(Boolean) };
}

function sameWine(a,b) {
  const [ap, an] = names(a), [bp, bn] = names(b);
  return String(a.art) === String(b.art) || (!!a.viv && String(a.viv) === String(b.viv))
    || (!!ap && !!an && ap === bp && an === bn);
}

export function alternatives(anchor, items, { year, maxPrice = 0, onShelf, evidence, max = 2 }) {
  if (!Number.isFinite(anchor.price) || anchor.price <= 0 || !Number.isFinite(anchor.vol)) return [];
  const matches = [];
  for (const it of items) {
    const w = it.w;
    if (sameWine(anchor,w) || !onShelf(w,it) || !Number.isFinite(w.vol) || pack(anchor)!==pack(w)
      || (anchor.packaging && w.packaging && !same(anchor.packaging,w.packaging))
      || !Number.isFinite(w.price) || w.price <= 0 || (maxPrice && w.price > maxPrice)) continue;
    const gap = Math.abs(Math.log((w.price/w.vol)/(anchor.price/anchor.vol)));
    if (!Number.isFinite(gap) || gap > Math.log(1.25)) continue;
    const comp = fit(anchor,w,year);
    if (!comp) continue;
    matches.push({ it, ...comp, gap, edge:evidence?.(w)?.edge ?? -Infinity });
  }
  matches.sort((a,b) => b.score-a.score || a.gap-b.gap || b.edge-a.edge || a.it.w.price-b.it.w.price);
  const results = [];
  for (const option of matches) {
    if (results.some(x => sameWine(x.it.w,option.it.w))) continue;
    results.push(option);
    if (results.length >= max) break;
  }
  return results;
}

export function tasteFit(w, examples, year) {
  let yes, no;
  for (const ex of examples) {
    if (sameWine(w,ex.w)) continue;
    const signal = fit(w,ex.w,year);
    if (!signal || signal.score < 4) continue;
    const hit = { ...signal, title:ex.w.title || ex.w.name };
    if (ex.vote === 'again' && (!yes || hit.score > yes.score)) yes=hit;
    if (ex.vote === 'not-style' && (!no || hit.score > no.score)) no=hit;
  }
  return yes && (!no || yes.score > no.score) ? yes : null;
}
