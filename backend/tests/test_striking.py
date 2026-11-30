"""Squad-based striking distance: the projection maths (endpoint: test_leagues)."""

import math

import pytest

from app import striking
from app.striking import multipliers, player_sd, project_swing


def _p(element, position, captain=False):
    return {"element": element, "position": position, "is_captain": captain}


def test_multipliers_captain_starter_bench():
    picks = [_p(1, 1, captain=True), _p(2, 11), _p(3, 12)]
    assert multipliers(picks) == {1: 2, 2: 1, 3: 0}


def test_identical_squads_only_leave_unmodelled_spread():
    squad = [_p(1, 1, captain=True), _p(2, 2)]
    out = project_swing(squad, squad, {1: 6.0, 2: 3.0}, {}, {})
    assert out == {"mu": 0.0, "sigma": striking.UNMODELLED_SD, "swing": []}


def test_differentials_drive_mu_and_sigma():
    mine = [_p(1, 1, captain=True), _p(2, 2)]
    theirs = [_p(1, 1), _p(3, 2, captain=True)]  # same player, different captain
    ep = {1: 6.0, 2: 3.0, 3: 4.0}
    sd = {1: 5.0, 2: 2.0, 3: 3.0}
    out = project_swing(mine, theirs, ep, sd, {1: "Striker", 3: "Mid"})
    # net: 1 → 1−2 = −1, 2 → 0−1 = −1, 3 → 2−0 = +2
    assert out["mu"] == pytest.approx(-6 - 3 + 8)
    assert out["sigma"] == pytest.approx(math.sqrt(16 + 25 + 4 + 4 * 9), abs=0.01)
    assert [(s["element"], s["net_multiplier"], s["contribution"]) for s in out["swing"]] == [
        (3, 2, 8.0),
        (1, -1, -6.0),
        (2, -1, -3.0),
    ]
    assert out["swing"][2]["web_name"] == "#2"  # no name known


def test_player_sd_needs_enough_gameweeks_else_fallback_used():
    sd = player_sd({1: [2, 2, 2, 14], 2: [5, 5]})
    assert sd[1] == pytest.approx(6.0) and 2 not in sd
    out = project_swing([], [_p(2, 1)], {2: 4.0}, sd, {})
    assert out["sigma"] == pytest.approx(
        math.hypot(striking.UNMODELLED_SD, 1.5 + 0.5 * 4), abs=0.01
    )
