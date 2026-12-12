# AGENT.md — getting an agent productive in this repo

Read this first. It is the shortest accurate path from zero to a green PR.

## What this is

FPL Core: Fantasy Premier League analytics. **FastAPI + SQLAlchemy + SQLite**
backend (`backend/`) ingesting the
[FPL-Core-Insights](https://github.com/olbauday/FPL-Core-Insights) dataset
twice daily; **Next.js 16 (App Router, TS, Tailwind)** frontend (`frontend/`).
Prod: backend on Fly.io (single machine + 1GB volume), frontend on Vercel.

## Commands that matter

```bash
# backend (Python >= 3.12)
cd backend
python3.12 -m venv ../.venv && ../.venv/bin/pip install -r requirements-dev.txt
../.venv/bin/uvicorn app.main:app --reload          # :8000/docs
../.venv/bin/python -m pytest -q                    # tests (no network)
../.venv/bin/ruff check app tests                   # lint
../.venv/bin/ruff format app tests                  # format

# frontend (Node >= 22)
cd frontend
cp .env.example .env.local                          # NEXT_PUBLIC_API_URL=http://localhost:8000
npm install && npm run dev                          # :3000
npm run lint && npm run format && npm run typecheck # eslint / prettier / next typegen + tsc
```

`requirements-dev.txt` ⊃ `requirements.txt` — new imports go in **both**
(a dev-only import crashes the Docker image on boot; this really happened).

## Non-negotiables

1. **PRs only.** Never push to `main`. Never merge without the user's
   explicit approval.
2. **Backend deploys happen only via GitHub releases** (`deploy.yml`).
   Never `fly deploy` from a working tree — it may be stale.
3. **CI must be green:** backend-lint, pytest, frontend-lint, Vercel preview.
4. **No secrets in the repo.** Tokens live in `fly secrets` / GitHub
   secrets. `.dev-certs/` is gitignored (corporate proxy CAs).
5. New endpoints need tests. Visual changes need browser verification.

## Architecture invariants (don't break these)

- **The DB is a rebuildable cache of the GitHub dataset.** Every table is
  keyed by `season` + a natural id; ETL does delete-by-season + bulk insert,
  idempotently. Never write migrations that lose data irreversibly.
- `create_all` never alters tables: **`ensure_schema()` runs at startup**
  and applies *additive* `ALTER TABLE ADD COLUMN` idempotently. Model
  changes that aren't additive (types, PKs) require a volume reset — flag
  them explicitly in your PR.
- SQLite uses **WAL + busy_timeout** — the ETL writes while reads continue.
  Don't disable this.
- Images are never stored: `player_code` / `team_code` → official PL CDN
  URLs. Player photos use the `premierleague25/photos/players/110x140/{code}.png`
  path — the old `premierleague/photos/.../p{code}.png` one misses ~40% of
  current players.
- Public FPL manager features use **unauthenticated** official endpoints;
  entry ids live in the browser. Owner-only features use the user's FPL
  sign-in: the access token travels per request (`X-FPL-Token`) and the
  backend never stores it; the OIDC refresh token stays in the browser and
  is renewed directly with account.premierleague.com
  (`frontend/components/fpl-token.ts`), never via our API. Never handle FPL
  passwords: FPL's login (PingOne) only redirects back to its own site.

## Dataset landmines (each one cost us a prod incident)

- `playerstats.csv` = **cumulative snapshot history** (~1 row/player/GW).
  "Current" stats = latest-GW row.
- Per-GW `matches.csv` is **GW-scoped**, not cumulative. Full-season PL
  fixtures live under `By Tournament/Premier League/GW{n}/`.
- `match_id` is a **string slug** in current seasons, integer in legacy.
- **Elo is NULL** in `teams` and future fixtures — derive from each team's
  latest finished match.
- Datetimes are **naive UTC** — pin `Z` when parsing; render via the
  `LocalTime` component (user's tz), never `toLocaleString` server-side.
- `shots.csv` often has empty `player_name` — resolve via `player_id`.
- Two dataset layouts (current `By Gameweek/` vs legacy per-name subdirs) —
  the ETL and the test fixture repo cover both; keep them in sync.
- Timeline files (`shots`, `momentum`, `xg_by_minute`) may be absent per
  GW/match — return empty arrays, render empty states.

## Testing conventions

`backend/tests/conftest.py` holds a **fixture mini-repo** mirroring both
dataset layouts; the ETL runs against it with network calls monkeypatched.
When you add fixture players, give them distinct deterministic values and
update the ripple assertions (counts, orderings) — search the test files
for every count before changing fixture data.

## Preview environments (for context, usually not your concern)

Every PR gets an isolated seeded backend on Fly (`fpl-core-api-pr-N`) + a
Vercel frontend pointed at it; the bot comments the URLs; the app is
destroyed on PR close. PR workflows run the branch's copy of the workflow
file — if you change `preview.yml`, the PR testing it must contain the change.

## Debugging playbook

| Symptom | Where to look |
|---|---|
| `no such column: X` in prod | schema drift → `ensure_schema()` fixes at next deploy; manual: `fly ssh console -a fpl-core-api` and ALTER |
| `database is locked` | should not happen since WAL; check it's deployed |
| Machine stopped / 5-min trials | trial org without card — stops are `requested_stop=true` in `fly machine status <id>` event logs |
| CORS error in a preview | origin must match `allow_origin_regex` in `backend/app/main.py` (both Vercel URL shapes) |
| `fly logs -a fpl-core-api` | first stop for any prod error |
| Scheduler missed a run | machine was stopped (trial) — check `fly status` and ingestion log `/api/admin/ingestions` |

## Adding a feature (checklist)

Model (season+id PK, Float stats, `_DELETE_ORDER`) → ETL load (idempotent)
→ endpoint (typed `Query` params) → fixture-repo tests → typed client in
`frontend/lib/api.ts` → page (theme tokens, `LocalTime`, `PlayerPhoto`,
shared `Select`) → navbar/home links → PR with tests + screenshots.
Full detail: [CONTRIBUTING.md](CONTRIBUTING.md).
