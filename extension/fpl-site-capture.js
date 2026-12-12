// Content script on fantasy.premierleague.com. The site keeps its sign-in in
// localStorage under "oidc.user:<authority>:<client id>": JSON holding the
// access token and the OIDC refresh token (FPL renews and rotates both every
// few hours). Whenever that pair changes, it's handed to background.js, which
// files it under its team so FPL Core can stay signed in by renewing the
// session itself. Nothing is sent anywhere else.

// Firefox exposes promise-based APIs as `browser`; Chrome as `chrome`.
const ext = globalThis.browser ?? globalThis.chrome;

function readSessions() {
  const sessions = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith("oidc.user:")) continue;
      try {
        const v = JSON.parse(localStorage.getItem(key));
        if (typeof v?.access_token === "string")
          sessions.push({
            access: v.access_token,
            refresh: typeof v.refresh_token === "string" ? v.refresh_token : null,
          });
      } catch {
        /* not JSON */
      }
    }
  } catch {
    /* storage blocked */
  }
  return sessions;
}

let lastSent = "";
function capture() {
  if (!ext.runtime?.id) return clearInterval(timer); // extension reloaded
  const sessions = readSessions();
  const key = sessions.map((s) => `${s.access}|${s.refresh}`).join(",");
  if (!sessions.length || key === lastSent) return;
  lastSent = key;
  ext.runtime.sendMessage({ type: "save", sessions }).catch?.(() => {});
}

// the site renews in this same tab (no "storage" event), so poll
const timer = setInterval(capture, 5000);
window.addEventListener("storage", (e) => {
  if (e.key?.startsWith("oidc.user:")) capture();
});
capture();
