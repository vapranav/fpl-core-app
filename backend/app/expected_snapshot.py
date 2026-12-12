"""Expected points vs actual points, per gameweek.

FPL only publishes expected points (``ep_next`` / ``ep_this``) for the
upcoming gameweek and overwrites them as the season moves on, so to compare
them with what a team actually scored we save them ourselves:

- ``snapshot()`` runs every few minutes (scheduler.py). From a day before a
  gameweek's deadline until its first kickoff it overwrites that gameweek's
  rows, so the last saved values are the ones just before kickoff. Before the
  deadline the upcoming gameweek's figure is ``ep_next`` (what Pick Team
  shows); between the deadline and the first kickoff FPL has moved that
  gameweek to "current", and its figure is ``ep_this``.
- ``build_review()`` combines a manager's final picks (public once the
  deadline has passed) with the snapshot and with the points actually scored.

Only per-player figures are stored; nothing about any manager.
"""

import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .db import SessionLocal
from .fpl_client import get_bootstrap, get_fixtures
from .models import ExpectedPointsSnapshot

log = logging.getLogger("fpl.expected")

# start saving this long before the deadline, so a missed tick or two near
# kickoff still leaves a recent snapshot
WINDOW = timedelta(hours=24)


def _parse(ts: str | None) -> datetime | None:
    if not ts:
        return None
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))


def season_of(events: list[dict]) -> str | None:
    """'2026-2027' style season from the first gameweek's deadline."""
    first = _parse(events[0].get("deadline_time")) if events else None
    return f"{first.year}-{first.year + 1}" if first else None


def first_kickoffs(fixtures: list[dict]) -> dict[int, datetime]:
    """gameweek -> its earliest kickoff."""
    out: dict[int, datetime] = {}
    for f in fixtures:
        gw, ko = f.get("event"), _parse(f.get("kickoff_time"))
        if gw is None or ko is None:
            continue
        if gw not in out or ko < out[gw]:
            out[gw] = ko
    return out


def snapshot_target(
    events: list[dict], kickoffs: dict[int, datetime], now: datetime
) -> tuple[int, str] | None:
    """(gameweek, bootstrap field) to save right now, or None.

    The target is the first gameweek whose first match hasn't kicked off, and
    only from WINDOW before its deadline.
    """
    for ev in sorted(events, key=lambda e: e["id"]):
        ko = kickoffs.get(ev["id"])
        if ev.get("finished") or ko is None or now >= ko:
            continue
        deadline = _parse(ev.get("deadline_time"))
        if deadline is None or now < deadline - WINDOW:
            return None
        if ev.get("is_current"):
            return ev["id"], "ep_this"
        if ev.get("is_next"):
            return ev["id"], "ep_next"
        return None
    return None


def _float(v) -> float | None:
    try:
        return None if v is None else float(v)
    except (TypeError, ValueError):
        return None


def save_snapshot(db: Session, bootstrap: dict, fixtures: list[dict], now: datetime) -> int:
    """Saves (replaces) the target gameweek's expected points; returns rows written."""
    events = bootstrap.get("events", [])
    season = season_of(events)
    target = snapshot_target(events, first_kickoffs(fixtures), now)
    if season is None or target is None:
        return 0
    gw, field = target
    captured = now.astimezone(UTC).replace(tzinfo=None)
    rows = [
        {
            "season": season,
            "event": gw,
            "element": p["id"],
            "ep": _float(p.get(field)),
            "source": field,
            "captured_at": captured,
        }
        for p in bootstrap.get("elements", [])
    ]
    if not rows:
        return 0
    db.execute(
        delete(ExpectedPointsSnapshot).where(
            ExpectedPointsSnapshot.season == season, ExpectedPointsSnapshot.event == gw
        )
    )
    db.bulk_insert_mappings(ExpectedPointsSnapshot, rows)
    db.commit()
    return len(rows)


def snapshot() -> int:
    """Scheduler entry point: fetch FPL's figures and save them if in the window."""
    now = datetime.now(UTC)
    _, bootstrap = get_bootstrap()
    fixtures = get_fixtures()
    with SessionLocal() as db:
        n = save_snapshot(db, bootstrap, fixtures, now)
    if n:
        log.info("saved expected points for %d players", n)
    return n


# ---- review ----------------------------------------------------------------


def snapshot_events(
    db: Session, season: str
) -> dict[int, tuple[dict[int, float | None], datetime, str]]:
    """gameweek -> ({element: ep}, captured_at, source) for a season."""
    out: dict[int, tuple[dict[int, float | None], datetime, str]] = {}
    for r in db.execute(
        select(ExpectedPointsSnapshot).where(ExpectedPointsSnapshot.season == season)
    ).scalars():
        eps, captured, source = out.setdefault(r.event, ({}, r.captured_at, r.source))
        eps[r.element] = r.ep
    return out


def review_gameweek(picks_data: dict, eps: dict[int, float | None], live: dict[int, dict]) -> dict:
    """Expected vs actual for one manager's gameweek.

    Expected mirrors Pick Team: the starting XI's expected points, the captain
    counted twice (three times on Triple Captain), the bench only on Bench
    Boost. Actual is what FPL scored, automatic subs and vice-captaincy
    included, before transfer hits.
    """
    chip = picks_data.get("active_chip")
    cap_mult = 3 if chip == "3xc" else 2
    raw = picks_data.get("picks", [])
    players = []
    for pk in raw:
        starter = pk["position"] <= 11
        planned = (cap_mult if pk["is_captain"] else 1) if starter or chip == "bboost" else 0
        ep = eps.get(pk["element"])
        stats = live.get(pk["element"])
        pts = stats.get("total_points") if stats else None
        players.append(
            {
                "element": pk["element"],
                "squad_position": pk["position"],
                "is_captain": pk["is_captain"],
                "is_vice_captain": pk["is_vice_captain"],
                "ep": ep,
                "expected": (ep or 0) * planned,
                "planned_multiplier": planned,
                "multiplier": pk["multiplier"],
                "points": pts,
                "actual": None if pts is None else pts * pk["multiplier"],
                "minutes": stats.get("minutes") if stats else None,
            }
        )

    history = picks_data.get("entry_history", {})
    actual = history.get("points")
    # entry_history lags mid-gameweek; the live feed is current
    if players and all(p["actual"] is not None for p in players):
        actual = sum(p["actual"] for p in players)
    return {
        "expected": round(sum(p["expected"] for p in players), 1),
        "actual": actual,
        "transfer_cost": history.get("event_transfers_cost") or 0,
        "active_chip": chip,
        "players": players,
    }
