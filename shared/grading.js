/* In-game grading — RipBooster Grading black/gold slabs (2026-12-23, Michael).
   Pure logic shared by browser (window.PPOGrading), Worker (leaderboard /
   market valuation parity + grade-claim verification) and Node tests.
   No DOM, no storage, no fetch.

   Hidden condition is DETERMINISTIC per card copy: seeded by uid+cardId,
   so the same copy always grades the same and the Worker can recompute a
   claimed grade server-side. Anti-cheat limit (same as battle draws):
   uids are client-generated, so a save editor could grind uids offline
   for a pristine seed; leaderboard plausibility caps bound the damage.

   Subgrades: Centering 35% / Corners 25% / Edges 20% / Surface 20%,
   each 6-10 in 0.5 steps, correlated through a latent per-copy quality
   (that's what makes all-10 PRISTINE possible at ~0.9% modern instead
   of the ~0.1% independent subgrades would give). Overall = weighted
   mean capped at lowest subgrade + 1, rounded to 0.5. Vintage/WOTC
   copies grade harsher. Sim (50k, tests/grading.test.mjs):
     modern : 10 ≈5.0%  9.5 ≈24%  9 ≈35%  8.5 ≈20%  ≤8 ≈16%  pristine ≈0.9%
     vintage: 10 ≈2.0%  9.5 ≈17%  9 ≈35%  8.5 ≈23%  ≤8 ≈23%  pristine ≈0.1%
   E[multiplier] ≈1.47 modern / 1.38 vintage, so at the $50 fee the
   expected-value breakeven raw price is ~$106 modern / ~$131 vintage.
   ECONOMY (2026-12-23, Michael): the grade premium is COLLECTOR value.
   Leaderboard net worth and sell-to-system pay on RAW value only —
   grading never prints system cash or board score. The premium is real
   only player-to-player in the Free Market (listings/offers/wants/bots)
   and as display value in Binder/Glass Case/showcase. */
export const GRADE_FEE = 50;
export const GRADE_WAIT_MS = 15000; // 15s scan, survives reload via readyAt
export const GRADE_ANNOUNCE_MIN = 9.5; // 9.5+ reveals announce in global chat
export const shouldAnnounceGrade = (g) => !!g && Number(g.overall) >= GRADE_ANNOUNCE_MIN;
export const SUBGRADE_WEIGHTS = { centering: 0.35, corners: 0.25, edges: 0.20, surface: 0.20 };
export const SUBGRADE_KEYS = ["centering", "corners", "edges", "surface"];
export const GRADE_MULTIPLIERS = [
  [10, 2.5], [9.5, 1.8], [9, 1.45], [8.5, 1.2], [8, 1.08], [7.5, 1.02], [7, 1],
];
export function gradeMultiplier(overall) {
  const g = Number(overall);
  if (!Number.isFinite(g)) return 1;
  for (const [min, mult] of GRADE_MULTIPLIERS) if (g >= min) return mult;
  return 0.9; // below 7: the slab is a warning label
}
export const gradedValue = (rawValue, overall) =>
  Math.round((Number(rawValue) || 0) * gradeMultiplier(overall) * 100) / 100;
export function gradeLabel(overall, pristine) {
  if (pristine) return "PRISTINE";
  const g = Number(overall);
  if (g >= 10) return "GEM MINT";
  if (g >= 9.5) return "GEM MINT+";
  if (g >= 9) return "MINT";
  if (g >= 8.5) return "NM-MT+";
  if (g >= 8) return "NM-MT";
  if (g >= 7.5) return "NM+";
  if (g >= 7) return "NM";
  return "EX";
}
/* WOTC + e-Card era copies have lived a life. Serie ids from data/sets.json. */
export const VINTAGE_SERIES = new Set(["base", "gym", "neo", "lc", "ecard"]);
export const isVintageSerie = (serie) => VINTAGE_SERIES.has(String(serie || ""));

