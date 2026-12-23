import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { normalizeEvent, tradeKindFromPath, referrerHost, summarizeRange,
  analyticsDayKey, addDayKey } from "../shared/analytics.js";
import { makeBackup, validateBackup } from "../shared/backup.js";
import { analyticsEvent, analyticsSummary, analyticsPrune } from "../worker/analytics.js";
import { recordSnapshot, snapshotsList, snapshotRestore, SNAPSHOT_KEEP } from "../worker/snapshots.js";

/* ---------- pure rules ---------- */
test("event normalization: allowlist + dimension keys, junk rejected", () => {
  assert.deepEqual(normalizeEvent({ type: "pageview", meta: { view: "arcade" } }),
    { type: "pageview", key: "arcade" });
  assert.equal(normalizeEvent({ type: "pageview", meta: { view: "evil" } }), null);
  assert.deepEqual(normalizeEvent({ type: "pack_open", meta: { mode: "adventure", set: "base1" } }),
    { type: "pack_open", key: "adventure:base1" });
  assert.equal(normalizeEvent({ type: "pack_open", meta: { mode: "x", set: "base1" } }), null);
  assert.equal(normalizeEvent({ type: "pack_open", meta: { mode: "free", set: "../etc" } }), null);
  assert.deepEqual(normalizeEvent({ type: "arcade_play", meta: { game: "zoom" } }),
    { type: "arcade_play", key: "zoom" });
  assert.equal(normalizeEvent({ type: "arcade_play", meta: { game: "slots" } }), null);
  assert.deepEqual(normalizeEvent({ type: "wheel_spin" }), { type: "wheel_spin", key: "" });
  assert.equal(normalizeEvent({ type: "keystroke", meta: { text: "hunter2" } }), null);
  assert.equal(normalizeEvent(null), null);
  // session_start keeps only the referrer HOST, never a URL/path
  assert.deepEqual(normalizeEvent(
    { type: "session_start", meta: { ref: "https://www.reddit.com/r/pkmntcg/comments/abc?x=1" } }, "ripbooster.com"),
    { type: "session_start", key: "reddit.com" });
  assert.equal(referrerHost("https://ripbooster.com/?battle=secret", "ripbooster.com"), "direct");
  assert.equal(referrerHost("", "ripbooster.com"), "direct");
});
test("trade kind from market path", () => {
  assert.equal(tradeKindFromPath("/api/market/listings/abc/buy"), "buy");
  assert.equal(tradeKindFromPath("/api/market/offers/abc/accept"), "offer_accept");
  assert.equal(tradeKindFromPath("/api/market/wants/abc/fulfill"), "fulfill");
  assert.equal(tradeKindFromPath("/api/market/listings"), "list");
  assert.equal(tradeKindFromPath("/api/market/chat-offers"), "chat_offer");
  assert.equal(tradeKindFromPath("/api/market/mine"), null);
});
test("summarizeRange shapes dashboard numbers", () => {
  const rows = [
    { day: "2026-12-23", type: "pageview", key: "rip", count: 10 },
    { day: "2026-12-23", type: "pageview", key: "arcade", count: 4 },
    { day: "2026-12-23", type: "pack_open", key: "free:base1", count: 7 },
    { day: "2026-12-23", type: "pack_open", key: "adventure:base1", count: 3 },
    { day: "2026-12-23", type: "pack_open", key: "adventure:sv03.5", count: 2 },
    { day: "2026-12-23", type: "signup", key: "", count: 2 },
    { day: "2026-12-23", type: "session_start", key: "reddit.com", count: 5 },
    { day: "2026-12-23", type: "session_start", key: "direct", count: 6 },
  ];
  const r = summarizeRange(rows, [{ day: "2026-12-23", visitors: 9, returning: 3 }], ["2026-12-23"]);
  assert.equal(r.visitors, 9); assert.equal(r.returning, 3); assert.equal(r.sessions, 11);
  assert.equal(r.pageviews, 14);
  assert.deepEqual(r.packs, { total: 12, free: 7, adventure: 5,
    topSets: [{ key: "base1", count: 10 }, { key: "sv03.5", count: 2 }] });
  assert.equal(r.referrers[0].key, "direct");
  assert.equal(r.series[0].packs, 12);
});
test("backup validation: shape, version, corruption", () => {
  const good = makeBackup({ "ppo-adventure-v1": "{\"balance\":50}", "ppo-sound-v1": "on", junk: "x" }, 123);
  assert.equal(good.keys.junk, undefined); // only save keys exported
  const v = validateBackup(JSON.stringify(good));
  assert.equal(v.ok, true); assert.equal(v.exportedAt, 123);
  assert.equal(validateBackup("not json").ok, false);
  assert.equal(validateBackup({ format: "other", version: 1, keys: {} }).ok, false);
  assert.equal(validateBackup({ ...good, version: 99 }).ok, false);
  assert.equal(validateBackup({ ...good, keys: { "ppo-adventure-v1": "{broken" } }).ok, false);
  assert.equal(validateBackup({ ...good, keys: { "evil-key": "x" } }).ok, false);
  assert.equal(validateBackup({ ...good, keys: { "ppo-sound-v1": "on" } }).ok, false); // no progress
});

