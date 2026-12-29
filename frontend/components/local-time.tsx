"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

// Use UTC for the server render and hydration, then the browser's time zone.
export function useLocalTimeZone() {
  return useSyncExternalStore(
    subscribe,
    () => undefined,
    () => "UTC",
  );
}

/**
 * Renders a timestamp in the USER's timezone.
 * The API stores naive-UTC datetimes, so we pin with Z before parsing.
 * Pre-hydration we render a deterministic UTC string (identical on server
 * and client, so no mismatch); after mount we swap to the browser's tz.
 */
export function LocalTime({
  iso,
  variant = "datetime",
  className,
}: {
  iso: string | null;
  variant?: "datetime" | "short" | "date";
  className?: string;
}) {
  const timeZone = useLocalTimeZone();
  if (!iso) return <span className={className}>–</span>;
  const src = iso.endsWith("Z") || iso.includes("+") ? iso : `${iso}Z`;
  const d = new Date(src);
  const opts: Intl.DateTimeFormatOptions =
    variant === "date"
      ? { day: "numeric", month: "short", year: "numeric" }
      : variant === "short"
        ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }
        : {
            weekday: "short",
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
          };
  return (
    <span className={className}>
      {d.toLocaleString("en-GB", { ...opts, timeZone })}
    </span>
  );
}
