"use strict";
/* Pokémon Pack Opening — public standalone version.
   Data: TCGdex (https://tcgdex.dev) GraphQL for set/card lists, REST for pricing.
   Binder persists per-visitor in localStorage. No build step, no backend. */

const GQL = "https://api.tcgdex.net/v2/graphql";
const REST = "https://api.tcgdex.net/v2/en";
const LS_KEY = "ppo-collection-v1";
const LS_PRICE = "ppo-prices-v1";
const PRICE_TTL = 24 * 60 * 60 * 1000;

const ERAS = [
  ["base", "Base (WOTC)"], ["gym", "Gym"], ["neo", "Neo"], ["lc", "Legendary Collection"],
  ["ecard", "E-Card"], ["ex", "EX"], ["pop", "POP"], ["dp", "Diamond & Pearl"],
  ["pl", "Platinum"], ["hgss", "HeartGold & SoulSilver"], ["col", "Call of Legends"],
  ["bw", "Black & White"], ["mc", "McDonald's"], ["xy", "XY"], ["sm", "Sun & Moon"],
  ["swsh", "Sword & Shield"], ["sv", "Scarlet & Violet"], ["tcgp", "TCG Pocket"],
  ["me", "Mega Evolution"],
];
const ERA_NAME = Object.fromEntries(ERAS);
const FOIL = {
  base: ["#2b5cff", "#101c5e"], gym: ["#7a4bff", "#2a1060"], neo: ["#00a8a8", "#063a4a"],
  lc: ["#c99700", "#5e4300"], ecard: ["#ff7a3c", "#6e2400"], ex: ["#e3350d", "#5e0d00"],
  pop: ["#ff5c8a", "#6e1030"], dp: ["#3c8bff", "#0a2a6e"], pl: ["#9fb4d8", "#33415e"],
  hgss: ["#e8b13c", "#6e4a00"], col: ["#5c6cff", "#1a2060"], bw: ["#4a4a55", "#0c0c12"],
  mc: ["#ffc72c", "#a31212"], xy: ["#2ea6ff", "#0a3a6e"], sm: ["#ff8a3c", "#6e2a00"],
  swsh: ["#c93cff", "#3c0a5e"], sv: ["#ff4b6e", "#5e0a24"], tcgp: ["#7ae7ff", "#1a4a6e"],
  me: ["#37d67a", "#0a4a28"],
};

/* ---------------- state ---------------- */
let SETS = [];
let currentSet = null;
let cardsCache = new Map(); // setId -> cards[]
let collection = loadCollection();
let priceCache = loadJSON(LS_PRICE, {});
let packState = null; // {set, pulls, index, revealed:Set, phase}

function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return fallback; }
}
function loadCollection() {
  const c = loadJSON(LS_KEY, null);
  if (c && c.owned) return c;
  return { owned: {}, packsBySet: {}, totalPacks: 0, pulls: [] };
}
function saveCollection() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(collection)); } catch { /* full/blocked: keep playing in-memory */ }
}
function savePrices() {
  try { localStorage.setItem(LS_PRICE, JSON.stringify(priceCache)); } catch { /* ignore */ }
}

/* ---------------- helpers ---------------- */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => (n == null || isNaN(n)) ? "" : "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rand = (arr) => arr[Math.floor(Math.random() * arr.length)];
function sample(arr, n, exclude = new Set()) {
  const pool = arr.filter((c) => !exclude.has(c.id));
  const out = [];
  while (out.length < n && pool.length) {
    const i = Math.floor(Math.random() * pool.length);
    out.push(pool.splice(i, 1)[0]);
  }
  while (out.length < n && arr.length) out.push(rand(arr)); // tiny sets: allow dupes
  return out;
}
function weightedPick(pairs) { // [[weight, value], ...]
  const total = pairs.reduce((a, [w]) => a + w, 0);
  let r = Math.random() * total;
  for (const [w, v] of pairs) { r -= w; if (r <= 0) return v; }
  return pairs[pairs.length - 1][1];
}
let toastTimer = null;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}
function imgUrl(card, size = "high") {
  return card && card.image ? `${card.image}/${size}.webp` : null;
}
function cardFrontHTML(card, size = "high") {
  const u = imgUrl(card, size);
  if (u) return `<img class="cardface" src="${esc(u)}" alt="${esc(card.name)}" loading="lazy" onerror="this.outerHTML=window.__placeholder('${esc(card.name).replace(/'/g, "\\'")}','${esc(card.localId || "")}')">`;
  return placeholderHTML(card.name, card.localId);
}
function placeholderHTML(name, localId) {
  return `<div class="cardface-placeholder"><b>${esc(name)}</b><span>#${esc(localId || "?")} · no scan available</span></div>`;
}
window.__placeholder = placeholderHTML;
const CARD_BACK_URL = "https://tcg.pokemon.com/assets/img/global/tcg-card-back-2x.jpg";
function cardBackRender(pocket) {
  return `<div class="cardback${pocket ? " pocket" : ""}" aria-label="Card back">
    <div class="cb-swirl"></div>
    <div class="cb-text">Pokémon</div><div class="cb-ball"></div>
    <div class="cb-sub">${pocket ? "TRADING CARD GAME<br>POCKET" : "TRADING CARD GAME"}</div></div>`;
}
window.__cardBackRender = cardBackRender;
function cardBackHTML(set) {
  const pocket = set && set.serie === "tcgp";
  if (pocket) return cardBackRender(true);
  // Real English card back, hotlinked from the official TCG site; faithful render as fallback.
  return `<div class="cardback-imgwrap"><img class="cardback-img" src="${CARD_BACK_URL}" alt="Pokémon card back" loading="lazy"
    onerror="this.parentElement.outerHTML=window.__cardBackRender(false)"></div>`;
}

