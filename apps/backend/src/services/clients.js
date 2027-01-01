import { config } from "../config/index.js";

const newsCache = new Map();

function getCached(key, ttlMs) {
  const hit = newsCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > ttlMs) {
    newsCache.delete(key);
    return null;
  }
  return hit.value;
}

function setCached(key, value) {
  if (newsCache.size > 50) {
    const firstKey = newsCache.keys().next().value;
    newsCache.delete(firstKey);
  }
  newsCache.set(key, { ts: Date.now(), value });
}

export async function fetchMacroNewsBundle() {
  const cached = getCached("macro_bundle", 10 * 60 * 1000);
  if (cached) {
    const cachedObj = cached.value ?? cached;
    const ageSec = cached.ts ? Math.max(0, Math.round((Date.now() - cached.ts) / 1000)) : (cachedObj.macroMeta?.cacheAgeSec ?? 0);
    return {
      ...cachedObj,
      fromCache: true,
      macroMeta: cachedObj.macroMeta ? { ...cachedObj.macroMeta, cacheHit: true, cacheAgeSec: ageSec } : cachedObj.macroMeta
    };
  }

  const results = {
    fetchedAt: new Date().toISOString(),
    forexFactory: { status: "unavailable", count: 0 },
    fred: { status: "unavailable", dgs2: null, dgs10: null },
    headlines: { status: "unavailable", items: [] }
  };

  try {
    const r = await fetch(config.forexFactoryUrl, { signal: AbortSignal.timeout(7000) });
    if (r.ok) {
      const arr = await r.json();
      if (Array.isArray(arr)) {
        results.forexFactory = { status: "available", count: arr.length, sample: arr.slice(0, 5) };
      }
    }
  } catch {}

  try {
    const [r2, r10] = await Promise.all([
      fetch(config.fred2yUrl, { signal: AbortSignal.timeout(7000) }),
      fetch(config.fred10yUrl, { signal: AbortSignal.timeout(7000) })
    ]);
    const parseLast = async (resp) => {
      if (!resp.ok) return null;
      const lines = (await resp.text()).trim().split(/\r?\n/).filter((l) => !l.endsWith(",."));
      const last = lines[lines.length - 1]?.split(",");
      return last && last.length >= 2 ? { date: last[0], value: Number(last[1]) } : null;
    };
    const [d2, d10] = await Promise.all([parseLast(r2), parseLast(r10)]);
    if (d2 || d10) results.fred = { status: "available", dgs2: d2, dgs10: d10 };
  } catch {}

  try {
    const q = encodeURIComponent("(gold OR XAUUSD OR Federal Reserve OR yields OR BTC OR ETH)");
    const r = await fetch(`https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=artlist&maxrecords=5&format=json`, {
      signal: AbortSignal.timeout(7000)
    });
    if (r.ok) {
      const data = await r.json();
      const arts = Array.isArray(data?.articles) ? data.articles.slice(0, 5).map((a) => a.title) : [];
      if (arts.length) results.headlines = { status: "available", items: arts };
    }
  } catch {}

  // Free Google News RSS headlines (no API key, no trial)
  if (results.headlines.status !== "available") {
    try {
      const rssUrl = "https://news.google.com/rss/search?q=XAUUSD+OR+%22gold+price%22+OR+%22Federal+Reserve%22+when:2d&hl=en-US&gl=US&ceid=US:en";
      const rssText = await fetch(rssUrl, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(10000)
      }).then((r) => r.text());
      const titles = [...rssText.matchAll(/<title><!\[CDATA\[(.*?)\]\]><\/title>|<title>(.*?)<\/title>/g)]
        .map((m) => (m[1] || m[2] || "").trim())
        .filter((t) => t && !t.includes("Google News"))
        .slice(0, 10);
      if (titles.length) {
        results.headlines = { status: "available", items: titles };
      }
    } catch {}
  }
  const allFailed =
    results.forexFactory.status === "unavailable" &&
    results.fred.status === "unavailable" &&
    results.headlines.status === "unavailable";
  results.unavailable = allFailed;

  setCached("macro_bundle", results);
  const nowTs = Date.now();
  const hitEntry = typeof newsCache !== "undefined" ? newsCache.get("macro_bundle") : null;
  const cacheHit = false;
  const cacheAgeSec = hitEntry ? Math.max(0, Math.round((nowTs - hitEntry.ts) / 1000)) : 0;
  results.macroMeta = {
    fetchedAt: new Date(nowTs).toISOString(),
    cacheHit,
    cacheAgeSec,
    ffStatus: results.forexFactory?.status ?? "unavailable",
    ffCount: Number(results.forexFactory?.count ?? results.forexFactory?.items?.length ?? 0),
    fredStatus: results.fred?.status ?? "unavailable",
    dgs2: results.fred?.dgs2 ?? null,
    dgs10: results.fred?.dgs10 ?? null,
    headlinesStatus: results.headlines?.status ?? "unavailable",
    headlinesCount: Number(results.headlines?.items?.length ?? 0)
  };

  return results;
}

