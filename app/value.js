// The value score is the adjusted Vivino rating minus the rating expected from
// the wine's peers: at least five other well-reviewed wines of the same type
// and format at a similar price per 750 ml (pipeline/peers.py). Wines without
// enough comparable peers have no value score.
export const MIN_FIND_RATING = 4;
export const MIN_FIND_REVIEWS = 100;
export const MIN_FIND_EDGE = 0.12;

export function isValueFind(w) {
  return Number.isFinite(w.rating) && w.rating >= MIN_FIND_RATING &&
    Number.isFinite(w.count) && w.count >= MIN_FIND_REVIEWS &&
    Number.isFinite(w.value) && w.value >= MIN_FIND_EDGE;
}
