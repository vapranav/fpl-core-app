"""API routers."""

import json
import logging
import re
import time
from pathlib import Path

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import asc, case, desc, func, select
from sqlalchemy.orm import Session

from . import h2h, h2h_points
from .awards import Member, build_awards, build_facts, with_changes
from .compare import build_player
from .config import settings
from .db import get_db
from .etl import refresh
from .expected_snapshot import review_gameweek, season_of, snapshot_events
from .fdr import build_fdr, player_fixtures
from .fpl_client import (
    FplAuthError,
    FplRejected,
    get_bootstrap,
    get_element_summary,
    get_entry,
    get_entry_history,
    get_event_live,
    get_fixtures,
    get_league_standings,
    get_me,
    get_my_team,
    get_picks,
    get_price_change_history,
    get_transfers,
    save_my_team,
)
from .leagues import (
    DEFAULT_HISTORY_MEMBERS,
    MAX_MEMBERS,
    build_league_swings,
    build_overlap,
    chips_used,
    fan_out,
    member_series,
)
from .models import (
    Fixture,
    Gameweek,
    IngestionRun,
    Match,
    Momentum,
    Player,
    PlayerGameweekStats,
    PlayerMatchStats,
    PlayerStats,
    PlayerTeamHistory,
    Shot,
    Team,
    XgByMinute,
)
from .prices import build_price_changes
from .schemas import player_photo_url, team_badge_url
from .striking import expected_points, next_gameweek, player_sd, project_swing
from .transfers import build_suggestions

api = APIRouter(prefix="/api")

# only dataset files we generate: <dataset>_<season>.parquet
EXPLORE_FILE_RE = re.compile(
    r"^(players_current|player_gameweeks|player_matches|matches|fixtures)_[0-9]{4}-[0-9]{4}\.parquet$"
)


def _require_admin(x_admin_token: str | None = Header(None)):
    if settings.admin_token and x_admin_token != settings.admin_token:
        raise HTTPException(401, "invalid or missing X-Admin-Token")


admin = APIRouter(prefix="/api/admin", dependencies=[Depends(_require_admin)])


def _row(obj) -> dict:
    return {c.name: getattr(obj, c.name) for c in obj.__table__.columns}


def _latest_season(db: Session) -> str:
    s = db.scalar(select(func.max(Player.season)))
    if s is None:
        raise HTTPException(503, "database is empty - ingestion has not run yet")
    return s


def _season(db: Session, season: str | None) -> str:
    return season or _latest_season(db)


def _latest_gw(db: Session, season: str) -> int:
    """Highest GW present in the cumulative playerstats snapshots."""
    return db.scalar(select(func.max(PlayerStats.gw)).where(PlayerStats.season == season)) or 0


# ---------------------------------------------------------------------------
# Reference data
# ---------------------------------------------------------------------------


@api.get("/health")
def health(db: Session = Depends(get_db)):
    last = db.scalar(
        select(IngestionRun.finished_at)
        .where(IngestionRun.status == "success")
        .order_by(IngestionRun.id.desc())
        .limit(1)
    )
    return {"status": "ok", "last_refresh": last}


@api.get("/explore/files")
def explore_manifest():
    """Manifest of exported Parquet datasets for the in-browser DuckDB explorer."""
    manifest_path = Path(settings.explore_data_dir) / "manifest.json"
    if not manifest_path.exists():
        return {"generated_at": None, "files": []}
    return json.loads(manifest_path.read_text())


@api.get("/explore/files/{name}")
def explore_file(name: str):
    """Serve one exported Parquet file. Name is strictly pattern-checked."""
    if not EXPLORE_FILE_RE.match(name):
        raise HTTPException(404, "unknown dataset file")
    path = Path(settings.explore_data_dir) / name
    if not path.is_file():
        raise HTTPException(404, "file not generated yet — run a refresh first")
    return FileResponse(path, media_type="application/vnd.apache.parquet.file")


@api.get("/seasons")
def seasons(db: Session = Depends(get_db)):
    rows = db.scalars(select(Player.season).distinct().order_by(Player.season)).all()
    return {"seasons": rows}


@api.get("/teams")
def teams(season: str | None = None, db: Session = Depends(get_db)):
    season = _season(db, season)
    rows = db.scalars(select(Team).where(Team.season == season).order_by(Team.name)).all()
    return {
        "season": season,
        "teams": [{**_row(t), "badge_url": team_badge_url(t.code)} for t in rows],
    }


@api.get("/gameweeks")
def gameweeks(season: str | None = None, db: Session = Depends(get_db)):
    season = _season(db, season)
    rows = db.scalars(select(Gameweek).where(Gameweek.season == season).order_by(Gameweek.id)).all()
    return {"season": season, "gameweeks": [_row(g) for g in rows]}


# ---------------------------------------------------------------------------
# Players
# ---------------------------------------------------------------------------

_SORTABLE = {
    "total_points",
    "event_points",
    "form",
    "now_cost",
    "selected_by_percent",
    "expected_goals",
    "expected_assists",
    "goals_scored",
    "assists",
    "defensive_contribution",
    "points_per_game",
    "ict_index",
    "minutes",
}

# Per-90 rates, computed from season totals so all three share one formula.
_PER_90_OF = {
    "expected_goals_per_90": "expected_goals",
    "expected_assists_per_90": "expected_assists",
    "ict_index_per_90": "ict_index",
}
# Below this, per-90 rates are mostly noise (one lucky cameo tops the table),
# so a per-90 sort ranks these players after everyone else.
PER_90_MIN_MINUTES = 270


def _per_90(total: str):
    return getattr(PlayerStats, total) * 90.0 / func.nullif(PlayerStats.minutes, 0)


@api.get("/players")
def players(
    season: str | None = None,
    team_code: int | None = None,
    position: str | None = Query(None, pattern="^(Goalkeeper|Defender|Midfielder|Forward)$"),
    search: str | None = None,
    sort: str = Query("total_points"),
    order: str = Query("desc", pattern="^(asc|desc)$"),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
):
    season = _season(db, season)
    gw = _latest_gw(db, season)
    q = (
        select(Player, PlayerStats, Team.name.label("team_name"))
        .join(
            PlayerStats,
            (PlayerStats.season == Player.season)
            & (PlayerStats.id == Player.player_id)
            & (PlayerStats.gw == gw),
        )
        .join(Team, (Team.season == Player.season) & (Team.code == Player.team_code))
        .where(Player.season == season)
    )
    if team_code is not None:
        q = q.where(Player.team_code == team_code)
    if position:
        q = q.where(Player.position == position)
    if search:
        q = q.where(Player.web_name.ilike(f"%{search}%"))

    direction = asc if order == "asc" else desc
    if sort in _PER_90_OF:
        enough = case((PlayerStats.minutes >= PER_90_MIN_MINUTES, 0), else_=1)
        q = q.order_by(enough, direction(_per_90(_PER_90_OF[sort])).nulls_last())
    elif sort in _SORTABLE:
        q = q.order_by(direction(getattr(PlayerStats, sort)).nulls_last())
    else:
        valid = sorted(_SORTABLE | _PER_90_OF.keys())
        raise HTTPException(400, f"sort must be one of {valid}")

    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.execute(q.limit(limit).offset(offset)).all()
    return {
        "season": season,
        "total": total,
        "limit": limit,
        "offset": offset,
        "players": [
            {
                **_row(p),
                "photo_url": player_photo_url(p.player_code),
                "team_name": team_name,
                "stats": {**_row(st), **_per_90_stats(st)},
            }
            for p, st, team_name in rows
        ],
    }


def _per_90_stats(st) -> dict[str, float | None]:
    mins = st.minutes
    out: dict[str, float | None] = {}
    for key, total in _PER_90_OF.items():
        v = getattr(st, total)
        out[key] = None if v is None or not mins else round(v * 90 / mins, 2)
    return out


@api.get("/players/{player_id}")
def player_detail(player_id: int, season: str | None = None, db: Session = Depends(get_db)):
    season = _season(db, season)
    p = db.get(Player, (season, player_id))
    if p is None:
        raise HTTPException(404, "player not found")
    stats = db.get(PlayerStats, (season, player_id, _latest_gw(db, season)))
    history = db.scalars(
        select(PlayerTeamHistory)
        .where(PlayerTeamHistory.season == season, PlayerTeamHistory.player_id == player_id)
        .order_by(PlayerTeamHistory.gw)
    ).all()
    return {
        **_row(p),
        "photo_url": player_photo_url(p.player_code),
        "season_stats": _row(stats) if stats else None,
        "team_history": [_row(h) for h in history],
    }


@api.get("/players/{player_id}/gameweeks")
def player_gameweeks(player_id: int, season: str | None = None, db: Session = Depends(get_db)):
    season = _season(db, season)
    rows = db.scalars(
        select(PlayerGameweekStats)
        .where(PlayerGameweekStats.season == season, PlayerGameweekStats.id == player_id)
        .order_by(PlayerGameweekStats.gw)
    ).all()
    return {"season": season, "player_id": player_id, "gameweeks": [_row(r) for r in rows]}


