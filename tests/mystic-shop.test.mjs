import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { MYSTIC_PACKS, MYSTIC_SELL_RATE, MYSTIC_SUSPECT_IDS, preparePool,
  decodeLitePool, mysticSellBack, tierEV, packFloor, packCeiling, chaseCards }
  from "../shared/mystic-packs.js";
import { validateRip, ANNOUNCE_BANDS } from "../worker/mystic-rips.js";

const lite = JSON.parse(fs.readFileSync(new URL("../data/mystic-pools-lite.json", import.meta.url), "utf8"));
const pool = preparePool(decodeLitePool(lite.rows));
const cleanText = (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

test("sell-back is 90% of slabbed value", () => {
  assert.equal(MYSTIC_SELL_RATE, 0.9);
  assert.equal(mysticSellBack(450), 405);
  assert.equal(mysticSellBack(0), 0);
});

test("real per-tier EV published for every pack and style, High honest at top", () => {
  for (const p of MYSTIC_PACKS) for (const style of ["normal", "high"]) {
    const ev = tierEV(p, style);
    assert.ok(ev > 90 && ev < 101, `${p.id} ${style} EV ${ev}`);
  }
  const god = MYSTIC_PACKS.find((p) => p.id === "god");
  assert.ok(tierEV(god, "high") < 93, "god high EV shows pool-ceiling drag");
  assert.ok(tierEV(god, "normal") > 99);
});

test("floor and ceiling per style; ceiling never above real pool max", () => {
  const god = MYSTIC_PACKS.find((p) => p.id === "god");
  assert.equal(packFloor(god, "normal"), 650);
  assert.equal(packFloor(god, "high"), 350);
  assert.equal(packCeiling(god, "high", pool), 36800);
  const spark = MYSTIC_PACKS[0];
  assert.equal(packFloor(spark, "normal"), 3.25);
  assert.equal(packCeiling(spark, "normal", pool), 200);
});

test("suspect $5,994 XY promos excluded from pool and chase display", () => {
  assert.ok(pool.every((e) => !MYSTIC_SUSPECT_IDS.has(e.id)));
  for (const p of MYSTIC_PACKS) for (const style of ["normal", "high"]) {
    const chase = chaseCards(pool, p, style, 4);
    assert.ok(chase.every((c) => c.image && c.slabValue > 0));
    assert.ok(chase.every((c) => !MYSTIC_SUSPECT_IDS.has(c.id)));
  }
  const godChase = chaseCards(pool, MYSTIC_PACKS[9], "normal", 4);
  assert.ok(godChase.length >= 1 && godChase[0].slabValue >= 5000);
});

test("lite pool decodes to the same real pool, sorted by preparePool", () => {
  assert.ok(pool.length > 15000, "pool " + pool.length);
  for (let i = 1; i < pool.length; i++) assert.ok(pool[i].value >= pool[i - 1].value);
});

test("feed validation accepts real rips, rejects fake values/packs/bands", () => {
  const ok = validateRip({ pack: "vault", style: "normal", band: "Stock", grade: "9.5",
    cardId: "sv3-125", cardName: "Charizard ex", slabValue: 380 }, cleanText);
  assert.equal(ok.packName, "Vault Pack");
  assert.equal(ok.slabValue, 380);
  assert.equal(validateRip({ pack: "nope", style: "normal", band: "Stock", grade: "9",
    cardName: "X", slabValue: 10 }, cleanText), null);
  assert.equal(validateRip({ pack: "spark", style: "normal", band: "Stock", grade: "9",
    cardName: "X", slabValue: 99999 }, cleanText), null);
  assert.equal(validateRip({ pack: "god", style: "high", band: "God pull", grade: "PRISTINE",
    cardName: "Mewtwo Star", slabValue: 36800 }, cleanText).slabValue, 36800);
  assert.equal(validateRip({ pack: "god", style: "high", band: "God pull", grade: "11",
    cardName: "X", slabValue: 30000 }, cleanText), null);
  assert.deepEqual([...ANNOUNCE_BANDS], ["Showcase", "Grail", "God pull"]);
});

test("shop assets wired: index hooks + build-cf static list", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /mystic-shop\.css/);
  assert.match(html, /shared\/mystic-packs\.js/);
  assert.match(html, /mystic-shop\.js/);
  const build = fs.readFileSync(new URL("../scripts/build-cf.mjs", import.meta.url), "utf8");
  for (const f of ["mystic-shop.js", "mystic-shop.css", "data/mystic-pools-lite.json", "shared/mystic-packs.js"])
    assert.ok(build.includes(f), "build-cf missing " + f);
});
