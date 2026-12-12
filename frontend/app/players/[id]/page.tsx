import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LocalTime } from "@/components/local-time";
import { PlayerPhoto } from "@/components/player-photo";
import { AVAILABILITY } from "@/components/status-chip";
import {
  badgeUrl,
  getPlayer,
  getPlayerGameweeks,
  getPlayerMatches,
  getSimilarPlayers,
  getTeams,
  type MatchInfo,
  type PlayerMatchRow,
} from "@/lib/api";

const COMPETITIONS: Record<string, string> = {
  prem: "PL",
  "champions-league": "UCL",
  "europa-league": "UEL",
  "conference-league": "UECL",
  "fa-cup": "FA Cup",
  "league-cup": "EFL Cup",
  "efl-cup": "EFL Cup",
  "pre-season": "Friendly",
};

function competitionOf(matchId: string): string {
  // slug shape: "25-26-prem-arsenal-vs-chelsea" or legacy numeric id
  const slug = matchId.split("-").slice(2).join("-");
  for (const [key, label] of Object.entries(COMPETITIONS)) {
    if (slug.startsWith(key)) return label;
  }
  return "Cup";
}

const tidyName = (s: string) =>
  s
    .split("-")
    // 26/27 slugs append a date (…-2026-09-08): drop all-digit tokens
    .filter((w) => w && !/^\d+$/.test(w))
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

/** Club names from the slug — needed when a team code is null (non-PL opponents
 *  in cups/Europe aren't in the FPL teams table). */
function slugClubs(matchId: string): { home: string; away: string } {
  const rest = matchId.split("-").slice(2).join("-");
  const [left = "", right = ""] = rest.split("-vs-");
  let home = left;
  for (const key of Object.keys(COMPETITIONS).sort(
    (a, b) => b.length - a.length,
  )) {
    if (home.startsWith(key + "-")) {
      home = home.slice(key.length + 1);
      break;
    }
  }
  return { home: tidyName(home), away: tidyName(right) };
}

function BadgePlaceholder() {
  return (
    <span
      className="bg-border text-muted inline-flex h-4 w-4 items-center justify-center rounded-sm"
      aria-label="No badge available"
    >
      <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5z" />
      </svg>
    </span>
  );
}

function resultOf(
  m: MatchInfo,
  playerTeam: number,
): { label: string; cls: string } {
  if (m.home_score === null || m.away_score === null)
    return { label: "–", cls: "text-muted" };
  const gf = m.home_team === playerTeam ? m.home_score : m.away_score;
  const ga = m.home_team === playerTeam ? m.away_score : m.home_score;
  if (gf > ga)
    return {
      label: "W",
      cls: "bg-green-600/15 text-green-600 dark:text-green-400",
    };
  if (gf < ga)
    return { label: "L", cls: "bg-red-600/15 text-red-600 dark:text-red-400" };
  return { label: "D", cls: "bg-neutral-500/15 text-muted" };
}

function fmt(v: number | null | undefined, digits = 1): string {
  return v === null || v === undefined ? "–" : v.toFixed(digits);
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-border bg-surface rounded-lg border p-3">
      <div className="text-muted text-xs">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}