/* ---------------- rarity ---------------- */
function tier(rarity) {
  const r = (rarity || "None").toLowerCase();
  const table = [
    ["crown", 100], ["mega hyper rare", 99], ["hyper rare", 98], ["special illustration rare", 96],
    ["three star", 95], ["mega attack rare", 94], ["illustration rare", 92], ["shiny ultra rare", 92],
    ["rare holo star", 92], ["two star", 90], ["secret rare", 90], ["rainbow rare", 90], ["rare secret", 90],
    ["classic collection", 88], ["shiny rare vmax", 88], ["shiny rare", 86], ["rare shiny", 86],
    ["holo rare vmax", 86], ["holo rare vstar", 86], ["rare holo lv.x", 86], ["one star", 85],
    ["ultra rare", 85], ["rare ultra", 85], ["radiant rare", 84], ["amazing rare", 84],
    ["holo rare gx", 84], ["holo rare ex", 84], ["trainer gallery rare holo", 84], ["legend", 84],
    ["ace spec rare", 82], ["holo rare v", 82], ["rare break", 82], ["rare prime", 82],
    ["double rare", 80], ["two shiny", 80], ["rare holo", 78], ["holo rare", 78],
    ["pikachu rare", 75], ["futuristic rare", 88], ["rgb rare", 88], ["black white rare", 92],
    ["full art trainer", 84], ["one shiny", 78], ["rare", 70],
    ["four diamond", 60], ["uncommon", 40], ["three diamond", 40], ["two diamond", 20],
    ["common", 10], ["one diamond", 10], ["none", 30],
  ];
  for (const [k, v] of table) if (r.includes(k)) return v;
  return 50;
}
function bucket(card) {
  const t = tier(card.rarity);
  if (t <= 15) return "common";
  if (t <= 45) return "uncommon";
  if (t < 70) return "mid";
  if (t <= 75) return "rare";
  if (t <= 79) return "holoRare";
  return "hit";
}

/* ---------------- pack composition ----------------
   Era approximations of real booster makeup (see README). */
const SPECIAL_PACKS = {
  "cel25": "celebrations", "pop1": "pop", "pop2": "pop", "pop3": "pop", "pop4": "pop", "pop5": "pop",
  "pop6": "pop", "pop7": "pop", "pop8": "pop", "pop9": "pop",
  "det1": 4, "dv1": 5, "dc1": 7, "g1": 4, "si1": 3,
};
function packSize(set) {
  if (set.serie === "tcgp") return 5;
  if (set.serie === "pop") return 2;
  if (set.serie === "mc") return 4;
  if (SPECIAL_PACKS[set.id] === "celebrations") return 4;
  if (typeof SPECIAL_PACKS[set.id] === "number") return SPECIAL_PACKS[set.id];
  if (["base", "gym", "neo", "lc"].includes(set.serie)) return 11;
  return 10;
}
function drawPack(set, cards) {
  const pools = { common: [], uncommon: [], mid: [], rare: [], holoRare: [], hit: [], all: cards };
  for (const c of cards) pools[bucket(c)].push(c);
  const fallback = (...names) => {
    for (const n of names) if (pools[n] && pools[n].length) return pools[n];
    return cards;
  };
  const used = new Set();
  const take = (pool, n, finish) => sample(pool, n, used).map((c) => {
    used.add(c.id);
    const auto = (c.variants && c.variants.holo && !c.variants.normal) || (set.serie !== "tcgp" && tier(c.rarity) >= 78) ? "holo" : "normal";
    return { card: c, finish: finish || auto };
  });
  const hitSlot = (weights) => {
    const kind = weightedPick(weights.filter(([, pool]) => pool.length).map(([w, pool]) => [w, pool]));
    return take(kind || cards, 1);
  };
  let pulls = [];
  const wotc = ["base", "gym", "neo", "lc"].includes(set.serie);

  if (set.serie === "tcgp") {
    // 5 cards: 3 one-diamond, 1 two-diamond, 1 weighted top slot
    pulls = [
      ...take(fallback("common"), 3),
      ...take(fallback("uncommon", "common"), 1),
      ...hitSlot([[52, pools.mid], [20, pools.rare], [14, pools.holoRare], [14, pools.hit]]),
    ];
  } else if (set.serie === "pop") {
    pulls = [...take(fallback("common", "uncommon"), 1), ...take(fallback("rare", "holoRare", "uncommon"), 1)];
    if (Math.random() < 0.35) pulls[1].finish = "holo";
  } else if (set.serie === "mc") {
    pulls = take(cards, 4);
    pulls[3].finish = "holo";
  } else if (SPECIAL_PACKS[set.id] === "celebrations") {
    const main = cards.filter((c) => c.setId === "cel25");
    const classic = cards.filter((c) => c.setId !== "cel25");
    pulls = take(main.length ? main : cards, 3, "holo");
    pulls.push(...take(classic.length && Math.random() < 0.5 ? classic : (main.length ? main : cards), 1, "holo"));
  } else if (typeof SPECIAL_PACKS[set.id] === "number") {
    const n = SPECIAL_PACKS[set.id];
    pulls = [...take(fallback("common", "uncommon"), Math.max(1, n - 2)),
             ...take(fallback("uncommon", "common"), 1),
             ...hitSlot([[70, pools.rare], [30, fallback("holoRare", "hit", "rare")]])];
    pulls = pulls.slice(0, n);
  } else if (wotc) {
    // 11 cards: 7 commons, 3 uncommons, 1 rare (holo ~1 pack in 3). Machamp was starter-deck only.
    const rares = cards.filter((c) => ["rare", "holoRare"].includes(bucket(c)) && c.id !== "base1-8");
    const holoRares = rares.filter((c) => c.variants && c.variants.holo);
    const plainRares = rares.filter((c) => !(c.variants && c.variants.holo) || (c.variants && c.variants.normal));
    pulls = [...take(fallback("common"), 7), ...take(fallback("uncommon"), 3)];
    if (holoRares.length && Math.random() < 1 / 3) pulls.push(...take(holoRares, 1, "holo"));
    else pulls.push(...take(plainRares.length ? plainRares : rares, 1, "normal"));
    // ~3% of WOTC packs are 1st Edition packs
    if (Math.random() < 0.03) pulls.forEach((p) => { p.firstEdition = true; });
  } else if (["sv", "me"].includes(set.serie)) {
    // 10 cards: 4 commons, 3 uncommons, 2 reverse holos, 1 rare/hit
    pulls = [...take(fallback("common"), 4), ...take(fallback("uncommon"), 3),
             ...take(fallback("common", "uncommon", "rare"), 2, "reverse"),
             ...hitSlot([[45, pools.rare], [25, pools.holoRare], [30, pools.hit]])];
  } else if (["sm", "swsh"].includes(set.serie)) {
    // 10 cards: 5 commons, 3 uncommons, 1 reverse holo, 1 rare/hit
    pulls = [...take(fallback("common"), 5), ...take(fallback("uncommon"), 3),
             ...take(fallback("common", "uncommon", "rare"), 1, "reverse"),
             ...hitSlot([[55, pools.rare], [20, pools.holoRare], [25, pools.hit]])];
  } else {
    // EX → XY eras: 10 cards, 5 commons, 3 uncommons, 1 reverse, 1 rare/hit
    pulls = [...take(fallback("common"), 5), ...take(fallback("uncommon"), 3),
             ...take(fallback("common", "uncommon", "rare"), 1, "reverse"),
             ...hitSlot([[65, pools.rare], [20, pools.holoRare], [15, pools.hit]])];
  }
  // hit/rare last: sort by tier ascending, keep commons first
  pulls.sort((a, b) => tier(a.card.rarity) - tier(b.card.rarity));
  return pulls;
}

