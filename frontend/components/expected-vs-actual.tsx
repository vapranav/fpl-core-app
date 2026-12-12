"use client";

import Link from "next/link";
import { Fragment, useEffect, useState } from "react";
import { useEntryId } from "./entry-id";
import { LocalTime } from "./local-time";
import { PlayerPhoto } from "./player-photo";
import {
  getExpectedVsActual,
  type ExpectedGameweek,
  type ExpectedVsActual as Data,
} from "@/lib/api";

const CHIPS: Record<string, string> = {
  wildcard: "Wildcard",
  freehit: "Free Hit",
  bboost: "Bench Boost",
  "3xc": "Triple Captain",
  manager: "Assistant Manager",
};

const f1 = (n: number) => n.toFixed(1);

function Diff({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted">–</span>;
  const tone =
    Math.abs(value) < 0.05
      ? "text-muted"
      : value > 0
        ? "text-green-600 dark:text-green-400"
        : "text-red-600 dark:text-red-400";
  return (
    <span className={`font-semibold ${tone}`}>
      {value > 0 ? "+" : ""}
      {f1(value)}
    </span>
  );
}

type State =
  { status: "loading" } | { status: "error" } | { status: "ok"; data: Data };

/** Expected points saved before each gameweek's first kickoff vs points scored. */
export function ExpectedVsActual() {
  const [entryId] = useEntryId();
  const [result, setResult] = useState<{ id: string; state: State }>();

  useEffect(() => {
    if (!entryId) return;
    let cancelled = false;
    getExpectedVsActual(Number(entryId))
      .then(
        (data) =>
          !cancelled &&
          setResult({ id: entryId, state: { status: "ok", data } }),
      )
      .catch(
        () =>
          !cancelled && setResult({ id: entryId, state: { status: "error" } }),
      );
    return () => {
      cancelled = true;
    };
  }, [entryId]);

  if (!entryId)
    return (
      <div className="border-border bg-surface rounded-lg border p-6 text-sm">
        <p>Connect your FPL team first.</p>
        <Link
          href="/my-team"
          className="bg-accent mt-3 inline-block rounded-md px-3 py-1.5 font-medium text-white dark:text-neutral-900"
        >
          Go to My Team
        </Link>
      </div>
    );

  const state: State =
    result?.id === entryId ? result.state : { status: "loading" };

  if (state.status === "loading")
    return (
      <p
        role="status"
        className="text-muted border-border bg-surface rounded-lg border p-4 text-sm"
      >
        Loading your gameweeks…
      </p>
    );
  if (state.status === "error")
    return (
      <p className="border-border bg-surface rounded-lg border p-4 text-sm text-red-600 dark:text-red-400">
        Could not load expected vs actual points — try again.
      </p>
    );

  const gws = state.data.gameweeks;
  if (!gws.length)
    return (
      <div className="border-border bg-surface rounded-lg border p-6 text-sm">
        <p className="font-medium">No gameweeks to compare yet.</p>
        <p className="text-muted mt-1">
          FPL only publishes expected points for the upcoming gameweek, so FPL
          Core saves them itself, every few minutes until the first kickoff.
          Your first comparison appears here once the next deadline passes.
        </p>
      </div>
    );

  return <Review gameweeks={gws} />;
}

function Review({ gameweeks }: { gameweeks: ExpectedGameweek[] }) {
  const [open, setOpen] = useState<number | null>(gameweeks[0]?.event ?? null);
  const scored = gameweeks.filter((g) => g.actual !== null);
  const totalExpected = scored.reduce((s, g) => s + g.expected, 0);
  const totalActual = scored.reduce((s, g) => s + (g.actual ?? 0), 0);

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-3 gap-3">
        {[
          { label: "Expected", value: f1(totalExpected) },
          { label: "Actual", value: String(totalActual) },
          {
            label: `Difference · ${scored.length} GW${scored.length === 1 ? "" : "s"}`,
            value: <Diff value={totalActual - totalExpected} />,
          },
        ].map((s) => (
          <div
            key={s.label}
            className="border-border bg-surface rounded-lg border p-3"
          >
            <dt className="text-muted text-xs">{s.label}</dt>
            <dd className="font-display mt-0.5 text-2xl font-bold tabular-nums">
              {s.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="border-border bg-surface overflow-x-auto rounded-lg border">
        <table className="w-full text-sm tabular-nums">
          <thead className="bg-background text-left">
            <tr>
              <th className="px-3 py-2 font-medium">GW</th>
              <th className="px-3 py-2 text-right font-medium">Expected</th>
              <th className="px-3 py-2 text-right font-medium">Actual</th>
              <th className="px-3 py-2 text-right font-medium">+/–</th>
              <th className="hidden px-3 py-2 font-medium sm:table-cell">
                Chip
              </th>
            </tr>
          </thead>
          <tbody>
            {gameweeks.map((g) => {
              const isOpen = open === g.event;
              return (
                <Fragment key={g.event}>
                  <tr className="border-border hover:bg-background border-t">
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => setOpen(isOpen ? null : g.event)}
                        aria-expanded={isOpen}
                        className="flex items-center gap-1.5 font-medium"
                      >
                        <span
                          aria-hidden
                          className={`text-muted text-xs transition-transform ${isOpen ? "rotate-90" : ""}`}
                        >
                          ▶
                        </span>
                        GW{g.event}
                        {!g.finished && (
                          <span className="bg-accent/15 text-accent rounded px-1.5 py-0.5 text-[10px] font-bold">
                            LIVE
                          </span>
                        )}
                      </button>
                    </td>
                    <td className="px-3 py-2 text-right">{f1(g.expected)}</td>
                    <td className="px-3 py-2 text-right font-semibold">
                      {g.actual ?? "–"}
                      {g.transfer_cost > 0 && (
                        <span
                          className="text-muted ml-1 text-xs font-normal"
                          title="Transfer hit, not counted in either number"
                        >
                          (−{g.transfer_cost})
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Diff
                        value={g.actual === null ? null : g.actual - g.expected}
                      />
                    </td>
                    <td className="text-muted hidden px-3 py-2 sm:table-cell">
                      {g.active_chip
                        ? (CHIPS[g.active_chip] ?? g.active_chip)
                        : ""}
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="border-border border-t">
                      <td colSpan={5} className="bg-background p-0">
                        <Players gw={g} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-muted text-xs">
        Expected is FPL&apos;s own expected points for each player, saved just
        before the gameweek&apos;s first kickoff and summed like Pick Team does:
        your starting XI, the captain counted twice (three times on Triple
        Captain), the bench only on Bench Boost. Actual is what FPL scored you,
        automatic subs included, before transfer hits.
      </p>
    </div>
  );
}

function Players({ gw }: { gw: ExpectedGameweek }) {
  return (
    <div className="p-3">
      <p className="text-muted mb-2 text-xs">
        Expected points saved <LocalTime iso={gw.captured_at} variant="short" />
        {gw.source === "ep_this" ? " (after the deadline)" : ""}
      </p>
      <table className="w-full text-sm tabular-nums">
        <thead className="text-muted text-left text-xs">
          <tr>
            <th className="py-1 font-medium">Player</th>
            <th className="py-1 text-right font-medium">xP</th>
            <th className="py-1 text-right font-medium">Pts</th>
            <th className="py-1 text-right font-medium">+/–</th>
          </tr>
        </thead>
        <tbody>
          {gw.players.map((p) => {
            const counted = p.planned_multiplier > 0 || p.multiplier > 0;
            return (
              <tr
                key={p.element}
                className={`border-border border-t ${p.squad_position === 12 ? "border-t-2" : ""} ${counted ? "" : "text-muted"}`}
              >
                <td className="py-1.5">
                  <div className="flex items-center gap-2">
                    <PlayerPhoto src={p.photo_url} alt={p.web_name} size={28} />
                    <Link
                      href={`/players/${p.element}`}
                      className="font-medium hover:underline"
                    >
                      {p.web_name}
                    </Link>
                    <span className="text-muted text-xs">
                      {p.team_short ?? ""}
                    </span>
                    {p.is_captain && (
                      <span className="bg-accent/15 text-accent rounded px-1.5 py-0.5 text-[10px] font-bold">
                        C
                      </span>
                    )}
                    {p.is_vice_captain && (
                      <span className="bg-border/50 text-muted rounded px-1.5 py-0.5 text-[10px] font-bold">
                        VC
                      </span>
                    )}
                    {p.multiplier > 0 && p.planned_multiplier === 0 && (
                      <span
                        className="text-muted text-[10px]"
                        title="Came on as an automatic sub"
                      >
                        sub in
                      </span>
                    )}
                    {p.multiplier === 0 && p.planned_multiplier > 0 && (
                      <span
                        className="text-muted text-[10px]"
                        title="Didn't play; replaced by an automatic sub"
                      >
                        subbed out
                      </span>
                    )}
                  </div>
                </td>
                <td className="py-1.5 text-right">
                  {p.ep === null ? "–" : f1(p.expected)}
                </td>
                <td className="py-1.5 text-right font-semibold">
                  {p.actual ?? "–"}
                </td>
                <td className="py-1.5 text-right">
                  <Diff
                    value={p.actual === null ? null : p.actual - p.expected}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
