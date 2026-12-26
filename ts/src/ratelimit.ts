import type { Database } from "./db.ts";
import { sha256Hex } from "./keys.ts";

/**
 * Counts one request by subject (an address, an account) against a named rule
 * and reports whether it is within limit per window. The count lives in the
 * database, so it is exact across locations. It is a fixed window: a burst
 * across a window's edge can reach twice the limit. A database error lets the
 * request through, since refusing everyone is the worse failure.
 * Go: Accounts.RateAllow.
 */
export async function rateAllow(db: Database, rule: string, subject: string, limit: number, windowSeconds: number, now = Date.now()): Promise<boolean> {
  const seconds = Math.floor(now / 1000);
  const bucket = Math.floor(seconds / windowSeconds);
  try {
    const row = await db
      .prepare("INSERT INTO rate_limits (key, hits, expires_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET hits = hits + 1 RETURNING hits")
      .bind(await sha256Hex(`${rule}|${subject}|${bucket}`), (bucket + 2) * windowSeconds)
      .first<{ hits: number }>();
    const hits = row?.hits ?? 0;
    // A new counter also clears the expired ones, so nothing has to sweep.
    if (hits === 1) await db.prepare("DELETE FROM rate_limits WHERE expires_at < ?").bind(seconds).first().catch(() => null);
    return hits <= limit;
  } catch {
    return true;
  }
}
