"""Shared query helpers (season resolution)."""

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .models import Player, PlayerStats


def latest_season(db: Session) -> str:
    s = db.scalar(select(func.max(Player.season)))
    if s is None:
        raise HTTPException(503, "database is empty - ingestion has not run yet")
    return s


def resolve_season(db: Session, season: str | None) -> str:
    return season or latest_season(db)


def latest_gw(db: Session, season: str) -> int:
    """Highest GW present in the cumulative playerstats snapshots."""
    return db.scalar(select(func.max(PlayerStats.gw)).where(PlayerStats.season == season)) or 0