/* ---------------- data fetching ---------------- */
async function gql(query) {
  const res = await fetch(GQL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error("TCGdex " + res.status);
  const json = await res.json();
  if (json.errors && !json.data) throw new Error("TCGdex query failed");
  return json.data;
}
async function fetchCardsForSet(set) {
  if (cardsCache.has(set.id)) return cardsCache.get(set.id);
  const ids = [set.id, ...(set.subs || [])];
  const all = [];
  for (const id of ids) {
    const data = await gql(`{ cards(filters:{id:"${id}-"}, pagination:{page:1, itemsPerPage:500}) {
      id name rarity localId image variants { holo normal reverse firstEdition } set { id } } }`);
    for (const c of data.cards || []) {
      if (c.set && c.set.id === id) all.push({ ...c, setId: id });
    }
  }
  if (!all.length) throw new Error("No cards returned for " + set.name);
  cardsCache.set(set.id, all);
  return all;
}
async function fetchPrice(card, finish, firstEdition) {
  if (!card || card.setId === undefined) return null;
  const key = card.id + "|" + (finish || "normal") + (firstEdition ? "|1st" : "");
  const cached = priceCache[key];
  if (cached && Date.now() - cached.ts < PRICE_TTL) return cached.price;
  try {
    const res = await fetch(`${REST}/cards/${encodeURIComponent(card.id)}`);
    if (!res.ok) return null;
    const detail = await res.json();
    let price = null;
    const variants = detail.variants_detailed || [];
    const want = firstEdition ? ["1stEditionHolofoil", "1stEditionNormal", "holofoil", "normal"]
      : finish === "holo" ? ["holofoil", "normal"]
      : finish === "reverse" ? ["reverseHolofoil", "normal", "holofoil"]
      : ["normal", "holofoil", "reverseHolofoil"];
    outer: for (const w of want) {
      for (const v of variants) {
        const tp = v.pricing && v.pricing.tcgplayer;
        if (tp && tp[w] && tp[w].marketPrice != null) { price = tp[w].marketPrice; break outer; }
      }
    }
    if (price == null) {
      for (const v of variants) {
        const tp = v.pricing && v.pricing.tcgplayer;
        if (!tp) continue;
        for (const k of Object.keys(tp)) {
          if (tp[k] && typeof tp[k] === "object" && tp[k].marketPrice != null) { price = tp[k].marketPrice; break; }
        }
        if (price != null) break;
      }
    }
    priceCache[key] = { price, ts: Date.now() };
    savePrices();
    return price;
  } catch { return null; }
}
async function pricePulls(pulls) {
  let i = 0;
  const workers = Array.from({ length: 5 }, async () => {
    while (i < pulls.length) {
      const p = pulls[i++];
      p.price = await fetchPrice(p.card, p.finish, p.firstEdition);
    }
  });
  await Promise.all(workers);
}

/* ---------------- sound & haptics ---------------- */
let audioCtx = null;
function crinkle(intensity = 0.5, dur = 0.09) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const n = Math.floor(audioCtx.sampleRate * dur);
    const buffer = audioCtx.createBuffer(1, n, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const src = audioCtx.createBufferSource(); src.buffer = buffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = "bandpass"; filter.frequency.value = 1800 + Math.random() * 2400; filter.Q.value = 0.8;
    const gain = audioCtx.createGain(); gain.gain.value = 0.12 + intensity * 0.25;
    src.connect(filter).connect(gain).connect(audioCtx.destination);
    src.start();
  } catch { /* audio unavailable */ }
}
const buzz = (pattern) => { try { navigator.vibrate && navigator.vibrate(pattern); } catch { /* ignore */ } };

/* ---------------- collection ---------------- */
function recordPulls(set, pulls) {
  const isNew = new Set();
  for (const p of pulls) {
    const id = p.card.id;
    if (!collection.owned[id]) {
      isNew.add(id);
      collection.owned[id] = { count: 0, name: p.card.name, image: p.card.image, localId: p.card.localId, rarity: p.card.rarity, setId: set.id, price: p.price ?? null };
    }
    collection.owned[id].count += 1;
    if (p.price != null) collection.owned[id].price = p.price;
    collection.pulls.push({ id, name: p.card.name, image: p.card.image, localId: p.card.localId, rarity: p.card.rarity, setId: set.id, price: p.price ?? null, finish: p.finish, firstEdition: !!p.firstEdition, ts: Date.now() });
  }
  collection.pulls = collection.pulls.slice(-600);
  collection.packsBySet[set.id] = (collection.packsBySet[set.id] || 0) + 1;
  collection.totalPacks += 1;
  saveCollection();
  return isNew;
}
function collectionValue() {
  return Object.values(collection.owned).reduce((a, o) => a + (o.price || 0) * o.count, 0);
}
function ownedInSet(setId) {
  return Object.entries(collection.owned).filter(([, o]) => o.setId === setId).length;
}
function updateStatsChip() {
  $("#stats-chip").textContent = `${collection.totalPacks} pack${collection.totalPacks === 1 ? "" : "s"} · ${money(collectionValue())}`;
}
function updateBinderProgress() {
  if (!currentSet) return;
  const owned = ownedInSet(currentSet.id);
  const pct = currentSet.total ? Math.round((owned / currentSet.total) * 100) : 0;
  $("#binder-progress").innerHTML = `<b>${owned}/${currentSet.total}</b><br>binder · ${pct}%`;
}

