"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useEntryId } from "./entry-id";
import { tokenExpiry, useFplRefresh, useFplToken } from "./fpl-token";

const FPL_PICK_TEAM = "https://fantasy.premierleague.com/my-team";
const SOON_MS = 15 * 60_000; // amber when this close to expiry

function left(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  return h < 48 ? `${h}h ${mins % 60}m` : `${Math.floor(h / 24)}d`;
}

/** Navbar pill: is the user signed in to FPL? Links to My Team. */
export function TokenStatus() {
  const [token] = useFplToken();
  const [entry] = useEntryId();
  const refresh = useFplRefresh();
  // a refresh token for the connected team keeps the sign-in alive on its own
  const renews = refresh !== null && refresh.entry === entry;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const exp = token ? tokenExpiry(token) : null;
  const remaining = exp ? exp.getTime() - now : null;

  const [dot, label, title] = renews
    ? ["bg-green-500", "Connected", "Signed in to FPL · renews automatically"]
    : !token
      ? [
          "bg-neutral-400",
          "Not connected",
          "Not signed in to FPL — sign in on My Team",
        ]
      : remaining === null
        ? ["bg-green-500", "Connected", "Connected to FPL"]
        : remaining <= 0
          ? [
              "bg-red-500",
              "Disconnected",
              "FPL connection expired — click to open FPL so the extension can grab a fresh token",
            ]
          : [
              remaining < SOON_MS ? "bg-amber-500" : "bg-green-500",
              remaining < SOON_MS ? "Expiring soon" : "Connected",
              `Connected to FPL · expires in ${left(remaining)} (${exp!.toLocaleString(
                "en-GB",
                {
                  weekday: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                },
              )})`,
            ];

  const className =
    "text-muted hover:bg-surface hover:text-foreground flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs whitespace-nowrap transition-colors";
  const content = (
    <>
      <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot}`} />
      <span className="hidden sm:inline">{label}</span>
    </>
  );

  // Expired: open FPL's Pick Team page (new tab) — its API calls let the
  // browser extension capture a fresh token and sync it back here.
  if (!renews && remaining !== null && remaining <= 0) {
    return (
      <a
        href={FPL_PICK_TEAM}
        target="_blank"
        rel="noopener noreferrer"
        title={title}
        aria-label={title}
        className={className}
      >
        {content}
      </a>
    );
  }

  return (
    <Link
      href="/my-team"
      title={title}
      aria-label={title}
      className={className}
    >
      {content}
    </Link>
  );
}
