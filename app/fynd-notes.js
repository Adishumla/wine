// Reviewed, attributed notes are separate from the score. No provider requests.
const notes = [
  {art:'9303001',vintage:'2000',price:199,ml:750,checked:'2026-12-16',expires:'2027-01-16',
    text:'At 199 kr, this is a chance to buy mature Rioja without cellaring it yourself. Expect dried fruit and cedar. Munskänkarna tasted this exact vintage and marked it a Fynd.',
    source:'Munskänkarna · Urbina Selección 2000',
    url:'https://www.munskankarna.se/sv/vinlocus/tillfalligt-sortiment-18-december-2026/urbina-seleccion-2000'},
  {art:'9488601',vintage:'2023',price:149,ml:750,checked:'2026-12-16',expires:'2027-01-16',
    text:'A fuller white Rioja with grilled lemon and browned butter, a good match for grilled fish. Munskänkarna rated this vintage better than fair value at 149 kr.',
    source:'Munskänkarna · Azpilicueta 2023',
    url:'https://www.munskankarna.se/sv/vinlocus/tillfalligt-sortiment-11-december-2026/azpilicueta-coleccion-privada-blanco-2023'},
];
export function researchedNote(w,today) {
  return notes.find(n=>n.art===String(w?.art) && n.vintage===String(w?.vint) &&
    n.price===w.price && n.ml===w.vol && n.checked<=today && today<=n.expires) ?? null;
}
export function explainRank(w,e) {
  if (!e) return null;
  if (e.state==='unscored') return {title:'Why there’s no ranking',text:e.reason+'.',caveat:null};
  if (!Number.isFinite(w.rating)||!Number.isFinite(e.median)||!Number.isFinite(e.edge)||!Number.isInteger(e.peers)) return null;
  const rating=x=>x.toFixed(2).replace(/0$/,'');
  const outcome=e.edge>0?'It scored above those peers.':e.edge<0?'It scored below those peers.':'It scored in line with those peers.';
  return {title:'Why it ranked',
    text:`${rating(w.rating)} on Vivino vs. ${rating(e.median)} for ${e.peers} comparable wines at similar prices (${e.level}). ${outcome}`,
    caveat:'The ranking gives fewer reviews less weight. These ratings span vintages; they do not confirm this vintage or predict a price change.'};
}
