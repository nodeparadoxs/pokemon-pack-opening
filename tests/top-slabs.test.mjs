import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { gradeForCopy, gradeMultiplier, GRADE_ANNOUNCE_MIN, shouldAnnounceGrade } from "../shared/grading.js";
import { deriveTopSlabs, topSlabs, gradeAnnounce, _resetSlabsCache, TOP_SLABS_LIMIT } from "../worker/slabs.js";
import { normalizeEvent } from "../shared/analytics.js";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const SETS = new Map([
  ["base1", { id: "base1", name: "Base Set", serie: "base" }],
  ["sv01", { id: "sv01", name: "Scarlet & Violet", serie: "sv" }],
  ["A1", { id: "A1", name: "Genetic Apex", serie: "tcgp" }],
]);
const deps = {
  json: (o, status = 200) => new Response(JSON.stringify(o), { status }),
  err: (msg, status = 400) => new Response(JSON.stringify({ error: msg }), { status }),
  now: () => Date.parse("2026-12-23T20:00:00Z"),
  limited: async () => false,
  readJSON: async (req) => { try { return await req.clone().json(); } catch { return null; } },
  rawValue: (c) => Number(c.price) || 0,
  setsById: SETS,
  isHost: (u) => String(u).toLowerCase() === "king",
  mask: (s) => s,
  insertChat: async (env, kind, user, text, meta) => {
    const r = env.DB._db.prepare(
      "INSERT INTO chat (kind, user_id, username, text, meta, created_at) VALUES (?,?,?,?,?,?)")
      .run(kind, user.id, user.username, text, JSON.stringify(meta), deps.now());
    return Number(r.lastInsertRowid);
  },
};
/* Find a copy uid whose deterministic grade satisfies pred. */
function uidFor(cardId, vintage, pred, prefix = "u") {
  for (let i = 0; i < 20000; i++) {
    const uid = prefix + i;
    const g = gradeForCopy(uid, cardId, vintage);
    if (pred(g)) return { uid, grade: g };
  }
  throw new Error("no uid found");
}
const card = (uid, grade, over = {}) => ({
  uid, id: "base1-4", setId: "base1", name: "Charizard", localId: "4",
  rarity: "Rare Holo", price: 100, finish: "holo", firstEdition: false,
  image: "https://assets.tcgdex.net/en/base/base1/4/low.webp",
  grade: { ...grade, gradedAt: 1000 }, ...over,
});
const saveOf = (cards) => JSON.stringify({ v: 1, keys: {
  "ppo-adventure-v1": JSON.stringify({ balance: 0, cards }) } });

test("derive: ranked by slabbed value, bots/ungraded/pocket excluded, king host-marked", () => {
  const hi = uidFor("base1-4", true, (g) => g.overall >= 9.5, "hi");
  const mid = uidFor("base1-2", true, (g) => g.overall >= 8 && g.overall < 9.5, "mid");
  const rows = [
    { id: "u1", username: "alice", data: saveOf([
      card(hi.uid, hi.grade, { price: 100 }),               // ~$180-250 slabbed
      card(mid.uid, mid.grade, { price: 1000, name: "Blastoise", id: "base1-2" }), // ~$1080+
      card(hi.uid, hi.grade, { price: 99999 }),             // duplicate uid: ignored
      { uid: "raw1", id: "base1-4", setId: "base1", name: "Charizard", price: 5000 }, // ungraded
      card("pocket1", hi.grade, { setId: "A1", id: "A1-1", price: 5000 }), // digital
    ]) },
    { id: "u2", username: "king", data: saveOf([card(hi.uid, hi.grade, { price: 50 })]) },
    { id: "bot1", username: "BargainBee", data: saveOf([card(hi.uid, hi.grade, { price: 99999 })]) },
    { id: "u3", username: "bob", data: saveOf([]) },
    { id: "u4", username: "carol", data: null },
  ];
  const out = deriveTopSlabs(rows, { ...deps, excludeIds: new Set(["bot1"]) });
  assert.equal(out.length, 3);
  assert.equal(out[0].card.name, "Blastoise"); // slabbed value beats grade
  assert.equal(out[0].rank, 1);
  assert.equal(out[0].slabbedValue, Math.round(1000 * gradeMultiplier(mid.grade.overall) * 100) / 100);
  assert.equal(out[0].rawValue, 1000);
  assert.equal(out[1].username, "alice");
  assert.equal(out[1].host, false);
  assert.equal(out[2].username, "king"); // host included on this board
  assert.equal(out[2].host, true);
  assert.ok(!out.some((e) => e.username === "BargainBee"), "market bot excluded");
  // public payload: card/grade/owner only — no uid, notes + cert present
  assert.equal(out[0]._uid, undefined);
  assert.ok(out[0].grade.cert && out[0].notes.centering);
  assert.equal(out[0].card.setName, "Base Set");
  // limit honored
  assert.equal(deriveTopSlabs(rows, { ...deps, excludeIds: new Set(["bot1"]) }, 2).length, 2);
  assert.equal(TOP_SLABS_LIMIT, 24);
});