@api.get("/players/{player_id}/matches")
def player_matches(
    player_id: int, season: str | None = None, gw: int | None = None, db: Session = Depends(get_db)
):
    season = _season(db, season)
    q = (
        select(PlayerMatchStats, Match)
        .join(
            Match,
            (Match.season == PlayerMatchStats.season)
            & (Match.match_id == PlayerMatchStats.match_id),
        )
        .where(PlayerMatchStats.season == season, PlayerMatchStats.player_id == player_id)
        .order_by(PlayerMatchStats.gw)
    )
    if gw is not None:
        q = q.where(PlayerMatchStats.gw == gw)
    rows = db.execute(q).all()
    return {
        "season": season,
        "player_id": player_id,
        "matches": [{**_row(pms), "match": _row(m)} for pms, m in rows],
    }


# ---------------------------------------------------------------------------
# Search
# ---------------------------------------------------------------------------


@api.get("/search/players")
def search_players(
    q: str = Query(""),
    season: str | None = None,
    limit: int = Query(8, ge=1, le=20),
    db: Session = Depends(get_db),
):
    """Lightweight typeahead suggestions. Slim rows only; <2 chars -> empty."""
    q = q.strip()
    if len(q) < 2:
        return {"results": []}
    season = _season(db, season)
    gw = _latest_gw(db, season)
    pattern = f"%{q}%"
    rows = db.execute(
        select(Player, PlayerStats.total_points, Team.name.label("team_name"))
        .join(
            PlayerStats,
            (PlayerStats.season == Player.season)
            & (PlayerStats.id == Player.player_id)
            & (PlayerStats.gw == gw),
        )
        .join(Team, (Team.season == Player.season) & (Team.code == Player.team_code))
        .where(
            Player.season == season,
            Player.web_name.ilike(pattern)
            | Player.first_name.ilike(pattern)
            | Player.second_name.ilike(pattern),
        )
        .order_by(desc(PlayerStats.total_points).nulls_last())
        .limit(limit)
    ).all()
    return {
        "results": [
            {
                "player_id": p.player_id,
                "web_name": p.web_name,
                "team_code": p.team_code,
                "team_name": team_name,
                "position": p.position,
                "photo_url": player_photo_url(p.player_code),
                "total_points": pts,
            }
            for p, pts, team_name in rows
        ]
    }


# ---------------------------------------------------------------------------
# Rotation risk
# ---------------------------------------------------------------------------

_COMPETITIONS = {
    "prem": "PL",
    "champions-league": "UCL",
    "europa-league": "UEL",
    "conference-league": "UECL",
    "fa-cup": "FA Cup",
    "league-cup": "EFL Cup",
    "efl-cup": "EFL Cup",
    "community-shield": "Shield",
    "uefa-super-cup": "Super Cup",
    "pre-season": "Friendly",
}


def _competition_of(match_id: str) -> str:
    slug = match_id.split("-", 2)[-1] if "-" in match_id else match_id
    for key, label in _COMPETITIONS.items():
        if slug.startswith(key):
            return label
    return "Cup"


@api.get("/rotation-risk")
def rotation_risk(
    season: str | None = None,
    days: int = Query(3, ge=1, le=7),
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
):
    """Players whose club played a non-league match within `days` before their
    next PL fixture — with their historical minutes drop in that situation.

    risk = midweek minutes / 90 + max(0, -minutes delta) / 45.
    """
    from datetime import timedelta

    season = _season(db, season)
    gw = _latest_gw(db, season)
    window = timedelta(days=days)

    # next PL fixture per team
    next_by_team: dict[int, Fixture] = {}
    for f in db.scalars(
        select(Fixture)
        .where(
            Fixture.season == season,
            Fixture.finished == False,  # noqa: E712
            Fixture.match_id.like("%prem%"),
        )
        .order_by(Fixture.kickoff_time)
    ).all():
        for code in (f.home_team, f.away_team):
            if code is not None:
                next_by_team.setdefault(int(code), f)

    # finished non-league matches per team (midweek candidates)
    midweek_by_team: dict[int, list[Match]] = {}
    for m in db.scalars(
        select(Match).where(Match.season == season, Match.finished == True)  # noqa: E712
    ).all():
        if "prem" in m.match_id:
            continue
        for code in (m.home_team, m.away_team):
            if code is not None:
                midweek_by_team.setdefault(int(code), []).append(m)

    team_names = dict(db.execute(select(Team.code, Team.name).where(Team.season == season)).all())

    players = db.scalars(
        select(Player)
        .join(
            PlayerStats,
            (PlayerStats.season == Player.season)
            & (PlayerStats.id == Player.player_id)
            & (PlayerStats.gw == gw),
        )
        .where(Player.season == season, func.coalesce(PlayerStats.minutes, 0) >= 270)
    ).all()

    def in_window(earlier, later):
        return (
            earlier is not None and later is not None and timedelta(0) <= later - earlier <= window
        )

    rows = []
    for p in players:
        nxt = next_by_team.get(p.team_code)
        if nxt is None or nxt.kickoff_time is None:
            continue
        mid = [
            m
            for m in midweek_by_team.get(p.team_code, [])
            if in_window(m.kickoff_time, nxt.kickoff_time)
        ]
        if not mid:
            continue
        mid_match = max(mid, key=lambda m: m.kickoff_time)

        pms_mid = db.get(PlayerMatchStats, (season, mid_match.match_id, p.player_id))
        mid_minutes = (pms_mid.minutes_played or 0) if pms_mid else 0

        # historical minutes delta: PL matches preceded by a midweek match
        pl_rows = db.execute(
            select(PlayerMatchStats, Match)
            .join(
                Match,
                (Match.season == PlayerMatchStats.season)
                & (Match.match_id == PlayerMatchStats.match_id),
            )
            .where(
                PlayerMatchStats.season == season,
                PlayerMatchStats.player_id == p.player_id,
                Match.match_id.like("%prem%"),
                Match.finished,
            )
        ).all()
        minutes_all = [r.PlayerMatchStats.minutes_played or 0 for r in pl_rows]
        minutes_after = [
            r.PlayerMatchStats.minutes_played or 0
            for r in pl_rows
            if any(
                in_window(m.kickoff_time, r.Match.kickoff_time)
                for m in midweek_by_team.get(p.team_code, [])
            )
        ]
        baseline = sum(minutes_all) / len(minutes_all) if minutes_all else None
        avg_after = sum(minutes_after) / len(minutes_after) if minutes_after else None
        delta = (
            round(avg_after - baseline, 1)
            if avg_after is not None and baseline is not None
            else None
        )

        risk = round(mid_minutes / 90 + (max(0, -delta) / 45 if delta is not None else 0), 2)
        home = int(nxt.home_team) == p.team_code if nxt.home_team is not None else False
        opp_code = nxt.away_team if home else nxt.home_team
        rows.append(
            {
                "player_id": p.player_id,
                "web_name": p.web_name,
                "team_code": p.team_code,
                "team_name": team_names.get(p.team_code),
                "position": p.position,
                "photo_url": player_photo_url(p.player_code),
                "next_fixture": {
                    "gw": nxt.gameweek,
                    "kickoff_time": nxt.kickoff_time,
                    "home": home,
                    "opp_code": int(opp_code) if opp_code is not None else None,
                    "opp_name": team_names.get(int(opp_code)) if opp_code is not None else None,
                },
                "midweek": {
                    "match_id": mid_match.match_id,
                    "competition": _competition_of(mid_match.match_id),
                    "kickoff_time": mid_match.kickoff_time,
                    "minutes": mid_minutes,
                },
                "history": {
                    "sample": len(minutes_after),
                    "avg_minutes_after": round(avg_after, 1) if avg_after is not None else None,
                    "baseline_minutes": round(baseline, 1) if baseline is not None else None,
                    "delta": delta,
                },
                "risk": risk,
                "risk_label": "High" if risk >= 1.2 else "Medium" if risk >= 0.6 else "Low",
            }
        )

    rows.sort(key=lambda r: r["risk"], reverse=True)
    return {"season": season, "days": days, "total": len(rows), "players": rows[:limit]}


# ---------------------------------------------------------------------------
# Differentials
# ---------------------------------------------------------------------------


