"use client";

import { useMemo, useSyncExternalStore } from "react";

// The user's own FPL sign-in, kept in this browser's localStorage:
//  - "fpl-api-token": a short-lived access token (a few hours). Sent to our API
//    per request, which passes it to FPL and never stores it.
//  - "fpl-refresh-token": FPL's OIDC refresh token plus the team it belongs to,
//    as JSON. Exchanged for new access tokens straight from the browser with
//    FPL's sign-in server (account.premierleague.com allows cross-origin
//    requests), so it never reaches our API. FPL rotates it on every use.
//  - "fpl-refresh-failed": the last refresh token FPL rejected, so the browser
//    extension doesn't hand the same dead one back.
const KEY = "fpl-api-token";
const REFRESH_KEY = "fpl-refresh-token";
const FAILED_KEY = "fpl-refresh-failed";
const ENTRY_KEY = "fpl-entry-id";
//  - "fpl-signed-out": when the user signed out; the extension then only hands
//    over a sign-in captured on FPL after that time.
const SIGNED_OUT_KEY = "fpl-signed-out";

export const FPL_TOKEN_URL = "https://account.premierleague.com/as/token";
// The OIDC client fantasy.premierleague.com signs in with; refresh tokens only
// work with the client that issued them.
const FPL_CLIENT_ID =
  process.env.NEXT_PUBLIC_FPL_OIDC_CLIENT_ID ||
  "bfcbaf69-aade-4c1b-8f00-c1cb8a193030";
/** Renew this long before the access token expires. */
export const RENEW_BEFORE_MS = 5 * 60_000;

export interface FplRefresh {
  token: string;
  entry: string; // FPL team id the token signs in as
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((cb) => cb());

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage blocked: nothing to persist to */
  }
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === REFRESH_KEY || e.key === null) callback();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

function parseRefresh(raw: string | null): FplRefresh | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return typeof v?.token === "string" && v.token && v.entry != null
      ? { token: v.token, entry: String(v.entry) }
      : null;
  } catch {
    return null;
  }
}

export function setFplToken(token: string | null) {
  write(KEY, token);
  notify();
}

export function setFplRefresh(refresh: FplRefresh | null) {
  write(REFRESH_KEY, refresh ? JSON.stringify(refresh) : null);
  notify();
}

/** Forgets the whole FPL sign-in (access and refresh token). */
export function signOutFpl() {
  write(KEY, null);
  write(REFRESH_KEY, null);
  write(SIGNED_OUT_KEY, String(Date.now()));
  notify();
}

/** Signs in with tokens the user supplied (ends any earlier sign-out). */
export function signInFpl(access: string, refresh: FplRefresh | null) {
  write(KEY, access);
  write(REFRESH_KEY, refresh ? JSON.stringify(refresh) : null);
  write(SIGNED_OUT_KEY, null);
  notify();
}

/** Strips whitespace, quotes and a leading "Bearer " from a pasted token. */
export function normalizeToken(raw: string): string {
  return raw
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^bearer\s+/i, "")
    .trim();
}

/** Expiry of a JWT access token (null if it isn't a JWT or has no exp). */
export function tokenExpiry(token: string): Date | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const exp = JSON.parse(json)?.exp;
    return typeof exp === "number" ? new Date(exp * 1000) : null;
  } catch {
    return null;
  }
}

/** True when the token is missing, expired or about to expire. */
export function needsRenewal(token: string | null, now = Date.now()): boolean {
  if (!token) return true;
  const exp = tokenExpiry(token);
  return exp !== null && exp.getTime() - now < RENEW_BEFORE_MS;
}

/** FPL's sign-in server turned the refresh token down (expired, revoked, or already used). */
export class RefreshRejected extends Error {}

/** Swaps a refresh token for a new access token (and the rotated refresh token). */
export async function exchangeRefreshToken(
  refreshToken: string,
): Promise<{ access: string; refresh: string }> {
  const res = await fetch(FPL_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: FPL_CLIENT_ID,
      refresh_token: refreshToken,
    }),
    credentials: "omit",
  });
  const body = await res.json().catch(() => null);
  if (res.ok && typeof body?.access_token === "string")
    return {
      access: body.access_token,
      refresh:
        typeof body.refresh_token === "string"
          ? body.refresh_token
          : refreshToken,
    };
  if (res.status === 400 || res.status === 401)
    throw new RefreshRejected(
      body?.error_description ?? "FPL rejected the refresh token",
    );
  throw new Error(`FPL's sign-in server returned ${res.status}`);
}

/** One renewal at a time across this browser's tabs (Web Locks where available). */
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  return locks ? (locks.request("fpl-token-renewal", fn) as Promise<T>) : fn();
}

let inflight: Promise<string | null> | null = null;

/**
 * A fresh access token from the stored refresh token, for the connected team.
 * Null when there's no refresh token for that team, FPL rejected it (it's then
 * forgotten), or FPL couldn't be reached (it's kept, to retry later).
 * Without `force`, a token that isn't close to expiry (perhaps just renewed by
 * another tab) is returned as is.
 */
export function renewFplToken({ force = false } = {}): Promise<string | null> {
  if (inflight) return inflight;
  const job = withLock(async () => {
    const current = read(KEY);
    if (!force && current && !needsRenewal(current)) return current;
    const stored = parseRefresh(read(REFRESH_KEY));
    if (!stored || stored.entry !== read(ENTRY_KEY)) return null;
    try {
      const t = await exchangeRefreshToken(stored.token);
      write(KEY, t.access);
      write(REFRESH_KEY, JSON.stringify({ ...stored, token: t.refresh }));
      notify();
      return t.access;
    } catch (e) {
      if (e instanceof RefreshRejected) {
        write(FAILED_KEY, stored.token);
        write(REFRESH_KEY, null);
        notify();
      }
      return null;
    }
  });
  inflight = job.finally(() => {
    inflight = null;
  });
  return inflight;
}

/**
 * After FPL rejected the access token (401): renew it, or, when that isn't
 * possible, drop it so the page asks the user to sign in again.
 */
let lastRecovery = 0;
const RECOVERY_COOLDOWN_MS = 60_000;

export async function recoverFplToken(): Promise<string | null> {
  // a token renewed moments ago was rejected too: renewing again won't help
  // (e.g. the session is for another team), and would loop. Sign out instead.
  if (Date.now() - lastRecovery < RECOVERY_COOLDOWN_MS) {
    signOutFpl();
    return null;
  }
  lastRecovery = Date.now();
  const token = await renewFplToken({ force: true });
  if (!token) setFplToken(null);
  return token;
}

/** Stored FPL access token (null when none). Hydration-safe: server snapshot is null. */
export function useFplToken(): [string | null, (t: string | null) => void] {
  const token = useSyncExternalStore(
    subscribe,
    () => read(KEY),
    () => null,
  );
  return [token, setFplToken];
}

/** Stored refresh token and its team (null when none). */
export function useFplRefresh(): FplRefresh | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(REFRESH_KEY),
    () => null,
  );
  return useMemo(() => parseRefresh(raw), [raw]);
}
