import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { SIGNUP_BONUS, applySignupBonus, defaultBonusSave, saveHasBonus } from "../shared/bonus.js";
import { registerBonus, prepareUploadBonus, grantBonusOnLoad, markBonusApplied } from "../worker/bonus.js";
import { leaderboardEarnings } from "../shared/valuation.js";
import { normalizeEvent } from "../shared/analytics.js";

/* ---------- pure save logic ---------- */
const saveWith = (adv) => JSON.stringify({ v: 1, keys: { "ppo-adventure-v1": JSON.stringify(adv) }, at: 1 });
const advOf = (data) => JSON.parse(JSON.parse(data).keys["ppo-adventure-v1"]);

test("applySignupBonus: +$500 once, flag stamped, other keys kept", () => {
  const data = JSON.stringify({ v: 1, keys: {
    "ppo-adventure-v1": JSON.stringify({ balance: 37.5, cards: [{ id: "x" }] }),
    "ppo-sound-v1": "on" }, at: 1 });
  const r = applySignupBonus(data);
  assert.equal(r.status, "applied");
  assert.equal(advOf(r.data).balance, 537.5);
  assert.equal(advOf(r.data).signupBonus500, true);
  assert.equal(advOf(r.data).cards.length, 1);
  assert.equal(JSON.parse(r.data).keys["ppo-sound-v1"], "on");
  // second application is a no-op
  const again = applySignupBonus(r.data);
  assert.equal(again.status, "already");
  assert.equal(advOf(again.data).balance, 537.5);
  assert.equal(saveHasBonus(r.data), true);
  assert.equal(saveHasBonus(data), false);
});
test("applySignupBonus: no Adventure key gets a fresh state; corrupt save rejected", () => {
  const r = applySignupBonus(JSON.stringify({ v: 1, keys: { "ppo-sound-v1": "on" } }));
  assert.equal(r.status, "applied");
  assert.equal(advOf(r.data).balance, SIGNUP_BONUS);
  assert.equal(applySignupBonus("not json"), null);
  assert.equal(applySignupBonus(saveWith(null).replace("null", "{broken")), null);
  const d = advOf(defaultBonusSave());
  assert.equal(d.balance, 500); assert.equal(d.signupBonus500, true);
  assert.deepEqual(d.cards, []);
});

