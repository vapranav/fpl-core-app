"""Squad-based "striking distance": next gameweek's expected points swing
between a manager and each league rival, from the squads they hold.

Players both managers field with the same multiplier cancel out, so only the
squad differences can move the gap. Per player, the *net multiplier* is
(their multiplier − mine): captain 2, starter 1, bench 0. Then, with each
player's expected points (FPL's ep_next) and per-gameweek spread,

    μ  = Σ net · ep            (rival's expected edge next gameweek)
    σ² = Σ net² · sd²  + UNMODELLED_SD²

The extra term stands in for what squads can't see: transfers before the
deadline, auto-subs, vice-captaincy, chips. Chips are unknown until the
deadline, so the projection uses plain multipliers.

Picks for the next gameweek are private until its deadline, so each manager's
latest picks stand in for them; a Free Hit squad reverts, so for a manager
who just played one the gameweek before is used instead.
"""

import math
from collections.abc import Iterable, Mapping
from typing import Any

#: σ for transfers, auto-subs, vice-captaincy and chips (points per gameweek)
UNMODELLED_SD = 4.0
#: per-player gameweek points spread when we have too little data: grows with
#: the player's expected score (haulers swing more than bench fodder)
FALLBACK_SD_BASE = 1.5
FALLBACK_SD_PER_EP = 0.5
#: gameweeks of data needed before a player's own spread is trusted
MIN_PLAYER_GWS = 4
#: how many of the biggest swing players to list per rival
TOP_SWING = 4


def multipliers(picks: Iterable[Mapping[str, Any]]) -> dict[int, int]:
    """element -> projected multiplier: captain 2, starter 1, bench 0."""
    out = {}
    for p in picks:
        if p["position"] > 11:
            out[p["element"]] = 0
        else:
            out[p["element"]] = 2 if p.get("is_captain") else 1
    return out


def player_sd(points: Mapping[int, list[float]]) -> dict[int, float]:
    """element -> sample std dev of their gameweek points, for players with
    enough history (others fall back to `fallback_sd`)."""
    out = {}
    for el, pts in points.items():
        if len(pts) < MIN_PLAYER_GWS:
            continue
        mean = sum(pts) / len(pts)
        var = sum((x - mean) ** 2 for x in pts) / (len(pts) - 1)
        out[el] = max(1.0, math.sqrt(var))
    return out


def fallback_sd(ep: float) -> float:
    return FALLBACK_SD_BASE + FALLBACK_SD_PER_EP * max(0.0, ep)


def project_swing(
    my_picks: Iterable[Mapping[str, Any]],
    their_picks: Iterable[Mapping[str, Any]],
    ep: Mapping[int, float],
    sd: Mapping[int, float],
    names: Mapping[int, str],
) -> dict[str, Any]:
    """Expected edge (μ) and spread (σ) of the rival's next-gameweek points
    over mine, plus the players driving it (largest |net · ep| first)."""
    mine = multipliers(my_picks)
    theirs = multipliers(their_picks)
    mu = 0.0
    var = UNMODELLED_SD**2
    swing = []
    for el in mine.keys() | theirs.keys():
        net = theirs.get(el, 0) - mine.get(el, 0)
        if net == 0:
            continue
        e = ep.get(el, 0.0)
        s = sd.get(el) or fallback_sd(e)
        mu += net * e
        var += net**2 * s**2
        swing.append(
            {
                "element": el,
                "web_name": names.get(el) or f"#{el}",
                "net_multiplier": net,
                "ep": round(e, 1),
                "contribution": round(net * e, 1),
            }
        )
    swing.sort(key=lambda s: (-abs(s["contribution"]), s["element"]))
    return {
        "mu": round(mu, 2),
        "sigma": round(math.sqrt(var), 2),
        "swing": swing[:TOP_SWING],
    }


def next_gameweek(boot: Mapping[str, Any]) -> int | None:
    return next((e["id"] for e in boot.get("events", []) if e.get("is_next")), None)


def expected_points(boot: Mapping[str, Any]) -> dict[int, float]:
    """element -> FPL's expected points for the next gameweek (0 if unknown)."""
    out = {}
    for p in boot.get("elements", []):
        try:
            out[p["id"]] = float(p.get("ep_next") or 0)
        except (TypeError, ValueError):
            out[p["id"]] = 0.0
    return out
