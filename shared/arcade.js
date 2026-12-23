/* Pure Arcade daily-game logic shared by browser + Node tests.
   No DOM/storage/fetch: callers pass data in. Every game is scheduled by
   day index from a fixed epoch with a seeded permutation, so 365+
   consecutive days produce 365+ distinct puzzles before any wrap. */

export const ARCADE_EPOCH = "2026-12-23";
export const GAME_IDS = ["wordle", "shard", "blur", "zoom", "silhouette",
  "price", "dex", "type", "evolution"];

/* ---------- generations (151 / 151+ selector) ---------- */
export const GEN_RANGES = [[1,151],[152,251],[252,386],[387,493],[494,649],
  [650,721],[722,809],[810,905],[906,1025]];
export const GEN_ICONS = [25, 249, 384, 448, 571, 658, 724, 812, 906]; // Pikachu, Lugia, Rayquaza, Lucario, Zoroark, Greninja, Rowlet, Cinderace, Sprigatito
export const ALL_GENS = [1,2,3,4,5,6,7,8,9];
export function genOfDex(dex) {
  for (let g = 0; g < 9; g++) if (dex >= GEN_RANGES[g][0] && dex <= GEN_RANGES[g][1]) return g + 1;
  return 9;
}
export function normalizeGens(gens) {
  const set = [...new Set((gens || []).map(Number).filter((g) => g >= 1 && g <= 9))].sort((a,b)=>a-b);
  return set.length ? set : [...ALL_GENS];
}
export const genSig = (gens) => normalizeGens(gens).join("-");
/* species [[name,[types]]] -> [{name,types,dex,gen}] filtered to gens */
export function speciesInGens(species, gens) {
  const set = new Set(normalizeGens(gens));
  const out = [];
  species.forEach(([name, types], i) => {
    const dex = i + 1, gen = genOfDex(dex);
    if (set.has(gen)) out.push({ name, types: types || [], dex, gen });
  });
  return out;
}
export function artworkUrl(dex, variant = "official") {
  const base = "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon";
  switch (variant) {
    case "home": return `${base}/other/home/${dex}.png`;
    case "official-shiny": return `${base}/other/official-artwork/shiny/${dex}.png`;
    case "home-shiny": return `${base}/other/home/shiny/${dex}.png`;
    case "dream": return `${base}/other/dream-world/${dex}.svg`;
    case "sprite": return `${base}/${dex}.png`;
    case "sprite-shiny": return `${base}/shiny/${dex}.png`;
    default: return `${base}/other/official-artwork/${dex}.png`;
  }
}
export const ART_VARIANTS = ["official", "home", "official-shiny", "home-shiny", "dream", "sprite", "sprite-shiny"];
export function variantsForDex(dex) {
  return ART_VARIANTS.filter((v) => v !== "dream" || dex <= 649);
}
/* Art-only puzzle: species artwork (never a card). When the selected
   species pool is <365 (e.g. 151-only), schedule over species x artwork
   variants so 365 consecutive days are still distinct puzzles. */
export function artPuzzleFor(gameId, dayIndex, pool, sig = "all") {
  if (!pool.length) return null;
  let tuples;
  if (pool.length >= 365) tuples = pool.map((sp) => ({ ...sp, variant: "official" }));
  else {
    tuples = [];
    for (const sp of pool) for (const variant of variantsForDex(sp.dex)) tuples.push({ ...sp, variant });
  }
  const perm = permutation(`arcade:${gameId}:${sig}`, tuples.length);
  const t = tuples[perm[((dayIndex % tuples.length) + tuples.length) % tuples.length]];
  return { ...t, art: artworkUrl(t.dex, t.variant) };
}
export function nextGameId(gameIds, doneIds, currentId) {
  const done = new Set(doneIds || []);
  const start = gameIds.indexOf(currentId);
  for (let i = 1; i <= gameIds.length; i++) {
    const id = gameIds[(start + i) % gameIds.length];
    if (id !== currentId && !done.has(id)) return id;
  }
  return null;
}
/* Shard motion: convergence toward place + continuous drift/orbit that
   never fully stops until solved (amplitude shrinks as shards settle). */
