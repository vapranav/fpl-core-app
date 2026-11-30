"""Startup schema drift repair.

SQLAlchemy's create_all never alters existing tables, so when a model gains
a column, long-lived SQLite files (the Fly volume) drift and every query
fails with 'no such column' — as happened in prod with player_stats.
penalties_order. The DB is a disposable cache, but rebuilding it on every
model change is wasteful and loses ingestion history, so instead we run
idempotent additive ALTERs at startup.

Scope: additive columns only. Type/PK changes are intentionally out of
scope — those are rare and better handled by resetting the volume.
"""

import logging

from sqlalchemy import text

from .db import Base, engine

log = logging.getLogger("fpl.migrations")


def ensure_schema() -> None:
    with engine.begin() as conn:
        for table in Base.metadata.tables.values():
            existing = {row[1] for row in conn.execute(text(f"PRAGMA table_info({table.name})"))}
            if not existing:
                continue  # table doesn't exist yet; create_all will make it
            for col in table.columns:
                if col.name not in existing:
                    coltype = col.type.compile(conn.dialect)
                    conn.execute(text(f"ALTER TABLE {table.name} ADD COLUMN {col.name} {coltype}"))
                    log.info("schema drift fixed: %s.%s", table.name, col.name)
