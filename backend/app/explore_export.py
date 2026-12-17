"""Export analytics datasets as Parquet files for the in-browser DuckDB explorer.

After each successful ingestion the whitelisted datasets are dumped to Parquet
under ``settings.explore_data_dir`` and served read-only. All querying then
happens client-side in DuckDB-WASM — no whitelist needed, because the query
runs on the user's own machine.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path

import pandas as pd
from sqlalchemy import text
from sqlalchemy.engine import Engine

log = logging.getLogger("fpl_core.explore_export")

# dataset -> SQL (sqlite). Everything denormalized: the browser gets one flat,
# typed table per dataset, no joins needed client-side.
QUERIES: dict[str, str] = {
    "players_current": """
        SELECT s.*, p.web_name, p.first_name, p.second_name, p.position
        FROM player_stats s
        JOIN (
            SELECT season, id, MAX(gw) AS max_gw
            FROM player_stats GROUP BY season, id
        ) latest ON latest.season = s.season AND latest.id = s.id AND latest.max_gw = s.gw
        JOIN players p ON p.season = s.season AND p.player_id = s.id
        WHERE s.season = :season
    """,
    "player_gameweeks": """
        SELECT g.*, p.position
        FROM player_gameweek_stats g
        JOIN players p ON p.season = g.season AND p.player_id = g.id
        WHERE g.season = :season
    """,
    "player_matches": """
        SELECT m.*, p.web_name, p.position, p.team_code AS player_team_code,
               mx.gameweek AS fixture_gw, mx.kickoff_time AS fixture_kickoff,
               mx.home_team AS fixture_home_team, mx.away_team AS fixture_away_team,
               mx.home_score AS fixture_home_score, mx.away_score AS fixture_away_score,
               mx.home_team_elo AS fixture_home_elo, mx.away_team_elo AS fixture_away_elo,
               mx.finished AS fixture_finished
        FROM player_match_stats m
        JOIN players p ON p.season = m.season AND p.player_id = m.player_id
        LEFT JOIN matches mx ON mx.season = m.season AND mx.match_id = m.match_id
        WHERE m.season = :season
    """,
    "matches": """
        SELECT * FROM matches WHERE season = :season
    """,
    "fixtures": """
        SELECT * FROM fixtures WHERE season = :season
    """,
}


def export_explore_data(engine: Engine, out_dir: Path) -> dict:
    """Write one Parquet file per (dataset, season) + a manifest. Returns the manifest."""
    out_dir.mkdir(parents=True, exist_ok=True)
    with engine.connect() as conn:
        seasons = [
            r[0] for r in conn.execute(text("SELECT DISTINCT season FROM players ORDER BY season"))
        ]
        files = []
        for season in seasons:
            for dataset, sql in QUERIES.items():
                df = pd.read_sql(text(sql), conn, params={"season": season})
                if df.empty:
                    continue
                name = f"{dataset}_{season}.parquet"
                df.to_parquet(out_dir / name, index=False)
                files.append(
                    {
                        "name": name,
                        "dataset": dataset,
                        "season": season,
                        "rows": len(df),
                        "bytes": (out_dir / name).stat().st_size,
                        "url": f"/api/explore/files/{name}",
                    }
                )
    manifest = {
        "generated_at": datetime.now(UTC).isoformat(),
        "files": files,
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest))
    log.info("explorer export: %d files -> %s", len(files), out_dir)
    return manifest
