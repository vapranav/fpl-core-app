"use client";

import { useState } from "react";
import { CHIPS, CHIP_SHORT, useLoad } from "./league-insights";
import { LineChart, SERIES_COLORS } from "./line-chart";
import { SquadPitch } from "./squad-pitch";
import {
  getManagerTeam,
  type ManagerGameweek,
  type ManagerHistory,
} from "@/lib/api";

const POINTS_H = "h-48";
const TRANSFERS_H = "h-14";

const fmt = (n: number) => n.toLocaleString("en-GB");
const chipName = (c: string) => CHIPS[c] ?? c;
const chipShort = (c: string) => CHIP_SHORT[c] ?? c;
const signed = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n)}`;

/**
 * A manager's season in detail: headline numbers, points per gameweek against
 * that week's average, transfers and chips, overall rank over time, the squad
 * for any gameweek (pick one on the chart or in the table) and a full
 * gameweek-by-gameweek table.
 */
export function ManagerSeason({
  entryId,
  history,
  initialGameweek,
}: {
  entryId: number;
  history: ManagerHistory;
  initialGameweek?: number;
}) {
  const { series, chips } = history;
  const last = series.at(-1)?.event ?? null;
  const [selected, setSelected] = useState(initialGameweek ?? last);

  if (series.length === 0)
    return <p className="text-muted text-sm">No gameweeks played yet.</p>;

  const chipAt = new Map(chips.map((c) => [c.event, c.name]));
  const gameweekSquad = selected !== null && (
    <section>
      <SectionTitle
        title={`GW${selected} squad`}
        hint="Picks become public at each gameweek's deadline."
      />
      <GameweekSquad entryId={entryId} gw={selected} />
    </section>
  );
  return (
    <div className="space-y-8">
      {initialGameweek !== undefined && gameweekSquad}
      <Summary series={series} chips={chips} />

      <section>
        <SectionTitle
          title="Points by gameweek"
          hint="Click a gameweek to change the displayed squad."
        />
        <SeasonChart
          series={series}
          chipAt={chipAt}
          selected={selected}
          onSelect={setSelected}
        />
      </section>

      <section>
        <SectionTitle title="Overall rank" />
        <div className="border-border bg-surface rounded-lg border p-3">
          <LineChart
            reversed
            zeroBased={false}
            series={[
              {
                name: "Overall rank",
                color: SERIES_COLORS[0],
                emphasis: true,
                data: series.map((g) => ({
                  x: g.event,
                  y: g.overall_rank,
                })),
              },
            ]}
          />
        </div>
      </section>

      {initialGameweek === undefined && gameweekSquad}

      <section>
        <SectionTitle title="Gameweek by gameweek" />
        <GameweekTable
          series={series}
          chipAt={chipAt}
          selected={selected}
          onSelect={setSelected}
        />
      </section>
    </div>
  );
}

function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4">
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      {hint && <p className="text-muted text-xs">{hint}</p>}
    </div>
  );
}

// ---- headline numbers -------------------------------------------------------

function Summary({
  series,
  chips,
}: {
  series: ManagerGameweek[];
  chips: ManagerHistory["chips"];
}) {
  const sum = (f: (g: ManagerGameweek) => number) =>
    series.reduce((a, g) => a + f(g), 0);
  const withAvg = series.filter((g) => g.average != null);
  const beatAvg = withAvg.filter((g) => g.points > g.average!).length;
  const vsAvg = withAvg.reduce((a, g) => a + g.points - g.average!, 0);
  const best = series.reduce((b, g) => (g.points > b.points ? g : b));
  const worst = series.reduce((w, g) => (g.points < w.points ? g : w));
  const ranks = series.filter((g) => g.overall_rank != null);
  const bestRank = ranks.reduce<ManagerGameweek | null>(
    (b, g) => (!b || g.overall_rank! < b.overall_rank! ? g : b),
    null,
  );
  const hits = sum((g) => g.event_transfers_cost ?? 0);

  const tiles: { label: string; value: string; sub?: string }[] = [
    {
      label: "Average",
      value: (sum((g) => g.points) / series.length).toFixed(1),
      sub: withAvg.length
        ? `${signed(Math.round((vsAvg / withAvg.length) * 10) / 10)} vs GW avg`
        : undefined,
    },
    {
      label: "Beat GW average",
      value: withAvg.length ? `${beatAvg}/${withAvg.length}` : "–",
      sub: withAvg.length
        ? `${signed(vsAvg)} pts over the season`
        : "averages unavailable",
    },
    {
      label: "Best gameweek",
      value: `${best.points}`,
      sub: `GW${best.event} · worst ${worst.points} (GW${worst.event})`,
    },
    {
      label: "Best overall rank",
      value: bestRank ? fmt(bestRank.overall_rank!) : "–",
      sub: bestRank ? `GW${bestRank.event}` : undefined,
    },
    {
      label: "Transfers",
      value: `${sum((g) => g.event_transfers ?? 0)}`,
      sub: hits ? `−${hits} pts in hits` : "no hits taken",
    },
    {
      label: "Bench points",
      value: fmt(sum((g) => g.points_on_bench ?? 0)),
      sub: "left on the bench",
    },
  ];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {tiles.map((t) => (
          <div
            key={t.label}
            className="border-border bg-surface rounded-lg border px-3 py-2"
          >
            <div className="text-muted text-xs">{t.label}</div>
            <div className="text-xl font-semibold tabular-nums">{t.value}</div>
            {t.sub && (
              <div className="text-muted truncate text-xs tabular-nums">
                {t.sub}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <span className="text-muted mr-1">Chips played</span>
        {chips.length === 0 ? (
          <span>none yet</span>
        ) : (
          chips.map((c) => (
            <span
              key={`${c.name}-${c.event}`}
              className="bg-border rounded px-2 py-0.5 text-xs font-medium"
            >
              {chipName(c.name)} · GW{c.event}
            </span>
          ))
        )}
      </div>
    </div>
  );
}

// ---- points / transfers / chips chart --------------------------------------

/**
 * One column per gameweek: points (bar, with that gameweek's average across
 * all managers as a dashed marker), transfers below on their own scale (hits
 * in amber), and the chip played labelled above the bar.
 */
function SeasonChart({
  series,
  chipAt,
  selected,
  onSelect,
}: {
  series: ManagerGameweek[];
  chipAt: Map<number, string>;
  selected: number | null;
  onSelect: (gw: number) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const maxPts = Math.max(
    1,
    ...series.map((g) => Math.max(g.points, g.average ?? 0)),
  );
  const maxTx = Math.max(1, ...series.map((g) => g.event_transfers ?? 0));
  const shown = hover === null ? null : series[hover];

  return (
    <div className="border-border bg-surface rounded-lg border p-3">
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <div className="flex">
          {/* y labels: each panel's max, so both scales are readable */}
          <div className="text-muted flex w-10 shrink-0 flex-col pr-1.5 text-right text-[10px]">
            <span className="h-5" />
            <span className={`${POINTS_H} leading-none`}>
              {maxPts}
              <span className="block">pts</span>
            </span>
            <span className={`${TRANSFERS_H} pt-1 leading-none`}>
              {maxTx}
              <span className="block">tr.</span>
            </span>
            <span className="h-5" />
          </div>
          <div className="flex min-w-0 flex-1 gap-0.5">
            {series.map((g, i) => (
              <Column
                key={g.event}
                g={g}
                chip={chipAt.get(g.event)}
                maxPts={maxPts}
                maxTx={maxTx}
                active={hover === i || selected === g.event}
                dim={hover !== null && hover !== i}
                showLabel={
                  series.length <= 20 || g.event % 5 === 0 || g.event === 1
                }
                onHover={() => setHover(i)}
                onSelect={() => onSelect(g.event)}
              />
            ))}
          </div>
        </div>
        {shown && (
          <Tooltip
            g={shown}
            chip={chipAt.get(shown.event)}
            left={((hover! + 0.5) / series.length) * 100}
          />
        )}
      </div>
      <div className="text-muted mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="bg-accent inline-block h-3 w-2 rounded-t-sm" />
          Points
        </span>
        <span className="flex items-center gap-1.5">
          <span className="border-foreground/70 inline-block w-4 border-t-2 border-dashed" />
          Gameweek average (all managers)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="bg-muted/60 inline-block h-2 w-2 rounded-b-sm" />
          Transfers
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-b-sm bg-amber-500" />
          Transfers with a hit
        </span>
        <span>
          <span className="text-foreground font-semibold">WC</span> etc.: chip
          played
        </span>
      </div>
    </div>
  );
}

function Column({
  g,
  chip,
  maxPts,
  maxTx,
  active,
  dim,
  showLabel,
  onHover,
  onSelect,
}: {
  g: ManagerGameweek;
  chip: string | undefined;
  maxPts: number;
  maxTx: number;
  active: boolean;
  dim: boolean;
  showLabel: boolean;
  onHover: () => void;
  onSelect: () => void;
}) {
  const tx = g.event_transfers ?? 0;
  const hit = (g.event_transfers_cost ?? 0) > 0;
  return (
    <button
      type="button"
      className={`flex min-w-0 flex-1 cursor-pointer flex-col items-stretch transition-opacity ${
        dim ? "opacity-50" : ""
      }`}
      onMouseEnter={onHover}
      onFocus={onHover}
      onClick={onSelect}
      aria-label={`GW${g.event}: ${g.points} points${
        g.average != null ? ` (average ${g.average})` : ""
      }, ${tx} transfers${hit ? ` (−${g.event_transfers_cost} hit)` : ""}${
        chip ? `, ${chipName(chip)}` : ""
      }`}
    >
      <span className="h-5 truncate text-center text-[10px] leading-5 font-semibold">
        {chip ? chipShort(chip) : ""}
      </span>
      <div className={`${POINTS_H} relative flex items-end`}>
        {g.average != null && (
          <div
            className="border-foreground/70 pointer-events-none absolute inset-x-0 z-[1] border-t-2 border-dashed"
            style={{ bottom: `${(g.average / maxPts) * 100}%` }}
          />
        )}
        <div
          className={`w-full rounded-t ${active ? "bg-foreground" : "bg-accent"}`}
          style={{ height: `${(Math.max(0, g.points) / maxPts) * 100}%` }}
        />
      </div>
      <div className={`${TRANSFERS_H} border-border flex items-start border-t`}>
        {tx > 0 && (
          <div
            className={`w-full rounded-b ${
              hit ? "bg-amber-500" : active ? "bg-foreground/60" : "bg-muted/60"
            }`}
            style={{ height: `${(tx / maxTx) * 100}%` }}
          />
        )}
      </div>
      <span className="text-muted h-5 text-center text-[10px] leading-5">
        {showLabel ? g.event : ""}
      </span>
    </button>
  );
}

function Tooltip({
  g,
  chip,
  left,
}: {
  g: ManagerGameweek;
  chip: string | undefined;
  left: number;
}) {
  const cost = g.event_transfers_cost ?? 0;
  return (
    <div
      className="border-border bg-surface pointer-events-none absolute top-0 z-10 rounded-md border px-2 py-1 text-xs whitespace-nowrap shadow-md"
      style={{
        left: `${left}%`,
        transform: `translateX(${left > 60 ? "-105%" : "5%"})`,
      }}
    >
      <div className="font-semibold">GW{g.event}</div>
      <div>
        {g.points} pts{cost ? ` (−${cost} hit, ${g.points - cost} net)` : ""}
      </div>
      {g.average != null && (
        <div className="text-muted">
          GW avg {g.average} ({signed(g.points - g.average)})
        </div>
      )}
      <div>
        {g.event_transfers ?? 0} transfer
        {(g.event_transfers ?? 0) === 1 ? "" : "s"}
      </div>
      {chip && <div>{chipName(chip)}</div>}
      {g.points_on_bench ? (
        <div className="text-muted">{g.points_on_bench} on bench</div>
      ) : null}
      {g.overall_rank ? (
        <div className="text-muted">OR {fmt(g.overall_rank)}</div>
      ) : null}
    </div>
  );
}

// ---- squad for a gameweek ---------------------------------------------------

function GameweekSquad({ entryId, gw }: { entryId: number; gw: number }) {
  const res = useLoad(`${entryId}:${gw}`, () => getManagerTeam(entryId, gw));
  if (!res) return <p className="text-muted text-sm">Loading squad…</p>;
  if (!res.ok)
    return (
      <p className="text-muted text-sm">Couldn&apos;t load the GW{gw} squad.</p>
    );
  return <SquadPitch team={res.data} />;
}

// ---- table ------------------------------------------------------------------

function GameweekTable({
  series,
  chipAt,
  selected,
  onSelect,
}: {
  series: ManagerGameweek[];
  chipAt: Map<number, string>;
  selected: number | null;
  onSelect: (gw: number) => void;
}) {
  return (
    <div className="border-border bg-surface overflow-x-auto rounded-lg border">
      <table className="w-full text-sm tabular-nums">
        <thead className="bg-background text-muted text-right text-xs">
          <tr>
            <th className="px-3 py-2 text-left font-medium">GW</th>
            <th className="px-3 py-2 font-medium">Points</th>
            <th className="px-3 py-2 font-medium">GW avg</th>
            <th className="px-3 py-2 font-medium">vs avg</th>
            <th className="px-3 py-2 font-medium">Transfers</th>
            <th className="px-3 py-2 font-medium">Hit</th>
            <th className="hidden px-3 py-2 font-medium sm:table-cell">
              Bench
            </th>
            <th className="px-3 py-2 text-left font-medium">Chip</th>
            <th className="hidden px-3 py-2 font-medium sm:table-cell">
              Total
            </th>
            <th className="px-3 py-2 font-medium">Overall rank</th>
            <th className="hidden px-3 py-2 font-medium md:table-cell">
              Value
            </th>
          </tr>
        </thead>
        <tbody>
          {[...series].reverse().map((g) => {
            const diff = g.average != null ? g.points - g.average : null;
            const chip = chipAt.get(g.event);
            const cost = g.event_transfers_cost ?? 0;
            return (
              <tr
                key={g.event}
                onClick={() => onSelect(g.event)}
                className={`border-border cursor-pointer border-t text-right transition-colors ${
                  selected === g.event
                    ? "bg-accent/10 font-semibold"
                    : "hover:bg-background"
                }`}
              >
                <td className="px-3 py-1.5 text-left">{g.event}</td>
                <td className="px-3 py-1.5 font-semibold">{g.points}</td>
                <td className="text-muted px-3 py-1.5">{g.average ?? "–"}</td>
                <td
                  className={`px-3 py-1.5 ${
                    diff === null
                      ? "text-muted"
                      : diff > 0
                        ? "text-green-700 dark:text-green-400"
                        : diff < 0
                          ? "text-red-600 dark:text-red-400"
                          : ""
                  }`}
                >
                  {diff === null ? "–" : signed(diff)}
                </td>
                <td className="px-3 py-1.5">{g.event_transfers ?? "–"}</td>
                <td
                  className={`px-3 py-1.5 ${cost ? "text-amber-700 dark:text-amber-400" : "text-muted"}`}
                >
                  {cost ? `−${cost}` : "–"}
                </td>
                <td className="text-muted hidden px-3 py-1.5 sm:table-cell">
                  {g.points_on_bench ?? "–"}
                </td>
                <td className="px-3 py-1.5 text-left">
                  {chip ? (
                    <span
                      className="bg-border rounded px-1.5 py-0.5 text-[11px] font-medium"
                      title={chipName(chip)}
                    >
                      {chipShort(chip)}
                    </span>
                  ) : (
                    ""
                  )}
                </td>
                <td className="hidden px-3 py-1.5 sm:table-cell">
                  {fmt(g.total_points)}
                </td>
                <td className="px-3 py-1.5">
                  {g.overall_rank ? fmt(g.overall_rank) : "–"}
                </td>
                <td className="text-muted hidden px-3 py-1.5 md:table-cell">
                  {g.value != null ? `£${(g.value / 10).toFixed(1)}m` : "–"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
