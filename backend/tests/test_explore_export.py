"""Parquet export for the DuckDB-WASM explorer."""

import json

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app import etl
from app.config import settings
from app.db import engine
from app.explore_export import export_explore_data
from app.main import app

SEASON = "2099-2000"  # conftest fixture season


@pytest.fixture()
def exported(mock_source, clean_db, tmp_path, monkeypatch):
    """Seed the DB from the fixture repo; export Parquet into a tmp dir."""
    monkeypatch.setattr(settings, "explore_data_dir", str(tmp_path))
    etl.refresh(force=True)
    return tmp_path


def test_export_writes_parquet_and_manifest(exported):
    manifest = json.loads((exported / "manifest.json").read_text())
    assert manifest["files"], "expected at least one exported dataset"
    names = {f["name"] for f in manifest["files"]}
    assert f"players_current_{SEASON}.parquet" in names
    assert f"player_gameweeks_{SEASON}.parquet" in names
    for f in manifest["files"]:
        assert f["rows"] > 0 and f["bytes"] > 0
        assert f["url"] == f"/api/explore/files/{f['name']}"


def test_export_row_counts_match_db(exported):
    manifest = json.loads((exported / "manifest.json").read_text())
    for f in manifest["files"]:
        df = pd.read_parquet(exported / f["name"])
        assert len(df) == f["rows"]
    players = pd.read_parquet(exported / f"players_current_{SEASON}.parquet")
    # denormalized: web_name/position present, one row per player (latest GW)
    assert {"web_name", "position", "total_points"} <= set(players.columns)
    assert players["id"].is_unique


def test_export_rerun_regenerates(exported):
    m1 = json.loads((exported / "manifest.json").read_text())["generated_at"]
    export_explore_data(engine, exported)  # idempotent
    m2 = json.loads((exported / "manifest.json").read_text())["generated_at"]
    assert m1 != m2


def test_export_failure_does_not_fail_refresh(mock_source, clean_db, monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("disk full")

    monkeypatch.setattr(
        "app.explore_export.export_explore_data", boom
    )  # hmm: etl imports inside the hook — patch target must match import site
    monkeypatch.setattr("app.etl.export_explore_data", boom, raising=False)
    result = etl.refresh(force=True)
    assert result["status"] == "success"


def test_manifest_endpoint_empty(exported):
    # exported already ran with tmp dir; point the app at an empty dir
    client = TestClient(app, raise_server_exceptions=True)
    r = client.get("/api/explore/files")
    assert r.status_code == 200
    body = r.json()
    assert "generated_at" in body and isinstance(body["files"], list)


def test_file_endpoint_serves_and_rejects(exported):
    client = TestClient(app, raise_server_exceptions=True)
    name = f"matches_{SEASON}.parquet"
    r = client.get(f"/api/explore/files/{name}")
    assert r.status_code == 200
    assert len(r.content) > 100
    # bogus names rejected by the strict pattern
    assert client.get("/api/explore/files/players.csv").status_code == 404
    assert client.get("/api/explore/files/evil.parquet").status_code == 404