/* ---------------- pack stage ---------------- */
function foilVars(set) {
  const [a, b] = FOIL[set.serie] || FOIL.base;
  return `--foil1:${a};--foil2:${b}`;
}
/* Base Set wrapper art variants, like the real 1999 print run. */
const BASE_VARIANTS = [
  { key: "charizard", name: "Charizard", image: "https://assets.tcgdex.net/en/base/base1/4", foil: ["#ff7a2e", "#7a1e00"] },
  { key: "blastoise", name: "Blastoise", image: "https://assets.tcgdex.net/en/base/base1/2", foil: ["#2ea6ff", "#0a2a6e"] },
  { key: "venusaur", name: "Venusaur", image: "https://assets.tcgdex.net/en/base/base1/15", foil: ["#37d67a", "#0a4a28"] },
];
let baseVariant = (() => {
  try { return localStorage.getItem("ppo-base-variant") || "charizard"; } catch { return "charizard"; }
})();
function packArt(set) {
  if (set.id === "base1") {
    const v = BASE_VARIANTS.find((x) => x.key === baseVariant) || BASE_VARIANTS[0];
    return { image: v.image, name: v.name, foil: v.foil };
  }
  return { image: set.chase && set.chase.image, name: set.chase && set.chase.name, foil: null };
}
function packHTML(set, mini = false) {
  const art = packArt(set);
  const logo = set.logo ? `<img class="pack-logo" src="${esc(set.logo)}.webp" alt="${esc(set.name)} logo" onerror="this.remove()">` : "";
  const artImg = art.image
    ? `<div class="pack-art"><img src="${esc(art.image)}/high.webp" alt="${esc(art.name || set.name)} artwork" ${mini ? 'loading="lazy"' : ""} onerror="this.remove()"></div>` : "";
  const symbol = set.symbol ? `<img class="pack-symbol" src="${esc(set.symbol)}.webp" alt="" onerror="this.remove()">` : "";
  return `
    ${artImg}
    <div class="pack-tint"></div>
    <div class="pack-sheen"></div>
    <div class="crinkle top"></div>
    <div class="pack-inner">
      <div class="pack-tcg"><span class="tcg-logo">Pokémon</span><span class="tcg-sub">TRADING CARD GAME</span></div>
      ${logo}
      ${set.logo ? "" : `<div class="pack-setname">${esc(set.name)}</div>`}
      <div class="pack-bottom">
        <span class="pack-age">6+</span>
        <span class="pack-meta">${packSize(set)} ADDITIONAL GAME CARDS</span>
        ${symbol}
      </div>
    </div>
    <div class="crinkle bottom"></div>`;
}
function packStyle(set) {
  const art = packArt(set);
  if (art.foil) return `--foil1:${art.foil[0]};--foil2:${art.foil[1]}`;
  return foilVars(set);
}
function showPack(set) {
  packState = { set, phase: "sealed", pulls: [], index: 0 };
  $("#reveal-area").hidden = true;
  $("#summary-area").hidden = true;
  $("#stage-msg").hidden = true;
  const area = $("#pack-area");
  area.hidden = false;
  area.innerHTML = `
    <div class="pack-scene" id="pack-scene">
      <div class="pack-shadow"></div>
      <div class="pack untouched" id="pack" style="${packStyle(set)}" role="button" aria-label="Swipe to rip the ${esc(set.name)} pack" tabindex="0">
        <div class="pack-peek">${cardBackHTML(set)}</div>
        <div class="pack-body">${packHTML(set)}</div>
        <div class="pack-flap">${packHTML(set)}</div>
        <div class="tear-guide" id="tear-guide"></div>
      </div>
    </div>`;
  $("#stage-hint").textContent = "Swipe across the top of the pack to tear it open — any direction works.";
  const variantPicker = set.id === "base1" ? `
    <div class="variant-picker" role="group" aria-label="Wrapper art">
      <span>Wrapper art</span>
      ${BASE_VARIANTS.map((v) => `<button class="variant-chip${v.key === baseVariant ? " active" : ""}" data-variant="${v.key}">${v.name}</button>`).join("")}
    </div>` : "";
  $("#stage-actions").innerHTML = `${variantPicker}<button class="btn rip-btn" id="rip-btn">RIP IT OPEN</button>`;
  $("#rip-btn").addEventListener("click", () => startRip(1, -0.25));
  document.querySelectorAll(".variant-chip").forEach((el) => el.addEventListener("click", () => {
    baseVariant = el.dataset.variant;
    try { localStorage.setItem("ppo-base-variant", baseVariant); } catch { /* ignore */ }
    showPack(set);
    updateStageBackdrop(set);
  }));
  attachTear($("#pack"));
  attachTilt($("#pack"));
}
function attachTilt(packEl) {
  const scene = $("#pack-scene");
  if (!scene || !packEl) return;
  scene.addEventListener("pointermove", (e) => {
    if (!packState || packState.phase !== "sealed") return;
    const r = packEl.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    packEl.style.setProperty("--mx", (px * 100).toFixed(1) + "%");
    packEl.style.setProperty("--my", (py * 100).toFixed(1) + "%");
    packEl.style.setProperty("--ry", ((px - 0.5) * 14).toFixed(2) + "deg");
    packEl.style.setProperty("--rx", ((0.5 - py) * 10).toFixed(2) + "deg");
  });
  scene.addEventListener("pointerleave", () => {
    packEl.style.setProperty("--ry", "0deg");
    packEl.style.setProperty("--rx", "0deg");
  });
}
function updateStageBackdrop(set) {
  const stage = $("#stage");
  const art = packArt(set);
  if (stage && art.image) stage.style.setProperty("--stage-art", `url("${art.image}/high.webp")`);
}
function attachTear(packEl) {
  let dragging = false, last = null, dist = 0, dirX = 1, dirY = 0, lastTick = 0;
  const flap = packEl.querySelector(".pack-flap");
  const guide = packEl.querySelector("#tear-guide");
  const scene = $("#pack-scene");
  packEl.addEventListener("pointerdown", (e) => {
    if (!packState || packState.phase !== "sealed") return;
    dragging = true; last = { x: e.clientX, y: e.clientY }; dist = 0; lastTick = 0;
    packEl.setPointerCapture(e.pointerId);
    packEl.classList.remove("untouched");
    crinkle(0.3, 0.06); buzz(6);
  });
  packEl.addEventListener("pointermove", (e) => {
    if (!dragging || !last) return;
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    const step = Math.hypot(dx, dy);
    if (step > 0) { dirX = dx / step; dirY = dy / step; }
    dist += step; last = { x: e.clientX, y: e.clientY };
    const width = packEl.getBoundingClientRect().width;
    const progress = Math.min(1, dist / (width * 0.95));
    const angle = Math.atan2(dirY, Math.abs(dirX) < 0.15 ? 0.15 * Math.sign(dirX || 1) : dirX);
    flap.style.transform = `translate(${dirX * progress * 46}px, ${-progress * 34 + dirY * progress * 20}px) rotate(${dirX * progress * 14}deg)`;
    guide.style.transform = `rotate(${Math.max(-0.6, Math.min(0.6, angle))}rad)`;
    guide.style.opacity = String(0.85 - progress * 0.5);
    if (progress - lastTick > 0.07) { lastTick = progress; crinkle(0.35 + progress * 0.6); buzz(4); }
    if (progress >= 0.72) { dragging = false; startRip(dirX, dirY); }
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    const width = packEl.getBoundingClientRect().width;
    if (dist / (width * 0.95) >= 0.38) startRip(dirX, dirY);
    else { flap.style.transition = "transform .3s ease"; flap.style.transform = ""; guide.style.transform = ""; setTimeout(() => { flap.style.transition = ""; }, 320); }
  };
  packEl.addEventListener("pointerup", end);
  packEl.addEventListener("pointercancel", end);
  packEl.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); startRip(1, -0.25); } });
  void scene;
}
async function startRip(dirX, dirY) {
  if (!packState || packState.phase !== "sealed") return;
  const set = packState.set;
  packState.phase = "ripping";
  const scene = $("#pack-scene");
  const packEl = $("#pack");
  const flap = packEl && packEl.querySelector(".pack-flap");
  $("#stage-actions").innerHTML = "";
  $("#stage-hint").textContent = "Ripping…";
  crinkle(1, 0.28); setTimeout(() => crinkle(0.8, 0.2), 90); buzz([18, 30, 26]);
  if (scene) scene.classList.add("torn");
  if (flap) {
    flap.style.transition = "transform .55s cubic-bezier(.2,.8,.3,1), opacity .55s";
    flap.style.transform = `translate(${dirX * 260}px, ${-190 + dirY * 120}px) rotate(${dirX * 52}deg)`;
    flap.style.opacity = "0";
  }
  let cards;
  try {
    cards = await fetchCardsForSet(set);
  } catch (err) {
    packState.phase = "sealed";
    showStageError(set, err);
    return;
  }
  const pulls = drawPack(set, cards);
  await pricePulls(pulls);
  const isNew = recordPulls(set, pulls);
  pulls.forEach((p) => { p.isNew = isNew.has(p.card.id); });
  packState.pulls = pulls;
  packState.index = 0;
  packState.phase = "reveal";
  updateStatsChip(); updateBinderProgress(); renderSelectorStates(); renderOwnHits();
  setTimeout(() => showReveal(), 620);
}
function showStageError(set, err) {
  $("#pack-area").hidden = true;
  const msg = $("#stage-msg");
  msg.hidden = false;
  msg.innerHTML = `<p>Couldn't load ${esc(set.name)} cards from TCGdex. Check your connection and try again.</p>
    <button class="btn" id="retry-pack">Try again</button>`;
  $("#stage-actions").innerHTML = "";
  $("#stage-hint").textContent = "";
  $("#retry-pack").addEventListener("click", () => selectSet(set.id));
  console.error(err);
}

