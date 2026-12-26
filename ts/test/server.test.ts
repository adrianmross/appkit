import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { AppError, errorResponse } from "../src/core.ts";
import { generateKey, idempotent, matchesKey, rateAllow, requestHash, sha256Hex, type Database } from "../src/server.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
type Cases = {
  keys: { marker: string; secret: string; prefix: string; hash: string }[];
  request_hashes: { method: string; path: string; query: string; body: string; hash: string }[];
  idempotency: { name: string; key: string; body: string; status: number; replayed?: boolean; code?: string; runs: number }[];
  errors: { name: string; status: number; body: unknown }[];
};
const cases = JSON.parse(read("../../contract/cases.json")) as Cases;

let dispose: () => Promise<void>;
let db: Database;
const one = async (sql: string) => (await db.prepare(sql).first<{ v: unknown }>())?.v;

before(async () => {
  // Cloudflare's own runtime and D1, run locally.
  const proxy = await getPlatformProxy<{ DB: Database }>({ configPath: fileURLToPath(new URL("wrangler.jsonc", import.meta.url)), persist: false });
  db = proxy.env.DB;
  dispose = proxy.dispose;
  const sql = read("../migrations/guards.sql").replace(/--.*$/gm, "") + "CREATE TABLE things (name TEXT NOT NULL UNIQUE);";
  await db.batch(sql.split(";").map((s) => s.trim()).filter(Boolean).map((s) => db.prepare(s)));
});
after(() => dispose());
beforeEach(() => db.batch(["things", "idempotency_keys", "rate_limits"].map((t) => db.prepare(`DELETE FROM ${t}`))));

const add = (name: string, body: unknown = { name }) => async () => ({ status: 201, body, writes: [db.prepare("INSERT INTO things (name) VALUES (?)").bind(name)] });
const isError = (code: string, status: number) => (e: unknown) => e instanceof AppError && e.code === code && e.status === status;

test("keys match the contract", async () => {
  for (const k of cases.keys) {
    assert.equal(await sha256Hex(k.secret), k.hash);
    assert.equal(await matchesKey(k.hash, k.secret), true);
    assert.equal(await matchesKey(k.hash, k.secret + "0"), false);
    assert.equal(await matchesKey("", k.secret), false);
    const made = await generateKey(k.marker);
    assert.equal(made.secret.length, k.secret.length);
    assert.equal(made.prefix, made.secret.slice(0, k.prefix.length));
    assert.equal(made.hash, await sha256Hex(made.secret));
  }
});

test("request hashes match the contract", async () => {
  for (const r of cases.request_hashes) assert.equal(await requestHash(r.method, r.path, r.query, r.body), r.hash);
});

test("errors match the contract", async () => {
  const mismatch = await idempotent(db, { scope: "s", key: "k".repeat(16), hash: "a" }, add("x"))
    .then(() => idempotent(db, { scope: "s", key: "k".repeat(16), hash: "b" }, add("y")))
    .catch((e: unknown) => e);
  const errors: Record<string, unknown> = { mismatch, internal: new Error("secret detail") };
  for (const c of cases.errors) assert.deepEqual(errorResponse(errors[c.name]), { status: c.status, body: c.body });
});

test("safe repeats match the contract", async () => {
  let runs = 0;
  for (const c of cases.idempotency) {
    const hash = await requestHash("POST", "/v1/things", "", c.body);
    const got = await idempotent(db, { scope: "s", key: c.key, hash }, async () => ({ status: 201, body: {}, writes: [db.prepare("INSERT INTO things (name) VALUES (?)").bind(`n${++runs}`)] }))
      .catch((e: AppError) => ({ status: e.status, code: e.code, replayed: false }));
    assert.deepEqual([got.status, got.replayed, "code" in got ? got.code : undefined, runs], [c.status, c.replayed ?? false, c.code, c.runs], c.name);
    assert.equal(await one("SELECT count(*) v FROM things"), c.runs, c.name);
  }
});

test("the same request many times at once saves once and answers alike", async () => {
  const key = crypto.randomUUID();
  let n = 0;
  const all = await Promise.all(Array.from({ length: 12 }, () => idempotent(db, { scope: "s", key, hash: "h" }, async () => add(`t${++n}`)())));
  assert.equal(await one("SELECT count(*) v FROM things"), 1);
  assert.equal(new Set(all.map((r) => JSON.stringify(r.body))).size, 1);
  assert.equal(all.filter((r) => !r.replayed).length, 1);
});

test("a write that fails saves nothing and can be tried again", async () => {
  await db.batch([db.prepare("INSERT INTO things (name) VALUES ('taken')")]);
  const request = { scope: "s", key: crypto.randomUUID(), hash: "h" };
  const twoWrites = async () => ({ body: null, writes: ["new", "taken"].map((n) => db.prepare("INSERT INTO things (name) VALUES (?)").bind(n)) });
  await assert.rejects(idempotent(db, request, twoWrites), /UNIQUE/);
  assert.equal(await one("SELECT count(*) v FROM things"), 1);
  assert.equal(await one("SELECT count(*) v FROM idempotency_keys"), 0);
  assert.equal((await idempotent(db, request, add("free"))).replayed, false);
});

test("a private key in an answer is not readable in the database", async () => {
  const { secret } = await generateKey("shf_");
  const request = { scope: "s", key: crypto.randomUUID(), hash: "h" };
  await idempotent(db, request, add("a", { key: secret }));
  assert.deepEqual((await idempotent(db, request, add("b"))).body, { key: secret });
  const row = JSON.stringify(await db.prepare("SELECT * FROM idempotency_keys").first());
  assert.ok(!row.includes(secret) && !row.includes(request.key) && !atob(JSON.parse(row).body).includes(secret));
});

test("scopes are apart, a day forgets, and a short key is refused", async () => {
  const request = { scope: "a", key: crypto.randomUUID(), hash: "h" };
  const now = Date.now();
  await idempotent(db, request, add("1"), now);
  assert.equal((await idempotent(db, { ...request, scope: "b" }, add("2"), now)).replayed, false);
  assert.equal((await idempotent(db, request, add("3"), now + 25 * 3600e3)).replayed, false);
  assert.equal(await one("SELECT count(*) v FROM idempotency_keys"), 1);
  await assert.rejects(idempotent(db, { ...request, key: "1" }, add("4")), isError("validation", 400));
});

test("the limit holds under a burst, per subject and window", async () => {
  const now = 1_800_000_000_000;
  const burst = await Promise.all(Array.from({ length: 8 }, () => rateAllow(db, "join", "1.2.3.4", 5, 60, now)));
  assert.equal(burst.filter(Boolean).length, 5);
  assert.equal(await rateAllow(db, "join", "5.6.7.8", 5, 60, now), true);
  assert.equal(await rateAllow(db, "code", "1.2.3.4", 5, 60, now), true);
  assert.equal(await rateAllow(db, "join", "1.2.3.4", 5, 60, now + 60_000), true);
  assert.ok(!String(await one("SELECT group_concat(key) v FROM rate_limits")).includes("1.2.3.4"));
  await rateAllow(db, "join", "1.2.3.4", 5, 60, now + 600_000);
  assert.equal(await one("SELECT count(*) v FROM rate_limits"), 1);
});

test("a database error lets the request through", async () => {
  const broken: Database = { prepare: () => { throw new Error("down"); }, batch: () => Promise.reject(new Error("down")) };
  assert.equal(await rateAllow(broken, "join", "x", 1, 60), true);
});
