"""Explorer endpoint: whitelisted self-service queries."""

from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app import etl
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
    return TestClient(app, raise_server_exceptions=True)


def post(client, body):
    return client.post("/api/explore", json=body)


def test_raw_rows_with_filter(client):
    r = post(
        client,
        {
            "dataset": "players_current",
            "fields": ["web_name", "total_points", "position"],
            "filters": [{"field": "position", "op": "eq", "value": "Forward"}],
        },
    )
    assert r.status_code == 200
    rows = r.json()["rows"]
    names = {row["web_name"] for row in rows}
    assert names == {"Striker", "Ace"}
    assert all(set(row) == {"web_name", "total_points", "position"} for row in rows)


def test_numeric_filter_and_order(client):
    r = post(
        client,
        {
            "dataset": "players_current",
            "fields": ["web_name", "total_points"],
            "filters": [{"field": "total_points", "op": "gt", "value": 3}],
            "order_by": "total_points",
            "order": "asc",
        },
    )
    pts = [row["total_points"] for row in r.json()["rows"]]
    assert pts == sorted(pts)
    assert all(p > 3 for p in pts)


def test_in_filter(client):
    r = post(
        client,
        {
            "dataset": "players_current",
            "fields": ["web_name", "team_name"],
            "filters": [{"field": "team_name", "op": "in", "value": ["Alpha FC"]}],
        },
    )
    assert {row["web_name"] for row in r.json()["rows"]} == {"Striker", "Playmaker"}


def test_group_by_aggregation(client):
    r = post(
        client,
        {
            "dataset": "players_current",
            "group_by": "position",
            "aggregations": {"total_points": "sum", "now_cost": "avg", "web_name": "count"},
            "order_by": "total_points",
        },
    )
    assert r.status_code == 200
    rows = r.json()["rows"]
    fwd = next(row for row in rows if row["position"] == "Forward")
    assert fwd["sum_total_points"] == 99 + 3
    assert fwd["count_web_name"] == 2
    assert fwd["avg_now_cost"] == pytest.approx((9.5 + 9.0) / 2)


def test_gameweeks_dataset(client):
    r = post(
        client,
        {
            "dataset": "player_gameweeks",
            "fields": ["web_name", "gw", "event_points"],
            "filters": [
                {"field": "web_name", "op": "eq", "value": "Striker"},
                {"field": "gw", "op": "eq", "value": 2},
            ],
        },
    )
    rows = r.json()["rows"]
    assert len(rows) == 1
    assert rows[0]["event_points"] == 6


def test_matches_dataset(client):
    r = post(
        client,
        {
            "dataset": "matches",
            "fields": ["match_id", "home_expected_goals_xg", "gameweek"],
            "filters": [{"field": "finished", "op": "eq", "value": True}],
        },
    )
    rows = r.json()["rows"]
    assert len(rows) == 4  # GW1, GW2, UCL + legacy match? no - current season only


def test_unknown_field_422(client):
    r = post(
        client,
        {
            "dataset": "players_current",
            "filters": [{"field": "hacked", "op": "eq", "value": "x"}],
        },
    )
    assert r.status_code == 422


def test_injection_is_just_an_unknown_field(client):
    r = post(
        client,
        {
            "dataset": "players_current",
            "fields": ["web_name; DROP TABLE players--"],
        },
    )
    assert r.status_code == 422
    # and nothing broke
    assert client.get("/api/players?limit=1").status_code == 200


def test_limit_cap(client):
    r = post(client, {"dataset": "players_current", "limit": 99999})
    assert r.status_code == 422
    r = post(client, {"dataset": "players_current", "limit": 2})
    assert len(r.json()["rows"]) == 2
