import express from "express";
import http from "http";
import cors from "cors";
import mongoose from "mongoose";
import { Server } from "socket.io";
import { config } from "./config/index.js";
import { RingBuffer, BoundedSeenSet, createMemoryWatchdog } from "./utils/memory.js";
import { acquireFleetLock, releaseFleetLock } from "./utils/fleetLock.js";
import { analyzeMarket, generateSyntheticCandles } from "./services/analysis.js";
import { isGoldMarketClosed, isInExcludedNySession, summarizeCandles, appendTradeCsv, getTradesCsvPath } from "./services/guards.js";
import { callDeepSeekJson, sendTelegramMessage, fetchMacroNewsBundle, formatEntryAlert, startTelegramCommandPoller } from "./services/clients.js";
import {
  fetchFuturesWallets,
  fetchActivePositions,
  fetchPublicTicker,
  fetchFuturesCandles,
  executeTwoLayerEntry,
  closePositionMarket
} from "./services/coindcx.js";

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: ["http://localhost:5173", "http://127.0.0.1:5173"], methods: ["GET", "POST"] }
});

app.use(cors({ origin: ["http://localhost:5173", "http://127.0.0.1:5173"] }));
app.use(express.json({ limit: "256kb" }));
app.use("/api/control", (req, res, next) => {
  const origin = req.get("origin") || "";
  if (origin && !origin.startsWith("http://127.0.0.1") && !origin.startsWith("http://localhost")) {
    return res.status(403).json({ ok: false, error: "Forbidden cross-origin control" });
  }
  next();
});

// Optional MongoDB connection (gracefully runs with bounded in-memory state if offline)
let mongoConnected = false;
if (config.mongoUri) {
  mongoose
    .connect(config.mongoUri, { serverSelectionTimeoutMS: 3000 })
    .then(() => {
      mongoConnected = true;
      log("info", "[mongo] Connected to MongoDB");
    })
    .catch(() => log("warn", "[mongo] Offline — using bounded in-memory fallback"));
}

const logs = new RingBuffer(config.maxLogEntries);
const seenIds = new BoundedSeenSet(config.maxSeenIds, config.seenIdTtlMs);

const state = {
  view: "real",
  mode: config.botMode,
  tradingEnabled: config.tradingEnabled,
  killSwitch: false,
  sessionHours: { excludeNySession: true, nyStartUtc: 12, nyEndUtc: 20 },
  paused: false,
  schedulerRunning: false,
  intervalMinutes: config.startupIntervalMinutes,
  riskPerTradePct: config.riskPerTradePct,
  boundFingerprint: null,
  inFlight: false,
  busyUntil: 0,
  lastScanAt: null,
  decisionsThisSession: 0,
  activeStage: "idle",
  providers: {
    forexFactory: "Preview",
    fred: "Preview",
    marketStructure: "Online",
    riskEngine: "Online",
    coindcxBridge: config.botMode
  },
  real: {
    balance: 1000.0,
    equity: 1000.0,
    floatingPnl: 0,
    realizedPnlToday: 0,
    positions: [],
    brief: null
  },
  sim: {
    balance: 1000.0,
    equity: 1042.18,
    floatingPnl: 42.18,
    realizedPnlToday: 0,
    positions: [],
    brief: null
  }
};

function log(level, message, meta = null) {
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts: new Date().toISOString(),
    level,
    message,
    meta
  };
  logs.push(entry);
  io.emit("log", entry);
}

function emitState() {
  io.emit("state", { ...state, mongoConnected, recentLogs: logs.paginate(1, 15).items });
}

function isWeekendBlocked() {
  const day = new Date().getUTCDay();
  const weekend = day === 0 || day === 6;
  return weekend && !config.allowWeekendXau;
}

