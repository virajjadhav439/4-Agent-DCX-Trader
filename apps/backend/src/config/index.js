import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../../.env") });

export const config = {
  port: Number(process.env.BOT_PORT || 4200),
  host: "127.0.0.1",
  botMode: (process.env.BOT_MODE || "preview").toLowerCase(),
  botMagic: process.env.BOT_MAGIC || "RITISH_4AGENT_XAU",
  tradingEnabled: process.env.TRADING_ENABLED === "true",
  allowWeekendXau: process.env.ALLOW_WEEKEND_XAU === "true",

  // Strategy & Scheduler Defaults
  startupIntervalMinutes: 15,
  minIntervalMinutes: 1,
  riskPerTradePct: 5,
  leverage: 10,
  quoteStaleSeconds: 90,
  staticPriceOffset: Number(process.env.STATIC_PRICE_OFFSET || 6),
  minRiskReward: 1.5,

  // Watchlist (XAUUSD only)
  canonicalSymbol: "XAUUSD",
  displayAlias: "XAUUSDm",
  coindcxPair: process.env.COINDCX_PAIR || "B-XAU_USDT",
  marginCurrency: process.env.COINDCX_MARGIN_CURRENCY || "INR",
  orderNotification: process.env.COINDCX_ORDER_NOTIFICATION || "email_notification",
  weekendAllowlist: process.env.ALLOW_WEEKEND_XAU === "true" ? ["XAUUSD"] : [],

  // External Endpoints
  coindcxBaseUrl: process.env.COINDCX_BASE_URL || "https://api.coindcx.com",
  coindcxApiKey: process.env.COINDCX_API_KEY || "",
  coindcxApiSecret: process.env.COINDCX_API_SECRET || "",
  deepseekEndpoint: process.env.DEEPSEEK_ENDPOINT || "https://api.deepseek.com/chat/completions",
  deepseekModel: process.env.DEEPSEEK_MODEL || "deepseek-flash",
  deepseekApiKey: process.env.DEEPSEEK_API_KEY || "",
  forexFactoryUrl: "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
  fred2yUrl: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2",
  fred10yUrl: "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10",
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || "",
  telegramChatId: process.env.TELEGRAM_CHAT_ID || "",
  mongoUri: process.env.MONGODB_URI || "",

  // Memory Guards
  maxHeapMb: 850,
  maxRssMb: 950,
  maxLogEntries: 200,
  maxCandlesCached: 300,
  maxSeenIds: 500,
  seenIdTtlMs: 6 * 60 * 60 * 1000
};
