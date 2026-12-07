"""Self-service data explorer: whitelisted queries over the dataset.

Security model: user input only ever names *fields* from a fixed allowlist.
Every name maps to a real SQLAlchemy column in code — nothing user-provided
reaches SQL as text, so injection is impossible by construction.

Datasets are defined as base SELECTs with labeled columns; filtering,
grouping and ordering then happen uniformly on the subquery.
"""

from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import Boolean, Float, Integer, func, select
from sqlalchemy.orm import Session

from .models import Match, Player, PlayerGameweekStats, PlayerMatchStats, PlayerStats, Team
from .queries import latest_gw as _latest_gw

# stats worth exploring (subset of the full playerstats column set)
_STAT_FIELDS = [
    "now_cost",
    "selected_by_percent",
    "total_points",
    "event_points",
    "points_per_game",
    "bonus",
    "bps",
    "form",
    "expected_goals",
    "expected_assists",
    "expected_goal_involvements",
    "expected_goals_conceded",
    "expected_goals_per_90",
    "expected_assists_per_90",
    "ict_index",
    "influence",
    "creativity",
    "threat",
    "starts",
    "minutes",
    "goals_scored",
    "assists",
    "clean_sheets",
    "goals_conceded",
    "own_goals",
    "penalties_saved",
    "penalties_missed",
    "yellow_cards",
    "red_cards",
    "saves",
    "defensive_contribution",
    "defensive_contribution_per_90",
    "penalties_order",
    "corners_and_indirect_freekicks_order",
]

_MATCH_STAT_FIELDS = [
    "gw",
    "minutes_played",
    "goals",
    "assists",
    "xg",
    "xa",
    "xgot",
    "total_shots",
    "shots_on_target",
    "chances_created",
    "tackles",
    "tackles_won",
    "interceptions",
    "clearances",
    "blocks",
    "recoveries",
    "saves",
    "goals_conceded",
    "fouls_committed",
    "offsides",
    "touches",
    "touches_opposition_box",
    "accurate_passes",
    "accurate_crosses",
]

_MATCH_FIELDS = [
    "gameweek",
    "kickoff_time",
    "home_team",
    "away_team",
    "home_score",
    "away_score",
    "home_team_elo",
    "away_team_elo",
    "finished",
    "home_expected_goals_xg",
    "away_expected_goals_xg",
    "home_possession",
    "away_possession",
    "home_total_shots",
    "away_total_shots",
    "home_shots_on_target",
    "away_shots_on_target",
    "home_big_chances",
    "away_big_chances",
    "home_corners",
    "away_corners",
]


def _ds_players_current(db: Session, season: str):
    gw = _latest_gw(db, season)
    cols = [
        Player.web_name.label("web_name"),
        Player.position.label("position"),
        Team.name.label("team_name"),
        Team.code.label("team_code"),
        Team.elo.label("team_elo"),
        *[getattr(PlayerStats, c).label(c) for c in _STAT_FIELDS],
    ]
    return (
        select(*cols)
        .join(
            PlayerStats,
            (PlayerStats.season == Player.season)
            & (PlayerStats.id == Player.player_id)
            & (PlayerStats.gw == gw),
        )
        .join(Team, (Team.season == Player.season) & (Team.code == Player.team_code))
        .where(Player.season == season)
    )


def _ds_player_gameweeks(db: Session, season: str):
    PGW = PlayerGameweekStats
    cols = [
        PGW.gw.label("gw"),
        PGW.web_name.label("web_name"),
        Player.position.label("position"),
        Team.name.label("team_name"),
        *[getattr(PGW, c).label(c) for c in _STAT_FIELDS],
    ]
    return (
        select(*cols)
        .join(Player, (Player.season == PGW.season) & (Player.player_id == PGW.id))
        .join(Team, (Team.season == PGW.season) & (Team.code == Player.team_code))
        .where(PGW.season == season)
    )


