import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { GRADE_FEE, GRADE_WAIT_MS, gradeForCopy, gradeNotes, gradeMultiplier,
  gradedValue, cleanGrade, verifiedGrade, isVintageSerie } from "../shared/grading.js";
import { cleanMarketCard } from "../shared/market.js";
import { marketApi } from "../worker/market.js";
import { slabBuyRatio } from "../worker/market-bots.js";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("deterministic per copy; subgrades 6-10 in 0.5 steps; cap = lowest + 1", () => {
  const a = gradeForCopy("pkabc:3", "sv03.5-202", false);
  assert.deepEqual(a, gradeForCopy("pkabc:3", "sv03.5-202", false));
  assert.notDeepEqual(a.sub, gradeForCopy("pkxyz:3", "sv03.5-202", false).sub);
  for (let i = 0; i < 2000; i++) {
    const g = gradeForCopy("uid" + i, "base1-4", i % 2 === 0);
    for (const v of Object.values(g.sub)) {
      assert.ok(v >= 6 && v <= 10 && Number.isInteger(v * 2), "subgrade " + v);
    }
    assert.ok(g.overall <= Math.min(...Object.values(g.sub)) + 1 + 0.25, "cap holds");
    assert.equal(g.pristine, Object.values(g.sub).every((v) => v === 10));
    if (g.pristine) assert.equal(g.overall, 10);
  }
});

test("distribution sim: 10k modern + 10k vintage, EV table", () => {
  const sim = (vintage) => {
    const dist = {}; let pristine = 0, mult = 0;
    for (let i = 0; i < 10000; i++) {
      const g = gradeForCopy("sim" + i, "sv03.5-202", vintage);
      dist[g.overall] = (dist[g.overall] || 0) + 1;
      if (g.pristine) pristine++;
      mult += gradeMultiplier(g.overall);
    }
    return { dist, pristine: pristine / 100, eMult: mult / 10000 };
  };
  const modern = sim(false), vintage = sim(true);
  const pct = (d, g) => (d.dist[g] || 0) / 100;
  console.log("modern ", Object.entries(modern.dist).sort((a, b) => b[0] - a[0])
    .map(([g, n]) => g + ":" + (n / 100).toFixed(1) + "%").join(" "),
    "pristine", modern.pristine.toFixed(2) + "%", "E[mult]", modern.eMult.toFixed(3),
    "breakeven raw $", Math.round(GRADE_FEE / (modern.eMult - 1)));
  console.log("vintage", Object.entries(vintage.dist).sort((a, b) => b[0] - a[0])
    .map(([g, n]) => g + ":" + (n / 100).toFixed(1) + "%").join(" "),
    "pristine", vintage.pristine.toFixed(2) + "%", "E[mult]", vintage.eMult.toFixed(3),
    "breakeven raw $", Math.round(GRADE_FEE / (vintage.eMult - 1)));
  assert.ok(pct(modern, 10) >= 3.5 && pct(modern, 10) <= 8, "modern 10 rate " + pct(modern, 10));
  assert.ok(modern.pristine >= 0.3 && modern.pristine <= 1.8, "pristine " + modern.pristine);
  assert.ok(pct(vintage, 10) < pct(modern, 10), "vintage harsher");
  assert.ok(vintage.eMult < modern.eMult);
  // tuned multipliers: E[mult] ~1.47 modern / ~1.38 vintage,
  // breakeven raw ~$106 / ~$131 at the $50 fee (collector-value EV;
  // premium cashes out only player-to-player in the Free Market)
  assert.ok(modern.eMult > 1.40 && modern.eMult < 1.55, "modern E[mult] " + modern.eMult);
  assert.ok(vintage.eMult > 1.32 && vintage.eMult < 1.45, "vintage E[mult] " + vintage.eMult);
  assert.ok(40 * (modern.eMult - 1) - GRADE_FEE < 0);
  assert.ok(100 * (modern.eMult - 1) - GRADE_FEE < 0);
  assert.ok(150 * (modern.eMult - 1) - GRADE_FEE > 0);
});

