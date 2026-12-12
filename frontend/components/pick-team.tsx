"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useEntryId } from "./entry-id";
import { FplSession } from "./fpl-session";
import { recoverFplToken, signOutFpl } from "./fpl-token";
import { FDR_STYLE } from "./fdr-table";
import { PitchMarkings, shirtUrl } from "./squad-pitch";
import {
  ApiRequestError,
  getPrivateTeam,
  savePickTeam,
  type PrivateChip,
  type PrivatePick,
} from "@/lib/api";

/** Who the player faces next gameweek, coloured by FPL difficulty. */
function NextOpponents({ p }: { p: PrivatePick }) {
  const fx = p.next_fixtures;
  const cls = "truncate py-0.5 text-[10px] font-bold sm:text-xs";
  if (fx === null)
    return (
      <div className={`${cls} bg-[#37003c] text-white`}>
        {p.team_short ?? "–"}
      </div>
    );
  if (fx.length === 0)
    return (
      <div
        className={`${cls} bg-neutral-400 text-white`}
        title="Blank gameweek: no fixture"
      >
        No game
      </div>
    );
  const double = fx.length > 1;
  return (
    <div className="flex">
      {fx.map((f, i) => (
        <div
          key={i}
          className={`${cls} min-w-0 flex-1 ${FDR_STYLE[f.difficulty] ?? FDR_STYLE[3]}`}
          title={`${f.is_home ? "Home" : "Away"} vs ${f.opponent_short} · difficulty ${f.difficulty}`}
        >
          {f.opponent_short}
          {double ? "" : ` (${f.is_home ? "H" : "A"})`}
        </div>
      ))}
    </div>
  );
}

const ROWS = ["Goalkeeper", "Defender", "Midfielder", "Forward"] as const;
const SHORT: Record<string, string> = {
  Goalkeeper: "GKP",
  Defender: "DEF",
  Midfielder: "MID",
  Forward: "FWD",
};
// [min, max] in the starting XI, as FPL enforces
const XI_LIMITS: Record<string, [number, number]> = {
  Goalkeeper: [1, 1],
  Defender: [3, 5],
  Midfielder: [2, 5],
  Forward: [1, 3],
};
const rank = (p: PrivatePick) =>
  ROWS.indexOf((p.position ?? "") as (typeof ROWS)[number]);

/** Why FPL would reject this lineup (empty when it's valid). */
function problems(picks: PrivatePick[]): string[] {
  const out: string[] = [];
  const xi = picks.filter((p) => p.squad_position <= 11);
  for (const [pos, [lo, hi]] of Object.entries(XI_LIMITS)) {
    const n = xi.filter((p) => p.position === pos).length;
    if (n < lo || n > hi)
      out.push(
        lo === hi
          ? `The starting XI needs exactly ${lo} ${pos.toLowerCase()} (has ${n})`
          : `The starting XI needs ${lo}–${hi} ${pos.toLowerCase()}s (has ${n})`,
      );
  }
  const subGk = picks.find((p) => p.squad_position === 12);
  if (subGk && subGk.position !== "Goalkeeper")
    out.push("The first bench slot is for the substitute goalkeeper");
  return out;
}

/** Number the XI 1-11 in formation order (keepers first); bench untouched. */
function normalize(picks: PrivatePick[]): PrivatePick[] {
  const xi = picks
    .filter((p) => p.squad_position <= 11)
    .sort((a, b) => rank(a) - rank(b) || a.squad_position - b.squad_position)
    .map((p, i) => ({ ...p, squad_position: i + 1 }));
  const bench = picks.filter((p) => p.squad_position > 11);
  return [...xi, ...bench].sort((a, b) => a.squad_position - b.squad_position);
}