export default async function PlayerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ season?: string }>;
}) {
  const { id } = await params;
  const { season } = await searchParams;
  const playerId = Number(id);
  if (!Number.isInteger(playerId)) notFound();

  let player, gameweeks, matches, similar, teamsData;
  try {
    [player, gameweeks, matches, similar, teamsData] = await Promise.all([
      getPlayer(playerId, season),
      getPlayerGameweeks(playerId, season),
      getPlayerMatches(playerId, season),
      getSimilarPlayers(playerId, season).catch(() => null), // additive: page works pre-deploy
      getTeams(season),
    ]);
  } catch {
    notFound();
  }

  const teamName = (code: number) =>
    teamsData.teams.find((t) => t.code === code)?.short_name ?? `#${code}`;

  const s = player.season_stats;
  const gwRows = gameweeks.gameweeks;
  const maxGwPoints = Math.max(1, ...gwRows.map((g) => g.event_points ?? 0));

  const pastClubs = [
    ...new Set(
      player.team_history
        .map((h) => h.team_code)
        .filter((c) => c !== player.team_code),
    ),
  ];

  return (
    <main className="mx-auto max-w-[min(100%,var(--container-6xl))] p-4 sm:p-6">
      <header className="mb-6">
        <Link href="/players" className="text-muted text-sm hover:underline">
          ← All players
        </Link>
      </header>

      <section className="mb-6 flex flex-wrap items-center gap-5">
        <PlayerPhoto
          src={player.photo_url}
          alt={player.web_name}
          size={96}
          priority
        />
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight">
            {player.first_name} {player.second_name}
          </h1>
          <p className="text-muted mt-1 flex items-center gap-2 text-sm">
            <Image
              src={badgeUrl(player.team_code)}
              alt=""
              width={20}
              height={20}
            />
            {teamName(player.team_code)} · {player.position} · Season{" "}
            {player.season}
          </p>
          {pastClubs.length > 0 && (
            <p className="text-muted mt-1 text-xs">
              Earlier this season: {pastClubs.map(teamName).join(", ")}
            </p>
          )}
        </div>
      </section>

      {s?.status && AVAILABILITY[s.status] && (
        <div
          role="alert"
          className={`mb-6 rounded-lg border px-4 py-3 text-sm ${s.status === "d" ? "border-amber-600/40 bg-amber-600/10" : "border-red-600/40 bg-red-600/10"}`}
        >
          <p className="font-semibold">
            {AVAILABILITY[s.status].label}
            {s.chance_of_playing_this_round != null &&
              s.chance_of_playing_this_round < 100 && (
                <> · {s.chance_of_playing_this_round}% chance this GW</>
              )}
            {s.chance_of_playing_next_round != null &&
              s.chance_of_playing_next_round < 100 && (
                <> · {s.chance_of_playing_next_round}% next GW</>
              )}
          </p>
          {s.news && <p className="text-muted mt-0.5">{s.news}</p>}
          {s.news_added && (
            <p className="text-muted mt-0.5 text-xs">
              Updated <LocalTime iso={s.news_added} />
            </p>
          )}
        </div>
      )}

      {s && (
        <section className="mb-8 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <StatCard label="Total points" value={fmt(s.total_points, 0)} />
          <StatCard label="Form" value={fmt(s.form)} />
          <StatCard label="Price" value={`£${fmt(s.now_cost)}m`} />
          <StatCard
            label="Ownership"
            value={`${fmt(s.selected_by_percent)}%`}
          />
          <StatCard
            label="xG / xA"
            value={`${fmt(s.expected_goals)} / ${fmt(s.expected_assists)}`}
          />
          <StatCard label="Minutes" value={fmt(s.minutes, 0)} />
        </section>
      )}

      {similar && similar.similar.length > 0 && (
        <section className="mb-8">
          <h2 className="font-display mb-1 text-lg font-semibold">
            Similar players
          </h2>
          <p className="text-muted mb-3 text-xs">
            Same position, within £1.0m — Value = (2·xGI/90 + PPG + ½·form +
            ease + set pieces + starts) ÷ price
          </p>
          <div className="border-border bg-surface overflow-x-auto rounded-lg border">
            <table className="w-full text-sm tabular-nums">
              <thead className="bg-background text-left">
                <tr>
                  {[
                    "Player",
                    "Price",
                    "xGI/90",
                    "PPG",
                    "Form",
                    "Ease",
                    "SP",
                    "Score",
                    "Value",
                  ].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {similar.similar.map((c) => (
                  <tr
                    key={c.player_id}
                    className="border-border hover:bg-background border-t transition-colors"
                  >
                    <td className="px-3 py-1.5">
                      <div className="flex items-center gap-2">
                        <PlayerPhoto
                          src={c.photo_url}
                          alt={c.web_name}
                          size={36}
                        />
                        <div>
                          <Link
                            href={`/players/${c.player_id}`}
                            className="font-medium hover:underline"
                          >
                            {c.web_name}
                          </Link>
                          <div className="text-muted flex items-center gap-1 text-xs">
                            <Image
                              src={badgeUrl(c.team_code)}
                              alt=""
                              width={14}
                              height={14}
                            />
                            {c.team_name}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      £{c.now_cost.toFixed(1)}m
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      {c.xgi_per_90.toFixed(2)}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      {fmt(c.points_per_game)}
                    </td>
                    <td className="px-3 py-1.5 text-right">{fmt(c.form)}</td>
                    <td
                      className={`px-3 py-1.5 text-right ${
                        (c.fixture_ease ?? 0) > 0
                          ? "text-green-600 dark:text-green-400"
                          : (c.fixture_ease ?? 0) < 0
                            ? "text-red-600 dark:text-red-400"
                            : "text-muted"
                      }`}
                    >
                      {c.fixture_ease === null
                        ? "–"
                        : `${c.fixture_ease > 0 ? "+" : ""}${c.fixture_ease.toFixed(2)}`}
                    </td>
                    <td className="text-muted px-3 py-1.5 text-right">
                      {c.set_pieces === "penalties"
                        ? "PEN"
                        : c.set_pieces === "corners"
                          ? "COR"
                          : "–"}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      {c.score.toFixed(2)}
                    </td>
                    <td className="text-accent px-3 py-1.5 text-right font-semibold">
                      {c.value.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="mb-8">
        <h2
          id="gameweek-points"
          className="font-display mb-3 scroll-mt-20 text-lg font-semibold"
        >
          Points per gameweek
        </h2>
        {gwRows.length === 0 ? (
          <p className="text-muted text-sm">No gameweek data.</p>
        ) : (
          <div
            aria-labelledby="gameweek-points"
            className="border-border bg-surface overflow-x-auto rounded-lg border"
            role="region"
            tabIndex={0}
          >
            <ul role="list" className="flex w-max min-w-full gap-2 p-4 pt-10">
              {gwRows.map((g) => {
                const pts = g.event_points ?? 0;
                const pct = (pts / maxGwPoints) * 100;
                return (
                  <li
                    key={g.gw}
                    className="relative flex min-w-10 flex-1 flex-col items-center gap-2 tabular-nums"
                    title={`GW${g.gw}: ${pts} pts, ${fmt(g.minutes, 0)} min`}
                  >
                    <span className="sr-only">
                      Gameweek {g.gw}, {pts} {pts === 1 ? "point" : "points"}
                    </span>
                    <div
                      aria-hidden="true"
                      className="flex h-24 w-full items-end"
                    >
                      <div
                        className={`relative w-full rounded-sm ${pts > 0 ? "bg-accent/80" : "bg-border h-0.5"}`}
                        style={
                          pts > 0
                            ? { height: `${Math.max(pct, 2)}%` }
                            : undefined
                        }
                      >
                        <span className="text-foreground absolute inset-x-0 bottom-full mb-1 text-center text-sm font-semibold">
                          {pts}
                        </span>
                      </div>
                    </div>
                    <span aria-hidden="true" className="text-muted text-xs">
                      GW{g.gw}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      <section>
        <h2 className="font-display mb-3 text-lg font-semibold">
          Matches ({matches.matches.length})
        </h2>
        <div className="border-border bg-surface overflow-x-auto rounded-lg border">
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-background text-left">
              <tr>
                {[
                  "GW",
                  "Comp",
                  "Match",
                  "",
                  "Min",
                  "G",
                  "A",
                  "xG",
                  "xA",
                  "Def",
                ].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matches.matches.map((row: PlayerMatchRow) => {
                const m = row.match;
                const home = m.home_team === player.team_code;
                const opp = home ? m.away_team : m.home_team;
                const clubs = slugClubs(row.match_id);
                const oppName =
                  opp !== null ? teamName(opp) : home ? clubs.away : clubs.home;
                const res = resultOf(m, player.team_code);
                const def =
                  (row.clearances ?? 0) +
                  (row.blocks ?? 0) +
                  (row.interceptions ?? 0) +
                  (row.tackles_won ?? 0);
                return (
                  <tr
                    key={row.match_id}
                    className="border-border hover:bg-background border-t"
                  >
                    <td className="text-muted px-3 py-1.5">{row.gw ?? "–"}</td>
                    <td className="px-3 py-1.5">
                      <span className="bg-background text-muted rounded px-1.5 py-0.5 text-xs">
                        {competitionOf(row.match_id)}
                      </span>
                    </td>
                    <td className="px-3 py-1.5">
                      <Link
                        href={`/matches/${encodeURIComponent(row.match_id)}`}
                        className="inline-flex items-center gap-1.5 hover:underline"
                        title="Open match timeline"
                      >
                        {opp !== null ? (
                          <Image
                            src={badgeUrl(opp)}
                            alt=""
                            width={16}
                            height={16}
                            className="inline"
                          />
                        ) : (
                          <BadgePlaceholder />
                        )}
                        {oppName}
                        <span className="text-muted text-xs">
                          ({home ? "H" : "A"})
                        </span>
                      </Link>
                    </td>
                    <td className="px-3 py-1.5">
                      <span
                        className={`inline-block w-6 rounded text-center text-xs font-semibold ${res.cls}`}
                      >
                        {res.label}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      {fmt(row.minutes_played, 0)}
                    </td>
                    <td className="px-3 py-1.5 text-right font-semibold">
                      {fmt(row.goals, 0)}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      {fmt(row.assists, 0)}
                    </td>
                    <td className="px-3 py-1.5 text-right">{fmt(row.xg, 2)}</td>
                    <td className="px-3 py-1.5 text-right">{fmt(row.xa, 2)}</td>
                    <td className="px-3 py-1.5 text-right">{def}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-muted mt-2 text-xs">
          Def = clearances + blocks + interceptions + tackles won
        </p>
      </section>
    </main>
  );
}
