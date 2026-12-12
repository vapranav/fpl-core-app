// Keeps one FPL access token per FPL team, so the popup can list every account
// you've signed into and fpl-core-sync.js can fill the right one into FPL Core.
//
// Tokens arrive three ways:
//  - the bearer token the FPL site sends on its own /api/* requests (observed
//    here with webRequest; observe-only, nothing is modified)
//  - the site's OIDC session (access + refresh token) read from its
//    localStorage by fpl-site-capture.js ("save" message with `sessions`)
//  - tokens the popup finds in a signed-in FPL tab's web storage (same message)
//
// Each new access token is checked against FPL's /api/me/ (sent with that token
// only, no cookies) to learn which team it belongs to; a token FPL rejects is
// dropped, along with the refresh token that came with it.
// The account list lives in extension storage.local, keyed by team ID:
//   accounts: { [entryId]: { entryId, token, exp, manager, teamName, savedAt,
//                            refreshToken, refreshSavedAt, deliveredRefresh } }
// `refreshToken` lets FPL Core renew the sign-in on its own; `deliveredRefresh`
// is the one last handed to FPL Core (see fpl-core-sync.js).
// It never leaves this browser: the only requests the extension makes go to
// fantasy.premierleague.com.

// Firefox exposes promise-based APIs as `browser`; Chrome as `chrome`.
const ext = globalThis.browser ?? globalThis.chrome;

const FPL_API = "https://fantasy.premierleague.com/api";
const HEADER_NAMES = new Set(["x-api-authorization", "authorization"]);
const PRUNE_AFTER_MS = 30 * 24 * 3600 * 1000; // forget accounts expired a month ago

function decodeExp(token) {
  try {
    const part = token.split(".")[1];
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    const exp = JSON.parse(json).exp;
    return typeof exp === "number" ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Which team a token belongs to, or null (rejected token, or no team yet). */
async function identify(token) {
  const r = await fetch(`${FPL_API}/me/`, {
    headers: { "X-Api-Authorization": `Bearer ${token}` },
    credentials: "omit", // the token alone decides the account, not site cookies
  });
  if (!r.ok) return null;
  const player = (await r.json())?.player;
  if (!player?.entry) return null;
  let teamName = null;
  try {
    const e = await fetch(`${FPL_API}/entry/${player.entry}/`, { credentials: "omit" });
    if (e.ok) teamName = (await e.json())?.name ?? null;
  } catch {
    /* name is cosmetic */
  }
  const manager = [player.first_name, player.last_name].filter(Boolean).join(" ");
  return { entryId: String(player.entry), manager: manager || null, teamName };
}

// storage writes run one at a time so concurrent captures can't clobber each other
let writeQueue = Promise.resolve();
function serial(fn) {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.catch(() => {});
  return run;
}

const inflight = new Map(); // token -> Promise<account|null>

async function getAccounts() {
  const { accounts = {} } = await ext.storage.local.get("accounts");
  return accounts;
}

/**
 * Stores an access token (and the refresh token captured with it, if any)
 * under its team; returns the account or null.
 */
function saveToken(raw, rawRefresh = null) {
  const token = raw.trim();
  const refresh = rawRefresh?.trim() || null;
  const key = `${token}|${refresh ?? ""}`;
  if (!inflight.has(key)) {
    const job = (async () => {
      const exp = decodeExp(token);
      if (exp !== null && exp <= Date.now()) return null;
      const known = Object.values(await getAccounts()).find((a) => a.token === token);
      if (known && (!refresh || known.refreshToken === refresh)) return known;
      const who = known
        ? { entryId: known.entryId, manager: known.manager, teamName: known.teamName }
        : await identify(token);
      if (!who) return null;
      return serial(async () => {
        const accounts = await getAccounts();
        const prev = accounts[who.entryId];
        const now = Date.now();
        const account = { ...prev, ...who };
        // a fresher access token for the same team may already be stored
        if (!prev || !prev.exp || !exp || exp >= prev.exp) Object.assign(account, { token, exp, savedAt: now });
        // the refresh token is newest-captured wins: FPL rotates it on each use
        if (refresh && refresh !== prev?.refreshToken) Object.assign(account, { refreshToken: refresh, refreshSavedAt: now });
        accounts[who.entryId] = account;
        for (const [id, a] of Object.entries(accounts)) {
          if (a.exp && a.exp < now - PRUNE_AFTER_MS) delete accounts[id];
        }
        await ext.storage.local.set({ accounts });
        return account;
      });
    })().finally(() => setTimeout(() => inflight.delete(key), 60_000));
    inflight.set(key, job);
  }
  return inflight.get(key);
}

function onSendHeaders(details) {
  if (details.tabId < 0) return; // our own /me/ checks, not the FPL site
  for (const h of details.requestHeaders ?? []) {
    if (!HEADER_NAMES.has(h.name.toLowerCase()) || !h.value) continue;
    const m = h.value.match(/^Bearer\s+(.+)$/i);
    if (!m) continue;
    saveToken(m[1]).catch(() => {});
    return;
  }
}

const FPL_FILTER = { urls: ["https://fantasy.premierleague.com/api/*"] };
try {
  // Chrome hides Authorization-style headers unless asked for "extraHeaders"
  ext.webRequest.onBeforeSendHeaders.addListener(onSendHeaders, FPL_FILTER, ["requestHeaders", "extraHeaders"]);
} catch {
  // Firefox rejects "extraHeaders" and shows every header without it
  ext.webRequest.onBeforeSendHeaders.addListener(onSendHeaders, FPL_FILTER, ["requestHeaders"]);
}

ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== ext.runtime.id) return;
  if (msg?.type === "save" && (Array.isArray(msg.tokens) || Array.isArray(msg.sessions))) {
    const sessions = [
      ...(msg.tokens ?? []).map((access) => ({ access, refresh: null })),
      ...(msg.sessions ?? []),
    ].filter((s) => typeof s?.access === "string");
    Promise.all(sessions.map((s) => saveToken(s.access, s.refresh).catch(() => null))).then(sendResponse);
    return true; // async response
  }
  if (msg?.type === "delivered" && typeof msg.entryId === "string" && typeof msg.refresh === "string") {
    serial(async () => {
      const accounts = await getAccounts();
      if (!accounts[msg.entryId]) return;
      accounts[msg.entryId].deliveredRefresh = msg.refresh;
      await ext.storage.local.set({ accounts });
    }).then(() => sendResponse(true));
    return true;
  }
  if (msg?.type === "remove" && typeof msg.entryId === "string") {
    serial(async () => {
      const accounts = await getAccounts();
      delete accounts[msg.entryId];
      await ext.storage.local.set({ accounts });
    }).then(() => sendResponse(true));
    return true;
  }
});
