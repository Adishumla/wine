"""Peer-expected ratings, value and their offline evaluation, on made-up wines. No network.

Run: python -m pipeline.tests.test_peers
"""

from __future__ import annotations

import contextlib
import io
import json
import random
import tempfile
from pathlib import Path

from pipeline.tests import mock  # noqa: F401,I001  (temporary data and state folders, before the pipeline is imported)

from pipeline import evaluate_peers  # noqa: E402
from pipeline.build import adjusted, compact, values  # noqa: E402
from pipeline.peers import PEER_MIN_COUNT, PRIOR_MEAN, PeerModel, wine_format, wine_groups  # noqa: E402


def wine(identity: int, price: float = 100, rat: float | None = 3.6, cnt: int | None = 1000, **kw) -> dict:
    return {"id": str(identity), "viv": identity, "prod": f"Producer {identity}", "name": f"Wine {identity}", "thin": None, "ty": 0, "pk": 0,
            "price": price, "vol": 750, "band": "accept", "rat": rat, "cnt": cnt, "adj": None, **kw}


def random_wines() -> list[dict]:
    rng = random.Random(7)
    ratings = {v: (round(rng.uniform(3.0, 4.6), 1), rng.randint(5, 5000)) for v in range(1, 201)}
    rows = []
    for i in range(400):
        viv = rng.randint(1, 200)
        rat, cnt = ratings[viv]
        rows.append(wine(viv, rng.randint(60, 600), rat, cnt, id=f"row{i}", ty=viv % 2,
                         vol=rng.choice((375, 750, 750, 750, 1500))))
    return rows


def test_weak_rating_is_not_promoted_above_its_peers() -> None:
    peers = [wine(i, 95 + i) for i in range(1, 9)]
    weak = wine(50, 100, 3.4, 30)
    assert adjusted(3.4, 30) > adjusted(3.6, 1000)  # the flaw: a constant 3.9 lifts it past better wines
    values([*peers, weak])
    assert weak["adj"] == adjusted(3.4, 30, 3.6) and weak["adj"] < min(p["adj"] for p in peers)
    assert weak["val"] < 0 and all(p["val"] == 0 for p in peers)


def test_clones_are_one_vote_and_never_their_own_peers() -> None:
    peers = [wine(i, 100, 3.4 + i / 10) for i in range(1, 6)]  # 3.5 to 3.9, median 3.7
    clones = [wine(5, 100 + i, 3.9, id=f"clone{i}", vint=str(2015 + i)) for i in range(4)]
    own = [wine(50, 100 + i, 4.5, id=f"own{i}") for i in range(7)]
    rows = [*peers, *clones, *own]
    expected = PeerModel(rows).expected(len(rows) - 1)
    assert expected.comparable and expected.peers == 5 and abs(expected.rating - 3.7) < 1e-9
    values(rows)
    assert len({w["val"] for w in own}) == 1 and own[0]["val"] == round(1000 * (4.5 - 3.7) / 1100, 3)
    rows = [*peers[1:], *clones, *own]  # many rows, but only four other wines
    values(rows)
    assert all("val" not in w for w in own)


def test_groups_by_vivino_id_or_cuvee() -> None:
    same = {"prod": "Château Été", "name": "Grande Cuvée 2019"}
    rows = [wine(1, **same), wine(2, prod="Chateau Ete", name="Grande cuvée"), wine(1), wine(3),
            wine(4, **{**same, "viv": None}), wine(5, **{**same, "thin": "Blanc"})]
    g = wine_groups(rows)
    assert g[0] == g[1] == g[2] == g[4] and len({g[0], g[3], g[5]}) == 3
    # The same cuvée under two Vivino ids isn't evidence about itself.
    peers = [wine(i, 100, 3.6) for i in range(10, 15)]
    model = PeerModel([wine(1, 100, 4.4, **same), wine(2, 100, 4.6, **same), *peers])
    assert model.expected(0).peers == 5 and model.expected(0).rating == 3.6


