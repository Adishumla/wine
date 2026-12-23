"""What a wine's rating should be, judged by its peers: the prior for the adjusted rating and the baseline for value.

Pure functions over the build's wine rows: no files, no network. This is the current definition wherever app/README.md or
docs/plan.md still describe a fixed 3.9 prior and a median that includes the wine itself.

- Evidence: wines with a published rating from at least PEER_MIN_COUNT reviews. One wine is one vote however many
  vintages, sizes or articles it is sold as (wine_groups), and a wine's own group never counts towards its own
  expectation.
- Comparable peers: same type and format, price per 75 cl within a symmetric ratio (x / ratio to x * ratio). The ratio
  widens step by step until MIN_PEERS distinct wines are found; a widened band must have peers on both sides of the
  price, so the edge of a price range isn't extrapolated.
- Otherwise the median of the type, then of every wine, then PRIOR_MEAN. Those only steady the adjusted rating. They
  are not comparable wines, so no value may be claimed from them (Expected.comparable).
"""

from __future__ import annotations

import bisect
import math
import re
import statistics
import unicodedata
from collections.abc import Sequence
from typing import NamedTuple

PRIOR_MEAN = 3.9  # last resort, when there are too few rated wines to learn from
PRIOR_WEIGHT = 100  # ratings worth of pull toward the expected rating
RATED_BANDS = ("accept", "override", "checked")
PEER_MIN_COUNT = 200  # reviews before a rating is evidence about other wines
MIN_PEERS = 5  # distinct wines, the wine's own group not among them
PRICE_RATIOS = (1.15, 1.25, 1.4)  # price per 75 cl, tried in order
EPS = 1e-9  # a price exactly on the edge of a band is inside it, on either side


class Expected(NamedTuple):
    rating: float
    level: str  # "peers", "type", "global" or "default"
    peers: int  # distinct wines behind it
    ratio: float | None = None  # the price band used, for "peers"

    @property
    def comparable(self) -> bool:
        return self.level == "peers"


def shrink(avg: float, count: int, prior: float) -> float:
    """(n·r + m·C) / (n + m), with C the expected rating."""
    return (count * avg + PRIOR_WEIGHT * prior) / (count + PRIOR_WEIGHT)


def edge(avg: float, count: int, prior: float) -> float:
    """shrink() minus the prior. Written out so its sign is always that of avg - prior."""
    return count * (avg - prior) / (count + PRIOR_WEIGHT)


def _positive(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v > 0


def is_rated(w: dict) -> bool:
    """A rating the app may show: a usable average and count, in a band whose match is trusted."""
    return (w.get("band", RATED_BANDS[0]) in RATED_BANDS and _positive(w.get("rat")) and 1 <= w["rat"] <= 5
            and _positive(w.get("cnt")))


def price_750(w: dict) -> float | None:
    return w["price"] * 750 / w["vol"] if _positive(w.get("price")) and _positive(w.get("vol")) else None


def wine_format(w: dict, packaging: Sequence[str] = ()) -> tuple[str, str] | None:
    """(packaging family, size class). `packaging` is the lookup table behind "pk"; without it the raw value is used."""
    vol, pk = w.get("vol"), w.get("pk")
    if not _positive(vol):
        return None
    name = packaging[pk] if isinstance(pk, int) and 0 <= pk < len(packaging) else pk
    family = "" if name is None else str(name).casefold()
    for word, known in (("flaska", "bottle"), ("box", "box"), ("burk", "can"), ("papp", "carton"), ("tetra", "carton")):
        if word in family:
            family = known
            break
    return family, "small" if vol < 600 else "standard" if vol <= 1000 else "large"


def _normal(text: str | None) -> str:
    """Lower case, no accents, punctuation or vintage years (Vivino's ratings pool every vintage)."""
    text = unicodedata.normalize("NFKD", str(text or "")).casefold()
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"\b(?:19|20)\d{2}\b", " ", text)
    return re.sub(r"[\W_]+", " ", text).strip()


def identities(w: dict) -> list[tuple]:
    """What identifies the wine: its Vivino id, and its producer and full name (just the name if there is no producer
    and no Vivino id)."""
    keys: list[tuple] = []
    if w.get("viv") and w.get("band", RATED_BANDS[0]) in RATED_BANDS:
        keys.append(("vivino", str(w["viv"])))
    producer, name, thin = _normal(w.get("prod")), _normal(w.get("name")), _normal(w.get("thin"))
    if name and (producer or not keys):
        keys.append(("cuvee", producer, name, thin))
    return keys