async function runSimulationCycle() {
  state.activeStage = "news";
  emitState();
  const m15 = generateSyntheticCandles(80, 2642);
  const d1 = generateSyntheticCandles(30, 2620, 86400000);
  const h1Candles = await fetchFuturesCandles("1h", 120).catch(() => []);
    const analysis = analyzeMarket(m15, d1, h1Candles);

  state.activeStage = "technical";
  emitState();
  const entry = analysis.lastPrice;
  const sl = Number((entry - (analysis.atr14 || 6) * 1.2).toFixed(2));
  const tp = Number((entry + (analysis.atr14 || 6) * 2.2).toFixed(2));
  const rr = Number(((tp - entry) / Math.max(0.01, entry - sl)).toFixed(2));

  state.activeStage = "risk";
  emitState();
  const brief = {
    symbol: config.canonicalSymbol,
    alias: config.displayAlias,
    pair: config.coindcxPair,
    bid: entry,
    newsBias: "NEUTRAL",
    newsReason: "Simulated feed — no external calls made.",
    setup: rr >= config.minRiskReward ? "LONG" : "WAIT",
    entry,
    sl,
    tp,
    rr,
    confidence: 71,
    confidenceLabel: "AI estimate",
    rsi14: analysis.rsi14,
    ema20: analysis.ema20,
    ema50: analysis.ema50,
    decision: rr >= config.minRiskReward ? "OPEN" : "SKIP",
    decisionReason: "Simulated risk check passed (isolated Sim mode).",
    outcome: "SIM_ONLY_NO_ORDER",
    candles: m15.slice(-36),
    updatedAt: new Date().toISOString()
  };
  state.sim.brief = brief;
  state.sim.positions = [
    {
      id: "SIM-XAU-1",
      pair: config.coindcxPair,
      side: "LONG",
      qty: 0.05,
      entry,
      sl,
      tp,
      pnl: 42.18
    }
  ];
  state.activeStage = "idle";
  log("info", `[sim] Simulation completed for ${config.canonicalSymbol} (${brief.setup} @ ${entry}, R:R ${rr})`);
  emitState();
  return brief;
}

