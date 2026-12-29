import Image from "next/image";
import Link from "next/link";
import { LocalTime } from "@/components/local-time";
import { PlayerPhoto } from "@/components/player-photo";
import { Select } from "@/components/select";
import {
  badgeUrl,
  getDifferentials,
  POSITIONS,
  type Differential,
  type NextFixture,
} from "@/lib/api";

const OWNERSHIP_OPTIONS = ["5", "10", "15", "20"];
const POSITION_SHORT: Record<string, string> = {
  Goalkeeper: "GKP",
  Defender: "DEF",
  Midfielder: "MID",
  Forward: "FWD",
};

function fmt(v: number | null | undefined, digits = 1): string {
  return v === null || v === undefined ? "–" : v.toFixed(digits);
}

const STATUS: Record<string, string> = {
  i: "Injured",
  d: "Doubtful",
  s: "Suspended",
  n: "Unavailable",
};

function Availability({ player }: { player: Differential }) {
  const { status, news, suspension_risk } = player;
  const label = status && STATUS[status];
  if (!label && !suspension_risk) return null;

  const suspendedUntil = status === "s" && news?.startsWith("Suspended until");
  return (
    <div className="mt-1 flex max-w-56 flex-col items-start gap-1 text-xs">
      {label && (
        <>
          <span
            className={`rounded px-1.5 py-0.5 font-medium ${
              status === "d"
                ? "bg-orange-500/15 text-orange-800 dark:text-orange-300"
                : "bg-red-500/10 text-red-700 dark:text-red-300"
            }`}
          >
            {suspendedUntil ? news : label}
          </span>
          {news && !suspendedUntil && (
            <span className="text-muted">{news}</span>
          )}
        </>
      )}
      {suspension_risk && (
        <span className="inline-flex items-center gap-1.5 rounded bg-yellow-400/15 px-1.5 py-0.5 font-medium text-yellow-900 dark:text-yellow-300">
          <span
            aria-hidden="true"
            className="h-3 w-2 shrink-0 rounded-[1px] bg-yellow-400 ring-1 ring-yellow-600/50"
          />
          1 yellow from suspension
        </span>
      )}
    </div>
  );
}