/* ---------------- reveal ---------------- */
function finishBadges(p) {
  let h = "";
  if (p.firstEdition) h += `<span class="badge first">1ST EDITION</span>`;
  if (p.finish === "holo") h += `<span class="badge holo">HOLO</span>`;
  if (p.finish === "reverse") h += `<span class="badge rev">REVERSE</span>`;
  if (p.isNew) h += `<span class="badge new">NEW</span>`;
  return h;
}
function showReveal() {
  $("#pack-area").hidden = true;
  $("#summary-area").hidden = true;
  const area = $("#reveal-area");
  area.hidden = false;
  const { set, pulls, index } = packState;
  const p = pulls[index];
  const isHit = index === pulls.length - 1;
  area.innerHTML = `
    <div class="reveal">
      <div class="reveal-count">CARD ${index + 1} / ${pulls.length}${isHit ? " · THE HIT" : ""}</div>
      <div class="flip-card" id="flip-card" role="button" aria-label="Flip card" tabindex="0">
        <div class="flip-inner">
          <div class="flip-side">${cardBackHTML(set)}</div>
          <div class="flip-side flip-front">${cardFrontHTML(p.card)}${p.finish !== "normal" || tier(p.card.rarity) >= 80 ? `<div class="holo-shine"></div>` : ""}</div>
        </div>
      </div>
      <div class="reveal-info" id="reveal-info"><div class="rmeta">Tap the card to flip it</div></div>
    </div>`;
  $("#stage-hint").textContent = isHit ? "Last card — the hit. Flip it." : "Tap to flip, then tap again for the next card.";
  $("#stage-actions").innerHTML = `<button class="btn secondary" id="reveal-all">Reveal all</button>`;
  $("#reveal-all").addEventListener("click", showSummary);
  const flipEl = $("#flip-card");
  let flipped = false, startX = null;
  const advance = () => {
    if (!flipped) {
      flipped = true;
      flipEl.classList.add("flipped");
      crinkle(0.25, 0.05); buzz(isHit ? [20, 40, 30] : 8);
      if (isHit && (tier(p.card.rarity) >= 78 || (p.price || 0) >= 20)) confetti();
      $("#reveal-info").innerHTML = `
        <div class="rname">${esc(p.card.name)}${finishBadges(p)}</div>
        <div class="rmeta">${esc(set.name)} · #${esc(p.card.localId)} · ${esc(p.card.rarity)}</div>
        ${p.price != null ? `<div class="rprice">${money(p.price)}</div>` : (set.serie === "tcgp" ? `<div class="rmeta">Digital card — no market price</div>` : "")}`;
      $("#stage-actions").innerHTML = index < pulls.length - 1
        ? `<button class="btn" id="next-card">Next card →</button><button class="btn secondary" id="reveal-all">Reveal all</button>`
        : `<button class="btn" id="see-summary">See pack summary</button>`;
      const next = $("#next-card"); if (next) next.addEventListener("click", () => { packState.index++; showReveal(); });
      const all = $("#reveal-all"); if (all) all.addEventListener("click", showSummary);
      const sum = $("#see-summary"); if (sum) sum.addEventListener("click", showSummary);
    } else if (index < pulls.length - 1) {
      packState.index++; showReveal();
    } else showSummary();
  };
  flipEl.addEventListener("click", advance);
  flipEl.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); advance(); } });
  flipEl.addEventListener("pointermove", (e) => {
    const r = flipEl.getBoundingClientRect();
    flipEl.style.setProperty("--mx", (((e.clientX - r.left) / r.width) * 100).toFixed(1) + "%");
    flipEl.style.setProperty("--my", (((e.clientY - r.top) / r.height) * 100).toFixed(1) + "%");
  });
  flipEl.addEventListener("pointerdown", (e) => { startX = e.clientX; });
  flipEl.addEventListener("pointerup", (e) => {
    if (startX != null && Math.abs(e.clientX - startX) > 55 && flipped) advance();
    startX = null;
  });
}
function confetti() {
  const stage = $("#stage");
  const wrap = document.createElement("div");
  wrap.className = "confetti";
  const colors = ["#ffcb05", "#e3350d", "#2b5cff", "#37d67a", "#ff8ad8", "#7ae7ff"];
  for (let i = 0; i < 70; i++) {
    const el = document.createElement("i");
    el.style.left = Math.random() * 100 + "%";
    el.style.background = colors[i % colors.length];
    el.style.animationDuration = 1.4 + Math.random() * 1.4 + "s";
    el.style.animationDelay = Math.random() * 0.35 + "s";
    wrap.appendChild(el);
  }
  stage.appendChild(wrap);
  setTimeout(() => wrap.remove(), 3400);
}
function showSummary() {
  if (!packState) return;
  packState.phase = "summary";
  $("#pack-area").hidden = true;
  $("#reveal-area").hidden = true;
  const area = $("#summary-area");
  area.hidden = false;
  const { set, pulls } = packState;
  const total = pulls.reduce((a, p) => a + (p.price || 0), 0);
  const best = pulls.reduce((a, p) => ((p.price || 0) > (a.price || 0) ? p : a), pulls[0]);
  area.innerHTML = `
    <div class="summary">
      <h3>${esc(set.name)} pack</h3>
      <div class="pack-total">${total > 0 ? `Pack value ${money(total)}` : "Pack ripped!"}${best && best.price ? ` · Best pull: ${esc(best.card.name)} ${money(best.price)}` : ""}</div>
      <div class="summary-grid">
        ${pulls.map((p) => `
          <div class="pull-tile">
            <div class="thumb">${cardFrontHTML(p.card, "low")}${p.finish !== "normal" ? `<div class="holo-shine"></div>` : ""}</div>
            <div class="pname">${esc(p.card.name)}${p.isNew ? `<span class="badge new">NEW</span>` : ""}</div>
            <div class="prarity">#${esc(p.card.localId)} · ${esc(p.card.rarity)}${p.firstEdition ? " · 1st Ed" : ""}${p.finish === "holo" ? " · Holo" : p.finish === "reverse" ? " · Reverse" : ""}</div>
            ${p.price != null ? `<div class="pprice">${money(p.price)}</div>` : ""}
          </div>`).join("")}
      </div>
    </div>`;
  $("#stage-hint").textContent = "All pulls saved to your binder.";
  $("#stage-actions").innerHTML = `
    <button class="btn" id="rip-another">Rip another ${esc(set.name)}</button>
    <button class="btn secondary" id="go-binder">View binder</button>`;
  $("#rip-another").addEventListener("click", () => showPack(set));
  $("#go-binder").addEventListener("click", () => switchView("binder"));
}

