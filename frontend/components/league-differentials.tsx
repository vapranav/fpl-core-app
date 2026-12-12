"use client";

import Link from "next/link";
import { getLeagueDifferentials, type LeagueSwingPlayer } from "@/lib/api";
import { useEntryId } from "./entry-id";
import { useLoad } from "./league-insights";

function SwingList({
  title,
  players,
  tone,
}: {
  title: string;
  players: LeagueSwingPlayer[];
  tone: string;
}) {
  return (
    <div className="border-border bg-surface rounded-lg border p-4">
      <h3 className="text-sm font-semibold">{title}</h3>
      {players.length === 0 ? (
        <p className="text-muted mt-2 text-sm">No players to show this week.</p>
      ) : (
        <ul className="divide-border mt-1 divide-y">
          {players.slice(0, 5).map((player) => (
            <li
              key={player.element}
              className="flex items-center justify-between gap-3 py-2"
            >
              <div>
                <Link
                  href={`/players/${player.element}`}
                  className="text-sm font-medium hover:underline"
                >
                  {player.web_name}
                </Link>
                <p className="text-muted text-xs tabular-nums">
                  {player.points} FPL pts · {player.rival_eo.toFixed(1)}% rival
                  EO · Your multiplier ×{player.my_multiplier}
                </p>
              </div>
              <span
                className={`shrink-0 text-sm font-semibold tabular-nums ${tone}`}
              >
                {player.swing > 0 ? "+" : ""}
                {player.swing.toFixed(2)} pts
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function LeagueDifferentials({ leagueId }: { leagueId: number }) {
  const [entryId] = useEntryId();
  const res = useLoad(
    entryId ? `${leagueId}:${entryId}` : null,
    () => getLeagueDifferentials(leagueId, Number(entryId)),
    60_000,
  );
  const data = res?.ok ? res.data : null;
  const topUnscoredThreat = data?.threats.find((player) => player.points === 0);

  return (
    <section className="mt-10 space-y-3">
      <h2 className="font-display text-lg font-semibold">
        Differentials and Threats
      </h2>
      {!entryId ? (
        <p className="text-muted text-sm">
          <Link href="/my-team" className="text-accent underline">
            Connect your team
          </Link>{" "}
          to see how each player affects your points against this league.
        </p>
      ) : !res ? (
        <p className="text-muted text-sm" role="status">
          Loading league differentials…
        </p>
      ) : !res.ok ? (
        <p className="text-muted text-sm">
          {(res.status === 404 && res.detail !== "Not Found") ||
          res.status === 422
            ? res.detail
            : "League differentials are temporarily unavailable."}
        </p>
      ) : (
        <>
          <p className="text-muted text-sm">
            GW{res.data.gw} · {res.data.rival_count} of {res.data.total_rivals}{" "}
            league rivals included. Swings show points gained or lost against
            their average. Rival EO is their average scoring multiplier as a
            percentage.
          </p>
          {res.data.rival_count === 0 ? (
            <p className="text-muted text-sm">
              {res.data.total_rivals
                ? "No rival picks are available yet."
                : "This league has no other managers yet."}
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <SwingList
                title="Biggest differentials"
                players={res.data.differentials}
                tone="text-green-700 dark:text-green-400"
              />
              <SwingList
                title="Biggest threats"
                players={res.data.threats}
                tone="text-red-700 dark:text-red-400"
              />
            </div>
          )}
          {topUnscoredThreat && (
            <p className="text-muted text-sm">
              {topUnscoredThreat.web_name} is still on 0 points. Every point
              scored would cost you{" "}
              {(
                topUnscoredThreat.rival_eo / 100 -
                topUnscoredThreat.my_multiplier
              ).toFixed(2)}{" "}
              points against the rival average.
            </p>
          )}
        </>
      )}
    </section>
  );
}
