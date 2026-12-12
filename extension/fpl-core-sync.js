// Content script on FPL Core. Whenever the connected team (localStorage
// "fpl-entry-id") has a stored sign-in in the extension, writes it to the app:
//  - its access token to "fpl-api-token"
//  - its refresh token to "fpl-refresh-token" (JSON { token, entry }), so FPL
//    Core can renew the sign-in by itself. FPL rotates refresh tokens on each
//    use, so once FPL Core holds one it owns that chain: the extension hands it
//    over again only when it captures a newer one (a fresh sign-in on FPL),
//    when the team changes, or when FPL Core has none - and never one FPL Core
//    reported as rejected ("fpl-refresh-failed").
// With no team connected yet, it connects the account signed in most recently
// on FPL - unless the user disconnected on purpose ("fpl-auto-connect" = "off").
// After "Sign out" on FPL Core ("fpl-signed-out" = time), only a sign-in on FPL
// captured after that is handed over.
// So switching teams or signing in again on FPL needs no copy-paste. Turn it
// off from the popup ("Auto-fill on FPL Core").

// Firefox exposes promise-based APIs as `browser`; Chrome as `chrome`.
const ext = globalThis.browser ?? globalThis.chrome;

const ENTRY_KEY = "fpl-entry-id";
const TOKEN_KEY = "fpl-api-token";
const REFRESH_KEY = "fpl-refresh-token";
const FAILED_KEY = "fpl-refresh-failed";
const AUTO_CONNECT_KEY = "fpl-auto-connect";
const SIGNED_OUT_KEY = "fpl-signed-out";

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

function readPage() {
  try {
    return {
      entry: localStorage.getItem(ENTRY_KEY),
      current: localStorage.getItem(TOKEN_KEY),
      refresh: localStorage.getItem(REFRESH_KEY),
      failed: localStorage.getItem(FAILED_KEY),
      autoConnectOff: localStorage.getItem(AUTO_CONNECT_KEY) === "off",
      signedOutAt: Number(localStorage.getItem(SIGNED_OUT_KEY)) || 0,
    };
  } catch {
    return { entry: null, current: null, refresh: null, failed: null, autoConnectOff: true, signedOutAt: 0 };
  }
}

function parseRefresh(raw) {
  try {
    const v = JSON.parse(raw);
    return typeof v?.token === "string" ? { token: v.token, entry: String(v.entry) } : null;
  } catch {
    return null;
  }
}

function writePage(key, value) {
  localStorage.setItem(key, value);
  // same-tab localStorage writes fire no "storage" event; send one so the
  // app's hooks re-read the key
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
}

function syncAccess(page, account, accounts) {
  const { current } = page;
  if (account.token === current) return;
  const now = Date.now();
  if (account.exp && account.exp <= now) return;
  // leave alone a token unknown to us (pasted by hand, or renewed by FPL Core
  // from its refresh token) that outlives ours
  const known = Object.values(accounts).some((a) => a.token === current);
  const currentExp = current ? decodeExp(current) : null;
  if (current && !known && currentExp && currentExp > now && currentExp >= (account.exp ?? 0)) return;
  writePage(TOKEN_KEY, account.token);
}

function syncRefresh(page, account) {
  const { entry, failed } = page;
  const token = account.refreshToken;
  if (!token || token === failed) return;
  const held = parseRefresh(page.refresh);
  if (held?.token === token) return;
  const newerCapture = token !== account.deliveredRefresh;
  if (!newerCapture && held?.entry === entry) return; // FPL Core has rotated it since
  writePage(REFRESH_KEY, JSON.stringify({ token, entry }));
  ext.runtime.sendMessage({ type: "delivered", entryId: entry, refresh: token }).catch?.(() => {});
}

/** When the account's newest sign-in was captured. */
const capturedAt = (a) => Math.max(a.savedAt ?? 0, a.refreshSavedAt ?? 0);
/** Can sign FPL Core in: a live access token, or a refresh token to renew with. */
const usable = (a) => (a.token && (!a.exp || a.exp > Date.now())) || Boolean(a.refreshToken);

async function sync() {
  const page = readPage();
  const { accounts = {}, autoSync = true } = await ext.storage.local.get(["accounts", "autoSync"]);
  if (!autoSync) return;
  // ignore sign-ins from before the user signed out on FPL Core
  const fresh = (a) => usable(a) && capturedAt(a) > page.signedOutAt;

  if (!page.entry) {
    if (page.autoConnectOff) return;
    const newest = Object.values(accounts)
      .filter(fresh)
      .sort((x, y) => capturedAt(y) - capturedAt(x))[0];
    if (!newest) return;
    writePage(ENTRY_KEY, newest.entryId);
    page.entry = newest.entryId;
  }
  const account = accounts[page.entry];
  if (!account || !fresh(account)) return;
  syncRefresh(page, account);
  syncAccess(page, account, accounts);
}

function safeSync() {
  sync().catch(() => {});
}

// the app writes the entry id in this same tab (no event), so watch for it
let lastSeen = "";
const timer = setInterval(() => {
  if (!ext.runtime?.id) return clearInterval(timer); // extension reloaded
  const { entry, current, refresh, autoConnectOff, signedOutAt } = readPage();
  const key = `${entry}|${current}|${refresh}|${autoConnectOff}|${signedOutAt}`;
  if (key === lastSeen) return;
  lastSeen = key;
  safeSync();
}, 1000);

ext.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.accounts || changes.autoSync)) safeSync();
});
window.addEventListener("storage", (e) => {
  if (e.key === ENTRY_KEY || e.key === REFRESH_KEY) safeSync();
});
safeSync();