/* ---------------- set selection ---------------- */
function filteredSets(query, era) {
  const q = (query || "").trim().toLowerCase();
  return SETS.filter((s) =>
    (!era || era === "all" || s.serie === era) &&
    (!q || s.name.toLowerCase().includes(q) || s.id.toLowerCase() === q));
}
function chaseThumb(set, size = "low") {
  if (set.chase && set.chase.image) {
    return `<img class="cardface" src="${esc(set.chase.image)}/${size}.webp" alt="${esc(set.chase.name)}" loading="lazy" onerror="this.outerHTML=window.__placeholder('${esc(set.chase.name).replace(/'/g, "\\'")}','')">`;
  }
  return placeholderHTML(set.chase ? set.chase.name : set.name, "");
}
function renderSelector() {
  const sets = filteredSets($("#set-search").value, $("#era-filter").value);
  $("#booster-scroll").innerHTML = sets.length ? sets.map((s) => `
    <button class="booster-chip${currentSet && s.id === currentSet.id ? " active" : ""}" data-set="${esc(s.id)}" title="${esc(s.name)}">
      <div class="thumb">${chaseThumb(s)}</div>
      <div class="bname">${esc(s.name)}</div>
      <div class="byear">${esc((s.release || "").slice(0, 4))} · ${esc(ERA_NAME[s.serie] || s.serie)}</div>
      <div class="bprog" data-prog="${esc(s.id)}"></div>
    </button>`).join("")
    : `<p class="muted">No boosters match that search.</p>`;
  document.querySelectorAll(".booster-chip").forEach((el) =>
    el.addEventListener("click", () => selectSet(el.dataset.set)));
  renderSelectorStates();
}
function renderSelectorStates() {
  document.querySelectorAll("[data-prog]").forEach((el) => {
    const set = SETS.find((s) => s.id === el.dataset.prog);
    if (!set) return;
    const owned = ownedInSet(set.id);
    el.textContent = owned ? `${owned}/${set.total} in binder` : "";
  });
  document.querySelectorAll(".booster-chip").forEach((el) =>
    el.classList.toggle("active", !!currentSet && el.dataset.set === currentSet.id));
}
function renderBoosters() {
  const sets = filteredSets($("#boosters-search").value, $("#boosters-era").value);
  $("#boosters-count").textContent = `${sets.length} of ${SETS.length} boosters`;
  $("#boosters-grid").innerHTML = sets.map((s) => {
    const owned = ownedInSet(s.id);
    return `
    <button class="booster-card" data-set="${esc(s.id)}">
      <div class="mini-pack" style="${packStyle(s)}">${packHTML(s, true)}</div>
      <div class="bname">${esc(s.name)}</div>
      <div class="bmeta">${esc((s.release || "").slice(0, 4))} · ${esc(ERA_NAME[s.serie] || s.serie)} · ${s.total} cards</div>
      <div class="bprog">${owned ? `${owned}/${s.total} in binder` : `Chase: ${esc(s.chase ? s.chase.name : "—")}`}</div>
    </button>`;
  }).join("") || `<p class="muted">No boosters match that search.</p>`;
  document.querySelectorAll(".booster-card").forEach((el) =>
    el.addEventListener("click", () => { selectSet(el.dataset.set); switchView("rip"); window.scrollTo({ top: 0, behavior: "smooth" }); }));
}
async function selectSet(id) {
  const set = SETS.find((s) => s.id === id);
  if (!set) return;
  currentSet = set;
  $("#set-name").textContent = set.name;
  $("#set-meta").textContent = `${ERA_NAME[set.serie] || set.serie} · ${set.release || ""} · ${set.total} cards · ${packSize(set)} per pack`;
  const logo = $("#set-logo");
  if (set.logo) { logo.src = set.logo + ".webp"; logo.alt = set.name + " logo"; logo.hidden = false; logo.onerror = () => { logo.hidden = true; }; }
  else logo.hidden = true;
  updateBinderProgress();
  renderSelectorStates();
  updateStageBackdrop(set);
  showPack(set);
  loadBestHits(set);
  const binderSel = $("#binder-set");
  if (binderSel && binderSel.value !== set.id) { binderSel.value = set.id; renderBinder(); }
}

