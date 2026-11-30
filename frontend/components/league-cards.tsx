"use client";

import Link from "next/link";
import { useFavouriteLeagues } from "./favourite-leagues";
import { RankMovement } from "./rank-movement";
import type { ManagerLeague } from "@/lib/api";

/**
 * One card per classic league, with the manager's rank and its movement.
 * Hearted leagues are pulled into a "Favourites" group at the top.
 */
export function LeagueCards({ leagues }: { leagues: ManagerLeague[] }) {
  const [favourites, toggle] = useFavouriteLeagues();
  const starred = leagues.filter((lg) => favourites.has(lg.id));
  const rest = leagues.filter((lg) => !favourites.has(lg.id));

  if (starred.length === 0)
    return <CardGrid leagues={rest} favourites={favourites} toggle={toggle} />;

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-muted mb-2 text-xs font-semibold tracking-wide uppercase">
          Favourites
        </h3>
        <CardGrid leagues={starred} favourites={favourites} toggle={toggle} />
      </div>
      {rest.length > 0 && (
        <div>
          <h3 className="text-muted mb-2 text-xs font-semibold tracking-wide uppercase">
            All leagues
          </h3>
          <CardGrid leagues={rest} favourites={favourites} toggle={toggle} />
        </div>
      )}
    </div>
  );
}

function CardGrid({
  leagues,
  favourites,
  toggle,
}: {
  leagues: ManagerLeague[];
  favourites: Set<number>;
  toggle: (id: number) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {leagues.map((lg) => {
        const fav = favourites.has(lg.id);
        return (
          <div
            key={lg.id}
            className="border-border bg-surface hover:bg-background flex items-center rounded-lg border transition-colors"
          >
            <button
              type="button"
              onClick={() => toggle(lg.id)}
              aria-pressed={fav}
              aria-label={
                fav
                  ? `Remove ${lg.name} from favourites`
                  : `Add ${lg.name} to favourites`
              }
              title={fav ? "Remove from favourites" : "Add to favourites"}
              className={`shrink-0 rounded-l-lg py-4 pr-1 pl-4 transition-colors ${
                fav
                  ? "text-red-500 hover:text-red-600"
                  : "text-muted hover:text-red-500"
              }`}
            >
              <HeartIcon filled={fav} />
            </button>
            <Link
              href={`/leagues/${lg.id}`}
              className="flex min-w-0 flex-1 items-center justify-between gap-2 py-4 pr-4 pl-2"
            >
              <span className="truncate text-sm font-medium">{lg.name}</span>
              <span className="flex shrink-0 items-center gap-1.5 text-sm tabular-nums">
                <RankMovement
                  rank={lg.entry_rank}
                  lastRank={lg.entry_last_rank}
                />
                <span className="font-semibold">
                  {lg.entry_rank === null
                    ? "–"
                    : lg.entry_rank.toLocaleString("en-GB")}
                </span>
              </span>
            </Link>
          </div>
        );
      })}
    </div>
  );
}

function HeartIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
    >
      <path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 7.9 3.6 4.5 7 4.5c2 0 3.6 1.1 5 2.9 1.4-1.8 3-2.9 5-2.9 3.4 0 5.6 3.4 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z" />
    </svg>
  );
}
