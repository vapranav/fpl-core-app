"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { FplSession } from "./fpl-session";
import {
  recoverFplToken,
  signOutFpl,
  tokenExpiry,
  useFplRefresh,
} from "./fpl-token";
import { PlayerPhoto } from "./player-photo";
import {
  ApiRequestError,
  getPrivateTeam,
  type PrivateChip,
  type PrivateTeam as PrivateTeamData,
} from "@/lib/api";

const CHIP_LABELS: Record<string, string> = {
  wildcard: "Wildcard",
  freehit: "Free Hit",
  bboost: "Bench Boost",
  "3xc": "Triple Captain",
  manager: "Assistant Manager",
};

function fmtMoney(m: number | null): string {
  return m === null ? "–" : `£${m.toFixed(1)}m`;
}

function fmtExpiry(exp: Date | null): string | null {
  if (!exp) return null;
  const mins = Math.round((exp.getTime() - Date.now()) / 60000);
  if (mins <= 0) return "expired";
  if (mins < 120) return `expires in ${mins} min`;
  return `expires ${exp.toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })}`;
}

/**
 * The token-protected part of My Team: selling prices, free transfers and chip
 * availability. Needs the user signed in to FPL (see the extension).
 */
export function PrivateTeam({ entryId }: { entryId: number }) {
  return (
    <FplSession entryId={entryId}>
      {(token) => <PrivateView key={token} entryId={entryId} token={token} />}
    </FplSession>
  );
}

// ---- private view -----------------------------------------------------------

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string; expired: boolean }
  | { status: "ok"; data: PrivateTeamData };

function PrivateView({ entryId, token }: { entryId: number; token: string }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const renews = useFplRefresh()?.entry === String(entryId);
  const expiry = renews
    ? "renews automatically"
    : fmtExpiry(tokenExpiry(token));

  useEffect(() => {
    let cancelled = false;
    getPrivateTeam(entryId, token)
      .then((data) => !cancelled && setState({ status: "ok", data }))
      .catch((err: unknown) => {
        if (cancelled) return;
        const status = err instanceof ApiRequestError ? err.status : 0;
        // renew and come back with a new token (this view is keyed by it)
        if (status === 401) return void recoverFplToken();
        setState({
          status: "error",
          expired: status === 401,
          message:
            status === 401
              ? "FPL rejected your saved token — it has probably expired."
              : status === 404
                ? "FPL only shows this to the team's owner — is this your team?"
                : "Failed to load your private team data — try again",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [entryId, token]);

  const header = (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-display text-lg font-semibold">
        Next deadline{" "}
        <span className="text-muted text-xs font-normal">
          · private{expiry ? ` · sign-in ${expiry}` : ""}
        </span>
      </h2>
      <button
        type="button"
        onClick={signOutFpl}
        className="border-border bg-background text-muted hover:text-foreground rounded-md border px-3 py-1 text-xs"
      >
        Sign out of FPL
      </button>
    </div>
  );

  if (state.status === "loading")
    return (
      <section className="mb-6">
        {header}
        <p className="text-muted border-border bg-surface rounded-lg border p-4 text-sm">
          Loading private team data…
        </p>
      </section>
    );

  if (state.status === "error")
    return (
      <section className="mb-6">
        {header}
        <div className="border-border bg-surface rounded-lg border p-4 text-sm">
          <p className="text-red-600 dark:text-red-400">{state.message}</p>
          {state.expired && (
            <button
              type="button"
              onClick={signOutFpl}
              className="bg-accent mt-3 rounded-md px-3 py-1.5 text-sm font-medium text-white dark:text-neutral-900"
            >
              Sign in again
            </button>
          )}
        </div>
      </section>
    );

  const { transfers, chips, picks } = state.data;
  const stats = [
    {
      label: "Free transfers",
      value: transfers.free === null ? "Unlimited" : String(transfers.free),
    },
    { label: "Made this GW", value: String(transfers.made ?? "–") },
    { label: "Hit per extra", value: `${transfers.cost ?? 4} pts` },
    { label: "Bank", value: fmtMoney(transfers.bank) },
    { label: "Selling value", value: fmtMoney(transfers.value) },
  ];

  return (
    <section className="mb-6">
      {header}
      <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {stats.map((s) => (
          <div
            key={s.label}
            className="border-border bg-surface rounded-md border p-3"
          >
            <dt className="text-muted text-xs">{s.label}</dt>
            <dd className="mt-0.5 text-sm font-semibold tabular-nums">
              {s.value}
            </dd>
          </div>
        ))}
      </dl>

      {chips.length > 0 && <Chips chips={chips} />}

      <div className="border-border bg-surface overflow-x-auto rounded-lg border">
        <table className="w-full text-sm tabular-nums">
          <thead className="bg-background text-left">
            <tr>
              <th className="px-3 py-2 font-medium">Player</th>
              <th className="px-3 py-2 text-right font-medium">Bought</th>
              <th className="px-3 py-2 text-right font-medium">Now</th>
              <th className="px-3 py-2 text-right font-medium">Sell</th>
              <th className="px-3 py-2 text-right font-medium">+/–</th>
            </tr>
          </thead>
          <tbody>
            {picks.map((p) => {
              const diff =
                p.selling_price !== null && p.purchase_price !== null
                  ? p.selling_price - p.purchase_price
                  : null;
              return (
                <tr
                  key={p.element}
                  className={`border-border border-t ${p.squad_position > 11 ? "text-muted" : ""}`}
                >
                  <td className="px-3 py-1.5">
                    <div className="flex items-center gap-2">
                      <PlayerPhoto src={p.photo_url} alt={p.web_name} />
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
                    </div>
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    {fmtMoney(p.purchase_price)}
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    {fmtMoney(p.now_cost)}
                  </td>
                  <td className="px-3 py-1.5 text-right font-semibold">
                    {fmtMoney(p.selling_price)}
                  </td>
                  <td
                    className={`px-3 py-1.5 text-right ${
                      diff === null || diff === 0
                        ? "text-muted"
                        : diff > 0
                          ? "text-green-600 dark:text-green-400"
                          : "text-red-600 dark:text-red-400"
                    }`}
                  >
                    {diff === null
                      ? "–"
                      : `${diff > 0 ? "+" : ""}${diff.toFixed(1)}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Chips({ chips }: { chips: PrivateChip[] }) {
  return (
    <ul className="mb-4 flex flex-wrap gap-2">
      {chips.map((c, i) => {
        const label = CHIP_LABELS[c.name] ?? c.name;
        const window =
          c.start_event && c.stop_event
            ? `GW${c.start_event}–${c.stop_event}`
            : null;
        const tone = c.is_pending
          ? "border-accent text-accent"
          : c.status === "available"
            ? "border-green-600/40 text-green-700 dark:text-green-400"
            : "border-border text-muted line-through";
        const detail = c.is_pending
          ? "active"
          : c.status === "played"
            ? `played GW${c.played_events.join(", ")}`
            : c.status === "available"
              ? `available${window ? ` ${window}` : ""}`
              : (c.status ?? "");
        return (
          <li
            key={`${c.name}-${i}`}
            className={`rounded-md border px-2.5 py-1 text-xs ${tone}`}
            title={detail}
          >
            <span className="font-semibold">{label}</span>{" "}
            <span className="no-underline opacity-80">{detail}</span>
          </li>
        );
      })}
    </ul>
  );
}
