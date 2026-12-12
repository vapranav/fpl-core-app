# FPL Core – FPL Tokens (browser extension)

Works in Chrome and other Chromium browsers (Edge, Brave, Arc) and in Firefox
128+ and Firefox-based browsers (Zen, LibreWolf, Waterfox).

Keeps your FPL sign-in (access token and OIDC refresh token) for each Fantasy
Premier League account you sign in to, and signs **FPL Core** in as the matching
team, so you can see what FPL only shows a team's owner (selling prices, free
transfers, remaining chips) and pick your team. With the refresh token FPL Core
renews the sign-in itself, so you stay signed in instead of re-visiting FPL
every few hours.

## Install

### Chrome / Chromium (unpacked)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked** → pick this `extension/` folder (or click ↻ on the card
   after pulling changes).
3. Pin the extension to the toolbar.

### Firefox / Firefox-based

- **Quick test (until restart):** open `about:debugging#/runtime/this-firefox`
  → **Load Temporary Add-on…** → pick `extension/manifest.json`. Click
  **Reload** after pulling changes.
- **Permanent:** release Firefox only installs signed add-ons. Build a zip
  with `npx web-ext build -s extension`, then either sign it as an unlisted
  add-on on [addons.mozilla.org](https://addons.mozilla.org/developers/)
  (`npx web-ext sign -s extension --channel unlisted` with your AMO API keys),
  or, in Firefox Developer Edition/Nightly, LibreWolf or Waterfox, set
  `xpinstall.signatures.required` to `false` in `about:config` and install the
  zip from `about:addons` → ⚙ → **Install Add-on From File…**.
- Pin it from the toolbar's Extensions (puzzle) menu. Firefox lets you withhold
  site access; if the popup shows **Allow access**, click it and accept.

## Use

1. Sign in on [fantasy.premierleague.com](https://fantasy.premierleague.com).
   The extension picks up the token as soon as the site calls its API (open
   Pick Team if it hasn't). Repeat for every account you have: sign out, sign
   in with the next one.
2. Click the extension icon to see every saved account in the **Account**
   dropdown (team name · team ID, with expiry). The account signed in on FPL
   right now is copied straight away. Pick another one and **Copy token** to
   copy that, or **Remove** to forget it.
3. Open FPL Core. If no team is connected, the extension connects the account
   you signed in to most recently and signs you in. Otherwise, if it has a
   live sign-in for the connected team, it fills it in automatically. Switch to another team
   and its token is swapped in. Turn this off with **Auto-fill the matching
   token on FPL Core** in the popup.

Access tokens expire after a few hours, but FPL Core renews them from the
refresh token on its own. If FPL ever rejects the refresh token (signed out,
revoked, or expired), sign in to that account on FPL again and the extension
hands FPL Core the new one.

FPL rotates refresh tokens on every use. Once FPL Core renews with one, the
copy in your FPL tab stops working, so the FPL site may need to sign itself in
again on your next visit; it does this on its own while your PL account session
is alive.

## How it works

- **Capture:** `fpl-site-capture.js` runs on fantasy.premierleague.com and
  reads the site's OIDC session (`oidc.user:*` in localStorage: `access_token`
  and `refresh_token`) whenever it changes. `background.js` also watches the
  `Bearer` token the FPL site sends on its own `/api/*` requests
  (`webRequest`, observe-only; Chrome needs the `extraHeaders` option to see
  it, Firefox doesn't), and the popup scans signed-in FPL tabs on open.
- **Mapping:** each new token is checked once with FPL's `/api/me/` (token
  only, no cookies) to learn its team ID, and `/api/entry/{id}/` for the team
  name. Tokens FPL rejects are dropped. Accounts are stored in the
  extension's `storage.local` keyed by team ID, one token per team (the
  longer-lived one wins). Accounts that expired over 30 days ago are pruned.
- **Auto-fill:** `fpl-core-sync.js` runs on `fpl-core-app.vercel.app` and
  `localhost:3000`. It reads the app's `fpl-entry-id` and writes the matching
  access token to `fpl-api-token` and refresh token to `fpl-refresh-token`. It
  won't overwrite an access token that outlives the stored one (pasted by
  hand, or renewed by FPL Core). Since FPL Core rotates the refresh token as it
  renews, the extension hands one over only when it captured a newer one, the
  team changed, or FPL Core has none, and never one FPL Core marked as
  rejected (`fpl-refresh-failed`). With no team connected, it connects the
  account signed in most recently, unless you disconnected on purpose
  (`fpl-auto-connect` = `off`). After **Sign out** on FPL Core
  (`fpl-signed-out`), only a sign-in on FPL after that time is handed over.

The extension makes requests only to `fantasy.premierleague.com` and never
sends tokens anywhere else. FPL Core renews tokens from the browser directly
with `account.premierleague.com`; refresh tokens never reach FPL Core's API. Note that extension storage persists on disk in
your browser profile (unencrypted), so anyone with access to that profile can
read the tokens. Treat them like passwords: a refresh token can keep acting
as you on FPL until FPL revokes it or it expires.