export function shardOffset(tile, elapsedMs, convergence, done = false) {
  const k = done ? 0 : 1 - convergence;
  const t = elapsedMs / 1000;
  const amp = done ? 0 : 3 + 14 * k;
  return {
    dx: tile.dx * k + Math.sin(t * tile.speed + tile.phase) * amp,
    dy: tile.dy * k + Math.cos(t * tile.speed * 0.83 + tile.phase * 1.7) * amp,
    rot: done ? 0 : tile.rot * k + Math.sin(t * tile.speed * 0.6 + tile.phase) * (2 + 7 * k),
  };
}

/* ---------- Eastern day / midnight reset ---------- */
export function easternDayKey(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}
function dayNumber(key) {
  const [y, m, d] = String(key).split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}
export function dayIndexFor(key, epoch = ARCADE_EPOCH) {
  return dayNumber(key) - dayNumber(epoch);
}
export function addDaysKey(key, n) {
  const t = new Date((dayNumber(key) + n) * 86400000);
  return t.toISOString().slice(0, 10);
}
/* Milliseconds until the next Eastern midnight (handles DST by probing
   the ET wall clock and correcting). */
export function msUntilEasternMidnight(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date).reduce((o, p) => (o[p.type] = p.value, o), {});
  const wallAsUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day,
    +parts.hour % 24, +parts.minute, +parts.second);
  const offset = wallAsUTC - Math.floor(date.getTime() / 1000) * 1000;
  const nextWall = Date.UTC(+parts.year, +parts.month - 1, +parts.day + 1);
  return Math.max(0, nextWall - offset - date.getTime());
}

/* ---------- seeded permutation schedule ---------- */
export function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/* Fisher-Yates permutation of [0..n). Cached per (seed,n). */
const permCache = new Map();
export function permutation(seedKey, n) {
  const ck = seedKey + ":" + n;
  if (permCache.has(ck)) return permCache.get(ck);
  const arr = Array.from({ length: n }, (_, i) => i);
  const rand = rng(hashStr(seedKey));
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  permCache.set(ck, arr);
  return arr;
}
/* Index into a list of length n for a day: distinct for n consecutive days. */
export function scheduledIndex(gameId, dayIndex, n) {
  if (!n) return 0;
  const perm = permutation("arcade:" + gameId, n);
  return perm[((dayIndex % n) + n) % n];
}

/* ---------- Wordle ---------- */
export function scoreWordle(guess, answer) {
  const g = String(guess).toUpperCase(), a = String(answer).toUpperCase();
  const out = Array(5).fill("absent");
  const pool = {};
  for (let i = 0; i < 5; i++) {
    if (g[i] === a[i]) out[i] = "correct";
    else pool[a[i]] = (pool[a[i]] || 0) + 1;
  }
  for (let i = 0; i < 5; i++) {
    if (out[i] === "correct") continue;
    if (pool[g[i]] > 0) { out[i] = "present"; pool[g[i]]--; }
  }
  return out;
}
/* answers: [[word, gen], ...] (gen 0 = timeless lore) or legacy strings.
   Eligible: timeless + answers from selected generations. */
export function wordlePool(answers, gens) {
  const set = new Set(normalizeGens(gens));
  return answers
    .map((a) => Array.isArray(a) ? a : [a, 0])
    .filter(([, g]) => !g || set.has(g))
    .map(([w]) => w);
}
export function wordleAnswerFor(dayIndex, answers, gens = ALL_GENS, sig = null) {
  const pool = wordlePool(answers, gens);
  const perm = permutation("arcade:wordle:" + (sig || genSig(gens)), pool.length);
  return pool[perm[((dayIndex % pool.length) + pool.length) % pool.length]];
}

/* ---------- name guessing / autocomplete ---------- */
export function normalizeName(s) {
  return String(s || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/♀/g, " f").replace(/♂/g, " m")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ").trim();
}
export function nameMatches(guess, species) {
  const g = normalizeName(guess), s = normalizeName(species);
  if (!g) return false;
  if (g === s) return true;
  // Nidoran without gender, Mr Mime without punctuation, etc.
  const squash = (x) => x.replace(/ /g, "");
  if (squash(g) === squash(s)) return true;
  if (s.startsWith("nidoran") && g === "nidoran") return true;
  return false;
}
/* species: [[name, [types]], ...] (index+1 = dex #).
   Prefix matches first ("Za" -> Zapdos), then contains; alphabetical
   within each tier, shorter names first on ties. */