/* ---------------- best hits ---------------- */
let hitsToken = 0;
async function loadBestHits(set) {
  const token = ++hitsToken;
  const rail = $("#hits-rail");
  $("#best-hits-sub").textContent = `Top 5 chase cards in ${set.name}`;
  rail.innerHTML = `<p class="muted">Loading chase cards…</p>`;
  try {
    const cards = await fetchCardsForSet(set);
    if (token !== hitsToken) return;
    const candidates = [...cards].sort((a, b) => tier(b.rarity) - tier(a.rarity)).slice(0, 36);
    let ranked;
    if (set.serie === "tcgp") {
      ranked = candidates.slice(0, 5).map((card) => ({ card, price: null }));
    } else {
      const priced = await Promise.all(candidates.map(async (card) => ({
        card, price: await fetchPrice(card, card.variants && card.variants.holo ? "holo" : "normal", false),
      })));
      if (token !== hitsToken) return;
      ranked = priced.sort((a, b) => (b.price || 0) - (a.price || 0) || tier(b.card.rarity) - tier(a.card.rarity)).slice(0, 5);
    }
    rail.innerHTML = ranked.map(({ card, price }, i) => {
      const owned = collection.owned[card.id];
      return `<div class="hit-tile">
        <div class="thumb"><span class="rank">#${i + 1}</span>${cardFrontHTML(card, "low")}</div>
        <div class="pname">${esc(card.name)}</div>
        <div class="prarity">#${esc(card.localId)} · ${esc(card.rarity)}</div>
        ${price != null ? `<div class="pprice">${money(price)}</div>` : ""}
        <div class="powned${owned ? " owned" : ""}">${owned ? `✓ In your binder ×${owned.count}` : "Not pulled yet"}</div>
      </div>`;
    }).join("");
  } catch (err) {
    if (token === hitsToken) rail.innerHTML = `<p class="muted">Couldn't load Best Hits right now.</p>`;
    console.error(err);
  }
}
function renderOwnHits() {
  const rail = $("#own-hits");
  if (!rail) return;
  const best = [...collection.pulls].filter((p) => p.price != null)
    .sort((a, b) => b.price - a.price).slice(0, 5);
  if (!best.length) {
    rail.innerHTML = `<p class="muted">${collection.totalPacks ? "No priced pulls yet — Pocket cards don't carry market prices." : "Rip a pack to start your collection."}</p>`;
    return;
  }
  rail.innerHTML = best.map((p, i) => {
    const set = SETS.find((s) => s.id === p.setId);
    return `<div class="hit-tile">
      <div class="thumb"><span class="rank">#${i + 1}</span>${cardFrontHTML(p, "low")}</div>
      <div class="pname">${esc(p.name)}${p.firstEdition ? `<span class="badge first">1ST ED</span>` : ""}</div>
      <div class="prarity">${esc(set ? set.name : p.setId)} · #${esc(p.localId)}</div>
      <div class="pprice">${money(p.price)}</div>
    </div>`;
  }).join("");
}

