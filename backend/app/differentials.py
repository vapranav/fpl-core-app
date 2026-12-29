"""Rank live FPL players and historical snapshots with the same scoring formula."""

from collections.abc import Iterable
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Fixture, Player, PlayerStats, Team
from .schemas import player_photo_url


def live_players(boot: dict) -> list[dict]:
    teams = {t["id"]: t for t in boot["teams"]}
    positions = {t["id"]: t["singular_name"] for t in boot["element_types"]}
    return [
        {
            **p,
            "team_code": teams[p["team"]]["code"],
            "team_name": teams[p["team"]]["name"],
            "position": positions[p["element_type"]],
            # FPL tracks disciplinary cutoffs and games in hand. A season
            # yellow-card count alone can't tell us whether the next is a ban.
            "suspension_risk": any(
                risk.get("property") == "suspension_risk" for risk in p.get("scout_risks") or []
            ),
        }
        for p in boot["elements"]
        if p.get("status") != "u" and not p.get("removed")
    ]


def live_fixtures(boot: dict, fixtures: list[dict]) -> dict[int, list[dict]]:
    teams = {t["id"]: t for t in boot["teams"]}
    runs: dict[int, list[dict]] = {}
    now = datetime.now(UTC)
    for f in sorted(fixtures, key=lambda f: f.get("kickoff_time") or ""):
        # A cached fixture can pass kickoff before FPL's started flag refreshes.
        if f.get("finished") or f.get("started") or not f.get("event") or not f.get("kickoff_time"):
            continue
        if datetime.fromisoformat(f["kickoff_time"]) <= now:
            continue
        home, away = teams[f["team_h"]], teams[f["team_a"]]
        for team, opp in ((home, away), (away, home)):
            runs.setdefault(team["code"], []).append(
                {
                    "gw": f["event"],
                    "home": team is home,
                    "opp_code": opp["code"],
                    "opp_name": opp["name"],
                }
            )
    return runs


def snapshot_players(db: Session, season: str, gw: int) -> list[dict]:
    rows = db.execute(
        select(
            Player.player_id.label("id"),
            Player.player_code.label("code"),
            Player.web_name,
            Player.position,
            Player.team_code,
            Team.name.label("team_name"),
            PlayerStats.selected_by_percent,
            PlayerStats.minutes,
            PlayerStats.form,
            PlayerStats.points_per_game,
            PlayerStats.expected_goals,
            PlayerStats.expected_assists,
            PlayerStats.status,
            PlayerStats.news,
        )
        .join(
            PlayerStats,
            (PlayerStats.season == Player.season)
            & (PlayerStats.id == Player.player_id)
            & (PlayerStats.gw == gw),
        )
        .outerjoin(Team, (Team.season == Player.season) & (Team.code == Player.team_code))
        .where(Player.season == season)
    )
    return [dict(r) for r in rows.mappings()]


def snapshot_fixtures(
    db: Session, season: str, fixtures: dict[int, list[Fixture]]
) -> dict[int, list[dict]]:
    names = dict(db.execute(select(Team.code, Team.name).where(Team.season == season)).all())
    runs: dict[int, list[dict]] = {}
    for code, matches in fixtures.items():
        for f in matches[:3]:
            home = f.home_team == code
            opp = f.away_team if home else f.home_team
            runs.setdefault(code, []).append(
                {
                    "gw": f.gameweek,
                    "home": home,
                    "opp_code": int(opp) if opp is not None else None,
                    "opp_name": names.get(opp),
                    "opp_elo": f.away_team_elo if home else f.home_team_elo,
                }
            )
    return runs


def rank_players(
    players: Iterable[dict],
    fixtures: dict[int, list[dict]],
    elos: dict[int, float],
    max_ownership: float,
    position: str | None,
    limit: int,
) -> dict:
    avg_elo = sum(elos.values()) / len(elos) if elos else 1800.0
    rows = []
    for p in players:
        minutes = p.get("minutes") or 0
        if minutes < 270 or (position and p["position"] != position):
            continue
        if p.get("selected_by_percent") in (None, ""):
            continue
        ownership = float(p["selected_by_percent"])
        if ownership > max_ownership:
            continue

        nxt = [
            {**f, "opp_elo": f.get("opp_elo") or elos.get(f["opp_code"])}
            for f in fixtures.get(p["team_code"], [])[:3]
        ]
        opp_elos = [n["opp_elo"] for n in nxt if n["opp_elo"] is not None]
        ease = (avg_elo - sum(opp_elos) / len(opp_elos)) / 100 if opp_elos else 0.0
        # FPL's published rate can differ from recomputing it from rounded totals.
        rate = p.get("expected_goal_involvements_per_90")
        if rate is not None:
            xgi90 = float(rate)
        else:
            xgi = float(p.get("expected_goals") or 0) + float(p.get("expected_assists") or 0)
            xgi90 = xgi * 90 / minutes
        form = float(p["form"]) if p.get("form") is not None else None
        ppg = float(p["points_per_game"]) if p.get("points_per_game") is not None else None
        score = (form or 0) + 2 * xgi90 + (ppg or 0) + ease
        rows.append(
            {
                "player_id": p["id"],
                "web_name": p["web_name"],
                "team_code": p["team_code"],
                "team_name": p["team_name"],
                "position": p["position"],
                "photo_url": player_photo_url(p.get("code")),
                "ownership": ownership,
                "form": form,
                "points_per_game": ppg,
                "xgi_per_90": round(xgi90, 2),
                "fixture_ease": round(ease, 2),
                "score": round(score, 2),
                "next_fixtures": nxt,
                "status": p.get("status"),
                "news": p.get("news") or "",
                "suspension_risk": p.get("suspension_risk"),
            }
        )

    rows.sort(key=lambda r: r["score"], reverse=True)
    return {
        "max_ownership": max_ownership,
        "league_avg_elo": round(avg_elo, 1),
        "total": len(rows),
        "differentials": rows[:limit],
    }
