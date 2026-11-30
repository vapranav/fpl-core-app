"""Tests for saving a lineup (POST /api/manager/{id}/my-team); FPL is mocked."""

from unittest import mock

import httpx
import pytest
from fastapi.testclient import TestClient

from app import fpl_client
from app.fpl_client import FplAuthError, FplRejected
from app.main import app

GOOD = "good-token"
ENTRY = 123456

# 2 GKP (1-2), 5 DEF (3-7), 5 MID (8-12), 3 FWD (13-15)
TYPES = {i: 1 if i <= 2 else 2 if i <= 7 else 3 if i <= 12 else 4 for i in range(1, 16)}
BOOT = {"elements": [{"id": i, "element_type": t} for i, t in TYPES.items()]}


def lineup(xi: list[int], bench: list[int], captain: int, vice: int) -> list[dict]:
    return [
        {
            "element": e,
            "position": i + 1,
            "is_captain": e == captain,
            "is_vice_captain": e == vice,
        }
        for i, e in enumerate(xi + bench)
    ]


# 1 GKP, 4 DEF, 4 MID, 2 FWD; bench: GKP, DEF, MID, FWD
START = lineup([1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14], [2, 7, 12, 15], captain=13, vice=8)


def current(chips=None):
    return {"picks": [dict(p, multiplier=1) for p in START], "chips": chips or []}


@pytest.fixture
def fpl():
    state = {"team": current(), "saved": []}

    def get_my_team(entry_id, token):
        if token != GOOD:
            raise FplAuthError(401)
        return state["team"] if entry_id == ENTRY else None

    def save(entry_id, token, picks, chip):
        state["saved"].append((picks, chip))
        state["team"] = {**state["team"], "picks": picks}
        return {}

    with (
        mock.patch("app.routers.get_my_team", side_effect=get_my_team),
        mock.patch("app.routers.save_my_team", side_effect=save) as save_mock,
        mock.patch("app.routers.get_bootstrap", return_value=(None, BOOT)),
        # player details come from our DB; not what's under test here
        mock.patch("app.routers._squad_players", return_value={}),
    ):
        state["mock"] = save_mock
        yield TestClient(app), state


def post(c, picks, token=GOOD, entry=ENTRY):
    return c.post(
        f"/api/manager/{entry}/my-team", json={"picks": picks}, headers={"X-FPL-Token": token}
    )


def test_saves_valid_lineup_and_returns_fresh_view(fpl):
    c, state = fpl
    # 3-5-2: bench DEF 6, bring on MID 12; captain the midfielder 8
    new = lineup([1, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14], [2, 6, 7, 15], captain=8, vice=13)
    r = post(c, new)
    assert r.status_code == 200, r.text
    picks, chip = state["saved"][0]
    assert chip is None
    assert [p["element"] for p in picks] == [1, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14, 2, 6, 7, 15]
    assert set(picks[0]) == {"element", "position", "is_captain", "is_vice_captain"}
    body = r.json()
    assert [p["element"] for p in body["picks"]][:3] == [1, 3, 4]
    assert next(p for p in body["picks"] if p["is_captain"])["element"] == 8


def test_keeps_a_pending_bench_boost(fpl):
    c, state = fpl
    state["team"] = current(
        [{"name": "bboost", "is_pending": True}, {"name": "wildcard", "is_pending": True}]
    )
    assert post(c, START).status_code == 200
    assert state["saved"][0][1] == "bboost"


@pytest.mark.parametrize(
    "picks, message",
    [
        # two keepers in the XI
        (
            lineup([1, 2, 4, 5, 6, 8, 9, 10, 11, 13, 14], [3, 7, 12, 15], 13, 8),
            "exactly 1 goalkeeper",
        ),
        # only 2 defenders
        (
            lineup([1, 3, 4, 8, 9, 10, 11, 12, 13, 14, 15], [2, 5, 6, 7], 13, 8),
            "3-5 defenders",
        ),
        # captain on the bench
        (lineup([1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14], [2, 7, 12, 15], 15, 8), "starting XI"),
        # same captain and vice
        (lineup([1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14], [2, 7, 12, 15], 8, 8), "different players"),
        # an outfield player in the sub-keeper slot
        (
            lineup([1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14], [7, 2, 12, 15], 13, 8),
            "substitute goalkeeper",
        ),
    ],
)
def test_rejects_invalid_lineups_before_calling_fpl(fpl, picks, message):
    c, state = fpl
    r = post(c, picks)
    assert r.status_code == 422
    assert message in r.json()["detail"]
    assert state["saved"] == []


def test_rejects_players_not_in_the_squad(fpl):
    c, state = fpl
    picks = [dict(p) for p in START]
    picks[5]["element"] = 99
    r = post(c, picks)
    assert r.status_code == 422 and "current 15" in r.json()["detail"]


def test_rejects_wrong_size(fpl):
    c, _ = fpl
    assert post(c, START[:14]).status_code == 422


def test_bad_token_and_unknown_entry(fpl):
    c, state = fpl
    assert post(c, START, token="expired").status_code == 401
    assert post(c, START, entry=1).status_code == 404
    assert c.post(f"/api/manager/{ENTRY}/my-team", json={"picks": START}).status_code == 401
    assert state["saved"] == []


def test_fpl_rejection_is_a_400_with_its_message(fpl):
    c, state = fpl
    state["mock"].side_effect = FplRejected("The deadline has passed")
    r = post(c, START)
    assert r.status_code == 400
    assert "deadline has passed" in r.json()["detail"]


def test_client_posts_payload_with_token():
    seen = {}

    def fake_post(url, headers=None, json=None, timeout=None):
        seen.update(url=url, headers=headers, json=json)
        return httpx.Response(200, json={"picks": []}, request=httpx.Request("POST", url))

    with mock.patch("app.fpl_client.httpx.post", side_effect=fake_post):
        fpl_client.save_my_team(7, "abc", [{"element": 1}], None)
    assert seen["url"].endswith("/my-team/7/")
    assert seen["headers"] == {"X-Api-Authorization": "Bearer abc"}
    assert seen["json"] == {"chip": None, "picks": [{"element": 1}]}


def test_client_maps_rejection_and_auth():
    req = httpx.Request("POST", "https://x")
    bad = httpx.Response(400, json={"picks": ["Invalid formation"]}, request=req)
    with mock.patch("app.fpl_client.httpx.post", return_value=bad):
        with pytest.raises(FplRejected, match="Invalid formation"):
            fpl_client.save_my_team(1, "t", [], None)
    with mock.patch("app.fpl_client.httpx.post", return_value=httpx.Response(403, request=req)):
        with pytest.raises(FplAuthError):
            fpl_client.save_my_team(1, "t", [], None)
