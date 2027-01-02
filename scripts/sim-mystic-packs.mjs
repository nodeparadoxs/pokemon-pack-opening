/* Simulate Mystic mystery packs against the real priced pool.
   Usage: node scripts/sim-mystic-packs.mjs [drawsPerTier] [seed]
   Reports per tier/style: EV%, median%, floor, % at/above price,
   band hit rates vs published %, grade mix, unfillable-band rate. */
import fs from "node:fs";
import { MYSTIC_PACKS, MYSTIC_BANDS, MYSTIC_GRADES, bandTableEV, preparePool, drawMysticPack, poolCeiling } from "../shared/mystic-packs.js";

const DRAWS = Number(process.argv[2]) || 50000;
let seed = Number(process.argv[3]) || 20270102;
const rng = () => { // mulberry32, reproducible
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const data = JSON.parse(fs.readFileSync(new URL("../data/mystic-pools.json", import.meta.url), "utf8"));
const pool = preparePool(data.entries);
console.log(`pool: ${pool.length} priced entries, generated ${data.generated}`);
const ceil = poolCeiling(pool);
console.log(`pool ceiling: ${ceil.card.name} (${ceil.card.id}, ${ceil.card.finish}${ceil.card.firstEdition ? " 1st" : ""}) raw $${ceil.card.value} -> PRISTINE slab $${ceil.slabValue}`);
for (const style of ["normal", "high"]) console.log(`analytic ${style} EV: ${(bandTableEV(style) * 100).toFixed(1)}% of price`);

for (const style of ["normal", "high"]) {
  console.log(`\n=== ${style.toUpperCase()} (${DRAWS} draws/tier) ===`);
  console.log("price | EV% | median% | floor$ | >=price% | unfilled% | band hit% (published%)");
  for (const pack of MYSTIC_PACKS) {
    const vals = [];
    const bandHits = {}, grades = {};
    let unfilled = 0;
    for (let i = 0; i < DRAWS; i++) {
      const d = drawMysticPack(pack, style, pool, rng);
      vals.push(d.slabValue / pack.price);
      bandHits[d.band] = (bandHits[d.band] || 0) + 1;
      grades[d.grade] = (grades[d.grade] || 0) + 1;
      if (!d.inBand) unfilled++;
    }
    vals.sort((a, b) => a - b);
    const ev = vals.reduce((a, b) => a + b, 0) / vals.length;
    const med = vals[Math.floor(vals.length / 2)];
    const floor = vals[0] * pack.price;
    const ge = vals.filter((v) => v >= 1).length / vals.length;
    const bands = MYSTIC_BANDS[style].bands
      .map((b) => `${b.name} ${(((bandHits[b.name] || 0) / DRAWS) * 100).toFixed(2)} (${(b.chance * 100).toFixed(2)})`)
      .join(" · ");
    console.log(`$${pack.price} ${pack.name} | ${(ev * 100).toFixed(1)} | ${(med * 100).toFixed(1)} | $${floor.toFixed(2)} | ${(ge * 100).toFixed(1)} | ${((unfilled / DRAWS) * 100).toFixed(3)} | ${bands}`);
    if (pack.price === 1000) {
      console.log("  grade mix:", MYSTIC_GRADES.map((g) => `${g.grade} ${(((grades[g.grade] || 0) / DRAWS) * 100).toFixed(1)}%`).join(" · "));
    }
  }
}
