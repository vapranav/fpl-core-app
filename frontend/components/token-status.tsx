"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { tokenExpiry, useFplToken } from "./fpl-token";

const SOON_MS = 15 * 60_000; // amber when this close to expiry

function left(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  return h < 48 ? `${h}h ${mins % 60}m` : `${Math.floor(h / 24)}d`;
}

/** Navbar pill: is the stored FPL access token still valid? Links to My Team. */
export function TokenStatus() {
  const [token] = useFplToken();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const exp = token ? tokenExpiry(token) : null;
  const remaining = exp ? exp.getTime() - now : null;

  const [dot, label, title] = !token
    ? [
        "bg-neutral-400",
        "Not connected",
        "Not connected to FPL — add your token on My Team",
      ]
    : remaining === null
      ? ["bg-green-500", "Connected", "Connected to FPL"]
      : remaining <= 0
        ? [
            "bg-red-500",
            "Disconnected",
            "FPL connection expired — sign in on FPL again to reconnect",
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

  return (
    <Link
      href="/my-team"
      title={title}
      aria-label={title}
      className="text-muted hover:bg-surface hover:text-foreground flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs whitespace-nowrap transition-colors"
    >
      <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot}`} />
      <span className="hidden sm:inline">{label}</span>
    </Link>
  );
}