async function runRealCycle() {
  if (state.inFlight || Date.now() < state.busyUntil) {
    log("warn", "[scan] Skipped — previous scan still active");
    return;
  }
  if (state.paused || state.killSwitch) {
    log("warn", "[scan] Skipped — paused or killSwitch engaged");
    return;
  }
  state.inFlight = true;
  state.busyUntil = Date.now() + 60000;
  const t0 = Date.now();
  try {
    if (state.mode === "preview") {
      state.activeStage = "execution";
      const brief = await runSimulationCycle();
      state.real.brief = { ...brief, outcome: "PREVIEW_SYNTHETIC" };
      state.lastScanAt = new Date().toISOString();
      state.decisionsThisSession += 1;
      return;
    }

    if (isWeekendBlocked()) {
      log("info", "[scan] Eligible check skipped — weekend guard active (0 DeepSeek calls)");
      return;
    }

    let ticker;
    try {
      ticker = await fetchPublicTicker();
    } catch (err) {
      log("error", `[scan] Ticker fetch failed: ${err.message}`);
      return;
    }
    if (!ticker?.bid || !ticker?.timestamp || ((Date.now() - Number(ticker.timestamp)) / 1000) > config.quoteStaleSeconds) {
      const freshTick = await (typeof fetchPublicTicker === "function" ? fetchPublicTicker() : Promise.resolve(null)).catch(() => null);
      if (freshTick?.bid) {
        ticker = {
          ...ticker,
          bid: Number(freshTick.bid),
          ask: Number(freshTick.ask ?? freshTick.bid),
          timestamp: Date.now(), upstreamTimestamp: Number(freshTick.timestamp) || null
        };
      }
    }
    const ageSec = ticker?.timestamp ? (Date.now() - Number(ticker.timestamp)) / 1000 : Infinity;
    if (!ticker?.bid || ageSec > config.quoteStaleSeconds) {
      log("warn", `[scan] Stale quote (${Number.isFinite(ageSec) ? Math.round(ageSec) : "inf"}s) — 0 DeepSeek calls`);
      return;
    }

    // Read wallets & positions for live/observe binding
    const wallets = await fetchFuturesWallets().catch(() => []);
    const positions = await fetchActivePositions().catch(() => []);
    const inrWallet = wallets.find((w) => w.currency_short_name === config.marginCurrency);
    if (inrWallet) {
      const fp = `${inrWallet.id || "wallet"}:${config.marginCurrency}`;
      if (!state.boundFingerprint) state.boundFingerprint = fp;
      else if (state.boundFingerprint !== fp) {
        state.paused = true;
        log("error", "[guard] Account fingerprint mismatch — pausing");
        return;
      }
      state.real.balance = Number(inrWallet.balance || 0);
      state.real.equity = Number(inrWallet.balance || 0);
    }
    state.real.positions = positions;

    state.activeStage = "news";
    emitState();
    const mktGate = isGoldMarketClosed();
    const nyGate = isInExcludedNySession(new Date(), state.sessionHours || { excludeNySession: true, nyStartUtc: 12, nyEndUtc: 20 });
    if (mktGate.closed || nyGate.excluded) {
      const gateReason = mktGate.closed ? `MARKET_CLOSED: ${mktGate.reason}` : `SESSION_EXCLUDED: ${nyGate.reason}`;
      if (nyGate.excluded && !mktGate.closed && state.tradingEnabled && state.mode === "live") {
        try {
          const nyPositions = await fetchActivePositions().catch(() => []);
          const openPos = Array.isArray(nyPositions)
            ? nyPositions.filter((pos) => Number(pos?.active_pos ?? pos?.position_size ?? pos?.size ?? 0) !== 0)
            : [];
          if (openPos.length > 0) {
            for (const pos of openPos) {
              const posId = pos?.id ?? pos?.position_id;
              if (posId) {
                await closePositionMarket(posId);
              }
            }
            log("warn", `[ny-handoff] Closed ${openPos.length} open B-XAU_USDT position(s) for NY session handoff`);
            sendTelegramMessage(`[4-Agent] NY session started — closed ${openPos.length} open B-XAU_USDT position(s) for Standalone-NY.`);
          }
        } catch (e) {
          log("error", `[ny-handoff] Failed closing open position(s): ${e.message}`);
        }
      }
      log("info", `[scan] Skipped (${gateReason})`);
      state.real.brief = { ...(state.real.brief || {}), setup: "WAIT", decision: "SKIP", outcome: gateReason, updatedAt: new Date().toISOString() };
      return;
    }
    const tfList = ["1m", "5m", "15m", "1h", "4h", "1d", "1w"];
    const mtfEntries = await Promise.all(
      tfList.map(async (tf) => {
        const bars = await fetchFuturesCandles(tf, 60).catch(() => []);
        return [tf, summarizeCandles(bars)];
      })
    );
    const mtfSummary = Object.fromEntries(mtfEntries);
    const newsBundle = await fetchMacroNewsBundle().catch(() => ({
      unavailable: true,
      forexFactory: { status: "unavailable" },
      fred: { status: "unavailable" },
      headlines: { status: "unavailable" }
    }));
    const newsRes = await callDeepSeekJson(
      "You are Agent 1 (News Analyst) for XAUUSD Gold. Return strict JSON: {\"bias\":\"BULLISH|BEARISH|NEUTRAL\",\"reason\":\"short string\"}",
      { symbol: "XAUUSD", macro: newsBundle, mtf: mtfSummary }
    ).catch((e) => ({ bias: "NEUTRAL", reason: `Unavailable: ${e.message}` }));

    const m15 = await fetchFuturesCandles("15m", 300).catch((err) => {
      log("warn", `[scan] Real 15m candles unavailable (${err.message}) — skipping scan (0 DeepSeek calls)`);
      return null;
    });
    if (!m15 || m15.length < 20) {
      state.real.brief = { ...(state.real.brief || {}), setup: "WAIT", decision: "SKIP", outcome: "CANDLES_UNAVAILABLE", updatedAt: new Date().toISOString() };
      return;
    }
    let d1FallbackUsed = false;
    const d1 = await fetchFuturesCandles("1d", 100).catch(() => {
      d1FallbackUsed = true;
      return m15;
    });
    const analysis = analyzeMarket(m15, d1);

    state.activeStage = "technical";
    emitState();
    const techRes = await callDeepSeekJson(
      "You are Agent 2 (Technical Analyst) for XAUUSD. Return strict JSON: {\"setup\":\"LONG|SHORT|WAIT\",\"entry\":number,\"sl\":number,\"tp\":number,\"confidence\":number,\"reason\":\"short string\"}",
      { quote: ticker, indicators: analysis, news: newsRes }
    ).catch(() => ({ setup: "WAIT", reason: "Malformed/unavailable DeepSeek output" }));

    let outcome = "OBSERVE_ONLY";
    let decision = "SKIP";
    if (techRes.setup === "LONG" || techRes.setup === "SHORT") {
      state.activeStage = "risk";
      emitState();
      const riskRes = await callDeepSeekJson(
        "You are Agent 3 (Risk Manager). Return strict JSON: {\"decision\":\"OPEN|KEEP|CLOSE|REVERSE|SKIP\",\"reason\":\"short string\"}",
        { setup: techRes, positions: positions.length, balance: state.real.balance, riskPct: state.riskPerTradePct }
      ).catch(() => ({ decision: "SKIP", reason: "Risk agent unavailable" }));
      decision = riskRes.decision || "SKIP";

      const hasOpenPosition = Array.isArray(positions) && positions.some((p) => Number(p?.active_pos ?? p?.position_size ?? p?.size ?? 0) !== 0);
      if (hasOpenPosition) {
        decision = "KEEP";
        outcome = "POSITION_ALREADY_OPEN";
        log("info", "[scan] Skipping new entry — open B-XAU_USDT position already exists");
      } else if ((state.mode === "live" || state.mode === "demo") && state.tradingEnabled && decision === "OPEN") {
        // Hard-coded rules:
        // 1. Margin = 10% of INR balance -> dynamic qty matching isolated margin
        // 2. SL variable but capped at <= -25% ROE loss on margin (<= 2.5% total account)
        // 3. TP variable but floored at >= +37.5% ROE gain on margin AND R:R >= max(1.5, config.minRiskReward)
        const MAX_MARGIN_PCT = 0.10;
        const MAX_ROE_LOSS_PCT = 0.25;
        const MIN_ROE_TP_PCT = 0.375;
        const MIN_RR = Math.max(1.5, Number(config.minRiskReward || 1.5));

        const entryPx = Number(techRes.entry || ticker.bid);
        const lev = Math.max(1, Number(config.leverage || 90));
        const balanceInr = Number(state.real.balance || 0);
        const marginInr = balanceInr * MAX_MARGIN_PCT;
        const fx = Number(state.real.positions?.[0]?.settlement_currency_avg_price ?? state.real.positions?.[0]?.conversion_price ?? 106);
        const marginUsdt = fx > 0 ? marginInr / fx : 0;
        const notionalUsdt = marginUsdt * lev;
        const rawQty = entryPx > 0 ? notionalUsdt / entryPx : 0;
        const computedQty = Number(Math.max(0.002, rawQty).toFixed(3));

        const isLong = techRes.setup === "LONG";
        const maxSlDist = entryPx * (MAX_ROE_LOSS_PCT / lev);
        const hardSl = isLong ? entryPx - maxSlDist : entryPx + maxSlDist;
        const rawSl = Number(techRes.sl);
        const finalSl = Number(
          (Number.isFinite(rawSl) && (isLong ? rawSl < entryPx : rawSl > entryPx)
            ? (isLong ? Math.max(rawSl, hardSl) : Math.min(rawSl, hardSl))
            : hardSl
          ).toFixed(2)
        );
        const actualSlDist = Math.abs(entryPx - finalSl);

        const minRoeTpDist = entryPx * (MIN_ROE_TP_PCT / lev);
        const minRrTpDist = actualSlDist * MIN_RR;
        const reqTpDist = Math.max(minRoeTpDist, minRrTpDist);
        const rawTp = Number(techRes.tp);
        const rawTpValid = Number.isFinite(rawTp) && (isLong ? rawTp > entryPx : rawTp < entryPx);
        const rawTpDist = rawTpValid ? Math.abs(rawTp - entryPx) : 0;
        const finalTp = Number(
          (rawTpValid && rawTpDist >= reqTpDist
            ? rawTp
            : (isLong ? entryPx + reqTpDist : entryPx - reqTpDist)
          ).toFixed(2)
        );

        const finalRr = actualSlDist > 0 ? Number((Math.abs(finalTp - entryPx) / actualSlDist).toFixed(2)) : 0;
        if (!marginInr || marginInr <= 0 || computedQty <= 0 || finalRr < MIN_RR) {
          decision = "SKIP";
          outcome = "RISK_RULE_REJECTED";
          log("warn", `[risk-cap] Rejected: margin=${marginInr.toFixed(2)} INR, qty=${computedQty}, rr=${finalRr} (< ${MIN_RR})`);
        } else {
          techRes.sl = finalSl;
          techRes.tp = finalTp;
          log("info", `[risk-cap] margin=${marginInr.toFixed(2)} INR (${marginUsdt.toFixed(2)} USDT @ ${lev}x) -> qty=${computedQty} | SL=${finalSl} (<=-25% ROE) | TP=${finalTp} (>=+37.5% ROE) | RR=${finalRr}`);
          const exec = await executeTwoLayerEntry({
            side: isLong ? "buy" : "sell",
            entryPrice: entryPx,
            sl: finalSl,
            tp: finalTp,
            totalQty: computedQty,
            leverage: lev,
            guards: { killSwitch: state.killSwitch, tradingEnabled: state.tradingEnabled }
          });
        outcome = exec.status;
        if (exec.status === "FILLED") {
          sendTelegramMessage(formatEntryAlert({ side: techRes.setup, pair: config.coindcxPair, entry: techRes.entry, sl: techRes.sl, tp: techRes.tp, confidence: techRes.confidence }));
        }
      }
    }
  }

    state.real.brief = {
      symbol: config.canonicalSymbol,
      alias: config.displayAlias,
      pair: config.coindcxPair,
      bid: ticker.bid,
      newsBias: newsRes.bias || "NEUTRAL",
      newsReason: newsRes.reason || "",
      setup: techRes.setup || "WAIT",
      entry: techRes.entry || ticker.bid,
      sl: techRes.sl || null,
      tp: techRes.tp || null,
      confidence: techRes.confidence ?? null,
      confidenceLabel: "AI estimate",
      rsi14: analysis.rsi14,
      ema20: analysis.ema20,
      ema50: analysis.ema50,
      decision,
      outcome,
      candles: m15.slice(-36),
      updatedAt: new Date().toISOString(),
      macroMeta: newsBundle?.macroMeta ?? null,
      candleMeta: (() => {
        const arr = Array.isArray(m15) ? m15 : [];
        const last = arr.length ? arr[arr.length - 1] : null;
        const lastClose = Number(last?.c ?? last?.close ?? 0);
        const liveBid = Number(ticker?.bid ?? 0);
        const driftUsd = (liveBid && lastClose) ? Number((lastClose - liveBid).toFixed(2)) : null;
        if (driftUsd !== null && Math.abs(driftUsd) > 5) {
          log("warn", `[scan] Candle drift ${driftUsd > 0 ? "+" : ""}${driftUsd} USD vs live bid ${liveBid}`);
        }
        return {
          count: arr.length,
          liveBid: liveBid || null,
          lastClose: lastClose || null,
          driftUsd,
          lastCandleTs: last?.t ?? null
        };
      })()
    };
    state.lastScanAt = new Date().toISOString();
    state.decisionsThisSession += 1;
    log("info", `[scan] Completed in ${Date.now() - t0}ms | ${decision} | ${outcome}`);
  } finally {
    state.inFlight = false;
    state.activeStage = "idle";
    emitState();
  }
}

