import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { marketProceeds, priceBand, validateMarketPrice, validateBid, minNextBid,
  filterListings, priceFromCardDetail, cleanMarketCard } from "../shared/market.js";
import { isTestUnlimited } from "../shared/progress.js";
import { marketApi, marketSweep } from "../worker/market.js";

/* ---------- pure rules ---------- */
test("5% tax burns, rounded up to the cent", () => {
  assert.deepEqual(marketProceeds(100), { price: 100, tax: 5, proceeds: 95 });
  assert.deepEqual(marketProceeds(0.1), { price: 0.1, tax: 0.01, proceeds: 0.09 });
});
test("price band is 50–250% of value", () => {
  assert.deepEqual(priceBand(40), { value: 40, min: 20, max: 100 });
  assert.ok(validateMarketPrice(19.99, 40).error);
  assert.ok(validateMarketPrice(100.01, 40).error);
  assert.equal(validateMarketPrice(20, 40).price, 20);
  assert.equal(validateMarketPrice(100, 40).price, 100);
  assert.ok(validateMarketPrice(10.005, 40).error);
});
test("bid steps and cap", () => {
  assert.equal(minNextBid(10, 40), 10.2);
  assert.equal(minNextBid(99.99, 40), 100);
  assert.equal(minNextBid(100, 40), null);
  assert.ok(validateBid(10.1, 10, 40).error);
  assert.ok(validateBid(101, 10, 40).error);
  assert.equal(validateBid(10.2, 10, 40).amount, 10.2);
});
test("browse filter/sort", () => {
  const rows = [
    { cardName: "Pikachu", setId: "base1", era: "base", price: 30, value: 10, createdAt: 2, expiresAt: 9 },
    { cardName: "Charizard", setId: "base1", era: "base", price: 90, value: 100, createdAt: 1, expiresAt: 5 },
    { cardName: "Pikachu V", setId: "swsh1", era: "swsh", price: 5, value: 5, createdAt: 3, expiresAt: 7 },
  ];
  assert.deepEqual(filterListings(rows, { q: "pika" }).map((r) => r.cardName), ["Pikachu V", "Pikachu"]);
  assert.deepEqual(filterListings(rows, { sort: "deal" }).map((r) => r.cardName),
    ["Charizard", "Pikachu V", "Pikachu"]);
  assert.equal(filterListings(rows, { era: "base" }).length, 2);
});
test("TCGdex detail pricing + card cleaning", () => {
  const detail = { variants_detailed: [{ pricing: {
    tcgplayer: { normal: { marketPrice: 300, midPrice: 50 } },
    cardmarket: { trend: 40 } } }] };
  assert.equal(priceFromCardDetail(detail), 50); // outlier capped to mid
  assert.equal(priceFromCardDetail({ pricing: { cardmarket: { trend: 10 } } }), 10.8);
  assert.equal(cleanMarketCard({ id: "x-1", name: "X", setId: "x", image: "https://evil.example/a.png" }).image, null);
  assert.equal(cleanMarketCard({ name: "no id" }), null);
});

