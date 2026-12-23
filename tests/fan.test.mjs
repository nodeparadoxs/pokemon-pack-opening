import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  WISHLIST_CAP, FAVORITES_CAP, sanitizeWishlist, wishlistHas, toggleWishlist,
  removeWishlist, sanitizeFavorites, toggleFavorite, annotatePulls,
  celebrationTier, celebrationPlan, setCompletion, orderShowcase,
  encodeShowcase, decodeShowcase,
} from "../shared/fan.js";

const entry = (id, extra = {}) => ({
  id, name: "Card " + id, setId: "base1", setName: "Base Set",
  localId: "4", rarity: "Rare Holo", image: "https://assets.tcgdex.net/en/base/base1/4",
  price: 123.456, ...extra,
});

/* ---------- wishlist ---------- */
test("wishlist add/remove/persist shape round-trips through JSON", () => {
  let r = toggleWishlist([], entry("base1-4"));
  assert.equal(r.added, true);
  assert.equal(r.list[0].price, 123.46); // rounded cents
  assert.ok(r.list[0].addedAt > 0);
  const persisted = JSON.parse(JSON.stringify(r.list)); // localStorage shape
  assert.equal(wishlistHas(persisted, "base1-4"), true);
  r = toggleWishlist(persisted, entry("base1-4"));
  assert.equal(r.removed, true);
  assert.equal(r.list.length, 0);
  assert.deepEqual(removeWishlist([entry("a-1"), entry("b-2")], "a-1").map((e) => e.id), ["b-2"]);
});
test("wishlist sanitizes junk, dedupes and caps at 100", () => {
  const junk = [null, {}, { id: "bad id!" }, entry("x-1"), entry("x-1"),
    entry("y-2", { image: "javascript:alert(1)", price: "lots" })];
  const clean = sanitizeWishlist(junk);
  assert.deepEqual(clean.map((e) => e.id), ["x-1", "y-2"]);
  assert.equal(clean[1].image, null);
  assert.equal(clean[1].price, null);
  const full = Array.from({ length: WISHLIST_CAP }, (_, i) => entry("s-" + i));
  const r = toggleWishlist(full, entry("one-more"));
  assert.equal(r.full, true);
  assert.equal(r.list.length, WISHLIST_CAP);
  // removing from a full list still works
  assert.equal(toggleWishlist(full, entry("s-0")).removed, true);
});

/* ---------- favorites ---------- */
test("favorites toggle keeps pin order, dedupes, caps at 32", () => {
  let r = toggleFavorite([], "b-2");
  r = toggleFavorite(r.list, "a-1");
  assert.deepEqual(r.list, ["b-2", "a-1"]); // pin order, not sorted
  r = toggleFavorite(r.list, "b-2");
  assert.deepEqual(r.list, ["a-1"]);
  assert.deepEqual(sanitizeFavorites(["a-1", "a-1", "bad id", 7, "c-3"]), ["a-1", "c-3"]);
  const full = Array.from({ length: FAVORITES_CAP }, (_, i) => "s-" + i);
  assert.equal(toggleFavorite(full, "extra-1").full, true);
});

/* ---------- NEW vs duplicate ---------- */
test("annotatePulls: first-ever is NEW, held card is dupe with owned count", () => {
  const out = annotatePulls(["new-1", "old-1"], {
    everPulled: ["old-1"], ownedCounts: { "old-1": 2 }, wishlistIds: [],
  });
  assert.deepEqual(out[0], { id: "new-1", isNew: true, dupe: false, ownedCount: 1, wishlistHit: false });
  assert.deepEqual(out[1], { id: "old-1", isNew: false, dupe: true, ownedCount: 3, wishlistHit: false });
});
test("annotatePulls: same-pack duplicates — first NEW, rest dupes, counts climb", () => {
  const out = annotatePulls(["x-1", "x-1", "x-1"], { everPulled: [], ownedCounts: {} });
  assert.deepEqual(out.map((o) => o.isNew), [true, false, false]);
  assert.deepEqual(out.map((o) => o.ownedCount), [1, 2, 3]);
  const held = annotatePulls(["x-1", "x-1"], { everPulled: ["x-1"], ownedCounts: new Map([["x-1", 1]]) });
  assert.deepEqual(held.map((o) => o.isNew), [false, false]);
  assert.deepEqual(held.map((o) => o.ownedCount), [2, 3]);
});
test("annotatePulls: sold-before card is not NEW (ever-pulled), wishlist flags every copy", () => {
  const out = annotatePulls(["sold-1", "wish-1", "wish-1"], {
    everPulled: ["sold-1"], ownedCounts: {}, wishlistIds: ["wish-1"],
  });
  assert.equal(out[0].isNew, false);
  assert.equal(out[0].ownedCount, 1); // held again after this pull
  assert.deepEqual(out.map((o) => o.wishlistHit), [false, true, true]);
  assert.equal(out[1].isNew, true);
});