@api.get("/differentials")
def differentials(
    season: str | None = None,
    max_ownership: float = Query(10.0, ge=0, le=100),
    position: str | None = Query(None, pattern="^(Goalkeeper|Defender|Midfielder|Forward)$"),
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
):
    """Low-ownership players in form with soft upcoming PL fixtures.

    Score = form + 2 * (xG+xA per 90) + points_per_game + fixture ease,
    where ease = (league mean Elo - mean Elo of next 3 opponents) / 100.
    Players need >= 270 minutes played (per-90 stats are noise below that).
    """
    season = _season(db, season)
    gw = _latest_gw(db, season)

    # teams.elo and future-fixture elos are often NULL: derive current Elo
    # per team from their most recent finished match instead
    elo_by_team: dict[int, float] = {}
    recent = db.scalars(
        select(Match)
        .where(Match.season == season, Match.finished == True)  # noqa: E712
        .order_by(Match.kickoff_time.desc())
    ).all()
    for m in recent:
        if m.home_team is not None and m.home_team_elo is not None:
            elo_by_team.setdefault(int(m.home_team), m.home_team_elo)
        if m.away_team is not None and m.away_team_elo is not None:
            elo_by_team.setdefault(int(m.away_team), m.away_team_elo)
    avg_elo = sum(elo_by_team.values()) / len(elo_by_team) if elo_by_team else 1800.0

    fixtures = db.scalars(
        select(Fixture)
        .where(
            Fixture.season == season,
            Fixture.finished == False,  # noqa: E712
            Fixture.match_id.like("%prem%"),
        )
        .order_by(Fixture.kickoff_time)
    ).all()
    team_names = dict(db.execute(select(Team.code, Team.name).where(Team.season == season)).all())
    by_team: dict[int, list[Fixture]] = {}
    for f in fixtures:
        for code in (f.home_team, f.away_team):
            if code is not None:
                by_team.setdefault(int(code), []).append(f)

    q = (
        select(Player, PlayerStats)
        .join(
            PlayerStats,
            (PlayerStats.season == Player.season)
            & (PlayerStats.id == Player.player_id)
            & (PlayerStats.gw == gw),
        )
        .where(
            Player.season == season,
            PlayerStats.selected_by_percent <= max_ownership,
            # ~3 full matches: below this, per-90 stats are noise
            func.coalesce(PlayerStats.minutes, 0) >= 270,
        )
    )
    if position:
        q = q.where(Player.position == position)

    rows = []
    for p, st in db.execute(q).all():
        nxt = []
        for f in by_team.get(p.team_code, [])[:3]:
            home = int(f.home_team) == p.team_code if f.home_team is not None else False
            opp_code = f.away_team if home else f.home_team
            # prefer the fixture's own Elo; fall back to the latest-match value
            opp_elo = (f.away_team_elo if home else f.home_team_elo) or (
                elo_by_team.get(int(opp_code)) if opp_code is not None else None
            )
            nxt.append(
                {
                    "gw": f.gameweek,
                    "home": home,
                    "opp_code": int(opp_code) if opp_code is not None else None,
                    "opp_name": team_names.get(int(opp_code)) if opp_code is not None else None,
                    "opp_elo": opp_elo,
                }
            )
        opp_elos = [n["opp_elo"] for n in nxt if n["opp_elo"] is not None]
        ease = (avg_elo - sum(opp_elos) / len(opp_elos)) / 100 if opp_elos else 0.0
        minutes = st.minutes or 0
        xgi90 = (
            ((st.expected_goals or 0) + (st.expected_assists or 0)) / minutes * 90
            if minutes
            else 0.0
        )
        score = (st.form or 0) + 2 * xgi90 + (st.points_per_game or 0) + ease
        rows.append(
            {
                "player_id": p.player_id,
                "web_name": p.web_name,
                "team_code": p.team_code,
                "team_name": team_names.get(p.team_code),
                "position": p.position,
                "photo_url": player_photo_url(p.player_code),
                "ownership": st.selected_by_percent,
                "form": st.form,
                "points_per_game": st.points_per_game,
                "xgi_per_90": round(xgi90, 2),
                "fixture_ease": round(ease, 2),
                "score": round(score, 2),
                "next_fixtures": nxt,
            }
        )

    rows.sort(key=lambda r: r["score"], reverse=True)
    return {
        "season": season,
        "max_ownership": max_ownership,
        "league_avg_elo": round(avg_elo, 1),
        "total": len(rows),
        "differentials": rows[:limit],
    }


# ---------------------------------------------------------------------------
# Defensive contributions (CBIT)
# ---------------------------------------------------------------------------


@api.get("/defcon")
def defcon(
    season: str | None = None,
    position: str | None = Query(None, pattern="^(Goalkeeper|Defender|Midfielder|Forward)$"),
    min_minutes: int = Query(270, ge=0),
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
):
    """Defensive-contribution scout, aggregated over PL matches.

    CBIT = clearances + blocks + interceptions + tackles_won per match (FPL's
    defensive contribution metric; tackles_won counts won tackles only, while
    raw tackles include attempts). threshold_rate = share of played matches
    with CBIT >= 10 (FPL awards the bonus at 10+; the 12+ bar for forwards is
    not modeled). Same 270-minute floor as differentials.
    """
    season = _season(db, season)
    team_names = dict(db.execute(select(Team.code, Team.name).where(Team.season == season)).all())

    per_player: dict[int, dict] = {}
    for pms, m in db.execute(
        select(PlayerMatchStats, Match)
        .join(
            Match,
            (Match.season == PlayerMatchStats.season)
            & (Match.match_id == PlayerMatchStats.match_id),
        )
        .where(
            PlayerMatchStats.season == season,
            PlayerMatchStats.match_id.like("%prem%"),
        )
    ).all():
        a = per_player.setdefault(
            pms.player_id,
            {
                "cbit": 0.0,
                "minutes": 0.0,
                "played": 0,
                "hits": 0,
                "clearances": 0.0,
                "blocks": 0.0,
                "interceptions": 0.0,
                "tackles_won": 0.0,
                "matches": [],
            },
        )
        clearances = pms.clearances or 0
        blocks = pms.blocks or 0
        interceptions = pms.interceptions or 0
        tackles_won = pms.tackles_won or 0
        cbit = clearances + blocks + interceptions + tackles_won
        a["cbit"] += cbit
        a["minutes"] += pms.minutes_played or 0
        a["clearances"] += clearances
        a["blocks"] += blocks
        a["interceptions"] += interceptions
        a["tackles_won"] += tackles_won
        if (pms.minutes_played or 0) > 0:
            a["played"] += 1
            a["hits"] += 1 if cbit >= 10 else 0
            a["matches"].append(m)

    q = select(Player).where(Player.season == season)
    if position:
        q = q.where(Player.position == position)

    def per90(value: float, minutes: float) -> float:
        return round(value / minutes * 90, 2)

    rows = []
    for p in db.scalars(q).all():
        a = per_player.get(p.player_id)
        if a is None or a["played"] == 0 or a["minutes"] < min_minutes:
            continue
        minutes = a["minutes"]
        opp_elos = []
        for m in a["matches"]:
            if m.home_team is not None and int(m.home_team) == p.team_code:
                elo = m.away_team_elo
            elif m.away_team is not None and int(m.away_team) == p.team_code:
                elo = m.home_team_elo
            else:
                elo = None
            if elo is not None:
                opp_elos.append(elo)
        rows.append(
            {
                "player_id": p.player_id,
                "web_name": p.web_name,
                "team_code": p.team_code,
                "team_name": team_names.get(p.team_code),
                "position": p.position,
                "photo_url": player_photo_url(p.player_code),
                "cbit_total": int(a["cbit"]),
                "matches_played": a["played"],
                "minutes_total": int(minutes),
                "cbit_per_90": per90(a["cbit"], minutes),
                "cbit_per_match": round(a["cbit"] / a["played"], 2),
                "threshold_rate": round(a["hits"] / a["played"], 2),
                "clearances_per_90": per90(a["clearances"], minutes),
                "blocks_per_90": per90(a["blocks"], minutes),
                "interceptions_per_90": per90(a["interceptions"], minutes),
                "tackles_won_per_90": per90(a["tackles_won"], minutes),
                "avg_opp_elo": round(sum(opp_elos) / len(opp_elos), 1) if opp_elos else None,
            }
        )

    rows.sort(key=lambda r: r["cbit_per_90"], reverse=True)
    return {"season": season, "total": len(rows), "players": rows[:limit]}


# ---------------------------------------------------------------------------
# Matches
# ---------------------------------------------------------------------------


@api.get("/matches")
def matches(
    season: str | None = None,
    gw: int | None = None,
    team_code: int | None = None,
    finished: bool | None = None,
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
):
    season = _season(db, season)
    q = select(Match).where(Match.season == season)
    if gw is not None:
        q = q.where(Match.gameweek == gw)
    if team_code is not None:
        q = q.where((Match.home_team == team_code) | (Match.away_team == team_code))
    if finished is not None:
        q = q.where(Match.finished == finished)
    q = q.order_by(Match.kickoff_time)
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.limit(limit).offset(offset)).all()
    return {"season": season, "total": total, "matches": [_row(m) for m in rows]}


