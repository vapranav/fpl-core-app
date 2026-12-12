"""Tests for league season awards and facts (app/awards.py + the endpoint)."""

from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app import routers
from app.awards import Member, build_awards, build_facts, captain_return, with_changes
from app.main import app

NAMES = {1: "Striker", 2: "Mid", 3: "Keeper", 4: "Sub", 5: "Flop"}

# element -> (points, minutes) per GW
LIVE = {
    1: {1: {"total_points": 10, "minutes": 90}, 2: {"total_points": 2, "minutes": 90},
        3: {"total_points": 6, "minutes": 90}, 4: {"total_points": 12, "minutes": 90},
        5: {"total_points": 1, "minutes": 90}},
    2: {1: {"total_points": 0, "minutes": 0}, 2: {"total_points": 8, "minutes": 90},
        3: {"total_points": 1, "minutes": 90}, 4: {"total_points": 3, "minutes": 90},
        5: {"total_points": 15, "minutes": 90}},
}  # fmt: skip


def _gw(event, points, total, bench=0, cost=0):
    return {
        "event": event,
        "points": points,
        "total_points": total,
        "points_on_bench": bench,
        "event_transfers_cost": cost,
    }


def _picks(captain, vice, starters, bench, mult=2, subs=()):
    ps = [
        {
            "element": el,
            "is_captain": el == captain,
            "is_vice_captain": el == vice,
            "multiplier": mult if el == captain else 1,
        }
        for el in starters
    ] + [
        {"element": el, "is_captain": False, "is_vice_captain": False, "multiplier": 0}
        for el in bench
    ]
    return {"picks": ps, "automatic_subs": [{"element_in": e} for e in subs]}


def members():
    ann = Member(
        1, "Alpha", "Ann A",
        {"current": [_gw(1, 80, 80, bench=12), _gw(2, 30, 110)], "chips": [{"name": "3xc", "event": 1}]},
        [{"event": 2, "element_in": 2, "element_out": 5}],  # sold Flop (15) for Mid (8): -7
        {1: _picks(1, 2, [1, 2, 3], [4], mult=3), 2: _picks(1, 2, [1, 2, 3], [4])},
    )  # fmt: skip
    bob = Member(
        2, "Beta", "Bob B",
        {"current": [_gw(1, 50, 50), _gw(2, 64, 110, cost=4)], "chips": []},
        [{"event": 2, "element_in": 5, "element_out": 3}],  # +14
        {1: _picks(2, 1, [1, 2, 5], [3]), 2: _picks(5, 2, [1, 2, 5], [4], subs=(4,))},
    )  # fmt: skip
    cy = Member(
        3, "Gamma", "Cy C",
        {"current": [_gw(1, 40, 40), _gw(2, 45, 85)], "chips": []},
        [],
        {1: _picks(1, 2, [1, 2, 3], [5]), 2: _picks(1, 3, [1, 2, 3], [5])},
    )  # fmt: skip
    return [ann, bob, cy]


def by_key(awards):
    return {a["key"]: a for a in awards}


def test_captain_return_vice_stands_in():
    # GW2: captain Striker didn't play, vice Mid (8) gets the armband
    assert captain_return(_picks(1, 2, [1, 2], []), LIVE, 2) == (2, 16, 2)
    # triple captain
    assert captain_return(_picks(1, 2, [1, 2], [], mult=3), LIVE, 1) == (1, 30, 3)


def test_awards():
    a = by_key(build_awards(members(), LIVE, NAMES, 2, {1: 45, 2: 50}))
    hi = a["season_high"]
    assert hi["value"] == "80 pts" and hi["winners"][0]["detail"] == "GW1 · Triple Captain"
    # Bob's GW2 is 64 - 4 hit = 60 net
    assert a["rock_bottom"]["winners"][0]["entry"] == 1  # Ann's 30
    assert a["weekly_winner"]["value"] == "1× top"
    assert {w["entry"] for w in a["weekly_winner"]["winners"]} == {1, 2}
    cap = a["captain_fantastic"]
    assert cap["value"] == "30 pts" and cap["winners"][0]["detail"] == "Striker (TC) · GW1"
    assert a["sellers_remorse"]["value"] == "−7 pts"
    assert a["sellers_remorse"]["winners"][0]["detail"] == "Sold Flop (15) for Mid (8) · GW2"
    assert a["transfer_guru"]["winners"][0]["detail"] == "Flop (15) in for Keeper (1) · GW2"
    assert a["hit_taker"]["winners"][0]["entry"] == 2
    assert a["bench_warmer"]["winners"][0]["detail"] == "Worst: 12 pts in GW1"
    # Cy benched Flop's 15 in GW2; Bob's autosubbed Sub doesn't count as benched
    assert a["should_have_started"]["value"] == "15 pts"
    assert a["should_have_started"]["winners"][0]["entry"] == 3
    assert a["autosub_addict"]["winners"][0]["entry"] == 2
    # Bob's raw points beat the global average both weeks
    assert a["beat_the_world"]["value"] == "2 of 2"
    assert a["beat_the_world"]["winners"][0]["entry"] == 2


def test_awards_skip_unqualified():
    ms = members()
    for m in ms:
        m.transfers = []
        for g in m.history["current"]:
            g["event_transfers_cost"] = 0
    keys = by_key(build_awards(ms, LIVE, NAMES, 2))
    assert "hit_taker" not in keys and "sellers_remorse" not in keys
    assert "beat_the_world" not in keys  # no global averages given