/* ---------- worker with mock D1 ---------- */
function mockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL);
           CREATE TABLE saves (user_id TEXT PRIMARY KEY, data TEXT NOT NULL,
             version INTEGER NOT NULL, updated_at INTEGER NOT NULL);
           CREATE TABLE rate (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL);`);
  const conv = (sql, args) => {
    const order = [];
    const out = sql.replace(/\?(\d+)/g, (_, n) => { order.push(Number(n) - 1); return "?"; });
    return [out, order.map((i) => args[i])];
  };
  return {
    _db: db,
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async first() { const [s, a] = conv(sql, args); return db.prepare(s).get(...a) || null; },
        async all() { const [s, a] = conv(sql, args); return { results: db.prepare(s).all(...a) }; },
        async run() { const [s, a] = conv(sql, args); const r = db.prepare(s).run(...a);
          return { meta: { changes: Number(r.changes) } }; },
      };
      return stmt;
    },
  };
}
const sha256 = async (s) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
function harness({ user = null, limit = 600 } = {}) {
  const env = { DB: mockD1() };
  const counts = new Map();
  const deps = {
    json: (o, status = 200) => new Response(JSON.stringify(o), { status }),
    err: (msg, status = 400) => new Response(JSON.stringify({ error: msg }), { status }),
    now: () => Date.parse("2026-12-23T17:00:00Z"),
    sha256, ipOf: (r) => r.headers.get("CF-Connecting-IP") || "1.2.3.4",
    readJSON: async (r) => { try { return await r.clone().json(); } catch { return null; } },
    currentUser: async () => user,
    limited: async (e, key, lim) => {
      const c = (counts.get(key) || 0) + 1; counts.set(key, c);
      return c > Math.min(lim, limit);
    },
  };
  return { env, deps };
}
const req = (path, { method = "GET", body, ip = "1.2.3.4", headers = {} } = {}) =>
  new Request("https://ripbooster.com" + path, { method,
    headers: { "CF-Connecting-IP": ip, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined });

test("analytics events aggregate + daily uniques + returning", async () => {
  const { env, deps } = harness();
  const post = (body, ip) => analyticsEvent(req("/api/analytics/event", { method: "POST", body, ip }), env, deps);
  assert.equal((await post({ type: "pageview", meta: { view: "rip" } })).status, 200);
  assert.equal((await post({ type: "pageview", meta: { view: "rip" } })).status, 200);
  assert.equal((await post({ type: "pack_open", meta: { mode: "free", set: "base1" } }, "5.6.7.8")).status, 200);
  assert.equal((await post({ type: "nope" })).status, 400);
  const daily = env.DB._db.prepare("SELECT type,key,count FROM analytics_daily ORDER BY type").all();
  assert.deepEqual(daily.map((r) => [r.type, r.key, r.count]),
    [["pack_open", "free:base1", 1], ["pageview", "rip", 2]]);
  // two IPs = two uniques; raw IPs nowhere in storage
  const uniques = env.DB._db.prepare("SELECT hash FROM analytics_uniques").all();
  assert.equal(uniques.length, 2);
  assert.ok(uniques.every((u) => !u.hash.includes("1.2.3.4") && u.hash.length === 32));
  // backdate one visitor -> returning in summary
  const today = analyticsDayKey(deps.now());
  env.DB._db.prepare("UPDATE analytics_visitors SET first_day = ? WHERE hash = ?")
    .run(addDayKey(today, -3), uniques[0].hash);
  const king = harness({ user: { id: "k", username: "king" } });
  king.env = env;
  const res = await analyticsSummary(req("/api/analytics/summary"), env, king.deps);
  const data = await res.json();
  assert.equal(data.ranges.today.visitors, 2);
  assert.equal(data.ranges.today.returning, 1);
  assert.equal(data.ranges.today.pageviews, 2);
  assert.equal(data.ranges["7d"].packs.total, 1);
});
test("summary is king-only; DNT records nothing; rate limit trips", async () => {
  const guest = harness();
  assert.equal((await analyticsSummary(req("/api/analytics/summary"), guest.env, guest.deps)).status, 403);
  const other = harness({ user: { id: "x", username: "Ashen" } });
  assert.equal((await analyticsSummary(req("/api/analytics/summary"), other.env, other.deps)).status, 403);
  const { env, deps } = harness();
  const r = await analyticsEvent(req("/api/analytics/event",
    { method: "POST", body: { type: "pageview", meta: { view: "rip" } }, headers: { DNT: "1" } }), env, deps);
  assert.equal(r.status, 200);
  assert.equal(env.DB._db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name='analytics_daily'").get().c, 0);
  const limitedH = harness({ limit: 2 });
  const post = () => analyticsEvent(req("/api/analytics/event",
    { method: "POST", body: { type: "wheel_spin" } }), limitedH.env, limitedH.deps);
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 429);
});
test("analytics prune drops old visitor hashes, keeps counters", async () => {
  const { env, deps } = harness();
  await analyticsEvent(req("/api/analytics/event", { method: "POST", body: { type: "wheel_spin" } }), env, deps);
  const today = analyticsDayKey(deps.now());
  env.DB._db.prepare("UPDATE analytics_uniques SET day = ?").run(addDayKey(today, -100));
  env.DB._db.prepare("UPDATE analytics_visitors SET first_day = ?, last_day = ?")
    .run(addDayKey(today, -100), addDayKey(today, -100));
  await analyticsPrune(env, deps.now());
  assert.equal(env.DB._db.prepare("SELECT COUNT(*) c FROM analytics_uniques").get().c, 0);
  assert.equal(env.DB._db.prepare("SELECT COUNT(*) c FROM analytics_visitors").get().c, 0);
  assert.equal(env.DB._db.prepare("SELECT COUNT(*) c FROM analytics_daily").get().c, 1);
});
test("snapshots: keep last 10, king-only list + restore writes new version", async () => {
  const { env, deps } = harness({ user: { id: "k", username: "king" } });
  env.DB._db.prepare("INSERT INTO users (id, username) VALUES ('u1','Ashen')").run();
  for (let v = 1; v <= SNAPSHOT_KEEP + 3; v++)
    await recordSnapshot(env, "u1", v, JSON.stringify({ v }), 1000 + v);
  const rows = env.DB._db.prepare("SELECT version FROM save_snapshots WHERE user_id='u1' ORDER BY version").all();
  assert.equal(rows.length, SNAPSHOT_KEEP);
  assert.equal(rows[0].version, 4); // 1..3 pruned
  env.DB._db.prepare("INSERT INTO saves (user_id,data,version,updated_at) VALUES ('u1','{\"v\":13}',13,2000)").run();
  const list = await (await snapshotsList(req("/api/admin/snapshots?username=ashen"), env, deps)).json();
  assert.equal(list.currentVersion, 13);
  assert.equal(list.snapshots.length, SNAPSHOT_KEEP);
  assert.equal(list.snapshots[0].version, 13);
  const restored = await (await snapshotRestore(req("/api/admin/snapshots/restore",
    { method: "POST", body: { username: "Ashen", version: 5 } }), env, deps)).json();
  assert.deepEqual([restored.restoredVersion, restored.newVersion], [5, 14]);
  assert.equal(env.DB._db.prepare("SELECT data FROM saves WHERE user_id='u1'").get().data, "{\"v\":5}");
  // restore itself snapshotted (undoable), still capped at 10
  assert.equal(env.DB._db.prepare("SELECT COUNT(*) c FROM save_snapshots WHERE user_id='u1'").get().c, SNAPSHOT_KEEP);
  assert.ok(env.DB._db.prepare("SELECT 1 FROM save_snapshots WHERE user_id='u1' AND version=14").get());
  const guest = harness();
  assert.equal((await snapshotsList(req("/api/admin/snapshots?username=Ashen"), env, guest.deps)).status, 403);
  assert.equal((await snapshotRestore(req("/api/admin/snapshots/restore",
    { method: "POST", body: { username: "Ashen", version: 5 } }), env, guest.deps)).status, 403);
  assert.equal((await snapshotRestore(req("/api/admin/snapshots/restore",
    { method: "POST", body: { username: "Ashen", version: 1 } }), env, deps)).status, 404);
});

/* ---------- wiring / copy ---------- */
test("client hooks, canonical domain, privacy + dashboard wiring", () => {
  const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  const index = read("index.html"), app = read("app.js"), cloud = read("cloud.js");
  assert.match(index, /rel="canonical" href="https:\/\/ripbooster\.com\/"/);
  assert.match(index, /og:url" content="https:\/\/ripbooster\.com\/"/);
  assert.match(index, /og:image" content="https:\/\/ripbooster\.com\/assets\/packs\/base1\.webp"/);
  assert.doesNotMatch(index, /pokemon-pack-opening\.stuff4rad\.workers\.dev/);
  assert.match(index, /id="more-stats" hidden/);
  assert.match(index, /id="view-stats"/);
  assert.match(index, /id="more-export"/);
  assert.match(app, /trackEvent\("pageview", \{ view: name \}\)/);
  assert.match(app, /trackEvent\("pack_open", \{ mode, set: set\.id \}\)/);
  assert.match(app, /trackEvent\("wheel_spin"\)/);
  assert.match(app, /trackEvent\("grading_submit"\)/);
  assert.match(app, /maybeGuestSavePrompt\("pull"\)/);
  assert.match(app, /maybeGuestSavePrompt\("spin"\)/);
  assert.match(cloud, /trackEvent\(mode === "register" \? "signup" : "login"\)/);
  assert.match(cloud, /ppo-guest-prompt-day/);
  assert.match(read("arcade.js"), /trackEvent\("arcade_play", \{ game: gameId \}\)/);
  assert.match(read("market.js"), /trackEvent\("market_trade", \{ kind \}\)/);
  assert.equal((read("battle.js").match(/trackEvent\("battle_create"\)/g) || []).length, 3); // create + rematch + vs random
  assert.match(read("battle.js"), /trackEvent\("battle_join"\)/);
  const client = read("analytics.js");
  assert.match(client, /doNotTrack/);
  assert.match(client, /sendBeacon/);
  assert.match(client, /snapshots\/restore/);
  const privacy = read("privacy.html");
  assert.match(privacy, /First-party analytics/);
  assert.match(privacy, /one-way hash of your IP/);
  assert.match(privacy, /Do Not Track/);
  assert.match(privacy, /last 10 synced versions/);
  assert.doesNotMatch(privacy, /no analytics/);
  const worker = read("worker/index.js");
  assert.match(worker, /\/api\/analytics\/event/);
  assert.match(worker, /\/api\/admin\/snapshots\/restore/);
  assert.match(worker, /recordSnapshot\(env, userId, version, data, t\)/);
});