/* ---------- worker grant with mock D1 ---------- */
function mockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE saves (user_id TEXT PRIMARY KEY, data TEXT NOT NULL,
             version INTEGER NOT NULL, updated_at INTEGER NOT NULL);`);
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
const deps = { now: () => 1798050000000, recordSnapshot: async () => {} };
const store = (env, userId, data, version = 1) =>
  env.DB._db.prepare("INSERT INTO saves VALUES (?,?,?,?)").run(userId, data, version, 1);
const storedAdv = (env, userId) =>
  advOf(env.DB._db.prepare("SELECT data FROM saves WHERE user_id=?").get(userId).data);

test("new signup: fresh account save carries $500; bring-progress adds on top", async () => {
  const env = { DB: mockD1() };
  const fresh = await registerBonus(env, "u1", null, deps.now());
  assert.equal(fresh.granted, true);
  assert.equal(advOf(fresh.data).balance, 500);
  store(env, "u1", fresh.data);
  await markBonusApplied(env, "u1", deps.now());
  // relogin load: no second grant
  const again = await grantBonusOnLoad(env, "u1", deps);
  assert.equal(again.granted, false);
  assert.equal(storedAdv(env, "u1").balance, 500);

  const env2 = { DB: mockD1() };
  const brought = await registerBonus(env2, "u2", saveWith({ balance: 120, cards: [] }), deps.now());
  assert.equal(brought.granted, true);
  assert.equal(advOf(brought.data).balance, 620);
});
test("existing account: one-time grant on load, never twice (relogin + re-sync)", async () => {
  const env = { DB: mockD1() };
  store(env, "old", saveWith({ balance: 80, cards: [], packsOpened: 3 }), 7);
  const g1 = await grantBonusOnLoad(env, "old", deps);
  assert.equal(g1.granted, true);
  assert.equal(g1.save.version, 8);
  assert.equal(storedAdv(env, "old").balance, 580);
  const g2 = await grantBonusOnLoad(env, "old", deps); // relogin
  assert.equal(g2.granted, false);
  assert.equal(g2.save.version, 8);
  // re-sync upload of the granted save: no second $500
  const up = await prepareUploadBonus(env, "old", g1.save.data, deps.now());
  assert.equal(up.granted, false);
  assert.equal(advOf(up.data).balance, 580);
  // edited save with flag deleted still cannot re-claim (D1 row rules)
  const edited = saveWith({ balance: 580, cards: [] });
  const up2 = await prepareUploadBonus(env, "old", edited, deps.now());
  assert.equal(up2.granted, false);
  assert.equal(advOf(up2.data).balance, 580);
});
test("existing account with no stored save: default save materializes with $500", async () => {
  const env = { DB: mockD1() };
  const g = await grantBonusOnLoad(env, "nosave", deps);
  assert.equal(g.granted, true);
  assert.equal(g.save.version, 1);
  assert.equal(storedAdv(env, "nosave").balance, 500);
  const g2 = await grantBonusOnLoad(env, "nosave", deps);
  assert.equal(g2.granted, false);
});
test("pending claim folds into first upload; conflict-safe (mark after write)", async () => {
  const env = { DB: mockD1() };
  // claim created but save store failed at register: pending
  const prep = await registerBonus(env, "u3", "{broken save", deps.now());
  assert.equal(prep.granted, false);
  assert.equal(prep.pending, true);
  const up = await prepareUploadBonus(env, "u3", saveWith({ balance: 10, cards: [] }), deps.now());
  assert.equal(up.granted, true);
  assert.equal(advOf(up.data).balance, 510);
  await markBonusApplied(env, "u3", deps.now());
  const up2 = await prepareUploadBonus(env, "u3", up.data, deps.now());
  assert.equal(up2.granted, false);
  assert.equal(advOf(up2.data).balance, 510);
});

/* ---------- leaderboard identity with the bonus ---------- */
test("bonus balance passes plausibility caps once playing; unplayed stays unranked", () => {
  // fresh signup, no spin/pack yet: guard keeps $500-only accounts off the board
  assert.equal(leaderboardEarnings({ balance: 500 }).earnings, 0);
  // after opening a $80 pack (balance 420 + held cards): identity exact
  const r = leaderboardEarnings({ balance: 420, totalSpent: 80, totalSold: 0,
    packsOpened: 1, spins: 1, heldCount: 10, heldMarket: 65, accountAgeDays: 1 });
  assert.equal(r.capped, false);
  assert.equal(r.earnings, 485); // balance + held market, bonus included
  // existing player + $500 on top of a real run: still uncapped
  const old = leaderboardEarnings({ balance: 1250, totalSpent: 900, totalSold: 400,
    packsOpened: 40, spins: 20, heldCount: 60, heldMarket: 700, accountAgeDays: 30 });
  assert.equal(old.capped, false);
  assert.equal(old.earnings, 1950);
});

/* ---------- wiring / copy ---------- */
test("analytics accepts bonus_grant; UI copy + toast wired", () => {
  assert.deepEqual(normalizeEvent({ type: "bonus_grant" }), { type: "bonus_grant", key: "" });
  const cloud = readFileSync(new URL("../cloud.js", import.meta.url), "utf8");
  assert.match(cloud, /signup bonus added/);
  assert.match(cloud, /new accounts get .500 Adventure cash free to start/);
  assert.match(cloud, /bonus_grant/);
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /get .500 Adventure cash to start/);
  const worker = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.match(worker, /grantBonusOnLoad/);
  assert.match(worker, /prepareUploadBonus/);
  assert.match(worker, /registerBonus/);
});
