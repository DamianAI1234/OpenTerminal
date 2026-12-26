# OpenTerminal Cloud Gateway & Forced-Update Guide

OpenTerminal supports **two modes** from the exact same desktop app:
1. **Local Workstation Mode** (`http://127.0.0.1:8765`) — your private dev/offline Mac mode using your local Python engine.
2. **Private Cloud Gateway Mode** (`https://your-server...`) — your API keys stay **only** on your private hosted server, friends unlock the Mac app with revocable invite codes, each friend gets an isolated Portfolio & Watchlist, and you can force mandatory updates with an un-bypassable **`426 Upgrade Required`** lockout screen.

---

## 1. Deploy Your Private Cloud Gateway (3 Minutes on Railway or Render)

### Option A: Railway (Recommended — Fast, Always-On, Persistent Disk)
1. Push this repo (private GitHub repo — `.env` is excluded).
2. Create a new Railway project → **Deploy from GitHub Repo** → set **Root Directory** to `services/engine` (uses `Dockerfile` + `railway.toml`).
3. Add a **Persistent Volume** mounted at `/data` (stores DuckDB cache, your server API keys, invite tokens, and friends' isolated portfolios).
4. Set these **Environment Variables** in Railway:
   - `OPEN_TERMINAL_GATEWAY_MODE=true`
   - `OPEN_TERMINAL_ADMIN_TOKEN=<pick a long secret, e.g. ot_admin_your_secret_here>`
   - `OPEN_TERMINAL_MIN_VERSION=2.16.0`
   - `OPEN_TERMINAL_LATEST_VERSION=2.16.0`
   - `OPEN_TERMINAL_DOWNLOAD_URL=<paste your GitHub Release / download URL once built>`
5. Copy your public HTTPS URL (e.g. `https://openterminal-gateway.up.railway.app`).

### Option B: Render
- Create a Blueprint or Web Service pointing to `services/engine` — `render.yaml` configures Docker, `/data` persistent disk, and `OPEN_TERMINAL_ADMIN_TOKEN` automatically.

---

## 2. Sync Your API Keys & Mint Friend Invite Codes

1. Open **OpenTerminal** on your Mac → go to the **`Settings`** tab.
2. Under **Cloud Gateway & Engine Connection**, enter:
   - **Server URL:** `https://your-gateway-url`
   - **Token:** your `OPEN_TERMINAL_ADMIN_TOKEN`
   - Click **Connect**.
3. Paste your API keys (`FRED`, `Finnhub`, `FMP`, `Alpha Vantage`, `Massive`, `NOAA`, `Gemini`, etc.) into the **`Settings`** vault and click **Save & Hot-Reload Keys**.
   - Keys are saved only to `/data/keys.env` on your server — **zero raw keys ever touch any friend's Mac**.
   - Server **Key Revision #** bumps automatically and every connected friend immediately gets the new provider feeds on their next request.
4. Under **ADMIN // REVOCABLE FRIEND INVITE CODES**, type a friend's name (e.g. `Alex MacBook`), click **`+ Generate Code`**, and DM them the one-time `ot_usr_...` code.
   - To revoke access anytime, click **Revoke** — their app locks out on the very next request (`401`).

---

## 3. Build a Standalone macOS `.dmg` for Friends

Build a `.dmg` that automatically points to your Cloud Gateway URL:

```bash
cd /Users/damianrynkowski/Projects/open-terminal
VITE_DEFAULT_GATEWAY_URL="https://your-gateway-url" npm run dist:mac
```

The installer is created at:
`apps/desktop/dist/OpenTerminal-2.16.0-arm64.dmg`

Send that `.dmg` (or upload it to a GitHub Release). Your friend drags `OpenTerminal.app` to **Applications**, opens it *(first launch on an unsigned Mac app: right-click → Open, or System Settings → Privacy & Security → Open Anyway)*, and pastes their one-time `ot_usr_...` invite code.

---

## 4. How to Force a Mandatory Update (Hard Lockout)

Whenever you build a new release (e.g., `2.17.0`) or add new features/keys you require everyone to update for:
1. Bump version in `apps/desktop/package.json`, `apps/desktop/src/renderer/lib/gatewayConfig.ts`, `apps/desktop/src/main/sidecar.ts`, and `services/engine/app/main.py` → build the new `.dmg` and upload it.
2. Open **`Settings` → `ADMIN // FORCE-UPDATE LOCKOUT GATE`**:
   - Set **Min Required Version** to `2.17.0`
   - Set **Latest Release Version** to `2.17.0`
   - Paste the new `.dmg` **Download URL** and **Release Notes**
   - Click **Publish Forced Update Policy**.
3. Every friend still running `< 2.17.0` is immediately locked behind the un-bypassable **Mandatory Update Required** screen (`HTTP 426 Upgrade Required` enforced by the server) until they download and install the new `.dmg`. Their portfolio, watchlist, and layouts remain preserved automatically.
