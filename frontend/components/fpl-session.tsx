"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useEntryId } from "./entry-id";
import {
  exchangeRefreshToken,
  normalizeToken,
  RefreshRejected,
  RENEW_BEFORE_MS,
  renewFplToken,
  signInFpl,
  signOutFpl,
  tokenExpiry,
  useFplRefresh,
  useFplToken,
} from "./fpl-token";
import { inputClass } from "./select";
import { ApiRequestError, getMe } from "@/lib/api";

const FPL_SIGN_IN = "https://fantasy.premierleague.com/my-team";
// run in DevTools on fantasy.premierleague.com: copies FPL's whole session
// (access + refresh token) as JSON
const COPY_SNIPPET =
  'copy(localStorage.getItem(Object.keys(localStorage).find(k => k.startsWith("oidc.user:"))))';

const RETRY_MS = 60_000; // FPL unreachable: try again this often

/**
 * Keeps the FPL access token fresh while a refresh token is stored for the
 * connected team: renews a few minutes before expiry, when the tab comes back
 * into view (timers stall in background tabs), and when the network returns.
 * Mounted once, in the root layout.
 */
export function FplTokenKeeper() {
  const [token] = useFplToken();
  const refresh = useFplRefresh();
  const [entry] = useEntryId();
  const [attempt, setAttempt] = useState(0);
  const active = refresh !== null && refresh.entry === entry;

  useEffect(() => {
    if (!active) return;
    const exp = token ? tokenExpiry(token) : null;
    if (token && !exp) return; // token without an expiry: nothing to schedule
    const due = exp ? exp.getTime() - RENEW_BEFORE_MS - Date.now() : 0;

    let cancelled = false;
    const renew = () =>
      renewFplToken().then((t) => {
        // FPL unreachable (the refresh token is kept): retry in a while
        if (!t && !cancelled)
          setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      });
    const timer = setTimeout(renew, Math.min(Math.max(due, 0), 2 ** 31 - 1));
    const wake = () => {
      if (document.visibilityState === "visible") void renew();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  }, [active, token, attempt]);

  return null;
}

/**
 * Renders `children` with a live FPL access token for `entryId`. While the
 * token is being renewed from the refresh token it shows a short notice; with
 * no way to sign in automatically it shows the sign-in form.
 */
export function FplSession({
  entryId,
  title,
  blurb,
  children,
}: {
  entryId: number;
  title?: string;
  blurb?: string;
  children: (token: string) => ReactNode;
}) {
  const [token] = useFplToken();
  const refresh = useFplRefresh();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const exp = token ? tokenExpiry(token) : null;
  const live = token !== null && (exp === null || exp.getTime() > now);
  if (live) return children(token);
  if (refresh && refresh.entry === String(entryId)) return <Renewing />;
  return (
    <TokenForm
      entryId={entryId}
      title={title ?? (token ? "Your FPL sign-in has expired" : undefined)}
      blurb={blurb}
    />
  );
}

function Renewing() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    renewFplToken().then((t) => !cancelled && !t && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div
      role="status"
      className="text-muted border-border bg-surface mb-6 flex flex-col items-center gap-2 rounded-lg border p-6 text-sm"
    >
      {failed ? (
        <>
          <p>Couldn&apos;t reach FPL to renew your sign-in.</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setFailed(false);
                renewFplToken().then((t) => !t && setFailed(true));
              }}
              className="bg-accent rounded-md px-3 py-1.5 font-medium text-white dark:text-neutral-900"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={signOutFpl}
              className="border-border bg-background rounded-md border px-3 py-1.5"
            >
              Sign out
            </button>
          </div>
        </>
      ) : (
        <>
          <span
            aria-hidden
            className="border-border border-t-accent size-6 animate-spin rounded-full border-2"
          />
          Renewing your FPL sign-in…
        </>
      )}
    </div>
  );
}

// ---- sign-in form -------------------------------------------------------------

/** What the user pasted: FPL's session JSON, a refresh token, or an access token. */
function parsePasted(raw: string): {
  access: string | null;
  refresh: string | null;
} {
  try {
    const v = JSON.parse(raw.trim());
    if (v && typeof v === "object")
      return {
        access: typeof v.access_token === "string" ? v.access_token : null,
        refresh: typeof v.refresh_token === "string" ? v.refresh_token : null,
      };
  } catch {
    /* not JSON: a bare token */
  }
  const token = normalizeToken(raw);
  return { access: null, refresh: token || null };
}

