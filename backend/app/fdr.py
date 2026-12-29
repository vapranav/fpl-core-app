"""Fixture difficulty ratings, mirroring fantasy.premierleague.com/fixtures/fdr.

FPL rates every fixture 1 (easiest) to 5 (hardest) for each side; /fixtures/
carries both ratings. This regroups them per team, one entry per fixture, so
the frontend can lay out a team x gameweek grid (blank and double gameweeks
included).
"""

from typing import Any


def elo_difficulty(team: float | None, opponent: float | None, home: bool) -> int | None:
    """Bucket the venue-adjusted Elo gap from the selected team's perspective."""
    if team is None or opponent is None:
        return None
    gap = opponent - team + (-60 if home else 60)
    if gap >= 150:
        return 5
    if gap >= 50:
        return 4
    if gap <= -150:
        return 1
    if gap <= -50:
        return 2
    return 3


def build_fdr(
    boot: dict[str, Any], fixtures: list[dict[str, Any]], elos: dict[int, float]
) -> dict[str, Any]:
    teams = {t["id"]: t for t in boot["teams"]}
    rows: dict[int, list[dict[str, Any]]] = {tid: [] for tid in teams}
    for fx in fixtures:
        if fx.get("event") is None:  # postponed, not yet rescheduled
            continue
        for home in (True, False):
            team, opp = (fx["team_h"], fx["team_a"]) if home else (fx["team_a"], fx["team_h"])
            if team not in rows or opp not in teams:
                continue
            rows[team].append(
                {
                    "event": fx["event"],
                    "opponent_id": opp,
                    "opponent_short": teams[opp]["short_name"],
                    "opponent_code": teams[opp]["code"],
                    "is_home": home,
                    "difficulty": fx["team_h_difficulty" if home else "team_a_difficulty"],
                    "elo_difficulty": elo_difficulty(
                        elos.get(teams[team]["code"]), elos.get(teams[opp]["code"]), home
                    ),
                    "kickoff_time": fx.get("kickoff_time"),
                    "finished": bool(fx.get("finished")),
                }
            )
    for fxs in rows.values():
        fxs.sort(key=lambda f: (f["event"], f["kickoff_time"] or ""))

    events = boot["events"]
    upcoming = next(
        (e["id"] for e in events if e.get("is_next")),
        next((e["id"] for e in events if not e.get("finished")), None),
    )
    return {
        "events": [
            {
                "id": e["id"],
                "name": e["name"],
                "deadline_time": e.get("deadline_time"),
                "finished": bool(e.get("finished")),
            }
            for e in events
        ],
        "next_event": upcoming,
        "teams": [
            {
                "id": t["id"],
                "code": t["code"],
                "name": t["name"],
                "short_name": t["short_name"],
                "fixtures": rows[t["id"]],
            }
            for t in sorted(teams.values(), key=lambda t: t["name"])
        ],
    }


def player_fixtures(
    boot: dict[str, Any], fixtures: list[dict[str, Any]], gw: int
) -> dict[int, list[dict[str, Any]]]:
    """element id -> its team's fixtures in gameweek `gw` (empty on a blank,
    two on a double), each with the opponent, home/away and FPL difficulty."""
    teams = {t["id"]: t for t in boot.get("teams", [])}
    by_team: dict[int, list[dict[str, Any]]] = {}
    for fx in sorted(fixtures, key=lambda f: f.get("kickoff_time") or ""):
        if fx.get("event") != gw:
            continue
        for home in (True, False):
            team, opp = (fx["team_h"], fx["team_a"]) if home else (fx["team_a"], fx["team_h"])
            if opp not in teams:
                continue
            by_team.setdefault(team, []).append(
                {
                    "opponent_short": teams[opp]["short_name"],
                    "is_home": home,
                    "difficulty": fx["team_h_difficulty" if home else "team_a_difficulty"],
                    "kickoff_time": fx.get("kickoff_time"),
                }
            )
    return {p["id"]: by_team.get(p["team"], []) for p in boot.get("elements", []) if "team" in p}
