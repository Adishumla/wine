"""How well do peers predict a wine's rating? Offline, read-only, aggregates only.

Run: python -m pipeline.evaluate_peers [wines.json] [--min-count 1000]

Reads a file the build already wrote (default data/app/wines.json) and prints JSON. It writes nothing, and prints no
names, ids, prices or ratings of single wines; error figures over fewer than MIN_REPORT_GROUPS wines are left out.

Two different questions, kept apart in the output:
- "prediction": for every wine with many reviews, hide its whole group (Vivino id or cuvée, every size and vintage) and
  predict its rating from the other wines. This is held out, so it measures how good the prior is. The old constant
  and the plain type median are there to compare with.
- "full_rank": the published scores, which do use each wine's own rating. Not held out and not a measure of accuracy;
  it counts how often a wine rated below its peers is still ranked above their level.
"""

from __future__ import annotations

import argparse
import collections
import json
import math
from collections.abc import Sequence
from pathlib import Path

from .build import expand
from .net import DATA
from .peers import PRIOR_MEAN, PeerModel, edge, is_rated, price_750, shrink

TARGET_MIN_COUNT = 1000  # reviews before a wine's own average is taken as the truth
MIN_REPORT_GROUPS = 20


def _representatives(wines: Sequence[dict], groups: Sequence[int]) -> list[int]:
    """One rated row per group: most reviews, then closest to a 75 cl bottle. Doesn't depend on row order."""
    def key(i: int) -> tuple:
        w = wines[i]
        price = price_750(w)
        return (-w["cnt"], -w["rat"], price is None, abs((w.get("vol") or 0) - 750), price or 0,
                str(w.get("ty")), str(w.get("pk")), str(w.get("id")))

    best: dict[int, int] = {}
    for i, g in enumerate(groups):
        if is_rated(wines[i]) and (g not in best or key(i) < key(best[g])):
            best[g] = i
    return list(best.values())


def _metrics(errors: list[float]) -> dict:
    n = len(errors)
    return {"mae": round(math.fsum(abs(e) for e in errors) / n, 4),
            "rmse": round(math.sqrt(math.fsum(e * e for e in errors) / n), 4),
            "bias": round(math.fsum(errors) / n, 4)}


def _table(rows: list[dict]) -> dict | None:
    if len(rows) < MIN_REPORT_GROUPS:
        return None
    return {"groups": len(rows), **{name: _metrics([r[name] for r in rows])
                                    for name in ("peer_model", "type_median", "old_constant")}}


def evaluate(wines: Sequence[dict], packaging: Sequence[str] = (), min_count: int = TARGET_MIN_COUNT) -> dict:
    model = PeerModel(wines, packaging)
    rows = _representatives(wines, model.groups)

    comparable, fallback, levels = [], [], collections.Counter()
    for i in rows:
        if wines[i]["cnt"] < min_count:
            continue
        truth, expected = wines[i]["rat"], model.expected(i)
        levels[expected.level] += 1
        (comparable if expected.comparable else fallback).append({
            "peer_model": expected.rating - truth, "type_median": model.fallback(i).rating - truth,
            "old_constant": PRIOR_MEAN - truth})
    # A split with a small part would give that part away by subtraction from the total.
    split = all(len(part) == 0 or len(part) >= MIN_REPORT_GROUPS for part in (comparable, fallback))
    prediction = {"held_out": True, "min_count": min_count, "target_groups": len(comparable) + len(fallback),
                  "levels": dict(sorted(levels.items())), "all": _table(comparable + fallback),
                  "comparable": _table(comparable) if split else None,
                  "fallback": _table(fallback) if split else None}

    with_value = positive = below = old_above = new_above = 0
    for i in rows:
        expected = model.expected(i)
        if not expected.comparable:
            continue
        avg, count, peer = wines[i]["rat"], wines[i]["cnt"], expected.rating
        with_value += 1
        positive += round(edge(avg, count, peer), 3) > 0
        if avg < peer:
            below += 1
            old_above += round(shrink(avg, count, PRIOR_MEAN), 3) > round(peer, 3)
            new_above += round(shrink(avg, count, peer), 3) > round(peer, 3)
    full_rank = {"held_out": False, "rated_groups": len(rows), "with_value": with_value, "positive_value": positive,
                 "rated_below_peers": below,
                 "rated_below_peers_but_scored_above": {"old_constant": old_above, "peer_model": new_above}}
    return {"prediction": prediction, "full_rank": full_rank}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Aggregate, offline check of the peer-expected rating.")
    parser.add_argument("path", nargs="?", type=Path, default=DATA / "app" / "wines.json")
    parser.add_argument("--min-count", type=int, default=TARGET_MIN_COUNT)
    args = parser.parse_args(argv)
    if args.min_count < 1:
        parser.error("--min-count must be at least 1")
    if not args.path.is_file():
        parser.error(f"{args.path} not found: run the build first")
    data = json.loads(args.path.read_text(encoding="utf-8"))
    wines = [expand(row) for row in data["wines"]]
    print(json.dumps(evaluate(wines, data["lookups"]["packaging"], args.min_count), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
