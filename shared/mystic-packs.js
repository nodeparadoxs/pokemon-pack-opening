/* Mystic-style mystery pack engine (pass 1, 2027-01-02 — not wired into UI).
   Spec: workspace/goals/pok-mon-pack-opening-site/files/mystic-pack-shop-spec.md

   Packs are pure value tiers (Michael, 2027-01-02: no themed/type packs —
   "just values is how we should do it"). One shared pool of priced cards
   serves all 10 tiers; the band roll decides the slabbed value range and
   any card whose raw value x grade multiplier lands in the band can appear.

   Draw order is the economy guardrail: band first, then a card+grade
   combination whose slabbed value lands in the band. Grade is never rolled
   independently on top of a band-drawn card (that would multiply EV ~1.7x).

   Pool entries: { id, name, setId, rarity, finish, firstEdition, value, image }
   where value is the raw USD market value from the site's pricing logic
   (shared/market.js priceFromCardDetail + shared/pricing.js caps), baked
   into data/mystic-pools.json by scripts/build-mystic-pools.mjs. */

export const MYSTIC_PACKS = [
  { id: "spark",    price: 5,    name: "Spark Pack" },
  { id: "bronze",   price: 10,   name: "Bronze Pack" },
  { id: "silver",   price: 25,   name: "Silver Pack" },
  { id: "gold",     price: 50,   name: "Gold Pack" },
  { id: "platinum", price: 100,  name: "Platinum Pack" },
  { id: "diamond",  price: 150,  name: "Diamond Pack" },
  { id: "elite",    price: 250,  name: "Elite Pack" },
  { id: "vault",    price: 400,  name: "Vault Pack" },
  { id: "grail",    price: 650,  name: "Grail Pack" },
  { id: "god",      price: 1000, name: "GOD PACK" },
];

/* Band tables, value range as a multiple of pack price P.
   skew: target value inside the band is lo*(hi/lo)^(u^skew), u uniform.
   Normal skew 1.7 targets EV ~0.99P; High skew 0.85 targets ~0.95P with
   a lower floor and roughly double the chase ceiling. */
export const MYSTIC_BANDS = {
  normal: {
    skew: 1.7,
    bands: [
      { name: "Stock",    chance: 0.70,   lo: 0.65, hi: 1.0 },
      { name: "Select",   chance: 0.20,   lo: 1.0,  hi: 1.3 },
      { name: "Hit",      chance: 0.07,   lo: 1.3,  hi: 2.2 },
      { name: "Showcase", chance: 0.025,  lo: 2.2,  hi: 5 },
      { name: "Grail",    chance: 0.0045, lo: 5,    hi: 15 },
      { name: "God pull", chance: 0.0005, lo: 15,   hi: 40 },
    ],
  },
  high: {
    skew: 0.85,
    bands: [
      { name: "Stock",    chance: 0.80,   lo: 0.35, hi: 0.9 },
      { name: "Select",   chance: 0.12,   lo: 0.9,  hi: 1.4 },
      { name: "Hit",      chance: 0.05,   lo: 1.4,  hi: 3 },
      { name: "Showcase", chance: 0.025,  lo: 3,    hi: 8 },
      { name: "Grail",    chance: 0.0045, lo: 8,    hi: 25 },
      { name: "God pull", chance: 0.0005, lo: 25,   hi: 60 },
    ],
  },
};

/* RB Grading slab grades. Multipliers extend shared/grading.js
   GRADE_MULTIPLIERS (10=2.5, 9.5=1.8, 9=1.45, 8=1.08 there; spec sets
   8=1.1 and adds PRISTINE=4). Weights are the displayed grade mix; the
   card's raw value absorbs the multiplier so band value is unchanged. */
export const MYSTIC_GRADES = [
  { grade: "8",        mult: 1.1, weight: 0.30 },
  { grade: "9",        mult: 1.45, weight: 0.35 },
  { grade: "9.5",      mult: 1.8, weight: 0.20 },
  { grade: "10",       mult: 2.5, weight: 0.13 },
  { grade: "PRISTINE", mult: 4,   weight: 0.02 },
];

const round2 = (n) => Math.round(n * 100) / 100;

/* Analytic EV of a band table under the skew target distribution,
   by numeric integration. Returns EV as a multiple of price. */
