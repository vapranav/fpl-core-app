"""API tests against a database seeded from the fixture repo."""

from datetime import UTC, datetime
from unittest import mock

import httpx
import pytest
from fastapi.testclient import TestClient

from app import etl
from app.config import settings
from app.db import Base, engine
from app.main import app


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
    # no lifespan: scheduler and bootstrap ETL stay off
    return TestClient(app, raise_server_exceptions=True)


def test_health(client):
    data = client.get("/api/health").json()
    assert data["status"] == "ok"
    # the fixture seed ran a successful ingestion
    assert data["last_refresh"] is not None


def test_seasons(client):
    assert client.get("/api/seasons").json()["seasons"] == ["2098-2099", "2099-2000"]


def test_players_defaults_to_latest_season_sorted(client):
    data = client.get("/api/players").json()
    assert data["season"] == "2099-2000"
    assert data["total"] == 4
    names = [p["web_name"] for p in data["players"]]
    assert names == ["Striker", "Playmaker", "Wall", "Ace"]  # 99 > 5 > 4 > 3 at latest GW
    striker = data["players"][0]
    assert striker["team_name"] == "Alpha FC"
    assert striker["photo_url"].endswith("/110x140/1001.png")
    # NaN at latest GW surfaces as JSON null
    assert striker["stats"]["expected_goals"] is None


def test_players_filters(client):
    data = client.get("/api/players", params={"position": "Midfielder"}).json()
    assert [p["web_name"] for p in data["players"]] == ["Playmaker"]

    data = client.get("/api/players", params={"team_code": 20}).json()
    assert [p["web_name"] for p in data["players"]] == ["Wall", "Ace"]

    data = client.get("/api/players", params={"search": "strik"}).json()
    assert [p["web_name"] for p in data["players"]] == ["Striker"]

    data = client.get("/api/players", params={"season": "2098-2099"}).json()
    assert [p["web_name"] for p in data["players"]] == ["Legend"]


def test_players_pagination(client):
    page1 = client.get("/api/players", params={"limit": 2, "offset": 0}).json()
    page2 = client.get("/api/players", params={"limit": 2, "offset": 2}).json()
    assert page1["total"] == 4 and len(page1["players"]) == 2
    assert len(page2["players"]) == 2


def test_players_per_90(client):
    data = client.get("/api/players", params={"sort": "expected_assists_per_90"}).json()
    assert [p["web_name"] for p in data["players"]] == ["Ace", "Striker", "Playmaker", "Wall"]
    striker = data["players"][1]["stats"]
    assert striker["expected_assists_per_90"] == round(0.2 * 90 / 990, 2)
    # a missing total gives a missing rate, sorted last either way
    assert striker["expected_goals_per_90"] is None
    for order in ("desc", "asc"):
        data = client.get(
            "/api/players", params={"sort": "expected_goals_per_90", "order": order}
        ).json()
        assert data["players"][-1]["web_name"] == "Striker"


def test_players_rejects_bad_sort(client):
    assert client.get("/api/players", params={"sort": "web_name"}).status_code == 400


def test_player_detail(client):
    data = client.get("/api/players/1").json()
    assert data["web_name"] == "Striker"
    assert data["season_stats"]["total_points"] == 99
    assert len(data["team_history"]) == 1

    transferred = client.get("/api/players/3").json()
    assert [h["team_code"] for h in transferred["team_history"]] == [20, 10]


def test_player_not_found(client):
    assert client.get("/api/players/999").status_code == 404


def test_player_gameweeks(client):
    data = client.get("/api/players/1/gameweeks").json()
    assert len(data["gameweeks"]) == 2
    assert data["gameweeks"][0]["goals_scored"] == 1


def test_player_matches_joined(client):
    data = client.get("/api/players/1/matches").json()
    assert len(data["matches"]) == 4  # 3 league + 1 midweek UCL
    first = data["matches"][0]
    assert first["goals"] == 2
    assert first["match"]["match_id"] == "99-00-prem-alpha-fc-vs-beta-united"
    assert first["match"]["home_team_elo"] == 1900.5


def test_matches_filters(client):
    data = client.get("/api/matches", params={"season": "2099-2000"}).json()
    assert data["total"] == 5
    assert client.get("/api/matches", params={"season": "2099-2000", "gw": 1}).json()["total"] == 1
    assert (
        client.get("/api/matches", params={"season": "2099-2000", "team_code": 10}).json()["total"]
        == 5
    )
    # legacy integer match id round-trips as a string
    legacy = client.get("/api/matches", params={"season": "2098-2099"}).json()
    assert legacy["matches"][0]["match_id"] == "12345"


