"""SQLite locking behavior: reads must survive a concurrent writer."""

import sqlite3
import threading
import time

from sqlalchemy import text

from app.db import engine


def test_reads_during_ingest_write_do_not_fail():
    """A long write transaction must not produce 'database is locked' 500s.

    WAL + busy_timeout mean the read either sees pre-write data or waits,
    but never raises OperationalError.
    """
    with engine.connect() as conn:
        conn.execute(text("CREATE TABLE IF NOT EXISTS _lock_test (id INTEGER)"))
        conn.execute(text("DELETE FROM _lock_test"))
        conn.execute(text("INSERT INTO _lock_test VALUES (1)"))
        conn.commit()

    stop = threading.Event()
    errors = []

    def writer():
        raw = sqlite3.connect(engine.url.database, timeout=0)
        raw.execute("BEGIN IMMEDIATE")
        raw.execute("INSERT INTO _lock_test VALUES (2)")
        stop.wait(1.5)  # hold the write lock
        raw.rollback()
        raw.close()

    def reader():
        try:
            with engine.connect() as conn:
                rows = conn.execute(text("SELECT COUNT(*) FROM _lock_test")).scalar()
                assert rows >= 1
        except Exception as e:  # noqa: BLE001 - record for assertion
            errors.append(e)

    t = threading.Thread(target=writer)
    t.start()
    time.sleep(0.2)  # writer has the lock before the reader tries
    stop.set()
    reader()
    t.join()
    assert errors == []

    with engine.connect() as conn:
        conn.execute(text("DROP TABLE IF EXISTS _lock_test"))
        conn.commit()


def test_wal_mode_enabled():
    with engine.connect() as conn:
        mode = conn.execute(text("PRAGMA journal_mode")).scalar()
        assert mode.lower() == "wal"