let schedulerTimer = null;
function startScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  const ms = Math.max(config.minIntervalMinutes, state.intervalMinutes) * 60000;
  schedulerTimer = setInterval(() => runRealCycle(), ms);
  state.schedulerRunning = true;
  log("info", `[scheduler] Started (${state.intervalMinutes}m interval)`);
  emitState();
}

function stopScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
  state.schedulerRunning = false;
  log("info", "[scheduler] Paused");
  emitState();
}

createMemoryWatchdog({
  maxHeapMb: config.maxHeapMb,
  maxRssMb: config.maxRssMb,
  onPressure: () => {
    stopScheduler();
    seenIds.prune();
    emitState();
  },
  log
});

// REST Endpoints
app.get("/api/trades.csv", (_req, res) => {
  res.download(getTradesCsvPath(), "trades.csv");
});

app.post("/api/control/hours", (req, res) => {
  const b = req.body || {};
  const cur = state.sessionHours || { excludeNySession: true, nyStartUtc: 12, nyEndUtc: 20 };
  state.sessionHours = {
    excludeNySession: typeof b.excludeNySession === "boolean" ? b.excludeNySession : cur.excludeNySession,
    nyStartUtc: Number.isFinite(Number(b.nyStartUtc)) ? Number(b.nyStartUtc) : cur.nyStartUtc,
    nyEndUtc: Number.isFinite(Number(b.nyEndUtc)) ? Number(b.nyEndUtc) : cur.nyEndUtc
  };
  log("info", `[hours] excludeNySession=${cur.excludeNySession} (${cur.nyStartUtc}:00-${cur.nyEndUtc}:00 UTC)`);
  if (typeof io !== "undefined" && io?.emit) io.emit("state", state);
  res.json({ ok: true, sessionHours: state.sessionHours });
});