/** Swap two players' slots; a benched armband passes to whoever comes on. */
function swap(picks: PrivatePick[], a: number, b: number): PrivatePick[] {
  const pa = picks.find((p) => p.element === a)!;
  const pb = picks.find((p) => p.element === b)!;
  let next = picks.map((p) =>
    p.element === a
      ? { ...p, squad_position: pb.squad_position }
      : p.element === b
        ? { ...p, squad_position: pa.squad_position }
        : p,
  );
  const off = next.find(
    (p) => p.squad_position > 11 && (p.is_captain || p.is_vice_captain),
  );
  if (off) {
    const on = off.element === a ? b : a;
    next = next.map((p) =>
      p.element === on
        ? {
            ...p,
            is_captain: off.is_captain,
            is_vice_captain: off.is_vice_captain,
          }
        : p.element === off.element
          ? { ...p, is_captain: false, is_vice_captain: false }
          : p,
    );
  }
  return normalize(next);
}

const signature = (picks: PrivatePick[]) =>
  picks
    .map(
      (p) =>
        `${p.element}:${p.squad_position}:${p.is_captain ? "C" : ""}${p.is_vice_captain ? "V" : ""}`,
    )
    .sort()
    .join(",");

// ---- page --------------------------------------------------------------------

export function PickTeam() {
  const [entryId] = useEntryId();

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

  return (
    <FplSession
      entryId={Number(entryId)}
      blurb="Changing your lineup needs you signed in to FPL, so FPL knows it's you."
    >
      {/* keyed by team only: a renewed token mustn't throw away unsaved edits */}
      {(token) => (
        <Editor key={entryId} entryId={Number(entryId)} token={token} />
      )}
    </FplSession>
  );
}

type Load =
  | { status: "loading" }
  | { status: "error"; message: string; expired: boolean }
  | { status: "ok" };

function errorOf(err: unknown, fallback: string) {
  const status = err instanceof ApiRequestError ? err.status : 0;
  return {
    expired: status === 401,
    message:
      status === 401
        ? "FPL rejected your sign-in — it has probably expired."
        : err instanceof ApiRequestError && err.detail
          ? err.detail
          : fallback,
  };
}

