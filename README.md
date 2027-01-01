# 4-Agent-DCX-Trader

Standalone MERN-stack AI trading workspace (Ai Bot by Ritish Labs) focused exclusively on XAUUSD (Gold) via CoinDCX Futures (B-XAU_USDT, INR-M) with DeepSeek multi-agent analysis, Socket.IO live updates, MongoDB/Mongoose persistence with bounded in-memory fallback, and memory-overload guards.

Isolated from DCX-Standalone-NY (port 4100) and DCX-Copy-Trader-1 (no Python, no FastAPI, no MetaTrader 5).

## Architecture & Ports
- Backend (Node.js ESM + Express + Socket.IO): http://127.0.0.1:4200 (apps/backend/src/server.js)
- Frontend (React + Vite): http://127.0.0.1:5173 (apps/frontend/src/main.jsx)
- Default Mode: preview (synthetic XAUUSD data, zero external calls; TRADING_ENABLED=false)
- Isolated State: Separate Real and Sim views; Sim (POST /api/sim/run) never calls DeepSeek, CoinDCX order routes, or Telegram.

## Step-by-Step Build & Run Log
1. Scaffolded isolated workspace: Created C:\Projects\4 Agent AI Trader with apps/backend, apps/frontend, logs/, .gitignore, .env.example, and workspace package.json.
2. Avoided PowerShell write pitfalls: Used [System.IO.File]::WriteAllText with UTF-8 (no BOM).
3. Implemented backend modules: config/index.js, utils/memory.js (RingBuffer, BoundedSeenSet, RSS/heap watchdog), services/coindcx.js (HMAC-SHA256 signing, 70/30 two-layer entry, TP/SL, market exit, waitForPosition), services/analysis.js, services/clients.js, and server.js.
4. Built dark dashboard: apps/frontend (#080a09, #101310, #bdff3c, Manrope + DM Mono) with overview cards, 4-stage pipeline, XAUUSD watchlist, Trade Brief, and bounded log viewer.
5. Installed dependencies & initialized Git: Ran npm install at root and git init.
6. Single-terminal launcher & verification: Wrote start-4agent.ps1 using PowerShell background jobs (4agent-backend, 4agent-frontend) with NODE_OPTIONS=--max-old-space-size=1024, verified GET http://127.0.0.1:4200/api/state (mode=preview, view=real, schedulerRunning=False, killSwitch=False), and stopped jobs/ports cleanly.
7. Initial push to GitHub: Committed 17 files as 198be14 on main and pushed to origin (virajjadhav439/4-Agent-DCX-Trader).

## Commands (Single Terminal)
- Start: .\start-4agent.ps1
- Check state: Invoke-RestMethod -Uri http://127.0.0.1:4200/api/state
- Stop jobs: Get-Job -Name 4agent-backend,4agent-frontend -ErrorAction SilentlyContinue | Stop-Job -PassThru | Remove-Job -Force

## Security & Hygiene
- .env and logs/ are gitignored; never commit API keys, secrets, or *.bak_* files.
- Keep TRADING_ENABLED=false until observe mode and CoinDCX account binding are verified.
8. Observe-mode stability patch (2027-01-01): Switched fetchPublicTicker to CoinDCX derivatives/futures endpoints, added runRealCycle try/catch + unhandledRejection/uncaughtException guards, verified MongoDB connection, and kept TRADING_ENABLED=false.
9. CoinDCX futures wallet signing fix (2027-01-01): Switched dcxGet() to Node https.request with signed JSON body (Variant A returned HTTP 200), enabling INR wallet balance reads and boundFingerprint account locking in observe mode.
10. End-to-end completion (2027-01-01): Added real CoinDCX public futures candles (forming bar excluded), Forex Factory/FRED/GDELT cached macro bundle, Telegram /start poller + token redaction + entry/close templates, and localhost origin guard on /api/control.
11. Live observe & guard check (2027-01-01): Confirmed running 4-agent bot on 127.0.0.1:4200 with INR wallet binding, Telegram /start log check, and dry-run Close 50% / REVERSE guard verification (trading disabled).
12. TDZ & Telegram poll fix (2027-01-01): Ordered newsBundle initialization before candle fetch in server.js with safe fallback, and raised Telegram getUpdates timeout headroom.
13. Re-anchored newsBundle initialization (2027-01-01): Placed fetchMacroNewsBundle() fallback directly ahead of Agent 1 in server.js and re-verified observe scan.
14. Verified observe cycle completion (2027-01-01): Confirmed [scan] Completed in 34596ms | SKIP | OBSERVE_ONLY with inFlight=False, decisionsThisSession=1, and boundFingerprint=0ddbc1ea-6739-4b1e-acf9-31c58fd88447:INR.
15. All-in-one patch (2027-01-01): Added Gold weekend market-closed gate, editable NY session exclusion (12:00-20:00 UTC), 7-timeframe MTF candle summaries (1m,5m,15m,1h,4h,1d,1w), logs/trades.csv auto-logging + /api/trades.csv endpoint, and verified all control switches.