def test_with_changes():
    now = build_awards(members(), LIVE, NAMES, 2)
    before = build_awards(members(), LIVE, NAMES, 1)
    out = by_key(with_changes(now, before))
    # Bob's GW2 captain tied Ann's 30: shared, not taken from her
    assert {w["entry"] for w in out["captain_fantastic"]["winners"]} == {1, 2}
    assert out["captain_fantastic"]["previous"] is None
    # Cy had the lowest score after GW1, Ann after GW2
    assert out["rock_bottom"]["previous"] == [{"entry": 3, "player_name": "Cy C"}]
    assert out["sellers_remorse"]["is_new"] is True


def test_facts():
    facts = build_facts(members(), LIVE, NAMES, 2)
    assert "Ann has led after every gameweek so far." in facts
    assert "Ann and Bob are level on 110 pts." in facts
    assert "Every squad in the league has Striker and Mid." in facts
    assert "First to last was 40 pts after GW1; it's 25 now." in facts


@pytest.fixture
def client():
    ms = {m.entry: m for m in members()}
    standings = {
        "standings": {
            "results": [
                {"entry": e, "entry_name": m.entry_name, "player_name": m.player_name}
                for e, m in ms.items()
            ]
        }
    }
    routers._awards_cache.clear()
    with (
        mock.patch("app.routers.get_league_standings", return_value=standings),
        mock.patch("app.routers.get_entry_history", side_effect=lambda e: ms[e].history),
        mock.patch("app.routers.get_transfers", side_effect=lambda e: ms[e].transfers),
        mock.patch("app.routers.get_picks", side_effect=lambda e, g: ms[e].picks.get(g)),
        mock.patch(
            "app.routers.get_event_live",
            side_effect=lambda g: {"elements": [{"id": k, "stats": v} for k, v in LIVE[g].items()]},
        ),
        mock.patch(
            "app.routers._player_names",
            side_effect=lambda els, db: {e: {"web_name": NAMES[e]} for e in els},
        ),
        mock.patch(
            "app.routers.get_bootstrap",
            return_value=(
                None,
                {
                    "events": [
                        {"id": 1, "average_entry_score": 45, "finished": True},
                        {"id": 2, "finished": True},
                        {"id": 3, "finished": False},
                    ]
                },
            ),
        ),
    ):
        yield TestClient(app)


def test_awards_endpoint(client):
    data = client.get("/api/leagues/7/awards").json()
    assert data["gw"] == 2
    a = by_key(data["awards"])
    assert a["season_high"]["winners"][0]["player_name"] == "Ann A"
    assert a["beat_the_world"]["value"] == "1 of 1"  # only GW1 has an average
    assert any("level on 110" in f for f in data["facts"])
    assert a["rock_bottom"]["value"] == "30 pts"
    # cached: a second call makes no upstream requests
    with mock.patch("app.routers.get_league_standings", side_effect=AssertionError):
        assert client.get("/api/leagues/7/awards").json() == data


# element -> (current price, start price), tenths of £m
PRICES = {1: (58, 50), 2: (60, 50), 5: (65, 55)}


def priced_members():
    ann, bob, cy = members()
    ann.transfers = [{"event": 2, "element_in": 2, "element_out": 5, "element_in_cost": 50}]
    bob.transfers = [
        # Flop's 15 comes the week he's bought: early, and +£0.5m since
        {"event": 2, "element_in": 5, "element_out": 3, "element_in_cost": 60},
        # Striker hauled (10) in GW1 and is £0.8m up on his start price: late
        {"event": 2, "element_in": 1, "element_out": 4, "element_in_cost": 58},
    ]
    cy.transfers = [{"event": 2, "element_in": 2, "element_out": 4, "element_in_cost": 55}]
    return [ann, bob, cy]


def test_price_awards():
    a = by_key(build_awards(priced_members(), LIVE, NAMES, 2, prices=PRICES))
    early = a["early_bird"]
    assert early["value"] == "+£1.0m" and early["winners"][0]["entry"] == 1
    assert early["winners"][0]["detail"] == "Best: Mid £5.0m → £6.0m · GW2"
    late = a["late_to_the_party"]
    assert late["value"] == "1 buy" and late["winners"][0]["entry"] == 2
    assert late["winners"][0]["detail"] == "e.g. Striker at £5.8m (was £5.0m) · GW2"
    # without prices (bootstrap down) neither award appears
    keys = by_key(build_awards(priced_members(), LIVE, NAMES, 2))
    assert "early_bird" not in keys and "late_to_the_party" not in keys


def test_price_facts():
    facts = build_facts(priced_members(), LIVE, NAMES, 2, PRICES)
    assert "Ann bought Mid at £5.0m; Cy paid £5.5m." in facts
    assert (
        "Bob bought Flop at £6.0m in GW2, right before a 15-pointer — Flop is now £6.5m." in facts
    )


def test_awards_endpoint_skips_unfinished_gw(client):
    """A GW past its deadline but not finished shows as 0 pts in every history;
    it must not count (else everyone ties on a 0-pt Rock Bottom)."""
    routers._awards_cache.clear()
    with mock.patch(
        "app.routers.get_entry_history",
        side_effect=lambda e: {
            **{m.entry: m for m in members()}[e].history,
            "current": [*{m.entry: m for m in members()}[e].history["current"], _gw(3, 0, 0)],
        },
    ):
        data = client.get("/api/leagues/7/awards").json()
    assert data["gw"] == 2
    a = by_key(data["awards"])
    assert a["rock_bottom"]["value"] == "30 pts"
    assert [w["player_name"] for w in a["rock_bottom"]["winners"]] == ["Ann A"]