/**
 * Signs in with pasted credentials for `entryId`; returns an error message, or
 * null on success. A bare token is tried as a refresh token first (with FPL's
 * sign-in server, straight from the browser), then as an access token.
 */
async function signInWithPasted(
  raw: string,
  entryId: number,
): Promise<string | null> {
  let { access, refresh } = parsePasted(raw);
  const bare = access === null;
  if (!access && !refresh) return "Paste your FPL session or token";
  if (refresh) {
    try {
      ({ access, refresh } = await exchangeRefreshToken(refresh));
    } catch (e) {
      if (!(e instanceof RefreshRejected))
        return "Could not reach FPL's sign-in server — try again";
      if (bare) access = refresh; // not a refresh token: try it as an access token
      refresh = null;
    }
  }
  if (!access) return "FPL rejected that session — copy a fresh one";
  try {
    const me = await getMe(access);
    if (me.entry_id !== entryId)
      return `That sign-in belongs to team ${me.entry_id}, not ${entryId}. Connect that team instead, or sign in to FPL with the right account.`;
    signInFpl(
      access,
      refresh ? { token: refresh, entry: String(entryId) } : null,
    );
    return null;
  } catch (err) {
    return err instanceof ApiRequestError && err.status === 401
      ? "FPL rejected that token — it may have expired. Copy a fresh one."
      : "Could not check the token with FPL — try again";
  }
}

export function TokenForm({
  entryId,
  title = "Sign in to FPL",
  blurb = "Selling prices, free transfers, chips and picking your team need you signed in to FPL.",
}: {
  entryId: number;
  title?: string;
  blurb?: string;
}) {
  const [value, setValue] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setChecking(true);
    setError(null);
    const err = await signInWithPasted(value, entryId);
    setError(err);
    setChecking(false);
    if (!err) setValue("");
  }

  return (
    <section className="border-border bg-surface mb-6 rounded-lg border p-4 sm:p-6">
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      <p className="text-muted mt-1 text-sm">
        {blurb} With the FPL Core browser extension (Chrome or Firefox), sign in
        on FPL and you&apos;re signed in here too — and you stay signed in: FPL
        Core renews the session itself, with no password ever shared.
      </p>
      <a
        href={FPL_SIGN_IN}
        target="_blank"
        rel="noopener noreferrer"
        className="bg-accent mt-4 inline-block rounded-md px-4 py-2 text-sm font-medium text-white dark:text-neutral-900"
      >
        Sign in on FPL ↗
      </a>

      <details className="mt-4 text-sm">
        <summary className="text-muted hover:text-foreground cursor-pointer">
          No extension? Paste your FPL session instead
        </summary>
        <p className="text-muted mt-2 text-xs">
          On fantasy.premierleague.com (signed in), open DevTools → Console and
          run the line below. It copies FPL&apos;s session (access and refresh
          token). An access token on its own works too, but only for a few
          hours.
        </p>
        <code className="border-border bg-background mt-2 block overflow-x-auto rounded border p-2 text-xs whitespace-nowrap">
          {COPY_SNIPPET}
        </code>
        <form
          onSubmit={onSubmit}
          className="mt-3 flex flex-col gap-2 sm:flex-row"
        >
          <label htmlFor="fpl-token" className="sr-only">
            FPL session or token
          </label>
          <input
            id="fpl-token"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder='{"access_token":… or eyJhbGciOi…'
            className={`${inputClass} min-w-0 flex-1 font-mono`}
          />
          <button
            type="submit"
            disabled={checking}
            className="bg-accent rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-60 dark:text-neutral-900"
          >
            {checking ? "Checking…" : "Sign in"}
          </button>
        </form>
      </details>
      {error && (
        <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>
      )}
      <p className="text-muted mt-3 text-xs">
        Kept only in this browser. The session is renewed directly with FPL; our
        API only ever sees the short-lived access token, passes it to FPL and
        never keeps it. FPL rotates the session as FPL Core renews it, so
        FPL&apos;s own site may ask you to sign in again in this browser.
      </p>
    </section>
  );
}