def _ds_player_matches(db: Session, season: str):
    PMS = PlayerMatchStats
    cols = [
        PMS.match_id.label("match_id"),
        Player.web_name.label("web_name"),
        Player.position.label("position"),
        Team.name.label("team_name"),
        *[getattr(PMS, c).label(c) for c in _MATCH_STAT_FIELDS],
    ]
    return (
        select(*cols)
        .join(Player, (Player.season == PMS.season) & (Player.player_id == PMS.player_id))
        .join(Team, (Team.season == PMS.season) & (Team.code == Player.team_code))
        .where(PMS.season == season)
    )


def _ds_matches(db: Session, season: str):
    cols = [
        Match.match_id.label("match_id"),
        *[getattr(Match, c).label(c) for c in _MATCH_FIELDS],
    ]
    return select(*cols).where(Match.season == season)


DATASETS = {
    "players_current": _ds_players_current,
    "player_gameweeks": _ds_player_gameweeks,
    "player_matches": _ds_player_matches,
    "matches": _ds_matches,
}


class ExploreFilter(BaseModel):
    field: str
    op: Literal["eq", "ne", "gt", "gte", "lt", "lte", "in"]
    value: float | str | list[float | str]


class ExploreRequest(BaseModel):
    dataset: Literal["players_current", "player_gameweeks", "player_matches", "matches"]
    season: str | None = None
    fields: list[str] | None = None
    filters: list[ExploreFilter] = []
    group_by: str | None = None
    aggregations: dict[str, Literal["sum", "avg", "min", "max", "count"]] = {}
    order_by: str | None = None
    order: Literal["asc", "desc"] = "desc"
    limit: int = Field(1000, ge=1, le=5000)


_OPS = {
    "eq": lambda c, v: c == v,
    "ne": lambda c, v: c != v,
    "gt": lambda c, v: c > v,
    "gte": lambda c, v: c >= v,
    "lt": lambda c, v: c < v,
    "lte": lambda c, v: c <= v,
    "in": lambda c, v: c.in_(v),
}

_AGGS = {"sum": func.sum, "avg": func.avg, "min": func.min, "max": func.max, "count": func.count}


def run_explore(db: Session, season: str, req: ExploreRequest) -> dict:
    sub = DATASETS[req.dataset](db, season).subquery()
    avail = set(sub.c.keys())

    # every user-named field must be a real column
    named = set(req.fields or []) | {f.field for f in req.filters} | set(req.aggregations)
    if req.group_by:
        named.add(req.group_by)
    if req.order_by:
        named.add(req.order_by)
    unknown = named - avail
    if unknown:
        raise HTTPException(422, f"unknown field(s) for {req.dataset}: {sorted(unknown)}")

    def coerce(col, v):
        if isinstance(col.type, (Float, Integer)):
            return float(v)
        if isinstance(col.type, Boolean):
            return v in (True, "true", "True", 1, "1")
        return str(v)

    # group + aggregate, or raw rows
    if req.group_by:
        group_col = sub.c[req.group_by]
        agg_cols = [_AGGS[agg](sub.c[f]).label(f"{agg}_{f}") for f, agg in req.aggregations.items()]
        if not agg_cols:
            raise HTTPException(422, "group_by requires at least one aggregation")
        q = select(group_col, *agg_cols).group_by(group_col)
    else:
        cols = [sub.c[f] for f in req.fields] if req.fields else list(sub.c)
        q = select(*cols)

    for flt in req.filters:
        col = sub.c[flt.field]
        v = flt.value
        if flt.op == "in":
            if not isinstance(v, list):
                raise HTTPException(422, "'in' requires a list value")
            v = [coerce(col, x) for x in v]
        else:
            if isinstance(v, list):
                raise HTTPException(422, f"'{flt.op}' takes a scalar value")
            v = coerce(col, v)
        q = q.where(_OPS[flt.op](col, v))

    if req.order_by:
        if req.group_by and req.order_by in req.aggregations:
            agg = req.aggregations[req.order_by]
            col = sub.c[req.order_by]
            oc = _AGGS[agg](col)
        else:
            oc = sub.c[req.order_by]
        q = q.order_by(oc.desc() if req.order == "desc" else oc.asc())

    rows = db.execute(q.limit(req.limit)).mappings().all()
    return {
        "season": season,
        "dataset": req.dataset,
        "count": len(rows),
        "rows": [dict(r) for r in rows],
    }
