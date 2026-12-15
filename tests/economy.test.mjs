import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { capLowRarity, rarityCeiling, unpricedFloor, SELL_RATE } from "../shared/pricing.js";

const stats = JSON.parse(fs.readFileSync(new URL("../data/pack-stats.json", import.meta.url), "utf8"));

test("every pack's expected value stays under its price (<= 92%)", () => {
  for (const [id, s] of Object.entries(stats)) assert.ok(s.ev <= s.price * 0.92, id + " EV " + s.ev + " vs price " + s.price);
});
test("McDonald's 2022 and 2023, Promo Vault, POP 2 are priced above their average pull", () => {
  for (const id of ["2022swsh", "2023sv", "promovault", "pop2", "ex5"]) assert.ok(stats[id].ev < stats[id].price, id);
});
test("Hidden Legends Plusle-style reverse-holo commons are capped", () => {
  assert.equal(capLowRarity(76.55, "Common", "ex5", false), 3);
  assert.equal(capLowRarity(40, "Uncommon", "ex5", false), 5);
  assert.equal(capLowRarity(76.55, "Rare Holo", "ex5", false), 76.55);
});
test("vintage commons get more headroom; 1st Edition triples it", () => {
  assert.equal(rarityCeiling("Common", "base1", false), 8);
  assert.equal(rarityCeiling("Common", "base1", true), 24);
  assert.equal(capLowRarity(9, "Common", "base1", false), 8);
});
test("unpriced cards get a rarity floor, never ten cents", () => {
  assert.ok(unpricedFloor(10) >= 0.25 && unpricedFloor(78) >= 8 && unpricedFloor(95) >= 25);
});
test("selling pays 85-90% of market value", () => {
  assert.ok(SELL_RATE >= 0.85 && SELL_RATE <= 0.9);
});