export function autocompleteSpecies(query, species, limit = 8) {
  const q = normalizeName(query);
  if (!q) return [];
  const prefix = [], contains = [];
  species.forEach((sp, i) => {
    const name = Array.isArray(sp) ? sp[0] : sp.name;
    const types = Array.isArray(sp) ? sp[1] : sp.types;
    const n = normalizeName(name);
    const entry = { name, dex: Array.isArray(sp) ? i + 1 : sp.dex, types: types || [] };
    if (n.startsWith(q)) prefix.push(entry);
    else if (n.includes(q)) contains.push(entry);
  });
  // Prefix tier by dex # ("Za" -> Zapdos #145 before Zacian #888);
  // contains tier shortest-first.
  const byDex = (a, b) => a.dex - b.dex;
  const byName = (a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name);
  return [...prefix.sort(byDex), ...contains.sort(byName)].slice(0, limit);
}

/* ---------- image-game progression ---------- */
export const BLUR_STEPS = [28, 20, 14, 9, 5, 2, 0]; // px by guesses used
export function blurFor(guessesUsed, done = false) {
  if (done) return 0;
  return BLUR_STEPS[Math.min(guessesUsed, BLUR_STEPS.length - 1)];
}
export const ZOOM_STEPS = [8, 5.5, 4, 2.8, 1.9, 1.35, 1]; // scale by guesses used
export function zoomFor(guessesUsed, done = false) {
  if (done) return 1;
  return ZOOM_STEPS[Math.min(guessesUsed, ZOOM_STEPS.length - 1)];
}
/* Seeded crop origin for Zoom Guess: biased to edges / lower art window,
   never the center-top face zone. Returns {x,y} in % for transform-origin
   (the point that stays centered as scale changes). */
export function zoomOrigin(dayIndex) {
  const rand = rng(hashStr("arcade:zoom-origin:" + dayIndex));
  const zones = [
    { x: [8, 30], y: [55, 88] },   // lower-left (foot / tail side)
    { x: [70, 92], y: [55, 88] },  // lower-right
    { x: [8, 28], y: [30, 52] },   // mid-left edge (wing / pattern)
    { x: [72, 92], y: [30, 52] },  // mid-right edge
    { x: [35, 65], y: [68, 90] },  // bottom-center (belly / feet)
    { x: [10, 32], y: [78, 94] },  // bottom corner detail
    { x: [68, 90], y: [78, 94] },
  ];
  const z = zones[Math.floor(rand() * zones.length)];
  const pick = ([a, b]) => Math.round((a + rand() * (b - a)) * 10) / 10;
  return { x: pick(z.x), y: pick(z.y) };
}
/* Shard Assemble: convergence 0..1 from elapsed time + wrong guesses. */
export function shardConvergence(elapsedMs, wrongGuesses, done = false) {
  if (done) return 1;
  const byTime = Math.min(0.75, elapsedMs / 90000); // fully drifted-in by ~67s of the 75% cap
  const byGuess = Math.min(0.9, wrongGuesses * 0.18);
  return Math.min(0.95, Math.max(byTime, byGuess));
}

/* ---------- card schedules ----------
   cards: flat pool; each image game owns a disjoint 365+ slice of the
   seeded permutation, so no card repeats within a game for a year and
   games don't share the same card on the same day. */
export const IMAGE_GAMES = ["shard", "blur", "silhouette", "zoom"];
export function cardFor(gameId, dayIndex, cards) {
  const slot = IMAGE_GAMES.indexOf(gameId);
  const slice = Math.floor(cards.length / IMAGE_GAMES.length);
  const perm = permutation("arcade:cards", cards.length);
  const idx = perm[slot * slice + scheduledIndex(gameId, dayIndex, slice)];
  return cards[idx];
}

/* ---------- Price Duel ----------
   5 rounds/day; pair schedule walks a seeded permutation of priced cards
   with stride so pairs don't repeat within the year. */
export function priceRoundsFor(dayIndex, cards, rounds = 5, sig = "all") {
  const priced = cards.filter((c) => (c[5] || 0) > 0);
  if (priced.length < 2) return [];
  const rand = rng(hashStr(`arcade:price:${sig}:${dayIndex}`));
  const out = [], usedPairs = new Set();
  let guard = 0;
  while (out.length < rounds && guard++ < 500) {
    const a = priced[Math.floor(rand() * priced.length)];
    const b = priced[Math.floor(rand() * priced.length)];
    if (a === b || a[5] === b[5]) continue;
    const key = [a[0], b[0]].sort().join("|");
    if (usedPairs.has(key)) continue;
    usedPairs.add(key);
    out.push([a, b]);
  }
  return out;
}

