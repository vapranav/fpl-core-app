"""Expected-points snapshots and the expected-vs-actual review (FPL mocked)."""

from datetime import UTC, datetime
from unittest import mock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app import etl
from app.db import Base, SessionLocal, engine
from app.expected_snapshot import first_kickoffs, review_gameweek, save_snapshot, snapshot_target
from app.main import app
from app.models import ExpectedPointsSnapshot

EVENTS = [
    {"id": 1, "deadline_time": "2099-08-01T10:00:00Z", "finished": True},
    {"id": 2, "deadline_time": "2099-08-08T10:00:00Z", "finished": False, "is_next": True},
    {"id": 3, "deadline_time": "2099-08-15T10:00:00Z", "finished": False},
]
FIXTURES = [
    {"event": 2, "kickoff_time": "2099-08-08T14:00:00Z"},
    {"event": 2, "kickoff_time": "2099-08-08T11:30:00Z"},  # the first kickoff
    {"event": 3, "kickoff_time": "2099-08-15T11:30:00Z"},
]
KICKOFFS = first_kickoffs(FIXTURES)


def at(ts: str) -> datetime:
    return datetime.fromisoformat(ts).replace(tzinfo=UTC)


def test_first_kickoff_is_the_earliest():
    assert KICKOFFS[2] == at("2099-08-08T11:30:00")


@pytest.mark.parametrize(
    ("now", "events", "expected"),
    [
        # more than a day before the deadline: nothing yet
        ("2099-08-06T09:00:00", EVENTS, None),
        # within a day of the deadline: Pick Team's figure
        ("2099-08-07T12:00:00", EVENTS, (2, "ep_next")),
        # deadline passed, FPL made GW2 current, no kickoff yet: ep_this
        (
            "2099-08-08T10:30:00",
            [
                EVENTS[0],
                {**EVENTS[1], "is_next": False, "is_current": True},
                {**EVENTS[2], "is_next": True},
            ],
            (2, "ep_this"),
        ),
        # GW2 has kicked off: its snapshot is final; GW3 is days away
        (
            "2099-08-08T12:00:00",
            [
                EVENTS[0],
                {**EVENTS[1], "is_next": False, "is_current": True},
                {**EVENTS[2], "is_next": True},
            ],
            None,
        ),
    ],
)
def test_snapshot_target(now, events, expected):
    assert snapshot_target(events, KICKOFFS, at(now)) == expected


def _bootstrap(ep: str, field: str = "ep_next", events=EVENTS) -> dict:
    return {
        "events": events,
        "elements": [{"id": 1, field: ep}, {"id": 2, field: "3.0"}, {"id": 3, field: None}],
    }


@pytest.fixture()
def db():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with SessionLocal() as s:
        yield s


def test_save_snapshot_overwrites_until_kickoff(db):
    assert save_snapshot(db, _bootstrap("5.0"), FIXTURES, at("2099-08-07T12:00:00")) == 3
    assert save_snapshot(db, _bootstrap("6.5"), FIXTURES, at("2099-08-08T09:55:00")) == 3
    # after the first kickoff nothing changes any more
    assert save_snapshot(db, _bootstrap("9.9"), FIXTURES, at("2099-08-08T11:31:00")) == 0

    rows = {r.element: r for r in db.execute(select(ExpectedPointsSnapshot)).scalars()}
    assert len(rows) == 3
    assert rows[1].ep == 6.5 and rows[1].event == 2 and rows[1].season == "2099-2100"
    assert rows[3].ep is None
    assert rows[1].captured_at == datetime(2099, 8, 8, 9, 55)


def test_etl_refresh_keeps_snapshots(db, fixture_repo):
    save_snapshot(db, _bootstrap("5.0"), FIXTURES, at("2099-08-07T12:00:00"))
    with (
        mock.patch.object(etl, "_latest_commit_sha", return_value="testsha-expected"),
        mock.patch.object(etl, "_download_tarball", lambda dest: dest.write_text("x")),
        mock.patch.object(etl, "_extract", return_value=fixture_repo),
    ):
        etl.refresh(force=True)
    assert db.execute(select(func.count()).select_from(ExpectedPointsSnapshot)).scalar() == 3