def test_unconfirmed_id_does_not_link_independent_rated_wines() -> None:
    wines = [wine(1), wine(2), wine(2, prod="Producer 1", name="Wine 1", band="review")]
    groups = wine_groups(wines)
    assert groups[0] != groups[1]
    assert groups[0] == groups[2]


def test_formats_do_not_mix() -> None:
    packaging = ["Glasflaska", "Box", "PET-flaska"]
    assert wine_format(wine(1), packaging) == wine_format(wine(1, pk=2), packaging)
    assert len({wine_format(wine(1, vol=v, pk=p), packaging) for v, p in ((375, 0), (750, 0), (1500, 0), (3000, 1))}) == 4
    for vol, pk in ((3000, 1), (1500, 0), (375, 0)):  # the same price per 75 cl, another format
        others = [wine(i, 100 * vol / 750, 3.5, vol=vol, pk=pk) for i in range(1, 8)]
        target = wine(50, 100, 4.0)
        values([target, *others], packaging)
        assert "val" not in target and target["adj"] == adjusted(4.0, 1000, 3.5)  # the type steadies it, no more


def test_too_few_peers_claim_no_value() -> None:
    target = wine(50, 100, 4.0)
    values([target, *(wine(i) for i in range(1, 5))])
    assert "val" not in target and target["adj"] == adjusted(4.0, 1000, PRIOR_MEAN)
    values([target, *(wine(i) for i in range(1, 6))])
    assert "val" in target
    values([target, *(wine(i, cnt=PEER_MIN_COUNT - 1) for i in range(1, 9))])  # few reviews: no evidence
    assert "val" not in target and target["adj"] == adjusted(4.0, 1000, PRIOR_MEAN)
    values([target, *(wine(i, ty=1) for i in range(1, 9))])  # another type: only the last fallback
    assert "val" not in target and target["adj"] == adjusted(4.0, 1000, 3.6)
    values([target, *(wine(i, 500) for i in range(1, 9))])  # another price class
    assert "val" not in target


def test_price_bands_are_symmetric_and_widen_with_care() -> None:
    def expected(*prices: float):
        return PeerModel([wine(50), *(wine(i, p) for i, p in enumerate(prices, 1))]).expected(0)

    edge = expected(115, 115, 115, 100 / 1.15, 100 / 1.15)
    assert edge.comparable and edge.ratio == 1.15
    assert expected(116, 116, 116, 85, 85).ratio == 1.25
    assert expected(130, 130, 130, 75, 75).ratio == 1.4
    assert expected(130, 130, 130, 130, 130, 130).level == "type"  # widened, but all on one side
    assert expected(150, 150, 150, 60, 60).level == "type"


def test_row_order_does_not_matter() -> None:
    def scores(rows: list[dict]) -> dict:
        rows = [dict(w) for w in rows]
        values(rows)
        return {w["id"]: (w["adj"], w.get("val")) for w in rows}

    rows = random_wines()
    first, report = scores(rows), evaluate_peers.evaluate(rows, min_count=500)
    for seed in range(5):
        random.Random(seed).shuffle(rows)
        assert scores(rows) == first and evaluate_peers.evaluate(rows, min_count=500) == report


def test_no_positive_value_for_a_rating_at_or_below_its_peers() -> None:
    rows = random_wines()
    values(rows)
    model, seen = PeerModel(rows), {"above": 0, "below": 0}
    for i, w in enumerate(rows):
        expected = model.expected(i)
        assert ("val" in w) == expected.comparable
        if not expected.comparable:
            continue
        if w["rat"] <= expected.rating:
            seen["below"] += 1
            assert w["val"] <= 0 and w["adj"] <= round(expected.rating, 3)
        else:
            seen["above"] += 1
            assert w["val"] >= 0
    assert seen["above"] and seen["below"]


def test_a_group_never_affects_its_own_expectation() -> None:
    rows = random_wines()
    before = PeerModel(rows)
    for viv in range(1, 40):
        members = [i for i, w in enumerate(rows) if w["viv"] == viv]
        changed = [{**w, "rat": 5.0, "cnt": 90000} if w["viv"] == viv else w for w in rows]
        after = PeerModel(changed)
        assert all(before.expected(i) == after.expected(i) for i in members)
        assert all(before.fallback(i) == after.fallback(i) for i in members)


