import fs from "fs";
import path from "path";

export function isGoldMarketClosed(date = new Date()) {
  const day = date.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const hour = date.getUTCHours();
  if (day === 6) return { closed: true, reason: "Weekend (Saturday UTC)" };
  if (day === 5 && hour >= 22) return { closed: true, reason: "Friday close (>=22:00 UTC)" };
  if (day === 0 && hour < 23) return { closed: true, reason: "Sunday pre-open (<23:00 UTC)" };
  return { closed: false, reason: "Open" };
}

export function isInExcludedNySession(date = new Date(), cfg = { excludeNySession: true, nyStartUtc: 12, nyEndUtc: 20 }) {
  if (!cfg.excludeNySession) return { excluded: false, reason: "NY session allowed" };
  const hour = date.getUTCHours();
  const inWindow = hour >= Number(cfg.nyStartUtc) && hour < Number(cfg.nyEndUtc);
  return inWindow
    ? { excluded: true, reason: `NY session excluded (${cfg.nyStartUtc}:00-${cfg.nyEndUtc}:00 UTC reserved for ATR_STOCH_STRONG_NY)` }
    : { excluded: false, reason: "Outside excluded NY window" };
}

export function summarizeCandles(candles = []) {
  if (!Array.isArray(candles) || candles.length === 0) return { count: 0, status: "unavailable" };
  const closes = candles.map((c) => Number(c.c)).filter((n) => Number.isFinite(n) && n > 0);
  if (closes.length === 0) return { count: 0, status: "unavailable" };
  const last = closes[closes.length - 1];
  const prev = closes[Math.max(0, closes.length - 2)];
  const sma = (arr, n) => {
    if (arr.length < n) return null;
    const slice = arr.slice(-n);
    return Number((slice.reduce((a, b) => a + b, 0) / n).toFixed(2));
  };
  const pct = prev > 0 ? Number((((last - prev) / prev) * 100).toFixed(3)) : 0;
  return {
    count: closes.length,
    close: Number(last.toFixed(2)),
    changePct: pct,
    sma20: sma(closes, 20),
    sma50: sma(closes, 50),
    trend: sma(closes, 20) && sma(closes, 50) ? (sma(closes, 20) >= sma(closes, 50) ? "UP" : "DOWN") : "FLAT"
  };
}

const CSV_PATH = path.resolve("logs", "trades.csv");
const CSV_HEADER = "timestamp,action,side,pair,entry,sl,tp,marginPct,pnl,reason\n";

export function appendTradeCsv(row = {}) {
  try {
    fs.mkdirSync(path.dirname(CSV_PATH), { recursive: true });
    if (!fs.existsSync(CSV_PATH)) {
      fs.writeFileSync(CSV_PATH, CSV_HEADER, "utf8");
    }
    const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
    const line = [
      row.timestamp || new Date().toISOString(),
      row.action || "",
      row.side || "",
      row.pair || "B-XAU_USDT",
      row.entry ?? "",
      row.sl ?? "",
      row.tp ?? "",
      row.marginPct ?? "",
      row.pnl ?? "",
      row.reason || ""
    ].map(esc).join(",") + "\n";
    fs.appendFileSync(CSV_PATH, line, "utf8");
    return true;
  } catch {
    return false;
  }
}

export function getTradesCsvPath() {
  if (!fs.existsSync(CSV_PATH)) {
    fs.mkdirSync(path.dirname(CSV_PATH), { recursive: true });
    fs.writeFileSync(CSV_PATH, CSV_HEADER, "utf8");
  }
  return CSV_PATH;
}