PICKS = {
    "picks": [
        {
            "element": 1,
            "position": 1,
            "is_captain": True,
            "is_vice_captain": False,
            "multiplier": 2,
        },
        {
            "element": 2,
            "position": 2,
            "is_captain": False,
            "is_vice_captain": True,
            "multiplier": 1,
        },
        {
            "element": 3,
            "position": 12,
            "is_captain": False,
            "is_vice_captain": False,
            "multiplier": 0,
        },
    ],
    "active_chip": None,
    "entry_history": {"points": 20, "event_transfers_cost": 4},
}
EPS = {1: 5.0, 2: 3.0, 3: 2.0}


def test_review_counts_captain_twice_and_skips_bench():
    r = review_gameweek(PICKS, EPS, {})
    assert r["expected"] == 13.0  # 5*2 + 3; the bench doesn't count
    assert r["actual"] == 20  # no live feed: FPL's settled total
    assert r["transfer_cost"] == 4
    bench = next(p for p in r["players"] if p["element"] == 3)
    assert bench["planned_multiplier"] == 0 and bench["expected"] == 0


def test_review_chips_and_live_points():
    live = {1: {"total_points": 7, "minutes": 90}, 2: {"total_points": 2}, 3: {"total_points": 6}}
    tc = review_gameweek({**PICKS, "active_chip": "3xc"}, EPS, live)
    assert tc["expected"] == 18.0  # 5*3 + 3
    assert tc["actual"] == 7 * 2 + 2  # live feed, with FPL's own multipliers
    bb = review_gameweek({**PICKS, "active_chip": "bboost"}, EPS, live)
    assert bb["expected"] == 15.0  # 5*2 + 3 + 2


@pytest.fixture()
def client(fixture_repo):
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with (
        mock.patch.object(etl, "_latest_commit_sha", return_value="testsha-expected"),
        mock.patch.object(etl, "_download_tarball", lambda dest: dest.write_text("x")),
        mock.patch.object(etl, "_extract", return_value=fixture_repo),
    ):
        etl.refresh(force=True)
    events = [
        {**EVENTS[0]},
        {**EVENTS[1], "is_next": False, "is_current": True},
        {**EVENTS[2], "is_next": True},
    ]
    with SessionLocal() as s:
        save_snapshot(s, _bootstrap("5.0"), FIXTURES, at("2099-08-07T12:00:00"))
        # GW3's snapshot exists but its deadline hasn't passed: not reviewed yet
        save_snapshot(
            s,
            {**_bootstrap("4.0", events=[EVENTS[0], events[1], {**EVENTS[2], "is_next": True}])},
            [{"event": 2, "kickoff_time": "2099-08-08T11:30:00Z"}, FIXTURES[2]],
            at("2099-08-14T12:00:00"),
        )
    with (
        mock.patch(
            "app.routers.get_entry",
            side_effect=lambda e: {"id": e, "name": "Test FC"} if e == 7 else None,
        ),
        mock.patch(
            "app.routers.get_bootstrap", return_value=(datetime.now(UTC), {"events": events})
        ),
        mock.patch("app.routers.get_picks", side_effect=lambda e, gw: PICKS if gw == 2 else None),
        mock.patch("app.routers.get_event_live", return_value=None),
    ):
        yield TestClient(app)


def test_expected_vs_actual_endpoint(client):
    data = client.get("/api/manager/7/expected-vs-actual").json()
    assert data["team_name"] == "Test FC"
    assert [g["event"] for g in data["gameweeks"]] == [2]
    gw = data["gameweeks"][0]
    assert gw["expected"] == 13.0 and gw["actual"] == 20
    assert gw["source"] == "ep_next" and gw["finished"] is False
    names = {p["element"]: p["web_name"] for p in gw["players"]}
    assert names[1] == "Striker"


def test_expected_vs_actual_unknown_manager(client):
    assert client.get("/api/manager/8/expected-vs-actual").status_code == 404