def test_unrated_and_untrusted_rows_stay_out() -> None:
    peers = [wine(i) for i in range(1, 7)]
    out = [wine(20, rat=None, cnt=None), wine(21, rat=None, cnt=12), wine(22, rat=4.9, cnt=0),
           *(wine(30 + i, rat=4.9, band=b) for i, b in enumerate(("", "review", "unchecked", "reported", "reject")))]
    rows = [*peers, *out]
    values(rows)
    assert all(w["adj"] is None and "val" not in w for w in out)
    assert all(w["adj"] == 3.6 and w["val"] == 0 for w in peers)
    no_price = wine(60, None, 4.0)
    values([*peers, no_price])
    assert "val" not in no_price and no_price["adj"] == adjusted(4.0, 1000, 3.6)


def evaluation_wines() -> list[dict]:
    cheap = [wine(i, 80 + i % 5, 3.5 + i % 3 / 100, 2000) for i in range(1, 31)]
    dear = [wine(i, 400 + i % 5, 4.2 + i % 3 / 100, 2000) for i in range(31, 61)]
    magnums = [{**w, "id": w["id"] + "m", "vol": 1500, "price": w["price"] * 2} for w in cheap[:10]]
    return [*cheap, *dear, *magnums, wine(99, 82, 3.3, 30)]


def test_evaluation_holds_out_groups_and_reports_aggregates() -> None:
    report = evaluate_peers.evaluate(evaluation_wines())
    prediction, rank = report["prediction"], report["full_rank"]
    assert prediction["held_out"] and not rank["held_out"]
    assert prediction["target_groups"] == 60 and prediction["levels"] == {"peers": 60}  # magnums aren't extra targets
    assert prediction["all"]["peer_model"]["mae"] < 0.02 < 0.3 < prediction["all"]["old_constant"]["mae"]
    assert prediction["comparable"] == prediction["all"] and prediction["fallback"] is None
    assert rank["rated_groups"] == rank["with_value"] == 61
    above = rank["rated_below_peers_but_scored_above"]
    assert above["old_constant"] >= 1 and above["peer_model"] == 0
    # Held out means a target's own rating only moves its error, not its prediction.
    rows = evaluation_wines()
    rows[30] = {**rows[30], "rat": 4.9}
    assert PeerModel(rows).expected(30) == PeerModel(evaluation_wines()).expected(30)


def test_evaluation_leaves_out_small_groups_of_wines() -> None:
    few = evaluate_peers.evaluate([wine(i) for i in range(1, 11)])["prediction"]
    assert few["target_groups"] == 10 and few["all"] is few["comparable"] is few["fallback"] is None
    # One wine without comparable peers: its error could be worked out from the total and the rest.
    split = evaluate_peers.evaluate([*evaluation_wines(), wine(70, 5000, 4.7, 3000)])["prediction"]
    assert split["levels"] == {"peers": 60, "type": 1}
    assert split["all"]["groups"] == 61 and split["comparable"] is split["fallback"] is None
    assert evaluate_peers.evaluate([])["prediction"]["target_groups"] == 0


def test_evaluation_command() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "wines.json"
        path.write_text(json.dumps({"lookups": {"packaging": ["Glasflaska"]},
                                    "wines": [compact(w) for w in evaluation_wines()]}), encoding="utf-8")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            assert evaluate_peers.main([str(path)]) == 0
        assert [p.name for p in Path(tmp).iterdir()] == ["wines.json"]  # nothing written
    text = out.getvalue()
    assert json.loads(text) == evaluate_peers.evaluate(evaluation_wines(), ["Glasflaska"])
    assert "Producer" not in text and "Wine" not in text and "[" not in text  # no rows


if __name__ == "__main__":
    tests = [v for k, v in dict(globals()).items() if k.startswith("test_")]
    for t in tests:
        t()
        print(f"ok {t.__name__}")
    print(f"{len(tests)} tests passed")
