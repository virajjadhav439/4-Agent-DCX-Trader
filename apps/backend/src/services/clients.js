import { config } from "../config/index.js";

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

export async function sendTelegramMessage(text) {
  if (!config.telegramBotToken || !config.telegramChatId) return { skipped: true };
  const url = `https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: config.telegramChatId, text }),
    signal: AbortSignal.timeout(8000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    const desc = String(data?.description || `HTTP ${res.status}`).replaceAll(config.telegramBotToken, "[REDACTED]");
    return { ok: false, error: desc };
  }
  return { ok: true };
}