@api.get("/matches/{match_id}/timeline")
def match_timeline(match_id: str, season: str | None = None, db: Session = Depends(get_db)):
    """One match plus its timeline data (shots, momentum, xG by minute).

    Timeline files exist only for some GWs/matches -> empty arrays when absent.
    """
    season = _season(db, season)
    m = db.get(Match, (season, match_id))
    if m is None:
        raise HTTPException(404, "match not found")
    team_names = dict(db.execute(select(Team.code, Team.name).where(Team.season == season)).all())
    shots = db.scalars(
        select(Shot)
        .where(Shot.season == season, Shot.match_id == match_id)
        .order_by(Shot.minute, Shot.shot_index)
    ).all()
    # shots.csv often ships empty player_name; resolve from the players table
    player_ids = {int(s.player_id) for s in shots if s.player_id is not None}
    player_names = (
        dict(
            db.execute(
                select(Player.player_id, Player.web_name).where(
                    Player.season == season, Player.player_id.in_(player_ids)
                )
            ).all()
        )
        if player_ids
        else {}
    )
    momentum = db.scalars(
        select(Momentum)
        .where(Momentum.season == season, Momentum.match_id == match_id)
        .order_by(Momentum.minute)
    ).all()
    xg = db.scalars(
        select(XgByMinute)
        .where(XgByMinute.season == season, XgByMinute.match_id == match_id)
        .order_by(XgByMinute.minute)
    ).all()
    return {
        "season": season,
        "match": {
            **_row(m),
            "home_team_name": team_names.get(m.home_team),
            "away_team_name": team_names.get(m.away_team),
        },
        "shots": [
            {
                **_row(s),
                "player_name": s.player_name
                or (player_names.get(int(s.player_id)) if s.player_id is not None else None),
            }
            for s in shots
        ],
        "momentum": [_row(r) for r in momentum],
        "xg_by_minute": [_row(r) for r in xg],
    }


# ---------------------------------------------------------------------------
# FPL managers (official public FPL API, proxied + enriched)
# ---------------------------------------------------------------------------


def _manager_name(entry: dict) -> str | None:
    """FPL's entry payload has first/last name fields, not player_name."""
    full = f"{entry.get('player_first_name') or ''} {entry.get('player_last_name') or ''}"
    return entry.get("player_name") or full.strip() or None


@api.get("/manager/{entry_id}")
def manager_profile(entry_id: int, db: Session = Depends(get_db)):
    """Manager profile + classic leagues, from the official public FPL API."""
    entry = get_entry(entry_id)
    if entry is None or "id" not in entry:
        raise HTTPException(404, "manager not found")
    leagues = entry.get("leagues", {}).get("classic", [])
    return {
        "entry_id": entry["id"],
        "manager_name": _manager_name(entry),
        "team_name": entry.get("name"),
        "overall_points": entry.get("summary_overall_points"),
        "overall_rank": entry.get("summary_overall_rank"),
        "current_event": entry.get("current_event"),
        "started_event": entry.get("started_event"),
        "leagues": [
            {
                "id": lg["id"],
                "name": lg["name"],
                "entry_rank": lg.get("entry_rank"),
                "entry_last_rank": lg.get("entry_last_rank"),
            }
            for lg in leagues
        ],
    }


@api.get("/manager/{entry_id}/history")
def manager_history(entry_id: int):
    """A manager's season, gameweek by gameweek: points, transfers and hits,
    plus the chips they played."""
    history = _upstream(get_entry_history, entry_id)
    if history is None:
        raise HTTPException(404, "manager not found")
    try:  # each gameweek's average score across all managers, if FPL answers
        _, boot = get_bootstrap()
        averages = {e["id"]: e.get("average_entry_score") for e in boot.get("events", [])}
    except (httpx.HTTPError, KeyError, TypeError) as e:
        logging.getLogger("fpl.leagues").warning("gameweek averages unavailable: %s", e)
        averages = {}
    return {
        "entry_id": entry_id,
        "series": [{**g, "average": averages.get(g["event"])} for g in member_series(history)],
        "chips": chips_used(history),
    }


@api.get("/manager/{entry_id}/team")
def manager_team(entry_id: int, gw: int | None = None, db: Session = Depends(get_db)):
    """A manager's picks for a GW, enriched with our player data."""
    entry = get_entry(entry_id)
    if entry is None or "id" not in entry:
        raise HTTPException(404, "manager not found")
    gw = gw or entry.get("current_event")
    if gw is None:
        raise HTTPException(400, "no gameweek given and manager has none active")
    picks_data = get_picks(entry_id, gw)
    if picks_data is None:
        raise HTTPException(404, f"no picks found for GW{gw}")

    by_id = _squad_players(db, [p["element"] for p in picks_data.get("picks", [])])
    live = _live_stats(gw)

    picks = []
    for pick in picks_data.get("picks", []):
        p, st, team_name, team_short = by_id.get(pick["element"], (None, None, None, None))
        stats = live.get(pick["element"])
        picks.append(
            {
                "element": pick["element"],
                "squad_position": pick["position"],  # 1-11 starters, 12-15 bench
                "is_captain": pick["is_captain"],
                "is_vice_captain": pick["is_vice_captain"],
                "multiplier": pick["multiplier"],
                "web_name": p.web_name if p else f"#{pick['element']}",
                "team_code": p.team_code if p else None,
                "team_name": team_name,
                "position": p.position if p else None,
                "photo_url": player_photo_url(p.player_code) if p else None,
                "now_cost": st.now_cost if st else None,
                "total_points": st.total_points if st else None,
                "form": st.form if st else None,
                # this GW, live from FPL (None when the live feed is unavailable)
                "team_short": team_short,
                "gw_points": stats["total_points"] if stats else None,
                "minutes": stats["minutes"] if stats else None,
            }
        )
    picks.sort(key=lambda p: p["squad_position"])

    picks_entry = picks_data.get("entry_history", {})
    # FPL only refreshes entry_history.points when it settles a matchday, so
    # mid-gameweek it lags; sum the live feed instead (multipliers already
    # reflect captaincy, chips and any automatic subs).
    raw = picks_data.get("picks", [])
    gw_points, bench_points = picks_entry.get("points"), picks_entry.get("points_on_bench")
    if live and all(pk["element"] in live for pk in raw):
        pts = {pk["element"]: live[pk["element"]].get("total_points", 0) for pk in raw}
        gw_points = sum(pts[pk["element"]] * pk["multiplier"] for pk in raw)
        bench_points = sum(pts[pk["element"]] for pk in raw if pk["multiplier"] == 0)
    return {
        "entry_id": entry_id,
        "team_name": entry.get("name"),
        "manager_name": _manager_name(entry),
        "gw": gw,
        "gw_points": gw_points,
        "event_transfers": picks_entry.get("event_transfers"),
        "event_transfers_cost": picks_entry.get("event_transfers_cost"),
        "bank": (picks_entry.get("bank") or 0) / 10,
        "squad_value": (picks_entry.get("value") or 0) / 10,
        "overall_rank": picks_entry.get("overall_rank"),
        "picks": picks,
        "points_on_bench": bench_points,
        "active_chip": picks_data.get("active_chip"),
        "automatic_subs": [
            {"element_in": s["element_in"], "element_out": s["element_out"]}
            for s in picks_data.get("automatic_subs", [])
        ],
    }


@api.get("/manager/{entry_id}/expected-vs-actual")
def manager_expected_vs_actual(entry_id: int, db: Session = Depends(get_db)):
    """Per gameweek: the team's expected points, from FPL's figures saved just
    before the first kickoff, against the points it actually scored. Only
    gameweeks with a saved snapshot appear (saving started with this feature)."""
    entry = _upstream(get_entry, entry_id)
    if entry is None or "id" not in entry:
        raise HTTPException(404, "manager not found")
    _, bootstrap = _upstream(get_bootstrap)
    events = {e["id"]: e for e in bootstrap.get("events", [])}
    season = season_of(bootstrap.get("events", []))
    snaps = snapshot_events(db, season) if season else {}

    gameweeks = []
    for gw in sorted(snaps, reverse=True):
        ev = events.get(gw, {})
        if not (ev.get("finished") or ev.get("is_current")):
            continue  # deadline not passed: the final picks aren't public yet
        picks_data = _upstream(get_picks, entry_id, gw)
        if picks_data is None:
            continue  # the team didn't exist yet
        eps, captured_at, source = snaps[gw]
        gameweeks.append(
            {
                "event": gw,
                "finished": bool(ev.get("finished")),
                "captured_at": captured_at.isoformat() + "Z",
                "source": source,
                **review_gameweek(picks_data, eps, _live_stats(gw)),
            }
        )

    elements = list({p["element"] for g in gameweeks for p in g["players"]})
    names = _squad_players(db, elements) if elements else {}
    for g in gameweeks:
        for p in g["players"]:
            pl, _, _, team_short = names.get(p["element"], (None, None, None, None))
            p["web_name"] = pl.web_name if pl else f"#{p['element']}"
            p["position"] = pl.position if pl else None
            p["team_short"] = team_short
            p["photo_url"] = player_photo_url(pl.player_code) if pl else None

    return {
        "entry_id": entry_id,
        "team_name": entry.get("name"),
        "season": season,
        "gameweeks": gameweeks,
    }


def _squad_players(db: Session, element_ids: list[int]) -> dict[int, tuple]:
    """element id -> (Player, PlayerStats, team name, team short name), latest GW."""
    season = _latest_season(db)
    stats_gw = _latest_gw(db, season)
    rows = db.execute(
        select(Player, PlayerStats, Team.name.label("team_name"), Team.short_name)
        .join(
            PlayerStats,
            (PlayerStats.season == Player.season)
            & (PlayerStats.id == Player.player_id)
            & (PlayerStats.gw == stats_gw),
        )
        .join(Team, (Team.season == Player.season) & (Team.code == Player.team_code))
        .where(Player.season == season, Player.player_id.in_(element_ids))
    ).all()
    return {p.player_id: (p, st, tn, short) for p, st, tn, short in rows}