/* ---------- Dex Number ---------- */
export function dexFor(dayIndex, species) {
  const idx = scheduledIndex("dex", dayIndex, species.length);
  return { dex: idx + 1, name: species[idx][0], types: species[idx][1] || [] };
}
/* Gen-filtered dex puzzle. Clue modes keep 365 distinct days even for
   151-only: name+types / name only / artwork+types (no name). */
export const DEX_MODES = ["name-types", "name", "art-types", "art", "art-shiny", "silhouette"];
export function dexPuzzleFor(dayIndex, pool, sig = "all") {
  if (!pool.length) return null;
  let tuples;
  if (pool.length >= 365) tuples = pool.map((sp) => ({ ...sp, mode: "name-types" }));
  else {
    tuples = [];
    for (const sp of pool) for (const mode of DEX_MODES) tuples.push({ ...sp, mode });
  }
  const perm = permutation("arcade:dex:" + sig, tuples.length);
  const t = tuples[perm[((dayIndex % tuples.length) + tuples.length) % tuples.length]];
  return { ...t, art: artworkUrl(t.dex, t.mode === "art-shiny" ? "official-shiny" : "official") };
}
export function dexHint(guess, target) {
  if (guess === target) return "correct";
  const diff = Math.abs(guess - target);
  const dir = guess < target ? "higher" : "lower";
  const band = diff <= 5 ? "burning" : diff <= 25 ? "hot" : diff <= 100 ? "warm" : "cold";
  return { dir, band, diff };
}

/* ---------- Type Matchup ---------- */
export const TYPES = ["normal", "fire", "water", "electric", "grass", "ice",
  "fighting", "poison", "ground", "flying", "psychic", "bug", "rock",
  "ghost", "dragon", "dark", "steel", "fairy"];
/* attacker -> { defender: multiplier } for non-1x matchups (Gen VI+). */
export const TYPE_CHART = {
  normal: { rock: .5, ghost: 0, steel: .5 },
  fire: { fire: .5, water: .5, grass: 2, ice: 2, bug: 2, rock: .5, dragon: .5, steel: 2 },
  water: { fire: 2, water: .5, grass: .5, ground: 2, rock: 2, dragon: .5 },
  electric: { water: 2, electric: .5, grass: .5, ground: 0, flying: 2, dragon: .5 },
  grass: { fire: .5, water: 2, grass: .5, poison: .5, ground: 2, flying: .5, bug: .5, rock: 2, dragon: .5, steel: .5 },
  ice: { fire: .5, water: .5, grass: 2, ice: .5, ground: 2, flying: 2, dragon: 2, steel: .5 },
  fighting: { normal: 2, ice: 2, poison: .5, flying: .5, psychic: .5, bug: .5, rock: 2, ghost: 0, dark: 2, steel: 2, fairy: .5 },
  poison: { grass: 2, poison: .5, ground: .5, rock: .5, ghost: .5, steel: 0, fairy: 2 },
  ground: { fire: 2, electric: 2, grass: .5, poison: 2, flying: 0, bug: .5, rock: 2, steel: 2 },
  flying: { electric: .5, grass: 2, fighting: 2, bug: 2, rock: .5, steel: .5 },
  psychic: { fighting: 2, poison: 2, psychic: .5, dark: 0, steel: .5 },
  bug: { fire: .5, grass: 2, fighting: .5, poison: .5, flying: .5, psychic: 2, ghost: .5, dark: 2, steel: .5, fairy: .5 },
  rock: { fire: 2, ice: 2, fighting: .5, ground: .5, flying: 2, bug: 2, steel: .5 },
  ghost: { normal: 0, psychic: 2, ghost: 2, dark: .5 },
  dragon: { dragon: 2, steel: .5, fairy: 0 },
  dark: { fighting: .5, psychic: 2, ghost: 2, dark: .5, fairy: .5 },
  steel: { fire: .5, water: .5, electric: .5, ice: 2, rock: 2, steel: .5, fairy: 2 },
  fairy: { fire: .5, fighting: 2, poison: .5, dragon: 2, dark: 2, steel: .5 },
};
export function typeMultiplier(attacker, defenderTypes) {
  let m = 1;
  for (const d of defenderTypes) m *= (TYPE_CHART[attacker] || {})[d] ?? 1;
  return m;
}
/* 5 rounds/day. Question space: attacker x defender(1-2 types) x ask
   (super / resisted / immune) — scheduled by permutation over the full
   combo list so no question repeats within the year. */