function extractJson(text) {
  if (!text || typeof text !== "string") return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export async function callDeepSeekJson(systemPrompt, userPayload) {
  if (!config.deepseekApiKey) {
    throw new Error("DEEPSEEK_API_KEY not configured");
  }
  const res = await fetch(config.deepseekEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.deepseekApiKey}`
    },
    body: JSON.stringify({
      model: config.deepseekModel,
      temperature: 0.2,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: JSON.stringify(userPayload) }
      ]
    }),
    signal: AbortSignal.timeout(25000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `DeepSeek HTTP ${res.status}`);
  }
  const raw = data?.choices?.[0]?.message?.content || "";
  const parsed = extractJson(raw);
  if (!parsed) throw new Error("Malformed JSON from DeepSeek");
  return parsed;
}

function redactToken(msg) {
  if (!config.telegramBotToken) return String(msg);
  return String(msg).replaceAll(config.telegramBotToken, "[REDACTED]");
}

export async function sendTelegramMessage(text, chatId = config.telegramChatId) {
  if (!config.telegramBotToken || !chatId) return { skipped: true };
  const url = `https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: String(chatId), text }),
      signal: AbortSignal.timeout(8000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      const desc = redactToken(data?.description || `HTTP ${res.status}`);
      const hint = desc.toLowerCase().includes("chat not found")
        ? " (Verify TELEGRAM_CHAT_ID and send /start to the bot first.)"
        : "";
      return { ok: false, error: desc + hint };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: redactToken(err.message) };
  }
}

export function formatEntryAlert({ side, pair, entry, sl, tp, confidence }) {
  const lines = [
    `⚡ ${side} XAUUSD (${pair})`,
    `Entry: ${entry} | SL: ${sl ?? "—"} | TP: ${tp ?? "—"}`
  ];
  if (typeof confidence === "number" && Number.isFinite(confidence)) {
    lines.push(`Confidence: ${confidence}% (AI estimate)`);
  }
  return lines.join("\n");
}

export function formatCloseAlert({ action, pair, reason, pnl }) {
  return [
    action === "REVERSE" ? "🔄 Position Reversed" : "✅ Position Closed",
    `Pair: ${pair} (XAUUSD)`,
    typeof pnl === "number" ? `P&L: ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}` : null,
    reason ? `Reason: ${reason}` : null
  ].filter(Boolean).join("\n");
}

export function startTelegramCommandPoller(onLog) {
  if (!config.telegramBotToken || !config.telegramChatId) return null;
  let offset = 0;
  let active = true;

  const timer = setInterval(async () => {
    if (!active) return;
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${config.telegramBotToken}/getUpdates?offset=${offset}&timeout=3`,
        { signal: AbortSignal.timeout(12000) }
      );
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const updates = Array.isArray(data?.result) ? data.result : [];
      for (const u of updates) {
        offset = Math.max(offset, Number(u.update_id || 0) + 1);
        const msg = u.message;
        if (!msg || typeof msg.text !== "string") continue;
        const chatId = String(msg.chat?.id ?? "");
        if (chatId !== String(config.telegramChatId)) continue;
        if (msg.text.trim().startsWith("/start")) {
          const sent = await sendTelegramMessage(
            "✅ Bot started successfully\nAi Bot by Ritish Labs will send confirmed CoinDCX trade fills here.",
            chatId
          );
          if (sent.ok) onLog("info", "[telegram] Replied to /start in configured chat");
          else onLog("warn", `[telegram] /start reply failed: ${sent.error}`);
        }
      }
    } catch (err) {
      onLog("warn", `[telegram] poll error: ${redactToken(err.message)}`);
    }
  }, 15000);
  timer.unref();
  return () => { active = false; clearInterval(timer); };
}
