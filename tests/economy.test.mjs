import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { capLowRarity, rarityCeiling, saneMarketPrice, unpricedFloor, SELL_RATE } from "../shared/pricing.js";

const stats = JSON.parse(fs.readFileSync(new URL("../data/pack-stats.json", import.meta.url), "utf8"));

test("every pack's expected value stays under its price (<= 92%)", () => {
  for (const [id, s] of Object.entries(stats)) assert.ok(s.ev <= s.price * 0.92, id + " EV " + s.ev + " vs price " + s.price);
});
test("McDonald's 2022 and 2023, Promo Vault, POP 2 are priced above their average pull", () => {
  for (const id of ["2022swsh", "2023sv", "promovault", "pop2", "ex5"]) assert.ok(stats[id].ev < stats[id].price, id);
});
test("real foil markets are never rarity-capped (SI Mew, LC/EX reverses)", () => {
  // Southern Islands reverse Mew: Common rarity, $694.68 TCGplayer market.
  assert.equal(capLowRarity(694.68, "Common", "si1", false, "reverse"), 694.68);
  assert.equal(capLowRarity(1574.99, "Common", "lc", false, "reverse"), 1574.99);
  assert.equal(capLowRarity(219.99, "Common", "ex5", false, "reverse"), 219.99);
  assert.equal(capLowRarity(44.67, "Common", "si1", false, "normal"), 44.67); // SI exempt, plain too
  assert.equal(rarityCeiling("Common", "ex5", false, "reverse"), Infinity);
});
test("backstop ceiling only for uncorroborated plain bulk", () => {
  assert.equal(capLowRarity(76.55, "Common", "ex5", false, "normal"), 3);
  assert.equal(capLowRarity(40, "Uncommon", "ex5", false, "normal"), 5);
  // Corroborated by mid/Cardmarket at pricing time: real number shows.
  assert.equal(capLowRarity(41.47, "Common", "ex5", false, "normal", true), 41.47);
  assert.equal(rarityCeiling("Common", "base1", false), 25);
  assert.equal(rarityCeiling("Common", "base1", true), 100);
  assert.equal(capLowRarity(30, "Common", "base1", false, "normal"), 25);
});
test("saneMarketPrice: market is the price, mid only for thin outliers", () => {
  assert.equal(saneMarketPrice(559.74, 368.34), 559.74); // 1st Ed Jungle Snorlax
  assert.equal(saneMarketPrice(694.68, 729.99), 694.68); // SI reverse Mew
  assert.equal(saneMarketPrice(300, 50), 50);             // thin spike -> mid
  assert.equal(saneMarketPrice(40, 10), 40);              // small numbers: show real
  assert.equal(saneMarketPrice(1019.67, 650.25), 1019.67); // Base Charizard holo
});
test("unpriced cards get a rarity floor, never ten cents", () => {
  assert.ok(unpricedFloor(10) >= 0.25 && unpricedFloor(78) >= 8 && unpricedFloor(95) >= 25);
});
test("selling pays 85-90% of market value", () => {
  assert.ok(SELL_RATE >= 0.85 && SELL_RATE <= 0.9);
});
