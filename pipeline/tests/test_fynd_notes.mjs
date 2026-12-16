import assert from 'node:assert/strict';
import { explainRank, researchedNote } from '../../app/fynd-notes.js';
const wine={art:'9303001',vint:2000,price:199,vol:750,rating:4.1};
assert.match(researchedNote(wine,'2026-12-18').text,/mature Rioja/);
for (const w of [{...wine,vint:2001},{...wine,price:209},{...wine,vol:375},{...wine,art:'other'}])
  assert.equal(researchedNote(w,'2026-12-18'),null);
assert.equal(researchedNote(wine,'2026-12-15'),null);
assert.equal(researchedNote(wine,'2027-01-17'),null);
assert.match(explainRank(wine,{state:'promising',median:3.85,peers:12,edge:.14,level:'same style'}).text,/4.1 on Vivino vs. 3.85 for 12/);
assert.match(explainRank(wine,{state:'ranked',median:4.2,peers:12,edge:-.08,level:'same style'}).text,/below/);
assert.equal(explainRank(wine,{state:'unscored',reason:'No usable community rating'}).caveat,null);
assert.equal(explainRank(wine,{state:'ranked'}),null);
console.log('Fynd notes, evidence wording, and invalidation passed');
