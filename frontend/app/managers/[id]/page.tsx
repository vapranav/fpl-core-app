import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ManagerSeason } from "@/components/manager-season";
import {
  ApiRequestError,
  getManagerHistory,
  getManagerProfile,
  type ManagerHistory,
  type ManagerProfile,
} from "@/lib/api";

export const metadata: Metadata = {
  title: "Manager season · FPL Core",
};

export default async function ManagerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ league?: string; gw?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const entryId = Number(id);
  if (!Number.isInteger(entryId) || entryId <= 0) notFound();
  const leagueId = Number(sp.league);
  const fromLeague = Number.isInteger(leagueId) && leagueId > 0;

  let profile: ManagerProfile;
  let history: ManagerHistory;
  try {
    [profile, history] = await Promise.all([
      getManagerProfile(entryId),
      getManagerHistory(entryId),
    ]);
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) notFound();
    throw err;
  }
  const league = fromLeague
    ? profile.leagues.find((l) => l.id === leagueId)
    : undefined;
  const requestedGW = Number(sp.gw);
  const selectedGW = history.series.find((g) => g.event === requestedGW)?.event;

  return (
    <main className="mx-auto w-full max-w-6xl p-4 sm:p-6">
      <header className="mb-6">
        <Link
          href={fromLeague ? `/leagues/${leagueId}` : "/leagues"}
          className="text-muted text-sm hover:underline"
        >
          ← {league?.name ?? (fromLeague ? "League" : "My leagues")}
        </Link>
        <h1 className="font-display text-3xl font-bold tracking-tight">
          {profile.team_name ?? `Team ${entryId}`}
        </h1>
        <p className="text-muted flex flex-wrap gap-x-3 text-sm">
          {profile.manager_name && <span>{profile.manager_name}</span>}
          {profile.overall_points != null && (
            <span>{profile.overall_points.toLocaleString("en-GB")} pts</span>
          )}
          {profile.overall_rank != null && (
            <span>OR {profile.overall_rank.toLocaleString("en-GB")}</span>
          )}
          {league?.entry_rank != null && (
            <span>
              #{league.entry_rank} in {league.name}
            </span>
          )}
          <a
            href={`https://fantasy.premierleague.com/entry/${entryId}/history`}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground hover:underline"
          >
            View on FPL ↗
          </a>
        </p>
      </header>

      <ManagerSeason
        key={`${entryId}:${selectedGW}`}
        entryId={entryId}
        history={history}
        initialGameweek={selectedGW}
      />
    </main>
  );
}