/* ---------------- binder ---------------- */
let binderToken = 0;
async function renderBinder() {
  const setId = $("#binder-set").value || (currentSet && currentSet.id);
  const set = SETS.find((s) => s.id === setId);
  renderBinderStats();
  renderOwnHits();
  if (!set) return;
  const token = ++binderToken;
  const grid = $("#binder-grid");
  grid.innerHTML = `<p class="muted">Loading ${esc(set.name)} binder…</p>`;
  try {
    const cards = await fetchCardsForSet(set);
    if (token !== binderToken) return;
    const filter = $("#binder-filter").value;
    const sorted = [...cards].sort((a, b) =>
      String(a.localId).localeCompare(String(b.localId), undefined, { numeric: true }));
    const tiles = sorted.filter((c) => {
      const owned = !!collection.owned[c.id];
      return filter === "all" || (filter === "owned" && owned) || (filter === "missing" && !owned);
    }).map((c) => {
      const owned = collection.owned[c.id];
      return `<div class="binder-tile${owned ? "" : " missing"}">
        <div class="thumb">${owned ? cardFrontHTML(c, "low") : cardBackHTML(set)}${owned && owned.count > 1 ? `<span class="count">×${owned.count}</span>` : ""}</div>
        <div class="pname">${esc(c.name)}</div>
        <div class="pmeta">#${esc(c.localId)} · ${esc(c.rarity)}${owned && owned.price != null ? ` · ${money(owned.price)}` : ""}</div>
      </div>`;
    });
    grid.innerHTML = tiles.length ? tiles.join("") : `<p class="muted">Nothing here yet for this filter.</p>`;
  } catch (err) {
    if (token === binderToken) grid.innerHTML = `<p class="muted">Couldn't load this binder. Check your connection and retry.</p>`;
    console.error(err);
  }
}
function renderBinderStats() {
  const unique = Object.keys(collection.owned).length;
  const totalCards = Object.values(collection.owned).reduce((a, o) => a + o.count, 0);
  const best = collection.pulls.reduce((a, p) => ((p.price || 0) > (a && a.price || 0) ? p : a), null);
  $("#binder-stats").innerHTML = `
    <div class="stat"><b>${collection.totalPacks}</b><span>PACKS RIPPED</span></div>
    <div class="stat"><b>${unique}</b><span>UNIQUE CARDS</span></div>
    <div class="stat"><b>${totalCards}</b><span>TOTAL PULLS</span></div>
    <div class="stat"><b>${money(collectionValue())}</b><span>COLLECTION VALUE</span></div>
    <div class="stat"><b>${best && best.price ? money(best.price) : "—"}</b><span>BEST PULL${best ? " · " + esc(best.name).toUpperCase() : ""}</span></div>`;
}

/* ---------------- views & init ---------------- */
function switchView(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === name));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
  if (name === "boosters") renderBoosters();
  if (name === "binder") renderBinder();
}
function fillEraSelect(sel) {
  sel.innerHTML = `<option value="all">All eras</option>` +
    ERAS.map(([id, name]) => `<option value="${id}">${name}</option>`).join("");
}
async function init() {
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => switchView(t.dataset.view)));
  fillEraSelect($("#era-filter")); fillEraSelect($("#boosters-era"));
  $("#set-search").addEventListener("input", renderSelector);
  $("#era-filter").addEventListener("change", renderSelector);
  $("#boosters-search").addEventListener("input", renderBoosters);
  $("#boosters-era").addEventListener("change", renderBoosters);
  $("#binder-filter").addEventListener("change", renderBinder);
  $("#binder-set").addEventListener("change", renderBinder);
  $("#reset-set").addEventListener("click", () => {
    const setId = $("#binder-set").value;
    const set = SETS.find((s) => s.id === setId);
    if (!set || !confirm(`Reset your ${set.name} binder? This removes its pulls from this browser.`)) return;
    for (const [id, o] of Object.entries(collection.owned)) if (o.setId === setId) delete collection.owned[id];
    collection.pulls = collection.pulls.filter((p) => p.setId !== setId);
    collection.totalPacks -= collection.packsBySet[setId] || 0;
    delete collection.packsBySet[setId];
    saveCollection(); updateStatsChip(); updateBinderProgress(); renderBinder(); renderSelectorStates();
    toast(`${set.name} binder reset.`);
  });
  $("#reset-all").addEventListener("click", () => {
    if (!confirm("Reset your whole collection? Every pack and pull in this browser will be cleared.")) return;
    collection = { owned: {}, packsBySet: {}, totalPacks: 0, pulls: [] };
    saveCollection(); updateStatsChip(); updateBinderProgress(); renderBinder(); renderSelectorStates();
    toast("Collection reset. Fresh binder, fresh luck.");
  });
  updateStatsChip();
  $("#pack-area").innerHTML = `<div class="stage-msg"><div class="spinner"></div>Loading 166 boosters…</div>`;
  try {
    const res = await fetch("data/sets.json");
    if (!res.ok) throw new Error("sets.json " + res.status);
    SETS = await res.json();
  } catch (err) {
    $("#pack-area").innerHTML = `<div class="stage-msg">Couldn't load the booster catalog.<br><button class="btn" onclick="location.reload()">Reload</button></div>`;
    console.error(err);
    return;
  }
  $("#brand-sub").textContent = `${SETS.length} boosters · Base Set → Mega Evolution`;
  $("#binder-set").innerHTML = SETS.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${esc((s.release || "").slice(0, 4))})</option>`).join("");
  renderSelector();
  renderBoosters();
  await selectSet("base1");
}
if (typeof document !== "undefined" && document.querySelector("#pack-area")) {
  document.addEventListener("DOMContentLoaded", init);
}
/* Exported for local logic tests under Node; unused in the browser. */
if (typeof module !== "undefined" && module.exports) {
  module.exports = { tier, bucket, packSize, drawPack, weightedPick, sample };
}
