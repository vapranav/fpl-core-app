"""Tests for the mini-league endpoints: standings values, history, overlap,
striking distance.

The official API is mocked; player names come from the fixture repo
(1 Striker/ALF, 2 Playmaker/ALF, 3 Wall/BET in season 2099-2000).
"""

from unittest import mock

import httpx
import pytest
from fastapi.testclient import TestClient

from app import etl
from app.db import Base, engine
from app.main import app
from app.striking import UNMODELLED_SD

STANDINGS = {
    "league": {"name": "Test League"},
    "standings": {
        "has_next": False,
        "results": [
            {
                "rank": 1,
                "last_rank": 2,
                "entry": 111,
                "entry_name": "Alpha FC",
                "player_name": "Ann",
                "event_total": 50,
                "total": 600,
            },
            {
                "rank": 2,
                "last_rank": 1,
                "entry": 222,
                "entry_name": "Beta XI",
                "player_name": "Bob",
                "event_total": 45,
                "total": 590,
            },
            {
                "rank": 3,
                "last_rank": 3,
                "entry": 333,
                "entry_name": "Gamma",
                "player_name": "Cy",
                "event_total": 40,
                "total": 580,
            },
        ],
    },
}

ENTRIES = {
    111: {
        "id": 111,
        "name": "Alpha FC",
        "player_name": "Ann",
        "current_event": 2,
        "last_deadline_value": 1012,
        "last_deadline_bank": 5,
    },
    222: {
        "id": 222,
        "name": "Beta XI",
        "player_name": "Bob",
        "current_event": 2,
        "last_deadline_value": 998,
        "last_deadline_bank": 21,
    },
    # 333 is missing: its requests fail and it is left out / valueless
    444: {
        "id": 444,
        "name": "Delta",
        "player_first_name": "Di",
        "player_last_name": "Ng",
        "current_event": 2,
    },
}


def _history(base):
    return {
        "chips": [
            {"name": "wildcard", "time": "2026-09-06T20:10:29Z", "event": 4},
            {"name": "bboost", "time": "2026-08-28T08:21:58Z", "event": 2},
        ],
        "current": [
            {
                "event": 1,
                "points": base,
                "total_points": base,
                "overall_rank": 1000,
                "value": 1000,
                "bank": 0,
            },
            {
                "event": 2,
                "points": base + 5,
                "total_points": 2 * base + 5,
                "overall_rank": 900,
                "value": 1005,
                "bank": 5,
                "event_transfers": 2,
                "event_transfers_cost": 4,
            },
        ],
    }


def _picks(elements, captain, chip=None):
    return {
        "active_chip": chip,
        "picks": [
            {"element": el, "position": i + 1, "is_captain": el == captain}
            for i, el in enumerate(elements)
        ],
    }


PICKS = {
    111: _picks([1, 2, 3], captain=1),  # me
    222: _picks([1, 2, 99], captain=1, chip="3xc"),  # shares 2, same captain
    333: _picks([3, 98, 97], captain=3),  # entry/history fail, picks don't
}


def _entry(eid):
    if eid == 333:
        raise RuntimeError("FPL timed out")
    return ENTRIES.get(eid)


