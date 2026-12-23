// Market-accurate pricing (2026-12-23): real TCGplayer market value shows.
// Fixtures are live TCGdex payloads captured 2026-12-23. Big numbers are
// dopamine — caps survive only for demonstrably broken data.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { priceFromCardDetail } from "../shared/market.js";

const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
function slice(start, end) {
  const a = app.indexOf(start), b = app.indexOf(end, a);
  assert.ok(a >= 0 && b > a, "slice " + start);
  return app.slice(a, b);
}
const code = [
  slice("/* Pure: TCGdex variants_detailed", "const isVintageSetId"),
  "globalThis.__x = { priceFromVariants, capLowRarity, rarityCeiling };",
].join("\n");
const ctx = vm.createContext({ console, Math, Set, Map, JSON, Object, Array, String, Number, Boolean, RegExp, Error });
vm.runInContext(code, ctx);
const { priceFromVariants } = ctx.__x;

const v = (tcgplayer, cardmarket) => [{ pricing: { tcgplayer, cardmarket } }];

test("Southern Islands reverse Mew prices at market, not $8", () => {
  const variants = v(
    { "reverse-holofoil": { marketPrice: 694.68, midPrice: 729.99, lowPrice: 492 } },
    { trend: 1033.68, "trend-holo": 72.02, avg: 575 });
  assert.equal(priceFromVariants(variants, "reverse", false, true, "Common", "si1"), 694.68);
  assert.equal(priceFromCardDetail({ variants_detailed: variants }, "reverse"), 694.68);
});

test("Jungle Snorlax: 1st Edition ~$560 market, Unlimited ~$191", () => {
  const variants = v({
    "1st-edition-holofoil": { marketPrice: 559.74, midPrice: 368.34, lowPrice: 325 },
    "unlimited-holofoil": { marketPrice: 191.04, midPrice: 176.95, lowPrice: 80 },
  }, { trend: 53.38, "trend-holo": 15.66 });
  assert.equal(priceFromVariants(variants, "holo", true, true, "Rare", "base2"), 559.74);
  assert.equal(priceFromVariants(variants, "holo", false, true, "Rare", "base2"), 191.04);
  assert.equal(priceFromCardDetail({ variants_detailed: variants }, "holo", true), 559.74);
});

test("LC reverse common (Potion $103.66) and EX reverse common (Plusle $219.99) show real", () => {
  const potion = v(
    { normal: { marketPrice: 0.31, midPrice: 0.3 }, "reverse-holofoil": { marketPrice: 103.66, midPrice: 96.88, lowPrice: 86.69 } },
    { trend: 0.12, "trend-holo": 38.85 });
  assert.equal(priceFromVariants(potion, "reverse", false, true, "Common", "lc"), 103.66);
  assert.equal(priceFromVariants(potion, "normal", false, true, "Common", "lc"), 0.31);
  const plusle = v(
    { normal: { marketPrice: 41.47, midPrice: 41.2, lowPrice: 25.3 }, "reverse-holofoil": { marketPrice: 219.99, midPrice: 412.49, lowPrice: 224.99 } },
    { trend: 14.61, "trend-holo": 32.49 });
  assert.equal(priceFromVariants(plusle, "reverse", false, false, "Common", "ex5"), 219.99);
  // Plain Plusle is corroborated by its own mid: real number, no $3 ceiling.
  assert.equal(priceFromVariants(plusle, "normal", false, false, "Common", "ex5"), 41.47);
});

test("thin spike still capped: market absurd vs its own mid", () => {
  const thin = v({ "reverse-holofoil": { marketPrice: 76.55, midPrice: 9.5, lowPrice: 8 } },
    { trend: 2, "trend-holo": 3 });
  assert.equal(priceFromVariants(thin, "reverse", false, false, "Common", "ex5"), 9.5);
  const thinPlain = v({ normal: { marketPrice: 76.55, midPrice: 9.5, lowPrice: 8 } }, { trend: 2 });
  // mid fallback $9.50, then uncorroborated plain-bulk backstop $3.
  assert.equal(priceFromVariants(thinPlain, "normal", false, false, "Common", "ex5"), 3);
});

test("normal finish never inherits holo price", () => {
  const variants = v({
    normal: { marketPrice: 2.5, midPrice: 3 },
    holofoil: { marketPrice: 180, midPrice: 190 },
  }, { trend: 107, "trend-holo": 150 }); // McDonald's-style CM plain-trend blowout
  assert.equal(priceFromVariants(variants, "normal", false, false, "Rare", "2022swsh"), 2.5);
  // No TCGplayer normal at all: CM fill is capped at the holo trend, not EUR107.
  const cmOnly = v({ holofoil: { marketPrice: 180, midPrice: 190 } }, { trend: 107, "trend-holo": 4 });
  assert.equal(priceFromVariants(cmOnly, "normal", false, false, "Common", "2022swsh"), 3);
});

test("Cardmarket never caps a real TCGplayer market; fills foil gaps", () => {
  // LC Charizard reverse: TCGplayer market null, CM trend-holo EUR2978.70.
  const lcZard = v(
    { holofoil: { marketPrice: 899.99, midPrice: 896 }, "reverse-holofoil": { marketPrice: null, midPrice: 4799.99 } },
    { trend: 302.01, "trend-holo": 2978.7 });
  assert.equal(priceFromVariants(lcZard, "reverse", false, true, "Holo Rare", "lc"), 3217);
  assert.equal(priceFromVariants(lcZard, "holo", false, true, "Holo Rare", "lc"), 899.99);
  assert.equal(priceFromCardDetail({ variants_detailed: lcZard }, "reverse"), 3217);
});

test("modern bulk stays bulk; vintage plain common real price shows", () => {
  const bulk = v({ normal: { marketPrice: 0.23, midPrice: 0.25 }, "reverse-holofoil": { marketPrice: 0.61, midPrice: 0.7 } },
    { trend: 0.02, "trend-holo": 0.15 });
  assert.equal(priceFromVariants(bulk, "reverse", false, false, "Uncommon", "swsh12"), 0.61);
  const pika = v({ normal: { marketPrice: 4.85, midPrice: 5.14, lowPrice: 1.93 } }, { trend: 6.92, "trend-holo": 36.37 });
  assert.equal(priceFromVariants(pika, "normal", false, true, "Common", "base1"), 4.85);
});
