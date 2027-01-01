function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let val = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    val = values[i] * k + val * (1 - k);
  }
  return Number(val.toFixed(2));
}

function sma(values, period) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return Number((slice.reduce((a, b) => a + b, 0) / period).toFixed(2));
}

function wilderRsi(closes, period = 14) {
  if (closes.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

function atr14(candles) {
  if (candles.length < 15) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    trs.push(Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c)));
  }
  return Number((trs.slice(-14).reduce((a, b) => a + b, 0) / 14).toFixed(2));
}

function findSwings(candles, lookback = 2) {
  const highs = [], lows = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    const cur = candles[i];
    let isHigh = true, isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].h >= cur.h) isHigh = false;
      if (candles[j].l <= cur.l) isLow = false;
    }
    if (isHigh) highs.push(cur.h);
    if (isLow) lows.push(cur.l);
  }
  return { highs: highs.slice(-6), lows: lows.slice(-6) };
}

export function generateSyntheticCandles(count = 80, startPrice = 2645, stepMs = 900000) {
  const now = Date.now();
  let price = startPrice;
  const out = [];
  for (let i = count; i > 0; i--) {
    const drift = (Math.sin(i / 5) * 2.2) + ((Math.random() - 0.49) * 3.5);
    const o = Number(price.toFixed(2));
    const c = Number((o + drift).toFixed(2));
    const h = Number((Math.max(o, c) + Math.random() * 2.1).toFixed(2));
    const l = Number((Math.min(o, c) - Math.random() * 2.1).toFixed(2));
    out.push({ t: now - i * stepMs, o, h, l, c, v: Math.round(100 + Math.random() * 400) });
    price = c;
  }
  return out;
}


function detectStructureAndFvgs(candles, lookback = 3) {
  const arr = Array.isArray(candles) ? candles.slice(-160) : [];
  if (arr.length < lookback * 2 + 5) {
    return { trend: "RANGE", lastEvent: "NONE", bosCount: 0, chochCount: 0, lastSwingHigh: null, lastSwingLow: null, fvgs: [] };
  }
  const swings = [];
  for (let i = lookback; i < arr.length - lookback; i++) {
    const cur = arr[i];
    let isHigh = true, isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (arr[j].h >= cur.h) isHigh = false;
      if (arr[j].l <= cur.l) isLow = false;
    }
    if (isHigh) swings.push({ type: "H", price: cur.h, idx: i });
    if (isLow) swings.push({ type: "L", price: cur.l, idx: i });
  }

  let trend = "RANGE";
  let lastEvent = "NONE";
  let bosCount = 0;
  let chochCount = 0;
  let lastHigh = null;
  let lastLow = null;

  for (const s of swings) {
    if (s.type === "H") {
      if (lastHigh !== null) {
        const prevClose = arr[Math.min(arr.length - 1, s.idx + 1)]?.c ?? s.price;
        if (prevClose > lastHigh) {
          if (trend === "BEARISH") { lastEvent = "BULL_CHOCH"; chochCount++; trend = "BULLISH"; }
          else { lastEvent = "BULL_BOS"; bosCount++; trend = "BULLISH"; }
        }
      }
      lastHigh = s.price;
    } else {
      if (lastLow !== null) {
        const prevClose = arr[Math.min(arr.length - 1, s.idx + 1)]?.c ?? s.price;
        if (prevClose < lastLow) {
          if (trend === "BULLISH") { lastEvent = "BEAR_CHOCH"; chochCount++; trend = "BEARISH"; }
          else { lastEvent = "BEAR_BOS"; bosCount++; trend = "BEARISH"; }
        }
      }
      lastLow = s.price;
    }
  }

  const fvgs = [];
  for (let i = 2; i < arr.length; i++) {
    const c0 = arr[i - 2], c2 = arr[i];
    if (c2.l > c0.h) fvgs.push({ dir: "BULL", low: c0.h, high: c2.l, idx: i });
    else if (c2.h < c0.l) fvgs.push({ dir: "BEAR", low: c2.h, high: c0.l, idx: i });
  }

  return {
    trend,
    lastEvent,
    bosCount,
    chochCount,
    lastSwingHigh: lastHigh,
    lastSwingLow: lastLow,
    fvgs: fvgs.slice(-5)
  };
}

export function analyzeMarket(m15Candles, d1Candles, h1Candles = []) {
  const m15Structure = detectStructureAndFvgs(m15Candles, 3);
  const h1Structure = detectStructureAndFvgs(h1Candles.length ? h1Candles : d1Candles, 2);
  const m15 = m15Candles.slice(-300);
  const d1 = d1Candles.slice(-100);
  const closes = m15.map((x) => x.c);
  const dCloses = d1.map((x) => x.c);
  const lastPrice = closes[closes.length - 1] || 0;
  const swings = findSwings(m15.slice(-60), 2);
  const nearestSupport = swings.lows.filter((v) => v <= lastPrice).sort((a, b) => b - a)[0] ?? null;
  const nearestResistance = swings.highs.filter((v) => v >= lastPrice).sort((a, b) => a - b)[0] ?? null;

  return {
    lastPrice,
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    ema200: ema(closes, 200),
    rsi14: wilderRsi(closes, 14),
    atr14: atr14(m15),
    dailySma20: sma(dCloses, 20),
    nearestSupport,
    structure: { m15: m15Structure, h1: h1Structure },
    nearestResistance,
    swings,
    m15Payload: m15.slice(-50),
    d1Payload: d1.slice(-20)
  };
}