def test_matches_finished_filter(client):
    # one dedicated unfinished row (gw3up); the rest are finished
    done = client.get("/api/matches", params={"season": "2099-2000", "finished": "true"}).json()
    assert [m["match_id"] for m in done["matches"]] == [
        "99-00-prem-alpha-fc-vs-beta-united",
        "99-00-prem-beta-united-vs-alpha-fc",
        "99-00-prem-alpha-fc-vs-beta-united-r2",
        "99-00-champions-league-alpha-fc-vs-gamma-xi",
    ]
    upcoming = client.get(
        "/api/matches", params={"season": "2099-2000", "finished": "false"}
    ).json()
    assert [m["match_id"] for m in upcoming["matches"]] == [
        "99-00-prem-alpha-fc-vs-beta-united-gw3up"
    ]


def test_match_timeline_happy_path(client):
    data = client.get(
        "/api/matches/99-00-prem-alpha-fc-vs-beta-united/timeline",
        params={"season": "2099-2000"},
    ).json()
    m = data["match"]
    assert m["home_team"] == 10
    assert m["home_team_name"] == "Alpha FC"
    assert m["away_team_name"] == "Beta United"
    assert m["home_score"] == 2
    assert m["gameweek"] == 1

    # shots ordered by minute
    assert [s["shot_index"] for s in data["shots"]] == [1, 2, 3]
    goal = data["shots"][0]
    assert goal["outcome"] == "goal"
    assert goal["is_home"] is True
    assert goal["player_name"] == "Striker"
    assert goal["xg"] == 0.45
    assert data["shots"][2]["player_id"] is None  # empty CSV cell -> null
    # blank player_name resolved from the players table via player_id
    assert data["shots"][1]["player_name"] == "Wall"
    # no id and no name -> stays null
    assert data["shots"][2]["player_name"] is None

    assert [r["minute"] for r in data["momentum"]] == [1.0, 2.0, 3.0]
    assert data["momentum"][1]["value"] == -40

    xg = data["xg_by_minute"]
    assert [r["minute"] for r in xg] == [1.0, 2.0, 3.0]
    assert xg[-1]["home_cumulative_xg"] == 0.48
    assert xg[-1]["away_cumulative_xg"] == 0.15


def test_match_timeline_empty_when_files_missing(client):
    # the GW2 match exists but has no timeline files -> empty arrays, not 404
    data = client.get(
        "/api/matches/99-00-prem-beta-united-vs-alpha-fc/timeline",
        params={"season": "2099-2000"},
    ).json()
    assert data["match"]["match_id"] == "99-00-prem-beta-united-vs-alpha-fc"
    assert data["shots"] == []
    assert data["momentum"] == []
    assert data["xg_by_minute"] == []


def test_match_timeline_unknown_match_404(client):
    r = client.get("/api/matches/no-such-match/timeline", params={"season": "2099-2000"})
    assert r.status_code == 404


def test_teams_have_badge_urls(client):
    data = client.get("/api/teams").json()
    assert data["teams"][0]["badge_url"].endswith(".png")


def test_gameweeks(client):
    data = client.get("/api/gameweeks").json()
    assert len(data["gameweeks"]) == 2
    current = [g for g in data["gameweeks"] if g["is_current"]]
    assert current[0]["id"] == 2


@pytest.fixture
def live_differentials():
    player = {
        "id": 1,
        "code": 1001,
        "web_name": "Striker",
        "team": 1,
        "element_type": 4,
        "selected_by_percent": "5.0",
        "minutes": 270,
        "form": "7.0",
        "points_per_game": "4.5",
        "expected_goals": "1.20",
        "expected_assists": "0.30",
        "expected_goal_involvements_per_90": 0.49,
        "status": "d",
        "news": "Thigh injury - 75% chance of playing",
        "scout_risks": [{"property": "loan_ineligible"}, {"property": "suspension_risk"}],
    }
    boot = {
        "events": [{"deadline_time": "2099-08-01T10:00:00Z"}],
        "teams": [{"id": 1, "code": 10, "name": "Alpha"}, {"id": 2, "code": 20, "name": "Beta"}],
        "element_types": [
            {"id": 4, "singular_name": "Forward"},
            {"id": 3, "singular_name": "Midfielder"},
        ],
        "elements": [
            player,
            {**player, "id": 4, "selected_by_percent": "10.1"},
            {**player, "id": 5, "minutes": 269},
            {**player, "id": 6, "status": "u"},
            {
                **player,
                "id": 7,
                "web_name": "New",
                "element_type": 3,
                "form": "9.0",
                "status": "s",
                "news": "Suspended until 29 Dec",
                "scout_risks": [],
            },
            {
                **player,
                "id": 8,
                "web_name": "Hurt",
                "form": "3.0",
                "status": "i",
                "news": "Knee injury",
                "yellow_cards": 4,
                "scout_risks": [{"property": "loan_ineligible"}],
            },
        ],
    }
    fixture = {"event": 23, "team_h": 2, "team_a": 1, "kickoff_time": "2099-12-12T15:00:00Z"}
    fixtures = [
        {**fixture, "event": 24, "kickoff_time": "2099-12-15T15:00:00Z"},
        {**fixture, "event": 22, "started": True},
        {**fixture, "event": 21, "finished": True},
        {**fixture, "event": 20, "kickoff_time": "2001-08-04T15:00:00Z"},
        {**fixture, "event": None},
        {**fixture, "kickoff_time": None},
        fixture,
    ]
    at = datetime(2099, 12, 11, tzinfo=UTC)
    with (
        mock.patch("app.routers.get_bootstrap", return_value=(at, boot)),
        mock.patch("app.routers.get_fixtures", return_value=fixtures) as schedule,
    ):
        yield schedule