export function typeQuestions() {
  const qs = [];
  for (const atk of TYPES) {
    for (const def of TYPES) {
      const m = typeMultiplier(atk, [def]);
      if (m > 1) qs.push({ atk, def: [def], ask: "super", mult: m });
      if (m === 0) qs.push({ atk, def: [def], ask: "immune", mult: m });
      if (m < 1 && m > 0) qs.push({ atk, def: [def], ask: "resisted", mult: m });
    }
    for (let i = 0; i < TYPES.length; i++) for (let j = i + 1; j < TYPES.length; j++) {
      const def = [TYPES[i], TYPES[j]];
      const m = typeMultiplier(atk, def);
      if (m >= 2) qs.push({ atk, def, ask: "super", mult: m });
      if (m === 0) qs.push({ atk, def, ask: "immune", mult: m });
      if (m > 0 && m <= 0.25) qs.push({ atk, def, ask: "resisted", mult: m });
    }
  }
  return qs;
}
let _typeQs = null;
export const TYPE_INTRO_GEN = { dark: 2, steel: 2, fairy: 6 };
export function typesForGens(gens) {
  const max = Math.max(...normalizeGens(gens));
  return TYPES.filter((t) => (TYPE_INTRO_GEN[t] || 1) <= max);
}
export function typeRoundsFor(dayIndex, rounds = 5, gens = ALL_GENS, sig = null, pool = null) {
  const allowed = typesForGens(gens);
  const seedSig = sig || genSig(gens);
  // Species-defender questions when a gen pool is known: "which type is
  // super-effective against Pikachu?" — 365 distinct days even Gen1-only,
  // where the raw type-combo space is small.
  if (pool && pool.length) {
    const rand = rng(hashStr(`arcade:type:${seedSig}:${dayIndex}`));
    const perm = permutation("arcade:type-sp:" + seedSig, pool.length);
    const out = [], used = new Set();
    let guard = 0;
    while (out.length < rounds && guard++ < 1000) {
      const sp = pool[perm[Math.floor(rand() * pool.length)]];
      const def = sp.types.filter((t) => allowed.includes(t));
      if (!def.length) continue;
      const okFor = (ask) => (t) => { const m = typeMultiplier(t, def);
        return ask === "super" ? m > 1 : ask === "immune" ? m === 0 : (m < 1 && m > 0); };
      const asks = ["super", "immune", "resisted"].filter((ask) => allowed.some(okFor(ask)));
      if (!asks.length) continue;
      const ask = asks[Math.floor(rand() * asks.length)];
      const ok = okFor(ask);
      const correct = allowed.filter(ok);
      const atk = correct[Math.floor(rand() * correct.length)];
      const key = sp.dex + ":" + ask + ":" + atk;
      if (used.has(key)) continue;
      used.add(key);
      const wrong = allowed.filter((t) => t !== atk && !ok(t));
      const opts = [atk];
      while (opts.length < 4 && wrong.length) opts.push(wrong.splice(Math.floor(rand() * wrong.length), 1)[0]);
      for (let i = opts.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [opts[i], opts[j]] = [opts[j], opts[i]];
      }
      out.push({ atk, def, ask, mult: typeMultiplier(atk, def), options: opts, species: sp.name, dex: sp.dex });
    }
    if (out.length === rounds) return out;
  }
  if (!_typeQs) _typeQs = typeQuestions();
  const allowedSet = new Set(allowed);
  const qs = _typeQs.filter((q) => allowedSet.has(q.atk) && q.def.every((d) => allowedSet.has(d)));
  const perm = permutation("arcade:type:" + seedSig, qs.length);
  const out = [];
  for (let r = 0; r < rounds; r++) {
    const idx = perm[(((dayIndex * rounds + r) % qs.length) + qs.length) % qs.length];
    const q = qs[idx];
    const rand = rng(hashStr(`arcade:type-opts:${seedSig}:${dayIndex}:${r}`));
    const ok = (t) => {
      const m = typeMultiplier(t, q.def);
      return q.ask === "super" ? m > 1 : q.ask === "immune" ? m === 0 : (m < 1 && m > 0);
    };
    const wrong = allowed.filter((t) => t !== q.atk && !ok(t));
    const opts = [q.atk];
    while (opts.length < 4 && wrong.length) opts.push(wrong.splice(Math.floor(rand() * wrong.length), 1)[0]);
    for (let i = opts.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [opts[i], opts[j]] = [opts[j], opts[i]];
    }
    out.push({ ...q, options: opts });
  }
  return out;
}


