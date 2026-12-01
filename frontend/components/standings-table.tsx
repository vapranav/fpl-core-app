"use client";

import Link from "next/link";
import { useState } from "react";
import { useEntryId } from "./entry-id";
import { Toggle, useLoad } from "./league-insights";
import { RankMovement } from "./rank-movement";
import {
  getLeagueHistory,
  getLeagueStriking,
  type LeagueStandingRow,
  type SwingPlayer,
} from "@/lib/api";
import {
  type PairStats,
  STRIKE_THRESHOLD,
  combineStats,
  pairStats,
  strikingReach,
  swapChance,
} from "@/lib/striking-distance";

type View = "table" | "gap";
const VIEWS: { key: View; label: string }[] = [
  { key: "table", label: "Table" },
  { key: "gap", label: "Points gap" },
];

/** Standings as a table or a points-gap chart; highlights the connected entry. */
export function StandingsTable({
  leagueId,
  rows,
}: {
  leagueId: number;
  rows: LeagueStandingRow[];
}) {
  const [entryId] = useEntryId();
  const own = entryId === null ? null : Number(entryId);
  const [view, setView] = useState<View>("table");

  return (
    <section>
      <div className="mb-2 flex justify-end">
        <Toggle value={view} options={VIEWS} onChange={setView} />
      </div>
      {view === "table" ? (
        <StandingsGrid leagueId={leagueId} rows={rows} own={own} />
      ) : (
        <GapChart leagueId={leagueId} rows={rows} own={own} />
      )}
    </section>
  );
}

/** A team's season page, remembering which league it was opened from. */
export const managerHref = (entry: number, leagueId: number) =>
  `/managers/${entry}?league=${leagueId}`;