export function bandTableEV(style) {
  const { bands, skew } = MYSTIC_BANDS[style];
  let ev = 0;
  const N = 2000;
  for (const b of bands) {
    let mean = 0;
    for (let i = 0; i < N; i++) {
      const u = (i + 0.5) / N;
      mean += b.lo * Math.pow(b.hi / b.lo, Math.pow(u, skew));
    }
    ev += b.chance * (mean / N);
  }
  return ev;
}

export function rollBand(style, rng = Math.random) {
  const { bands } = MYSTIC_BANDS[style];
  let u = rng();
  for (const b of bands) {
    if (u < b.chance) return b;
    u -= b.chance;
  }
  return bands[bands.length - 1];
}

function rollGrade(rng) {
  let u = rng();
  for (const g of MYSTIC_GRADES) {
    if (u < g.weight) return g;
    u -= g.weight;
  }
  return MYSTIC_GRADES[MYSTIC_GRADES.length - 1];
}

/* Sort pool entries by raw value once; draws binary-search this array. */
/* Four XY promos price at an identical $5,994 in TCGdex (xyp-XY101/107/
   125/192) — a product-mapping quirk, not four real markets. Excluded
   from the pool entirely until sanity-checked, so they never show as
   chase cards or land as pulls at a fake value. */
export const MYSTIC_SUSPECT_IDS = new Set(["xyp-XY101", "xyp-XY107", "xyp-XY125", "xyp-XY192"]);

export function preparePool(entries) {
  return [...entries]
    .filter((e) => e && Number(e.value) > 0 && !MYSTIC_SUSPECT_IDS.has(e.id))
    .sort((a, b) => a.value - b.value);
}

function nearestIndex(pool, target) {
  let lo = 0, hi = pool.length - 1;
  if (target <= pool[0].value) return 0;
  if (target >= pool[hi].value) return hi;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pool[mid].value < target) lo = mid + 1; else hi = mid;
  }
  return Math.abs(pool[lo].value - target) < Math.abs(pool[lo - 1].value - target) ? lo : lo - 1;
}

/* Draw one mystery pack.
   pack: entry from MYSTIC_PACKS (or {price}); style: "normal" | "high";
   pool: preparePool() output; rng: () => [0,1).
   Returns { pack, style, band, grade, card, rawValue, slabValue, inBand }.
   inBand is false only when the real pool cannot fill the band (e.g. a
   $1,000 God pull above the pool's slabbed ceiling) — the nearest real
   card is returned and flagged, never a faked value. */
export function drawMysticPack(pack, style, pool, rng = Math.random) {
  if (!pool || !pool.length) throw new Error("drawMysticPack: empty pool");
  const P = pack.price;
  const band = rollBand(style, rng);
  const { skew } = MYSTIC_BANDS[style];
  const targetMult = band.lo * Math.pow(band.hi / band.lo, Math.pow(rng(), skew));
  const target = targetMult * P;

  /* Try the rolled grade first, then the others: a band is only unfillable
     if no card+grade combination in the whole pool lands inside it. */
  const first = rollGrade(rng);
  const gradeOrder = [first, ...MYSTIC_GRADES.filter((g) => g !== first)];
  let best = null;
  for (const g of gradeOrder) {
    const idx = nearestIndex(pool, target / g.mult);
    /* Look at a small window around the nearest raw value and pick
       randomly among in-band candidates near the target, so the same
       card doesn't repeat every draw. */
    const window = [];
    for (let i = Math.max(0, idx - 12); i <= Math.min(pool.length - 1, idx + 12); i++) {
      const slab = pool[i].value * g.mult;
      if (slab >= band.lo * P && slab <= band.hi * P) window.push(pool[i]);
    }
    if (window.length) {
      window.sort((a, b) => Math.abs(a.value * g.mult - target) - Math.abs(b.value * g.mult - target));
      const near = window.slice(0, Math.min(6, window.length));
      const card = near[Math.floor(rng() * near.length)];
      return finish(pack, style, band, g, card, true);
    }
    const card = pool[idx];
    const slab = card.value * g.mult;
    if (!best || Math.abs(Math.log(slab / target)) < Math.abs(Math.log(best.slab / target))) {
      best = { g, card, slab };
    }
  }
  return finish(pack, style, band, best.g, best.card, false);
}

