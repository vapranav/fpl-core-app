"""ensure_schema: additive drift is repaired, existing data survives."""

import pytest
from sqlalchemy import Column, Float, Integer, text
from sqlalchemy.exc import OperationalError

from app.db import Base, SessionLocal, engine
from app.migrations import ensure_schema
from app.models import Gameweek


def test_ensure_schema_adds_missing_column():
    """Simulate prod drift: a table created before the model grew a column."""
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE IF NOT EXISTS _drift (id INTEGER PRIMARY KEY)"))
        conn.execute(text("INSERT OR IGNORE INTO _drift VALUES (1)"))

    class Drifted(Base):
        __tablename__ = "_drift"
        id = Column(Integer, primary_key=True)
        new_col = Column(Float)

    with pytest.raises(OperationalError, match="no such column"):
        with engine.connect() as conn:
            conn.execute(text("SELECT new_col FROM _drift"))

    ensure_schema()

    with engine.connect() as conn:
        value = conn.execute(text("SELECT new_col FROM _drift WHERE id = 1")).scalar()
        assert value is None  # column exists, pre-existing rows get NULL
    with engine.begin() as conn:
        conn.execute(text("DROP TABLE _drift"))


def test_ensure_schema_is_idempotent_and_safe():
    ensure_schema()
    ensure_schema()  # second run must not fail or duplicate
    # real tables still query fine afterwards
    with SessionLocal() as db:
        db.query(Gameweek).first()
