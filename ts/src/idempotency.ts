import { AppError } from "./core.ts";
import type { Database, Statement } from "./db.ts";
import { sha256Hex } from "./keys.ts";

/** Identifies a request, to tell a repeat from a different request with the same key. query has no leading "?". Go: httpx.RequestHash. */
export const requestHash = (method: string, path: string, query: string, body: string): Promise<string> => sha256Hex([method, path, query, body].join("\0"));

/** What a write will do: the statements to save, and the answer to give. */
export type Plan<T> = { writes: Statement[]; body: T; status?: number };
export type Outcome<T> = { status: number; body: T; replayed: boolean };

const KEEP_SECONDS = 24 * 60 * 60;

const mismatch = () =>
  new AppError("idempotency_mismatch", "idempotency key was reused with a different request", 409, { hint: "reuse a key only with an identical request, or send a new key" });

/**
 * Runs a write once per Idempotency-Key. A repeat of the same request within a
 * day gets the first answer back; the same key with a different hash is
 * refused with a 409.
 *
 * D1 has no open transactions, so plan() must not write. It reads, then
 * returns its writes, and they are saved in one transaction with the key. Two
 * requests at once can both plan, but only one saves; the other gets its answer.
 *
 * scope keeps callers apart: an account or token id, or the event an anonymous
 * request is about. The answer goes to anyone who sends the same key and
 * request, so the key must be random, such as crypto.randomUUID().
 */
export async function idempotent<T>(db: Database, request: { scope: string; key: string; hash: string }, plan: () => Promise<Plan<T>>, now = Date.now()): Promise<Outcome<T>> {
  const { scope, key, hash } = request;
  if (key.length < 16 || key.length > 200) {
    throw new AppError("validation", "idempotency key must be 16 to 200 characters", 400, { hint: "send a new random UUID for each action" });
  }
  const seconds = Math.floor(now / 1000);
  const keyHash = await sha256Hex(key);

  const saved = async (): Promise<Outcome<T> | null> => {
    const row = await db
      .prepare("SELECT request_hash, status, body FROM idempotency_keys WHERE scope = ? AND key_hash = ? AND created_at > ?")
      .bind(scope, keyHash, seconds - KEEP_SECONDS)
      .first<{ request_hash: string; status: number; body: string }>();
    if (!row) return null;
    if (row.request_hash !== hash) throw mismatch();
    return { status: row.status, body: JSON.parse(await open(key, row.body)) as T, replayed: true };
  };

  const before = await saved();
  if (before) return before;

  const { writes, body, status = 200 } = await plan();
  const sealed = await seal(key, JSON.stringify(body ?? null));
  try {
    await db.batch([
      db.prepare("DELETE FROM idempotency_keys WHERE created_at <= ?").bind(seconds - KEEP_SECONDS),
      db.prepare("INSERT INTO idempotency_keys (scope, key_hash, request_hash, status, body, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(scope, keyHash, hash, status, sealed, seconds),
      ...writes,
    ]);
  } catch (error) {
    // Either another request with this key saved first, or a write failed and nothing was saved.
    const other = await saved();
    if (other) return other;
    throw error;
  }
  return { status, body, replayed: false };
}

// An answer can carry a private key that is otherwise stored only as a hash.
// The idempotency key is also stored only as a hash, so encrypting the answer
// with it means a copy of the database gives away neither.
const cipherKey = async (key: string) =>
  crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`appkit idempotency body\0${key}`)), "AES-GCM", false, ["encrypt", "decrypt"]);

async function seal(key: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cipherKey(key), new TextEncoder().encode(text)));
  let out = "";
  for (const b of [...iv, ...data]) out += String.fromCharCode(b);
  return btoa(out);
}

async function open(key: string, sealed: string): Promise<string> {
  const bytes = Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, await cipherKey(key), bytes.slice(12)));
}