def _get_history(eid):
    if eid == 333:
        raise RuntimeError("FPL timed out")
    return _history(eid // 10) if eid in ENTRIES else None


@pytest.fixture(scope="module")
def client(fixture_repo):
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with (
        mock.patch.object(etl, "_latest_commit_sha", return_value="testsha123"),
        mock.patch.object(etl, "_download_tarball", lambda dest: dest.write_text("x")),
        mock.patch.object(etl, "_extract", return_value=fixture_repo),
    ):
        etl.refresh(force=True)
    with (
        mock.patch(
            "app.routers.get_league_standings",
            side_effect=lambda lid, page: STANDINGS if lid == 42 else None,
        ),
        mock.patch("app.routers.get_entry", side_effect=_entry),
        mock.patch("app.routers.get_entry_history", side_effect=_get_history),
        mock.patch("app.routers.get_picks", side_effect=lambda eid, gw: PICKS.get(eid)),
        # FPL bootstrap unreachable by default: names come from our dataset
        mock.patch("app.routers.get_bootstrap", side_effect=httpx.ConnectError("down")),
    ):
        yield TestClient(app, raise_server_exceptions=True)


def test_standings_without_values_skips_entry_requests(client):
    rows = client.get("/api/leagues/42/standings").json()["standings"]
    assert rows[0]["team_value"] is None and rows[0]["bank"] is None


def test_standings_with_values(client):
    rows = client.get("/api/leagues/42/standings?values=true").json()["standings"]
    assert (rows[0]["team_value"], rows[0]["bank"]) == (101.2, 0.5)
    assert (rows[1]["team_value"], rows[1]["bank"]) == (99.8, 2.1)
    # a failed entry request degrades to no value instead of failing the page
    assert rows[2]["team_value"] is None


def test_history_top_members_plus_include(client):
    data = client.get("/api/leagues/42/history?limit=3&include=444&include=111").json()
    # 333's history request fails, so it's dropped; 111 isn't duplicated
    assert [m["entry"] for m in data["members"]] == [111, 222, 444]
    delta = data["members"][2]
    assert delta["player_name"] == "Di Ng"
    assert [g["total_points"] for g in delta["series"]] == [44, 93]
    assert delta["series"][1]["overall_rank"] == 900


def test_history_limit(client):
    data = client.get("/api/leagues/42/history?limit=1").json()
    assert [m["entry"] for m in data["members"]] == [111]


def test_overlap(client):
    data = client.get("/api/leagues/42/overlap?entry=111").json()
    assert data["gw"] == 2  # defaults to the manager's current GW
    assert data["squad_size"] == 3
    # rivals are league members other than me; most shared first
    assert data["total_members"] == 2
    bob, cy = data["members"]
    assert bob["entry"] == 222 and len(bob["shared"]) == 2
    assert bob["same_captain"] is True and bob["active_chip"] == "3xc"
    assert [p["web_name"] for p in bob["mine_only"]] == ["Wall"]
    assert [p["web_name"] for p in bob["theirs_only"]] == ["#99"]  # unknown to our DB
    assert cy["player_name"] == "Cy"
    assert cy["captain"]["web_name"] == "Wall" and cy["same_captain"] is False
    owned = {p["web_name"]: p["owned_by"] for p in data["my_squad"]}
    assert owned == {"Striker": 1, "Playmaker": 1, "Wall": 1}  # each owned by one rival
    striker = data["my_squad"][0]
    assert (striker["team_short"], striker["position"], striker["is_captain"]) == (
        "ALF",
        "Forward",
        True,
    )


def test_overlap_errors(client):
    assert client.get("/api/leagues/999/overlap?entry=111&gw=2").status_code == 404
    assert client.get("/api/leagues/42/overlap?entry=555&gw=2").status_code == 404  # no picks
    assert client.get("/api/leagues/42/overlap").status_code == 422


def test_manager_name_falls_back_to_first_and_last(client):
    # the real FPL entry payload has no player_name field
    assert client.get("/api/manager/444").json()["manager_name"] == "Di Ng"


def test_upstream_failures_are_502_not_500(client):
    # FPL timing out on the league itself, or on the manager's own picks
    with mock.patch("app.routers.get_league_standings", side_effect=httpx.ReadTimeout("slow")):
        assert client.get("/api/leagues/42/overlap?entry=111&gw=2").status_code == 502
        assert client.get("/api/leagues/42/history").status_code == 502
    with mock.patch("app.routers.get_picks", side_effect=httpx.ConnectError("down")):
        r = client.get("/api/leagues/42/overlap?entry=111&gw=2")
    assert r.status_code == 502
    assert "FPL API request failed" in r.json()["detail"]


BOOTSTRAP = {
    "teams": [
        {"id": 1, "short_name": "ALF"},
        {"id": 2, "short_name": "BET"},
        {"id": 9, "short_name": "NEW"},
    ],
    "element_types": [
        {"id": 1, "singular_name": "Goalkeeper"},
        {"id": 3, "singular_name": "Midfielder"},
        {"id": 4, "singular_name": "Forward"},
    ],
    "elements": [
        {"id": 1, "web_name": "Striker", "team": 1, "element_type": 4},
        {"id": 99, "web_name": "Newboy", "team": 9, "element_type": 3},
        {"id": 98, "web_name": "Keeper", "team": 9, "element_type": 1},
    ],
}


def test_overlap_names_from_fpl_bootstrap(client):
    """Names don't depend on our dataset (empty while a fresh deploy ingests)."""
    with mock.patch("app.routers.get_bootstrap", return_value=(None, BOOTSTRAP)):
        data = client.get("/api/leagues/42/overlap?entry=111&gw=2").json()
    bob, cy = data["members"]
    # 99 isn't in our dataset at all, but FPL knows him
    assert bob["theirs_only"] == [
        {
            "element": 99,
            "web_name": "Newboy",
            "team_short": "NEW",
            "position": "Midfielder",
            "squad_position": 3,
        }
    ]
    assert cy["captain"]["web_name"] == "Wall"  # not in bootstrap: filled from our DB
    assert {p["web_name"] for p in cy["theirs_only"]} == {"Keeper", "#97"}  # 97: nowhere


def test_overlap_lists_each_rivals_chips(client):
    data = client.get("/api/leagues/42/overlap?entry=111&gw=2").json()
    bob, cy = data["members"]
    # season chips in GW order; 333's history request fails, so unknown (None)
    assert bob["chips_used"] == [{"name": "bboost", "event": 2}, {"name": "wildcard", "event": 4}]
    assert cy["chips_used"] is None


def test_league_differentials_use_scoring_multipliers_across_pages(client):
    lineups = {
        111: {1: 2, 2: 1, 3: 0, 4: 1, 5: 1},
        222: {1: 1, 2: 1, 3: 3, 5: 0, 6: 1},
        333: {1: 0, 3: 2, 4: 0, 5: 1, 6: 1},
    }

    def standings(league, page):
        rows = STANDINGS["standings"]["results"]
        return {
            "standings": {"results": rows[:2] if page == 1 else rows[2:], "has_next": page == 1}
        }

    def picks(entry, gw):
        return {
            "picks": [
                {"element": el, "multiplier": multiplier}
                for el, multiplier in lineups[entry].items()
            ]
        }

    live = {
        "elements": [
            {"id": el, "stats": {"total_points": pts}}
            for el, pts in enumerate([6, 8, 4, 0, -2, 0], start=1)
        ]
    }
    with (
        mock.patch("app.routers.get_league_standings", side_effect=standings),
        mock.patch("app.routers.get_picks", side_effect=picks),
        mock.patch("app.routers.get_event_live", return_value=live),
    ):
        response = client.get("/api/leagues/42/differentials?entry=111")

    assert response.status_code == 200
    data = response.json()
    assert (data["gw"], data["rival_count"], data["total_rivals"]) == (2, 2, 2)
    assert [(p["element"], p["swing"]) for p in data["differentials"]] == [
        (1, 9.0),
        (2, 4.0),
        (4, 0.0),
    ]
    assert [(p["element"], p["rival_eo"], p["swing"]) for p in data["threats"]] == [
        (3, 250, -10.0),
        (5, 50, -1.0),  # a negative score hurts when you field the player more
        (6, 100, 0.0),
    ]


def test_league_differentials_excludes_unavailable_rivals(client):
    def picks(entry, gw):
        return {"picks": [{"element": entry, "multiplier": 1}]} if entry != 333 else None

    with (
        mock.patch("app.routers.get_picks", side_effect=picks),
        mock.patch(
            "app.routers.get_event_live",
            return_value={"elements": [{"id": 222, "stats": {"total_points": 5}}]},
        ),
    ):
        data = client.get("/api/leagues/42/differentials?entry=111").json()
        assert data["total_rivals"] == 2
        assert data["rival_count"] == 1
        assert data["threats"][0]["swing"] == -5
        assert client.get("/api/leagues/42/differentials?entry=444").status_code == 404


# ---- striking distance (squad projection) ----

STRIKING_BOOT = {
    "events": [{"id": 2, "is_next": False}, {"id": 3, "is_next": True}],
    "elements": [
        {"id": 1, "web_name": "Striker", "ep_next": "6.0"},
        {"id": 2, "web_name": "Playmaker", "ep_next": "4.0"},
        {"id": 3, "web_name": "Wall", "ep_next": "2.0"},
        {"id": 99, "web_name": "Newboy", "ep_next": "5.5"},
        {"id": 98, "web_name": "Keeper", "ep_next": None},
    ],
}


def test_striking_endpoint(client):
    with mock.patch("app.routers.get_bootstrap", return_value=(None, STRIKING_BOOT)):
        data = client.get("/api/leagues/42/striking?entry=111").json()
    assert (data["next_gw"], data["picks_gw"]) == (3, 2)
    bob, cy = data["members"]
    assert bob["entry"] == 222 and cy["entry"] == 333
    # Bob: swaps my Wall (3) for Newboy (99), same captain
    assert bob["mu"] == pytest.approx(5.5 - 2.0)
    assert {s["web_name"] for s in bob["swing"]} == {"Newboy", "Wall"}
    assert bob["sigma"] > UNMODELLED_SD


def test_striking_free_hit_uses_previous_squad(client):
    calls = []

    def picks(eid, gw):
        calls.append((eid, gw))
        if eid == 222 and gw == 2:
            return _picks([99, 98, 97], captain=99, chip="freehit")
        if eid == 222 and gw == 1:
            return _picks([1, 2, 3], captain=1)  # identical to mine
        return PICKS.get(eid)

    with (
        mock.patch("app.routers.get_bootstrap", return_value=(None, STRIKING_BOOT)),
        mock.patch("app.routers.get_picks", side_effect=picks),
    ):
        data = client.get("/api/leagues/42/striking?entry=111").json()
    bob = next(m for m in data["members"] if m["entry"] == 222)
    assert bob["mu"] == 0 and bob["swing"] == []
    assert (222, 1) in calls


def test_striking_errors(client):
    assert client.get("/api/leagues/42/striking").status_code == 422
    with mock.patch("app.routers.get_bootstrap", return_value=(None, STRIKING_BOOT)):
        assert client.get("/api/leagues/42/striking?entry=555").status_code == 404  # no picks
        assert client.get("/api/leagues/999/striking?entry=111").status_code == 404
    no_next = {**STRIKING_BOOT, "events": [{"id": 38, "is_next": False}]}
    with mock.patch("app.routers.get_bootstrap", return_value=(None, no_next)):
        assert client.get("/api/leagues/42/striking?entry=111").status_code == 404


def test_manager_history(client):
    data = client.get("/api/manager/222/history").json()
    assert [g["points"] for g in data["series"]] == [22, 27]
    assert (data["series"][1]["event_transfers"], data["series"][1]["event_transfers_cost"]) == (
        2,
        4,
    )
    assert data["chips"] == [{"name": "bboost", "event": 2}, {"name": "wildcard", "event": 4}]
    # bootstrap is down in this fixture: averages degrade to None
    assert data["series"][0]["average"] is None
    assert client.get("/api/manager/999/history").status_code == 404


def test_manager_history_gameweek_averages(client):
    boot = {"events": [{"id": 1, "average_entry_score": 50}, {"id": 2, "average_entry_score": 41}]}
    with mock.patch("app.routers.get_bootstrap", return_value=(None, boot)):
        data = client.get("/api/manager/222/history").json()
    assert [g["average"] for g in data["series"]] == [50, 41]