test("multipliers + graded value", () => {
  assert.equal(gradeMultiplier(10), 2.5);
  assert.equal(gradeMultiplier(9.5), 1.8);
  assert.equal(gradeMultiplier(9), 1.45);
  assert.equal(gradeMultiplier(8.5), 1.2);
  assert.equal(gradeMultiplier(8), 1.08);
  assert.equal(gradeMultiplier(7.5), 1.02);
  assert.equal(gradeMultiplier(7), 1);
  assert.equal(gradeMultiplier(6.5), 0.9);
  assert.equal(gradedValue(71.73, 9.5), 129.11);
  assert.equal(GRADE_FEE, 50);
  assert.equal(GRADE_WAIT_MS, 15000);
});

test("notes: TAG-style, deterministic, 10s clean", () => {
  const g = gradeForCopy("pkabc:3", "sv03.5-202", false);
  const n = gradeNotes("pkabc:3", "sv03.5-202", g);
  assert.deepEqual(n, gradeNotes("pkabc:3", "sv03.5-202", g));
  for (const k of ["centering", "corners", "edges", "surface"]) assert.ok(n[k].length > 8);
  const perfect = { overall: 10, sub: { centering: 10, corners: 10, edges: 10, surface: 10 } };
  const pn = gradeNotes("x", "y", perfect);
  assert.match(pn.centering, /50\/50/);
  assert.match(pn.corners, /no flaws/);
  assert.match(pn.surface, /no flaws/);
});

test("verifiedGrade recomputes — forged overall can't inflate", () => {
  const real = gradeForCopy("uid1", "base1-4", true);
  const forged = { uid: "uid1", id: "base1-4", setId: "base1",
    grade: { overall: 10, sub: { centering: 10, corners: 10, edges: 10, surface: 10 } } };
  assert.deepEqual(verifiedGrade(forged, true), real);
  assert.equal(verifiedGrade({ uid: "u", id: "x" }, false), null);
  assert.equal(cleanGrade({ overall: 11, sub: {} }), null);
  assert.equal(cleanGrade(real).overall, real.overall);
  assert.ok(isVintageSerie("base") && isVintageSerie("ecard") && !isVintageSerie("sv"));
});

test("market card snapshot carries the slab", () => {
  const g = gradeForCopy("uid1", "base1-4", true);
  const c = cleanMarketCard({ uid: "uid1", id: "base1-4", name: "Charizard",
    setId: "base1", price: 100, grade: g });
  assert.equal(c.grade.overall, g.overall);
  assert.equal(cleanMarketCard({ uid: "u", id: "x-1", name: "X", setId: "x" }).grade, null);
});

test("bots pay slab premium for 9.5/10, caps unchanged", () => {
  const def = { buyRatio: 0.9 };
  const listing = (overall) => ({ card: JSON.stringify(overall ? { grade: { overall } } : {}) });
  assert.equal(slabBuyRatio(def, listing(null)), 0.9);
  assert.equal(slabBuyRatio(def, listing(9)), 0.93);
  assert.equal(slabBuyRatio(def, listing(9.5)), 0.97);
  assert.equal(slabBuyRatio(def, listing(10)), 1.02);
});

/* Graded listing end-to-end: server value = raw × multiplier (deps
   cardValue mirrors worker marketCardValue), grade visible to buyers,
   card in grading queue can't list. */
function mockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE saves (user_id TEXT PRIMARY KEY, data TEXT NOT NULL,
    version INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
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
test("graded listing: band on slabbed value, slab shown, queue blocked", async () => {
  const env = { DB: mockD1() };
  const clock = Date.parse("2026-12-23T12:00:00Z");
  const deps = {
    json: (o, status = 200) => new Response(JSON.stringify(o), { status }),
    err: (msg, status = 400) => new Response(JSON.stringify({ error: msg }), { status }),
    now: () => clock, limited: async () => false,
    randomToken: (n = 32) => [...crypto.getRandomValues(new Uint8Array(n))]
      .map((b) => b.toString(16).padStart(2, "0")).join(""),
    cleanText: (s, max) => String(s ?? "").trim().slice(0, max),
    readJSON: async (req) => { try { return await req.clone().json(); } catch { return null; } },
    currentUser: async () => ({ id: "u1", username: "alice" }),
    isTestUnlimited: () => false,
    cardValue: (c) => { // mirrors worker marketCardValue (graded, player-to-player)
      const raw = c.price > 0 ? c.price : 2.5;
      const g = verifiedGrade(c, isVintageSerie(c.setId === "base1" ? "base" : "sv"));
      return g ? Math.round(raw * gradeMultiplier(g.overall) * 100) / 100 : raw;
    },
    sets: [{ id: "base1", name: "Base Set", serie: "base", subs: [] }],
    fetchCardDetail: async () => null,
  };
  const g = gradeForCopy("slab1", "base1-4", true);
  const slabValue = Math.round(100 * gradeMultiplier(g.overall) * 100) / 100;
  const card = { uid: "slab1", id: "base1-4", setId: "base1", name: "Charizard",
    localId: "4", rarity: "Rare Holo", price: 100, finish: "holo",
    firstEdition: false, ts: 1, grade: { ...g, gradedAt: clock } };
  const queued = { ...card, uid: "q1", grade: undefined };
  const adv = { balance: 0, totalSpent: 50, totalSold: 0, cards: [card, queued],
    gradingQueue: [{ uid: "q1", submittedAt: clock, readyAt: clock + GRADE_WAIT_MS }] };
  const snap = { v: 1, keys: { "ppo-adventure-v1": JSON.stringify(adv) } };
  env.DB._db.prepare("INSERT INTO saves VALUES (?,?,1,?)").run("u1", JSON.stringify(snap), clock);
  const call = async (method, path, body) => {
    const req = new Request("https://x.test" + path, { method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined });
    const res = await marketApi(req, env, deps);
    return { status: res.status, data: await res.json() };
  };
  // queued card can't list
  let r = await call("POST", "/api/market/listings", { uid: "q1", kind: "sale", price: 100 });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Grading/);
  // slab lists at slabbed value; raw-price band would reject 2.4x raw
  r = await call("POST", "/api/market/listings",
    { uid: "slab1", kind: "sale", price: Math.round(slabValue * 1.1 * 100) / 100 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.listing.value, slabValue);
  assert.equal(r.data.listing.card.grade.overall, g.overall);
});

test("calendar Day 2 voucher + queue/slab UI wiring", () => {
  const app = read("app.js"), worker = read("worker/index.js"),
    index = read("index.html"), market = read("market.js");
  assert.match(app, /day: 2, label: "\$100 \+ free grading"[^}]*voucher: 1/);
  assert.match(worker, /day: 2, label: "\$100 \+ free grading"[^}]*voucher: 1/);
  assert.match(worker, /adv\.gradeVouchers = .*reward\.voucher/);
  assert.match(app, /adventure\.gradeVouchers = gradeVouchers\(\) \+ r\.voucher/);
  assert.match(app, /gradingQueue = \[\.\.\.gradingQueue\(\),\s*\{ uid, submittedAt: Date\.now\(\), readyAt: Date\.now\(\) \+ G\.GRADE_WAIT_MS/);
  assert.match(app, /scan-laser/); assert.match(app, /scan-mag/);
  assert.match(app, /PSA-STYLE<br>SIMULATED/); assert.match(app, /SIMULATED • NOT PSA CERTIFIED/); assert.doesNotMatch(app, /Beckett/i);
  assert.match(app, /renderGlassCase/); assert.match(index, /id="glass-case"/);
  assert.match(index, /shared\/grading\.js\?v=20261223-gradescan15/);
  assert.match(app, /Grade it\?/);
  assert.match(market, /fmSlabBadge/);
  // king pays the fee like everyone: no kingTest bypass in submitGrading
  const submit = app.slice(app.indexOf("async function submitGrading"),
    app.indexOf("/* Attach the deterministic grade"));
  assert.doesNotMatch(submit, /kingTest/);
  assert.match(submit, /adventure\.balance < G\.GRADE_FEE/);
});

test("economy split: leaderboard + shop raw, market graded", () => {
  const app = read("app.js"), worker = read("worker/index.js");
  // Worker: lbCardValue returns raw (no multiplier); marketCardValue applies it
  const lb = worker.slice(worker.indexOf("function lbCardValue"),
    worker.indexOf("function marketCardValue"));
  assert.doesNotMatch(lb, /gradeMultiplier/);
  assert.match(worker, /function marketCardValue\(c\) \{[\s\S]*?gradeMultiplier\(g\.overall\)/);
  assert.match(worker, /cardValue: marketCardValue/);
  assert.match(worker, /heldMarket: cards\.reduce\(\(a, c\) => a \+ lbCardValue\(c\), 0\)/);
  // Client: net worth / collection / sell-all on raw; graded is display-only
  assert.match(app, /function adventureCollectionValue\(\)[^{]*\{[^\n]*\n\s*const values = adventure\.cards\.map\(rawCardValue\)/);
  assert.match(app, /function adventureSellAllValue\(\)[^{]*\{[^\n]*\n\s*const values = adventure\.cards\.map\(rawCardValue\)/);
  assert.match(app, /function adventureGradedCollectionValue\(\)[^{]*\{[^\n]*\n\s*const values = adventure\.cards\.map\(cardSell\)/);
  assert.match(app, /function sellPayout\(c\) \{ return payoutOf\(rawCardValue\(c\)\); \}/);
  assert.doesNotMatch(app, /payoutOf\(cardSell/);
  // rules copy states the split
  assert.match(app, /Slabs count at raw value on the leaderboard — grade premium is for collectors\/market\./);
});

test("grading discoverability: Adventure entry, hub modal, More + binder doors; summary stays $50+", () => {
  const app = read("app.js"), index = read("index.html"), css = read("mystic.css");
  // Adventure entry card near the collection, explaining fee/voucher/scan
  assert.match(index, /id="grading-entry"/);
  assert.match(index, /♛ PSA-style Simulated Grading/);
  assert.match(index, /\$50 per card/);
  assert.match(index, /free voucher from login-calendar Day 2/);
  assert.match(index, /id="grading-entry-btn"/);
  assert.match(index, /id="grading-entry-sub"/);
  // entry sits before the Adventure collection panel
  assert.ok(index.indexOf('id="grading-entry"') < index.indexOf("Adventure collection"));
  // other doors: More menu, binder note, pack-summary link
  assert.match(index, /id="more-grading">♛ Grading/);
  assert.match(index, /id="binder-grading-btn"/);
  assert.match(app, /id="summary-grading"/);
  for (const id of ["more-grading", "grading-entry-btn", "binder-grading-btn"])
    assert.match(app, new RegExp(`\\$\\("#${id}"\\)[\\s\\S]{0,120}openGradingHub\\(\\)`), id);
  // summary grade buttons stay $50+ pulls only (Michael: "I like the $50")
  assert.match(app, /cardValue\(p\.price, p\.card\.rarity, set\.serie\) >= 50/);
  assert.doesNotMatch(app, /cardValue\(p\.price, p\.card\.rarity, set\.serie\) >= 10/);
  // hub: candidates are ungraded + not scanning, best raw value first
  assert.match(app, /function gradingCandidates\(limit = 12\)/);
  assert.match(app, /filter\(\(c\) => !cardGrade\(c\) && !isGrading\(c\)\)/);
  assert.match(app, /sort\(\(x, y\) => rawCardValue\(y\) - rawCardValue\(x\)\)/);
  assert.match(app, /function openGradingHub\(\)/);
  assert.match(app, /Your best ungraded Adventure cards/);
  assert.match(app, /id="gh-glass-case"/);
  assert.match(app, /switchView\("binder"\)/);
  // hub grade buttons reuse the one submit flow; queue + voucher status shown
  assert.match(app, /closeGradingHub\(\); submitGrading\(el\.dataset\.grade\)/);
  assert.match(app, /free voucher/);
  assert.match(app, /Scanning…/);
  // entry status refreshes with Adventure + collection changes
  assert.match(app, /renderGradingEntry\(\);\s*\n\s*renderAdventureCollection\(\)/);
  assert.match(app, /renderGlassCase\(\); renderGradingEntry\(\)/);
  // styles + cache-bust for the changed assets
  assert.match(css, /\.grading-entry\{/);
  assert.match(css, /\.gh-row\{/);
  assert.match(index, /app\.js\?v=20270102-crown1/);
  assert.match(index, /shared\/grading\.js\?v=20261223-gradescan15/);
  // 15s scan everywhere (Michael: 90s was long enough to exit out)
  assert.match(index, /~15-second scan/);
  assert.match(app, /Simulated scan takes ~15 seconds/);
  assert.match(app, /~15-second scan/);
  assert.doesNotMatch(index, /90-second scan/);
  assert.doesNotMatch(app, /90-second scan|90 seconds/);
  assert.match(index, /mystic\.css\?v=20261223-coffee1/);
});
