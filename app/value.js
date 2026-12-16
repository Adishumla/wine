// Existing value score is the adjusted Vivino rating minus the median for the
// same wine type within ±15% of its price per 750 ml (at least five peers).
export const MIN_FIND_RATING = 4;
export const MIN_FIND_REVIEWS = 100;
export const MIN_FIND_EDGE = 0.12;

export function isValueFind(w) {
  return Number.isFinite(w.rating) && w.rating >= MIN_FIND_RATING &&
    Number.isFinite(w.count) && w.count >= MIN_FIND_REVIEWS &&
    Number.isFinite(w.value) && w.value >= MIN_FIND_EDGE;
}