# ---- authenticated (the user's own FPL access token) ------------------------


def _fpl_token(x_fpl_token: str | None = Header(None)) -> str:
    """The caller's FPL access token, passed through to FPL and never stored."""
    token = (x_fpl_token or "").strip()
    if token.lower().startswith("bearer "):
        token = token[7:].strip()
    if not token:
        raise HTTPException(401, "an FPL access token is required (X-FPL-Token header)")
    return token


def _authed(fn, *args):
    """_upstream for token-protected endpoints: a rejected token becomes a 401."""
    try:
        return _upstream(fn, *args)
    except FplAuthError as e:
        raise HTTPException(
            401, "FPL rejected the access token - it may have expired; copy a fresh one"
        ) from e


def _money(tenths) -> float | None:
    return None if tenths is None else tenths / 10


@api.get("/me")
def me(token: str = Depends(_fpl_token)):
    """Which FPL entry the token belongs to."""
    data = _authed(get_me, token)
    player = (data or {}).get("player") or {}
    if not player.get("entry"):
        raise HTTPException(404, "this FPL account has no team")
    name = f"{player.get('first_name') or ''} {player.get('last_name') or ''}".strip()
    return {"entry_id": player["entry"], "manager_name": name or None}


@api.get("/manager/{entry_id}/my-team")
def manager_my_team(entry_id: int, token: str = Depends(_fpl_token), db: Session = Depends(get_db)):
    """The private view of a manager's own squad: the team as it stands for the
    next deadline, selling prices, free transfers and chip availability."""
    data = _authed(get_my_team, entry_id, token)
    if data is None:
        raise HTTPException(404, "manager not found")
    return _my_team_view(entry_id, data, db)


def _my_team_view(entry_id: int, data: dict, db: Session) -> dict:
    by_id = _squad_players(db, [p["element"] for p in data.get("picks", [])])
    # FPL's expected points for the next GW; optional, so a bootstrap hiccup
    # doesn't break the private view
    try:
        _, boot = get_bootstrap()
    except httpx.HTTPError:
        boot = {}
    ep = expected_points(boot) if boot else {}
    next_event = next_gameweek(boot) if boot else None
    # who each player faces next GW; optional like the above
    try:
        upcoming = player_fixtures(boot, get_fixtures(), next_event) if next_event else {}
    except httpx.HTTPError:
        upcoming = {}
    picks = []
    for pick in sorted(data.get("picks", []), key=lambda p: p["position"]):
        p, st, team_name, team_short = by_id.get(pick["element"], (None, None, None, None))
        picks.append(
            {
                "element": pick["element"],
                "squad_position": pick["position"],
                "is_captain": pick.get("is_captain", False),
                "is_vice_captain": pick.get("is_vice_captain", False),
                "multiplier": pick.get("multiplier"),
                "web_name": p.web_name if p else f"#{pick['element']}",
                "team_code": p.team_code if p else None,
                "team_name": team_name,
                "team_short": team_short,
                "position": p.position if p else None,
                "photo_url": player_photo_url(p.player_code) if p else None,
                "now_cost": st.now_cost if st else None,
                "form": st.form if st else None,
                "total_points": st.total_points if st else None,
                "selling_price": _money(pick.get("selling_price")),
                "purchase_price": _money(pick.get("purchase_price")),
                "ep_next": ep.get(pick["element"]),
                # None when unknown; [] is a blank gameweek
                "next_fixtures": upcoming.get(pick["element"]) if upcoming else None,
            }
        )

    t = data.get("transfers") or {}
    return {
        "entry_id": entry_id,
        "next_event": next_event,
        "picks": picks,
        "transfers": {
            "free": t.get("limit"),  # None while unlimited (wildcard / free hit)
            "made": t.get("made"),
            "cost": t.get("cost"),  # points hit per extra transfer
            "status": t.get("status"),
            "bank": _money(t.get("bank")),
            "value": _money(t.get("value")),
        },
        "chips": [
            {
                "name": c.get("name"),
                "status": c.get("status_for_entry"),  # available / played / unavailable
                "played_events": c.get("played_by_entry") or [],
                "start_event": c.get("start_event"),
                "stop_event": c.get("stop_event"),
                "is_pending": c.get("is_pending", False),
            }
            for c in data.get("chips", [])
        ],
    }


class LineupPick(BaseModel):
    element: int
    position: int = Field(ge=1, le=15)  # 1-11 starting XI, 12-15 bench in order
    is_captain: bool = False
    is_vice_captain: bool = False


class Lineup(BaseModel):
    picks: list[LineupPick] = Field(min_length=15, max_length=15)


# FPL element_type -> (name, min in the XI, max in the XI)
_XI_LIMITS = {
    1: ("goalkeeper", 1, 1),
    2: ("defender", 3, 5),
    3: ("midfielder", 2, 5),
    4: ("forward", 1, 3),
}
# chips FPL's my-team endpoint carries (wildcard / free hit go with transfers)
_LINEUP_CHIPS = {"bboost", "3xc"}


def lineup_problems(picks: list[LineupPick], squad: set[int], types: dict[int, int]) -> list[str]:
    """Why a lineup would be rejected (empty when valid)."""
    problems = []
    if {p.element for p in picks} != squad:
        problems.append("the lineup must be exactly your current 15 players")
    if sorted(p.position for p in picks) != list(range(1, 16)):
        problems.append("positions must be 1-15, each used once")
    captains = [p for p in picks if p.is_captain]
    vices = [p for p in picks if p.is_vice_captain]
    if len(captains) != 1 or len(vices) != 1:
        problems.append("pick exactly one captain and one vice-captain")
    elif captains[0].element == vices[0].element:
        problems.append("the captain and vice-captain must be different players")
    elif captains[0].position > 11 or vices[0].position > 11:
        problems.append("the captain and vice-captain must be in the starting XI")
    if problems:
        return problems
    xi = [types.get(p.element) for p in picks if p.position <= 11]
    for t, (name, lo, hi) in _XI_LIMITS.items():
        n = xi.count(t)
        if not lo <= n <= hi:
            problems.append(
                f"the starting XI needs {lo}-{hi} {name}s (has {n})"
                if lo != hi
                else f"the starting XI needs exactly {lo} {name} (has {n})"
            )
    first_bench = next(p for p in picks if p.position == 12)
    if types.get(first_bench.element) != 1:
        problems.append("the first bench slot is for the substitute goalkeeper")
    return problems


@api.post("/manager/{entry_id}/my-team")
def save_manager_my_team(
    entry_id: int,
    lineup: Lineup,
    token: str = Depends(_fpl_token),
    db: Session = Depends(get_db),
):
    """Save the starting XI, bench order, captain and vice-captain for the next
    deadline on the manager's real FPL team (FPL's Pick Team). Transfers and
    chips are not changed; an active Bench Boost / Triple Captain is kept."""
    current = _authed(get_my_team, entry_id, token)
    if current is None:
        raise HTTPException(404, "manager not found")
    _, boot = _upstream(get_bootstrap)
    types = {e["id"]: e["element_type"] for e in boot["elements"]}
    squad = {p["element"] for p in current.get("picks", [])}
    problems = lineup_problems(lineup.picks, squad, types)
    if problems:
        raise HTTPException(422, "; ".join(problems))

    chip = next(
        (
            c["name"]
            for c in current.get("chips", [])
            if c.get("is_pending") and c.get("name") in _LINEUP_CHIPS
        ),
        None,
    )
    picks = [p.model_dump() for p in sorted(lineup.picks, key=lambda p: p.position)]
    try:
        _authed(save_my_team, entry_id, token, picks, chip)
    except FplRejected as e:
        raise HTTPException(400, f"FPL rejected the lineup: {e.message}") from e
    # re-read rather than trust the POST's echo, so the view matches FPL exactly
    saved = _authed(get_my_team, entry_id, token)
    return _my_team_view(entry_id, saved or current, db)


def _live_stats(gw: int) -> dict[int, dict]:
    """element id -> live stats for a GW; empty if FPL's live feed fails."""
    try:
        data = get_event_live(gw)
    except httpx.HTTPError:
        return {}
    return {e["id"]: e.get("stats", {}) for e in (data or {}).get("elements", [])}


@api.get("/leagues/{league_id}/standings")
def league_standings(
    league_id: int,
    page: int = Query(1, ge=1),
    values: bool = Query(False, description="also fetch each team's value and bank"),
):
    """Classic league standings, proxied from the official public FPL API."""
    data = get_league_standings(league_id, page)
    if data is None or "standings" not in data:
        raise HTTPException(404, "league not found")
    st = data["standings"]
    results = st.get("results", [])
    # value/bank as of the last deadline, in £m (one entry request per row)
    entries = fan_out(get_entry, [r["entry"] for r in results]) if values else []
    team_value = {
        r["entry"]: (
            (e.get("last_deadline_value") or 0) / 10 if e else None,
            (e.get("last_deadline_bank") or 0) / 10 if e else None,
        )
        for r, e in zip(results, entries, strict=False)
    }
    return {
        "league_id": league_id,
        "league_name": data.get("league", {}).get("name"),
        "page": page,
        "has_next": st.get("has_next", False),
        "standings": [
            {
                "rank": r["rank"],
                "last_rank": r["last_rank"],
                "entry": r["entry"],
                "entry_name": r["entry_name"],
                "player_name": r["player_name"],
                "event_total": r["event_total"],
                "total": r["total"],
                "team_value": team_value.get(r["entry"], (None, None))[0],
                "bank": team_value.get(r["entry"], (None, None))[1],
            }
            for r in results
        ],
    }


