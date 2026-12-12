import Image from "next/image";
import Link from "next/link";
import { FixtureStrip } from "@/components/fixture-strip";
import { PlayerPhoto } from "@/components/player-photo";
import { SearchBar } from "@/components/search-bar";
import { Select } from "@/components/select";
import { StatusChip } from "@/components/status-chip";
import {
  badgeUrl,
  getFdr,
  getPlayers,
  getTeams,
  POSITIONS,
  SORTABLE,
  type FdrFixture,
  type PlayersQuery,
  type PlayerStats,
} from "@/lib/api";

const PAGE_SIZE = 50;
const NEXT_FIXTURES = 5;

const CELLS: Record<string, (s: PlayerStats) => React.ReactNode> = {
  total_points: (s) => fmt(s.total_points, 0),
  form: (s) => fmt(s.form),
  now_cost: (s) => `£${fmt(s.now_cost)}m`,
  selected_by_percent: (s) => `${fmt(s.selected_by_percent)}%`,
  expected_goals: (s) => fmt(s.expected_goals),
  expected_assists: (s) => fmt(s.expected_assists),
  goals_scored: (s) => fmt(s.goals_scored, 0),
  assists: (s) => fmt(s.assists, 0),
  minutes: (s) => fmt(s.minutes, 0),
  defensive_contribution: (s) => fmt(s.defensive_contribution, 0),
  ict_index: (s) => fmt(s.ict_index),
  points_per_game: (s) => fmt(s.points_per_game),
  expected_goals_per_90: (s) => fmt(s.expected_goals_per_90 ?? null, 2),
  expected_assists_per_90: (s) => fmt(s.expected_assists_per_90 ?? null, 2),
  ict_index_per_90: (s) => fmt(s.ict_index_per_90 ?? null),
};

// season-total column -> its per-90 counterpart in the "Per 90" view
const PER_90: Record<string, { key: string; label: string }> = {
  expected_goals: { key: "expected_goals_per_90", label: "xG/90" },
  expected_assists: { key: "expected_assists_per_90", label: "xA/90" },
  ict_index: { key: "ict_index_per_90", label: "ICT/90" },
};
// matches the API: fewer minutes than this sort last on per-90 columns
const PER_90_MIN_MINUTES = 270;

function buildQuery(base: PlayersQuery, over: PlayersQuery): string {
  const merged: PlayersQuery = { ...base, ...over };
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) if (v) qs.set(k, String(v));
  const s = qs.toString();
  return s ? `?${s}` : "/players";
}

function fmt(v: number | null, digits = 1): string {
  return v === null || v === undefined ? "–" : v.toFixed(digits);
}