/* FNV-1a + mulberry32: tiny, stable across JS engines (Math.imul only). */
export function gradeSeed(uid, cardId) {
  const s = String(uid || "") + "|" + String(cardId || "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clampSub = (v) => Math.max(6, Math.min(10, Math.round(v * 2) / 2));

/* The hidden condition of one copy. vintage=true shifts the latent
   quality down and raises the one-flaw chance. */
export function gradeForCopy(uid, cardId, vintage = false) {
  const r = mulberry32(gradeSeed(uid, cardId));
  const u = r();
  let m = u < 0.08 ? 9.9 : u < 0.33 ? 9.5 : u < 0.68 ? 9.1 : u < 0.88 ? 8.6 : 8.0;
  if (vintage) m -= 0.25;
  const sd = vintage ? 0.48 : 0.40;
  const subs = SUBGRADE_KEYS.map(() => {
    const noise = ((r() + r() + r() - 1.5) / 1.5) * sd * 1.7;
    return clampSub(m + noise - (vintage ? 0 : 0.1)); // tuned offsets, see header sim
  });
  if (r() < (vintage ? 0.09 : 0.06)) { // one honest flaw
    const j = Math.floor(r() * 4);
    subs[j] = Math.max(6, subs[j] - (1.5 + Math.floor(r() * 4) * 0.5));
  }
  const sub = {};
  SUBGRADE_KEYS.forEach((k, i) => { sub[k] = subs[i]; });
  const weighted = SUBGRADE_KEYS.reduce((a, k) => a + sub[k] * SUBGRADE_WEIGHTS[k], 0);
  const capped = Math.min(weighted, Math.min(...subs) + 1);
  const overall = Math.max(6, Math.min(10, Math.round(capped * 2) / 2));
  const pristine = subs.every((s) => s === 10);
  return { overall, sub, pristine, label: gradeLabel(overall, pristine),
    cert: gradeSeed(uid, cardId).toString(16).padStart(8, "0").toUpperCase() };
}

/* TAG-style report notes, deterministic from the same seed (separate
   stream so note wording never perturbs the grade rolls). */
const CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"];
const EDGES = ["top edge", "left edge", "right edge", "bottom edge"];
export function gradeNotes(uid, cardId, grade) {
  const r = mulberry32(gradeSeed(uid, cardId) ^ 0x9e3779b9);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const sub = (grade && grade.sub) || {};
  const notes = {};
  { // centering: derive a plausible L/R + T/B split from the score
    const s = sub.centering;
    if (s >= 10) notes.centering = "50/50 both ways — dead centered";
    else if (s >= 9.5) notes.centering = pick(["52/48 left/right, 51/49 top/bottom", "51/49 left/right, near-perfect top/bottom"]);
    else if (s >= 9) notes.centering = pick(["55/45 left/right, slight top-heavy", "54/46 left/right, 53/47 top/bottom"]);
    else if (s >= 8.5) notes.centering = pick(["58/42 left/right, top-heavy", "57/43 left/right, bottom-heavy"]);
    else if (s >= 8) notes.centering = pick(["60/40 left/right, noticeably off-center", "59/41 top/bottom, left-heavy"]);
    else notes.centering = pick(["65/35 left/right — visibly off-center", "63/37 top/bottom, heavy shift"]);
  }
  { const s = sub.corners;
    if (s >= 10) notes.corners = "no flaws detected — four sharp corners";
    else if (s >= 9.5) notes.corners = pick(["one corner micro-touch under magnification", "near-sharp, faint factory fuzz " + pick(CORNERS)]);
    else if (s >= 9) notes.corners = pick(["light touch " + pick(CORNERS), "tiny whitening speck " + pick(CORNERS)]);
    else if (s >= 8.5) notes.corners = pick(["light whitening " + pick(CORNERS), "soft corner " + pick(CORNERS)]);
    else if (s >= 8) notes.corners = pick(["whitening " + pick(CORNERS) + ", slight rounding", "two corners show light wear"]);
    else notes.corners = pick(["rounded " + pick(CORNERS) + " corner with whitening", "corner wear on three corners"]);
  }
  { const s = sub.edges;
    if (s >= 10) notes.edges = "no flaws detected — clean edges all around";
    else if (s >= 9.5) notes.edges = pick(["one micro chip on the " + pick(EDGES), "factory edge roughness, " + pick(EDGES)]);
    else if (s >= 9) notes.edges = pick(["faint edge whitening, " + pick(EDGES), "light silvering starting on the " + pick(EDGES)]);
    else if (s >= 8.5) notes.edges = pick(["edge whitening along the " + pick(EDGES), "small chips on the " + pick(EDGES)]);
    else if (s >= 8) notes.edges = pick(["visible chipping, " + pick(EDGES), "whitening on two edges"]);
    else notes.edges = pick(["heavy edge wear, " + pick(EDGES) + " worst", "chips and whitening around most edges"]);
  }
  { const s = sub.surface;
    if (s >= 10) notes.surface = "no flaws detected — clean gloss, no print lines";
    else if (s >= 9.5) notes.surface = pick(["one faint print line under angled light", "micro scratch visible only at an angle"]);
    else if (s >= 9) notes.surface = pick(["light holo scratching", "one faint surface scratch", "minor print line across the art"]);
    else if (s >= 8.5) notes.surface = pick(["visible print lines", "light scratching across the holo", "small surface dimple"]);
    else if (s >= 8) notes.surface = pick(["scratches across the surface", "print lines + light indent"]);
    else notes.surface = pick(["heavy scratching, gloss worn", "surface wear and a noticeable dent"]);
  }
  return notes;
}

/* Sanitize a stored grade claim; returns null when unusable. The Worker
   recomputes from uid+cardId and trusts the recompute, not the claim —
   this is for display paths (market card snapshots). */
export function cleanGrade(g) {
  if (!g || typeof g !== "object") return null;
  const overall = Number(g.overall);
  if (!Number.isFinite(overall) || overall < 6 || overall > 10) return null;
  const sub = {};
  for (const k of SUBGRADE_KEYS) {
    const v = Number(g.sub && g.sub[k]);
    if (!Number.isFinite(v) || v < 6 || v > 10) return null;
    sub[k] = Math.round(v * 2) / 2;
  }
  const pristine = SUBGRADE_KEYS.every((k) => sub[k] === 10);
  return { overall: Math.round(overall * 2) / 2, sub, pristine,
    label: gradeLabel(overall, pristine),
    cert: typeof g.cert === "string" ? g.cert.slice(0, 12) : "",
    gradedAt: Number(g.gradedAt) || null };
}
/* Verify a claim against the deterministic seed. Returns the TRUE grade
   (recomputed) when the card claims to be graded, else null. A forged
   overall in an edited save therefore values at its real seeded grade. */
export function verifiedGrade(card, vintage = false) {
  if (!card || !card.grade || !card.uid || !card.id) return null;
  return gradeForCopy(card.uid, card.id, vintage);
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOGrading = { GRADE_FEE, GRADE_WAIT_MS, GRADE_ANNOUNCE_MIN, shouldAnnounceGrade,
    SUBGRADE_WEIGHTS, SUBGRADE_KEYS,
    gradeMultiplier, gradedValue, gradeLabel, isVintageSerie, gradeSeed,
    gradeForCopy, gradeNotes, cleanGrade, verifiedGrade };
}
