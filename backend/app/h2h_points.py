"""FPL points scored in past meetings of two clubs.

football-data.co.uk (see ``h2h``) has scores but no players, so per-player FPL
points come from elsewhere:

- past seasons (2016-17 on): vaastav/Fantasy-Premier-League's per-season
  ``gws/merged_gw.csv`` (one row per player per fixture) and
  ``players_raw.csv`` (element -> stable player ``code``; team id -> stable
  team ``code``, which is what FPL's bootstrap teams carry too);
- this season: FPL's own ``/event/{gw}/live/``, whose ``explain`` splits every
  player's points by fixture.

Past seasons never change, so each is parsed once into a per-pairing index and
kept in-process. Only rows where the player featured are kept.
"""

import csv
import io
import logging
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx

from .h2h import current_season_start

log = logging.getLogger("fpl.h2h_points")

BASE = "https://raw.githubusercontent.com/vaastav/Fantasy-Premier-League/master/data"
TIMEOUT = 30.0
FIRST_SEASON = 2016  # earliest season with per-fixture points
CHUNK = 4  # seasons fetched in parallel per step

# One player's line in one fixture: (key, name, player code, team code,
# points, minutes, goals, assists). key = player code, or the name when the
# element is missing from players_raw.
Line = tuple[int | str, str, int | None, int | None, int, int, int, int]

# season start -> {frozenset({team code, team code}): [meeting, ...]}
_cache: dict[int, dict[frozenset[int], list[dict[str, Any]]]] = {}
_lock = threading.Lock()


def season_dir(start: int) -> str:
    return f"{start}-{(start + 1) % 100:02d}"


def _int(v: str | None) -> int:
    try:
        return int(float(v)) if v not in (None, "") else 0
    except ValueError:
        return 0


def _text(r: httpx.Response) -> str:
    try:
        return r.content.decode("utf-8-sig")
    except UnicodeDecodeError:
        return r.content.decode("cp1252", errors="replace")


def _clean_name(name: str) -> str:
    """'Aaron_Cresswell_402' -> 'Aaron Cresswell' (older seasons' spelling)."""
    parts = name.replace("_", " ").split()
    if parts and parts[-1].isdigit():
        parts = parts[:-1]
    return " ".join(parts)


def parse_season(merged_gw: str, players_raw: str) -> dict[frozenset[int], list[dict[str, Any]]]:
    """Index one season's per-fixture player points by the pairing of clubs."""
    team_code: dict[int, int] = {}
    players: dict[int, tuple[int, str]] = {}  # element -> (code, web_name)
    for r in csv.DictReader(io.StringIO(players_raw)):
        tid, tcode = _int(r.get("team")), _int(r.get("team_code"))
        if tid and tcode:
            team_code[tid] = tcode
        if r.get("id") and r.get("code"):
            players[_int(r["id"])] = (_int(r["code"]), (r.get("web_name") or "").strip())

    fixtures: dict[int, dict[str, Any]] = {}
    for r in csv.DictReader(io.StringIO(merged_gw)):
        fid = _int(r.get("fixture"))
        if not fid:
            continue
        home = (r.get("was_home") or "").strip().lower() == "true"
        opp = team_code.get(_int(r.get("opponent_team")))
        fx = fixtures.setdefault(
            fid,
            {
                "kickoff_time": (r.get("kickoff_time") or "").strip() or None,
                "home_code": None,
                "away_code": None,
                "home_score": _int(r.get("team_h_score")),
                "away_score": _int(r.get("team_a_score")),
                "lines": [],
            },
        )
        # a home player's opponent is the away side, and vice versa
        fx["away_code" if home else "home_code"] = fx["away_code" if home else "home_code"] or opp
        minutes, points = _int(r.get("minutes")), _int(r.get("total_points"))
        if minutes == 0 and points == 0:
            continue
        element = _int(r.get("element"))
        code, web_name = players.get(element, (None, ""))
        name = web_name or _clean_name(r.get("name") or "")
        fx["lines"].append(
            (
                code or name,
                name,
                code,
                None if opp is None else ("home" if home else "away"),
                points,
                minutes,
                _int(r.get("goals_scored")),
                _int(r.get("assists")),
            )
        )

    index: dict[frozenset[int], list[dict[str, Any]]] = {}
    for fx in fixtures.values():
        h, a = fx["home_code"], fx["away_code"]
        if h is None or a is None:
            continue
        # resolve each line's side ("home"/"away") to a team code
        fx["lines"] = [
            (*ln[:3], None if ln[3] is None else (h if ln[3] == "home" else a), *ln[4:])
            for ln in fx["lines"]
        ]
        index.setdefault(frozenset((h, a)), []).append(fx)
    return index


