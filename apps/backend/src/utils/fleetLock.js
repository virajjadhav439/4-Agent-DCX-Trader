import fs from "fs";
import path from "path";

const LOCK_PATH = "C:/Projects/.xauusd_bot.lock";
const LOCK_TTL_MS = 45000;

export function acquireFleetLock(botName = "4-agent") {
  try {
    if (fs.existsSync(LOCK_PATH)) {
      const existing = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
      if (existing?.ts && (Date.now() - existing.ts) < LOCK_TTL_MS && existing.bot !== botName) {
        return { ok: false, holder: existing.bot, ageMs: Date.now() - existing.ts };
      }
    }
    fs.mkdirSync(path.dirname(LOCK_PATH), { recursive: true });
    fs.writeFileSync(LOCK_PATH, JSON.stringify({ bot: botName, ts: Date.now(), pid: process.pid }), "utf8");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export function releaseFleetLock(botName = "4-agent") {
  try {
    if (!fs.existsSync(LOCK_PATH)) return;
    const existing = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
    if (!existing?.bot || existing.bot === botName) {
      fs.unlinkSync(LOCK_PATH);
    }
  } catch {}
}