function StandingsGrid({
  leagueId,
  rows,
  own,
}: {
  leagueId: number;
  rows: LeagueStandingRow[];
  own: number | null;
}) {
  const showValue = rows.some((r) => r.team_value != null);

  return (
    <div className="border-border bg-surface overflow-x-auto rounded-lg border">
      <table className="w-full text-sm tabular-nums">
        <thead className="bg-background text-left">
          <tr>
            <th className="px-3 py-2 font-medium">Rank</th>
            <th className="px-3 py-2 font-medium">Team</th>
            <th className="hidden px-3 py-2 font-medium sm:table-cell">
              Manager
            </th>
            <th
              className="hidden px-3 py-2 font-medium sm:table-cell"
              title="FPL team ID (opens their team on the FPL site)"
            >
              Team ID
            </th>
            {showValue && (
              <th
                className="hidden px-3 py-2 text-right font-medium md:table-cell"
                title="Squad value at the last deadline"
              >
                Value
              </th>
            )}
            <th className="px-3 py-2 text-right font-medium">GW</th>
            <th className="px-3 py-2 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const isOwn = own !== null && r.entry === own;
            return (
              <tr
                key={r.entry}
                className={`border-border border-t transition-colors ${
                  isOwn ? "bg-accent/10 font-semibold" : "hover:bg-background"
                }`}
              >
                <td className="px-3 py-1.5">
                  <span className="flex items-center gap-1.5">
                    {r.rank}
                    <RankMovement rank={r.rank} lastRank={r.last_rank} />
                  </span>
                </td>
                <td className="px-3 py-1.5">
                  <Link
                    href={managerHref(r.entry, leagueId)}
                    className="hover:underline"
                    title="Open this team's season: points, transfers and chips each gameweek"
                  >
                    {r.entry_name}
                  </Link>
                  {/* no Manager / Team ID columns on phones: show the ID here */}
                  <span className="text-muted block text-xs font-normal sm:hidden">
                    ID <TeamId id={r.entry} />
                  </span>
                </td>
                <td className="text-muted hidden px-3 py-1.5 sm:table-cell">
                  {r.player_name}
                </td>
                <td className="hidden px-3 py-1.5 sm:table-cell">
                  <TeamId id={r.entry} />
                </td>
                {showValue && (
                  <td
                    className="text-muted hidden px-3 py-1.5 text-right md:table-cell"
                    title={
                      r.bank != null
                        ? `£${r.bank.toFixed(1)}m in the bank`
                        : undefined
                    }
                  >
                    {r.team_value != null
                      ? `£${r.team_value.toFixed(1)}m`
                      : "–"}
                  </td>
                )}
                <td className="px-3 py-1.5 text-right">{r.event_total}</td>
                <td className="px-3 py-1.5 text-right font-semibold">
                  {r.total.toLocaleString("en-GB")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const fmt = (n: number) => n.toLocaleString("en-GB");

const fmtChance = (p: number) =>
  p < 0.01 ? "<1%" : p > 0.99 ? ">99%" : `${Math.round(p * 100)}%`;

const signed = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(1)}`;

/** "Salah ×2 +12.4": a differential and how much it favours them (+) or you (−). */
const swingLabel = (p: SwingPlayer) =>
  `${p.web_name}${Math.abs(p.net_multiplier) > 1 ? ` ×${Math.abs(p.net_multiplier)}` : ""} ${signed(p.contribution)}`;

const GAP_COLS =
  "grid grid-cols-[2.5rem_minmax(0,8rem)_1fr_4rem_3.5rem] items-center gap-3 px-3 sm:grid-cols-[2.5rem_minmax(0,14rem)_1fr_4.5rem_4.5rem_4.5rem]";

/**
 * Each team as a dot on a shared "points behind the top" axis. The faint line
 * runs from the top of the page to the team above; the accent segment is the
 * gap to the team directly above, so clusters and breakaways read at a glance.
 *
 * With your team connected and on this page, a dashed line marks you, and each
 * rival's row shades the reach the chaser has next gameweek (≥5% chance): a
 * dot inside it is in striking distance, either to pass you or for you to pass.
 * Next week's points swing blends two estimates: the players you don't
 * share (FPL expected points) and how much your weekly scores have differed
 * this season. Either one alone is used if the other can't load.
 */
function GapChart({
  leagueId,
  rows,
  own,
}: {
  leagueId: number;
  rows: LeagueStandingRow[];
  own: number | null;
}) {
  const me = own === null ? undefined : rows.find((r) => r.entry === own);
  const key = me ? `${leagueId}:${me.entry}` : null;
  const history = useLoad(key, () => getLeagueHistory(leagueId, me!.entry));
  const striking = useLoad(key, () => getLeagueStriking(leagueId, me!.entry));

  const series = new Map(
    history?.ok ? history.data.members.map((m) => [m.entry, m.series]) : [],
  );
  const mine = me ? series.get(me.entry) : undefined;
  const squadStats = new Map(
    striking?.ok ? striking.data.members.map((m) => [m.entry, m]) : [],
  );

  // entry -> next-GW swing stats (squads + history blended), plus hover detail
  const swings = new Map<number, { stats: PairStats; detail: string[] }>();
  for (const r of rows) {
    if (!me || r.entry === me.entry) continue;
    const theirs = series.get(r.entry);
    const hist = mine && theirs ? pairStats(mine, theirs) : null;
    const sq = squadStats.get(r.entry);
    const stats = combineStats(
      sq ? { mu: sq.mu, sigma: sq.sigma, n: 0 } : null,
      hist,
    );
    if (!stats) continue;
    const detail: string[] = [];
    if (sq && striking?.ok)
      detail.push(
        `GW${striking.data.picks_gw} squads: ${signed(sq.mu)} ±${Math.round(sq.sigma)}${
          sq.swing.length ? ` (${sq.swing.map(swingLabel).join(", ")})` : ""
        }`,
      );
    if (hist)
      detail.push(
        `season form: ${signed(hist.mu)} ±${Math.round(hist.sigma)} over ${hist.n} GWs`,
      );
    swings.set(r.entry, { stats, detail });
  }

  if (rows.length === 0) return null;
  const top = rows[0];
  const maxGap = Math.max(1, top.total - rows[rows.length - 1].total);
  const pct = (gap: number) => Math.min(100, Math.max(0, (gap / maxGap) * 100));
  const topLabel = top.rank === 1 ? "1st" : `#${top.rank}`;
  const myGap = me ? top.total - me.total : null;

  const squadsOk = striking?.ok === true;
  const historyOk = history?.ok === true;
  const nextGw = striking?.ok ? `GW${striking.data.next_gw}` : "next gameweek";
  let note: string;
  if (own === null)
    note = "Connect your team to see who's within striking distance of you.";
  else if (!me)
    note =
      "You're not on this page of the standings — striking distance shows on the page you're on.";
  else if (!striking || !history) note = "Loading striking distance…";
  else if (!squadsOk && !historyOk)
    note =
      "Couldn't load squads or season histories, so striking distance isn't shown.";
  else
    note = `Swap = how likely you and they swap places in ${nextGw}, from ${
      squadsOk && historyOk
        ? "the players you don't share (FPL expected points) blended with how your weekly scores have differed this season"
        : squadsOk
          ? "the players you don't share (FPL expected points); season histories didn't load"
          : "how your weekly scores have differed this season; squads didn't load"
    }. The shaded band is the chaser's reach at ≥5%: a dot inside it is in striking distance.`;

  return (
    <div>
      <div className="border-border bg-surface rounded-lg border text-sm tabular-nums">
        <div
          className={`${GAP_COLS} bg-background text-muted rounded-t-lg py-2 text-xs font-medium`}
        >
          <span>Rank</span>
          <span>Team</span>
          <span>Gap to {topLabel}</span>
          <span className="text-right">Behind {topLabel}</span>
          <span className="hidden text-right sm:block">To above</span>
          <span
            className="text-right"
            title="Chance this team and you swap places next gameweek"
          >
            Swap
          </span>
        </div>
        {rows.map((r, i) => {
          const isOwn = me !== undefined && r.entry === me.entry;
          const gap = top.total - r.total;
          const prevGap = i === 0 ? 0 : top.total - rows[i - 1].total;
          const toAbove = gap - prevGap;
          const x = pct(gap);
          const px = pct(prevGap);

          // striking distance relative to you
          const swing = me && !isOwn ? swings.get(r.entry) : undefined;
          const stats = swing?.stats ?? null;
          const lead = me ? me.total - r.total : 0; // > 0: they're chasing you
          const chance = stats ? swapChance(lead, stats) : null;
          const inRange = chance !== null && chance >= STRIKE_THRESHOLD;
          let band: { from: number; to: number } | null = null;
          if (stats && myGap !== null) {
            const reach = strikingReach(lead, stats);
            band =
              lead >= 0
                ? { from: pct(myGap), to: pct(myGap + reach) }
                : { from: pct(myGap - reach), to: pct(myGap) };
          }

          let title = `${r.entry_name}: ${fmt(r.total)} pts · ${
            gap === 0
              ? `top of ${topLabel === "1st" ? "the league" : "this page"}`
              : `${fmt(gap)} behind ${topLabel}`
          }${i > 0 ? ` · ${fmt(toAbove)} behind #${rows[i - 1].rank}` : ""}`;
          if (swing && chance !== null)
            title += `\n${fmtChance(chance)} chance ${
              lead >= 0 ? "they pass you" : "you pass them"
            } next GW\n${swing.detail.join("\n")}`;

          return (
            <div
              key={r.entry}
              title={title}
              className={`${GAP_COLS} border-border border-t py-1.5 transition-colors ${
                isOwn ? "bg-accent/10 font-semibold" : "hover:bg-background"
              }`}
            >
              <span>{r.rank}</span>
              <Link
                href={managerHref(r.entry, leagueId)}
                className="truncate hover:underline"
              >
                {r.entry_name}
              </Link>
              <div className="relative h-4">
                {/* chaser's reach next GW */}
                {band && band.to > band.from && (
                  <div
                    className="bg-accent/15 absolute inset-y-0 rounded-sm"
                    style={{
                      left: `${band.from}%`,
                      width: `${band.to - band.from}%`,
                    }}
                  />
                )}
                {/* axis */}
                <div className="bg-border absolute inset-x-0 top-1/2 h-px -translate-y-1/2" />
                {/* you */}
                {myGap !== null && !isOwn && (
                  <div
                    className="border-accent/60 absolute inset-y-0 border-l border-dashed"
                    style={{ left: `${pct(myGap)}%` }}
                  />
                )}
                {/* top-of-page → team above */}
                {px > 0 && (
                  <div
                    className="bg-muted/40 absolute top-1/2 h-0.5 -translate-y-1/2 rounded-full"
                    style={{ left: 0, width: `${px}%` }}
                  />
                )}
                {/* gap to the team directly above */}
                {x > px && (
                  <div
                    className="bg-accent absolute top-1/2 h-0.5 -translate-y-1/2 rounded-full"
                    style={{ left: `${px}%`, width: `${x - px}%` }}
                  />
                )}
                <div
                  className={`bg-accent ring-surface absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ${
                    isOwn ? "size-3" : ""
                  }`}
                  style={{ left: `${x}%` }}
                />
              </div>
              <span className="text-right">
                {gap === 0 ? "–" : `−${fmt(gap)}`}
              </span>
              <span className="text-muted hidden text-right sm:block">
                {i === 0 ? "–" : toAbove === 0 ? "level" : `−${fmt(toAbove)}`}
              </span>
              <span
                className={`text-right ${
                  inRange ? "text-foreground font-semibold" : "text-muted"
                }`}
              >
                {isOwn ? "you" : chance === null ? "–" : fmtChance(chance)}
              </span>
            </div>
          );
        })}
        {/* x-axis scale for the gap chart */}
        <div
          className={`${GAP_COLS} border-border text-muted border-t py-1.5 text-xs`}
        >
          <span />
          <span />
          <span className="flex justify-between">
            <span>{topLabel}</span>
            <span>−{fmt(maxGap)} pts</span>
          </span>
        </div>
      </div>
      <p className="text-muted mt-2 text-xs">{note}</p>
    </div>
  );
}

/** A manager's FPL team ID, linking to their team on the official site. */
function TeamId({ id }: { id: number }) {
  return (
    <a
      href={`https://fantasy.premierleague.com/entry/${id}/history`}
      target="_blank"
      rel="noopener noreferrer"
      className="text-muted hover:text-foreground font-mono text-xs hover:underline"
      title={`Open team ${id} on fantasy.premierleague.com`}
    >
      {id}
    </a>
  );
}