def _season_index(start: int) -> dict[frozenset[int], list[dict[str, Any]]]:
    with _lock:
        hit = _cache.get(start)
    if hit is not None:
        return hit
    d = season_dir(start)
    gw = httpx.get(f"{BASE}/{d}/gws/merged_gw.csv", timeout=TIMEOUT, follow_redirects=True)
    raw = httpx.get(f"{BASE}/{d}/players_raw.csv", timeout=TIMEOUT, follow_redirects=True)
    if gw.status_code == 404 or raw.status_code == 404:
        index: dict[frozenset[int], list[dict[str, Any]]] = {}
    else:
        gw.raise_for_status()
        raw.raise_for_status()
        index = parse_season(_text(gw), _text(raw))
    with _lock:
        _cache[start] = index
    return index


def current_meetings(
    boot: dict[str, Any],
    fixtures: list[dict[str, Any]],
    team_id: int,
    opp_id: int,
    live: Callable[[int], dict[str, Any] | None],
) -> list[dict[str, Any]]:
    """This season's finished meetings, with points from the FPL live endpoint."""
    teams = {t["id"]: t["code"] for t in boot["teams"]}
    elements = {e["id"]: e for e in boot["elements"]}
    out = []
    for fx in fixtures:
        if {fx.get("team_h"), fx.get("team_a")} != {team_id, opp_id}:
            continue
        if not fx.get("finished") or fx.get("event") is None:
            continue
        data = live(fx["event"]) or {}
        lines: list[Line] = []
        for el in data.get("elements", []):
            for ex in el.get("explain", []):
                if ex.get("fixture") != fx["id"]:
                    continue
                stats = {s["identifier"]: s for s in ex.get("stats", [])}
                points = sum(s.get("points", 0) for s in ex.get("stats", []))
                minutes = stats.get("minutes", {}).get("value", 0)
                if not minutes and not points:
                    continue
                e = elements.get(el["id"], {})
                tcode = teams.get(e.get("team"))
                lines.append(
                    (
                        e.get("code") or el["id"],
                        e.get("web_name", ""),
                        e.get("code"),
                        # a player may have moved since; only claim a side we know
                        tcode if tcode in (teams[team_id], teams[opp_id]) else None,
                        points,
                        minutes,
                        stats.get("goals_scored", {}).get("value", 0),
                        stats.get("assists", {}).get("value", 0),
                    )
                )
        out.append(
            {
                "kickoff_time": fx.get("kickoff_time"),
                "home_code": teams[fx["team_h"]],
                "away_code": teams[fx["team_a"]],
                "home_score": fx.get("team_h_score") or 0,
                "away_score": fx.get("team_a_score") or 0,
                "lines": lines,
            }
        )
    return out


def past_meetings(team_code: int, opp_code: int, needed: int) -> list[dict[str, Any]]:
    """Up to `needed` Premier League meetings from earlier seasons, newest first.
    Raises httpx errors if the archive is unreachable."""
    current = current_season_start()
    seasons = list(range(current - 1, FIRST_SEASON - 1, -1))
    pair = frozenset((team_code, opp_code))
    found: list[dict[str, Any]] = []
    if needed <= 0:
        return found
    with ThreadPoolExecutor(max_workers=CHUNK) as pool:
        for i in range(0, len(seasons), CHUNK):
            chunk = seasons[i : i + CHUNK]
            for start, index in zip(chunk, pool.map(_season_index, chunk), strict=True):
                found.extend({**m, "season": season_dir(start)} for m in index.get(pair, []))
            if len(found) >= needed:
                break
    found.sort(key=lambda m: m["kickoff_time"] or "", reverse=True)
    return found[:needed]


def top_scorers(meetings: list[dict[str, Any]], limit: int = 10) -> list[dict[str, Any]]:
    """Total FPL points per player across the meetings, best first."""
    agg: dict[int | str, dict[str, Any]] = {}
    for m in meetings:  # newest first, so the first sighting is the latest name/side
        for key, name, code, tcode, points, minutes, goals, assists in m["lines"]:
            p = agg.setdefault(
                key,
                {
                    "name": name,
                    "player_code": code,
                    "team_code": tcode,
                    "points": 0,
                    "appearances": 0,
                    "minutes": 0,
                    "goals": 0,
                    "assists": 0,
                },
            )
            if p["team_code"] is None:  # e.g. this season's side unknown after a move
                p["team_code"] = tcode
            p["points"] += points
            p["appearances"] += 1 if minutes > 0 else 0
            p["minutes"] += minutes
            p["goals"] += goals
            p["assists"] += assists
    ranked = sorted(agg.values(), key=lambda p: (-p["points"], -p["goals"], p["minutes"]))
    return ranked[:limit]


def clear_cache() -> None:
    with _lock:
        _cache.clear()