def test_differentials_live_stats_and_availability(client, live_differentials):
    data = client.get("/api/differentials").json()
    assert data["season"] == "2099-2100"
    assert data["fetched_at"].startswith("2099-12-11")
    assert data["snapshot_gw"] is None
    assert data["fixtures_available"]
    # A new player and a player previously above the ceiling qualify on live stats.
    assert [p["player_id"] for p in data["differentials"]] == [7, 1, 8]
    suspended, doubtful, injured = data["differentials"]
    assert suspended["status"] == "s" and suspended["news"] == "Suspended until 29 Dec"
    assert doubtful["status"] == "d" and "75%" in doubtful["news"]
    assert doubtful["suspension_risk"] is True
    assert injured["status"] == "i" and injured["news"] == "Knee injury"
    # Four yellows alone aren't enough after a club's disciplinary cutoff.
    assert injured["suspension_risk"] is False
    assert doubtful["ownership"] == 5.0
    assert doubtful["form"] == 7.0 and doubtful["points_per_game"] == 4.5
    assert doubtful["xgi_per_90"] == 0.49 and doubtful["score"] == 12.48
    assert [f["gw"] for f in doubtful["next_fixtures"]] == [23, 24]
    assert doubtful["next_fixtures"][0]["opp_code"] == 20
    assert not doubtful["next_fixtures"][0]["home"]
    filtered = client.get("/api/differentials?position=Forward&max_ownership=5&limit=1").json()
    assert filtered["total"] == 2
    assert [p["player_id"] for p in filtered["differentials"]] == [1]


def test_differentials_retains_live_stats_without_schedule(client, live_differentials):
    live_differentials.side_effect = httpx.ReadTimeout("offline")
    data = client.get("/api/differentials").json()
    assert not data["fixtures_available"]
    assert data["differentials"][0]["status"] == "s"
    assert data["differentials"][0]["next_fixtures"] == []
    assert data["differentials"][0]["fixture_ease"] == 0


def test_differentials_identifies_snapshot_on_outage(client):
    with mock.patch("app.routers.get_bootstrap", side_effect=httpx.ReadTimeout("offline")):
        data = client.get("/api/differentials").json()
    assert data["fetched_at"] is None
    assert data["snapshot_gw"] == 2
    assert data["differentials"][0]["web_name"] == "Ace"
    assert data["differentials"][0]["suspension_risk"] is None


def test_differentials_filters_by_ownership(client):
    data = client.get("/api/differentials", params={"season": "2099-2000"}).json()
    # default ceiling 10%: Wall (5%) and Ace (1%) — Striker 26%, Playmaker 11% excluded
    assert [d["web_name"] for d in data["differentials"]] == ["Ace", "Wall"]


def test_differentials_scoring_order(client):
    data = client.get(
        "/api/differentials", params={"season": "2099-2000", "max_ownership": 30}
    ).json()
    names = [d["web_name"] for d in data["differentials"]]
    # Ace's strong form (6.0) outranks Playmaker despite a shorter history
    assert names == ["Striker", "Ace", "Playmaker", "Wall"]
    scores = [d["score"] for d in data["differentials"]]
    assert scores == sorted(scores, reverse=True)