def _league_rows(league_id: int, limit: int) -> list[dict]:
    """Top `limit` members of a league (first standings page)."""
    data = _upstream(get_league_standings, league_id, 1)
    if data is None or "standings" not in data:
        raise HTTPException(404, "league not found")
    return data["standings"].get("results", [])[:limit]


@api.get("/leagues/{league_id}/history")
def league_history(
    league_id: int,
    limit: int = Query(DEFAULT_HISTORY_MEMBERS, ge=1, le=MAX_MEMBERS),
    include: list[int] = Query([], description="extra entry ids, e.g. your own"),
):
    """Season GW-by-GW history for the league's top members (plus `include`)."""
    rows = [
        {"entry": r["entry"], "entry_name": r["entry_name"], "player_name": r["player_name"]}
        for r in _league_rows(league_id, limit)
    ]
    seen = {r["entry"] for r in rows}
    for entry_id in dict.fromkeys(include):
        if entry_id in seen:
            continue
        entry = _upstream(get_entry, entry_id)
        if entry is None:
            continue
        rows.append(
            {
                "entry": entry_id,
                "entry_name": entry.get("name"),
                "player_name": _manager_name(entry),
            }
        )
    histories = fan_out(get_entry_history, [r["entry"] for r in rows])
    return {
        "league_id": league_id,
        "members": [
            {**r, "series": member_series(h)} for r, h in zip(rows, histories, strict=True) if h
        ],
    }


@api.get("/leagues/{league_id}/overlap")
def league_overlap(
    league_id: int,
    entry: int = Query(..., gt=0, description="the manager to compare against the league"),
    gw: int | None = Query(None, ge=1, le=38),
    limit: int = Query(MAX_MEMBERS, ge=1, le=MAX_MEMBERS),
    db: Session = Depends(get_db),
):
    """How a manager's squad overlaps with each rival's for a gameweek."""
    if gw is None:
        me = _upstream(get_entry, entry)
        if me is None:
            raise HTTPException(404, "manager not found")
        gw = me.get("current_event")
        if not gw:
            raise HTTPException(404, "the season hasn't started yet")
    my_picks = _upstream(get_picks, entry, gw)
    if my_picks is None:
        raise HTTPException(404, f"no picks for GW{gw} yet")
    rows = [r for r in _league_rows(league_id, limit) if r["entry"] != entry]
    picks = fan_out(lambda r: get_picks(r["entry"], gw), rows)
    rivals = [(r, p) for r, p in zip(rows, picks, strict=True) if p]

    elements = {p["element"] for _, pk in rivals for p in pk["picks"]}
    elements |= {p["element"] for p in my_picks["picks"]}
    result = build_overlap(my_picks["picks"], rivals, _player_names(elements, db))

    # every chip each rival has played this season (shares the season chart's
    # cached history requests); None when that member's history failed
    histories = fan_out(get_entry_history, [r["entry"] for r, _ in rivals])
    chips = {r["entry"]: chips_used(h) for (r, _), h in zip(rivals, histories, strict=True)}
    for m in result["members"]:
        m["chips_used"] = chips.get(m["entry"])
    return {"league_id": league_id, "entry_id": entry, "gw": gw, **result}


@api.get("/leagues/{league_id}/differentials")
def league_differentials(
    league_id: int,
    entry: int = Query(..., gt=0),
    db: Session = Depends(get_db),
):
    """Live points swings compared with the other managers in a mini-league."""
    page = 1
    entries = set()
    while True:
        data = _upstream(get_league_standings, league_id, page)
        if data is None or "standings" not in data:
            raise HTTPException(404, "league not found")
        if data.get("league", {}).get("league_type") == "s":
            raise HTTPException(422, "This comparison is available for mini-leagues only.")
        standings = data["standings"]
        entries.update(row["entry"] for row in standings.get("results", []))
        if not standings.get("has_next"):
            break
        page += 1

    if entry not in entries:
        raise HTTPException(404, "Your connected team is not in this league.")
    me = _upstream(get_entry, entry)
    gw = me.get("current_event") if me else None
    if not gw:
        raise HTTPException(404, "Gameweek picks are not available yet.")
    mine = _upstream(get_picks, entry, gw)
    if not mine or not mine.get("picks"):
        raise HTTPException(404, f"Your picks for GW{gw} are not available yet.")
    live = _live_stats(gw)
    if not live:
        raise HTTPException(502, "Live gameweek points are temporarily unavailable.")

    rival_entries = sorted(entries - {entry})
    rivals = [
        pk["picks"]
        for pk in fan_out(lambda eid: get_picks(eid, gw), rival_entries)
        if pk and pk.get("picks")
    ]
    elements = {pick["element"] for lineup in [mine["picks"], *rivals] for pick in lineup}
    return {
        "gw": gw,
        "rival_count": len(rivals),
        "total_rivals": len(rival_entries),
        **build_league_swings(mine["picks"], rivals, live, _player_names(elements, db)),
    }


@api.get("/leagues/{league_id}/striking")
def league_striking(
    league_id: int,
    entry: int = Query(..., gt=0, description="the manager to project against"),
    limit: int = Query(DEFAULT_HISTORY_MEMBERS, ge=1, le=MAX_MEMBERS),
    db: Session = Depends(get_db),
):
    """Next gameweek's expected points swing between `entry` and each of the
    league's top members, from their latest squads (see app/striking.py)."""
    _, boot = _upstream(get_bootstrap)
    next_gw = next_gameweek(boot)
    if next_gw is None:
        raise HTTPException(404, "no upcoming gameweek")
    picks_gw = next_gw - 1
    if picks_gw < 1:
        raise HTTPException(404, "the season hasn't started yet")

    def latest_picks(entry_id: int) -> dict | None:
        """Picks standing in for next GW's: a Free Hit squad reverts, so use
        the gameweek before it."""
        picks = get_picks(entry_id, picks_gw)
        if picks and picks.get("active_chip") == "freehit" and picks_gw > 1:
            picks = get_picks(entry_id, picks_gw - 1) or picks
        return picks

    my_picks = _upstream(latest_picks, entry)
    if my_picks is None:
        raise HTTPException(404, f"no picks for GW{picks_gw} yet")
    rows = [r for r in _league_rows(league_id, limit) if r["entry"] != entry]
    picks = fan_out(lambda r: latest_picks(r["entry"]), rows)
    rivals = [(r, p) for r, p in zip(rows, picks, strict=True) if p]

    ep = expected_points(boot)
    names = {p["id"]: p.get("web_name") for p in boot.get("elements", [])}
    elements = {p["element"] for _, pk in rivals for p in pk["picks"]}
    elements |= {p["element"] for p in my_picks["picks"]}
    sd = player_sd(_season_points(elements, db))
    return {
        "league_id": league_id,
        "entry_id": entry,
        "next_gw": next_gw,
        "picks_gw": picks_gw,
        "members": [
            {
                "entry": r["entry"],
                **project_swing(my_picks["picks"], pk["picks"], ep, sd, names),
            }
            for r, pk in rivals
        ],
    }


AWARDS_TTL = 900  # seconds; awards fan out ~members x GWs picks requests
_awards_cache: dict[tuple[int, int], tuple[float, dict]] = {}


