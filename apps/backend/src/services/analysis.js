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

export function analyzeMarket(m15Candles, d1Candles) {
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
    nearestResistance,
    swings,
    m15Payload: m15.slice(-50),
    d1Payload: d1.slice(-20)
  };
}