def wine_groups(wines: Sequence[dict]) -> list[int]:
    """A group number per row. Rows sharing a Vivino id or a cuvée are one group, so a wine listed under two Vivino ids
    isn't its own peer. The numbers mean nothing beyond being equal or not."""
    parent = list(range(len(wines)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    first: dict[tuple, int] = {}
    for i, w in enumerate(wines):
        for key in identities(w):
            parent[find(i)] = find(first.setdefault(key, i))
    return [find(i) for i in range(len(wines))]


def is_evidence(w: dict) -> bool:
    """A row without any identity can't be shown to be a different wine, so it never counts."""
    return is_rated(w) and w["cnt"] >= PEER_MIN_COUNT and bool(identities(w))


def _median_without(ratings: list[float], own: float | None) -> float:
    """Median of sorted ratings, leaving out one entry equal to `own` (None: leave nothing out)."""
    skip = len(ratings) if own is None else bisect.bisect_left(ratings, own)
    n = len(ratings) - (own is not None)

    def at(k: int) -> float:
        return ratings[k + (k >= skip)]

    return at(n // 2) if n % 2 else (at(n // 2 - 1) + at(n // 2)) / 2


class PeerModel:
    """Expected ratings for a list of rows. The result doesn't depend on the order of the rows."""

    def __init__(self, wines: Sequence[dict], packaging: Sequence[str] = ()) -> None:
        self.wines = wines
        self.packaging = packaging
        self.groups = wine_groups(wines)
        evidence = [(w, g) for w, g in zip(wines, self.groups) if is_evidence(w)]
        best: dict[int, tuple] = {}
        for w, g in evidence:  # one rating per group: the one with most reviews
            best[g] = max(best.get(g, (0, 0.0)), (w["cnt"], w["rat"]))
        self.ratings = {g: rating for g, (_, rating) in best.items()}
        types: dict = {}
        self.cells: dict[tuple, list[tuple[float, int]]] = {}
        for w, g in evidence:
            if w.get("ty") is None:
                continue
            types.setdefault(w["ty"], set()).add(g)
            cell, price = self._cell(w), price_750(w)
            if cell and price:
                self.cells.setdefault(cell, []).append((math.log(price), g))
        for rows in self.cells.values():
            rows.sort()
        self.types = {ty: self._pool(members) for ty, members in types.items()}
        self.everything = self._pool(set(self.ratings))

    def _pool(self, members: set[int]) -> tuple[set[int], list[float]]:
        return members, sorted(self.ratings[g] for g in members)

    def _cell(self, w: dict) -> tuple | None:
        form = wine_format(w, self.packaging)
        return (w["ty"], form) if form and w.get("ty") is not None else None

    def expected(self, i: int) -> Expected:
        """Expected rating of row i from other wines only; its own rating and its group's are never read."""
        w, own = self.wines[i], self.groups[i]
        cell, price = self._cell(w), price_750(w)
        if cell and price:
            rows, at = self.cells.get(cell, []), math.log(price)
            for ratio in PRICE_RATIOS:
                width = math.log(ratio) + EPS
                lo = bisect.bisect_left(rows, (at - width,))
                hi = bisect.bisect_right(rows, (at + width, math.inf))
                near = [(p, g) for p, g in rows[lo:hi] if g != own]
                peers = {g for _, g in near}
                if len(peers) < MIN_PEERS:
                    continue
                if ratio != PRICE_RATIOS[0] and not near[0][0] - EPS <= at <= near[-1][0] + EPS:
                    continue  # widened, and every peer is cheaper (or every one dearer)
                return Expected(statistics.median(self.ratings[g] for g in peers), "peers", len(peers), ratio)
        return self.fallback(i)

    def fallback(self, i: int) -> Expected:
        """The broad expectation, for the adjusted rating only: type, then every wine, then PRIOR_MEAN."""
        own = self.groups[i]
        for level, pool in (("type", self.types.get(self.wines[i].get("ty"))), ("global", self.everything)):
            if pool is None:
                continue
            members, ratings = pool
            n = len(members) - (own in members)
            if n >= MIN_PEERS:
                return Expected(_median_without(ratings, self.ratings[own] if own in members else None), level, n)
        return Expected(PRIOR_MEAN, "default", 0)
