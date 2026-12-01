"""Tests for FPL points in past meetings (archive + FPL API mocked)."""

from unittest import mock

import httpx
import pytest
from fastapi.testclient import TestClient

from app import h2h_points
from app.main import app

# team ids differ by season; team codes (3 = Arsenal, 6 = Spurs, 8 = Chelsea) don't
RAW = """id,code,web_name,team,team_code
1,1001,Saka,1,3
2,1002,Son,17,6
3,1003,Palmer,6,8
"""

GW_HEADER = (
    "name,element,fixture,kickoff_time,opponent_team,was_home,"
    "team_h_score,team_a_score,total_points,minutes,goals_scored,assists"
)


def merged_gw(start: int) -> str:
    y = start
    return "\n".join(
        [
            GW_HEADER,
            # Arsenal (home) v Spurs; Saka scores 10, Son 2, an unknown sub 1
            f"Bukayo_Saka_1,1,10,{y}-10-01T15:00:00Z,17,True,2,1,10,90,1,1",
            f"Son_Heung-min_2,2,10,{y}-10-01T15:00:00Z,1,False,2,1,2,90,0,0",
            f"Old_Boy_99,99,10,{y}-10-01T15:00:00Z,1,False,2,1,1,20,0,0",
            # unused sub: dropped
            f"Bench_Guy_98,98,10,{y}-10-01T15:00:00Z,1,False,2,1,0,0,0,0",
            # Spurs (home) v Arsenal
            f"Son_Heung-min_2,2,200,{y + 1}-03-01T15:00:00Z,1,True,1,1,5,90,1,0",
            f"Bukayo_Saka_1,1,200,{y + 1}-03-01T15:00:00Z,17,False,1,1,3,90,0,0",
            # Chelsea v Arsenal: a different pairing
            f"Cole_Palmer_3,3,50,{y}-11-01T15:00:00Z,1,True,0,0,2,90,0,0",
            f"Bukayo_Saka_1,1,50,{y}-11-01T15:00:00Z,6,False,0,0,1,90,0,0",
        ]
    )


def fake_get(url, timeout=None, follow_redirects=None):
    season = url.split("/data/")[1].split("/")[0]
    start = int(season[:4])
    req = httpx.Request("GET", url)
    if start < 2024:  # only two archived seasons
        return httpx.Response(404, request=req)
    body = merged_gw(start) if url.endswith("merged_gw.csv") else RAW
    return httpx.Response(200, content=body.encode(), request=req)


BOOT = {
    "teams": [
        {"id": 1, "code": 3, "name": "Arsenal", "short_name": "ARS"},
        {"id": 18, "code": 6, "name": "Spurs", "short_name": "TOT"},
        {"id": 7, "code": 8, "name": "Chelsea", "short_name": "CHE"},
    ],
    "elements": [
        {"id": 11, "code": 1001, "web_name": "B.Saka", "team": 1},
        {"id": 12, "code": 1002, "web_name": "Son", "team": 7},  # moved to Chelsea
    ],
}

FIXTURES = [
    {
        "id": 900,
        "event": 5,
        "team_h": 18,
        "team_a": 1,
        "team_h_score": 0,
        "team_a_score": 3,
        "finished": True,
        "kickoff_time": "2026-09-20T15:00:00Z",
    },
    {"id": 901, "event": 30, "team_h": 1, "team_a": 18, "finished": False},
]

LIVE = {
    "elements": [
        {
            "id": 11,
            "explain": [
                {
                    "fixture": 900,
                    "stats": [
                        {"identifier": "minutes", "points": 2, "value": 90},
                        {"identifier": "goals_scored", "points": 8, "value": 2},
                    ],
                },
                {"fixture": 899, "stats": [{"identifier": "minutes", "points": 2, "value": 90}]},
            ],
        },
        {
            "id": 12,
            "explain": [
                {"fixture": 900, "stats": [{"identifier": "minutes", "points": 1, "value": 30}]}
            ],
        },
    ]
}


@pytest.fixture
def client():
    h2h_points.clear_cache()
    with (
        mock.patch("app.h2h_points.httpx.get", side_effect=fake_get),
        mock.patch("app.h2h_points.current_season_start", return_value=2026),
        mock.patch("app.routers.h2h.current_season_start", return_value=2026),
        mock.patch("app.routers.get_bootstrap", return_value=(None, BOOT)),
        mock.patch("app.routers.get_fixtures", return_value=FIXTURES),
        mock.patch("app.routers.get_event_live", return_value=LIVE) as live,
    ):
        yield TestClient(app), live
    h2h_points.clear_cache()


def test_parse_season_indexes_by_team_codes():
    index = h2h_points.parse_season(merged_gw(2024), RAW)
    ars_tot = index[frozenset((3, 6))]
    assert len(ars_tot) == 2
    first = next(m for m in ars_tot if m["home_code"] == 3)
    assert (first["away_code"], first["home_score"], first["away_score"]) == (6, 2, 1)
    names = {ln[1]: ln for ln in first["lines"]}
    assert set(names) == {"Saka", "Son", "Old Boy"}  # unused sub dropped
    assert names["Saka"][3] == 3 and names["Son"][3] == 6
    assert names["Old Boy"][0] == "Old Boy"  # not in players_raw: keyed by name
    assert frozenset((3, 8)) in index


def test_players_endpoint_merges_current_and_past(client):
    c, live = client
    r = c.get("/api/h2h/players?team=1&opponent=18&limit=4")
    assert r.status_code == 200
    body = r.json()
    assert [m["season"] for m in body["meetings"]] == ["2026-27", "2025-26", "2025-26", "2024-25"]
    assert body["meetings"][0] == {
        "season": "2026-27",
        "kickoff_time": "2026-09-20T15:00:00Z",
        "home_code": 6,
        "away_code": 3,
        "home_score": 0,
        "away_score": 3,
    }
    live.assert_called_once_with(5)
    top = body["players"][0]
    # 10 (this season) + 3 + 10 + 3 (2025-26, 2024-25 spring game)
    assert top["name"] == "B.Saka" and top["points"] == 26
    assert top["appearances"] == 4 and top["goals"] == 3 and top["assists"] == 1
    assert top["team_code"] == 3 and top["player_id"] == 11
    assert top["photo_url"].endswith("110x140/p1001.png")
    son = next(p for p in body["players"] if p["name"] == "Son")
    # 1 + 5 + 2 + 5; side is unknown for this season (he's moved) but kept from the archive
    assert son["points"] == 13 and son["player_id"] == 12 and son["team_code"] == 6
    old = next(p for p in body["players"] if p["name"] == "Old Boy")
    assert old["player_id"] is None and old["photo_url"] is None


def test_players_endpoint_validation(client):
    c, _ = client
    assert c.get("/api/h2h/players?team=1&opponent=1").status_code == 400
    assert c.get("/api/h2h/players?team=1&opponent=99").status_code == 404


def test_players_endpoint_archive_down(client):
    c, _ = client
    with mock.patch("app.h2h_points.httpx.get", side_effect=httpx.ConnectError("down")):
        assert c.get("/api/h2h/players?team=1&opponent=7").status_code == 502


def test_no_meetings(client):
    c, _ = client
    body = c.get("/api/h2h/players?team=18&opponent=7").json()
    assert body["meetings"] == [] and body["players"] == []
