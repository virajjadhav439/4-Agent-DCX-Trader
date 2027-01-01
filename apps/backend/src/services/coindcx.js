import https from "https";
import crypto from "crypto";
import { config } from "../config/index.js";

function signPayload(bodyObj) {
  const payload = JSON.stringify(bodyObj);
  const signature = crypto
    .createHmac("sha256", config.coindcxApiSecret)
    .update(payload)
    .digest("hex");
  return { payload, signature };
}

async function dcxGet(endpoint, body = {}) {
  if (!config.coindcxApiKey || !config.coindcxApiSecret) {
    throw new Error("CoinDCX credentials missing");
  }
  const timestamp = Date.now();
  const { payload, signature } = signPayload({ ...body, timestamp });
  const base = new URL(config.coindcxBaseUrl);

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: base.hostname,
      port: base.port || 443,
      path: endpoint,
      method: "GET",
      timeout: 10000,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
        "X-AUTH-APIKEY": config.coindcxApiKey,
        "X-AUTH-SIGNATURE": signature
      }
    }, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => {
        let data = {};
        try { data = JSON.parse(raw); } catch {}
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(data?.message || `CoinDCX GET HTTP ${res.statusCode}`));
        }
        resolve(data);
      });
    });
    req.on("timeout", () => req.destroy(new Error("CoinDCX GET timeout")));
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function dcxPost(endpoint, body = {}) {
  if (!config.coindcxApiKey || !config.coindcxApiSecret) {
    throw new Error("CoinDCX credentials missing");
  }
  const timestamp = Date.now();
  const fullBody = { ...body, timestamp };
  const { payload, signature } = signPayload(fullBody);

  const res = await fetch(`${config.coindcxBaseUrl}${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-AUTH-APIKEY": config.coindcxApiKey,
      "X-AUTH-SIGNATURE": signature
    },
    body: payload,
    signal: AbortSignal.timeout(10000)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || `CoinDCX HTTP ${res.status}`);
  }
  return data;
}

export async function fetchFuturesWallets() {
  const data = await dcxGet("/exchange/v1/derivatives/futures/wallets");
  return Array.isArray(data) ? data : [];
}

export async function fetchActivePositions() {
  const data = await dcxPost("/exchange/v1/derivatives/futures/positions", {
    page: "1",
    size: "20",
    margin_currency_short_name: [config.marginCurrency]
  });
  return Array.isArray(data) ? data.filter((p) => Number(p.active_pos) !== 0) : [];
}

export async function hasOpenPosition(pair = config.coindcxPair) {
  const positions = await fetchActivePositions();
  return positions.some((p) => p.pair === pair && Math.abs(Number(p.active_pos)) > 0);
}

export async function createFuturesOrder({ side, orderType, price, totalQuantity, leverage }) {
  const order = {
    side,
    pair: config.coindcxPair,
    order_type: orderType,
    total_quantity: Number(totalQuantity),
    leverage: Number(leverage || config.leverage),
    notification: config.orderNotification,
    time_in_force: orderType === "market_order" ? "good_till_cancel" : "good_till_cancel",
    hidden: false,
    post_only: false,
    margin_currency_short_name: config.marginCurrency
  };
  if (orderType === "limit_order" && price) {
    order.price = String(Number(price).toFixed(2));
  }
  return dcxPost("/exchange/v1/derivatives/futures/orders/create", { order });
}

export async function setPositionTpsl(params = {}) {
  const positionId = params.positionId || params.id || params.position_id;
  const rawTp = params.takeProfit ?? params.takeProfitPrice ?? params.take_profit_price;
  const rawSl = params.stopLoss ?? params.stopLossPrice ?? params.stop_loss_price;

  const tpNum = Number(rawTp);
  const slNum = Number(rawSl);
  const hasTp = Number.isFinite(tpNum) && tpNum > 0;
  const hasSl = Number.isFinite(slNum) && slNum > 0;

  if (!positionId || (!hasTp && !hasSl)) {
    return { error: "Stop Loss & Take Profit not specified", positionId, rawTp, rawSl };
  }

  return dcxPost("/exchange/v1/derivatives/futures/positions/create_tpsl", {
    id: positionId,
    ...(hasTp ? { take_profit: { stop_price: String(tpNum.toFixed(2)), order_type: "take_profit_market" } } : {}),
    ...(hasSl ? { stop_loss: { stop_price: String(slNum.toFixed(2)), order_type: "stop_market" } } : {})
  });
}

export async function updateOpenPositionTpsl(params = {}) {
  let positionId = params.positionId || params.id || params.position_id;
  if (!positionId && typeof fetchActivePositions === "function") {
    const raw = await fetchActivePositions().catch(() => null);
    const list = Array.isArray(raw) ? raw : (raw?.positions || raw?.data || []);
    const targetPair = String(params.pair || config.coindcxPair || "B-XAU_USDT");
    const pos = list.find((item) => String(item?.pair || "").includes(targetPair) && Math.abs(Number(item?.active_pos ?? 0)) > 0);
    positionId = pos?.id || pos?.position_id;
  }
  return setPositionTpsl({ ...params, positionId });
}

export async function waitForPosition(pair = config.coindcxPair, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const positions = await fetchActivePositions();
    const match = positions.find((p) => p.pair === pair && Math.abs(Number(p.active_pos)) > 0);
    if (match) return { pos: match, posMs: Date.now() - start };
    await new Promise((r) => setTimeout(r, 700));
  }
  return { pos: null, posMs: Date.now() - start };
}

export async function executeTwoLayerEntry({ side, entryPrice, sl, tp, totalQty, leverage, marginPct = 10, balanceInr = 0, usdInr = 108, guards }) {
  if (guards?.killSwitch || !guards?.tradingEnabled) {
    return { status: "BLOCKED", reason: "Kill switch active or trading disabled" };
  }
  if (typeof hasOpenPosition === "function" && await hasOpenPosition().catch(() => false)) {
    return { status: "SKIPPED", reason: "Duplicate position already open on B-XAU_USDT" };
  }

  const isLong = String(side || "").toUpperCase() === "LONG";
  const entrySide = isLong ? "buy" : "sell";
  const exitSide = isLong ? "sell" : "buy";
  const pair = config.coindcxPair || "B-XAU_USDT";
  const qty = Number(Number(totalQty || 0).toFixed(4));
  const lev = Number(leverage || 100);
  const maxMarginPct = Number(guards?.maxMarginPct || marginPct || 10);

  const entryOrder = {
    side: entrySide,
    pair,
    order_type: "market_order",
    total_quantity: qty,
    leverage: lev,
    hidden: false,
    post_only: false,
    notification: "email_notification",
    margin_currency_short_name: "INR"
  };

  if (guards?.dryRun) {
    return {
      ok: true,
      simulated: true,
      executionMode: "MARKET_ENTRY+STOP_MARKET_SL+LIMIT_TP",
      entryOrder
    };
  }

  const entryRes = await dcxPost("/exchange/v1/derivatives/futures/orders/create", { order: entryOrder });
  const entryFill = Array.isArray(entryRes) ? entryRes[0] : entryRes;
  const fillPrice = Number(entryFill?.avg_price || entryFill?.price || entryPrice || 0);
  const effectiveQty = Number(entryFill?.total_quantity || qty || 0);

  const estMarginInr = lev > 0 ? (fillPrice * effectiveQty * usdInr) / lev : 0;
  if (balanceInr > 0 && estMarginInr > balanceInr * (maxMarginPct / 100) * 1.25) {
    return {
      ok: false,
      blocked: true,
      reason: `Margin ${estMarginInr.toFixed(2)} INR exceeds ${maxMarginPct}% cap`,
      entryRes
    };
  }

  const slOffset = Math.max(2, Math.abs(Number(entryPrice || fillPrice) - Number(sl || fillPrice)));
  const tpOffset = Math.max(4, Math.abs(Number(tp || fillPrice) - Number(entryPrice || fillPrice)));
  const safeSl = isLong ? Number((fillPrice - slOffset).toFixed(2)) : Number((fillPrice + slOffset).toFixed(2));
  const safeTp = isLong ? Number((fillPrice + tpOffset).toFixed(2)) : Number((fillPrice - tpOffset).toFixed(2));

  const slOrder = {
    side: exitSide,
    pair,
    order_type: "stop_market",
    stop_price: safeSl,
    total_quantity: qty,
    leverage: lev,
    reduce_only: true,
    margin_currency_short_name: "INR"
  };

  const tpOrder = {
    side: exitSide,
    pair,
    order_type: "limit_order",
    price: safeTp,
    total_quantity: qty,
    leverage: lev,
    reduce_only: true,
    margin_currency_short_name: "INR"
  };

  const slRes = safeSl > 0
    ? await dcxPost("/exchange/v1/derivatives/futures/orders/create", { order: slOrder }).catch((e) => ({ error: e.message }))
    : null;
  const tpRes = safeTp > 0
    ? await dcxPost("/exchange/v1/derivatives/futures/orders/create", { order: tpOrder }).catch((e) => ({ error: e.message }))
    : null;

  return {
    ok: true,
    simulated: false,
    executionMode: "MARKET_ENTRY+STOP_MARKET_SL+LIMIT_TP",
    fillPrice,
    safeSl,
    safeTp,
    entryRes,
    slRes,
    tpRes
  };
}

export async function fetchPublicTicker(pair = config.coindcxPair) {
  const urls = [
    `${config.coindcxBaseUrl}/exchange/v1/derivatives/futures/data/trades?pair=${encodeURIComponent(pair)}`,
    `${config.coindcxBaseUrl}/exchange/v1/derivatives/futures/data/instrument?pair=${encodeURIComponent(pair)}`
  ];
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) {
        lastErr = new Error(`Ticker HTTP ${res.status} (${url})`);
        continue;
      }
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const last = data[0];
        const price = Number(last.price ?? last.p ?? 0);
        const ts = Number(last.timestamp ?? last.T ?? Date.now());
        if (price > 0) return { bid: price, ask: price, timestamp: ts };
      } else if (data && typeof data === "object") {
        const price = Number(data.instrument?.last_price ?? data.last_price ?? 0);
        if (price > 0) return { bid: price, ask: price, timestamp: Date.now() };
      }
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("No futures ticker data available");
}

export async function fetchFuturesCandles(interval = "15m", limit = 300, pair = config.coindcxPair) {
  const safeLimit = Math.min(1000, Math.max(20, Number(limit) || 300));
  const resMap = {"1m":"1","5m":"5","15m":"15","1h":"60","4h":"240","1d":"1D","1w":"1W"};
  const resolution = resMap[interval] || interval;
  const stepSec = interval === "1w" ? 604800 : interval === "1d" ? 86400 : interval === "4h" ? 14400 : interval === "1h" ? 3600 : interval === "5m" ? 300 : interval === "1m" ? 60 : 900;
  const toSec = Math.floor(Date.now() / 1000);
  const fromSec = toSec - (safeLimit + 5) * stepSec;

  const normalizeRows = (rows) => {
    const arr = Array.isArray(rows) ? rows : (Array.isArray(rows?.data) ? rows.data : []);
    if (arr.length < 2) return null;
    const closed = arr.slice(0, -1).map((r) => ({
      t: Number(r.time ?? r.t ?? 0),
      o: Number(r.open ?? r.o ?? 0),
      h: Number(r.high ?? r.h ?? 0),
      l: Number(r.low ?? r.l ?? 0),
      c: Number(r.close ?? r.c ?? 0),
      v: Number(r.volume ?? r.v ?? 0)
    })).filter((c) => c.c > 0 && c.h > 0 && c.l > 0);
    return closed.length >= 2 ? closed : null;
  };

  const candidates = [
    `https://public.coindcx.com/market_data/candlesticks?pair=${encodeURIComponent(pair)}&from=${fromSec}&to=${toSec}&resolution=${encodeURIComponent(resolution)}&pcode=f`,
    `https://public.coindcx.com/market_data/candles/?pair=${encodeURIComponent(pair)}&interval=${encodeURIComponent(interval)}&limit=${safeLimit}`
  ];

  let lastErr = new Error("Insufficient candle rows");
  for (const url of candidates) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) {
        lastErr = new Error(`Candles HTTP ${res.status}`);
        continue;
      }
      const json = await res.json();
      const normalized = normalizeRows(json);
      if (normalized) return normalized;
      lastErr = new Error("Insufficient candle rows");
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}