function FixturePill({ f, avgElo }: { f: NextFixture; avgElo: number }) {
  // greener the softer the opponent (below league average Elo)
  const soft = f.opp_elo !== null && f.opp_elo < avgElo;
  const cls =
    f.opp_elo === null
      ? "border-border text-muted"
      : soft
        ? "border-green-600/40 bg-green-600/10 text-green-700 dark:text-green-400"
        : "border-red-600/40 bg-red-600/10 text-red-700 dark:text-red-400";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs ${cls}`}
      title={
        f.opp_elo
          ? `Opponent Elo ${Math.round(f.opp_elo)}`
          : "Opponent Elo unknown"
      }
    >
      {f.opp_code !== null ? (
        <Image src={badgeUrl(f.opp_code)} alt="" width={14} height={14} />
      ) : (
        <span className="bg-border inline-block h-3.5 w-3.5 rounded-sm" />
      )}
      {f.opp_name ?? "?"} ({f.home ? "H" : "A"})
    </span>
  );
}

export default async function DifferentialsPage({
  searchParams,
}: {
  searchParams: Promise<{ max_ownership?: string; position?: string }>;
}) {
  const sp = await searchParams;
  const maxOwnership = sp.max_ownership ?? "10";
  const data = await getDifferentials({
    max_ownership: maxOwnership,
    position: sp.position,
  });

  return (
    <main className="mx-auto max-w-6xl p-4 sm:p-6">
      <header className="mb-6">
        <h1 className="font-display text-3xl font-bold tracking-tight">
          Differentials
        </h1>
        <p className="text-muted text-sm">
          Season {data.season} · owned by ≤{data.max_ownership}% · league avg
          Elo {data.league_avg_elo}
        </p>
        {data.fetched_at ? (
          <p className="text-muted mt-1 text-xs">
            FPL stats checked{" "}
            <LocalTime iso={data.fetched_at} variant="short" />
          </p>
        ) : (
          <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
            Live FPL data unavailable. Showing{" "}
            {data.snapshot_gw ? `GW${data.snapshot_gw}` : "saved"} stats and
            availability. Yellow card warnings unavailable.
          </p>
        )}
        {data.fixtures_available === false && (
          <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
            Fixtures unavailable. Scores exclude fixture ease.
          </p>
        )}
      </header>

      <form method="GET" className="mb-4 flex flex-wrap items-center gap-2">
        <Select name="max_ownership" defaultValue={maxOwnership}>
          {OWNERSHIP_OPTIONS.map((o) => (
            <option key={o} value={o}>
              Ownership ≤ {o}%
            </option>
          ))}
        </Select>
        <Select name="position" defaultValue={sp.position ?? ""}>
          <option value="">All positions</option>
          {POSITIONS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
        <button
          type="submit"
          className="bg-accent rounded-md px-4 py-2 text-sm font-medium text-white dark:text-neutral-900"
        >
          Apply
        </button>
      </form>

      <div className="border-border bg-surface overflow-x-auto rounded-lg border">
        <table className="w-full text-sm tabular-nums max-sm:block">
          <thead className="bg-background text-left max-sm:block">
            <tr className="max-sm:grid max-sm:grid-cols-[1fr_4rem_4rem]">
              {[
                ["Player", ""],
                ["Own%", "text-right"],
                ["Form", "hidden text-right md:table-cell"],
                ["PPG", "hidden text-right md:table-cell"],
                ["xGI/90", "hidden text-right lg:table-cell"],
                ["Ease", "hidden text-right lg:table-cell"],
                ["Next 3 fixtures", "max-sm:hidden"],
                ["Score", "text-right"],
              ].map(([h, cls]) => (
                <th key={h} className={`px-3 py-2 font-medium ${cls}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="max-sm:block">
            {data.differentials.map((d) => (
              <tr
                key={d.player_id}
                className="border-border hover:bg-background border-t transition-colors max-sm:grid max-sm:grid-cols-[1fr_4rem_4rem] max-sm:items-center"
              >
                <td className="px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    <PlayerPhoto src={d.photo_url} alt={d.web_name} size={36} />
                    <div>
                      <Link
                        href={`/players/${d.player_id}`}
                        className="font-medium hover:underline"
                      >
                        {d.web_name}
                      </Link>
                      <div className="text-muted flex items-center gap-1 text-xs">
                        <Image
                          src={badgeUrl(d.team_code)}
                          alt=""
                          width={14}
                          height={14}
                        />
                        {d.team_name} ·{" "}
                        {POSITION_SHORT[d.position] ?? d.position}
                      </div>
                      <Availability player={d} />
                    </div>
                  </div>
                </td>
                <td className="px-3 py-1.5 text-right">{fmt(d.ownership)}%</td>
                <td className="hidden px-3 py-1.5 text-right md:table-cell">
                  {fmt(d.form)}
                </td>
                <td className="hidden px-3 py-1.5 text-right md:table-cell">
                  {fmt(d.points_per_game)}
                </td>
                <td className="hidden px-3 py-1.5 text-right lg:table-cell">
                  {fmt(d.xgi_per_90, 2)}
                </td>
                <td
                  className={`hidden px-3 py-1.5 text-right lg:table-cell ${
                    d.fixture_ease > 0
                      ? "text-green-600 dark:text-green-400"
                      : d.fixture_ease < 0
                        ? "text-red-600 dark:text-red-400"
                        : "text-muted"
                  }`}
                >
                  {d.fixture_ease > 0 ? "+" : ""}
                  {fmt(d.fixture_ease, 2)}
                </td>
                <td className="px-3 py-1.5 max-sm:col-span-3 max-sm:row-start-2 max-sm:pt-0">
                  <div className="flex flex-wrap gap-1">
                    {d.next_fixtures.map((f, i) => (
                      <FixturePill key={i} f={f} avgElo={data.league_avg_elo} />
                    ))}
                    {d.next_fixtures.length === 0 && (
                      <span className="text-muted text-xs">–</span>
                    )}
                  </div>
                </td>
                <td className="text-accent px-3 py-1.5 text-right font-semibold">
                  {fmt(d.score, 2)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-muted mt-2 text-xs">
        Score = form + 2 × (xG+xA)/90 + points per game + fixture ease (league
        avg Elo − mean Elo of next 3 opponents, scaled). Green fixtures sit
        below league-average Elo.
      </p>
    </main>
  );
}
