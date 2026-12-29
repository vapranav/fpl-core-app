import type { PlayerStats } from "@/lib/api";

/** FPL availability flags beyond "available". */
export const AVAILABILITY: Record<
  string,
  { label: string; className: string }
> = {
  d: {
    label: "Doubtful",
    className: "bg-amber-600/15 text-amber-700 dark:text-amber-400",
  },
  i: {
    label: "Injured",
    className: "bg-red-600/15 text-red-700 dark:text-red-400",
  },
  s: {
    label: "Suspended",
    className: "bg-red-600/15 text-red-700 dark:text-red-400",
  },
  u: {
    label: "Unavailable",
    className: "bg-red-600/15 text-red-700 dark:text-red-400",
  },
};

/**
 * Small badge next to a player name when FPL flags them (status != "a").
 * Null when available/unknown — most players render nothing.
 */
export function StatusChip({ stats }: { stats: PlayerStats }) {
  const flag = stats.status ? AVAILABILITY[stats.status] : undefined;
  if (!flag) return null;
  const chance = stats.chance_of_playing_this_round;
  return (
    <span
      title={stats.news ?? flag.label}
      className={`rounded px-1 py-px text-[10px] leading-4 font-semibold tracking-wide uppercase ${flag.className}`}
    >
      {flag.label}
      {chance != null && chance < 100 ? ` ${chance}%` : ""}
    </span>
  );
}
