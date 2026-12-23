import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isTestUnlimited } from "../shared/progress.js";
import { marketApi, createListingFor, readAdv } from "../worker/market.js";
import { MARKET_BOT_DEFS, seedMarketBots, runMarketBots, botMayPay,
  excludeMarketBots, marketBotIds, BOT_HUMAN_TRADE_CAP, BOT_HUMAN_DAY_CAP }
  from "../worker/market-bots.js";

function mockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pass_hash TEXT NOT NULL, salt TEXT NOT NULL, iters INTEGER NOT NULL, email TEXT,
      created_at INTEGER NOT NULL);
    CREATE TABLE saves (user_id TEXT PRIMARY KEY, data TEXT NOT NULL,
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
const SETS = ["base1", "base2", "base3", "base4", "sv03.5", "sv08.5", "sv08", "sv04.5",
  "sv06", "swsh12.5", "swsh11", "swsh7"].map((id) => ({ id, name: id, serie: "x", subs: [] }));
function harness() {
  const env = { DB: mockD1() };
  let clock = Date.parse("2026-12-23T12:00:00Z");
  const deps = {
    json: (o, status = 200) => new Response(JSON.stringify(o), { status }),
    err: (msg, status = 400) => new Response(JSON.stringify({ error: msg }), { status }),
    now: () => clock,
    limited: async () => false,
    randomToken: (n = 32) => [...crypto.getRandomValues(new Uint8Array(n))]
      .map((b) => b.toString(16).padStart(2, "0")).join(""),
    cleanText: (s, max) => String(s ?? "").trim().slice(0, max),
    readJSON: async (req) => { try { return await req.clone().json(); } catch { return null; } },
    currentUser: async () => null,
    isTestUnlimited: (u) => isTestUnlimited(u, clock),
    cardValue: (c) => (c.price != null && c.price > 0 ? c.price : 2.5),
    sets: SETS,
    fetchSetCards: async (setId) => Array.from({ length: 20 }, (_, i) => ({
      id: `${setId}-${i + 1}`, name: `Card ${i + 1}`, localId: String(i + 1),
      image: `https://assets.tcgdex.net/en/x/${setId}/${i + 1}` })),
    fetchCardDetail: async (id) => {
      const n = Number(id.split("-").pop()) || 1;
      const setId = id.slice(0, id.length - String(n).length - 1);
      return { id, name: `Card ${n}`, rarity: "Rare", localId: String(n),
        image: `https://assets.tcgdex.net/en/x/${setId}/${n}`,
        set: { id: setId, name: setId },
        variants_detailed: [{ pricing: { tcgplayer: {
          normal: { marketPrice: 5 + (n % 10) * 3, midPrice: 5 + (n % 10) * 3 } } } }] };
    },
  };
  const seedUser = (id, username, adv) => {
    env.DB._db.prepare("INSERT INTO users VALUES (?,?, 'x','x',1,NULL,?)").run(id, username, clock);
    const snap = { v: 1, keys: { "ppo-adventure-v1": JSON.stringify(
      { balance: 0, cards: [], totalSpent: 0, totalSold: 0, ...adv }) } };
    env.DB._db.prepare("INSERT INTO saves VALUES (?,?,1,?)").run(id, JSON.stringify(snap), clock);
  };
  const card = (uid, price) => ({ uid, id: "base1-4", setId: "base1", name: "Charizard",
    localId: "4", rarity: "Rare Holo", image: "https://assets.tcgdex.net/en/base/base1/4",
    price, finish: "holo", firstEdition: false, ts: 1 });
  return { env, deps, seedUser, card, advance: (ms) => { clock += ms; } };
}
const rngHalf = () => 0.5;

test("botMayPay: human caps, king/bot uncapped", () => {
  assert.equal(botMayPay({ amount: 26, counterpartyIsBot: false,
    counterpartyIsKing: false, spentToday: 0 }).ok, false);
  assert.equal(botMayPay({ amount: 25, counterpartyIsBot: false,
    counterpartyIsKing: false, spentToday: 50 }).ok, true);
  assert.equal(botMayPay({ amount: 25, counterpartyIsBot: false,
    counterpartyIsKing: false, spentToday: 51 }).ok, false);
  assert.equal(botMayPay({ amount: 500, counterpartyIsBot: true,
    counterpartyIsKing: false, spentToday: 999 }).ok, true);
  assert.equal(botMayPay({ amount: 500, counterpartyIsBot: false,
    counterpartyIsKing: true, spentToday: 999 }).ok, true);
  assert.equal(BOT_HUMAN_TRADE_CAP, 25);
  assert.equal(BOT_HUMAN_DAY_CAP, 75);
});

test("seed: 8 bots with balance + binder, idempotent, no hijack", async () => {
  const h = harness();
  h.seedUser("human1", "SteadySue", { balance: 10, cards: [] }); // name taken by a human
  const bots = await seedMarketBots(h.env, h.deps, { rng: rngHalf });
  assert.equal(bots.length, 7, "human-owned name skipped");
  for (const b of bots) {
    const adv = await readAdv(h.env, b.id);
    assert.ok(adv.balance >= 150, b.username + " balance " + adv.balance);
    assert.ok(adv.cards.length > 0, b.username + " binder seeded");
    assert.ok(adv.cards.every((c) => c.uid.startsWith("bot:")), "bot card uids");
  }
  const usersBefore = h.env.DB._db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
  const savesBefore = h.env.DB._db.prepare("SELECT COUNT(*) AS c FROM saves").get().c;
  await seedMarketBots(h.env, h.deps, { rng: rngHalf });
  await seedMarketBots(h.env, h.deps, { rng: rngHalf });
  assert.equal(h.env.DB._db.prepare("SELECT COUNT(*) AS c FROM users").get().c, usersBefore);
  assert.equal(h.env.DB._db.prepare("SELECT COUNT(*) AS c FROM saves").get().c, savesBefore);
  const ids = await marketBotIds(h.env);
  assert.equal(ids.size, 7);
  assert.ok(!ids.has("human1"));
  // leaderboard exclusion helper
  const rows = [{ id: "human1" }, { id: [...ids][0] }, { id: "u9" }];
  assert.deepEqual(excludeMarketBots(rows, ids).map((r) => r.id), ["human1", "u9"]);
});

test("tick: bots list cards, browse flags 🤖 sellers, throttle holds", async () => {
  const h = harness();
  const r = await runMarketBots(h.env, h.deps, { rng: rngHalf });
  assert.equal(r.ticked, true);
  const open = h.env.DB._db.prepare(
    "SELECT COUNT(*) AS c FROM market_listings WHERE status = 'open'").get().c;
  assert.ok(open > 0, "bots listed " + open + " cards: " + r.actions.join("; "));
  const req = new Request("https://x.test/api/market?kind=sale");
  const res = await marketApi(req, h.env, h.deps);
  const data = await res.json();
  assert.ok(data.listings.length > 0);
  assert.ok(data.listings.every((l) => l.sellerBot === true), "sellerBot flag on bot listings");
  assert.ok(MARKET_BOT_DEFS.some((d) => d.name === data.listings[0].seller));
  // throttled second tick, forced tick runs
  assert.equal((await runMarketBots(h.env, h.deps, { rng: rngHalf })).ticked, false);
  h.advance(5 * 60000);
  assert.equal((await runMarketBots(h.env, h.deps, { rng: rngHalf })).ticked, true);
});

/* Fill shelves past target so actor bots reach the buy step. */
async function fillShelves(h) {
  await seedMarketBots(h.env, h.deps, { rng: rngHalf });
  const ins = h.env.DB._db.prepare(
    `INSERT INTO market_listings (id, kind, seller_id, seller_name, card, card_id, set_id,
     price, value, status, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,'open',?,?)`);
  const t = h.deps.now();
  for (let i = 0; i < 34; i++) {
    ins.run("fill" + i, "sale", "mktbot1", "BargainBee",
      JSON.stringify(h.card("fill" + i, 100)), "base1-4", "base1", 140, 100, t, t + 86400000);
  }
}

test("tick buy: human deal under cap bought + ledgered; over-cap and day-cap refused", async () => {
  const h = harness();
  await fillShelves(h);
  h.seedUser("u1", "alice", { balance: 0, cards: [h.card("h1", 20), h.card("h2", 100), h.card("h3", 20)] });
  const alice = { id: "u1", username: "alice" };
  // $18 on $20 value: inside per-trade cap, a deal for most personas
  let r = await createListingFor(h.env, h.deps, alice, { uid: "h1", kind: "sale", price: 18 });
  assert.equal(r.status, 200);
  const dealId = r.data.listing.id;
  // $50 on $100 value: great deal but over the $25 bot->human cap
  r = await createListingFor(h.env, h.deps, alice, { uid: "h2", kind: "sale", price: 50 });
  const bigId = r.data.listing.id;
  const tick = await runMarketBots(h.env, h.deps, { rng: rngHalf, force: true });
  const status = (id) => h.env.DB._db.prepare(
    "SELECT status FROM market_listings WHERE id = ?").get(id).status;
  assert.equal(status(dealId), "sold", "bot bought human deal: " + tick.actions.join("; "));
  assert.equal(status(bigId), "open", "over-cap human listing not bought");
  const spend = h.env.DB._db.prepare("SELECT total FROM market_bot_spend").get();
  assert.ok(spend && spend.total >= 18 && spend.total <= BOT_HUMAN_DAY_CAP,
    "ledger " + JSON.stringify(spend));
  assert.equal((await readAdv(h.env, "u1")).balance, 17.1, "alice paid 95% of $18");

  // day cap: ledger near full -> another $18 human deal stays open
  h.env.DB._db.prepare("UPDATE market_bot_spend SET total = 70").run();
  r = await createListingFor(h.env, h.deps, alice, { uid: "h3", kind: "sale", price: 18 });
  const deal2 = r.data.listing.id;
  await runMarketBots(h.env, h.deps, { rng: rngHalf, force: true });
  assert.equal(status(deal2), "open", "day cap blocks further bot->human spend");
});

test("tick buy: king listing bought uncapped (off-board test account)", async () => {
  const h = harness();
  await fillShelves(h);
  h.env.DB._db.prepare("INSERT INTO market_bot_spend (day, total) VALUES ('2026-12-23', 75)").run();
  h.seedUser("u4", "king", { balance: 0, cards: [h.card("k1", 100)] });
  const r = await createListingFor(h.env, h.deps, { id: "u4", username: "king" },
    { uid: "k1", kind: "sale", price: 90 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const tick = await runMarketBots(h.env, h.deps, { rng: rngHalf, force: true });
  const row = h.env.DB._db.prepare("SELECT status FROM market_listings WHERE id = ?")
    .get(r.data.listing.id);
  assert.equal(row.status, "sold", "bot bought king's $90 listing: " + tick.actions.join("; "));
  assert.equal((await readAdv(h.env, "u4")).balance, 85.5);
  const spend = h.env.DB._db.prepare("SELECT total FROM market_bot_spend").get();
  assert.equal(spend.total, 75, "king spend not ledgered against human cap");
});

test("wiring: cron + browse tick + leaderboard exclusion + reserved names", () => {
  const idx = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.match(idx, /runMarketBots\(env, marketDeps\)/);
  assert.match(idx, /botTick: \(env, deps\) => runMarketBots\(env, deps, \{ budget: 18 \}\)/);
  assert.match(idx, /excludeMarketBots\(rows, mktBotIds\)/);
  assert.match(idx, /MARKET_BOT_NAMES\.some/);
  const client = readFileSync(new URL("../market.js", import.meta.url), "utf8");
  assert.ok(!client.includes("fmKing"), "no king disabling in client");
  assert.ok(!client.includes("king test account can't trade"), "guide no longer blocks king");
  assert.ok(client.includes("🤖"), "bot badge in client");
  const schema = readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8");
  assert.match(schema, /CREATE TABLE IF NOT EXISTS market_bots/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS market_bot_spend/);
});

/* ---------- quality floor + offers (Dec 23) ---------- */
test("quality floor: bot binders/listings/wants hold no cheap cards", async () => {
  const { BOT_CARD_FLOOR, BOT_GOOD_FLOOR, botQualityOk } =
    await import("../worker/market-bots.js");
  assert.equal(BOT_CARD_FLOOR, 8);
  assert.equal(BOT_GOOD_FLOOR, 15);
  assert.equal(botQualityOk(7.99, () => 0), false, "under $8 never");
  assert.equal(botQualityOk(15, () => 0.99), true, "$15+ always");
  assert.equal(botQualityOk(10, () => 0.99), false, "$8-15 only occasionally");
  assert.equal(botQualityOk(10, () => 0.01), true);
  const h = harness();
  const bots = await seedMarketBots(h.env, h.deps, { rng: rngHalf });
  for (const b of bots) {
    const adv = await readAdv(h.env, b.id);
    assert.ok(adv.cards.every((c) => c.price >= BOT_CARD_FLOOR),
      b.username + " binder has a cheap card: " + adv.cards.map((c) => c.price));
  }
  await runMarketBots(h.env, h.deps, { rng: rngHalf, force: true });
  const cheap = h.env.DB._db.prepare(
    `SELECT COUNT(*) AS c FROM market_listings l JOIN market_bots mb ON mb.user_id = l.seller_id
     WHERE l.status = 'open' AND l.value < 8`).get().c;
  assert.equal(cheap, 0, "no cheap bot listings");
  const cheapWants = h.env.DB._db.prepare(
    `SELECT COUNT(*) AS c FROM market_wants w JOIN market_bots mb ON mb.user_id = w.wanter_id
     WHERE w.status = 'open' AND w.value < 15`).get().c;
  assert.equal(cheapWants, 0, "bot wants target good cards only");
});

test("prune: legacy cheap bot listing + want are delisted/cancelled on tick", async () => {
  const h = harness();
  await seedMarketBots(h.env, h.deps, { rng: rngHalf });
  const t = h.deps.now();
  // a pre-floor $3 bot listing (card escrowed in the row) + $3 bot want
  h.env.DB._db.prepare(
    `INSERT INTO market_listings (id, kind, seller_id, seller_name, card, card_id, set_id,
     price, value, status, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,'open',?,?)`)
    .run("cheaplist1", "sale", "mktbot1", "BargainBee",
      JSON.stringify(h.card("cheap1", 3)), "base1-4", "base1", 3, 3, t, t + 86400000);
  const { createWantFor } = await import("../worker/market.js");
  // seed a cheap want row directly (createWantFor would price it $8 in harness)
  h.env.DB._db.prepare(
    `INSERT INTO market_wants (id, wanter_id, wanter_name, card, card_id, set_id,
     price, value, status, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?, 'open',?,?)`)
    .run("cheapwant1", "mktbot1", "BargainBee",
      JSON.stringify(h.card("cheapw", 3)), "base1-4", "base1", 3, 3, t, t + 86400000);
  await runMarketBots(h.env, h.deps, { rng: rngHalf, force: true });
  assert.equal(h.env.DB._db.prepare(
    "SELECT status FROM market_listings WHERE id = 'cheaplist1'").get().status, "cancelled");
  assert.equal(h.env.DB._db.prepare(
    "SELECT status FROM market_wants WHERE id = 'cheapwant1'").get().status, "cancelled");
  const adv = await readAdv(h.env, "mktbot1");
  assert.ok(adv.cards.some((c) => c.uid === "cheap1"), "pruned card returned to bot binder");
});

test("bot offers: accepts >= persona ratio, declines lowball, makes offers on good human listings", async () => {
  const h = harness();
  await fillShelves(h);
  h.seedUser("u1", "alice", { balance: 500, cards: [h.card("h1", 20)] });
  const { createOfferFor } = await import("../worker/market.js");
  // bot listing from fillShelves: ask $140 on $100 value (BargainBee, accept 92%)
  let r = await createOfferFor(h.env, h.deps, { id: "u1", username: "alice" },
    "fill0", { amount: 84 }); // 60% of ask: lowball
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const lowId = r.data.offer.id;
  r = await createOfferFor(h.env, h.deps, { id: "u1", username: "alice" },
    "fill1", { amount: 133 }); // 95% of ask: accept
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const goodId = r.data.offer.id;
  // human good listing priced above deal range: bots should offer, not buy
  r = await createListingFor(h.env, h.deps, { id: "u1", username: "alice" },
    { uid: "h1", kind: "sale", price: 24 });
  assert.equal(r.status, 200);
  const humanListing = r.data.listing.id;
  const tick = await runMarketBots(h.env, h.deps, { rng: rngHalf, force: true });
  const offerStatus = (id) => h.env.DB._db.prepare(
    "SELECT status FROM market_offers WHERE id = ?").get(id).status;
  assert.equal(offerStatus(lowId), "declined", tick.actions.join("; "));
  assert.equal(offerStatus(goodId), "accepted", tick.actions.join("; "));
  const alice = await readAdv(h.env, "u1");
  assert.ok(alice.cards.some((c) => c.uid === "fill1"), "accepted offer delivered the card");
  const botOffer = h.env.DB._db.prepare(
    `SELECT * FROM market_offers WHERE listing_id = ? AND buyer_id LIKE 'mktbot%'`)
    .get(humanListing);
  assert.ok(botOffer, "a bot offered on the human listing: " + tick.actions.join("; "));
  assert.ok(botOffer.amount <= BOT_HUMAN_TRADE_CAP, "bot offer inside human cap");
  assert.ok(botOffer.amount >= 12 && botOffer.amount < 24, "sane offer " + botOffer.amount);
  const spend = h.env.DB._db.prepare("SELECT total FROM market_bot_spend").get();
  assert.ok(spend && spend.total >= botOffer.amount && spend.total <= BOT_HUMAN_DAY_CAP,
    "bot offer ledgered against day cap");
});