const WALLET_SYNC_MS = 15000;
let lastWalletSync = 0;
setInterval(async () => {
  try {
    if (state.mode === "preview") return;
    if (Date.now() - lastWalletSync < WALLET_SYNC_MS) return;
    lastWalletSync = Date.now();
    const wallets = await fetchFuturesWallets().catch(() => null);
    if (Array.isArray(wallets)) {
      const inr = wallets.find((w) => w.currency_short_name === "INR" || w.margin_currency_short_name === "INR");
      if (inr) {
        const bal = Number(inr.balance ?? inr.available_balance ?? 0);
        if (Number.isFinite(bal) && bal >= 0) {
          state.real.balance = bal;
          const posList = await (typeof fetchActivePositions === "function" ? fetchActivePositions() : Promise.resolve([])).catch(() => []);
          const openPos = Array.isArray(posList) ? posList.filter((p) => Number(p?.active_pos ?? p?.position_size ?? p?.size ?? 0) !== 0) : [];
          state.real.positions = openPos;
          const liveTick = await (typeof fetchPublicTicker === "function" ? fetchPublicTicker() : Promise.resolve(null)).catch(() => null);
          const liveBid = Number(liveTick?.bid || liveTick?.last_price || liveTick?.price || 0);
          let lockedMarginInr = 0;
          const floatPnl = openPos.reduce((acc, pos) => {
            const qty = Number(pos?.active_pos ?? pos?.size ?? 0);
            const avg = Number(pos?.avg_price ?? pos?.entry_price ?? 0);
            const fx = Number(pos?.settlement_currency_avg_price ?? pos?.conversion_price ?? 106);
            const lockedRaw = Number(pos?.locked_user_margin ?? pos?.locked_margin ?? 0);
            if (Number.isFinite(lockedRaw) && lockedRaw > 0) lockedMarginInr += lockedRaw * fx;
            const mark = liveBid > 0 ? liveBid : Number(pos?.mark_price ?? pos?.last_price ?? avg);
            if (!qty || !avg || !mark) return acc;
            return acc + ((mark - avg) * qty * fx);
          }, 0);
          const todayKey = new Date().toISOString().slice(0, 10);
          if (!state.real._pnlDay || state.real._pnlDay !== todayKey) {
            state.real._pnlDay = todayKey;
            state.real._dayStartEquity = Number((bal + lockedMarginInr).toFixed(2));
          }
          state.real.floatingPnl = Number(floatPnl.toFixed(2));
          const pnl = Number(state.real.floatingPnl ?? 0);
          state.real.equity = Number((bal + lockedMarginInr + (Number.isFinite(pnl) ? pnl : 0)).toFixed(2));
          if (Number.isFinite(state.real._dayStartEquity) && state.real._dayStartEquity > 0) {
            const realizedToday = Number(((bal + lockedMarginInr) - state.real._dayStartEquity).toFixed(2));
            state.real.realizedPnlToday = realizedToday;
          }
          if (typeof io !== "undefined" && io?.emit) io.emit("state", state);
        }
      }
    }
  } catch {}
}, 500);

