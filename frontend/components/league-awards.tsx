"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useEntryId } from "./entry-id";
import { useLoad } from "./league-insights";
import { managerHref } from "./standings-table";
import { getLeagueAwards, type LeagueAward } from "@/lib/api";

const firstName = (name: string) => name.split(" ")[0] || name;

const winnersText = (a: LeagueAward) =>
  a.winners.map((w) => firstName(w.player_name)).join(", ");

/** One award as a sentence for the "did you know?" strip. */
function awardFact(a: LeagueAward): string {
  const w = a.winners;
  const detail = w.length === 1 ? ` (${w[0].detail})` : "";
  return `${a.emoji} ${a.title}: ${winnersText(a)} — ${a.value}${detail}`;
}

function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

const FACT_INTERVAL_MS = 8000;

/** A single season fact above the standings. Moves on by itself every few
 * seconds (paused while hovered or focused, or the tab is hidden); tap for
 * the next one straight away. */
export function DidYouKnow({ leagueId }: { leagueId: number }) {
  // shuffled once per load, so each visit opens on a different fact
  const res = useLoad(`facts-${leagueId}`, () =>
    getLeagueAwards(leagueId).then((d) =>
      shuffle([...d.facts, ...d.awards.map(awardFact)]),
    ),
  );
  const facts = res?.ok ? res.data : [];
  const [i, setI] = useState(0);
  // the outgoing fact, kept while it animates out
  const [prev, setPrev] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  // screen readers hear a fact only when the user asked for it, not every tick
  const [announce, setAnnounce] = useState(false);

  // restarts on every change, so a tap gives the new fact a full interval
  useEffect(() => {
    if (paused || facts.length < 2) return;
    const id = setInterval(() => {
      if (document.hidden) return;
      setAnnounce(false);
      setPrev(i);
      setI((i + 1) % facts.length);
    }, FACT_INTERVAL_MS);
    return () => clearInterval(id);
  }, [i, paused, facts.length]);

  if (facts.length === 0) return null;
  return (
    <button
      type="button"
      onClick={() => {
        setAnnounce(true);
        setPrev(i);
        setI((i + 1) % facts.length);
      }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="border-border bg-surface hover:border-accent/50 mb-4 flex w-full items-start gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors"
      aria-label="Did you know? Show the next fact"
    >
      <span className="text-accent shrink-0 font-semibold">Did you know?</span>
      {/* every fact sits in one grid cell: the invisible copies hold the box
          at the longest fact's height, so changing facts never shifts the page */}
      <span className="grid min-w-0 flex-1">
        {facts.map((f, k) => (
          <span key={k} aria-hidden className="invisible [grid-area:1/1]">
            {f}
          </span>
        ))}
        {prev !== null && prev !== i && (
          <span
            key={`out-${prev}`}
            aria-hidden
            className="fact-out [grid-area:1/1]"
            onAnimationEnd={() => setPrev(null)}
          >
            {facts[prev]}
          </span>
        )}
        <span
          key={i}
          aria-live={announce ? "polite" : "off"}
          className="fact-in [grid-area:1/1]"
        >
          {facts[i]}
        </span>
      </span>
      <span className="text-muted shrink-0 text-xs tabular-nums">
        {i + 1}/{facts.length} ↻
      </span>
    </button>
  );
}

/** Grid of season awards; tap a card for what earned it. */
export function SeasonAwards({ leagueId }: { leagueId: number }) {
  const res = useLoad(String(leagueId), () => getLeagueAwards(leagueId));
  const [entryId] = useEntryId();
  const own = entryId === null ? null : Number(entryId);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <section className="mt-8 space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-display text-lg font-semibold">Season awards</h2>
        {res?.ok && res.data.gw && (
          <span className="text-muted text-xs">After GW{res.data.gw}</span>
        )}
      </div>
      {res === null ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }, (_, k) => (
            <div
              key={k}
              className="border-border bg-surface h-24 animate-pulse rounded-lg border"
            />
          ))}
        </div>
      ) : !res.ok ? (
        <p className="text-muted border-border bg-surface rounded-lg border p-4 text-sm">
          Couldn&apos;t load the season awards right now.
        </p>
      ) : res.data.awards.length === 0 ? (
        <p className="text-muted border-border bg-surface rounded-lg border p-4 text-sm">
          Awards appear once the first gameweek is played.
        </p>
      ) : (
        <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {res.data.awards.map((a) => (
            <AwardCard
              key={a.key}
              award={a}
              leagueId={leagueId}
              mine={own !== null && a.winners.some((w) => w.entry === own)}
              open={open === a.key}
              onToggle={() => setOpen(open === a.key ? null : a.key)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function AwardCard({
  award: a,
  leagueId,
  mine,
  open,
  onToggle,
}: {
  award: LeagueAward;
  leagueId: number;
  mine: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const changed = a.previous !== null || a.is_new;
  return (
    <div
      className={`bg-surface rounded-lg border text-sm ${
        mine ? "border-accent/60" : "border-border"
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full p-3 text-left"
      >
        <div className="flex items-start justify-between gap-2">
          <span className="font-semibold">
            <span aria-hidden className="mr-1">
              {a.emoji}
            </span>
            {a.title}
          </span>
          {changed && (
            <span className="bg-accent/15 text-accent shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase">
              New
            </span>
          )}
        </div>
        <div className="mt-1 truncate font-medium" title={winnersText(a)}>
          {winnersText(a)}
        </div>
        <div className="text-muted text-xs tabular-nums">{a.value}</div>
      </button>
      {open && (
        <div className="border-border space-y-2 border-t p-3 text-xs">
          <p className="text-muted">{a.blurb}</p>
          <ul className="space-y-1.5">
            {a.winners.map((w) => (
              <li key={w.entry}>
                <Link
                  href={managerHref(w.entry, leagueId)}
                  className="font-medium hover:underline"
                >
                  {w.player_name}
                </Link>
                <span className="text-muted"> · {w.entry_name}</span>
                <div>{w.detail}</div>
              </li>
            ))}
          </ul>
          {a.previous && (
            <p className="text-muted">
              Taken from{" "}
              {a.previous.map((p) => firstName(p.player_name)).join(", ")} this
              week
            </p>
          )}
        </div>
      )}
    </div>
  );
}