/* ---------- Evolution Order ----------
   Puzzle space: chain x variant (order / next / prev / missing-middle),
   permuted so no puzzle repeats within the year. */
export function evolutionPuzzles(chains) {
  const out = [];
  // enough order-shuffle variants that even a single-gen chain pool
  // (e.g. Gen 6) schedules 365 distinct daily puzzles
  const shuffles = Math.max(1, Math.ceil(365 / Math.max(1, chains.length)));
  chains.forEach((chain, ci) => {
    for (let sh = 0; sh < shuffles; sh++) out.push({ chain: ci, variant: "order", shuffle: sh });
    out.push({ chain: ci, variant: "first", at: 0 });
    out.push({ chain: ci, variant: "last", at: chain.length - 1 });
    for (let i = 0; i < chain.length - 1; i++) out.push({ chain: ci, variant: "next", at: i });
    for (let i = 1; i < chain.length; i++) out.push({ chain: ci, variant: "prev", at: i });
    if (chain.length >= 3) out.push({ chain: ci, variant: "middle", at: 1 });
  });
  return out;
}
export function chainsInGens(chains, species, gens) {
  const dexOf = new Map(species.map((sp, i) => [Array.isArray(sp) ? sp[0] : sp.name,
    Array.isArray(sp) ? i + 1 : sp.dex]));
  const set = new Set(normalizeGens(gens));
  return chains.filter((chain) => chain.every((n) => dexOf.has(n) && set.has(genOfDex(dexOf.get(n)))));
}
export function evolutionFor(dayIndex, chains, sig = "all") {
  const puzzles = evolutionPuzzles(chains);
  const perm = permutation("arcade:evolution:" + sig, puzzles.length);
  const p = puzzles[perm[((dayIndex % puzzles.length) + puzzles.length) % puzzles.length]];
  return { ...p, names: chains[p.chain] };
}

/* ---------- streaks / stats ---------- */
/* stats: {played, won, streak, best, lastDay (key), lastWonDay}
   Completing today's game (win or lose counts as played; streak counts
   consecutive days WON). Returns new stats object. */
export function applyResult(stats, dayKey, won) {
  const s = { played: 0, won: 0, streak: 0, best: 0, lastDay: null, lastWonDay: null, ...(stats || {}) };
  if (s.lastDay === dayKey) return s; // already recorded today
  s.played++;
  if (won) {
    s.won++;
    s.streak = s.lastWonDay === addDaysKey(dayKey, -1) ? s.streak + 1 : 1;
    s.lastWonDay = dayKey;
    s.best = Math.max(s.best, s.streak);
  } else {
    s.streak = 0;
  }
  s.lastDay = dayKey;
  return s;
}
/* Display streak: 0 if the last win wasn't today or yesterday. */
export function liveStreak(stats, dayKey) {
  if (!stats || !stats.streak) return 0;
  return (stats.lastWonDay === dayKey || stats.lastWonDay === addDaysKey(dayKey, -1))
    ? stats.streak : 0;
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOArcade = {
    ARCADE_EPOCH, GAME_IDS, easternDayKey, dayIndexFor, addDaysKey,
    msUntilEasternMidnight, hashStr, rng, permutation, scheduledIndex,
    scoreWordle, wordleAnswerFor, normalizeName, nameMatches,
    autocompleteSpecies, BLUR_STEPS, blurFor, ZOOM_STEPS, zoomFor, zoomOrigin,
    shardConvergence, IMAGE_GAMES, cardFor, priceRoundsFor, dexFor, dexHint,
    TYPES, TYPE_CHART, typeMultiplier, typeQuestions, typeRoundsFor,
    evolutionPuzzles, evolutionFor, applyResult, liveStreak,
    GEN_RANGES, GEN_ICONS, ALL_GENS, genOfDex, normalizeGens, genSig,
    speciesInGens, artworkUrl, ART_VARIANTS, variantsForDex, artPuzzleFor,
    nextGameId, shardOffset, wordlePool, DEX_MODES, dexPuzzleFor,
    TYPE_INTRO_GEN, typesForGens, chainsInGens,
  };
}