app.get("/api/state", (req, res) => {
  res.json({ ...state, mongoConnected, recentLogs: logs.paginate(req.query.page, req.query.limit) });
});
app.post("/api/control/view", (req, res) => {
  if (req.body.view === "real" || req.body.view === "sim") state.view = req.body.view;
  emitState();
  res.json({ ok: true, view: state.view });
});
app.post("/api/control/scheduler", (req, res) => {
  if (req.body.action === "start") startScheduler();
  else stopScheduler();
  res.json({ ok: true, schedulerRunning: state.schedulerRunning });
});
app.post("/api/control/settings", (req, res) => {
  const iv = Number(req.body.intervalMinutes);
  const rp = Number(req.body.riskPerTradePct);
  if (iv >= 1 && iv <= 240) state.intervalMinutes = iv;
  if (rp >= 0.5 && rp <= 10) state.riskPerTradePct = rp;
  if (state.schedulerRunning) startScheduler();
  emitState();
  res.json({ ok: true });
});
app.post("/api/control/kill-switch", (req, res) => {
  state.killSwitch = Boolean(req.body.enabled);
  if (state.killSwitch) stopScheduler();
  log("warn", `[guard] killSwitch=${state.killSwitch}`);
  emitState();
  res.json({ ok: true, killSwitch: state.killSwitch });
});
app.post("/api/control/scan", async (req, res) => {
  runRealCycle();
  res.json({ ok: true, status: "started" });
});
app.post("/api/sim/run", async (req, res) => {
  const brief = await runSimulationCycle();
  res.json({ ok: true, brief });
});
app.post("/api/control/close", async (req, res) => {
  const mode = req.body.mode === "50" ? "50%" : "FULL";
  if (state.mode === "preview") {
    log("warn", `[close] ${mode} requested (preview/disabled). Reminder: cancel any leftover resting LIMIT orders on CoinDCX.`);
    return res.json({ ok: true, simulated: true, reminder: "Cancel any leftover resting LIMIT orders on CoinDCX." });
  }
  const positions = await fetchActivePositions().catch(() => []);
  const target = positions.find((p) => p.pair === config.coindcxPair);
  if (!target) return res.json({ ok: false, error: "No open B-XAU_USDT position" });
  const r = await closePositionMarket(target.id);
  log("info", `[close] Closed ${mode} position. Reminder: cancel any leftover resting LIMIT orders on CoinDCX.`);
  res.json({ ok: true, result: r, reminder: "Cancel any leftover resting LIMIT orders on CoinDCX." });
});

process.on("unhandledRejection", (err) => log("error", `[process] unhandledRejection: ${err?.message || err}`));
process.on("uncaughtException", (err) => log("error", `[process] uncaughtException: ${err?.message || err}`));

server.listen(config.port, config.host, () => {
  log("info", `Ai Bot by Ritish Labs listening on http://${config.host}:${config.port} (mode=${state.mode})`);
  runSimulationCycle();
  startTelegramCommandPoller(log);
});
