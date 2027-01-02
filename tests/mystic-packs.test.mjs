import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { MYSTIC_PACKS, MYSTIC_BANDS, MYSTIC_GRADES, bandTableEV, rollBand, preparePool, drawMysticPack, poolCeiling } from "../shared/mystic-packs.js";

const data = JSON.parse(fs.readFileSync(new URL("../data/mystic-pools.json", import.meta.url), "utf8"));
const pool = preparePool(data.entries);

let seed = 42;
const rng = () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test("10 value tiers from $5 to $1000 GOD PACK", () => {
  assert.equal(MYSTIC_PACKS.length, 10);
  assert.deepEqual(MYSTIC_PACKS.map((p) => p.price), [5, 10, 25, 50, 100, 150, 250, 400, 650, 1000]);
});

test("band chances sum to 1 and bands are ordered/contiguous-ish", () => {
  for (const style of ["normal", "high"]) {
    const { bands } = MYSTIC_BANDS[style];
    const sum = bands.reduce((a, b) => a + b.chance, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, style + " sum " + sum);
    for (let i = 1; i < bands.length; i++) assert.ok(bands[i].lo >= bands[i - 1].hi, style + " band order");
    assert.equal(rollBand(style, () => 0).name, "Stock");
    assert.equal(rollBand(style, () => 0.99999).name, "God pull");
  }
});

test("analytic EV: normal ~99% of price, high ~95%", () => {
  assert.ok(Math.abs(bandTableEV("normal") - 0.99) < 0.02, "normal EV " + bandTableEV("normal"));
  assert.ok(Math.abs(bandTableEV("high") - 0.95) < 0.02, "high EV " + bandTableEV("high"));
});

test("grade multipliers match spec and weights sum to 1", () => {
  assert.deepEqual(MYSTIC_GRADES.map((g) => [g.grade, g.mult]),
    [["8", 1.1], ["9", 1.45], ["9.5", 1.8], ["10", 2.5], ["PRISTINE", 4]]);
  assert.ok(Math.abs(MYSTIC_GRADES.reduce((a, g) => a + g.weight, 0) - 1) < 1e-9);
});

test("pool is real priced cards, sorted, no invented values", () => {
  assert.ok(pool.length > 5000, "pool size " + pool.length);
  for (let i = 1; i < pool.length; i++) assert.ok(pool[i].value >= pool[i - 1].value);
  assert.ok(pool.every((e) => e.id && e.name && e.value >= 0.4));
  const ceil = poolCeiling(pool);
  assert.ok(ceil.slabValue > 10000, "ceiling $" + ceil.slabValue);
});

test("draws land in band at low/mid tiers; slab value = raw x grade mult", () => {
  for (const pack of MYSTIC_PACKS.filter((p) => p.price <= 250)) {
    for (const style of ["normal", "high"]) {
      let inBand = 0;
      const N = 3000;
      for (let i = 0; i < N; i++) {
        const d = drawMysticPack(pack, style, pool, rng);
        assert.ok(Math.abs(d.slabValue - d.rawValue * d.gradeMult) < 0.02);
        if (d.inBand) {
          inBand++;
          assert.ok(d.slabValue >= d.bandLo - 0.01 && d.slabValue <= d.bandHi + 0.01,
            `${pack.id} ${style} ${d.band} slab $${d.slabValue} outside $${d.bandLo}-$${d.bandHi}`);
        }
      }
      assert.ok(inBand / N > 0.98, `${pack.id} ${style} inBand ${(inBand / N * 100).toFixed(2)}%`);
    }
  }
});

test("simulated EV/median/floor stay in spec bounds (normal)", () => {
  for (const pack of MYSTIC_PACKS) {
    const vals = [];
    const N = 20000;
    for (let i = 0; i < N; i++) vals.push(drawMysticPack(pack, "normal", pool, rng).slabValue / pack.price);
    vals.sort((a, b) => a - b);
    const ev = vals.reduce((a, b) => a + b, 0) / N;
    const med = vals[N >> 1];
    assert.ok(ev > 0.9 && ev < 1.08, `$${pack.price} EV ${(ev * 100).toFixed(1)}%`);
    assert.ok(med > 0.65 && med < 1.0, `$${pack.price} median ${(med * 100).toFixed(1)}%`);
    assert.ok(vals[0] >= 0.5, `$${pack.price} floor ${(vals[0] * 100).toFixed(1)}%`);
  }
});