function finish(pack, style, band, g, card, inBand) {
  return {
    pack: pack.id, price: pack.price, style,
    band: band.name, bandLo: band.lo * pack.price, bandHi: band.hi * pack.price,
    grade: g.grade, gradeMult: g.mult,
    card, rawValue: round2(card.value),
    slabValue: round2(card.value * g.mult),
    inBand,
  };
}

/* Highest slabbed value the pool can actually produce, and the card. */
export function poolCeiling(pool) {
  const top = pool[pool.length - 1];
  const g = MYSTIC_GRADES[MYSTIC_GRADES.length - 1];
  return { card: top, grade: g.grade, slabValue: round2(top.value * g.mult) };
}

/* Sell-back: 90% of SLABBED value (spec — the house edge lives here,
   not in dud pulls). Paid binder grading keeps the old 88%-of-raw. */
export const MYSTIC_SELL_RATE = 0.9;
export const mysticSellBack = (slabValue) => round2((Number(slabValue) || 0) * MYSTIC_SELL_RATE);

/* Real per-tier EV% from the pass-1 simulation (50k draws/tier/style,
   scripts/sim-mystic-packs.mjs, 2027-01-02). Shown on the odds sheet —
   High at $400+ honestly reads 92-93% because chase bands hit the real
   pool ceiling; Michael chose showing real EV over capping High. */
export const MYSTIC_TIER_EV = {
  normal: { spark: 99.5, bronze: 99.4, silver: 99.8, gold: 99.5, platinum: 99.8, diamond: 99.0, elite: 99.4, vault: 100.2, grail: 99.5, god: 99.3 },
  high:   { spark: 94.5, bronze: 94.8, silver: 95.2, gold: 95.6, platinum: 95.0, diamond: 94.8, elite: 94.7, vault: 93.2, grail: 92.0, god: 92.2 },
};
export const tierEV = (pack, style) => (MYSTIC_TIER_EV[style] || {})[pack.id] ?? null;
export const packFloor = (pack, style) => round2(MYSTIC_BANDS[style].bands[0].lo * pack.price);
export const packCeiling = (pack, style, pool) => {
  const bands = MYSTIC_BANDS[style].bands;
  const bandHi = bands[bands.length - 1].hi * pack.price;
  return pool && pool.length ? Math.min(bandHi, poolCeiling(pool).slabValue) : bandHi;
};

/* Chase cards pictured on the odds sheet: highest-value pool cards that
   can actually land in this pack's top bands (slabbed at grade 10),
   pictured with that slabbed value. Suspects are already out of pool. */
export function chaseCards(pool, pack, style, n = 4) {
  if (!pool || !pool.length) return [];
  const bands = MYSTIC_BANDS[style].bands;
  const lo = bands[bands.length - 2].lo * pack.price; // Grail band floor
  const seen = new Set();
  const out = [];
  for (let i = pool.length - 1; i >= 0 && out.length < n; i--) {
    const e = pool[i];
    if (!e.image || seen.has(e.id)) continue;
    const slab10 = round2(e.value * 2.5);
    if (slab10 < lo) break;
    seen.add(e.id);
    out.push({ ...e, slabValue: slab10, grade: "10" });
  }
  return out;
}

/* Lite pool wire format (data/mystic-pools-lite.json): arrays instead of
   objects, ~half the bytes; UI lazy-loads it so first paint stays light.
   [id, name, setId, rarity, finish, firstEdition, value, image] */
export function decodeLitePool(rows) {
  return (rows || []).map((r) => ({
    id: r[0], name: r[1], setId: r[2], rarity: r[3], finish: r[4],
    firstEdition: !!r[5], value: r[6], image: r[7] || null,
  }));
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOMystic = { MYSTIC_PACKS, MYSTIC_BANDS, MYSTIC_GRADES, MYSTIC_SELL_RATE,
    MYSTIC_TIER_EV, MYSTIC_SUSPECT_IDS, bandTableEV, rollBand, preparePool,
    drawMysticPack, poolCeiling, mysticSellBack, tierEV, packFloor,
    packCeiling, chaseCards, decodeLitePool };
}