export default async function PlayersPage({
  searchParams,
}: {
  searchParams: Promise<PlayersQuery>;
}) {
  const sp = await searchParams;
  const query: PlayersQuery = {
    position: sp.position,
    team_code: sp.team_code,
    search: sp.search,
    status: sp.status,
    sort: sp.sort ?? "total_points",
    order: sp.order ?? "desc",
    limit: String(PAGE_SIZE),
    offset: sp.offset ?? "0",
    view: sp.view === "per90" ? "per90" : undefined,
  };
  const per90 = query.view === "per90";
  const columns = SORTABLE.map((c) =>
    per90 && PER_90[c.key] ? { ...c, ...PER_90[c.key] } : c,
  );
  // switching views keeps an xG/xA/ICT sort on the matching column
  const viewSort = (toPer90: boolean): string | undefined => {
    const entry = Object.entries(PER_90).find(
      ([total, p]) => query.sort === total || query.sort === p.key,
    );
    if (!entry) return query.sort;
    return toPer90 ? entry[1].key : entry[0];
  };

  const [data, teamsData, fdr] = await Promise.all([
    getPlayers(query),
    getTeams(sp.season),
    // live FPL data; the table still renders if it's unreachable
    getFdr().catch(() => null),
  ]);
  // team code -> its next few unplayed fixtures
  const upcoming = new Map<number, FdrFixture[]>(
    (fdr?.teams ?? []).map((t) => [
      t.code,
      t.fixtures.filter((f) => !f.finished).slice(0, NEXT_FIXTURES),
    ]),
  );
  const teams = [...teamsData.teams].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const offset = Number(query.offset);
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));

  return (
    <main className="mx-auto max-w-6xl p-4 sm:p-6">
      <header className="mb-6">
        <h1 className="font-display text-3xl font-bold tracking-tight">
          Players
        </h1>
        <p className="text-muted text-sm">
          Season {data.season} · {data.total} players
        </p>
      </header>

      <form method="GET" className="mb-4 flex flex-wrap items-center gap-2">
        <SearchBar defaultValue={query.search} />
        <Select name="position" defaultValue={query.position ?? ""} autoSubmit>
          <option value="">All positions</option>
          {POSITIONS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
        <Select
          name="team_code"
          defaultValue={query.team_code ?? ""}
          autoSubmit
        >
          <option value="">All teams</option>
          {teams.map((t) => (
            <option key={t.code} value={t.code}>
              {t.name}
            </option>
          ))}
        </Select>
        <Select name="status" defaultValue={query.status ?? ""} autoSubmit>
          <option value="">Any availability</option>
          <option value="a">Available</option>
          <option value="d">Doubtful</option>
          <option value="i">Injured</option>
          <option value="s">Suspended</option>
          <option value="u">Unavailable</option>
        </Select>
        <input type="hidden" name="sort" value={query.sort} />
        <input type="hidden" name="order" value={query.order} />
        {per90 && <input type="hidden" name="view" value="per90" />}
        <div
          role="group"
          aria-label="Stat view"
          className="border-border bg-surface flex rounded-md border p-0.5 text-sm"
        >
          {[
            { label: "Totals", on: !per90, view: undefined },
            { label: "Per 90", on: per90, view: "per90" },
          ].map((v) => (
            <Link
              key={v.label}
              href={buildQuery(query, {
                view: v.view,
                sort: viewSort(v.view === "per90"),
                offset: "0",
              })}
              aria-current={v.on ? "true" : undefined}
              className={`rounded px-3 py-1.5 ${
                v.on
                  ? "bg-accent font-medium text-white dark:text-neutral-900"
                  : "text-muted hover:text-foreground"
              }`}
            >
              {v.label}
            </Link>
          ))}
        </div>
        <Link
          href="/players"
          className="text-muted px-2 py-2 text-sm underline"
        >
          Reset
        </Link>
      </form>

      <div className="border-border bg-surface overflow-x-auto rounded-lg border">
        <table className="w-full text-sm tabular-nums">
          <thead className="bg-background text-left">
            <tr>
              <th className="px-3 py-2 font-medium">Player</th>
              <th className="px-3 py-2 font-medium">Team</th>
              <th className="hidden px-3 py-2 font-medium md:table-cell">
                Pos
              </th>
              {columns.map((c) => {
                const active = query.sort === c.key;
                const nextOrder =
                  active && query.order === "desc" ? "asc" : "desc";
                return (
                  <th
                    key={c.key}
                    className={`px-3 py-2 text-right font-medium ${c.hide ?? ""}`}
                  >
                    <Link
                      href={buildQuery(query, {
                        sort: c.key,
                        order: nextOrder,
                        offset: "0",
                      })}
                      className={
                        active
                          ? "font-bold underline"
                          : "text-muted hover:text-foreground hover:underline"
                      }
                      title={
                        (active
                          ? `Sorted by ${c.label}, ${query.order === "desc" ? "highest" : "lowest"} first — click to reverse`
                          : `Sort by ${c.label}`) +
                        (c.key.endsWith("_per_90")
                          ? ` (players under ${PER_90_MIN_MINUTES} minutes rank last)`
                          : "")
                      }
                    >
                      {c.label}
                    </Link>
                  </th>
                );
              })}
              {fdr && (
                <th className="px-3 py-2 font-medium">Next {NEXT_FIXTURES}</th>
              )}
            </tr>
          </thead>
          <tbody>
            {data.players.map((p, i) => (
              <tr
                key={p.player_id}
                className="border-border hover:bg-background border-t transition-colors"
              >
                <td className="px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    <PlayerPhoto
                      src={p.photo_url}
                      alt={p.web_name}
                      priority={i < 10}
                    />
                    <Link
                      href={`/players/${p.player_id}`}
                      className="font-medium hover:underline"
                    >
                      {p.web_name}
                    </Link>
                    <StatusChip stats={p.stats} />
                  </div>
                </td>
                <td className="px-3 py-1.5">
                  <div className="flex items-center gap-1.5">
                    <Image
                      src={badgeUrl(p.team_code)}
                      alt={p.team_name}
                      width={18}
                      height={18}
                      sizes="18px"
                      priority={i < 10}
                    />
                    <span className="hidden sm:inline">{p.team_name}</span>
                  </div>
                </td>
                <td className="hidden px-3 py-1.5 md:table-cell">
                  {p.position.slice(0, 3).toUpperCase()}
                </td>
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={`px-3 py-1.5 text-right ${c.hide ?? ""} ${
                      c.key === "total_points" ? "font-semibold" : ""
                    } ${
                      c.key.endsWith("_per_90") &&
                      (p.stats.minutes ?? 0) < PER_90_MIN_MINUTES
                        ? "text-muted"
                        : ""
                    }`}
                  >
                    {CELLS[c.key](p.stats)}
                  </td>
                ))}
                {fdr && (
                  <td className="px-3 py-1.5">
                    <FixtureStrip
                      fixtures={upcoming.get(p.team_code) ?? []}
                      wrap={false}
                    />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <nav className="mt-4 flex items-center justify-between text-sm">
        <span className="text-muted">
          Page {page} of {pages}
        </span>
        <div className="flex gap-2">
          {page > 1 && (
            <Link
              href={buildQuery(query, { offset: String(offset - PAGE_SIZE) })}
              className="border-border bg-surface rounded-md border px-3 py-1.5"
            >
              ← Prev
            </Link>
          )}
          {page < pages && (
            <Link
              href={buildQuery(query, { offset: String(offset + PAGE_SIZE) })}
              className="border-border bg-surface rounded-md border px-3 py-1.5"
            >
              Next →
            </Link>
          )}
        </div>
      </nav>
    </main>
  );
}