/* ---------- celebration tiers ---------- */
test("celebration tiers at $50 / $200 / $1000 boundaries", () => {
  assert.equal(celebrationTier(0), 0);
  assert.equal(celebrationTier(49.99), 0);
  assert.equal(celebrationTier(50), 1);
  assert.equal(celebrationTier(199.99), 1);
  assert.equal(celebrationTier(200), 2);
  assert.equal(celebrationTier(999.99), 2);
  assert.equal(celebrationTier(1000), 3);
  assert.equal(celebrationTier(5000), 3);
  assert.equal(celebrationTier(null), 0);
  assert.equal(celebrationTier(NaN), 0);
});
test("celebration plan: bigger confetti per tier, reduced motion = glow only, sound respects toggle", () => {
  const t1 = celebrationPlan(60), t2 = celebrationPlan(300), t3 = celebrationPlan(1500);
  assert.ok(t1.confetti > 0 && t2.confetti > t1.confetti && t3.confetti > t2.confetti);
  assert.equal(t3.waves, 2);
  const rm = celebrationPlan(1500, { reducedMotion: true });
  assert.equal(rm.confetti, 0);
  assert.equal(rm.glow, true);
  assert.equal(celebrationPlan(1500, { soundOn: false }).sound, false);
  assert.equal(celebrationPlan(1500, { soundOn: true }).sound, true);
  assert.deepEqual(celebrationPlan(10), { tier: 0, label: "", confetti: 0, glow: false, sound: false, waves: 0 });
});

/* ---------- set completion ---------- */
test("setCompletion caps, rounds, flags complete", () => {
  assert.deepEqual(setCompletion(51, 102), { have: 51, total: 102, pct: 50, complete: false });
  assert.deepEqual(setCompletion(200, 102), { have: 102, total: 102, pct: 100, complete: true });
  assert.deepEqual(setCompletion(0, 0), { have: 0, total: 0, pct: 0, complete: false });
  assert.equal(setCompletion(1, 3).pct, 33);
});

/* ---------- showcase favorites ordering + codec ---------- */
const ranked = Array.from({ length: 40 }, (_, i) => ({ id: "c-" + i, price: 1000 - i * 10 }));
test("orderShowcase: favorites first in pin order, then value order, cut at 32", () => {
  const out = orderShowcase(ranked, ["c-39", "c-5"]);
  assert.equal(out.length, 32);
  assert.deepEqual(out.slice(0, 2).map((c) => c.id), ["c-39", "c-5"]); // c-39 was below the cut
  assert.deepEqual(out.slice(0, 2).map((c) => c.favorite), [true, true]);
  assert.equal(out[2].id, "c-0");
  assert.ok(!out.some((c) => c.id === "c-31")); // pushed out by the two pins
  assert.equal(new Set(out.map((c) => c.id)).size, 32);
});
test("orderShowcase: unheld favorites skipped, no favorites = plain top 32", () => {
  assert.deepEqual(orderShowcase(ranked, ["gone-1"]).map((c) => c.id),
    ranked.slice(0, 32).map((c) => c.id));
  assert.deepEqual(orderShowcase([], ["c-1"]), []);
});
test("showcase codec round-trips favorites; legacy links still decode", () => {
  const cards = orderShowcase(ranked, ["c-39"]);
  const code = encodeShowcase(cards);
  assert.match(code, /^[A-Za-z0-9_-]+$/); // hash-safe
  const back = decodeShowcase(code);
  assert.deepEqual(back.map((c) => c.id), cards.map((c) => c.id));
  assert.deepEqual(back.map((c) => c.price), cards.map((c) => c.price));
  assert.equal(back[0].favorite, true);
  assert.ok(back.slice(1).every((c) => c.favorite === false));
  // legacy payload: [id, price] pairs only (pre-favorites share links)
  const legacy = Buffer.from(JSON.stringify([["base1-4", 399.99], ["base1-2", null]]), "utf8")
    .toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.deepEqual(decodeShowcase(legacy), [
    { id: "base1-4", price: 399.99, favorite: false },
    { id: "base1-2", price: null, favorite: false },
  ]);
  assert.equal(decodeShowcase("!!!not-base64!!!"), null);
  assert.equal(decodeShowcase(Buffer.from('{"nope":1}').toString("base64")), null);
});

/* ---------- wiring (static) ---------- */
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const cloud = readFileSync(new URL("../cloud.js", import.meta.url), "utf8");
const market = readFileSync(new URL("../market.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const build = readFileSync(new URL("../scripts/build-cf.mjs", import.meta.url), "utf8");

test("wishlist + favorites persist locally and ride the cloud save", () => {
  assert.match(app, /ppo-wishlist-v1/);
  assert.match(app, /ppo-favorites-v1/);
  assert.match(cloud, /"ppo-wishlist-v1"/);
  assert.match(cloud, /"ppo-favorites-v1"/);
});
test("fan module is loaded and shipped in the cf build", () => {
  assert.match(html, /shared\/fan\.js\?v=/);
  assert.match(build, /"shared\/fan\.js"/);
});
test("wishlist Post Want deep-links into the market want form", () => {
  assert.match(app, /fmPostWant/);
  assert.match(market, /window\.fmPostWant/);
  assert.match(market, /FM\.wantCard =/);
});
test("binder set-completion header + wishlist section exist", () => {
  assert.match(html, /id="binder-set-progress"/);
  assert.match(html, /id="wishlist-panel"/);
  assert.match(app, /renderBinderSetProgress/);
  assert.match(app, /renderWishlist/);
});