def test_differentials_fixture_run(client):
    data = client.get(
        "/api/differentials", params={"season": "2099-2000", "max_ownership": 30}
    ).json()
    striker = next(d for d in data["differentials"] if d["web_name"] == "Striker")
    assert len(striker["next_fixtures"]) == 3
    first = striker["next_fixtures"][0]
    assert first["gw"] == 3
    assert first["home"] is False  # GW3: Striker's team 10 is away at Beta
    assert first["opp_code"] == 20
    assert first["opp_name"] == "Beta United"
    assert first["opp_elo"] == 1750.25
    # the UCL fixture (no 'prem' in slug) is excluded from fixture runs
    assert all(f["opp_name"] is not None for f in striker["next_fixtures"])
    # fixture ease: team 10 plays 1750.25 x3, league avg is 1825.4 -> positive ease
    assert striker["fixture_ease"] > 0


def test_defcon_ordering_and_math(client):
    data = client.get("/api/defcon", params={"season": "2099-2000", "min_minutes": 0}).json()
    # distinct fixture profiles: Wall high CBIT, Playmaker mid, Striker low
    assert [p["web_name"] for p in data["players"]] == ["Wall", "Playmaker", "Striker"]
    assert data["total"] == 3

    wall = data["players"][0]
    assert wall["cbit_total"] == 44  # 15 + 13 + 16
    assert wall["matches_played"] == 3
    assert wall["minutes_total"] == 270
    assert wall["cbit_per_90"] == 14.67  # 44 * 90 / 270
    assert wall["cbit_per_match"] == 14.67  # 44 / 3
    assert wall["threshold_rate"] == 1.0  # 15, 13, 16 all >= 10
    assert wall["clearances_per_90"] == 8.0  # 24 * 90 / 270
    assert wall["blocks_per_90"] == 1.67
    assert wall["interceptions_per_90"] == 2.67
    assert wall["tackles_won_per_90"] == 2.33
    # Wall (Beta) faced Alpha (elo 1900.5) in all three matches
    assert wall["avg_opp_elo"] == 1900.5

    playmaker = data["players"][1]
    assert playmaker["cbit_total"] == 21
    assert playmaker["cbit_per_90"] == 7.0
    assert playmaker["threshold_rate"] == 0.0

    striker = data["players"][2]
    assert striker["cbit_total"] == 4  # UCL match excluded (non-prem)
    assert striker["minutes_total"] == 267
    assert striker["cbit_per_90"] == 1.35  # 4 * 90 / 267
    assert striker["cbit_per_match"] == 1.33
    # Alpha players faced Beta (elo 1750.25 -> 1dp) in every league match
    assert striker["avg_opp_elo"] == 1750.2


def test_defcon_minutes_floor(client):
    # default 270-minute floor: Striker (267') drops out, Wall/Playmaker (270') stay
    data = client.get("/api/defcon", params={"season": "2099-2000"}).json()
    assert [p["web_name"] for p in data["players"]] == ["Wall", "Playmaker"]


def test_defcon_position_filter(client):
    data = client.get(
        "/api/defcon",
        params={"season": "2099-2000", "position": "Defender", "min_minutes": 0},
    ).json()
    assert [p["web_name"] for p in data["players"]] == ["Wall"]
    assert client.get("/api/defcon", params={"position": "Striker"}).status_code == 422


def test_defcon_empty_season(client):
    # legacy season has no prem matches -> empty board
    data = client.get("/api/defcon", params={"season": "2098-2099"}).json()
    assert data["players"] == []


def test_search_matches_web_name(client):
    data = client.get("/api/search/players", params={"q": "strik"}).json()
    assert [r["web_name"] for r in data["results"]] == ["Striker"]
    assert data["results"][0]["team_name"] == "Alpha FC"
    assert data["results"][0]["total_points"] == 99


def test_search_matches_first_and_second_name(client):
    # second name only — web_name ("Playmaker") does not contain it
    data = client.get("/api/search/players", params={"q": "laymak"}).json()
    assert [r["web_name"] for r in data["results"]] == ["Playmaker"]
    # first name
    data = client.get("/api/search/players", params={"q": "bob"}).json()
    assert [r["web_name"] for r in data["results"]] == ["Wall"]


def test_search_minimum_length(client):
    assert client.get("/api/search/players", params={"q": "a"}).json() == {"results": []}
    assert client.get("/api/search/players", params={"q": ""}).json() == {"results": []}


def test_search_orders_by_points(client):
    # "er" matches Striker (99 pts) and Playmaker (5) — highest first
    data = client.get("/api/search/players", params={"q": "er"}).json()
    assert [r["web_name"] for r in data["results"]] == ["Striker", "Playmaker"]


