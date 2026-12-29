import Link from "next/link";
import { notFound } from "next/navigation";
import { TeamBadge } from "@/components/team-badge";
import {
  ApiRequestError,
  getMatchFacts,
  type HistoricalMatch,
} from "@/lib/api";

export const metadata = { title: "Match facts · FPL Core" };

export default async function MatchFactsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const key of ["season", "division", "date", "home", "away"]) {
    const value = params[key];
    if (typeof value !== "string" || !value) notFound();
    query.set(key, value);
  }

  let match: HistoricalMatch | undefined;
  try {
    match = await getMatchFacts(query);
  } catch (error) {
    if (error instanceof ApiRequestError && [404, 422].includes(error.status))
      notFound();
  }
  return (
    <main className="mx-auto w-full max-w-3xl space-y-5 p-4 sm:p-6">
      <header>
        <Link href="/fdr" className="text-muted text-sm hover:underline">
          ← Fixture difficulty
        </Link>
        <h1 className="font-display mt-2 text-3xl font-bold tracking-tight">
          Match facts
        </h1>
      </header>
      {match ? (
        <Scorecard match={match} />
      ) : (
        <p role="alert" className="text-muted">
          Could not load match facts. Please try again shortly.
        </p>
      )}
    </main>
  );
}

type Stat = [string, number | null, number | null, ("%" | "xG")?];

function Scorecard({ match: m }: { match: HistoricalMatch }) {
  const { insights } = m;
  const stats: Stat[] = [];
  if (insights) {
    stats.push(
      ["Possession", insights.home_possession, insights.away_possession, "%"],
      ["Expected goals", insights.home_xg, insights.away_xg, "xG"],
      ["Big chances", insights.home_big_chances, insights.away_big_chances],
    );
  }
  stats.push(
    ["Shots", m.home_shots, m.away_shots],
    ["Shots on target", m.home_shots_on_target, m.away_shots_on_target],
    ["Corners", m.home_corners, m.away_corners],
    ["Fouls committed", m.home_fouls, m.away_fouls],
    ["Yellow cards", m.home_yellow, m.away_yellow],
    ["Red cards", m.home_red, m.away_red],
  );
  const available = stats.filter(
    ([, home, away]) => home != null || away != null,
  );
  const date = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(m.date));

  return (
    <>
      <section className="bg-surface border-border rounded-lg border px-3 py-5 text-center sm:p-6">
        <p className="text-muted text-sm">
          {m.competition} {m.season}
          {insights && ` · GW${insights.gameweek}`}
          <span className="hidden sm:inline"> · </span>
          <time dateTime={m.date} className="block sm:inline">
            {date}
          </time>
        </p>
        <h2 className="font-display my-5 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-sm font-semibold sm:text-xl">
          <span className="flex min-w-0 flex-col items-center gap-2 wrap-anywhere">
            <TeamBadge code={m.home_code} size={44} />
            {m.home}
          </span>
          <span className="flex flex-col items-center gap-1 tabular-nums">
            <span className="text-muted text-xs font-normal">Full time</span>
            <span className="text-3xl font-bold sm:text-4xl">
              {m.home_score}–{m.away_score}
            </span>
            {m.home_ht != null && m.away_ht != null && (
              <span className="text-muted text-xs font-normal">
                HT {m.home_ht}–{m.away_ht}
              </span>
            )}
          </span>
          <span className="flex min-w-0 flex-col items-center gap-2 wrap-anywhere">
            <TeamBadge code={m.away_code} size={44} />
            {m.away}
          </span>
        </h2>
        {m.referee && (
          <p className="text-muted text-xs">Referee · {m.referee}</p>
        )}
      </section>
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg font-semibold">
            Match statistics
          </h2>
          {insights?.timeline_id && (
            <Link
              href={{
                pathname: `/matches/${encodeURIComponent(insights.timeline_id)}`,
                query: { season: insights.season },
              }}
              className="text-accent text-sm font-medium hover:underline"
            >
              View match timeline →
            </Link>
          )}
        </div>
        {available.length ? (
          <div className="bg-surface border-border overflow-hidden rounded-lg border">
            <table className="w-full table-fixed text-center text-sm tabular-nums">
              <caption className="sr-only">Match statistics</caption>
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="px-2 py-3 text-left wrap-anywhere sm:px-3"
                  >
                    {m.home}
                  </th>
                  <th scope="col" className="w-28 sm:w-40">
                    <span className="sr-only">Statistic</span>
                  </th>
                  <th
                    scope="col"
                    className="px-2 py-3 text-right wrap-anywhere sm:px-3"
                  >
                    {m.away}
                  </th>
                </tr>
              </thead>
              <tbody>
                {available.map(([label, home, away, unit]) => {
                  const total = home != null && away != null ? home + away : 0;
                  return (
                    <tr key={label} className="border-border border-t">
                      <StatValue value={home} total={total} unit={unit} home />
                      <th
                        scope="row"
                        className="text-muted py-2.5 text-xs font-medium sm:text-sm"
                      >
                        {label}
                      </th>
                      <StatValue value={away} total={total} unit={unit} />
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-muted text-sm">
            Detailed statistics are unavailable for this match.
          </p>
        )}
      </section>
      <p className="text-muted text-xs">
        Source ·{" "}
        <a href="https://www.football-data.co.uk/" className="underline">
          football-data.co.uk
        </a>
        {insights && " · FPL-Core-Insights"}
      </p>
    </>
  );
}

function StatValue({
  value,
  total,
  unit,
  home = false,
}: {
  value: number | null;
  total: number;
  unit: Stat[3];
  home?: boolean;
}) {
  return (
    <td className="px-2 py-2 font-semibold sm:px-3">
      <div
        className={`flex items-center gap-1 sm:gap-2 ${home ? "text-left" : "flex-row-reverse text-right"}`}
      >
        <span className="min-w-8 sm:min-w-9">
          {value == null
            ? "–"
            : unit === "xG"
              ? value.toFixed(2)
              : `${value}${unit ?? ""}`}
        </span>
        {total > 0 && value != null && (
          <span
            aria-hidden="true"
            className="bg-border h-1.5 flex-1 overflow-hidden rounded-full"
          >
            <span
              className={`block h-full rounded-full ${home ? "bg-accent ml-auto" : "bg-teal-600 dark:bg-teal-400"}`}
              style={{ width: `${(value / total) * 100}%` }}
            />
          </span>
        )}
      </div>
    </td>
  );
}