/* ---------- end-to-end with mock D1 (node:sqlite) ---------- */
function mockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE saves (user_id TEXT PRIMARY KEY, data TEXT NOT NULL,
    version INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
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
const SETS = [{ id: "base1", name: "Base Set", serie: "base", subs: [] },
  { id: "sv03.5", name: "151", serie: "sv", subs: [] }];
function harness() {
  const env = { DB: mockD1() };
  let clock = Date.parse("2026-12-23T12:00:00Z");
  const users = { alice: { id: "u1", username: "alice" }, bob: { id: "u2", username: "bob" },
    carol: { id: "u3", username: "carol" }, king: { id: "u4", username: "king" } };
  const deps = {
    json: (o, status = 200) => new Response(JSON.stringify(o), { status }),
    err: (msg, status = 400) => new Response(JSON.stringify({ error: msg }), { status }),
    now: () => clock,
    limited: async () => false,
    randomToken: (n = 32) => [...crypto.getRandomValues(new Uint8Array(n))]
      .map((b) => b.toString(16).padStart(2, "0")).join(""),
    cleanText: (s, max) => String(s ?? "").trim().slice(0, max),
    readJSON: async (req) => { try { return await req.clone().json(); } catch { return null; } },
    currentUser: async (req) => users[req.headers.get("x-user")] || null,
    isTestUnlimited: (u) => isTestUnlimited(u, clock),
    cardValue: (c) => (c.price != null && c.price > 0 ? c.price : 2.5),
    sets: SETS,
    fetchCardDetail: async (id) => ({
      id, name: "Pikachu", rarity: "Common", localId: "58",
      image: "https://assets.tcgdex.net/en/base/base1/58",
      set: { id: "base1", name: "Base Set" },
      variants_detailed: [{ pricing: { tcgplayer: { normal: { marketPrice: 8, midPrice: 7 } } } }],
    }),
  };
  const seed = (userId, adv) => {
    const snap = { v: 1, keys: { "ppo-adventure-v1": JSON.stringify(
      { balance: 0, cards: [], totalSpent: 0, totalSold: 0, ...adv }) } };
    env.DB._db.prepare("INSERT INTO saves VALUES (?,?,1,?)").run(userId, JSON.stringify(snap), clock);
  };
  const advOf = (userId) => {
    const row = env.DB._db.prepare("SELECT data, version FROM saves WHERE user_id = ?").get(userId);
    return { ...JSON.parse(JSON.parse(row.data).keys["ppo-adventure-v1"]), _version: row.version };
  };
  const call = async (user, method, path, body) => {
    const req = new Request("https://x.test" + path, { method,
      headers: { "x-user": user || "", "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined });
    const res = await marketApi(req, env, deps);
    return { status: res.status, data: await res.json() };
  };
  return { env, deps, seed, advOf, call, advance: (ms) => { clock += ms; } };
}
const zard = (uid) => ({ uid, id: "base1-4", setId: "base1", name: "Charizard",
  localId: "4", rarity: "Rare Holo", image: "https://assets.tcgdex.net/en/base/base1/4",
  price: 100, finish: "holo", firstEdition: false, ts: 1 });

test("sale: list escrows, buy transfers card + money minus tax, guards hold", async () => {
  const h = harness();
  h.seed("u1", { balance: 50, cards: [zard("c1")] });
  h.seed("u2", { balance: 500, cards: [] });
  h.seed("u4", { balance: 500, cards: [zard("ck")] });

  // price cap holds; king trades like anyone (Dec 23: no account restrictions)
  let r = await h.call("alice", "POST", "/api/market/listings", { uid: "c1", kind: "sale", price: 251 });
  assert.equal(r.status, 422);
  r = await h.call("king", "POST", "/api/market/listings", { uid: "ck", kind: "sale", price: 100 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const kingListing = r.data.listing.id;
  assert.equal(h.advOf("u4").cards.length, 0, "king card escrowed like anyone's");
  // ...and humans can buy king's listing
  r = await h.call("bob", "POST", `/api/market/listings/${kingListing}/buy`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(h.advOf("u4").balance, 500 + 95);

  r = await h.call("alice", "POST", "/api/market/listings", { uid: "c1", kind: "sale", price: 120 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const id = r.data.listing.id;
  assert.equal(h.advOf("u1").cards.length, 0, "card escrowed out of seller save");

  // self-buy blocked; public browse works
  assert.equal((await h.call("alice", "POST", `/api/market/listings/${id}/buy`, {})).status, 409);
  r = await h.call(null, "GET", "/api/market?kind=sale");
  assert.equal(r.data.listings.length, 1);
  assert.equal(r.data.listings[0].seller, "alice");

  // king buys like anyone
  r = await h.call("king", "POST", `/api/market/listings/${id}/buy`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.tax, 6);
  const bob = h.advOf("u2"), alice = h.advOf("u1");
  assert.equal(bob.balance, 400);
  assert.equal(bob.cards.length, 1);
  assert.equal(bob.cards[0].uid, "ck");
  assert.equal(h.advOf("u4").balance, 595 - 120);
  assert.deepEqual(h.advOf("u4").cards.map((c) => c.uid), ["c1"]);
  assert.equal(alice.balance, 50 + 114);
  assert.equal(alice.totalSold, 114);
  // second buy fails, no duplication
  assert.equal((await h.call("bob", "POST", `/api/market/listings/${id}/buy`, {})).status, 409);
  assert.equal(h.advOf("u4").cards.length, 1);
});

test("cancel returns the card; expiry returns the card", async () => {
  const h = harness();
  h.seed("u1", { balance: 0, cards: [zard("c1"), zard("c2")] });
  let r = await h.call("alice", "POST", "/api/market/listings", { uid: "c1", kind: "sale", price: 100 });
  const id1 = r.data.listing.id;
  r = await h.call("alice", "POST", "/api/market/listings", { uid: "c2", kind: "sale", price: 100 });
  const id2 = r.data.listing.id;
  assert.equal(h.advOf("u1").cards.length, 0);
  assert.equal((await h.call("alice", "POST", `/api/market/listings/${id1}/cancel`, {})).status, 200);
  assert.deepEqual(h.advOf("u1").cards.map((c) => c.uid), ["c1"]);
  h.advance(8 * 86400000);
  await marketSweep(h.env, h.deps);
  assert.deepEqual(h.advOf("u1").cards.map((c) => c.uid).sort(), ["c1", "c2"]);
  const row = h.env.DB._db.prepare("SELECT status FROM market_listings WHERE id = ?").get(id2);
  assert.equal(row.status, "expired");
});

test("wanted: escrow, fulfill pays minus tax, expiry refunds", async () => {
  const h = harness();
  const pika = { uid: "p1", id: "base1-58", setId: "base1", name: "Pikachu", localId: "58",
    rarity: "Common", image: null, price: 8, finish: "normal", firstEdition: false, ts: 1 };
  h.seed("u1", { balance: 100, cards: [] });
  h.seed("u2", { balance: 10, cards: [pika] });
  // value $8 -> band $4-$20
  assert.equal((await h.call("alice", "POST", "/api/market/wants",
    { cardId: "base1-58", price: 21 })).status, 422);
  let r = await h.call("alice", "POST", "/api/market/wants", { cardId: "base1-58", price: 10 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const id = r.data.want.id;
  assert.equal(h.advOf("u1").balance, 90, "offer escrowed");
  assert.equal((await h.call("alice", "POST", `/api/market/wants/${id}/fulfill`, { uid: "p1" })).status, 409);
  r = await h.call("bob", "POST", `/api/market/wants/${id}/fulfill`, { uid: "p1" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.received, 9.5);
  assert.equal(h.advOf("u2").balance, 19.5);
  assert.equal(h.advOf("u2").cards.length, 0);
  assert.equal(h.advOf("u1").cards.length, 1);
  assert.equal(h.advOf("u1").cards[0].id, "base1-58");

  // expiry refunds escrow
  r = await h.call("alice", "POST", "/api/market/wants", { cardId: "base1-58", price: 10 });
  assert.equal(h.advOf("u1").balance, 80);
  h.advance(8 * 86400000);
  await marketSweep(h.env, h.deps);
  assert.equal(h.advOf("u1").balance, 90);
});

test("auction: escrow bids, outbid refund, settle on expiry", async () => {
  const h = harness();
  h.seed("u1", { balance: 0, cards: [zard("c1")] });
  h.seed("u2", { balance: 500, cards: [] });
  h.seed("u3", { balance: 500, cards: [] });
  let r = await h.call("alice", "POST", "/api/market/listings", { uid: "c1", kind: "auction", price: 60 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const id = r.data.listing.id;
  assert.equal((await h.call("alice", "POST", `/api/market/listings/${id}/bid`, { amount: 70 })).status, 409);
  r = await h.call("bob", "POST", `/api/market/listings/${id}/bid`, { amount: 80 });
  assert.equal(r.data.leading, true);
  assert.equal(h.advOf("u2").balance, 420, "bid escrowed");
  // cancel blocked once bids exist
  assert.equal((await h.call("alice", "POST", `/api/market/listings/${id}/cancel`, {})).status, 409);
  r = await h.call("carol", "POST", `/api/market/listings/${id}/bid`, { amount: 100 });
  assert.equal(r.data.leading, true);
  assert.equal(h.advOf("u3").balance, 400);
  assert.equal(h.advOf("u2").balance, 500, "outbid refund landed");
  // too-small raise rejected
  assert.equal((await h.call("bob", "POST", `/api/market/listings/${id}/bid`, { amount: 101 })).status, 422);
  h.advance(25 * 3600000);
  await marketSweep(h.env, h.deps);
  assert.equal(h.advOf("u3").cards.length, 1, "winner got the card");
  assert.equal(h.advOf("u3").balance, 400);
  assert.equal(h.advOf("u1").balance, 95, "seller paid minus 5% tax");
  const row = h.env.DB._db.prepare("SELECT status FROM market_listings WHERE id = ?").get(id);
  assert.equal(row.status, "sold");
});

test("auction with no bids returns card on expiry; insufficient buy reopens", async () => {
  const h = harness();
  h.seed("u1", { balance: 0, cards: [zard("c1"), zard("c2")] });
  h.seed("u2", { balance: 10, cards: [] });
  let r = await h.call("alice", "POST", "/api/market/listings", { uid: "c1", kind: "auction", price: 60 });
  const auc = r.data.listing.id;
  r = await h.call("alice", "POST", "/api/market/listings", { uid: "c2", kind: "sale", price: 100 });
  const sale = r.data.listing.id;
  assert.equal((await h.call("bob", "POST", `/api/market/listings/${sale}/buy`, {})).status, 402);
  r = await h.call(null, "GET", "/api/market?kind=sale");
  assert.equal(r.data.listings.length, 1, "listing still open after failed buy");
  h.advance(25 * 3600000);
  await marketSweep(h.env, h.deps);
  assert.deepEqual(h.advOf("u1").cards.map((c) => c.uid), ["c1"]);
  assert.equal(h.env.DB._db.prepare("SELECT status FROM market_listings WHERE id = ?").get(auc).status, "expired");
});

/* ---------- UI wiring ---------- */
test("market UI is wired: nav, More sheet, Adventure hub, view, assets", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /data-view="market"/);
  assert.match(html, /id="view-market"/);
  assert.match(html, /id="market-root"/);
  assert.match(html, /data-more-view="market"/);
  assert.match(html, /id="adv-go-market"/);
  assert.match(html, /market\.js\?v=/);
  assert.match(html, /shared\/market\.js\?v=/);
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /name === "market" && typeof fmEnterMarket/);
  assert.match(app, /__ppoReloadState/);
  const cloud = readFileSync(new URL("../cloud.js", import.meta.url), "utf8");
  assert.match(cloud, /async function refreshSave/);
  const build = readFileSync(new URL("../scripts/build-cf.mjs", import.meta.url), "utf8");
  assert.match(build, /"market\.js"/);
  assert.match(build, /"shared\/market\.js"/);
  const css = readFileSync(new URL("../mystic.css", import.meta.url), "utf8");
  assert.match(css, /\.fm-tabs\{/);
  assert.match(css, /\.fm-tip\{/);
  assert.match(css, /\.tab\[data-view="market"\]\{display:none\}/);
  const client = readFileSync(new URL("../market.js", import.meta.url), "utf8");
  for (const label of ["FOR SALE", "WANTED", "AUCTION", "MY PAGE", "GUIDE", "BUY NOW"])
    assert.ok(client.includes(label), label + " present");
  assert.match(client, /Cloud\.flushSave/);
  assert.match(client, /Cloud\.refreshSave/);
});

test("stale snapshot missing market txn markers is a trade rollback", async () => {
  const { missingMarketTxns } = await import("../shared/market.js");
  const snap = (txns) => JSON.stringify({ v: 1, keys: {
    "ppo-adventure-v1": JSON.stringify({ balance: 1, cards: [], marketTxns: txns }) } });
  assert.deepEqual(missingMarketTxns(snap({ a: 1, b: 2 }), snap({ a: 1 })), ["b"]);
  assert.deepEqual(missingMarketTxns(snap({ a: 1 }), snap({ a: 1, b: 2 })), []);
  assert.deepEqual(missingMarketTxns(null, snap({})), []);
});

/* ---------- request-to-buy offers ---------- */
test("offer band: 50-100% of ask, inside 50-250% of value", async () => {
  const { validateOffer, offerBand } = await import("../shared/market.js");
  assert.deepEqual(offerBand(120, 100), { ask: 120, value: 100, min: 60, max: 120 });
  assert.ok(validateOffer(59.99, 120, 100).error, "under 50% of ask");
  assert.ok(validateOffer(120.01, 120, 100).error, "over ask = BUY NOW");
  assert.equal(validateOffer(90, 120, 100).amount, 90);
  // ask at the 50%-of-value floor leaves no offer room below ask
  assert.equal(offerBand(50, 100).min, 50);
  assert.ok(validateOffer(49, 50, 100).error);
  assert.ok(validateOffer(10.005, 120, 100).error, "cents only");
});

test("offers: escrow, accept settles at offer price minus tax, rivals refunded", async () => {
  const h = harness();
  h.seed("u1", { balance: 0, cards: [zard("c1")] });
  h.seed("u2", { balance: 500, cards: [] });
  h.seed("u3", { balance: 500, cards: [] });
  let r = await h.call("alice", "POST", "/api/market/listings", { uid: "c1", kind: "sale", price: 120 });
  const id = r.data.listing.id;
  // guards: own listing, lowball, over-ask
  assert.equal((await h.call("alice", "POST", `/api/market/listings/${id}/offer`, { amount: 90 })).status, 409);
  assert.equal((await h.call("bob", "POST", `/api/market/listings/${id}/offer`, { amount: 59 })).status, 422);
  assert.equal((await h.call("bob", "POST", `/api/market/listings/${id}/offer`, { amount: 121 })).status, 422);
  r = await h.call("bob", "POST", `/api/market/listings/${id}/offer`, { amount: 90 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const offerId = r.data.offer.id;
  assert.equal(h.advOf("u2").balance, 410, "offer escrowed");
  assert.equal((await h.call("bob", "POST", `/api/market/listings/${id}/offer`, { amount: 95 })).status, 409, "one open offer per buyer");
  r = await h.call("carol", "POST", `/api/market/listings/${id}/offer`, { amount: 100 });
  assert.equal(r.status, 200);
  assert.equal(h.advOf("u3").balance, 400);
  // browse + mine surface offers
  r = await h.call("bob", "GET", "/api/market?kind=sale");
  assert.equal(r.data.listings[0].offerCount, 2);
  assert.equal(r.data.listings[0].myOffer, 90);
  r = await h.call("alice", "GET", "/api/market/mine");
  assert.equal(r.data.offersReceived.length, 2);
  r = await h.call("bob", "GET", "/api/market/mine");
  assert.equal(r.data.offersSent.length, 1);
  // only seller accepts; accept settles at $90, tax $4.50, carol refunded
  assert.equal((await h.call("bob", "POST", `/api/market/offers/${offerId}/accept`, {})).status, 403);
  r = await h.call("alice", "POST", `/api/market/offers/${offerId}/accept`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.received, 85.5);
  assert.equal(r.data.tax, 4.5);
  assert.deepEqual(h.advOf("u2").cards.map((c) => c.uid), ["c1"], "buyer got the card");
  assert.equal(h.advOf("u2").balance, 410, "escrow was the payment, no double debit");
  assert.equal(h.advOf("u1").balance, 85.5);
  assert.equal(h.advOf("u3").balance, 500, "rival offer refunded");
  assert.equal(h.env.DB._db.prepare("SELECT status FROM market_listings WHERE id = ?").get(id).status, "sold");
  assert.equal(h.env.DB._db.prepare("SELECT status FROM market_offers WHERE id = ?").get(offerId).status, "accepted");
  // replaying accept is a no-op conflict, no duplication
  assert.equal((await h.call("alice", "POST", `/api/market/offers/${offerId}/accept`, {})).status, 409);
  assert.equal(h.advOf("u2").cards.length, 1);
  assert.equal(h.advOf("u1").balance, 85.5);
});

test("offers: decline, cancel, expiry and buy-now all refund escrow", async () => {
  const h = harness();
  h.seed("u1", { balance: 0, cards: [zard("c1"), zard("c2"), zard("c3"), zard("c4")] });
  h.seed("u2", { balance: 500, cards: [] });
  h.seed("u3", { balance: 500, cards: [] });
  const list = async (uid) =>
    (await h.call("alice", "POST", "/api/market/listings", { uid, kind: "sale", price: 120 })).data.listing.id;
  const offer = async (listing, amount = 90) =>
    (await h.call("bob", "POST", `/api/market/listings/${listing}/offer`, { amount })).data.offer.id;
  // decline
  let lid = await list("c1"); let oid = await offer(lid);
  assert.equal(h.advOf("u2").balance, 410);
  assert.equal((await h.call("alice", "POST", `/api/market/offers/${oid}/decline`, {})).status, 200);
  assert.equal(h.advOf("u2").balance, 500, "decline refunds");
  // cancel by buyer
  lid = await list("c2"); oid = await offer(lid);
  assert.equal((await h.call("alice", "POST", `/api/market/offers/${oid}/cancel`, {})).status, 403);
  assert.equal((await h.call("bob", "POST", `/api/market/offers/${oid}/cancel`, {})).status, 200);
  assert.equal(h.advOf("u2").balance, 500, "cancel refunds");
  // 24h expiry via sweep
  lid = await list("c3"); oid = await offer(lid);
  h.advance(25 * 3600000);
  await marketSweep(h.env, h.deps);
  assert.equal(h.advOf("u2").balance, 500, "expiry refunds");
  assert.equal(h.env.DB._db.prepare("SELECT status FROM market_offers WHERE id = ?").get(oid).status, "expired");
  // buy-now voids open offers
  lid = await list("c4"); oid = await offer(lid);
  assert.equal(h.advOf("u2").balance, 410);
  const buy = await h.call("carol", "POST", `/api/market/listings/${lid}/buy`, {});
  assert.equal(buy.status, 200, JSON.stringify(buy.data));
  assert.equal(h.advOf("u2").balance, 500, "buy-now voids + refunds offers");
  assert.equal(h.env.DB._db.prepare("SELECT status FROM market_offers WHERE id = ?").get(oid).status, "void");
});

test("chat announces $50+ hits only (client, worker, chat bots)", () => {
  const cloud = readFileSync(new URL("../cloud.js", import.meta.url), "utf8");
  assert.match(cloud, /v >= 50/);
  assert.doesNotMatch(cloud, /t >= 92 \|\| v >= 20/);
  const idx = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.match(idx, /HIT_MIN_VALUE = 50/);
  assert.match(idx, /price >= HIT_MIN_VALUE/);
  assert.doesNotMatch(idx, /price >= 20 \|\| HIT_RARITY/);
  const bots = readFileSync(new URL("../worker/bots.js", import.meta.url), "utf8");
  assert.match(bots, /pull\.price \|\| 0\) >= 50/);
  const client = readFileSync(new URL("../market.js", import.meta.url), "utf8");
  for (const label of ["MAKE OFFER", "Offers received", "Offers sent", "ACCEPT", "DECLINE"])
    assert.ok(client.includes(label), label + " present");
});

test("chat request-to-buy: escrow, owner pop-up feed, accept from binder, decline/gone refund", async () => {
  const h = harness();
  h.env.DB._db.exec(`CREATE TABLE chat (id INTEGER PRIMARY KEY, kind TEXT, user_id TEXT,
    username TEXT, text TEXT, meta TEXT, created_at INTEGER)`);
  h.seed("u1", { balance: 0, cards: [zard("c1"), zard("c2"), zard("c3")] });
  h.seed("u2", { balance: 500, cards: [] });
  const hit = (id, userId, username, uid) => h.env.DB._db.prepare(
    "INSERT INTO chat VALUES (?,?,?,?,?,?,?)").run(id, "hit", userId, username,
      `${username} pulled Charizard — $100.00!`,
      JSON.stringify({ card: "Charizard", set: "Base Set", rarity: "Rare Holo",
        price: 100, cardId: "base1-4", uid, finish: "holo", firstEdition: false }),
      h.deps.now());
  hit(1, "u1", "alice", "c1");
  hit(2, null, "BotTrainer", "cx"); // chat-bot announcement: no owner account
  hit(3, "u1", "alice", "c2");
  hit(4, "u1", "alice", "c3");
  // guards: bot pull, own pull, lowball under 50% of value
  assert.equal((await h.call("bob", "POST", "/api/market/chat-offers", { chatId: 2, amount: 90 })).status, 422);
  assert.equal((await h.call("alice", "POST", "/api/market/chat-offers", { chatId: 1, amount: 90 })).status, 409);
  assert.equal((await h.call("bob", "POST", "/api/market/chat-offers", { chatId: 1, amount: 49 })).status, 422);
  let r = await h.call("bob", "POST", "/api/market/chat-offers", { chatId: 1, amount: 90 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.offer.source, "chat");
  assert.equal(h.advOf("u2").balance, 410, "buyer escrowed");
  assert.equal(h.advOf("u1").cards.length, 3, "card stays in owner binder until accept");
  const offerId = r.data.offer.id;
  // owner pop-up feed + MY PAGE both carry it
  r = await h.call("alice", "GET", "/api/market/offers/pending");
  assert.equal(r.data.offers.length, 1);
  assert.equal(r.data.offers[0].amount, 90);
  assert.equal(r.data.offers[0].buyer, "bob");
  r = await h.call("alice", "GET", "/api/market/mine");
  assert.equal(r.data.offersReceived.length, 1);
  // accept: card leaves binder, seller paid 95%, buyer charged escrow only
  r = await h.call("alice", "POST", `/api/market/offers/${offerId}/accept`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.received, 85.5);
  assert.deepEqual(h.advOf("u1").cards.map((c) => c.uid), ["c2", "c3"]);
  assert.equal(h.advOf("u1").balance, 85.5);
  assert.deepEqual(h.advOf("u2").cards.map((c) => c.uid), ["c1"]);
  assert.equal(h.advOf("u2").balance, 410);
  // accepted chat offer stays in MY PAGE history (sent + received)
  r = await h.call("bob", "GET", "/api/market/mine");
  assert.equal(r.data.offersSent.length, 1);
  assert.equal(r.data.offersSent[0].status, "accepted");
  assert.equal(r.data.offersSent[0].source, "chat");
  assert.equal(r.data.offersSent[0].seller, "alice");
  assert.equal(r.data.offersSent[0].ask, null);
  r = await h.call("alice", "GET", "/api/market/mine");
  assert.equal(r.data.offersReceived[0].status, "accepted");
  // decline refunds
  r = await h.call("bob", "POST", "/api/market/chat-offers", { chatId: 3, amount: 80 });
  const declineId = r.data.offer.id;
  assert.equal(h.advOf("u2").balance, 330);
  assert.equal((await h.call("alice", "POST", `/api/market/offers/${declineId}/decline`, {})).status, 200);
  assert.equal(h.advOf("u2").balance, 410, "decline refunds escrow");
  r = await h.call("bob", "GET", "/api/market/mine");
  assert.deepEqual(r.data.offersSent.map((o) => o.status).sort(), ["accepted", "declined"],
    "closed chat offers stay in history");
  // expired chat offer also lands in history with escrow refunded
  r = await h.call("bob", "POST", "/api/market/chat-offers", { chatId: 3, amount: 80 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(h.advOf("u2").balance, 330);
  h.advance(25 * 3600000);
  await marketSweep(h.env, h.deps);
  assert.equal(h.advOf("u2").balance, 410, "24h expiry refunds chat escrow");
  r = await h.call("bob", "GET", "/api/market/mine");
  assert.equal(r.data.offersSent[0].status, "expired");
  assert.equal(r.data.offersSent[0].source, "chat");
  // card gone before accept (owner sold it elsewhere): void + refund
  r = await h.call("bob", "POST", "/api/market/chat-offers", { chatId: 4, amount: 80 });
  const goneId = r.data.offer.id;
  const row = h.env.DB._db.prepare("SELECT data FROM saves WHERE user_id = 'u1'").get();
  const snap = JSON.parse(row.data);
  const adv = JSON.parse(snap.keys["ppo-adventure-v1"]);
  adv.cards = adv.cards.filter((c) => c.uid !== "c3");
  snap.keys["ppo-adventure-v1"] = JSON.stringify(adv);
  h.env.DB._db.prepare("UPDATE saves SET data = ? WHERE user_id = 'u1'").run(JSON.stringify(snap));
  r = await h.call("alice", "POST", `/api/market/offers/${goneId}/accept`, {});
  assert.equal(r.status, 409);
  assert.equal(h.advOf("u2").balance, 410, "gone card voids + refunds");
  // UI wiring: chat button + pop-up poll
  const cloud = readFileSync(new URL("../cloud.js", import.meta.url), "utf8");
  assert.match(cloud, /Request to buy/);
  assert.match(cloud, /fmRequestToBuy/);
  const client = readFileSync(new URL("../market.js", import.meta.url), "utf8");
  assert.match(client, /fmShowOfferPopup/);
  assert.doesNotMatch(client, /auto-refund in 7 days/);
  assert.match(client, /auto-refunds in 24h if declined or expired/);
  assert.match(client, /chat request/);
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /wheelExpanded/);
  assert.match(app, /classList\.toggle\("minimized", minimized\)/);
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="wheel-strip"/);
  assert.match(html, /Wheel spun — next spin in/);
  assert.match(client, /\/api\/market\/offers\/pending/);
  assert.match(client, /\/api\/market\/chat-offers/);
  const idx = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.match(idx, /requestable: \(r\.kind === "hit" \|\| r\.kind === "grade"\) && !!r\.user_id/);
});