export async function closePositionMarket(positionIdOrOpts = {}) {
  const opts = typeof positionIdOrOpts === "string"
    ? { positionId: positionIdOrOpts, fraction: 1 }
    : (positionIdOrOpts || {});
  const fraction = Math.min(Math.max(Number(opts.fraction ?? 1), 0.1), 1);
  const targetPair = String(opts.pair || config.coindcxPair || "B-XAU_USDT");

  const raw = await fetchActivePositions().catch(() => []);
  const list = Array.isArray(raw) ? raw : (raw?.positions || raw?.data || []);
  const pos = list.find((item) => {
    const qty = Number(item?.active_pos ?? item?.size ?? 0);
    if (Math.abs(qty) === 0) return false;
    if (opts.positionId && (item?.id === opts.positionId || item?.position_id === opts.positionId)) return true;
    return String(item?.pair || "").includes(targetPair);
  });

  if (!pos) {
    return { ok: false, reason: "NO_OPEN_POSITION" };
  }

  const activeQty = Number(pos.active_pos ?? pos.size ?? 0);
  const absQty = Math.abs(activeQty);
  const closeQty = fraction >= 1
    ? Number(absQty.toFixed(4))
    : Number((Math.floor(absQty * fraction * 1000) / 1000).toFixed(4));

  if (closeQty <= 0) {
    return { ok: false, reason: "CLOSE_QTY_ZERO" };
  }

  const order = {
    side: activeQty > 0 ? "sell" : "buy",
    pair: pos.pair || targetPair,
    order_type: "market_order",
    total_quantity: closeQty,
    leverage: Number(pos.leverage || config.leverage || 100),
    margin_currency_short_name: pos.margin_currency_short_name || "INR"
  };

  return dcxPost("/exchange/v1/derivatives/futures/orders/create", { order });
}