function Editor({ entryId, token }: { entryId: number; token: string }) {
  // latest token for requests, without reloading the team when it's renewed
  const tokenRef = useRef(token);
  useEffect(() => {
    tokenRef.current = token;
  }, [token]);
  const [reload, setReload] = useState(0);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [saved, setSaved] = useState<PrivatePick[]>([]);
  const [meta, setMeta] = useState<{
    event: number | null;
    chips: PrivateChip[];
  }>({ event: null, chips: [] });
  const [picks, setPicks] = useState<PrivatePick[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getPrivateTeam(entryId, tokenRef.current)
      .then((d) => {
        if (cancelled) return;
        setSaved(d.picks);
        setPicks(d.picks);
        setMeta({ event: d.next_event, chips: d.chips });
        setLoad({ status: "ok" });
      })
      .catch(async (err) => {
        if (cancelled) return;
        const e = errorOf(err, "Could not load your team from FPL — try again");
        // rejected token: renew it and load again (or fall back to sign-in)
        if (e.expired && (await recoverFplToken())) {
          if (!cancelled) setReload((n) => n + 1);
          return;
        }
        if (!cancelled) setLoad({ status: "error", ...e });
      });
    return () => {
      cancelled = true;
    };
  }, [entryId, reload]);

  const dirty = useMemo(
    () => signature(picks) !== signature(saved),
    [picks, saved],
  );
  const issues = useMemo(() => problems(picks), [picks]);
  const sel = picks.find((p) => p.element === selected) ?? null;

  function onTap(p: PrivatePick) {
    setNotice(null);
    if (selected === null || selected === p.element) {
      setSelected(selected === p.element ? null : p.element);
      return;
    }
    const a = picks.find((x) => x.element === selected)!;
    // two starters: nothing to swap, just move the selection
    if (a.squad_position <= 11 && p.squad_position <= 11) {
      setSelected(p.element);
      return;
    }
    const next = swap(picks, a.element, p.element);
    const bad = problems(next);
    if (bad.length) {
      setNotice({ ok: false, text: `Can't swap: ${bad[0]}` });
      return;
    }
    setPicks(next);
    setSelected(null);
  }

  function armband(kind: "captain" | "vice") {
    if (!sel) return;
    setPicks((ps) => {
      const old = ps.find((p) =>
        kind === "captain" ? p.is_captain : p.is_vice_captain,
      );
      return ps.map((p) => {
        if (p.element === sel.element)
          return {
            ...p,
            is_captain: kind === "captain",
            is_vice_captain: kind === "vice",
          };
        // the two armbands trade places if the other holder is picked
        if (
          kind === "captain" &&
          sel.is_vice_captain &&
          old &&
          p.element === old.element
        )
          return { ...p, is_captain: false, is_vice_captain: true };
        if (
          kind === "vice" &&
          sel.is_captain &&
          old &&
          p.element === old.element
        )
          return { ...p, is_captain: true, is_vice_captain: false };
        if (kind === "captain" && p.is_captain)
          return { ...p, is_captain: false };
        if (kind === "vice" && p.is_vice_captain)
          return { ...p, is_vice_captain: false };
        return p;
      });
    });
    setSelected(null);
  }

  async function save() {
    setSaving(true);
    setNotice(null);
    const lineup = picks.map((p) => ({
      element: p.element,
      position: p.squad_position,
      is_captain: p.is_captain,
      is_vice_captain: p.is_vice_captain,
    }));
    try {
      let d;
      try {
        d = await savePickTeam(entryId, tokenRef.current, lineup);
      } catch (err) {
        // token rejected: renew it once and retry
        if (!errorOf(err, "").expired) throw err;
        const fresh = await recoverFplToken();
        if (!fresh) throw err;
        d = await savePickTeam(entryId, fresh, lineup);
      }
      setSaved(d.picks);
      setPicks(d.picks);
      setMeta({ event: d.next_event, chips: d.chips });
      setNotice({ ok: true, text: "Saved to FPL ✓" });
    } catch (err) {
      const e = errorOf(err, "Could not save — try again");
      setNotice({ ok: false, text: e.message });
    } finally {
      setSaving(false);
    }
  }

  if (load.status === "loading")
    return (
      <div
        role="status"
        className="text-muted border-border bg-surface flex min-h-64 flex-col items-center justify-center gap-2 rounded-lg border text-sm"
      >
        <span
          aria-hidden
          className="border-border border-t-accent size-6 animate-spin rounded-full border-2"
        />
        Loading your team…
      </div>
    );

  if (load.status === "error")
    return (
      <div className="border-border bg-surface rounded-lg border p-4 text-sm">
        <p className="text-red-600 dark:text-red-400">{load.message}</p>
        {load.expired && (
          <button
            type="button"
            onClick={signOutFpl}
            className="bg-accent mt-3 rounded-md px-3 py-1.5 font-medium text-white dark:text-neutral-900"
          >
            Sign in again
          </button>
        )}
      </div>
    );

  const xi = picks.filter((p) => p.squad_position <= 11);
  const bench = picks.filter((p) => p.squad_position > 11);
  const formation = ROWS.slice(1)
    .map((r) => xi.filter((p) => p.position === r).length)
    .join("-");

  return (
    <div className="fade-in space-y-3">
      <div className="border-border bg-surface flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
        <div className="text-sm">
          <span className="font-semibold">{formation}</span>
          <span className="text-muted">
            {" "}
            ·{" "}
            {sel
              ? `${sel.web_name} selected — tap a ${sel.squad_position <= 11 ? "bench player" : "starter"} to swap`
              : "Tap a player, then another to swap them"}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {sel && sel.squad_position <= 11 && (
            <>
              <button
                type="button"
                onClick={() => armband("captain")}
                disabled={sel.is_captain}
                className="border-border bg-background rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              >
                Make captain
              </button>
              <button
                type="button"
                onClick={() => armband("vice")}
                disabled={sel.is_vice_captain}
                className="border-border bg-background rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              >
                Make vice
              </button>
            </>
          )}
          {dirty && (
            <button
              type="button"
              onClick={() => {
                setPicks(saved);
                setSelected(null);
                setNotice(null);
              }}
              className="text-muted hover:text-foreground px-2 py-1.5 text-xs underline"
            >
              Reset
            </button>
          )}
          <button
            type="button"
            onClick={save}
            disabled={!dirty || saving || issues.length > 0}
            className="bg-accent rounded-md px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50 dark:text-neutral-900"
          >
            {saving ? "Saving…" : "Save team"}
          </button>
        </div>
      </div>

      {notice && (
        <p
          role="status"
          className={`text-sm ${notice.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}
        >
          {notice.text}
        </p>
      )}

      <div
        className="relative overflow-hidden rounded-xl px-1 py-4 sm:px-4 sm:py-6"
        style={{
          backgroundColor: "#0e8a3e",
          backgroundImage:
            "repeating-linear-gradient(180deg, rgba(255,255,255,0.06) 0 32px, rgba(0,0,0,0.03) 32px 64px)",
        }}
      >
        <PitchMarkings />
        <div className="relative flex flex-col gap-4 sm:gap-6">
          {ROWS.map((row) => {
            const players = xi.filter((p) => p.position === row);
            if (!players.length) return null;
            return (
              <div key={row} className="flex justify-evenly gap-1">
                {players.map((p) => (
                  <Tile
                    key={p.element}
                    p={p}
                    selected={selected === p.element}
                    target={sel !== null && sel.squad_position > 11}
                    onTap={onTap}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-xl bg-[#d6f5e3] px-1 py-3 sm:px-4 dark:bg-[#123d26]">
        <div className="flex justify-evenly gap-2">
          {bench.map((p) => (
            <Tile
              key={p.element}
              p={p}
              label={
                p.squad_position === 12
                  ? "GKP"
                  : `${p.squad_position - 12}. ${SHORT[p.position ?? ""] ?? ""}`
              }
              selected={selected === p.element}
              target={sel !== null && sel.element !== p.element}
              onTap={onTap}
            />
          ))}
        </div>
      </div>

      <ExpectedPoints
        picks={picks}
        saved={saved}
        event={meta.event}
        chips={meta.chips}
      />

      <p className="text-muted text-xs">
        Changes are saved to your real FPL team for the next deadline. Bench
        order is the order automatic subs come on. Transfers and chips
        aren&apos;t changed here; an active Bench Boost or Triple Captain is
        kept.
      </p>
    </div>
  );
}

function Tile({
  p,
  label,
  selected,
  target,
  onTap,
}: {
  p: PrivatePick;
  label?: string;
  selected: boolean;
  target: boolean;
  onTap: (p: PrivatePick) => void;
}) {
  const gk = p.position === "Goalkeeper";
  return (
    <button
      type="button"
      onClick={() => onTap(p)}
      aria-pressed={selected}
      title={`${p.web_name}${p.team_name ? ` · ${p.team_name}` : ""}`}
      className={`group relative flex max-w-16 min-w-0 flex-1 cursor-pointer flex-col items-center rounded-lg p-0.5 transition sm:max-w-24 ${
        selected
          ? "bg-white/40 ring-2 ring-white"
          : target
            ? "hover:bg-white/20"
            : ""
      }`}
    >
      {label && (
        <span className="mb-0.5 text-[10px] font-semibold tracking-wide text-neutral-600 uppercase dark:text-neutral-300">
          {label}
        </span>
      )}
      <div className="relative">
        {(p.is_captain || p.is_vice_captain) && (
          <span
            className={`absolute -top-1 right-0 z-10 flex size-5 items-center justify-center rounded-full text-[10px] font-bold shadow ring-1 sm:right-1 ${
              p.is_captain
                ? "bg-neutral-900 text-white ring-white/70"
                : "bg-white text-neutral-900 ring-neutral-900/30"
            }`}
            title={p.is_captain ? "Captain" : "Vice-captain"}
          >
            {p.is_captain ? "C" : "V"}
          </span>
        )}
        {p.team_code !== null ? (
          <Image
            src={shirtUrl(p.team_code, gk)}
            alt=""
            width={64}
            height={84}
            className="h-auto w-11 drop-shadow-md transition-transform group-hover:-translate-y-0.5 sm:w-16"
          />
        ) : (
          <div className="h-14 w-11 rounded-md bg-white/30 sm:h-[84px] sm:w-16" />
        )}
      </div>
      <div className="mt-0.5 w-full overflow-hidden rounded-[3px] text-center shadow-md">
        <div className="truncate bg-white px-1 py-0.5 text-[10px] font-semibold text-neutral-900 sm:text-sm">
          {p.web_name}
        </div>
        <NextOpponents p={p} />
      </div>
    </button>
  );
}

/** Expected points of a lineup: XI, captain bonus, and the bench only on BB. */
function expected(picks: PrivatePick[], chips: PrivateChip[]) {
  const pending = (name: string) =>
    chips.some((c) => c.name === name && c.is_pending);
  const ep = (p: PrivatePick) => p.ep_next ?? 0;
  const xi = picks.filter((p) => p.squad_position <= 11);
  const bench = picks.filter((p) => p.squad_position > 11);
  const captain = xi.find((p) => p.is_captain) ?? null;
  const mult = pending("3xc") ? 3 : 2;
  const benchBoost = pending("bboost");
  const xiPts = xi.reduce((s, p) => s + ep(p), 0);
  const capBonus = captain ? ep(captain) * (mult - 1) : 0;
  const benchPts = bench.reduce((s, p) => s + ep(p), 0);
  return {
    total: xiPts + capBonus + (benchBoost ? benchPts : 0),
    xiPts,
    capBonus,
    benchPts,
    captain,
    mult,
    benchBoost,
    known: picks.some((p) => p.ep_next !== null),
  };
}

function ExpectedPoints({
  picks,
  saved,
  event,
  chips,
}: {
  picks: PrivatePick[];
  saved: PrivatePick[];
  event: number | null;
  chips: PrivateChip[];
}) {
  const now = expected(picks, chips);
  if (!now.known) return null;
  const delta = now.total - expected(saved, chips).total;
  const f = (n: number) => n.toFixed(1);
  return (
    <div className="border-border bg-surface flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
      <div>
        <p className="text-muted text-xs">
          Expected points{event ? ` · GW${event}` : ""}
        </p>
        <p className="flex items-baseline gap-2">
          <span className="font-display text-3xl font-bold tabular-nums">
            {f(now.total)}
          </span>
          {Math.abs(delta) >= 0.05 && (
            <span
              className={`text-sm font-semibold tabular-nums ${
                delta > 0
                  ? "text-green-600 dark:text-green-400"
                  : "text-red-600 dark:text-red-400"
              }`}
              title="Compared with your saved lineup"
            >
              {delta > 0 ? "+" : ""}
              {f(delta)} vs saved
            </span>
          )}
        </p>
      </div>
      <dl className="grid grid-cols-3 gap-4 text-right text-xs">
        <div>
          <dt className="text-muted">Starting XI</dt>
          <dd className="text-sm font-semibold tabular-nums">{f(now.xiPts)}</dd>
        </div>
        <div>
          <dt className="text-muted">
            Captain
            {now.captain ? ` (${now.captain.web_name} ×${now.mult})` : ""}
          </dt>
          <dd className="text-sm font-semibold tabular-nums">
            +{f(now.capBonus)}
          </dd>
        </div>
        <div>
          <dt className="text-muted">
            Bench{now.benchBoost ? " (Bench Boost)" : ""}
          </dt>
          <dd
            className={`text-sm font-semibold tabular-nums ${now.benchBoost ? "" : "text-muted line-through"}`}
            title={now.benchBoost ? undefined : "Bench points don't count"}
          >
            {f(now.benchPts)}
          </dd>
        </div>
      </dl>
      <p className="text-muted w-full text-[11px]">
        FPL&apos;s own expected points (ep_next) for each player, summed for
        your starting XI with the captain counted{" "}
        {now.mult === 3 ? "three times" : "twice"}.
      </p>
    </div>
  );
}