def test_rotation_risk_detects_midweek_match(client):
    data = client.get("/api/rotation-risk", params={"season": "2099-2000"}).json()
    names = [p["web_name"] for p in data["players"]]
    # Alpha FC (Striker, Playmaker) played UCL midweek before the GW3 fixture;
    # Wall's Beta United had no midweek match
    assert set(names) == {"Striker", "Playmaker"}
    striker = data["players"][0]
    assert striker["web_name"] == "Striker"  # highest risk first
    assert striker["midweek"]["competition"] == "UCL"
    assert striker["midweek"]["minutes"] == 90
    assert striker["risk"] == 1.0
    assert striker["risk_label"] == "Medium"
    assert striker["next_fixture"]["gw"] == 3
    assert striker["next_fixture"]["opp_name"] == "Beta United"
    assert striker["next_fixture"]["home"] is False


def test_rotation_risk_history_delta_null_without_samples(client):
    data = client.get("/api/rotation-risk", params={"season": "2099-2000"}).json()
    striker = data["players"][0]
    # no PL match in the fixture data follows a midweek game -> no history
    assert striker["history"]["sample"] == 0
    assert striker["history"]["delta"] is None
    assert striker["history"]["baseline_minutes"] == 89.0  # (90 + 88 + 89) / 3


def test_rotation_risk_window_excludes_old_matches(client):
    # days=0 is invalid (ge=1); days=1 covers the UCL match (19h before GW3)
    assert client.get("/api/rotation-risk", params={"days": 0}).status_code == 422
    data = client.get("/api/rotation-risk", params={"season": "2099-2000", "days": 1}).json()
    assert len(data["players"]) == 2


def test_cors_origins(client):
    allowed = [
        "https://fpl-core-app.vercel.app",
        "http://localhost:3000",
        # git-integration preview
        "https://fpl-core-app-git-feat-x-vapranavs-projects.vercel.app",
        # CLI preview (our PR pipeline)
        "https://fpl-core-gg8sulu3-vapranavs-projects.vercel.app",
    ]
    for origin in allowed:
        r = client.get("/api/health", headers={"Origin": origin})
        assert r.headers.get("access-control-allow-origin") == origin, origin
    r = client.get("/api/health", headers={"Origin": "https://evil.example.com"})
    assert "access-control-allow-origin" not in r.headers


def test_similar_players(client):
    data = client.get("/api/players/1/similar").json()
    assert data["player"]["web_name"] == "Striker"
    assert data["player"]["now_cost"] == 9.5
    # only Ace qualifies: same position (Forward), £8.5-10.5 window, >=270 min
    assert len(data["similar"]) == 1
    ace = data["similar"][0]
    assert ace["web_name"] == "Ace"
    assert ace["now_cost"] == 9.0
    assert ace["ppm"] == 0.3  # 3 points / £9.0m
    assert ace["points_per_game"] == 1.5
    # v2 components: xGI/90 = 1.3/990*90, corner duty, 1-of-2 GWs started
    assert ace["xgi_per_90"] == 0.12
    assert ace["set_pieces"] == "corners"
    assert ace["starts_share"] == 0.5
    # team 20 faces team 10 (Elo 1900.5) x3; league avg 1825.4 -> negative ease
    assert ace["fixture_ease"] == -0.75
    # 2*0.12 + 1.5 + 0.5*6 - 0.75 + 0.5 + 2*0.5 = 5.49; value = 5.49 / 9
    assert ace["score"] == 5.49
    assert ace["value"] == 0.61
    # penalty taker on the base player is reported for comparison context
    assert data["player"]["web_name"] == "Striker"


def test_similar_players_excludes_other_positions(client):
    # Playmaker (Midfielder) has no other midfielders near £6.0m -> empty
    data = client.get("/api/players/2/similar").json()
    assert data["player"]["web_name"] == "Playmaker"
    assert data["similar"] == []


def test_similar_players_404(client):
    assert client.get("/api/players/999/similar").status_code == 404


def test_admin_open_when_token_unset(client):
    assert client.get("/api/admin/ingestions").status_code == 200


def test_admin_requires_token_when_configured(client, monkeypatch):
    monkeypatch.setattr(settings, "admin_token", "secret")
    assert client.get("/api/admin/ingestions").status_code == 401
    assert (
        client.get("/api/admin/ingestions", headers={"X-Admin-Token": "secret"}).status_code == 200
    )


def test_admin_refresh_schedules(client, monkeypatch):
    called = []
    monkeypatch.setattr("app.routers.refresh", lambda *a, **k: called.append(a))
    r = client.post("/api/admin/refresh")
    assert r.status_code == 202
    assert called, "refresh was not scheduled as a background task"