@api.get("/leagues/{league_id}/awards")
def league_awards(
    league_id: int,
    limit: int = Query(DEFAULT_HISTORY_MEMBERS, ge=1, le=MAX_MEMBERS),
    db: Session = Depends(get_db),
):
    """Season awards and "did you know?" facts for the league's top members
    (see app/awards.py). Each award notes whose it was after last GW."""
    hit = _awards_cache.get((league_id, limit))
    if hit and time.monotonic() - hit[0] < AWARDS_TTL:
        return hit[1]

    rows = _league_rows(league_id, limit)
    ids = [r["entry"] for r in rows]
    histories = fan_out(get_entry_history, ids)
    transfers = fan_out(get_transfers, ids)
    members = [
        Member(r["entry"], r["entry_name"], r["player_name"], h, t or [])
        for r, h, t in zip(rows, histories, transfers, strict=True)
        if h and h.get("current")
    ]
    try:
        _, boot = get_bootstrap()
        events = boot.get("events", [])
        averages = {
            e["id"]: e["average_entry_score"] for e in events if e.get("average_entry_score")
        }
        prices = {
            p["id"]: (p["now_cost"], p["now_cost"] - (p.get("cost_change_start") or 0))
            for p in boot.get("elements", [])
        }
        # only completed GWs count: FPL lists a GW in each history as soon as
        # its deadline passes, at 0 points, which would win every "lowest" award
        finished: set[int] | None = {e["id"] for e in events if e.get("finished")}
    except (httpx.HTTPError, KeyError, TypeError):
        averages, prices, finished = {}, {}, None
    gws = sorted(
        {
            g["event"]
            for m in members
            for g in m.history["current"]
            if finished is None or g["event"] in finished
        }
    )
    if not gws:
        result = {"league_id": league_id, "gw": None, "awards": [], "facts": []}
        _awards_cache[(league_id, limit)] = (time.monotonic(), result)
        return result

    jobs = [(m, g) for m in members for g in gws]
    for (m, g), pk in zip(jobs, fan_out(lambda j: get_picks(j[0].entry, j[1]), jobs), strict=True):
        if pk:
            m.picks[g] = pk
    live = {
        g: {e["id"]: e.get("stats", {}) for e in (d or {}).get("elements", [])}
        for g, d in zip(gws, fan_out(get_event_live, gws), strict=True)
    }
    elements = {p["element"] for m in members for pk in m.picks.values() for p in pk["picks"]}
    elements |= {t[k] for m in members for t in m.transfers for k in ("element_in", "element_out")}
    names = {el: p["web_name"] for el, p in _player_names(elements, db).items()}

    last = gws[-1]
    awards = build_awards(members, live, names, last, averages, prices)
    previous = (
        build_awards(members, live, names, last - 1, averages, prices) if len(gws) > 1 else []
    )
    result = {
        "league_id": league_id,
        "gw": last,
        "awards": with_changes(awards, previous),
        "facts": build_facts(members, live, names, last, prices),
    }
    _awards_cache[(league_id, limit)] = (time.monotonic(), result)
    return result


def _season_points(elements: set[int], db: Session) -> dict[int, list[float]]:
    """element -> this season's gameweek points, from our dataset (empty while
    a fresh deploy ingests; striking.py then falls back to a heuristic)."""
    season = db.scalar(select(func.max(PlayerGameweekStats.season)))
    if not season or not elements:
        return {}
    out: dict[int, list[float]] = {}
    for pid, pts in db.execute(
        select(PlayerGameweekStats.id, PlayerGameweekStats.event_points).where(
            PlayerGameweekStats.season == season,
            PlayerGameweekStats.id.in_(elements),
        )
    ).all():
        if pts is not None:
            out.setdefault(pid, []).append(float(pts))
    return out


def _player_names(elements: set[int], db: Session) -> dict[int, dict]:
    """element id -> {web_name, team_short, position} for display.

    FPL's own bootstrap first: always current and independent of our dataset,
    which is empty while a fresh deploy (e.g. a PR preview) re-ingests. Our
    DB fills any gaps if FPL is unreachable; build_overlap shows "#id" for
    anything still unknown.
    """
    names: dict[int, dict] = {}
    try:
        _, boot = get_bootstrap()
        teams = {t["id"]: t["short_name"] for t in boot["teams"]}
        types = {t["id"]: t["singular_name"] for t in boot["element_types"]}
        for p in boot["elements"]:
            if p["id"] in elements:
                names[p["id"]] = {
                    "web_name": p["web_name"],
                    "team_short": teams.get(p["team"]),
                    "position": types.get(p["element_type"]),
                }
    except (httpx.HTTPError, KeyError, TypeError) as e:
        logging.getLogger("fpl.leagues").warning("bootstrap names unavailable: %s", e)

    missing = elements - names.keys()
    season = db.scalar(select(func.max(Player.season))) if missing else None
    if season:
        for p, short in db.execute(
            select(Player, Team.short_name)
            .join(Team, (Team.season == Player.season) & (Team.code == Player.team_code))
            .where(Player.season == season, Player.player_id.in_(missing))
        ).all():
            names[p.player_id] = {
                "web_name": p.web_name,
                "team_short": short,
                "position": p.position,
            }
    return names


# ---------------------------------------------------------------------------
# Live FPL data: price changes + player comparison
# ---------------------------------------------------------------------------

MAX_COMPARE = 5


def _upstream(fn, *args):
    """Call the official FPL API; upstream failures become a 502, not a 500."""
    try:
        return fn(*args)
    except httpx.HTTPError as e:
        raise HTTPException(502, f"FPL API request failed: {e}") from e


@api.get("/prices")
def price_changes():
    """FPL's own price-change predictions plus every change made this season."""
    fetched_at, boot = _upstream(get_bootstrap)
    history = _upstream(get_price_change_history)
    return build_price_changes(fetched_at, boot, history)


@api.get("/manager/{entry_id}/transfer-suggestions")
def transfer_suggestions(entry_id: int, x_fpl_token: str | None = Header(None)):
    """Squad players worth moving on (can't play, or being sold over fixtures or
    form) and in-budget replacements close to a price rise. With the manager's
    FPL token (X-FPL-Token) the budget uses real selling prices and bank;
    without it, current prices and last gameweek's bank stand in."""
    if x_fpl_token and x_fpl_token.strip():
        data = _authed(get_my_team, entry_id, _fpl_token(x_fpl_token))
        if data is None:
            raise HTTPException(404, "manager not found")
        squad = [
            {
                "element": p["element"],
                "purchase_price": p.get("purchase_price"),
                "selling_price": p.get("selling_price"),
            }
            for p in data.get("picks", [])
        ]
        bank = (data.get("transfers") or {}).get("bank") or 0
        exact = True
    else:
        entry = _upstream(get_entry, entry_id)
        if entry is None or "id" not in entry:
            raise HTTPException(404, "manager not found")
        gw = entry.get("current_event")
        picks = _upstream(get_picks, entry_id, gw) if gw else None
        if picks is None:
            raise HTTPException(404, "this manager has no squad yet")
        squad = [{"element": p["element"], "purchase_price": None} for p in picks.get("picks", [])]
        bank = (picks.get("entry_history") or {}).get("bank") or 0
        exact = False
    fetched_at, boot = _upstream(get_bootstrap)
    return build_suggestions(boot, _upstream(get_fixtures), squad, bank, fetched_at, exact)


@api.get("/fdr")
def fixture_difficulty():
    """FPL's fixture difficulty rating for every team's fixtures this season."""
    _, boot = _upstream(get_bootstrap)
    return build_fdr(boot, _upstream(get_fixtures))


@api.get("/h2h")
def head_to_head(
    team: int = Query(..., gt=0, description="FPL team id"),
    opponent: int = Query(..., gt=0, description="FPL team id"),
    limit: int = Query(6, ge=1, le=20),
):
    """The last league meetings (Premier League and second tier, since 1993-94)
    of two clubs, from the clicked team's side, via football-data.co.uk."""
    if team == opponent:
        raise HTTPException(400, "pick two different teams")
    _, boot = _upstream(get_bootstrap)
    teams = {t["id"]: t for t in boot["teams"]}
    if team not in teams or opponent not in teams:
        raise HTTPException(404, "team not found")
    me, opp = teams[team], teams[opponent]
    me_fd, opp_fd = h2h.fd_name(me["name"]), h2h.fd_name(opp["name"])
    try:
        found = h2h.meetings(me_fd, opp_fd, limit)
    except httpx.HTTPError as e:
        raise HTTPException(502, f"head-to-head source unavailable: {e}") from e
    if not found:
        unknown = [n for n in (me_fd, opp_fd) if n not in h2h.known_names()]
        if unknown:
            logging.getLogger("fpl.h2h").warning("no football-data.co.uk name for %s", unknown)

    matches, summary = [], {"wins": 0, "draws": 0, "losses": 0, "goals_for": 0, "goals_against": 0}
    for m in found:
        at_home = m["home"] == me_fd
        gf, ga = (
            (m["home_score"], m["away_score"]) if at_home else (m["away_score"], m["home_score"])
        )
        result = "W" if gf > ga else "L" if gf < ga else "D"
        summary[{"W": "wins", "D": "draws", "L": "losses"}[result]] += 1
        summary["goals_for"] += gf
        summary["goals_against"] += ga
        matches.append({**m, "team_is_home": at_home, "result": result})

    def side(t):
        return {"id": t["id"], "code": t["code"], "name": t["name"], "short_name": t["short_name"]}

    return {
        "team": side(me),
        "opponent": side(opp),
        "matches": matches,
        "summary": {"played": len(matches), **summary},
        "source": "football-data.co.uk",
    }


