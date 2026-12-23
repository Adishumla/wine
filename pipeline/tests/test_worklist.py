"""The review queue's order, on synthetic wines. No network, no real ratings.

Run: python -m pipeline.tests.test_worklist
"""

from __future__ import annotations

import datetime
import json
from unittest.mock import patch

from pipeline.tests.mock import DATA  # noqa: I001 (sets up first)

from pipeline import worklist  # noqa: E402

TODAY = datetime.date(2026, 12, 1)


def wine(**kw) -> dict:
    return {"price": 100, "volume": 750, "ns": 50, "categoryLevel2": "Red", "productLaunchDate": "2020-01-01T00:00:00",
            **kw}


def evidence(second: dict | None = None, **kw) -> dict:
    return {"best": {"vivino_id": 1, "name": "Synthetic", "winery": "Nobody", "country": "Nowhere", "total": 80,
                     "algolia_average": 3.8, "algolia_count": 500, "contradictions": [], "unconfirmed": [], **kw},
            "second": second}


def order(pool: dict[str, tuple[dict, dict]]) -> list[str]:
    current = {a: p for a, (p, _) in pool.items()}
    details = {a: d for a, (_, d) in pool.items()}
    out = worklist.prioritize(list(pool), current, details, TODAY)
    assert out == worklist.prioritize(list(reversed(pool)), current, details, TODAY)  # input order never matters
    return out


# In each test the wine that should come first has the higher article number, so the tie-break can't pass it.

def test_likelier_matches_first() -> None:
    assert order({"1": (wine(), evidence(total=60)), "2": (wine(), evidence(total=90))}) == ["2", "1"]
    # A close runner-up, or a contradiction, makes the match less clear.
    assert order({"1": (wine(), evidence(second={"total": 79})), "2": (wine(), evidence(second={"total": 40}))}) == ["2", "1"]
    assert order({"1": (wine(), evidence(contradictions=["country"])), "2": (wine(), evidence())}) == ["2", "1"]


def test_rating_hint_for_the_price() -> None:
    assert order({"1": (wine(), evidence(algolia_average=3.4)),
                  "2": (wine(), evidence(algolia_average=4.2))}) == ["2", "1"]
    # A great rating on a weak match doesn't beat a strong match.
    assert order({"1": (wine(), evidence(total=60, algolia_average=4.6)),
                  "2": (wine(), evidence(total=90, algolia_average=3.6))}) == ["2", "1"]


def test_few_ratings_count_for_little() -> None:
    pool = {str(i): (wine(), evidence(algolia_average=3.6)) for i in range(3, 7)}
    pool["1"] = (wine(), evidence(algolia_average=4.6, algolia_count=3))
    pool["2"] = (wine(), evidence(algolia_average=4.2, algolia_count=3000))
    assert order(pool)[:2] == ["2", "1"]


def test_missing_rating_is_middling() -> None:
    for missing in ({"algolia_average": None, "algolia_count": None}, {"algolia_average": 0, "algolia_count": 0}):
        assert order({"1": (wine(), evidence(algolia_average=3.3)), "2": (wine(), evidence(**missing)),
                      "3": (wine(), evidence(algolia_average=4.3))}) == ["3", "2", "1"]


def test_reasonable_price() -> None:
    assert order({"1": (wine(price=400), evidence()), "2": (wine(price=100), evidence())}) == ["2", "1"]
    # Compared per 750 ml: a 3 litre box at 300 is cheaper than a bottle at 100.
    assert order({"1": (wine(price=100), evidence()), "2": (wine(price=300, volume=3000), evidence())}) == ["2", "1"]


def test_reach_and_upcoming_launches() -> None:
    assert order({"1": (wine(ns=3), evidence()), "2": (wine(ns=300), evidence())}) == ["2", "1"]
    soon = (TODAY + datetime.timedelta(days=14)).isoformat()
    assert order({"1": (wine(ns=0), evidence()),
                  "2": (wine(ns=0, productLaunchDate=soon), evidence())}) == ["2", "1"]
    assert worklist._launch(soon, TODAY) == 1.0
    assert worklist._launch("2026-11-20", TODAY) == 0.5
    assert worklist._launch("2027-06-01", TODAY) == worklist._launch("2020-01-01", TODAY) == 0.0
    assert worklist._launch(None, TODAY) == worklist._launch("soon", TODAY) == 0.0


def test_ties_and_missing_evidence() -> None:
    assert order({"2": (wine(), evidence()), "1": (wine(), evidence())}) == ["1", "2"]
    assert order({"1": ({}, {"best": None, "second": None}), "2": (wine(), evidence())}) == ["2", "1"]
    assert worklist.prioritize([], {}, {}, TODAY) == []


def test_asked_and_reported_first_and_no_rating_in_items() -> None:
    current = {a: wine(productNumber=a, ns=500 if a == "1" else 50) for a in "1234"}
    details = {"1": evidence(vivino_id=901, total=50, algolia_average=4.87),
               "2": evidence(vivino_id=902, total=95, algolia_average=4.87),
               "3": evidence(vivino_id=903, total=10, algolia_average=4.87),
               "4": evidence(vivino_id=904, total=10, algolia_average=4.87)}
    matches = {a: {"band": "review", "vivino_id": f"90{a}"} for a in current}
    reported = {"7": {"issue": "7", "article": "3", "status": "open"}}
    DATA.mkdir(parents=True, exist_ok=True)
    path = DATA / "match_details.json"
    path.write_text(json.dumps(details))
    try:
        with patch.object(worklist.review, "_wines", lambda: current), \
                patch.object(worklist, "catalog", lambda: current), \
                patch.object(worklist, "group_of", lambda row: ""), \
                patch.object(worklist.state, "matches", lambda: matches), \
                patch.object(worklist.state, "overrides", dict), \
                patch.object(worklist.state, "labels", dict), \
                patch.object(worklist.state, "reports", lambda: reported):
            its = worklist.items(4, ["4"], today=TODAY)
    finally:
        path.unlink()
    assert [(i["article"], i["why"]) for i in its] == [
        ("4", "asked"), ("3", "reported, issue #7"), ("2", "review"), ("1", "review")]
    text = json.dumps(its)
    assert "4.87" not in text and "algolia_average" not in text  # the rating only orders the queue


if __name__ == "__main__":
    tests = [v for k, v in dict(globals()).items() if k.startswith("test_")]
    for t in tests:
        t()
        print(f"ok {t.__name__}")
    print(f"{len(tests)} tests passed")