test("derive: forged grade claim values at the recomputed grade", () => {
  const low = uidFor("base1-4", true, (g) => g.overall < 9, "low");
  const forged = card(low.uid, { overall: 10, pristine: true,
    sub: { centering: 10, corners: 10, edges: 10, surface: 10 }, cert: "FAKE" }, { price: 100 });
  const out = deriveTopSlabs([{ id: "u1", username: "alice", data: saveOf([forged]) }], deps);
  assert.equal(out.length, 1);
  assert.equal(out[0].grade.overall, low.grade.overall);
  assert.equal(out[0].grade.pristine, low.grade.pristine);
  assert.notEqual(out[0].grade.cert, "FAKE");
  assert.equal(out[0].slabbedValue, Math.round(100 * gradeMultiplier(low.grade.overall) * 100) / 100);
});

function mockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, created_at INTEGER);
    CREATE TABLE saves (user_id TEXT PRIMARY KEY, data TEXT, version INTEGER, updated_at INTEGER);
    CREATE TABLE chat (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, user_id TEXT,
      username TEXT, text TEXT, meta TEXT, created_at INTEGER)`);
  const conv = (sql, args) => {
    const order = [];
    const out = sql.replace(/\?(\d+)/g, (_, n) => { order.push(Number(n) - 1); return "?"; });
    return [out, order.map((i) => args[i])];
  };
  return { _db: db, prepare(sql) {
    let args = [];
    const stmt = { bind(...a) { args = a; return stmt; },
      async first() { const [s, a] = conv(sql, args); return db.prepare(s).get(...a) || null; },
      async all() { const [s, a] = conv(sql, args); return { results: db.prepare(s).all(...a) }; },
      async run() { const [s, a] = conv(sql, args); const r = db.prepare(s).run(...a);
        return { meta: { changes: Number(r.changes) } }; } };
    return stmt;
  } };
}
const post = (body) => new Request("https://x.test/api/grade-announce", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("announce: 9.5+ posts once with request-to-buy meta; below threshold stays silent", async () => {
  assert.equal(GRADE_ANNOUNCE_MIN, 9.5);
  assert.ok(shouldAnnounceGrade({ overall: 9.5 }) && !shouldAnnounceGrade({ overall: 9 }));
  const env = { DB: mockD1() };
  const hi = uidFor("base1-4", true, (g) => g.overall >= 9.5, "ann");
  const lo = uidFor("base1-4", true, (g) => g.overall < 9.5, "quiet");
  env.DB._db.prepare("INSERT INTO saves VALUES ('u1',?,1,0)")
    .run(saveOf([card(hi.uid, hi.grade), card(lo.uid, lo.grade, { name: "Pikachu", id: "base1-58" })]));
  const alice = { id: "u1", username: "alice" };

  let res = await gradeAnnounce(post({ uid: lo.uid }), env, deps, alice);
  let data = await res.json();
  assert.equal(data.announced, false);
  assert.equal(data.reason, "below-threshold");
  assert.equal(env.DB._db.prepare("SELECT COUNT(*) n FROM chat").get().n, 0);

  res = await gradeAnnounce(post({ uid: hi.uid }), env, deps, alice);
  data = await res.json();
  assert.equal(data.announced, true);
  const row = env.DB._db.prepare("SELECT * FROM chat").get();
  assert.equal(row.kind, "grade");
  const slabbed = Math.round(100 * gradeMultiplier(hi.grade.overall) * 100) / 100;
  assert.equal(row.text, `♛ alice graded a ${hi.grade.pristine ? "PRISTINE " : ""}${hi.grade.overall} — Charizard (Base Set) · $${slabbed.toFixed(2)} slabbed`);
  const meta = JSON.parse(row.meta);
  assert.equal(meta.uid, hi.uid);
  assert.equal(meta.cardId, "base1-4");
  assert.equal(meta.price, slabbed); // slabbed value seeds the offer band
  assert.equal(meta.grade, hi.grade.overall);

  // reveal again / reload: deduped, no second post
  res = await gradeAnnounce(post({ uid: hi.uid }), env, deps, alice);
  data = await res.json();
  assert.equal(data.announced, false);
  assert.equal(data.reason, "already-announced");
  assert.equal(env.DB._db.prepare("SELECT COUNT(*) n FROM chat").get().n, 1);

  // guest + not-held + ungraded
  assert.equal((await gradeAnnounce(post({ uid: hi.uid }), env, deps, null)).status, 401);
  assert.equal((await gradeAnnounce(post({ uid: "nope1" }), env, deps, alice)).status, 404);
});

test("announce: forged 10 claim with a low seeded grade does not post", async () => {
  const env = { DB: mockD1() };
  const low = uidFor("base1-4", true, (g) => g.overall < 9.5, "forge");
  const forged = card(low.uid, { overall: 10, pristine: true,
    sub: { centering: 10, corners: 10, edges: 10, surface: 10 }, cert: "FAKE" });
  env.DB._db.prepare("INSERT INTO saves VALUES ('u1',?,1,0)").run(saveOf([forged]));
  const res = await gradeAnnounce(post({ uid: low.uid }), env, deps, { id: "u1", username: "alice" });
  const data = await res.json();
  assert.equal(data.announced, false);
  assert.equal(data.grade, low.grade.overall);
  assert.equal(env.DB._db.prepare("SELECT COUNT(*) n FROM chat").get().n, 0);
});

test("top-slabs endpoint: derives from saves, excludes bots, caches 60s", async () => {
  _resetSlabsCache();
  const env = { DB: mockD1() };
  const hi = uidFor("base1-4", true, (g) => g.overall >= 9.5, "board");
  env.DB._db.prepare("INSERT INTO users VALUES ('u1','alice',0),('bot1','BargainBee',0)").run();
  env.DB._db.prepare("INSERT INTO saves VALUES ('u1',?,1,0)").run(saveOf([card(hi.uid, hi.grade)]));
  env.DB._db.prepare("INSERT INTO saves VALUES ('bot1',?,1,0)").run(saveOf([card(hi.uid, hi.grade, { price: 9999 })]));
  const d = { ...deps, excludeIds: async () => new Set(["bot1"]) };
  const get = () => topSlabs(new Request("https://x.test/api/top-slabs"), env, d);
  let data = await (await get()).json();
  assert.equal(data.entries.length, 1);
  assert.equal(data.entries[0].username, "alice");
  // new slab inside the cache window: still the cached board
  env.DB._db.prepare("INSERT INTO users VALUES ('u2','bob',0)").run();
  env.DB._db.prepare("INSERT INTO saves VALUES ('u2',?,1,0)").run(saveOf([card(hi.uid, hi.grade, { price: 500 })]));
  data = await (await get()).json();
  assert.equal(data.entries.length, 1);
  _resetSlabsCache();
  data = await (await get()).json();
  assert.equal(data.entries.length, 2);
  assert.equal(data.entries[0].username, "bob");
  _resetSlabsCache();
});

test("wiring: section, fetch with leaderboard, chat slab tag, request-to-buy, analytics", () => {
  const index = read("index.html"), app = read("app.js"), cloud = read("cloud.js"),
    worker = read("worker/index.js"), market = read("worker/market.js");
  assert.match(index, /♛ Top Simulated Grades/);
  assert.match(index, /id="top-slabs"/);
  // fetched alongside the leaderboard, no separate polling loop
  assert.match(app, /fetch\(`\/api\/top-slabs\?top=24`/);
  assert.match(app, /fetchTopSlabs\(\), \/\/ same cadence as the board/);
  assert.doesNotMatch(app, /setInterval\([^)]*fetchTopSlabs/);
  assert.match(app, /data-top-slab/);
  assert.match(app, /openTopSlabReport/);
  assert.match(app, /No slabs yet — be the first/);
  // reveal announces 9.5+ after the save upload; analytics event fires
  assert.match(app, /shouldAnnounceGrade\(cardGrade\(c\)\)/);
  assert.match(app, /\/api\/grade-announce/);
  assert.match(app, /trackEvent\("grading_reveal"\)/);
  assert.deepEqual(normalizeEvent({ type: "grading_reveal" }), { type: "grading_reveal", key: "" });
  // chat renders slab announcements + request-to-buy on both kinds
  assert.match(cloud, /♛ SLAB/);
  assert.match(worker, /requestable: \(r\.kind === "hit" \|\| r\.kind === "grade"\)/);
  assert.match(worker, /\/api\/top-slabs/);
  assert.match(worker, /\/api\/grade-announce/);
  assert.match(market, /msg\.kind !== "hit" && msg\.kind !== "grade"/);
});