@api.get("/h2h/players")
def head_to_head_players(
    team: int = Query(..., gt=0, description="FPL team id"),
    opponent: int = Query(..., gt=0, description="FPL team id"),
    limit: int = Query(6, ge=1, le=12, description="meetings to count"),
    top: int = Query(10, ge=1, le=30),
):
    """Top FPL point scorers across the last Premier League meetings of two
    clubs (FPL per-fixture points exist from 2016-17)."""
    if team == opponent:
        raise HTTPException(400, "pick two different teams")
    _, boot = _upstream(get_bootstrap)
    teams = {t["id"]: t for t in boot["teams"]}
    if team not in teams or opponent not in teams:
        raise HTTPException(404, "team not found")
    me, opp = teams[team], teams[opponent]
    found = h2h_points.current_meetings(
        boot, _upstream(get_fixtures), team, opponent, lambda gw: _upstream(get_event_live, gw)
    )
    found.sort(key=lambda m: m["kickoff_time"] or "", reverse=True)
    current = h2h.season_label(h2h.current_season_start())
    found = [{**m, "season": current} for m in found][:limit]
    try:
        found += h2h_points.past_meetings(me["code"], opp["code"], limit - len(found))
    except httpx.HTTPError as e:
        raise HTTPException(502, f"FPL points archive unavailable: {e}") from e

    current = {e["code"]: e for e in boot["elements"]}
    players = []
    for p in h2h_points.top_scorers(found, top):
        now = current.get(p["player_code"])
        players.append(
            {
                **p,
                "name": now["web_name"] if now else p["name"],  # today's spelling
                "player_id": now["id"] if now else None,
                "photo_url": player_photo_url(p["player_code"]),
            }
        )

    def side(t):
        return {"id": t["id"], "code": t["code"], "name": t["name"], "short_name": t["short_name"]}

    return {
        "team": side(me),
        "opponent": side(opp),
        "meetings": [
            {k: m[k] for k in ("season", "kickoff_time", "home_code", "away_code")}
            | {"home_score": m["home_score"], "away_score": m["away_score"]}
            for m in found
        ],
        "players": players,
    }


@api.get("/compare")
def compare_players(
    ids: list[int] = Query(..., min_length=1, max_length=MAX_COMPARE),
    db: Session = Depends(get_db),
):
    """Side-by-side season stats, GW history and fixtures for up to 5 players."""
    ids = list(dict.fromkeys(ids))
    if any(i <= 0 for i in ids):
        raise HTTPException(422, "player ids must be positive")
    _, boot = _upstream(get_bootstrap)
    elements = {p["id"]: p for p in boot["elements"]}
    missing = [i for i in ids if i not in elements]
    if missing:
        raise HTTPException(404, f"unknown player id(s): {missing}")
    teams = {t["id"]: t for t in boot["teams"]}
    types = {t["id"]: t for t in boot["element_types"]}

    # week-on-week snapshots from the dataset (empty before ingestion)
    season = db.scalar(select(func.max(Player.season)))
    trends: dict[int, list[dict]] = {i: [] for i in ids}
    if season:
        snaps = db.scalars(
            select(PlayerStats)
            .where(PlayerStats.season == season, PlayerStats.id.in_(ids))
            .order_by(PlayerStats.gw)
        ).all()
        for s in snaps:
            trends[s.id].append(
                {
                    "gw": s.gw,
                    "ep_next": s.ep_next,
                    "selected_by_percent": s.selected_by_percent,
                    "now_cost": s.now_cost,
                    "form": s.form,
                }
            )

    players = []
    for i in ids:
        summary = _upstream(get_element_summary, i) or {}
        players.append(build_player(elements[i], summary, teams, types, trends[i]))
    return {"season": season, "players": players}


# ---------------------------------------------------------------------------
# Similar players ("cheaper twins")
# ---------------------------------------------------------------------------


def _current_elos(db: Session, season: str) -> dict[int, float]:
    """Elo per team from their most recent finished match (teams.elo and
    future-fixture elos are NULL this season)."""
    elos: dict[int, float] = {}
    for m in db.scalars(
        select(Match)
        .where(Match.season == season, Match.finished)
        .order_by(Match.kickoff_time.desc())
    ).all():
        if m.home_team is not None and m.home_team_elo is not None:
            elos.setdefault(int(m.home_team), m.home_team_elo)
        if m.away_team is not None and m.away_team_elo is not None:
            elos.setdefault(int(m.away_team), m.away_team_elo)
    return elos


def _upcoming_pl_by_team(db: Session, season: str) -> dict[int, list[Fixture]]:
    by_team: dict[int, list[Fixture]] = {}
    for f in db.scalars(
        select(Fixture)
        .where(
            Fixture.season == season,
            Fixture.finished == False,  # noqa: E712
            Fixture.match_id.like("%prem%"),
        )
        .order_by(Fixture.kickoff_time)
    ).all():
        for code in (f.home_team, f.away_team):
            if code is not None:
                by_team.setdefault(int(code), []).append(f)
    return by_team


@api.get("/players/{player_id}/similar")
def similar_players(
    player_id: int,
    season: str | None = None,
    limit: int = Query(5, ge=1, le=20),
    db: Session = Depends(get_db),
):
    """Same position, price within £1.0m, ranked by value for money.

    v2 score = 2*xGI/90 + PPG + 0.5*form + fixture_ease
             + set-piece bonus (1.0 pens / 0.5 corners)
             + 0.3*DefCon/90 (DEF/MID) + 2*starts-share.
    Candidates are ranked by value = score / price."""
    season = _season(db, season)
    gw = _latest_gw(db, season)
    player = db.get(Player, (season, player_id))
    if player is None:
        raise HTTPException(404, "player not found")
    base = db.get(PlayerStats, (season, player_id, gw))
    price = (base.now_cost if base else None) or 0.0

    elos = _current_elos(db, season)
    avg_elo = sum(elos.values()) / len(elos) if elos else 1800.0
    fixtures = _upcoming_pl_by_team(db, season)
    team_names = dict(db.execute(select(Team.code, Team.name).where(Team.season == season)).all())

    def fixture_ease(team_code: int) -> float | None:
        opp_elos = []
        for f in fixtures.get(team_code, [])[:3]:
            home = int(f.home_team) == team_code if f.home_team is not None else False
            opp = f.away_team if home else f.home_team
            if opp is not None and int(opp) in elos:
                opp_elos.append(elos[int(opp)])
        if not opp_elos:
            return None
        return round((avg_elo - sum(opp_elos) / len(opp_elos)) / 100, 2)

    rows = db.execute(
        select(Player, PlayerStats)
        .join(
            PlayerStats,
            (PlayerStats.season == Player.season)
            & (PlayerStats.id == Player.player_id)
            & (PlayerStats.gw == gw),
        )
        .where(
            Player.season == season,
            Player.position == player.position,
            Player.player_id != player_id,
            func.coalesce(PlayerStats.minutes, 0) >= 270,
            PlayerStats.now_cost.between(price - 1.0, price + 1.0),
        )
    ).all()

    candidates = []
    for p, st in rows:
        cost = st.now_cost or 0
        ppm = round((st.total_points or 0) / cost, 1) if cost else 0.0
        ease = fixture_ease(p.team_code)
        minutes = st.minutes or 0
        xgi90 = (
            round(((st.expected_goals or 0) + (st.expected_assists or 0)) / minutes * 90, 2)
            if minutes
            else 0.0
        )
        set_pieces = (
            "penalties"
            if st.penalties_order == 1
            else "corners"
            if st.corners_and_indirect_freekicks_order == 1
            else None
        )
        setpiece_bonus = (
            1.0 if set_pieces == "penalties" else 0.5 if set_pieces == "corners" else 0.0
        )
        starts_share = round(min(1.0, (st.starts or 0) / gw), 2) if gw else 0.0
        defcon90 = (
            (st.defensive_contribution_per_90 or 0)
            if p.position in ("Defender", "Midfielder")
            else 0.0
        )
        score = round(
            2 * xgi90
            + (st.points_per_game or 0)
            + 0.5 * (st.form or 0)
            + (ease or 0)
            + setpiece_bonus
            + starts_share * 2
            + defcon90 * 0.3,
            2,
        )
        value = round(score / cost, 2) if cost else 0.0
        candidates.append(
            {
                "player_id": p.player_id,
                "web_name": p.web_name,
                "team_code": p.team_code,
                "team_name": team_names.get(p.team_code),
                "position": p.position,
                "photo_url": player_photo_url(p.player_code),
                "now_cost": cost,
                "total_points": st.total_points,
                "points_per_game": st.points_per_game,
                "form": st.form,
                "ppm": ppm,
                "xgi_per_90": xgi90,
                "set_pieces": set_pieces,
                "starts_share": starts_share,
                "defcon_per_90": defcon90 or None,
                "fixture_ease": ease,
                "score": score,
                "value": value,
            }
        )
    candidates.sort(key=lambda r: r["value"], reverse=True)
    return {
        "season": season,
        "player": {
            "player_id": player.player_id,
            "web_name": player.web_name,
            "position": player.position,
            "now_cost": price,
            "points_per_game": base.points_per_game if base else None,
            "ppm": round((base.total_points or 0) / price, 1) if base and price else None,
        },
        "similar": candidates[:limit],
    }


# ---------------------------------------------------------------------------
# Admin
# ---------------------------------------------------------------------------


@admin.post("/refresh", status_code=202)
def force_refresh(background: BackgroundTasks):
    background.add_task(refresh, True)
    return {"status": "scheduled"}


@admin.get("/ingestions")
def ingestions(limit: int = Query(20, ge=1, le=200), db: Session = Depends(get_db)):
    rows = db.scalars(select(IngestionRun).order_by(IngestionRun.id.desc()).limit(limit)).all()
    return {"ingestions": [_row(r) for r in rows]}
