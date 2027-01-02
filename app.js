"use strict";
/* Pokémon Pack Opening — public standalone version.
   Data: TCGdex (https://tcgdex.dev) GraphQL for set/card lists, REST for pricing.
   Binder persists per-visitor in localStorage. No build step; the only
   backend is the optional leaderboard function in api/leaderboard.js. */

const GQL = "https://api.tcgdex.net/v2/graphql";
const REST = "https://api.tcgdex.net/v2/en";
const LS_KEY = "ppo-collection-v1";
const LS_PRICE = "ppo-prices-v1";
const LS_ADV = "ppo-adventure-v1";
const LS_PLAYER = "ppo-player-v1";
const LS_PENDING = "ppo-pending-pack-v1";
const LS_UI = "ppo-ui-v1";
const LS_WISHLIST = "ppo-wishlist-v1";
const LS_FAVORITES = "ppo-favorites-v1";

/* ---- Christmas giveaway / leaderboard config ----
   EDIT HERE: prize cards and the final deadline wording live in this one spot.
   Until the owner finalizes them, the copy below stays a teaser and does not
   promise specific cards. */
const LEADERBOARD_CONFIG = {
  eventName: "Christmas Giveaway",
  headline: "Top verified player takes home real cards",
  prizeText: "The owner is putting up some of his own real cards for the top verified Adventure player this Christmas. Exact prize cards are still being picked — check back soon.",
  deadlineText: "Standings lock on Christmas night, Dec 25 at 11:59pm ET.",
  // Dec 25, 11:59pm Eastern (EST = UTC-5). Year is filled in at runtime.
  deadlineMonth: 11, deadlineDay: 25, deadlineHourUTC: 4, deadlineMinuteUTC: 59,
  rules: [
    "Rankings are by Adventure net worth: your balance + the cards you still hold at full market value. Selling to the shop pays 88% of market, so selling slightly lowers your score by the shop's 12% cut — hold big hits if you're chasing the board. Best single pull is shown as a second board. Slabs count at raw value on the leaderboard — grade premium is for collectors/market.",
    "To be prize-eligible, your entry must include your Showcase Binder link — that's how the top run gets verified — and a contact we can actually reach.",
    "The winner is the top <b>verified</b> player when standings lock. Scores that can't be verified, or that look tampered with, can be removed.",
    "US winners get the prize cards shipped to them. Winners outside the US get the equivalent value via Cash App instead.",
    "Adventure dollars are in-game only. The giveaway prize is a gift from the owner, not a cash-out of in-game balance.",
  ],
};
const PRICE_TTL = 24 * 60 * 60 * 1000;

const ERAS = [
  ["base", "Base (WOTC)"], ["gym", "Gym"], ["neo", "Neo"], ["lc", "Legendary Collection"],
  ["ecard", "E-Card"], ["ex", "EX"], ["pop", "POP"], ["dp", "Diamond & Pearl"],
  ["pl", "Platinum"], ["hgss", "HeartGold & SoulSilver"], ["col", "Call of Legends"],
  ["bw", "Black & White"], ["mc", "McDonald's"], ["xy", "XY"], ["sm", "Sun & Moon"],
  ["swsh", "Sword & Shield"], ["sv", "Scarlet & Violet"],
  ["me", "Mega Evolution"], ["promo", "Promos"],
];
const ERA_NAME = Object.fromEntries(ERAS);
const FOIL = {
  base: ["#2b5cff", "#101c5e"], gym: ["#7a4bff", "#2a1060"], neo: ["#00a8a8", "#063a4a"],
  lc: ["#c99700", "#5e4300"], ecard: ["#ff7a3c", "#6e2400"], ex: ["#e3350d", "#5e0d00"],
  pop: ["#ff5c8a", "#6e1030"], dp: ["#3c8bff", "#0a2a6e"], pl: ["#9fb4d8", "#33415e"],
  hgss: ["#e8b13c", "#6e4a00"], col: ["#5c6cff", "#1a2060"], bw: ["#4a4a55", "#0c0c12"],
  mc: ["#ffc72c", "#a31212"], xy: ["#2ea6ff", "#0a3a6e"], sm: ["#ff8a3c", "#6e2a00"],
  swsh: ["#c93cff", "#3c0a5e"], sv: ["#ff4b6e", "#5e0a24"], tcgp: ["#7ae7ff", "#1a4a6e"],
  me: ["#37d67a", "#0a4a28"], promo: ["#f5c518", "#0c0c12"],
};

/* ---------------- state ---------------- */
let SETS = [];
let ALL_SETS = [], DIGITAL_SETS = [];
const findSet = (id) => ALL_SETS.find((s) => s.id === id) || ALL_SETS.find((s) => (s.subs || []).includes(id)) || null;
let currentSet = null;
let cardsCache = new Map(); // setId -> cards[]
const cardRequests = new Map(); // reuse the in-flight catalog request
let collection = loadCollection();
let priceCache = pruneExpiredPrices(loadJSON(LS_PRICE, {}));
let packState = null; // {set, pulls, index, phase, mode, price, id, flipped}
let playMode = "free"; // "free" | "adventure"
let adventure = loadAdventure();
let pendingPack = loadPendingPack(); // interrupted pack, resumed on load
let ripToken = 0; // invalidates in-flight rips when the stage resets

/* Expired entries were never removed, so the cache grew until localStorage
   filled up and every later save silently failed. Drop them on load. */
function pruneExpiredPrices(cache) {
  const now = Date.now();
  const out = {};
  for (const [k, v] of Object.entries(cache || {})) {
    if (v && typeof v.ts === "number" && now - v.ts < PRICE_TTL) out[k] = v;
  }
  return out;
}
function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return fallback; }
}
function loadCollection() {
  const c = loadJSON(LS_KEY, null);
  if (c && c.owned) {
    if (!Array.isArray(c.countedPacks)) c.countedPacks = [];
    if (!c.packsBySet) c.packsBySet = {};
    if (!Array.isArray(c.pulls)) c.pulls = [];
    return c;
  }
  return { owned: {}, packsBySet: {}, totalPacks: 0, pulls: [], countedPacks: [] };
}
function saveCollection() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(collection)); } catch { /* full/blocked: keep playing in-memory */ }
}
function loadAdventure() {
  const a = loadJSON(LS_ADV, null);
  if (a && typeof a.balance === "number" && Array.isArray(a.cards)) {
    if (!Array.isArray(a.countedPacks)) a.countedPacks = [];
    if (!("pendingPaidId" in a)) a.pendingPaidId = null;
    if (!("lastPromoVaultBuy" in a)) a.lastPromoVaultBuy = null;
    return a;
  }
  return { balance: 0, lastSpin: null, packsOpened: 0, totalSpent: 0, totalSold: 0,
           bestPull: null, cards: [], onboarded: false, spins: 0,
           countedPacks: [], pendingPaidId: null, lastPromoVaultBuy: null };
}
/* In-page confirm dialog. Native confirm() is blocked or silently "Cancel" in some browsers/webviews,
   which made Sell bulk look dead; this one always shows. */
function appConfirm(text, yes = "Yes, do it", no = "Cancel") {
  return new Promise((resolve) => {
    const old = document.getElementById("app-confirm"); if (old) old.remove();
    const m = document.createElement("div");
    m.id = "app-confirm"; m.className = "lc-modal";
    m.innerHTML = '<div class="lc-card ac-card" role="alertdialog" aria-modal="true" aria-labelledby="ac-text"><p class="ac-text" id="ac-text"></p><div class="ac-row"><button type="button" class="btn" data-y></button><button type="button" class="btn secondary" data-n></button></div></div>';
    m.querySelector("#ac-text").textContent = text;
    m.querySelector("[data-y]").textContent = yes; m.querySelector("[data-n]").textContent = no;
    const done = (v) => { m.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); done(false); } };
    m.addEventListener("click", (e) => { if (e.target === m) done(false); });
    m.querySelector("[data-y]").addEventListener("click", () => done(true));
    m.querySelector("[data-n]").addEventListener("click", () => done(false));
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(m);
    m.querySelector("[data-y]").focus();
  });
}
function saveAdventure() {
  try { localStorage.setItem(LS_ADV, JSON.stringify(adventure)); } catch { /* keep playing in-memory */ }
  // EVERY balance/card mutation funnels through here (wheel, pack buys,
  // sells, quests/level-ups/achievements via game.js gainCash, login
  // calendar, encounters): one reactive path repaints every balance
  // display + chooser affordability. Market trades mutate the server
  // save instead and re-enter via __ppoReloadState -> renderBalance().
  try { scheduleBalanceRender(); } catch { /* early boot */ }
}
/* Promo Vault is deliberately generous value, so Adventure allows one
   purchase per local calendar day (same date logic as the daily wheel).
   Free play is unlimited. The buy date is stamped in applyPendingPayment,
   in the same saveAdventure() as the money moving, so an interrupted pack
   resumes without burning a second allowance and a load-time close before
   payment burns nothing. */
function promoVaultBoughtToday() {
  return adventure.lastPromoVaultBuy === localDateKey();
}
function promoVaultDailyLocked(set) {
  return !!set && set.id === "promovault" && playMode === "adventure" && promoVaultBoughtToday();
}
function savePrices() {
  try { localStorage.setItem(LS_PRICE, JSON.stringify(priceCache)); } catch { /* ignore */ }
}

/* ---- interrupted-pack recovery ----
   A pack is persisted to localStorage the moment it is committed (paid +
   drawn), before the reveal starts. Closing/reloading mid-rip or mid-flip
   resumes the same pack; crediting is idempotent via deterministic pull
   uids + countedPacks, so a pack can never be lost or double-credited. */
function loadPendingPack() {
  const p = loadJSON(LS_PENDING, null);
  if (p && p.id && p.setId && Array.isArray(p.pulls) && p.pulls.length) return p;
  return null;
}
function savePendingPack() {
  try {
    if (pendingPack) localStorage.setItem(LS_PENDING, JSON.stringify(pendingPack));
    else localStorage.removeItem(LS_PENDING);
  } catch { /* storage full/blocked: in-memory state still plays */ }
}
function clearPendingPack() {
  pendingPack = null;
  savePendingPack();
}
function serializePulls(pulls) {
  return pulls.map((p) => ({
    uid: p.uid || null,
    card: { id: p.card.id, name: p.card.name, image: p.card.image,
            localId: p.card.localId, rarity: p.card.rarity, setId: p.card.setId },
    finish: p.finish, firstEdition: !!p.firstEdition,
    price: p.price ?? null, isNew: !!p.isNew,
    ownedCount: p.ownedCount ?? null, wishlistHit: !!p.wishlistHit,
  }));
}
function syncPendingProgress() {
  if (!pendingPack || !packState || packState.id !== pendingPack.id) return;
  pendingPack.index = packState.index;
  pendingPack.phase = packState.phase === "summary" ? "summary" : "reveal";
  pendingPack.flipped = !!packState.flipped;
  savePendingPack();
}
/* Remember mode + selected set so a reload lands where the player left
   off instead of always resetting to Base Set free play. */
function saveUI() {
  try {
    localStorage.setItem(LS_UI, JSON.stringify({
      mode: playMode, setId: currentSet ? currentSet.id : null,
    }));
  } catch { /* ignore */ }
}
function clearFilters(searchSel, eraSel, rerender) {
  const s = $(searchSel), e = $(eraSel);
  if (s) s.value = "";
  if (e) e.value = "all";
  rerender();
}

/* ---------------- helpers ---------------- */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
/* Under a dollar reads as cents ("6¢") so a $0.06 bulk card can never be misread as $6.06. */
const money = (n) => {
  if (n == null || isNaN(n)) return "";
  const v = Number(n);
  if (v !== 0 && Math.abs(v) < 0.995) return (v < 0 ? "−" : "") + Math.max(1, Math.round(Math.abs(v) * 100)) + "¢";
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const rand = (arr) => arr[Math.floor(Math.random() * arr.length)];
const money0 = (n) => { const v = Number(n) || 0; return "$" + (v < 10 && Math.abs(v - Math.round(v)) > 0.001 ? v.toFixed(2) : Math.round(v).toLocaleString("en-US")); };
/* Selling to the shop pays 88% of a card's market value (a dealer's cut). */
const SELL_RATE = 0.88;
const payoutOf = (v) => Math.round(v * SELL_RATE * 100) / 100;
/* Host test account ("king", see shared/progress.js): free Adventure packs
   through 2026-12-26 ET, excluded from the leaderboard server-side. The
   server flag (user.testUnlimited via cloud.js) is authoritative; the
   username+expiry check is the same rule for local testing. Balance is
   never topped up, so nothing fake persists after expiry. */
function kingTest() {
  try {
    if (window.__ppoTestUnlimited) return true;
    return !!(window.PPOProgress && window.Cloud && Cloud.user &&
      PPOProgress.isTestUnlimited(Cloud.user.username));
  } catch { return false; }
}
const canAfford = (price) => kingTest() || adventure.balance >= price;
const balanceLabel = () => (kingTest() ? "∞ TEST" : money(adventure.balance));

/* ---- central balance rendering (playtest finding 3) ----
   One reactive path for every balance display. Root cause of the stale
   chooser: saveAdventure() only re-rendered the Adventure hub, so the
   Rip-tab booster chooser (selector-note balance + tile locked/"need
   $X more" aria), the Free Market cash bar, and any summary balance
   kept their render-time values while the header chip updated.
   Now saveAdventure() -> scheduleBalanceRender() (coalesced) ->
   renderBalance() (all text displays) + updateAffordability() (chooser
   + shop tiles in place, preserving scroll/focus/search) + a full
   renderAdventure() for hub stats/collection/quests. A save landing
   mid-wheel-spin reschedules instead of being dropped. */
let balanceRenderTimer = 0;
let balanceAnimating = false; // animateBalance owns #adv-balance while counting
function advNetworthText() {
  return kingTest()
    ? "Host test account — free packs until Dec 26, excluded from the leaderboard"
    : `Net worth ${money(adventureNetWorth())} · cards ${money(adventureCollectionValue())} raw market · sell-all ${money(adventureSellAllValue())} (88% of raw)` +
      (adventureGradedCollectionValue() > adventureCollectionValue()
        ? ` · slab value ${money(adventureGradedCollectionValue())} (collector/market)` : "");
}
function renderBalance() {
  if (typeof document === "undefined") return;
  try { if (document.getElementById("stats-chip")) updateStatsChip(); } catch { /* early boot */ }
  const bal = document.getElementById("adv-balance");
  if (bal && !balanceAnimating && !(typeof wheelSpinning !== "undefined" && wheelSpinning))
    bal.textContent = balanceLabel();
  const nw = document.getElementById("adv-networth");
  if (nw) { try { nw.textContent = advNetworthText(); } catch { /* sets not loaded yet */ } }
  const selBal = document.getElementById("selector-balance");
  if (selBal) selBal.textContent = playMode === "adventure" ? ` · Adventure prices · balance ${balanceLabel()}` : "";
  document.querySelectorAll("[data-balance-live]").forEach((el) => { el.textContent = balanceLabel(); });
  // Free Market cash bar follows local mutations (e.g. calendar claim
  // while the market is open); fmLoad() still overwrites with the
  // server balance after trades.
  try { if (typeof window !== "undefined" && window.fmSyncBalance) window.fmSyncBalance(adventure.balance); } catch { /* ignore */ }
  try { if (typeof renderFirstRun === "function") renderFirstRun(); } catch { /* ignore */ }
  try { // guest/local earnings line on the leaderboard follows too
    const lbMe = document.getElementById("lb-me");
    if (lbMe && lbMe.innerHTML && typeof renderLeaderboardMe === "function") renderLeaderboardMe();
  } catch { /* ignore */ }
}
/* Repaint locked / daily-locked / "need $X more" on every chooser tile
   (Rip selector + Adventure shop) in place from the live balance. */
function updateAffordability() {
  if (typeof document === "undefined") return;
  document.querySelectorAll(".booster-chip[data-set], .shop-card[data-shop-set]").forEach((el) => {
    const isShop = el.classList.contains("shop-card");
    const id = isShop ? el.dataset.shopSet : el.dataset.set;
    const price = Number(el.dataset.price) || 0;
    const name = el.dataset.name || id;
    const daily = id === "promovault" && (isShop || playMode === "adventure");
    const bought = daily && promoVaultBoughtToday();
    const locked = (isShop || playMode === "adventure") && !canAfford(price);
    el.classList.toggle("locked", locked || bought);
    el.classList.toggle("daily-locked", bought);
    el.setAttribute("aria-label", isShop
      ? `${name} pack, ${money0(price)}${daily ? ", limit 1 per day in Adventure" : ""}${locked ? `, need ${money(price - adventure.balance)} more` : bought ? ", bought today, back tomorrow" : ""}`
      : `${name}${daily ? ", limit 1 per day in Adventure" : ""}${bought ? ", bought today, back tomorrow" : locked ? `, need ${money(price - adventure.balance)} more` : ""}`);
  });
  // Sealed Adventure pack on the stage: if affordability (or the free
  // login-reward pack) flipped, repaint it so its locked state, hint
  // and Daily-wheel button match the new balance. Sealed only — a paid
  // pack in reveal/summary is never reset by a balance change.
  try {
    if (typeof packState !== "undefined" && packState && packState.phase === "sealed" &&
        typeof currentSet !== "undefined" && currentSet && playMode === "adventure" &&
        typeof showPack === "function" && document.getElementById("pack")) {
      const key = [canAfford(packPrice(currentSet)), promoVaultBoughtToday(),
        currentSet.id === "base1" && (adventure.freeBasePacks || 0) > 0].join(":");
      const packEl = document.getElementById("pack");
      if (packEl.dataset.affordKey && packEl.dataset.affordKey !== key) showPack(currentSet);
      else packEl.dataset.affordKey = key;
    }
  } catch { /* stage not ready */ }
}
function scheduleBalanceRender(delay = 30) {
  if (balanceRenderTimer) return; // coalesce bursts (quest + level + achievement in one save chain)
  balanceRenderTimer = setTimeout(() => {
    balanceRenderTimer = 0;
    if (typeof wheelSpinning !== "undefined" && wheelSpinning) { scheduleBalanceRender(250); return; } // retry, never drop
    try { renderBalance(); } catch { /* ignore */ }
    try { updateAffordability(); } catch { /* ignore */ }
    try {
      if (typeof renderAdventure === "function" && document.getElementById("adv-balance")) renderAdventure(false);
    } catch { /* ignore */ }
    try { updateAffordability(); } catch { /* shop tiles were just rebuilt; selector tiles persist */ }
  }, delay);
}
/* ---- end central balance rendering ---- */
const REDUCED_MOTION = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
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
/* TCGdex has no scan for a few promos; TCGplayer's product CDN does.
   Direct .jpg URLs must not get the TCGdex /low.webp|/high.webp suffix. */
const IMAGE_OVERRIDES = {
  "miscp-001": "https://tcgplayer-cdn.tcgplayer.com/product/108589_in_1000x1000.jpg", // Ancient Mew
  "swshp-SWSH301": "https://tcgplayer-cdn.tcgplayer.com/product/505996_in_1000x1000.jpg", // Lugia V
};
function sizedImage(image, size = "high") {
  if (!image) return null;
  return /\.(?:jpe?g|png|webp)(?:\?.*)?$/i.test(image) ? image : `${image}/${size}.webp`;
}
/* Baked fallback scans (data/image-fallbacks.json, loaded in init):
   ~1,180 cards have no image in TCGdex (Classic Collection reprints,
   Trainer/Galarian Galleries, Shiny Vault, McDonald's, MEP promos…).
   The map points each at a verified scan — the real asset where one
   exists under a variant path, else TCGplayer's CDN, else the same
   card's original printing. A hit should never render blank. */
let IMAGE_FALLBACKS = {};
/* data/pack-stats.json: per-set price + simulated value (4,000 packs each, scripts in ECONOMY_AUDIT.md):
   { price, ev (average pack value), med (typical pack), beat (% of packs worth more than the price), odds: [[rarity, 1-in-N]] } */
let PACK_STATS = {};
function resolveImage(card) {
  if (!card) return null;
  return IMAGE_OVERRIDES[card.id] || card.image || IMAGE_FALLBACKS[card.id] || null;
}
function imgUrl(card, size = "high") {
  return sizedImage(resolveImage(card), size);
}
function fallbackImgUrl(card, size = "high") {
  if (!card) return null;
  const primary = IMAGE_OVERRIDES[card.id] || card.image;
  const fb = IMAGE_FALLBACKS[card.id];
  if (!fb || fb === primary) return null;
  return sizedImage(fb, size);
}
const preloaded = new Set();
function preloadCards(cards, size = "high") {
  for (const c of cards) {
    const u = imgUrl(c, size);
    if (!u || preloaded.has(u)) continue;
    preloaded.add(u);
    const im = new Image(); im.decoding = "async"; im.src = u;
    if (im.decode) im.decode().catch(() => { /* decode at flip time instead */ });
  }
}
function cardFrontHTML(card, size = "high", eager = false) {
  const u = imgUrl(card, size);
  if (!u) return placeholderHTML(card.name, card.localId, card.rarity, card.setId);
  const fb = fallbackImgUrl(card, size);
  return `<img class="cardface" draggable="false" src="${esc(u)}" alt="${esc(card.name)}"` +
    ` loading="${eager ? "eager" : "lazy"}"${eager ? ' fetchpriority="high"' : ""}` +
    (fb ? ` data-fb="${esc(fb)}"` : "") +
    ` data-name="${esc(card.name)}" data-local="${esc(card.localId || "")}"` +
    ` data-rarity="${esc(card.rarity || "")}" data-set="${esc(card.setId || "")}"` +
    ` data-img-fallback>`;
}
/* Primary 404s (rare, e.g. dc1-1) -> baked fallback scan -> styled
   placeholder. data-fb is cleared before retrying so it can't loop. */
function imgFallback(el) {
  const fb = el.getAttribute("data-fb");
  if (fb) { el.removeAttribute("data-fb"); el.src = fb; return; }
  el.outerHTML = placeholderHTML(el.getAttribute("data-name"), el.getAttribute("data-local"),
    el.getAttribute("data-rarity"), el.getAttribute("data-set"));
}
function placeholderHTML(name, localId, rarity, setId) {
  const set = setId && typeof SETS !== "undefined" ? SETS.find((s) => s.id === setId) : null;
  return `<div class="cardface-placeholder" role="img" aria-label="${esc(name || "Card")} (no scan available)">
    <div class="ph-frame">
      <div class="ph-ball" aria-hidden="true"></div>
      <b>${esc(name || "Unknown card")}</b>
      ${rarity && rarity !== "None" ? `<span class="ph-rarity">${esc(rarity)}</span>` : ""}
      <span>#${esc(localId || "?")}${set ? ` · ${esc(set.name)}` : ""}</span>
      <span class="ph-note">No scan available</span>
    </div>
  </div>`;
}
if (typeof window !== "undefined") { window.__placeholder = placeholderHTML; window.__imgFallback = imgFallback; }
/* Image error handling without inline onerror= attributes (CSP script-src
   'self' blocks those). Error events don't bubble, so listen in capture
   phase; data attributes say which fallback each image wants. */
if (typeof document !== "undefined") {
  document.addEventListener("error", (e) => {
    const el = e.target;
    if (!el || el.tagName !== "IMG") return;
    if (el.hasAttribute("data-img-fallback")) imgFallback(el);
    else if (el.hasAttribute("data-cardback-fallback") && el.parentElement) el.parentElement.outerHTML = cardBackRender(false);
    else if (el.hasAttribute("data-remove-on-error")) el.remove();
  }, true);
}
const CARD_BACK_URL = "https://tcg.pokemon.com/assets/img/global/tcg-card-back-2x.jpg";
function cardBackRender(pocket) {
  return `<div class="cardback${pocket ? " pocket" : ""}" aria-label="Card back">
    <div class="cb-swirl"></div>
    <div class="cb-text">Pokémon</div><div class="cb-ball"></div>
    <div class="cb-sub">${pocket ? "TRADING CARD GAME<br>POCKET" : "TRADING CARD GAME"}</div></div>`;
}
if (typeof window !== "undefined") window.__cardBackRender = cardBackRender;
function cardBackHTML(set) {
  const pocket = set && set.serie === "tcgp";
  if (pocket) return cardBackRender(true);
  // Real English card back, hotlinked from the official TCG site; faithful render as fallback.
  return `<div class="cardback-imgwrap"><img class="cardback-img" src="${CARD_BACK_URL}" alt="Pokémon card back" loading="lazy"
    data-cardback-fallback></div>`;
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
  "det1": 4, "dv1": 5, "dc1": 7, "si1": 3,
  "promovault": "vault",
};
/* ---- Promo Vault ----
   Fantasy pack: every Black Star promo era in one 5-card pack, with the
   movie-theater Ancient Mew actually pullable (~1 in 20 packs). The pool
   is the promo sets listed as `subs` on the promovault catalog entry.
   TCGdex has no market prices for WOTC/DP/BW/XY promos (or Ancient Mew),
   so the iconic unpriced cards carry a "vault estimate" used for display
   and Adventure selling; everything else unpriced uses the rarity floor. */
const PROMO_SET_NAMES = {
  miscp: "Movie Promo", basep: "Wizards Black Star", np: "Nintendo Black Star",
  dpp: "DP Black Star", bwp: "BW Black Star", xyp: "XY Black Star",
  smp: "SM Black Star", swshp: "SWSH Black Star", svp: "SV Black Star",
  mep: "Mega Evolution Promo",
};
const PROMO_SET_ORDER = ["miscp", "basep", "np", "dpp", "bwp", "xyp", "smp", "swshp", "svp", "mep"];
const VAULT_VALUES = { // estimated raw market value where TCGdex has no price
  "miscp-001": 75,  // Ancient Mew (movie theater promo)
  "basep-24": 70,   // Birthday Pikachu (___________'s Pikachu)
  "basep-28": 40,   // Surfing Pikachu
  "basep-9": 30,    // Mew (holo)
  "basep-25": 25,   // Flying Pikachu
  "basep-15": 15,   // Cool Porygon
};
const VAULT_ICON_IDS = Object.keys(VAULT_VALUES).filter((id) => id !== "miscp-001");
const VAULT_ANCIENT_MEW_ODDS = 0.025; // ~1 in 40 packs, chase slot only
/* Baked value snapshot (TCGplayer market via TCGdex, 2026-12-13) for every
   promo worth over $10. Pool cards carry no price at draw time, so this
   map is what lets the draw gate jackpot promos by effective value.
   Cards absent here are worth <= $10 in-game (or the rarity floor). */
const VAULT_HIGH_VALUES = {
  "np-36": 1400, "svp-085": 897.53, "np-39": 840, "svp-045": 691.97, "mep-028": 671.34, "swshp-SWSH177": 602.49,
  "svp-150": 595.16, "swshp-SWSH074": 458.85, "svp-224": 440.48, "np-38": 422.92, "mep-092": 387.01, "smp-SM228": 379.12,
  "np-1": 372.5, "smp-SM191": 366.07, "np-40": 327.83, "swshp-SWSH296": 319.99, "np-37": 317.82, "np-11": 314.15,
  "np-35": 308.86, "np-31": 300, "smp-SM78": 299.98, "np-9": 279.69, "smp-SM148": 249.99, "np-26": 232.32,
  "np-32": 214.9, "smp-SM166": 208.83, "np-10": 206.26, "smp-SM168": 199.36, "smp-SM169": 192.72, "np-2": 190.4,
  "smp-SM241": 189.56, "np-12": 189.01, "swshp-SWSH075": 182.38, "smp-SM82": 167.06, "smp-SM201": 166.73, "smp-SM229": 158.82,
  "np-8": 155.79, "np-33": 150.74, "np-4": 149.5, "smp-SM210": 140.49, "smp-SM162": 138.42, "swshp-SWSH052": 136.82,
  "smp-SM158": 126.58, "np-3": 126.06, "smp-SM240": 115.9, "smp-SM233": 115.31, "smp-SM109": 111.4, "smp-SM193": 107.23,
  "swshp-SWSH020": 103.16, "swshp-SWSH066": 100.98, "np-29": 99.84, "smp-SM230": 98.33, "np-21": 97.16, "smp-SM156": 91.84,
  "smp-SM167": 88.08, "swshp-SWSH145": 85.08, "swshp-SWSH181": 83.48, "smp-SM98": 78.92, "swshp-SWSH179": 77.87, "svp-131": 76.85,
  "swshp-SWSH303": 75.07, "miscp-001": 75, "svp-132": 71.97, "smp-SM226": 70.43, "basep-24": 70, "swshp-SWSH305": 67.96,
  "swshp-SWSH262": 67.18, "swshp-SWSH182": 67.09, "swshp-SWSH184": 66.69, "smp-SM174": 65.23, "smp-SM110": 61.91, "np-25": 61.59,
  "svp-053": 61.22, "swshp-SWSH183": 61.15, "mep-004": 60.82, "smp-SM163": 60.02, "smp-SM79": 59.69, "smp-SM77": 56.45,
  "smp-SM192": 55.99, "swshp-SWSH304": 55.42, "smp-SM112": 53.63, "np-30": 53.49, "svp-044": 52.16, "smp-SM150": 51.51,
  "smp-SM72": 50.91, "np-34": 50.88, "svp-173": 50.49, "smp-SM60": 50.32, "swshp-SWSH180": 49.88, "smp-SM111": 49.57,
  "swshp-SWSH068": 49.3, "smp-SM36": 49.24, "swshp-SWSH153": 48.46, "mep-110": 48.26, "np-13": 47.85, "smp-SM114": 46.25,
  "smp-SM113": 46.18, "smp-SM170": 46.07, "np-18": 45, "swshp-SWSH069": 43.92, "swshp-SWSH260": 43.72, "smp-SM217": 43.39,
  "np-19": 43.18, "smp-SM176": 42.83, "svp-206": 42.41, "swshp-SWSH301": 42.29, "smp-SM95": 41.76, "smp-SM129": 41.69,
  "smp-SM247": 40.32, "np-16": 40.28, "np-17": 40.28, "smp-SM86": 40.07, "basep-28": 40, "mep-027": 39.48,
  "smp-SM175": 38.52, "swshp-SWSH032": 38.42, "swshp-SWSH261": 37.23, "svp-052": 36.79, "smp-SM161": 36.18, "smp-SM248": 35.31,
  "svp-101": 35.24, "smp-SM05": 34.65, "smp-SM35": 34.46, "swshp-SWSH103": 33.54, "smp-SM157": 33.52, "smp-SM151": 32.88,
  "smp-SM81": 32.87, "np-15": 32.03, "swshp-SWSH009": 31.87, "smp-SM197": 31.38, "smp-SM70": 31.36, "np-14": 31.33,
  "smp-SM99": 31.26, "smp-SM108": 30.4, "swshp-SWSH146": 30.24, "smp-SM206": 30.17, "basep-9": 30, "smp-SM215": 28.69,
  "smp-SM219": 28.64, "mep-108": 28.53, "svp-207": 28.5, "swshp-SWSH241": 28.13, "smp-SM80": 27.39, "swshp-SWSH230": 26,
  "smp-SM18": 25.44, "smp-SM39": 25.12, "basep-25": 25, "smp-SM10": 24.96, "swshp-SWSH174": 24.94, "smp-SM195": 24.93,
  "smp-SM29": 24.83, "smp-SM187": 24.8, "swshp-SWSH121": 24.77, "swshp-SWSH147": 24.36, "smp-SM138": 24.29, "smp-SM13": 24.27,
  "swshp-SWSH204": 24.09, "svp-176": 23.89, "smp-SM198": 23.88, "smp-SM94": 23.8, "mep-001": 23.67, "smp-SM51": 23.12,
  "smp-SM100": 22.71, "smp-SM214": 22.65, "mep-003": 22.54, "smp-SM227": 22.43, "smp-SM234": 22.1, "smp-SM242": 22.06,
  "smp-SM189": 21.91, "mep-023": 21.79, "np-24": 21.74, "mep-038": 21.54, "np-20": 21.3, "smp-SM232": 21.23,
  "mep-039": 21.18, "swshp-SWSH232": 20.76, "swshp-SWSH102": 20.48, "swshp-SWSH233": 20.42, "mep-077": 20.23, "svp-074": 19.97,
  "smp-SM88": 19.79, "smp-SM149": 19.66, "smp-SM164": 19.66, "smp-SM76": 19.52, "smp-SM159": 19.4, "smp-SM38": 19.34,
  "smp-SM87": 19.26, "swshp-SWSH090": 19.19, "mep-102": 19.13, "swshp-SWSH129": 19.11, "mep-103": 18.94, "svp-184": 18.88,
  "mep-037": 18.84, "smp-SM21": 18.6, "mep-083": 18.5, "smp-SM139": 18.46, "svp-051": 18.28, "smp-SM118": 18.16,
  "smp-SM196": 17.93, "swshp-SWSH088": 17.5, "swshp-SWSH144": 17.41, "smp-SM48": 17.36, "smp-SM122": 17.22, "svp-088": 17.2,
  "smp-SM155": 17.16, "smp-SM236": 16.9, "smp-SM144": 16.87, "swshp-SWSH136": 16.69, "smp-SM140": 16.63, "svp-175": 16.62,
  "mep-109": 16.53, "smp-SM49": 16.5, "swshp-SWSH185": 16.43, "smp-SM183": 16.42, "smp-SM184": 16.03, "mep-107": 15.92,
  "smp-SM141": 15.88, "svp-075": 15.88, "swshp-SWSH005": 15.73, "smp-SM104": 15.71, "smp-SM182": 15.6, "svp-056": 15.57,
  "swshp-SWSH160": 15.53, "smp-SM171": 15.49, "mep-066": 15.42, "mep-105": 15.4, "mep-104": 15.15, "basep-15": 15,
  "smp-SM235": 14.89, "svp-027": 14.75, "swshp-SWSH062": 14.69, "smp-SM121": 14.65, "mep-075": 14.54, "mep-076": 14.49,
  "smp-SM75": 14.47, "smp-SM220": 14.36, "swshp-SWSH013": 14.35, "mep-026": 14.26, "smp-SM04": 14.23, "swshp-SWSH023": 14.1,
  "mep-106": 13.93, "svp-174": 13.86, "smp-SM68": 13.78, "swshp-SWSH284": 13.78, "smp-SM145": 13.69, "smp-SM66": 13.68,
  "smp-SM103": 13.6, "smp-SM221": 13.52, "svp-195": 13.52, "mep-002": 13.15, "smp-SM135": 12.67, "smp-SM173": 12.64,
  "mep-014": 12.6, "svp-076": 12.57, "swshp-SWSH125": 12.57, "smp-SM143": 12.47, "swshp-SWSH050": 12.44, "smp-SM57": 12.1,
  "swshp-SWSH058": 12.09, "smp-SM136": 12.07, "mep-074": 11.9, "smp-SM160": 11.87, "smp-SM19": 11.87, "smp-SM126": 11.73,
  "swshp-SWSH042": 11.62, "swshp-SWSH038": 11.57, "swshp-SWSH076": 11.55, "smp-SM115": 11.54, "smp-SM211": 11.5, "swshp-SWSH251": 11.45,
  "swshp-SWSH141": 11.41, "mep-084": 11.37, "swshp-SWSH123": 11.26, "smp-SM90": 11.24, "smp-SM172": 11.23, "swshp-SWSH162": 11.16,
  "svp-214": 11.14, "smp-SM194": 11.13, "swshp-SWSH231": 11.13, "smp-SM137": 11.1, "swshp-SWSH022": 10.87, "smp-SM37": 10.81,
  "svp-001": 10.8, "swshp-SWSH175": 10.73, "svp-124": 10.69, "swshp-SWSH161": 10.48, "smp-SM11": 10.28, "swshp-SWSH143": 10.14,
  "swshp-SWSH157": 10.08, "smp-SM132": 10.05,
};
function vaultValue(card) {
  if (VAULT_HIGH_VALUES[card.id] != null) return VAULT_HIGH_VALUES[card.id];
  if (VAULT_VALUES[card.id] != null) return VAULT_VALUES[card.id];
  return 0.25; // rarity floor for unpriced promos; <= $10 priced cards land here too
}
const VAULT_EARLY_CAP = 10;   // first 4 slots never exceed this
const VAULT_MODERN_CAP = 25;  // regular modern chase never exceeds this
const VAULT_JACKPOT_MIN = 100; // above this: jackpot tier only, ~0.75% of packs
/* Promo prices are thin-market (one-off listings), so outside the named icons / Ancient Mew /
   jackpot tier a Promo Vault card is worth at most: $4 in the first three slots, $6 in the holo
   slot, $25 in the chase slot. Keeps the pack's expected value under its price. */
function capVaultPrice(price, idx, card) {
  if (price == null) return price;
  if (card.id === "miscp-001" || VAULT_ICON_IDS.includes(card.id) || vaultValue(card) > VAULT_JACKPOT_MIN) return price;
  const cap = idx < 3 ? 4 : idx === 3 ? 6 : VAULT_MODERN_CAP;
  return Math.min(price, cap);
}
function packSize(set) {
  if (set.id === "promovault") return 5;
  if (set.serie === "tcgp") return 5;
  if (set.serie === "pop") return ["pop8", "pop9"].includes(set.id) ? 3 : 2;
  if (set.serie === "mc") return 4;
  if (SPECIAL_PACKS[set.id] === "celebrations") return 4;
  if (typeof SPECIAL_PACKS[set.id] === "number") return SPECIAL_PACKS[set.id];
  if (["base", "gym", "neo", "lc"].includes(set.serie)) return 11;
  if (["ecard", "ex"].includes(set.serie)) return 9; // e-Card/EX packs were 9 cards
  return 10;
}
/* ---- Scarlet & Violet / Mega Evolution pack layout ----
   Real pack: 4 commons, 3 uncommons, 1 reverse holo (C/U/R), 1 "reverse
   slot" that upgrades to an Illustration Rare / Special Illustration Rare /
   Hyper Rare, and 1 rare slot (Rare, Double Rare, Ultra Rare, ACE SPEC).
   Rarity is rolled first, then a card within that rarity — the old code
   pooled every double-rare-and-up card together and drew uniformly, which
   made SIR/HR roughly 3-5x too common. Rates are community-measured pull
   rates (TCGplayer / TCGFish, 2024-25). */
const SV_ODDS = {
  default: { dr: 0.169, ur: 0.067, as: 0.05, ir: 0.0767, sir: 0.0115, hr: 0.0053, shiny: 0.1 },
  // Original three sets print richer top-end slots in the reverse slot
  sv01: { dr: 0.169, ur: 0.067, as: 0, ir: 0.09, sir: 0.031, hr: 0.0185, shiny: 0 },
  sv02: { dr: 0.169, ur: 0.067, as: 0, ir: 0.09, sir: 0.031, hr: 0.0185, shiny: 0 },
  sv03: { dr: 0.169, ur: 0.067, as: 0, ir: 0.09, sir: 0.031, hr: 0.0185, shiny: 0 },
  "sv04.5": { dr: 0.169, ur: 0.067, as: 0, ir: 0.07, sir: 0.017, hr: 0.016, shiny: 0 }, // shiny lives in slot 1
  // Black/White Rare (Reshiram/Zekrom-style) chase cards print about 1 in 125
  "sv10.5b": { dr: 0.169, ur: 0.067, as: 0, ir: 0.0767, sir: 0.0115, hr: 0.0053, shiny: 0.008 },
  "sv10.5w": { dr: 0.169, ur: 0.067, as: 0, ir: 0.0767, sir: 0.0115, hr: 0.0053, shiny: 0.008 },
  "30th": { dr: 0.169, ur: 0.067, as: 0, ir: 0.0767, sir: 0.0115, hr: 0.0053, shiny: 0.01 },
  // Mega Evolution era measured richer (TCGplayer 5,000+ packs): ex 1/5, UR 1/12, IR 1/9
  me01: { dr: 0.209, ur: 0.082, as: 0, ir: 0.109, sir: 0.01, hr: 0.001, shiny: 0 },
  me02: { dr: 0.208, ur: 0.081, as: 0, ir: 0.11, sir: 0.0125, hr: 0.001, shiny: 0 },
};
function svGroups(cards) {
  const g = { common: [], uncommon: [], rare: [], dr: [], ur: [], as: [], ir: [], sir: [], hr: [], shiny: [] };
  for (const c of cards) {
    const r = (c.rarity || "none").toLowerCase();
    if (r === "none" && /energy/i.test(c.name || "")) continue; // basic energy is not a pull
    if (r === "common" || r === "one diamond") g.common.push(c);
    else if (r === "uncommon") g.uncommon.push(c);
    else if (r === "rare") g.rare.push(c);
    else if (r === "double rare") g.dr.push(c);
    else if (r === "ultra rare") g.ur.push(c);
    else if (r.includes("ace spec")) g.as.push(c);
    else if (r === "illustration rare" || r === "mega attack rare") g.ir.push(c);
    else if (r === "special illustration rare") g.sir.push(c);
    else if (r === "hyper rare" || r === "mega hyper rare") g.hr.push(c);
    else if (tier(c.rarity) >= 80) g.shiny.push(c); // shiny / black-white / other special rarities
    else if (tier(c.rarity) <= 15) g.common.push(c);
    else if (tier(c.rarity) <= 45) g.uncommon.push(c);
    else g.rare.push(c);
  }
  return g;
}
function drawScarletViolet(set, cards, take, used) {
  const g = svGroups(cards);
  const odds = SV_ODDS[set.id] || SV_ODDS.default;
  const any = (...names) => { for (const n of names) if (g[n].length) return g[n]; return cards; };
  const revPool = () => {
    const opts = [[50, g.common], [35, g.uncommon], [15, g.rare]].filter(([, p]) => p.length);
    return opts.length ? weightedPick(opts) : cards;
  };
  const out = [...take(any("common"), 4), ...take(any("uncommon", "common"), 3)];
  /* Reverse slot 1 upgrades: ACE SPEC ~1/20 (Temporal Forces→Surging Sparks,
     Prismatic), Paldean Fates shiny ~1/3. Otherwise a plain reverse holo. */
  if (g.as.length && odds.as && Math.random() < odds.as) out.push(...take(g.as, 1, "holo"));
  else if (set.id === "sv04.5" && g.shiny.length && Math.random() < 1 / 3) out.push(...take(g.shiny, 1, "holo"));
  else out.push(...take(revPool(), 1, "reverse"));
  // reverse slot: usually another reverse holo, sometimes an upgrade
  const roll = Math.random();
  let acc = 0, slot2 = null;
  for (const [key, p] of [["hr", odds.hr], ["sir", odds.sir], ["ir", odds.ir], ["shiny", g.shiny.length ? odds.shiny : 0]]) {
    acc += g[key].length ? p : 0;
    if (roll < acc) { slot2 = key; break; }
  }
  if (slot2) out.push(...take(g[slot2], 1, "holo"));
  else out.push(...take(revPool(), 1, "reverse"));
  // rare slot: rarity first, then a card
  const r2 = Math.random();
  let pool = any("rare", "uncommon", "common");
  let a2 = 0;
  for (const [key, p] of [["ur", odds.ur], ["dr", odds.dr]]) {
    a2 += g[key].length ? p : 0;
    if (r2 < a2) { pool = g[key]; break; }
  }
  out.push(...take(pool, 1, "holo"));
  return out;
}
const FIRST_ED_SETS = new Set(["base1", "base2", "base3", "base5", "gym1", "gym2", "neo1", "neo2", "neo3", "neo4"]);
/* Subset cards that live in their own slot (never in the main C/U/rare pools):
   Radiant Collection (RC*), Shiny Vault / Trainer & Galarian Gallery / Unown
   (sub-set ids), HGSS Primes, SM Prism Stars, XY BREAKs, BW ACE SPECs,
   Call of Legends SL shinies, DP/PL SH/Rotom/Arceus subsets, Neo Shinings. */
const BW_ACE_SPECS = new Set(["Computer Search", "Gold Potion", "Crystal Edge", "Crystal Wall",
  "Dowsing Machine", "Life Dew", "Rock Guard", "Scramble Switch", "Victory Piece", "G Booster",
  "G Scope", "Master Ball", "Scoop Up Cyclone"]);
function subsetKind(set, c) {
  const local = String(c.localId || "");
  if (/^RC\d/.test(local)) return "rc";
  if (c.setId && c.setId !== set.id) return "sub";
  if (/prime/i.test(c.rarity || "")) return "prime";
  if ((c.name || "").includes("◇")) return "prism";
  if (/ BREAK$/.test(c.name || "")) return "break";
  if (set.serie === "bw" && BW_ACE_SPECS.has(c.name)) return "ace";
  if (/^(SL|SH|AR|RT)\d/.test(local)) return "revsub";
  if (["neo3", "neo4"].includes(set.id) && /^Shining /.test(c.name || "")) return "shining";
  return null;
}
function drawPack(set, cards) {
  const pools = { common: [], uncommon: [], mid: [], rare: [], holoRare: [], hit: [], all: cards };
  const subsets = { rc: [], sub: [], prime: [], prism: [], break: [], ace: [], revsub: [], shining: [] };
  for (const c of cards) {
    const k = set.id === "promovault" || set.serie === "tcgp" ? null : subsetKind(set, c);
    if (k) subsets[k].push(c); else pools[bucket(c)].push(c);
  }
  const fallback = (...names) => {
    for (const n of names) if (pools[n] && pools[n].length) return pools[n];
    return cards;
  };
  const used = new Set();
  /* Reverse-holo slots can print any common, uncommon or rare. The old
     fallback("common", ...) call returned the first non-empty group, so
     reverse slots only ever showed commons. */
  const reversePool = () => {
    const opts = [[50, pools.common], [35, pools.uncommon], [15, pools.rare]].filter(([, p]) => p.length);
    return opts.length ? weightedPick(opts) : cards;
  };
  const take = (pool, n, finish) => sample(pool, n, used).map((c) => {
    used.add(c.id);
    const auto = (c.variants && c.variants.holo && !c.variants.normal) || (set.serie !== "tcgp" && tier(c.rarity) >= 78) ? "holo" : "normal";
    return { card: c, finish: finish || auto };
  });
  const hitSlot = (weights) => {
    const kind = weightedPick(weights.filter(([, pool]) => pool.length).map(([w, pool]) => [w, pool]));
    return take(kind || cards, 1);
  };
  /* Guaranteed reverse slot, sometimes upgraded to a subset card
     (Shiny Vault, Trainer Gallery, Prime, Prism Star, BREAK, ACE SPEC…). */
  const reverseSlot = (upgradePool, upgradeRate) => {
    if (upgradePool && upgradePool.length && Math.random() < upgradeRate)
      return take(upgradePool, 1, "holo");
    return take(reversePool(), 1, "reverse");
  };
  const rcSlots = () => {
    const rcC = subsets.rc.filter((c) => bucket(c) === "common");
    const rcU = subsets.rc.filter((c) => bucket(c) === "uncommon");
    const rcX = subsets.rc.filter((c) => !["common", "uncommon"].includes(bucket(c)));
    const upper = rcX.length && Math.random() < 0.3 ? rcX : (rcU.length ? rcU : rcX);
    return [...take(rcC.length ? rcC : subsets.rc, 1, "holo"), ...take(upper.length ? upper : subsets.rc, 1, "holo")];
  };
  let pulls = [];
  const wotc = ["base", "gym", "neo", "lc"].includes(set.serie);

  if (set.id === "promovault") {
    // 5 cards: 3 regular promos, 1 holo promo, 1 chase slot (last).
    // Slots draw a promo era by weight first, then a card from that era,
    // so no single era (or its pricing quirks) dominates the pack.
    const bySet = {};
    for (const c of cards) (bySet[c.setId] = bySet[c.setId] || []).push(c);
    const icons = new Set([...VAULT_ICON_IDS, "miscp-001"]);
    // Promo rarity is flat ("Promo") in TCGdex, so hit-tier is read off the
    // card name: ex / V / VMAX / VSTAR / GX / BREAK / LV.X suffixes.
    const hitName = (c) => /( ex| V| VMAX| VSTAR| GX| BREAK| LV\.X)$/.test(c.name || "");
    const drawFrom = (weights, filter) => {
      const entries = Object.entries(weights)
        .map(([sid, w]) => [w, (bySet[sid] || []).filter((c) => !used.has(c.id) && !icons.has(c.id) && (!filter || filter(c)))])
        .filter(([, pool]) => pool.length);
      if (!entries.length) return take(cards.filter((c) => !used.has(c.id) && !icons.has(c.id) && !hitName(c) && vaultValue(c) <= VAULT_EARLY_CAP), 1);
      const pool = weightedPick(entries);
      return take(pool, 1);
    };
    const holoOnly = (c) => c.variants && c.variants.holo;
    // Early slots are capped by effective value: no jackpot promo can
    // explode out of a regular slot (Paradise Resort-class cards are
    // chase-slot jackpot tier only).
    const notHit = (c) => !hitName(c) && vaultValue(c) <= VAULT_EARLY_CAP;
    const holoNotHit = (c) => holoOnly(c) && notHit(c);
    // Early slots never draw hit-tier names, so the chase slot is the climax.
    pulls = [
      ...drawFrom({ basep: 18, xyp: 18, bwp: 10, dpp: 8, svp: 30, swshp: 16 }, notHit),
      ...drawFrom({ basep: 18, xyp: 18, bwp: 10, dpp: 8, svp: 30, swshp: 16 }, notHit),
      ...drawFrom({ basep: 18, xyp: 18, bwp: 10, dpp: 8, svp: 30, swshp: 16 }, notHit),
      ...drawFrom({ svp: 65, swshp: 30, mep: 5 }, holoNotHit),
    ];
    pulls[3].finish = "holo";
    // Chase slot odds (simulated over the real priced pool, 50k packs:
    // mean ~$23, median ~$12, >$100 in ~1.3% of packs):
    //   Ancient Mew 5% (~1/20) · WOTC icons 10% · jackpot tier
    //   (>$100, Paradise Resort-class) 1.25% · Nintendo promo <=$100 1%
    //   · otherwise a modern hit-tier holo capped at $60.
    const roll = Math.random();
    let chase = null;
    if (roll < VAULT_ANCIENT_MEW_ODDS) {
      chase = cards.find((c) => c.id === "miscp-001");
    } else if (roll < VAULT_ANCIENT_MEW_ODDS + 0.05) {
      const iconPool = cards.filter((c) => VAULT_ICON_IDS.includes(c.id) && !used.has(c.id));
      chase = iconPool.length ? rand(iconPool) : null;
    } else if (roll < VAULT_ANCIENT_MEW_ODDS + 0.0575) {
      const jackpotPool = cards.filter((c) => !used.has(c.id) && !icons.has(c.id) && vaultValue(c) > VAULT_JACKPOT_MIN);
      chase = jackpotPool.length ? rand(jackpotPool) : null;
    } else if (roll < VAULT_ANCIENT_MEW_ODDS + 0.0675) {
      const npPool = (bySet.np || []).filter((c) => !used.has(c.id) && vaultValue(c) <= VAULT_JACKPOT_MIN);
      chase = npPool.length ? rand(npPool) : null;
    }
    if (chase && !used.has(chase.id)) {
      used.add(chase.id);
      pulls.push({ card: chase, finish: chase.variants && chase.variants.holo ? "holo" : "normal" });
    } else {
      // Modern chase fallback is hit-tier only (ex/V/GX… holos), never bulk.
      pulls.push(...drawFrom({ svp: 55, swshp: 30, smp: 15 }, (c) => holoOnly(c) && hitName(c) && vaultValue(c) <= VAULT_MODERN_CAP));
      pulls[4].finish = "holo";
    }
    pulls[4].chase = true;
    return pulls; // chase last; startRip re-orders by value after pricing
  } else if (set.serie === "tcgp") {
    // 5 cards: 3 one-diamond, 1 two-diamond, 1 weighted top slot
    pulls = [
      ...take(fallback("common"), 3),
      ...take(fallback("uncommon", "common"), 1),
      ...hitSlot([[52, pools.mid], [20, pools.rare], [14, pools.holoRare], [14, pools.hit]]),
    ];
  } else if (set.serie === "pop") {
    /* Real POP packs: 2 cards, no holos, nothing above common guaranteed —
       second card is common ~57% / uncommon ~32% / rare ~11%.
       POP 8/9 add a Basic Energy as a third card. */
    pulls = [...take(fallback("common"), 1, "normal"),
             ...hitSlot([[57, pools.common], [32, pools.uncommon], [11, pools.rare]])];
    pulls.forEach((p) => { p.finish = "normal"; });
    if (["pop8", "pop9"].includes(set.id)) {
      const energy = cards.filter((c) => /energy/i.test(c.name || ""));
      pulls.push(...take(energy.length ? energy : fallback("common"), 1, "normal"));
    }
  } else if (set.serie === "mc") {
    // Real McDonald's pack: 4 cards, only the last is holo. TCGdex lists
    // only the holo variant, so finishes must be forced explicitly.
    pulls = take(cards, 4, "normal");
    pulls[3].finish = "holo";
  } else if (SPECIAL_PACKS[set.id] === "celebrations") {
    const main = cards.filter((c) => c.setId === "cel25");
    const classic = cards.filter((c) => c.setId !== "cel25");
    pulls = take(main.length ? main : cards, 3, "holo");
    // Classic Collection ≈ 1 in 3 packs (community counts), not guaranteed
    pulls.push(...take(classic.length && Math.random() < 0.35 ? classic : (main.length ? main : cards), 1, "holo"));
  } else if (set.id === "bw11" || set.id === "g1") {
    /* Legendary Treasures / Generations: 10 cards with TWO guaranteed
       Radiant Collection slots (1 RC common + 1 RC uncommon/ultra). */
    if (set.id === "bw11") {
      // 4C 2U, reverse-or-holo slot (50/50), rare slot (EX ~1/6), 2 RC
      pulls = [...take(fallback("common"), 4), ...take(fallback("uncommon"), 2)];
      pulls.push(...(Math.random() < 0.5 ? take(reversePool(), 1, "reverse")
        : take(fallback("holoRare", "rare"), 1, "holo")));
      pulls.push(...hitSlot([[83, pools.rare], [17, fallback("hit", "holoRare")]]));
    } else {
      // Generations: 4C 2U, reverse, rare slot (EX ~1/5), 2 RC
      pulls = [...take(fallback("common"), 4), ...take(fallback("uncommon"), 2),
               ...take(reversePool(), 1, "reverse"),
               ...hitSlot([[60, pools.rare], [15, pools.holoRare], [25, pools.hit]])];
    }
    pulls.push(...rcSlots());
  } else if (set.id === "dc1") {
    // Double Crisis: 7 cards — 3C 2U, reverse, holo rare or EX (no plain rares)
    pulls = [...take(fallback("common"), 3), ...take(fallback("uncommon"), 2),
             ...take(reversePool(), 1, "reverse"),
             ...hitSlot([[88, fallback("holoRare", "rare")], [12, pools.hit]])];
  } else if (set.id === "det1") {
    // Detective Pikachu: 4 cards, every card holofoil
    pulls = [...take(fallback("common"), 3, "holo"),
             ...hitSlot([[60, pools.rare], [40, pools.hit]])];
    pulls.forEach((p) => { p.finish = "holo"; });
  } else if (set.id === "dv1") {
    pulls = take(cards, 5, "holo"); // Dragon Vault: 5 cards, all holofoil, no rarity slots
  } else if (set.id === "si1") {
    // Southern Islands was a fixed folder; model a trio: 1 reverse foil + 2 normal
    const foils = cards.filter((c) => c.variants && c.variants.reverse);
    pulls = [...take(foils.length ? foils : cards, 1, "reverse"), ...take(cards, 2, "normal")];
  } else if (typeof SPECIAL_PACKS[set.id] === "number") {
    const n = SPECIAL_PACKS[set.id];
    pulls = [...take(fallback("common", "uncommon"), Math.max(1, n - 2)),
             ...take(fallback("uncommon", "common"), 1),
             ...hitSlot([[70, pools.rare], [30, fallback("holoRare", "hit", "rare")]])];
    pulls = pulls.slice(0, n);
  } else if (set.id === "lc") {
    /* Legendary Collection: 11 cards — 6C 3U, 1 GUARANTEED reverse holofoil
       (any of the 110 cards), 1 rare slot (holo ~1/3). */
    const lcRev = () => weightedPick([[40, pools.common], [30, pools.uncommon],
      [15, pools.rare], [15, pools.holoRare]].filter(([, p]) => p.length));
    const rares = cards.filter((c) => ["rare", "holoRare"].includes(bucket(c)));
    const holoRares = rares.filter((c) => c.variants && c.variants.holo);
    const plainRares = rares.filter((c) => !(c.variants && c.variants.holo) || (c.variants && c.variants.normal));
    pulls = [...take(fallback("common"), 6), ...take(fallback("uncommon"), 3),
             ...take(lcRev(), 1, "reverse")];
    if (holoRares.length && Math.random() < 1 / 3) pulls.push(...take(holoRares, 1, "holo"));
    else pulls.push(...take(plainRares.length ? plainRares : rares, 1, "normal"));
  } else if (wotc) {
    // 11 cards: 7 commons, 3 uncommons, 1 rare (holo ~1 pack in 3). Machamp was starter-deck only.
    const rares = cards.filter((c) => ["rare", "holoRare"].includes(bucket(c)) && c.id !== "base1-8" && !subsets.shining.includes(c));
    const holoRares = rares.filter((c) => c.variants && c.variants.holo);
    const plainRares = rares.filter((c) => !(c.variants && c.variants.holo) || (c.variants && c.variants.normal));
    pulls = [...take(fallback("common"), 7), ...take(fallback("uncommon"), 3)];
    /* Neo Destiny Shining ≈1/12, Neo Revelation ≈1/27 — carved out of the
       1/3 premium slot, so plain holo drops accordingly. */
    const shiningRate = set.id === "neo4" ? 1 / 12 : set.id === "neo3" ? 1 / 27 : 0;
    const roll = Math.random();
    if (subsets.shining.length && roll < shiningRate) pulls.push(...take(subsets.shining, 1, "holo"));
    else if (holoRares.length && roll < 1 / 3) pulls.push(...take(holoRares, 1, "holo"));
    else pulls.push(...take(plainRares.length ? plainRares : rares, 1, "normal"));
    // ~3% of packs are 1st Edition — but only for sets that had a 1st Edition print run
    // (Base Set 2, Legendary Collection and Southern Islands never did).
    if (FIRST_ED_SETS.has(set.id) && Math.random() < 0.03)
      pulls.forEach((p) => { if (!p.card.variants || p.card.variants.firstEdition !== false) p.firstEdition = true; });
  } else if (["ecard", "ex"].includes(set.serie)) {
    /* e-Card/EX: 9 cards — 5C 2U, 1 reverse, 1 rare slot.
       Expedition→EX Dragon: rare is guaranteed and the ~1/3 holo/ex
       replaces a COMMON (double hits were normal). EX4 onward: the
       holo-or-better replaces the rare instead. */
    const early = set.serie === "ecard" || ["ex1", "ex2", "ex3"].includes(set.id);
    const premium = () => hitSlot(set.serie === "ecard"
      ? [[85, pools.holoRare], [15, pools.hit]]
      : [[50, pools.holoRare], [50, pools.hit]]);
    const rev = () => reverseSlot(subsets.sub, 0.15); // Unseen Forces Unown insert
    if (early) {
      const hasPremium = Math.random() < 1 / 3;
      pulls = [...take(fallback("common"), hasPremium ? 4 : 5),
               ...take(fallback("uncommon"), 2),
               ...(hasPremium ? premium() : []),
               ...take(fallback("rare", "holoRare"), 1),
               ...rev()];
    } else {
      pulls = [...take(fallback("common"), 5), ...take(fallback("uncommon"), 2),
               ...rev(),
               ...hitSlot([[67, pools.rare], [21, pools.holoRare], [12, pools.hit]])];
    }
  } else if (["sv", "me"].includes(set.serie)) {
    pulls = drawScarletViolet(set, cards, take, used);
  } else if (["sm", "swsh"].includes(set.serie)) {
    /* 10 cards: 5 commons, 3 uncommons, 1 reverse slot (subset upgrades:
       Hidden Fates/Shining Fates Shiny Vault, Trainer/Galarian Gallery,
       Prism Star), 1 rare/hit. Shining Legends & Dragon Majesty have no
       non-holo rares — their rare slot is always holo-or-better. */
    const subRate = set.id === "sm115" ? 0.4 : set.id === "swsh4.5" ? 0.35
      : set.id === "swsh12.5" ? 0.35 : subsets.sub.length ? 0.125 : 0;
    const rev = subsets.prism.length ? reverseSlot(subsets.prism, 1 / 11)
      : reverseSlot(subsets.sub, subRate);
    const alwaysHolo = ["sm3.5", "sm7.5"].includes(set.id);
    pulls = [...take(fallback("common"), 5), ...take(fallback("uncommon"), 3),
             ...rev,
             ...(alwaysHolo
               ? hitSlot([[45, fallback("holoRare", "rare")], [55, pools.hit]])
               : hitSlot([[55, pools.rare], [20, pools.holoRare], [25, pools.hit]]))];
  } else {
    /* DP → XY: 10 cards, 5 commons, 3 uncommons, 1 reverse slot (upgrades:
       HGSS Prime ~1/6, COL shiny ~1/18, DP/PL subsets, BW ACE SPEC ~1/24,
       XY BREAK ~1/11), 1 rare/hit. */
    const rev = subsets.prime.length ? reverseSlot(subsets.prime, 1 / 6)
      : subsets.ace.length ? reverseSlot(subsets.ace, 1 / 24)
      : subsets.break.length ? reverseSlot(subsets.break, 1 / 11)
      : subsets.revsub.length ? reverseSlot(subsets.revsub, set.id === "pl4" ? 0.25 : set.id === "col1" ? 1 / 18 : 1 / 24)
      : take(reversePool(), 1, "reverse");
    pulls = [...take(fallback("common"), 5), ...take(fallback("uncommon"), 3),
             ...rev,
             ...hitSlot([[65, pools.rare], [20, pools.holoRare], [15, pools.hit]])];
  }
  // hit/rare last: sort by tier ascending, keep commons first
  pulls.sort((a, b) => tier(a.card.rarity) - tier(b.card.rarity));
  return pulls;
}

/* ---------------- data fetching ---------------- */
/* fetch with a hard timeout so a stalled request can never freeze a rip. */
async function fetchTimeout(url, opts = {}, ms = 12000) {
  const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
  try { return await fetch(url, ctl ? { ...opts, signal: ctl.signal } : opts); }
  finally { if (timer) clearTimeout(timer); }
}
async function gql(query) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) { // transient TCGdex hiccups: retry with backoff
    try {
      const res = await fetchTimeout(GQL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      }, 15000);
      if (!res.ok) throw new Error("TCGdex " + res.status);
      const json = await res.json();
      if (json.errors && !json.data) throw new Error("TCGdex query failed");
      return json.data;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}
async function fetchCardsForSet(set) {
  if (cardsCache.has(set.id)) return cardsCache.get(set.id);
  if (cardRequests.has(set.id)) return cardRequests.get(set.id);
  const request = (async () => {
    const ids = [set.id, ...(set.subs || [])];
    const all = [];
    for (const id of ids) {
      const data = await gql(`{ cards(filters:{id:"${id}-"}, pagination:{page:1, itemsPerPage:500}) {
        id name rarity localId image variants { holo normal reverse firstEdition } set { id } } }`);
      for (const c of data.cards || []) {
        if (c.set && c.set.id === id) all.push({ ...c, setId: id, image: IMAGE_OVERRIDES[c.id] || c.image || IMAGE_FALLBACKS[c.id] || null });
      }
    }
    if (!all.length) throw new Error("No cards returned for " + set.name);
    cardsCache.set(set.id, all);
    return all;
  })();
  cardRequests.set(set.id, request);
  try { return await request; }
  finally { if (cardRequests.get(set.id) === request) cardRequests.delete(set.id); }
}
/* Pure: TCGdex variants_detailed -> USD price for one pull (finish + print). Shared with the economy sim.
   TCGplayer marketPrice for the exact finish/edition IS the price (2026-12-23:
   Southern Islands reverse Mew showed $8 vs $694.68 market; 1st Ed Jungle
   Snorlax showed its $368 mid vs $560 market). Caps only catch thin/broken
   data: market > 3x its own mid (and > $50) falls back to mid; a plain
   common/uncommon with no corroboration gets a backstop ceiling. Foil
   finishes and SI/LC/e-Card have no rarity ceiling — those markets are real.
   Cardmarket fills gaps, never caps (its trend/trend-holo fields don't split
   prints: SI Mew trend EUR1034 vs trend-holo EUR72, same reverse foil). */
function priceFromVariants(variants, finish, firstEdition, vintageSet = false, rarity = null, setId = null) {
  const holo = finish === "holo";
  const want = firstEdition
    ? (holo ? ["1st-edition-holofoil", "1stEditionHolofoil"] : ["1st-edition", "1stEditionNormal"])
    : holo ? ["unlimited-holofoil", "holofoil"]
    : finish === "reverse" ? ["reverseHolofoil", "reverse-holofoil", "normal"]
    : ["unlimited", "normal"];
  const vintage = vintageSet || variants.some((v) => v.pricing && v.pricing.tcgplayer &&
    Object.keys(v.pricing.tcgplayer).some((k) => k.startsWith("unlimited") || k.startsWith("1st-edition")));
  let price = null, cm = null, corroborated = false;
  for (const v of variants) {
    const pr = v.pricing || {};
    if (pr.cardmarket && cm == null) { // first matching variant only — later rows can belong to other prints
      const c = pr.cardmarket;
      // Plain fill: Cardmarket's plain trend is thin for holo-only products (a $3
      // McDonald's card trended at EUR107), so never let it exceed the holo trend.
      // Foil fill: trend/trend-holo swap roles on foil-only prints; take the larger.
      const th = c["trend-holo"] > 0 ? c["trend-holo"] : null;
      const vcm = finish === "normal" && !firstEdition
        ? (th != null && (c.trend ?? c.avg) != null ? Math.min(c.trend ?? c.avg, th) : (c.trend ?? c.avg))
        : (Math.max(c.trend || 0, c["trend-holo"] || 0, c.avg || 0) || null);
      if (vcm != null) cm = vcm * 1.08;
    }
    if (price == null && pr.tcgplayer) {
      for (const w of want) {
        const x = pr.tcgplayer[w];
        if (x && x.marketPrice != null && x.marketPrice > 0) {
          const mp = x.marketPrice, mid = x.midPrice || 0;
          price = mid > 0 && mp > 3 * mid && mp > 50 ? mid : mp;
          corroborated = mid >= 0.5 * mp || (x.lowPrice > 0 && x.lowPrice >= 0.4 * mp);
          break;
        }
      }
    }
  }
  // A non-holo copy is never worth more than the same card's holofoil.
  if (finish === "normal" && price != null) {
    let holoCap = null;
    for (const v of variants) { const t = v.pricing && v.pricing.tcgplayer; const x = t && (firstEdition ? t["1st-edition-holofoil"] : (t["unlimited-holofoil"] || t.holofoil)); if (x && x.marketPrice > 0) { holoCap = x.marketPrice; break; } }
    if (holoCap != null && price > holoCap) price = holoCap;
  }
  if (price != null && cm > 0 && cm >= 0.4 * price) corroborated = true;
  // Cardmarket doesn't split 1st Edition from Unlimited, so it only fills Unlimited.
  if (price == null && cm > 0 && !(vintage && firstEdition)) price = Math.round(cm * 100) / 100;
  return capLowRarity(price, rarity, setId, firstEdition, finish, corroborated);
}
/* Backstop ceilings (mirrors shared/pricing.js, which the leaderboard uses):
   only uncorroborated normal-finish commons/uncommons; foils and SI/LC/e-Card exempt. */
const VINTAGE_SET_RE = /^(base|gym|neo|si|lc|ecard)\d*$/;
const CEILING_EXEMPT_SET_RE = /^(si|lc|ecard)\d*$/;
function lowRarityKind(rarity) {
  const r = String(rarity || "").toLowerCase().trim();
  if (r === "common" || r === "one diamond") return "common";
  if (r === "uncommon" || r === "two diamond") return "uncommon";
  return null;
}
function rarityCeiling(rarity, setId, firstEdition, finish = "normal") {
  const k = lowRarityKind(rarity);
  if (!k) return Infinity;
  if (finish === "reverse" || finish === "holo") return Infinity;
  if (CEILING_EXEMPT_SET_RE.test(String(setId || ""))) return Infinity;
  const vint = VINTAGE_SET_RE.test(String(setId || ""));
  let cap = k === "common" ? (vint ? 25 : 3) : (vint ? 40 : 5);
  if (firstEdition) cap *= 4;
  return cap;
}
function capLowRarity(price, rarity, setId, firstEdition, finish = "normal", corroborated = false) {
  if (price == null || corroborated) return price;
  const c = rarityCeiling(rarity, setId, firstEdition, finish);
  return price > c ? c : price;
}
const isVintageSetId = (id) => /^(base|gym|neo|si|lc|ecard)\d*$/.test(String(id || ""));
async function fetchPrice(card, finish, firstEdition, deferSave = false) {
  if (!card || card.setId === undefined) return null;
  const key = card.id + "|" + (finish || "normal") + (firstEdition ? "|1st" : "") + "|v6";
  const cached = priceCache[key];
  if (cached && Date.now() - cached.ts < PRICE_TTL) return cached.price;
  try {
    const res = await fetchTimeout(`${REST}/cards/${encodeURIComponent(card.id)}`, {}, 8000);
    if (!res.ok) return null;
    const detail = await res.json();
    // Newer TCGdex cards carry prices only at card level (variants_detailed has none): use those.
    let vs = detail.variants_detailed || [];
    if (!vs.some((v) => v.pricing) && detail.pricing) vs = [...vs, { type: "card", pricing: detail.pricing }];
    const price = priceFromVariants(vs, finish, firstEdition, isVintageSetId(card.setId), card.rarity || detail.rarity, card.setId);
    priceCache[key] = { price, ts: Date.now() };
    if (!deferSave) savePrices();
    return price;
  } catch { return null; }
}
async function pricePulls(pulls) {
  // Every pull at once (a pack is ~10 cards): the reveal waits on prices, so
  // two sequential rounds of 5 read as lag. One price-cache write at the end
  // instead of re-serializing the whole cache per card.
  await Promise.all(pulls.map(async (p) => {
    p.price = await fetchPrice(p.card, p.finish, p.firstEdition, true);
    if (p.price == null && VAULT_VALUES[p.card.id] != null) p.price = VAULT_VALUES[p.card.id];
  }));
  savePrices();
}

/* ---------------- sound & haptics ---------------- */
let audioCtx = null;
const LS_SOUND = "ppo-sound-v1";
let soundOn = (() => { try { return localStorage.getItem(LS_SOUND) !== "off"; } catch { return true; } })();
// shared/sfx.js (realistic foil rip + card flip) reads the mute setting through this.
window.ppoSoundOn = () => soundOn;
const sfx = () => (typeof window !== "undefined" && window.PPOSfx) || null;
function setSound(on) {
  soundOn = !!on;
  try { localStorage.setItem(LS_SOUND, soundOn ? "on" : "off"); } catch { /* ignore */ }
  const b = document.querySelector("#sound-toggle");
  if (b) {
    b.setAttribute("aria-pressed", soundOn ? "true" : "false");
    b.setAttribute("aria-label", soundOn ? "Sound on — tap to mute" : "Sound off — tap to unmute");
    b.classList.toggle("off", !soundOn);
  }
  const ms = document.querySelector("#more-sound");
  if (ms) { ms.textContent = soundOn ? "Sound: On 🔊" : "Sound: Off 🔇"; ms.setAttribute("aria-pressed", soundOn ? "true" : "false"); }
}
/* Little rising arpeggio for rare pulls, level-ups and achievements. */
function chime(level = 1) {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5].slice(0, Math.min(5, 2 + level));
    notes.forEach((f, i) => {
      const t0 = audioCtx.currentTime + i * 0.085;
      const osc = audioCtx.createOscillator(), g = audioCtx.createGain();
      osc.type = "triangle"; osc.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.11, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.42);
      osc.connect(g).connect(audioCtx.destination);
      osc.start(t0); osc.stop(t0 + 0.45);
    });
  } catch { /* audio unavailable */ }
}
function crinkle(intensity = 0.5, dur = 0.09) {
  if (!soundOn) return;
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
const buzz = (pattern) => { if (!soundOn) return; try { navigator.vibrate && navigator.vibrate(pattern); } catch { /* ignore */ } };


/* ---------------- fan suggestions: wishlist + showcase favorites ----------------
   Pure logic lives in shared/fan.js (window.PPOFan, a deferred module, so it
   is ready by DOMContentLoaded; every use here is at runtime, never at parse
   time). Wishlist = chase cards you want (★). Favorites = pulls pinned to the
   front of your Showcase (📌) — distinct from the Adventure ♥ lock, which
   protects copies from bulk selling. Both persist locally and ride the
   cloud save (cloud.js SAVE_KEYS). */
const fan = () => (typeof window !== "undefined" && window.PPOFan) || null;
let wishlist = loadJSON(LS_WISHLIST, []);
let showcaseFavorites = loadJSON(LS_FAVORITES, []);
const cleanWishlist = () => { const f = fan(); wishlist = f ? f.sanitizeWishlist(wishlist) : (Array.isArray(wishlist) ? wishlist : []); return wishlist; };
const cleanFavorites = () => { const f = fan(); showcaseFavorites = f ? f.sanitizeFavorites(showcaseFavorites) : (Array.isArray(showcaseFavorites) ? showcaseFavorites : []); return showcaseFavorites; };
function saveFanState() {
  try { localStorage.setItem(LS_WISHLIST, JSON.stringify(cleanWishlist())); } catch { /* in-memory */ }
  try { localStorage.setItem(LS_FAVORITES, JSON.stringify(cleanFavorites())); } catch { /* in-memory */ }
  if (typeof Cloud !== "undefined" && Cloud.uploadSave) Cloud.uploadSave().catch(() => {});
}
/* Card facts by id, remembered as tiles render, so the zoom popup and star
   buttons can act on a card without refetching the catalog. */
const cardMetaRegistry = new Map();
function wishEntryOf(card, set, price) {
  if (!card || !card.id) return null;
  const st = set || (card.setId ? findSet(card.setId) : null);
  const entry = {
    id: card.id, name: card.name || card.id,
    setId: card.setId || (st && st.id) || "",
    setName: card.setName || (st ? st.name : (card.setId ? (PROMO_SET_NAMES[card.setId] || card.setId) : "")),
    localId: card.localId || "", rarity: card.rarity || "",
    image: card.image || null,
    price: price != null ? price : (card.price != null ? card.price : null),
  };
  cardMetaRegistry.set(entry.id, entry);
  return entry;
}
const isWishlisted = (id) => cleanWishlist().some((e) => e.id === id);
const isPinned = (id) => cleanFavorites().includes(id);
function wishStarHTML(entry) {
  if (!entry) return "";
  const on = isWishlisted(entry.id);
  return `<button type="button" class="wish-btn${on ? " on" : ""}" data-wish="${esc(entry.id)}" aria-pressed="${on}" aria-label="${on ? "Remove" : "Add"} ${esc(entry.name)} ${on ? "from" : "to"} wishlist" title="${on ? "★ On your wishlist — tap to remove" : "☆ Add to wishlist (chase list)"}">${on ? "★" : "☆"}</button>`;
}
function pinBtnHTML(id, name) {
  const on = isPinned(id);
  return `<button type="button" class="pin-btn${on ? " on" : ""}" data-pin="${esc(id)}" aria-pressed="${on}" aria-label="${on ? "Unpin" : "Pin"} ${esc(name || id)} ${on ? "from" : "to"} Showcase front" title="${on ? "📌 Pinned to Showcase front — tap to unpin" : "Pin to Showcase front"}">📌</button>`;
}
function refreshWishStars() {
  document.querySelectorAll("[data-wish]").forEach((b) => {
    const on = isWishlisted(b.dataset.wish);
    b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on));
    b.textContent = on ? "★" : "☆";
  });
  document.querySelectorAll("[data-pin]").forEach((b) => {
    const on = isPinned(b.dataset.pin);
    b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on));
  });
}
function toggleWishlistCard(entry) {
  const f = fan();
  if (!entry || !f) return;
  const r = f.toggleWishlist(wishlist, entry);
  wishlist = r.list;
  if (r.full) { toast(`Wishlist is full (${f.WISHLIST_CAP}) — remove a chase card first.`); return; }
  saveFanState(); refreshWishStars(); renderWishlist();
  toast(r.added ? `★ ${entry.name} added to your wishlist.` : `Removed ${entry.name} from your wishlist.`);
}
function togglePinnedCard(id, name) {
  const f = fan();
  if (!id || !f) return false;
  const r = f.toggleFavorite(showcaseFavorites, id);
  showcaseFavorites = r.list;
  if (r.full) { toast(`Showcase pins are full (${f.FAVORITES_CAP}) — unpin a card first.`); return false; }
  saveFanState(); refreshWishStars();
  toast(r.added ? `📌 ${name || "Card"} pinned to your Showcase front.` : `Unpinned ${name || "card"} from Showcase.`);
  return true;
}
function bindFanButtons(root, onPin) {
  if (!root) return;
  root.querySelectorAll("[data-wish]").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const entry = cardMetaRegistry.get(b.dataset.wish) ||
      cleanWishlist().find((x) => x.id === b.dataset.wish);
    if (entry) toggleWishlistCard(entry);
  }));
  root.querySelectorAll("[data-pin]").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const entry = cardMetaRegistry.get(b.dataset.pin);
    if (togglePinnedCard(b.dataset.pin, entry && entry.name) && onPin) onPin();
  }));
}
/* Ever-pulled ids across both modes, sold copies included (badges.pulled is
   the durable record; owned/held cover saves from before it existed). */
function everPulledIds() {
  const ids = new Set(Object.keys(collection.owned));
  for (const c of adventure.cards) ids.add(c.id);
  if (typeof badges !== "undefined" && badges.pulled)
    for (const list of Object.values(badges.pulled)) (list || []).forEach((id) => ids.add(id));
  return ids;
}
function ownedCountsMap() {
  const counts = {};
  for (const [id, o] of Object.entries(collection.owned)) counts[id] = (counts[id] || 0) + (o.count || 0);
  for (const c of adventure.cards) counts[c.id] = (counts[c.id] || 0) + 1;
  return counts;
}
/* Stamp NEW!/dupe/wishlist flags on a drawn pack. MUST run before the pack
   is credited (recordPulls/notePulled), or every card would look held. */
function annotatePackPulls(pulls) {
  const f = fan();
  if (!f) return;
  const flags = f.annotatePulls(pulls.map((p) => p.card.id), {
    everPulled: everPulledIds(), ownedCounts: ownedCountsMap(),
    wishlistIds: cleanWishlist().map((e) => e.id),
  });
  pulls.forEach((p, i) => {
    p.isNew = flags[i].isNew; p.ownedCount = flags[i].ownedCount;
    p.wishlistHit = flags[i].wishlistHit;
  });
}
function postWant(entry) {
  if (typeof window !== "undefined" && typeof window.fmPostWant === "function") {
    window.fmPostWant(entry);
    switchView("market");
    if (typeof Cloud === "undefined" || !Cloud.user)
      toast("Sign in to post your want — the form is prefilled for you.");
    else toast(`Want form prefilled for ${entry.name} — set your offer and post.`);
  } else {
    switchView("market");
    toast(`Post a want for ${entry.name} from MY PAGE.`);
  }
}
function renderWishlist() {
  const panel = document.getElementById("wishlist-panel");
  if (!panel) return;
  const list = cleanWishlist();
  const counts = ownedCountsMap();
  panel.innerHTML = `<div class="section-head"><h3>★ Wishlist</h3><span>${list.length ? `${list.length} chase card${list.length === 1 ? "" : "s"} · Post Want escrows your offer in the Free Market` : "Star a chase card in Best Hits or the Binder to track it here"}</span></div>` +
    (list.length ? `<div class="wish-list">${list.map((e) => {
      cardMetaRegistry.set(e.id, e);
      const held = counts[e.id] || 0;
      return `<div class="wish-row">
        <span class="wish-thumb">${cardFrontHTML(e, "low")}</span>
        <span class="wish-text"><b>${esc(e.name)}</b>
          <small>${esc(e.setName || e.setId)}${e.localId ? " · #" + esc(e.localId) : ""}${e.rarity ? " · " + esc(e.rarity) : ""}${held ? ` · <span class="wish-held">Pulled ✓ ×${held} held</span>` : ""}</small></span>
        <span class="wish-price">${e.price != null ? money(e.price) : ""}</span>
        <button type="button" class="btn secondary small wish-post" data-wish-post="${esc(e.id)}">Post Want</button>
        <button type="button" class="wish-remove" data-wish-remove="${esc(e.id)}" aria-label="Remove ${esc(e.name)} from wishlist" title="Remove from wishlist">×</button>
      </div>`;
    }).join("")}</div>`
    : `<p class="muted">No chase cards yet — tap ☆ on a Best Hits card and it lands here, ready to Post Want in the Free Market.</p>`);
  panel.querySelectorAll("[data-wish-post]").forEach((b) => b.addEventListener("click", () => {
    const entry = list.find((x) => x.id === b.dataset.wishPost);
    if (entry) postWant(entry);
  }));
  panel.querySelectorAll("[data-wish-remove]").forEach((b) => b.addEventListener("click", () => {
    const entry = list.find((x) => x.id === b.dataset.wishRemove);
    if (entry) toggleWishlistCard(entry);
  }));
}
/* Binder set header: ever-pulled x/y + % bar for the set on screen.
   (Tiles already carry a meter and Achievements a per-set bar; the Binder
   itself only had the rip-stage counter.) */
function renderBinderSetProgress(set, cards) {
  const el = document.getElementById("binder-set-progress");
  if (!el || !set) return;
  const f = fan();
  let have, total;
  if (cards && cards.length) {
    const ever = everPulledIds();
    have = cards.filter((c) => ever.has(c.id)).length;
    total = cards.length;
  } else { have = pulledInSet(set.id); total = set.total || 0; }
  const c = f ? f.setCompletion(have, total)
    : { have: Math.min(have, total), total, pct: total ? Math.round((Math.min(have, total) / total) * 100) : 0, complete: total > 0 && have >= total };
  el.innerHTML = `<div class="bsp-head"><b>${esc(set.name)}</b>
      <span>${c.have}/${c.total} ever pulled · ${c.pct}%${c.complete ? " · 🏅 complete" : ""}</span></div>
    <span class="bsp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${c.total}" aria-valuenow="${c.have}" aria-label="${esc(set.name)} set completion"><i style="width:${c.pct}%"></i></span>`;
}

/* ---------------- collection ---------------- */
function recordAdventurePulls(set, pulls, packId) {
  const known = new Set(adventure.cards.map((c) => c.id));
  const haveUid = new Set(adventure.cards.map((c) => c.uid));
  const isNew = new Set();
  pulls.forEach((p, i) => {
    if (!known.has(p.card.id) || p.isNew) isNew.add(p.card.id);
    if (!p.uid) p.uid = packId ? `${packId}:${i}`
      : "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    if (haveUid.has(p.uid)) return; // already credited (resume after interrupt)
    haveUid.add(p.uid);
    adventure.cards.push({ uid: p.uid, id: p.card.id, setId: set.id, name: p.card.name,
      image: p.card.image, localId: p.card.localId, rarity: p.card.rarity,
      price: p.price ?? null, finish: p.finish, firstEdition: !!p.firstEdition, ts: Date.now() });
    const eff = cardValue(p.price, p.card.rarity, set.serie);
    if (eff > 0 && (!adventure.bestPull || eff > adventure.bestPull.price)) {
      adventure.bestPull = { name: p.card.name, price: eff, setId: set.id };
    }
  });
  if (!packId || !adventure.countedPacks.includes(packId)) {
    adventure.packsOpened += 1;
    if (packId) adventure.countedPacks = [...adventure.countedPacks, packId].slice(-200);
  }
  saveAdventure();
  return isNew;
}
function recordPulls(set, pulls, mode, packId) {
  const m = mode || (packState && packState.mode) || "free";
  if (m === "adventure") return recordAdventurePulls(set, pulls, packId);
  const isNew = new Set();
  const alreadyCounted = !!(packId && collection.countedPacks.includes(packId));
  for (const p of pulls) {
    const id = p.card.id;
    if (!collection.owned[id]) {
      isNew.add(id);
      collection.owned[id] = { count: 0, name: p.card.name, image: p.card.image, localId: p.card.localId, rarity: p.card.rarity, setId: set.id, price: p.price ?? null };
    } else if (p.isNew) isNew.add(id);
    if (alreadyCounted) continue; // resume after interrupt: already credited once
    collection.owned[id].count += 1;
    if (p.price != null) collection.owned[id].price = p.price;
    collection.pulls.push({ id, name: p.card.name, image: p.card.image, localId: p.card.localId, rarity: p.card.rarity, setId: set.id, price: p.price ?? null, finish: p.finish, firstEdition: !!p.firstEdition, ts: Date.now() });
  }
  if (!alreadyCounted) {
    collection.pulls = collection.pulls.slice(-600);
    collection.packsBySet[set.id] = (collection.packsBySet[set.id] || 0) + 1;
    collection.totalPacks += 1;
    if (packId) collection.countedPacks = [...collection.countedPacks, packId].slice(-200);
  }
  saveCollection();
  return isNew;
}
/* Commit a drawn pack: persist pending first, then pay (Adventure), then
   credit — each step idempotent, so a close/reload at any point recovers
   exactly once on next load via resumePendingPack(). */
function commitPack(set, pulls, mode, price) {
  const id = "pk" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  pulls.forEach((p, i) => { p.uid = `${id}:${i}`; });
  pendingPack = { v: 1, id, setId: set.id, mode, price, index: 0, phase: "reveal",
                  flipped: false, paid: false, credited: false,
                  buyDate: mode === "adventure" && set.id === "promovault" ? localDateKey() : null,
                  pulls: serializePulls(pulls), ts: Date.now() };
  annotatePackPulls(pulls); // NEW!/dupe/wishlist flags, before crediting
  savePendingPack();
  applyPendingPayment();
  const isNew = recordPulls(set, pulls, mode, id);
  notePulled(set, pulls, mode);
  openingRefreshPending = true; // refresh bulky hidden views when the reveal is finished
  pendingPack.pulls = serializePulls(pulls);
  pendingPack.credited = true;
  if (window.trackEvent) trackEvent("pack_open", { mode, set: set.id });
  if (window.Cloud && Cloud.maybeGuestSavePrompt &&
      pulls.some((p) => cardValue(p.price, p.card.rarity, set.serie) >= 50))
    Cloud.maybeGuestSavePrompt("pull");
  savePendingPack();
  return { id, isNew };
}
function applyPendingPayment() {
  if (!pendingPack || pendingPack.mode !== "adventure") return true;
  if (adventure.pendingPaidId === pendingPack.id) {
    // Already paid (e.g. resume): never charge or burn the daily buy again.
    if (pendingPack.setId === "promovault" && pendingPack.buyDate &&
        adventure.lastPromoVaultBuy !== pendingPack.buyDate) {
      adventure.lastPromoVaultBuy = pendingPack.buyDate;
      saveAdventure();
    }
    pendingPack.paid = true;
    return true;
  }
  if (!canAfford(pendingPack.price)) return false;
  if (!kingTest()) { // host test account: packs are free, balance untouched
    adventure.balance -= pendingPack.price;
    adventure.totalSpent += pendingPack.price;
  }
  if (pendingPack.setId === "base1" && pendingPack.price === 0 && (adventure.freeBasePacks || 0) > 0) adventure.freeBasePacks -= 1;
  adventure.pendingPaidId = pendingPack.id;
  if (pendingPack.setId === "promovault") {
    adventure.lastPromoVaultBuy = pendingPack.buyDate || localDateKey();
  }
  saveAdventure();
  pendingPack.paid = true;
  savePendingPack();
  return true;
}
function collectionValue() {
  return Object.values(collection.owned).reduce((a, o) => {
    const set = findSet(o.setId);
    return a + cardValue(o.price, o.rarity, set && set.serie) * o.count;
  }, 0);
}
/* Set completion counts every card you hold: free-play binder + Adventure cards. */
function ownedIdsInSet(setId) {
  const ids = new Set();
  for (const [id, o] of Object.entries(collection.owned)) if (o.setId === setId) ids.add(id);
  for (const c of adventure.cards) if (c.setId === setId) ids.add(c.id);
  return ids;
}
function ownedInSet(setId) { return ownedIdsInSet(setId).size; }
/* Ever-pulled unique cards in a set (badges.pulled): selling a card must
   never erase set-completion progress, so progress bars use this, while
   ownedInSet stays for "currently held" binder views. */
function pulledInSet(setId) {
  const pulled = (typeof badges !== "undefined" && badges.pulled && badges.pulled[setId]) || [];
  return new Set([...pulled, ...ownedIdsInSet(setId)]).size;
}
/* Re-draw everything that reflects what you own (stats, best pulls, set progress, Best Hits labels). */
let openingRefreshPending = false;
function flushOpeningRefresh() {
  if (!openingRefreshPending) return;
  openingRefreshPending = false;
  const run = () => {
    // A new opening may have begun while this work was pending.
    if (document.body.dataset.view === "rip" && ["ripping", "reveal"].includes(packState?.phase)) {
      openingRefreshPending = true; return;
    }
    try { refreshCollectionViews(); renderSelectorStates(); renderAdventure(false); } catch (e) { console.error(e); }
  };
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 500 });
  else setTimeout(run, 150);
}
function refreshCollectionViews() {
  try { renderBinderStats(); renderOwnHits(); updateBinderProgress(); renderWishlist(); renderGlassCase(); renderGradingEntry(); } catch (e) { console.error(e); }
  document.querySelectorAll("#hits-rail .hit-tile[data-cid]").forEach((t) => {
    const id = t.dataset.cid;
    const n = (collection.owned[id] ? collection.owned[id].count : 0) + adventure.cards.filter((c) => c.id === id).length;
    const el = t.querySelector(".powned");
    if (el) { el.classList.toggle("owned", n > 0); el.textContent = n > 0 ? "In your collection ×" + n : "Not pulled yet"; }
  });
  if ($("#view-binder") && $("#view-binder").classList.contains("active")) renderBinder();
}
function updateStatsChip() {
  const chip = $("#stats-chip");
  if (playMode === "adventure") { // the header chip follows the mode you're playing
    chip.textContent = `Adventure · ${balanceLabel()} · ${adventure.cards.length} card${adventure.cards.length === 1 ? "" : "s"}`;
    chip.title = "Your Adventure balance and cards held";
  } else {
    chip.textContent = `${collection.totalPacks} pack${collection.totalPacks === 1 ? "" : "s"} · ${money(collectionValue())}`;
    chip.title = "Your free-play collection";
  }
  const modeBal = $("#mode-bal");
  if (modeBal) modeBal.textContent = balanceLabel();
  const seg = $("#seg-balance");
  if (seg) seg.textContent = "· " + balanceLabel();
  const dot = $("#spin-dot");
  if (dot) dot.hidden = !canSpinWheel();
  syncLevelBonusSpins();
  updateWheelBanner();
}
/* Rip tab (where players land): a daily-wheel strip near the top. */
function updateWheelBanner() {
  const wb = $("#rip-wheel-banner");
  if (!wb) return;
  const ready = canSpinWheel();
  wb.hidden = playMode !== "adventure"; // Rip tab is free play: no wheel/balance UI leaks in
  wb.classList.toggle("ready", ready);
  $("#wb-title").textContent = canSpinToday() ? "Daily wheel — your free spin is ready!" : bonusSpins() ? `Daily wheel — ${bonusSpins()} bonus spin${bonusSpins() === 1 ? "" : "s"} ready!` : "Daily wheel";
  $("#wb-sub").innerHTML = ready ? `Balance ${balanceLabel()} · prizes $25–$500` : `Balance ${balanceLabel()} · next free spin in ${fmtCountdown(msUntilMidnight())}`;
  $("#wb-cta").textContent = ready ? "Spin" : "View";
}
function updateBinderProgress() {
  if (!currentSet) return;
  const pulled = pulledInSet(currentSet.id);
  const pct = currentSet.total ? Math.round((pulled / currentSet.total) * 100) : 0;
  $("#binder-progress").innerHTML = playMode === "adventure"
    ? `<span class="adv-price">${kingTest() ? "FREE · TEST ∞" : money0(packPrice(currentSet)) + " / pack"}</span><br>${pulled}/${currentSet.total} pulled`
    : `<b>${pulled}/${currentSet.total}</b><br>pulled · ${pct}%`;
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
/* Real booster-pack wrapper photos (Dec 23): one front-facing photo of the
   actual sealed pack per set, bundled under assets/packs/. Base Set keeps its
   three wrapper arts (Charizard / Blastoise / Venusaur). Sets with no real
   booster wrapper (Promo Vault is a custom pack; McDonald's 2011-2019 cards
   came loose in Happy Meals) use a labelled fallback wrapper in the same
   folder. Southern Islands uses its real English Collection packaging. */
const PACK_PHOTO_V = "20261223-realpacks";
function packPhoto(set) {
  let key = set.id;
  if (set.id === "base1") {
    const v = BASE_VARIANTS.find((x) => x.key === baseVariant) || BASE_VARIANTS[0];
    key = v.key === "charizard" ? "base1" : "base1-" + v.key;
  }
  return "assets/packs/" + encodeURIComponent(key) + ".webp?v=" + PACK_PHOTO_V;
}
function packArt(set) {
  // kept for tile tint colour
  if (set.id === "base1") {
    const v = BASE_VARIANTS.find((x) => x.key === baseVariant) || BASE_VARIANTS[0];
    return { image: v.image, name: v.name, foil: v.foil };
  }
  const chase = set.chase || {};
  return { image: resolveImage(chase), fallback: IMAGE_FALLBACKS[chase.id] || null, name: chase.name, foil: null };
}
function packHTML(set, mini = false) {
  const art = packArt(set);
  const displaySet = { ...set, chase: { ...(set.chase || {}), image: art.image, name: art.name } };
  return window.PackArt.html(displaySet, { mini, lazy: mini });
}
function packStyle(set) {
  const art = packArt(set);
  if (art.foil) return `--foil1:${art.foil[0]};--foil2:${art.foil[1]}`;
  return foilVars(set);
}
function keepOpeningInView() {
  if (document.body.dataset.view !== "rip") return;
  // Changing the focused CTA unmounts it; do not let scroll anchoring or
  // the global smooth-scroll rule move the active opening below the fold.
  if (matchMedia("(max-width: 820px)").matches) {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    return;
  }
  const stage = $("#stage"), actions = $("#stage-actions"), header = $(".topbar");
  if (!stage || !actions) return;
  const top = (header?.getBoundingClientRect().height || 0) + 12;
  if (stage.getBoundingClientRect().top < top || actions.getBoundingClientRect().bottom > window.innerHeight) {
    window.scrollTo({ top: Math.max(0, window.scrollY + stage.getBoundingClientRect().top - top), behavior: "instant" });
  }
}
function setOpeningStage(phase) {
  const stage = $("#stage");
  if (!stage) return;
  stage.dataset.phase = phase;
  stage.dataset.rarity = "0";
  stage.classList.remove("flash-gold");
}
function showPack(set) {
  setOpeningStage("sealed");
  document.querySelectorAll(".stage-tools .stage-buy").forEach((e) => e.remove());
  // A fresh sealed pack means any previous pack is finished or abandoned.
  // Its cards were already credited at commit time, so clearing the
  // pending record here can never lose a paid pack.
  clearPendingPack();
  document.body.classList.remove("summary-open");
  ripToken++;
  packState = { set, phase: "sealed", pulls: [], index: 0, mode: playMode,
                price: playMode === "adventure" ? packPrice(set) : 0, paid: false, id: null, flipped: false };
  if (playMode === "adventure" && set.id === "base1" && (adventure.freeBasePacks || 0) > 0) packState.price = 0; // Day 7 login reward
  const revealArea = $("#reveal-area");
  revealArea.hidden = true; revealArea.innerHTML = "";
  const summaryArea = $("#summary-area");
  summaryArea.hidden = true; summaryArea.innerHTML = "";
  $("#stage-msg").hidden = true;
  document.querySelectorAll("#stage .confetti").forEach((el) => el.remove());
  $("#stage-actions").classList.remove("sticky-actions");
  const area = $("#pack-area");
  area.hidden = false;
  const dailyLockedPack = promoVaultDailyLocked(set);
  const packLocked = playMode === "adventure" && (!canAfford(packPrice(set)) || dailyLockedPack);
  // updateAffordability() compares this key after balance mutations and
  // repaints the sealed pack only when affordability actually flipped.
  const affordKey = [canAfford(packPrice(set)), promoVaultBoughtToday(),
    set.id === "base1" && (adventure.freeBasePacks || 0) > 0].join(":");
  area.innerHTML = `
    <div class="pack-scene" id="pack-scene">
      <div class="tear-prompt" id="tear-prompt" aria-hidden="true">TAP OR DRAG TO TEAR</div>
      <div class="pack-shadow"></div>
      <div class="pack untouched${packLocked ? " locked" : ""}" id="pack" data-afford-key="${affordKey}" style="${packStyle(set)}" role="button" aria-label="${dailyLockedPack ? "Promo Vault bought today, back tomorrow" : `Swipe to rip the ${esc(set.name)} pack`}" tabindex="0">
        ${playMode === "adventure" ? `<div class="pack-price-tag${packLocked ? " locked" : ""}">${kingTest() ? "FREE · TEST ∞" : set.id === "base1" && (adventure.freeBasePacks || 0) > 0 ? "FREE · login reward" : money0(packPrice(set))}${set.id === "promovault" ? " · 1/day" : ""}</div>` : ""}
        <div class="pack-peek">${cardBackHTML(set)}</div>
        <div class="pack-body">${packHTML(set)}</div>
        <div class="pack-flap">${packHTML(set)}</div>
        <div class="tear-guide" id="tear-guide"></div>
        <div class="tear-seam" id="tear-seam" aria-hidden="true"></div>
      </div>
    </div>`;
  const dailyLocked = promoVaultDailyLocked(set);
  const vaultNote = set.id === "promovault"
    ? " 5 promos from every era — Ancient Mew hides in ~1 of 20 packs. Limit 1 per day in Adventure." : "";
  $("#stage-hint").textContent = (playMode === "adventure"
    ? (!canAfford(packPrice(set))
        ? `Adventure pack — ${money0(packPrice(set))}. Spin the daily wheel or sell some hits to afford it.`
        : dailyLocked
          ? "Promo Vault bought today — back tomorrow. Free play rips are unlimited."
          : kingTest()
            ? "Host test account — packs are free until Dec 26 and don't count on the leaderboard. Swipe to tear."
            : `Adventure pack — ${money0(packPrice(set))} from your balance when you rip. Swipe to tear, any direction.`)
    : "Swipe across the top of the pack to tear it open — any direction works.") + vaultNote;
  const variantPicker = set.id === "base1" ? `
    <div class="variant-picker" role="group" aria-label="Wrapper art">
      <span>Wrapper art</span>
      ${BASE_VARIANTS.map((v) => `<button class="variant-chip${v.key === baseVariant ? " active" : ""}" data-variant="${v.key}">${v.name}</button>`).join("")}
    </div>` : "";
  const advLocked = playMode === "adventure" && !canAfford(packPrice(set));
  $("#stage-actions").innerHTML = `${variantPicker}<button class="btn rip-btn" id="rip-btn"${dailyLocked ? " disabled" : ""}>${playMode === "adventure" ? (dailyLocked ? `Promo Vault bought today — back tomorrow · ${money0(packPrice(set))}` : kingTest() ? `RIP FREE · TEST ∞` : `OPEN · ${money0(packPrice(set))}`) : "RIP FREE"}</button>${advLocked ? `<button class="btn secondary" id="go-wheel">Daily wheel</button>` : ""}`;
  const gw = $("#go-wheel"); if (gw) gw.addEventListener("click", goToWheel);
  $("#rip-btn").addEventListener("click", () => startRip(1, -0.25));
  document.querySelectorAll(".variant-chip").forEach((el) => el.addEventListener("click", () => {
    baseVariant = el.dataset.variant;
    try { localStorage.setItem("ppo-base-variant", baseVariant); } catch { /* ignore */ }
    showPack(set);
    updateStageBackdrop(set);
  }));
  attachTear($("#pack"));
  attachTilt($("#pack"));
  // Warm the set's card list while the sealed pack is on stage, so the rip
  // itself doesn't wait on TCGdex. Delayed + rechecked so flicking through
  // the selector doesn't fetch every set passed over.
  setTimeout(() => {
    if (packState && packState.phase === "sealed" && packState.set === set && !cardsCache.has(set.id))
      fetchCardsForSet(set).catch(() => { /* rip retries and surfaces the error */ });
  }, 350);
  showPackOdds(set);
  if (typeof Game !== "undefined") Game.afterShowPack(set);
}
/* One honest line on what's in the pack, so the odds aren't a mystery. */
function packOddsText(set) {
  if (set.id === "promovault") return "5 promos: 3 regular, 1 holo, 1 chase slot (Ancient Mew ≈ 1 in 20).";
  if (set.serie === "tcgp") return "5 cards: 3 one-diamond, 1 two-diamond, 1 top slot that can hit star or crown rarity.";
  if (set.serie === "pop") return packSize(set) + " cards: commons, with an uncommon ≈ 1 in 3 and a rare ≈ 1 in 9. No holos in POP packs.";
  if (set.serie === "mc") return "4 cards: 3 regular + 1 holo.";
  if (set.id === "lc") return "11 cards: 6 commons, 3 uncommons, 1 guaranteed reverse holofoil, 1 rare — holo in about 1 pack in 3.";
  if (set.id === "bw11" || set.id === "g1") return "10 cards: 4 commons, 2 uncommons, 1 reverse/holo slot, 1 rare slot, 2 guaranteed Radiant Collection cards.";
  if (set.id === "dc1") return "7 cards: 3 commons, 2 uncommons, 1 reverse holo, 1 holo rare or EX.";
  if (set.id === "det1") return "4 cards, every card holofoil.";
  if (set.id === "dv1") return "5 cards, every card holofoil.";
  if (set.id === "cel25") return "4 cards, every card foil — Classic Collection ≈ 1 in 3 packs.";
  if (set.id === "si1") return "3 cards: 1 reverse foil + 2 regular (the real set was a fixed folder).";
  if (["base", "gym", "neo"].includes(set.serie)) return packSize(set) + " cards: 7 commons, 3 uncommons, 1 rare — holo in about 1 pack in 3, 1st Edition ≈ 3% of packs.";
  if (["ecard", "ex"].includes(set.serie)) return "9 cards: 5 commons, 2 uncommons, 1 reverse holo, 1 rare slot — holo-or-better in about 1 pack in 3.";
  if (["sv", "me"].includes(set.serie)) return "10 cards: 4 commons, 3 uncommons, 2 reverse holo slots (one can upgrade to an Illustration Rare or better), 1 holo rare slot (double rare ≈ 1 in 6).";
  if (["sm", "swsh"].includes(set.serie)) return "10 cards: 5 commons, 3 uncommons, 1 reverse holo, 1 rare/hit slot (rare 55% · holo rare 20% · ultra/secret 25%).";
  if (typeof SPECIAL_PACKS[set.id] !== "undefined") return packSize(set) + " cards, special pack makeup.";
  return "10 cards: 5 commons, 3 uncommons, 1 reverse holo, 1 rare/hit slot (rare 65% · holo rare 20% · ex/ultra 15%).";
}
function showPackOdds(set) {
  let el = $("#pack-odds");
  if (!el) {
    el = document.createElement("p");
    el.id = "pack-odds"; el.className = "hint pack-odds";
    $("#stage-hint").after(el);
  }
  const st = PACK_STATS[set.id];
  let dock = document.getElementById("pack-stat-dock");
  if (!dock) {
    dock = document.createElement("div");
    dock.id = "pack-stat-dock";
    dock.className = "pack-stat-dock";
    el.before(dock);
  }
  const cells = [
    ["Cards", String(packSize(set)), ""],
    ["Set Size", String(set.total || "—"), ""],
  ];
  if (st) {
    cells.push(["Avg Value", money(st.ev), "gold"]);
    cells.push(["Typical", money(st.med), ""]);
    cells.push([`${money0(packPrice(set))}+ Odds`, `${Math.round(st.beat)}%`, "green"]);
  }
  dock.innerHTML = cells.map(([l, v, c]) => `<div class="stat-dock-cell"><span class="stat-dock-lbl">${esc(l)}</span><b class="stat-dock-val ${c}">${esc(v)}</b></div>`).join("");
  el.textContent = "Pack makeup — " + packOddsText(set);
  if (st) {
    let ev = document.getElementById("pack-ev");
    if (!ev) { ev = document.createElement("p"); ev.id = "pack-ev"; ev.className = "hint pack-ev"; el.after(ev); }
    ev.textContent = `Average pack value ${money(st.ev)} · typical pack ${money(st.med)} · ${Math.round(st.beat)}% of packs are worth more than ${money0(packPrice(set))}` +
      (st.odds && st.odds.length ? " · Odds: " + st.odds.map(([r, n]) => r + " 1 in " + n).join(", ") : "") + ".";
  }
}
function attachTilt(packEl) {
  const scene = $("#pack-scene");
  if (!scene || !packEl || REDUCED_MOTION) return;
  let frame = 0, point = null, rect = null;
  const reset = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0; point = null; rect = null;
    packEl.style.setProperty("--ry", "0deg");
    packEl.style.setProperty("--rx", "0deg");
  };
  scene.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || e.buttons || packEl.classList.contains("tearing") || packState?.phase !== "sealed") return;
    rect ||= packEl.getBoundingClientRect();
    point = { x: e.clientX, y: e.clientY };
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!point || !rect || !packEl.isConnected || packState?.phase !== "sealed") return;
      const px = Math.max(0, Math.min(1, (point.x - rect.left) / rect.width));
      const py = Math.max(0, Math.min(1, (point.y - rect.top) / rect.height));
      packEl.style.setProperty("--mx", (px * 100).toFixed(1) + "%");
      packEl.style.setProperty("--my", (py * 100).toFixed(1) + "%");
      packEl.style.setProperty("--ry", ((px - 0.5) * 10).toFixed(2) + "deg");
      packEl.style.setProperty("--rx", ((0.5 - py) * 8).toFixed(2) + "deg");
    });
  });
  scene.addEventListener("pointerleave", reset);
  packEl.addEventListener("pointerdown", reset);
}
function updateStageBackdrop(set) {
  const stage = $("#stage");
  const art = packArt(set);
  if (stage && art.image) stage.style.setProperty("--stage-art", `url("${sizedImage(art.image, "high")}")`);
}
let tearPending = null, tearFrame = 0;
/* Finger travel -> visible tear. Early on the foil resists (the strip lags the
   finger a little, like a real crimp holding), then it gives and catches up. */
function tearEase(p) {
  const x = Math.max(0, Math.min(1, p));
  return x < 0.55 ? x * (0.62 + 0.5 * x) : 0.492 + (x - 0.55) * (1 - 0.492) / 0.45;
}
function applyTearFrame() {
  tearFrame = 0;
  const t = tearPending; if (!t) return;
  tearPending = null;
  const e = tearEase(t.progress);
  const side = t.dirX < 0 ? -1 : 1;
  if (t.flap) {
    // the torn end of the strip lifts and curls away; the untorn end stays hinged
    t.flap.style.transformOrigin = side > 0 ? "100% 13%" : "0% 13%";
    t.flap.style.transform = `translate3d(${(side * e * 30).toFixed(1)}px, ${(-e * 26 + t.dirY * e * 14).toFixed(1)}px, 0) rotate(${(side * e * 11).toFixed(2)}deg) skewX(${(-side * e * 3).toFixed(2)}deg)`;
  }
  if (t.pack) {
    // subtle flex of the wrapper as it's pulled
    t.pack.style.setProperty("--tear-flex", (side * e * 2.2).toFixed(2) + "deg");
    t.pack.style.setProperty("--tear-pull", (e * 3).toFixed(2) + "px");
  }
  if (t.seam) {
    t.seam.style.transformOrigin = side > 0 ? "0% 50%" : "100% 50%";
    t.seam.style.transform = `scaleX(${e.toFixed(3)})`;
    t.seam.style.opacity = String(Math.min(1, e * 3));
  }
  if (t.guide) {
    t.guide.style.transform = `rotate(${Math.max(-0.6, Math.min(0.6, t.angle)).toFixed(3)}rad)`;
    t.guide.style.opacity = String(0.85 - t.progress * 0.5);
  }
}
function attachTear(packEl) {
  let dragging = false, last = null, dist = 0, dirX = 1, dirY = 0, lastTick = 0, moved = false;
  let lastT = 0, speed = 0, startX = 0, startY = 0, pointerId = null, width = 300;
  const flap = packEl.querySelector(".pack-flap");
  const guide = packEl.querySelector("#tear-guide");
  const seam = packEl.querySelector("#tear-seam");
  let resetTimer = 0;
  const cancelTearFrame = () => {
    if (tearFrame) cancelAnimationFrame(tearFrame);
    tearFrame = 0; tearPending = null;
  };
  const resetStrip = () => {
    cancelTearFrame();
    clearTimeout(resetTimer);
    flap.style.transition = "transform .38s cubic-bezier(.2,.9,.25,1.15)";
    flap.style.transform = ""; flap.style.transformOrigin = "";
    if (guide) { guide.style.transform = ""; guide.style.opacity = ""; }
    if (seam) { seam.style.transition = "transform .3s ease, opacity .3s ease"; seam.style.transform = "scaleX(0)"; seam.style.opacity = "0"; }
    packEl.style.setProperty("--tear-flex", "0deg");
    packEl.style.setProperty("--tear-pull", "0px");
    packEl.classList.remove("tearing");
    resetTimer = setTimeout(() => {
      if (dragging || !packEl.isConnected || packState?.phase !== "sealed") return;
      flap.style.transition = ""; if (seam) seam.style.transition = "";
      packEl.classList.add("untouched");
    }, 380);
  };
  packEl.addEventListener("pointerdown", (e) => {
    if (!packState || packState.phase !== "sealed" || dragging || e.isPrimary === false) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (packEl.classList.contains("locked")) { startRip(1, -0.25); return; }
    clearTimeout(resetTimer);
    cancelTearFrame();
    width = packEl.offsetWidth || 300; // keep layout reads out of pointermove
    dragging = true; moved = false; pointerId = e.pointerId;
    last = { x: e.clientX, y: e.clientY }; startX = e.clientX; startY = e.clientY;
    dist = 0; lastTick = 0; speed = 0; lastT = e.timeStamp || performance.now();
    try { packEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    // keep the sealed wrapper intact until the finger actually moves, so a
    // press or tap doesn't flash the split seam before the tear starts
    packEl.classList.add("tearing");
    flap.style.transition = "";
    const S = sfx(); if (S) S.grab(); else crinkle(0.3, 0.06);
    buzz(6);
  });
  packEl.addEventListener("pointermove", (e) => {
    if (!dragging || !last || (pointerId != null && e.pointerId !== pointerId)) return;
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    const step = Math.hypot(dx, dy);
    // ignore tiny jitter so a tap stays a tap
    if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return;
    moved = true;
    packEl.classList.remove("untouched");
    if (step > 0 && Math.abs(dx) > 0.5) { dirX = dx / step; dirY = dy / step; }
    dist += step; last = { x: e.clientX, y: e.clientY };
    const now = e.timeStamp || performance.now();
    const dt = Math.max(8, now - lastT); lastT = now;
    const inst = (step / dt) * 100 / width;          // pack-widths per 100 ms
    speed += (Math.min(1.2, inst) - speed) * 0.35;     // smoothed, so the sound doesn't chatter
    const progress = Math.min(1, dist / (width * 0.95));
    const angle = Math.atan2(dirY, Math.abs(dirX) < 0.15 ? 0.15 * Math.sign(dirX || 1) : dirX);
    const S = sfx();
    if (S && progress > lastTick && !packEl.dataset.tearAudio) { packEl.dataset.tearAudio = "1"; S.dragStart(); }
    if (S) S.dragMove(Math.min(1, speed / 0.9), progress);
    // write transforms once per frame (GPU-composited translate3d) instead of on every pointer event
    tearPending = { flap, guide, seam, pack: packEl, dirX, dirY, progress, angle };
    if (!tearFrame) tearFrame = requestAnimationFrame(applyTearFrame);
    if (progress - lastTick > 0.07) { lastTick = progress; if (!S) crinkle(0.35 + progress * 0.6); buzz(4); }
    if (progress >= 0.72) {
      dragging = false;
      cancelTearFrame();
      delete packEl.dataset.tearAudio;
      if (S) S.dragStop(0.05);
      startRip(dirX, dirY, { fromDrag: progress });
    }
  });
  const end = (e) => {
    if (!dragging || (e && pointerId != null && e.pointerId !== pointerId)) return;
    dragging = false;
    const S = sfx();
    delete packEl.dataset.tearAudio;
    if (S) S.dragStop(0.08);
    cancelTearFrame();
    const progress = dist / (width * 0.95);
    if (!moved) {
      // a tap on the pack rips it, with the same multi-stage tear as the button
      packEl.classList.remove("tearing");
      startRip(1, -0.25);
    } else if (progress >= 0.38) startRip(dirX, dirY, { fromDrag: progress });
    else resetStrip();
    pointerId = null;
  };
  packEl.addEventListener("pointerup", end);
  packEl.addEventListener("pointercancel", (e) => {
    if (!dragging || e.pointerId !== pointerId) return;
    dragging = false; pointerId = null;
    const S = sfx(); delete packEl.dataset.tearAudio; if (S) S.dragStop(0.08);
    resetStrip();
  });
  packEl.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); startRip(1, -0.25); } });
}
async function startRip(dirX, dirY, opts = {}) {
  if (!packState || packState.phase !== "sealed") return;
  const set = packState.set;
  const mode = packState.mode;
  const price = packState.price;
  if (mode === "adventure" && !canAfford(price)) {
    const packEl0 = $("#pack");
    if (packEl0) { packEl0.classList.remove("shake"); void packEl0.offsetWidth; packEl0.classList.add("shake"); }
    buzz([30, 40, 30]);
    toast(`Need ${money(price - adventure.balance)} more — spin the wheel or sell some cards.`);
    return;
  }
  if (mode === "adventure" && set.id === "promovault" && promoVaultBoughtToday()) {
    const packEl0 = $("#pack");
    if (packEl0) { packEl0.classList.remove("shake"); void packEl0.offsetWidth; packEl0.classList.add("shake"); }
    buzz([30, 40, 30]);
    toast("Promo Vault bought today — back tomorrow. Limit 1 per day in Adventure; free play is unlimited.");
    showPack(set);
    return;
  }
  // Money moves only at commitPack(), after the cards are drawn, priced,
  // and persisted as a pending pack. Closing the page while cards load
  // therefore costs nothing, and closing after commit resumes the pack.
  const token = ++ripToken;
  let skipRequested = false;
  let committedId = null;
  let revealTimer = null;
  const ripStartedAt = performance.now();
  packState.phase = "ripping";
  setOpeningStage("ripping");
  const scene = $("#pack-scene");
  const packEl = $("#pack");
  const flap = packEl && packEl.querySelector(".pack-flap");
  $("#stage-actions").innerHTML = '<div class="opening-status" role="status"><span class="opening-dot" aria-hidden="true"></span> Opening pack…</div><button type="button" class="btn secondary" id="skip-opening">SKIP TO RESULTS</button>';
  $("#skip-opening").addEventListener("click", () => {
    skipRequested = true;
    if (committedId && packState && packState.id === committedId && packState.phase === "reveal") {
      if (revealTimer !== null) clearTimeout(revealTimer);
      revealAll();
    }
  });
  $("#stage-hint").textContent = "Ripping…";
  keepOpeningInView();
  const S = sfx();
  const fromDrag = opts.fromDrag || 0;
  if (S) S.rip(fromDrag); else { crinkle(1, 0.28); setTimeout(() => crinkle(0.8, 0.2), 90); }
  buzz([18, 30, 26]);
  if (packEl) { packEl.classList.remove("tearing", "untouched"); packEl.classList.add("ripped"); }
  // Tap / button / keyboard: play the tear across the seal first, then snap.
  // Drag: the strip is already part-torn, so it snaps straight through.
  const lead = REDUCED_MOTION ? 0 : (fromDrag ? 60 : 300);
  const seam = packEl && packEl.querySelector("#tear-seam");
  if (seam && !fromDrag && !REDUCED_MOTION) {
    const side = dirX < 0 ? -1 : 1;
    seam.style.transition = "none"; seam.style.transformOrigin = side > 0 ? "0% 50%" : "100% 50%";
    seam.style.transform = "scaleX(0)"; seam.style.opacity = "1";
    requestAnimationFrame(() => { seam.style.transition = `transform ${lead}ms cubic-bezier(.45,.05,.6,.95)`; seam.style.transform = "scaleX(1)"; });
    if (flap) {
      flap.style.transition = `transform ${lead}ms cubic-bezier(.5,.05,.7,.6)`;
      flap.style.transformOrigin = side > 0 ? "100% 13%" : "0% 13%";
      flap.style.transform = `translate3d(${side * 22}px, -18px, 0) rotate(${side * 8}deg)`;
    }
  }
  setTimeout(() => {
    if (token !== ripToken) return;
    if (scene) { scene.classList.add("torn"); scene.classList.add("ripping"); }
    if (seam) { seam.style.transition = "opacity .18s ease"; seam.style.opacity = "0"; }
    if (flap) {
      // springy snap-through: the strip flicks off with a little overshoot and tumble
      flap.style.transition = "transform .58s cubic-bezier(.2,1.25,.35,1), opacity .42s .16s";
      flap.style.transform = `translate3d(${dirX * 280}px, ${-210 + dirY * 120}px, 0) rotate(${dirX * 58}deg) skewX(${-dirX * 6}deg)`;
      flap.style.opacity = "0";
    }
  }, lead);
  if (packEl) packEl.style.setProperty("--tear-flex", "0deg");
  let cards;
  try {
    cards = await fetchCardsForSet(set);
  } catch (err) {
    if (token !== ripToken) return; // stage reset meanwhile; nothing was charged
    packState.phase = "sealed";
    showStageError(set, err);
    return;
  }
  let pulls = drawPack(set, cards);
  let charmUsed = false;
  if (mode === "adventure" && typeof Game !== "undefined" && Game.charmArmed(set)) {
    pulls = Game.betterPack(pulls, drawPack(set, cards)); // Lucky Charm: keep the better of two packs
    charmUsed = true;
  }
  preloadCards([...pulls.slice(0, 2), ...pulls.slice(-1)].map((p) => p.card)); // visible card textures warm during the price request
  await pricePulls(pulls);
  if (set.id === "promovault") pulls.forEach((p, i) => { p.price = capVaultPrice(p.price, i, p.card); });
  if (set.id === "promovault") {
    // Reveal climbs by value so the last card (THE HIT) is the best pull;
    // the chase-slot draw is hit-tier, so it normally lands last on merit.
    pulls.sort((a, b) => cardValue(a.price, a.card.rarity) - cardValue(b.price, b.card.rarity));
  }
  if (token !== ripToken) return; // user navigated away mid-load; nothing charged
  if (mode === "adventure" && !canAfford(price)) {
    // Balance changed while loading (e.g. another purchase): don't charge.
    packState.phase = "sealed";
    showPack(set);
    toast(`Need ${money(price - adventure.balance)} more — spin the wheel or sell some cards.`);
    return;
  }
  if (mode === "adventure" && set.id === "promovault" && promoVaultBoughtToday()) {
    // Bought in another tab while cards loaded: don't charge or burn again.
    packState.phase = "sealed";
    showPack(set);
    toast("Promo Vault bought today — back tomorrow. Limit 1 per day in Adventure; free play is unlimited.");
    return;
  }
  const { id } = commitPack(set, pulls, mode, price);
  committedId = id;
  preloadCards(pulls.slice(0, 3).map((p) => p.card)); // first cards first; the rest preload as you flip
  if (mode === "adventure" && typeof Game !== "undefined") Game.onPack(set, pulls, id, price, charmUsed);
  packState.id = id;
  packState.paid = true;
  packState.pulls = pulls;
  packState.index = 0;
  packState.flipped = false;
  packState.phase = "reveal";
  syncPendingProgress();
  updateStatsChip(); updateBinderProgress();
  // Heavy off-stage re-renders wait until the reveal is on screen; doing them
  // here (167 selector tiles, hits rail, Adventure shop) stalls the flip.
  // The pending refresh is flushed at summary or when leaving the opening stage.
  // The tear animation and the network load run in parallel: reveal once
  // ~620ms of animation have played in total, not 620ms after loading ends.
  const revealDelay = (REDUCED_MOTION || (typeof fastOpen !== "undefined" && fastOpen)) ? 0
    : Math.max(40, (fromDrag ? 420 : 540) - (performance.now() - ripStartedAt));
  if (skipRequested) revealAll();
  else revealTimer = setTimeout(() => { if (token !== ripToken) return; if (typeof fastOpen !== "undefined" && fastOpen) revealAll(); else showReveal(); }, revealDelay);
}
function showStageError(set, err) {
  setOpeningStage("error");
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
/* Modern (Sun & Moon onward) rares are all holo by default — only call out holo
   where it's the exception (vintage / EX era) so labels stay meaningful. */
const MODERN_SERIES = new Set(["sm", "swsh", "sv", "me"]);
function holoWorthLabel(p) {
  const st = packState && packState.set;
  return p.finish === "holo" && !(st && MODERN_SERIES.has(st.serie));
}
function finishBadges(p) {
  let h = "";
  if (p.firstEdition) h += `<span class="badge first">1ST EDITION</span>`;
  if (holoWorthLabel(p)) h += `<span class="badge holo">HOLO</span>`;
  if (p.finish === "reverse") h += `<span class="badge rev">REVERSE</span>`;
  if (p.isNew) h += `<span class="badge new">NEW!</span>`;
  else if (p.ownedCount) h += `<span class="badge dupe">×${p.ownedCount} owned</span>`;
  if (p.wishlistHit) h += `<span class="badge wish-hit">★ Wishlist hit!</span>`;
  return h;
}
let revealEnterDir = 0;
function showReveal() {
  const enterDir = revealEnterDir; revealEnterDir = 0;
  setOpeningStage("reveal");
  $("#stage-actions").classList.remove("sticky-actions");
  $("#pack-area").hidden = true;
  const summaryArea = $("#summary-area");
  summaryArea.hidden = true; summaryArea.innerHTML = "";
  document.querySelectorAll("#stage .confetti").forEach((el) => el.remove());
  const area = $("#reveal-area");
  area.hidden = false;
  packState.phase = "reveal";
  syncPendingProgress();
  const { set, pulls, index } = packState;
  const p = pulls[index];
  const isHit = index === pulls.length - 1;
  preloadCards(pulls.slice(index + 1, index + 3).map((x) => x.card)); // next cards are ready before you flip
  area.innerHTML = `
    <div class="reveal${enterDir ? " enter-from" : ""}" style="${enterDir ? `--enter-x:${enterDir * 70}px` : ""}">
      <div class="reveal-count">CARD ${index + 1} / ${pulls.length}${isHit ? " · THE HIT" : ""}</div><div class="rarity-pips" aria-hidden="true">${pulls.map((_,i)=>`<i class="${i<index?"done":i===index?"now":""}"></i>`).join("")}</div>
      <div class="flip-card${isHit ? " hit-card" : ""}" id="flip-card" role="button" aria-label="Flip card ${index + 1} of ${pulls.length}" tabindex="0">
        <div class="flip-inner">
          <div class="flip-side">${cardBackHTML(set)}</div>
          <div class="flip-side flip-front"></div>
        </div>
      </div>
      <div class="reveal-info ready" id="reveal-info" aria-live="polite"><div class="rmeta">Tap or swipe to flip</div></div>
    </div>`;
  $("#stage-hint").textContent = isHit ? "Last card — the hit. TAP TO FLIP" : "TAP TO FLIP";
  $("#stage-actions").innerHTML = `<button class="btn" id="flip-action">FLIP CARD</button><button class="btn secondary" id="reveal-all">SKIP TO RESULTS</button>`;
  $("#reveal-all").addEventListener("click", revealAll);
  if (packState.heldBack === index) $("#stage-hint").textContent = "Hold up — a big pull. Flip it.";
  const flipEl = $("#flip-card");
  // The card face (image, name) is only put in the page when the card is flipped, so nothing
  // about the pull (a spoiler for the hit) is readable in the DOM or "view source" beforehand.
  const frontHTML = () => cardFrontHTML(p.card, "high", true) + (p.finish !== "normal" || tier(p.card.rarity) >= 80 ? '<div class="holo-shine"></div>' : "");
  let flipped = false, startX = null;
  let leaveDir = 0, advancing = false, readyAt = 0;
  const stateAtRender = packState;
  const live = () => flipEl.isConnected && packState === stateAtRender && packState.phase === "reveal" && packState.index === index;
  const canAdvance = () => live() && !advancing && performance.now() >= readyAt;
  const goNext = () => {
    if (!flipped || !canAdvance() || index >= pulls.length - 1) return;
    advancing = true;
    const button = $("#next-card"); if (button) button.disabled = true;
    packState.index = index + 1; packState.flipped = false;
    syncPendingProgress();
    const dir = leaveDir || -1; leaveDir = 0;
    // slide the finished card off with the swipe, then bring the next one in
    if (!REDUCED_MOTION && flipEl.isConnected) {
      flipEl.classList.remove("dragging");
      flipEl.style.setProperty("--swipe-x", (dir * Math.max(window.innerWidth * 0.55, 260)).toFixed(0) + "px");
      flipEl.style.setProperty("--swipe-r", (dir * 14) + "deg");
      flipEl.classList.add("swipe-off");
      const S = sfx(); if (S) S.cardSlide();
      revealEnterDir = -dir;
      setTimeout(() => { if (packState === stateAtRender && packState.phase === "reveal" && packState.index === index + 1) showReveal(); }, 170);
    } else { revealEnterDir = 0; showReveal(); }
  };
  const advance = (silent = false) => {
    if (!canAdvance()) return;
    if (!flipped) {
      flipped = true;
      packState.flipped = true;
      syncPendingProgress();
      flipEl.querySelector(".flip-front").innerHTML = frontHTML();
      flipEl.setAttribute("aria-label", "Flipped card " + (index + 1) + " of " + pulls.length);
      flipEl.classList.add("flipped");
      const rl = rarityLevel(p, set); const stageEl=$("#stage"); if(stageEl) stageEl.dataset.rarity=rl;
      readyAt = performance.now() + (silent || REDUCED_MOTION ? 0 : rl >= 2 ? 450 : 280);
      $("#reveal-info").classList.remove("ready");
      if (rl) flipEl.classList.add("aura", "aura-" + rl);
      if (rl >= 2 && !silent) { sting(rl); flipEl.classList.add("slow-flip"); const st = $("#stage"); if (st) { st.classList.remove("flash-gold"); void st.offsetWidth; st.classList.add("flash-gold"); } }
      if (!silent) {
        { const S = sfx(); if (S) S.cardFlip(); else crinkle(0.25, 0.05); }
        buzz(isHit ? [20, 40, 30] : 8);
        if (rl >= 2 || (isHit && rl)) { chime(rl + (isHit ? 1 : 0)); sparkleBurst(flipEl, rl); }
        const pullValue = cardValue(p.price, p.card.rarity, set.serie);
        if (!celebratePull(pullValue, flipEl, { sound: rl < 2 }) &&
            isHit && (tier(p.card.rarity) >= 78 || pullValue >= 20)) confetti();
        if (p.wishlistHit) buzz([25, 50, 25, 50, 60]);
      } else {
        const t = fan() ? fan().celebrationTier(cardValue(p.price, p.card.rarity, set.serie)) : 0;
        if (t) flipEl.classList.add("big-pull", "big-pull-" + t); // static glow on resume
      }
      $("#reveal-info").innerHTML = `
        <div class="rname">${esc(p.card.name)}${finishBadges(p)} <button class="zoom-btn" id="zoom-card" type="button" aria-label="Zoom in on ${esc(p.card.name)}">🔍</button></div>
        <div class="rmeta">${esc(set.id === "promovault" ? (PROMO_SET_NAMES[p.card.setId] || "Promo") : set.name)} · #${esc(p.card.localId)} · ${esc(p.card.rarity)}</div>
        ${pullOddsLabel(set, p.card) ? `<div class="odds-badge">${esc(pullOddsLabel(set, p.card))}</div>` : ""}
        ${p.price != null ? `<div class="rprice" data-countup="${p.price}">${money(p.price)}</div>` : (false ? `` : `<div class="rprice">${money(cardValue(p.price, p.card.rarity, set.serie))} <span class="est">est. floor</span></div>`)}
        ${buyLinksHTML(p.card, set, { big: true, firstEdition: p.firstEdition })}`;
      { const ri = $("#reveal-info"), rp = ri.querySelector(".rprice"), bl = ri.querySelector(".buy-links");
        if (rp && bl) { const row = document.createElement("div"); row.className = "rprice-row"; rp.replaceWith(row); row.append(rp, bl); } }
      // Phones: the locked rip screen has no spare height under the price, so the buy links
      // sit beside the PACK DETAILS pill instead (CSS picks which copy is shown).
      document.querySelectorAll(".stage-tools .buy-links").forEach((e) => e.remove());
      { const bl = $("#reveal-info .buy-links"), tools = $(".stage-tools");
        if (bl && tools) { const c = bl.cloneNode(true); c.classList.add("stage-buy"); tools.appendChild(c); } }
      countUpPrice($("#reveal-info .rprice"));
      $("#stage-actions").innerHTML = index < pulls.length - 1
        ? `<button class="btn" id="next-card">NEXT CARD ›</button><button class="btn secondary" id="reveal-all">SKIP TO RESULTS</button>`
        : `<button class="btn" id="see-summary">SEE RESULTS</button>`;
      const next = $("#next-card"); if (next) next.addEventListener("click", goNext);
      const primary = next || $("#see-summary");
      if (primary && !silent && !REDUCED_MOTION) {
        primary.disabled = true;
        setTimeout(() => { if (live() && primary.isConnected) primary.disabled = false; }, Math.max(0, readyAt - performance.now()));
      }
      const all = $("#reveal-all"); if (all) all.addEventListener("click", revealAll);
      const sum = $("#see-summary"); if (sum) sum.addEventListener("click", () => { if (canAdvance()) showSummary(); });
      keepOpeningInView();
      const zb = $("#zoom-card"); if (zb) zb.addEventListener("click", (e) => { e.stopPropagation(); const img = flipEl.querySelector(".flip-front img.cardface"); if (img) openZoom(img.currentSrc || img.src, p.card.name, p.finish !== "normal" || rarityLevel(p, set) >= 1, wishEntryOf(p.card, set, p.price)); });
    } else if (index < pulls.length - 1) {
      goNext();
    } else showSummary();
  };
  // Resuming an interrupted pack: restore this card already flipped.
  if (packState.flipped) advance(true);
  const flipAction = $("#flip-action"); if (flipAction) flipAction.addEventListener("click", () => advance());
  keepOpeningInView();
  // Keyboard users retain a focus target; touch users do not get an
  // unsolicited focus/scroll jump as the card appears.
  if (!matchMedia("(pointer: coarse)").matches) {
    try { flipEl.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  flipEl.addEventListener("click", () => advance());
  flipEl.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (!e.repeat) advance(); } });
  flipEl.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return; // touch: --mx/--my repaints fight the swipe
    const r = flipEl.getBoundingClientRect();
    flipEl.style.setProperty("--mx", (((e.clientX - r.left) / r.width) * 100).toFixed(1) + "%");
    flipEl.style.setProperty("--my", (((e.clientY - r.top) / r.height) * 100).toFixed(1) + "%");
  });
  // Swipe anywhere on the reveal (not just on the small card): left/right, 40px, mostly horizontal.
  // The card follows the finger (with a little tilt and lift) and springs back if the swipe is short.
  const reveal = area.querySelector(".reveal");
  let startY = 0, swiped = false, tracking = false, lastMoveX = 0, lastMoveT = 0, vx = 0;
  let pointerId = null, dragFrame = 0, dragX = 0;
  const stopFrame = () => { if (dragFrame) cancelAnimationFrame(dragFrame); dragFrame = 0; };
  reveal.addEventListener("pointerdown", (e) => {
    if (!canAdvance() || tracking || e.isPrimary === false || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (e.target.closest && e.target.closest("button, a")) return;
    startX = e.clientX; startY = e.clientY; swiped = false; tracking = true;
    pointerId = e.pointerId;
    lastMoveX = e.clientX; lastMoveT = e.timeStamp || performance.now(); vx = 0;
  });
  reveal.addEventListener("pointermove", (e) => {
    if (!tracking || startX == null || e.pointerId !== pointerId) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy)) return;
    const now = e.timeStamp || performance.now();
    const dt = Math.max(1, now - lastMoveT);
    vx = 0.6 * vx + 0.4 * ((e.clientX - lastMoveX) / dt);
    lastMoveX = e.clientX; lastMoveT = now;
    if (REDUCED_MOTION) return;
    if (!flipEl.classList.contains("dragging")) {
      try { reveal.setPointerCapture(pointerId); } catch { /* pointer may already be gone */ }
      flipEl.classList.add("dragging");
    }
    dragX = dx;
    if (!dragFrame) dragFrame = requestAnimationFrame(() => {
      dragFrame = 0;
      if (!tracking || !live()) return;
      const pull = Math.sign(dragX) * Math.pow(Math.abs(dragX), 0.92);
      flipEl.style.setProperty("--swipe-x", pull.toFixed(1) + "px");
      flipEl.style.setProperty("--swipe-r", (Math.max(-10, Math.min(10, dragX / 17))).toFixed(2) + "deg");
    });
  });
  const settleBack = () => {
    stopFrame();
    flipEl.classList.remove("dragging");
    flipEl.classList.add("spring-back");
    flipEl.style.setProperty("--swipe-x", "0px");
    flipEl.style.setProperty("--swipe-r", "0deg");
    setTimeout(() => flipEl.classList.remove("spring-back"), 260);
  };
  const release = () => {
    const id = pointerId;
    startX = null; tracking = false; pointerId = null;
    stopFrame();
    if (id !== null && reveal.hasPointerCapture?.(id)) reveal.releasePointerCapture(id);
  };
  reveal.addEventListener("pointerup", (e) => {
    if (!tracking || e.pointerId !== pointerId) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    const horizontal = Math.abs(dx) > Math.abs(dy) * 1.2;
    const flung = horizontal && Math.abs(dx) > 18 && Math.abs(vx) > 0.55 && Math.sign(vx) === Math.sign(dx);
    if (horizontal && (Math.abs(dx) > 40 || flung)) {
      swiped = true;
      if (flipped && index < pulls.length - 1) leaveDir = Math.sign(dx) || -1;
      advance();
      if (!flipEl.classList.contains("swipe-off")) settleBack();
    } else if (flipEl.classList.contains("dragging")) { swiped = true; settleBack(); }
    release();
  });
  const cancel = (e) => {
    if (!tracking || e.pointerId !== pointerId) return;
    release();
    if (flipEl.classList.contains("dragging")) settleBack();
  };
  reveal.addEventListener("pointercancel", cancel);
  // Touch implicitly captures the card first; transferring capture to the
  // reveal emits a bubbled lostpointercapture from the card, not the reveal.
  reveal.addEventListener("lostpointercapture", (e) => { if (e.target === reveal) cancel(e); });
  reveal.addEventListener("click", (e) => { if (swiped) { e.stopImmediatePropagation(); swiped = false; } }, true);
}
/* "Reveal all" skips the commons but never the moment: it jumps to the next big
   card (ultra / IR / SIR / hyper, or $25+) still face down, and always holds the
   rare slot back for its own flip. Only once those are seen does it go to the summary. */
function revealAll() {
  if (!packState) return;
  // Reveal all means all: every card, hit included, is shown on the summary.
  packState.index = packState.pulls.length - 1;
  showSummary();
}
/* ---------- "Buy real card" links (TCGplayer + eBay) ----------
   URLs and affiliate IDs live in shared/monetize.js. Links are small, open in a new tab,
   and never change what tapping the card itself does (zoom / go rip the pack). */
function buySetName(card, set) {
  if (set && set.id === "promovault") return PROMO_SET_NAMES[card && card.setId] || "Promo";
  if (set) return set.name;
  const st = card && card.setId ? findSet(card.setId) : null;
  return st ? st.name : "";
}
function buyLinksHTML(card, set, opts = {}) {
  const M = window.PPOMonetize;
  if (!M || !card || !card.name) return "";
  // Hidden site-wide unless MONETIZE.buyLinksEnabled is true (shared/monetize.js).
  if (!M.buyLinksEnabled || !M.buyLinksEnabled()) return "";
  const o = { setName: buySetName(card, set), firstEdition: !!opts.firstEdition };
  const tcg = M.cardTcgplayerUrl(card, set, o), ebay = M.cardEbayUrl(card, set, o);
  const aff = M.affiliateActive();
  const rel = "noopener noreferrer sponsored";
  const nm = esc(card.name);
  const note = aff ? ` title="${esc(M.AFFILIATE_DISCLOSURE)}"` : "";
  return `<div class="buy-links${opts.big ? " big" : ""}"${note}><span class="buy-lbl">Buy real card</span>` +
    `<a class="buy-link" href="${esc(tcg)}" target="_blank" rel="${rel}" aria-label="Buy ${nm} on TCGplayer (opens in a new tab)">TCGplayer</a>` +
    `<a class="buy-link" href="${esc(ebay)}" target="_blank" rel="${rel}" aria-label="Buy ${nm} on eBay (opens in a new tab)">eBay</a></div>` +
    (aff && opts.big ? `<div class="buy-disclosure">${esc(M.AFFILIATE_DISCLOSURE)}</div>` : "");
}
function initMonetize() {
  const M = window.PPOMonetize;
  if (!M) return;
  document.querySelectorAll("[data-coffee]").forEach((a) => { a.href = M.MONETIZE.buyMeACoffeeUrl; });
  const fa = document.getElementById("footer-affiliate");
  const showDisclosure = M.affiliateActive() && !!(M.buyLinksEnabled && M.buyLinksEnabled());
  if (fa && showDisclosure) { fa.hidden = false; fa.textContent = M.AFFILIATE_DISCLOSURE; }
  else if (fa) { fa.hidden = true; const wrap = fa.closest(".footer-support"); if (wrap) wrap.hidden = true; }
  // Buy links sit inside clickable tiles (missing binder cards go to their pack): don't trigger the tile.
  document.addEventListener("click", (e) => { if (e.target.closest && e.target.closest(".buy-links")) e.stopPropagation(); }, true);
  document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.closest && e.target.closest(".buy-links")) e.stopPropagation(); }, true);
}
/* Tap-to-zoom: big card with a pointer / gyro driven 3D tilt and a holo sheen. */
function openZoom(src, name, holo, meta) {
  let z = document.getElementById("card-zoom");
  if (!z) {
    z = document.createElement("div");
    z.id = "card-zoom"; z.hidden = true;
    z.setAttribute("role", "dialog"); z.setAttribute("aria-modal", "true"); z.setAttribute("aria-label", "Card zoom");
    z.innerHTML = '<div class="cz-stage"><div class="cz-card"><img alt=""><div class="cz-holo"></div><div class="cz-glare"></div></div></div><button class="cz-close" type="button" aria-label="Close zoom">✕</button><button class="cz-wish" type="button" hidden></button><p class="cz-hint">Move or tilt to see the shine · tap anywhere to close</p>';
    document.body.appendChild(z);
    const card = z.querySelector(".cz-card");
    const tilt = (x, y) => { // x,y in 0..1
      card.style.setProperty("--rx", ((0.5 - y) * 24).toFixed(2) + "deg");
      card.style.setProperty("--ry", ((x - 0.5) * 28).toFixed(2) + "deg");
      card.style.setProperty("--mx", (x * 100).toFixed(1) + "%");
      card.style.setProperty("--my", (y * 100).toFixed(1) + "%");
      card.style.setProperty("--hyp", Math.min(1, Math.hypot(x - 0.5, y - 0.5) * 2).toFixed(3));
    };
    z.addEventListener("pointermove", (e) => {
      const r = card.getBoundingClientRect();
      tilt(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
    });
    window.addEventListener("deviceorientation", (e) => {
      if (z.hidden || e.gamma == null) return;
      tilt(Math.min(1, Math.max(0, 0.5 + e.gamma / 60)), Math.min(1, Math.max(0, 0.5 + (e.beta - 40) / 60)));
    });
    const close = () => { z.hidden = true; document.body.classList.remove("zoom-open"); };
    z.addEventListener("click", (e) => { if (!e.target.closest(".cz-wish")) close(); });
    z.querySelector(".cz-wish").addEventListener("click", (e) => {
      e.stopPropagation();
      if (z._wishEntry) { toggleWishlistCard(z._wishEntry); syncZoomWish(z); }
    });
    document.addEventListener("keydown", (e) => { if (!z.hidden && e.key === "Escape") close(); });
    z._tilt = tilt;
  }
  const img = z.querySelector("img");
  img.src = String(src).replace("/low.", "/high."); img.alt = name || "Card";
  z._wishEntry = meta && meta.id ? meta : null;
  syncZoomWish(z);
  z.classList.toggle("holo", !!holo);
  z._tilt(0.5, 0.5);
  z.hidden = false; document.body.classList.add("zoom-open");
  buzz(8);
}
function syncZoomWish(z) {
  const btn = z.querySelector(".cz-wish");
  if (!btn) return;
  const entry = z._wishEntry;
  btn.hidden = !entry;
  if (!entry) return;
  const on = isWishlisted(entry.id);
  btn.textContent = on ? "★ Wishlisted" : "☆ Add to wishlist";
  btn.classList.toggle("on", on);
  btn.setAttribute("aria-pressed", String(on));
  btn.setAttribute("aria-label", (on ? "Remove " : "Add ") + entry.name + (on ? " from" : " to") + " wishlist");
}
document.addEventListener("click", (e) => {
  const img = e.target.closest && e.target.closest("img.cardface");
  if (!img || e.target.closest("button, a, .flip-card, #card-zoom")) return;
  const tile = img.closest(".pull-tile, .hit-tile, .binder-tile, .showcase-slot, .adv-tile");
  if (!tile) return;
  const holo = !!tile.querySelector(".holo-shine") || /holo|reverse|ultra|illustration|hyper|secret|double rare| ex|V(MAX|STAR)?|1st ed/i.test(tile.textContent);
  const meta = tile.dataset.cardId ? cardMetaRegistry.get(tile.dataset.cardId) : null;
  openZoom(img.currentSrc || img.src, img.alt, holo, meta);
});
/* Low "whoomp" + shimmer for IR / SIR / hyper-tier flips, on top of the chime. */
function sting(level = 2) {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const t0 = audioCtx.currentTime;
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = "sine"; o.frequency.setValueAtTime(220, t0); o.frequency.exponentialRampToValueAtTime(55, t0 + 0.5);
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.22, t0 + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.7);
    o.connect(g).connect(audioCtx.destination); o.start(t0); o.stop(t0 + 0.75);
    const top = level >= 3 ? [1568, 2093, 2637, 3136] : [1318.5, 1760, 2093];
    top.forEach((f, i) => {
      const t = t0 + 0.32 + i * 0.07;
      const s2 = audioCtx.createOscillator(), g2 = audioCtx.createGain();
      s2.type = "sine"; s2.frequency.value = f;
      g2.gain.setValueAtTime(0.0001, t); g2.gain.exponentialRampToValueAtTime(0.06, t + 0.02); g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      s2.connect(g2).connect(audioCtx.destination); s2.start(t); s2.stop(t + 0.95);
    });
  } catch { /* audio unavailable */ }
}
/* 0 = plain, 1 = holo, 2 = ultra / full art, 3 = secret / hyper tier. */
function rarityLevel(p, set) {
  const t = tier(p.card.rarity);
  const val = cardValue(p.price, p.card.rarity, set && set.serie);
  if (t >= 96 || val >= 150) return 3;
  if (t >= 85 || val >= 25) return 2;
  if (t >= 78 || p.finish === "holo") return 1;
  return 0;
}
/* "1 in N packs" for the rarities that have a published pull rate. */
function pullOddsLabel(set, card) {
  const r = (card.rarity || "").toLowerCase();
  let p = 0;
  if (["sv", "me"].includes(set.serie)) {
    const o = SV_ODDS[set.id] || SV_ODDS.default;
    p = { "illustration rare": o.ir, "mega attack rare": o.ir, "special illustration rare": o.sir, "hyper rare": o.hr,
          "mega hyper rare": o.hr, "double rare": o.dr, "ultra rare": o.ur, "ace spec rare": o.as }[r] || 0;
  } else if (["base", "gym", "neo", "lc"].includes(set.serie) && /holo/.test(r)) p = 1 / 3;
  return p > 0 && p <= 0.34 ? `1 in ${Math.round(1 / p)} packs` : "";
}
function sparkleBurst(el, level) {
  if (REDUCED_MOTION || !el) return;
  const n = 10 + level * 6;
  for (let i = 0; i < n; i++) {
    const s = document.createElement("i");
    s.className = "spark";
    const ang = Math.random() * Math.PI * 2, dist = 70 + Math.random() * 110;
    s.style.setProperty("--dx", Math.cos(ang) * dist + "px");
    s.style.setProperty("--dy", Math.sin(ang) * dist + "px");
    s.style.animationDelay = Math.random() * 0.15 + "s";
    el.appendChild(s);
    setTimeout(() => s.remove(), 1200);
  }
}
function confetti(count = 70, big = false) {
  if (REDUCED_MOTION) return; // static glow carries the moment instead
  const stage = $("#stage");
  if (!stage) return;
  const wrap = document.createElement("div");
  wrap.className = "confetti" + (big ? " confetti-big" : "");
  wrap.setAttribute("aria-hidden", "true");
  const colors = ["#ffcb05", "#e3350d", "#2b5cff", "#37d67a", "#ff8ad8", "#7ae7ff"];
  for (let i = 0; i < count; i++) {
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
/* Tiered big-pull celebration: $50+ / $200+ / $1,000+ (shared/fan.js).
   DOM particles, transform/opacity only, cleaned up by confetti().
   Returns the tier (0 = no celebration) so callers can skip the plain
   hit confetti. Sound rides chime(), which already respects the toggle. */
function celebratePull(value, el, opts = {}) {
  const f = fan();
  if (!f) return 0;
  const plan = f.celebrationPlan(value, { reducedMotion: REDUCED_MOTION, soundOn: soundOn && opts.sound !== false });
  if (!plan.tier) return 0;
  if (el) el.classList.add("big-pull", "big-pull-" + plan.tier);
  if (plan.confetti) {
    confetti(plan.confetti, plan.tier >= 2);
    if (plan.waves > 1) setTimeout(() => confetti(Math.round(plan.confetti * 0.6), true), 450);
  }
  if (plan.sound) { chime(2 + plan.tier); if (plan.tier >= 2) sting(3); }
  buzz(plan.tier >= 3 ? [30, 60, 30, 60, 90] : plan.tier === 2 ? [25, 50, 60] : [20, 40, 30]);
  return plan.tier;
}
function showSummary() {
  document.querySelectorAll(".stage-tools .stage-buy").forEach((e) => e.remove());
  if (!packState) return;
  const resumedSummary = packState.phase === "summary"; // no re-celebration on resume
  packState.phase = "summary";
  setOpeningStage("summary");
  flushOpeningRefresh();
  packState.flipped = true;
  syncPendingProgress();
  $("#pack-area").hidden = true;
  const revealArea = $("#reveal-area");
  revealArea.hidden = true; revealArea.innerHTML = "";
  const area = $("#summary-area");
  area.hidden = false;
  const { set, pulls } = packState;
  const total = pulls.reduce((a, p) => a + cardValue(p.price, p.card.rarity, set.serie), 0);
  const best = pulls.reduce((a, p) => (cardValue(p.price, p.card.rarity, set.serie) > cardValue(a.price, a.card.rarity, set.serie) ? p : a), pulls[0]);
  const adv = packState.mode === "adventure";
  const sellTotal = pulls.reduce((a, p) => a + payoutOf(sellValue(p.price, p.card.rarity)), 0);
  document.body.classList.add("summary-open");
  area.innerHTML = `
    <div class="summary">
      <button class="summary-close" id="summary-close" type="button" aria-label="Done — back to pack">&times;</button>
      <h3>${esc(set.name)} pack</h3>
      <div class="pack-total">${total > 0 ? `Pack market value ${money(total)}` : "Pack ripped!"}${best && cardValue(best.price, best.card.rarity, set.serie) > 0 ? ` · Best pull: ${esc(best.card.name)} ${money(cardValue(best.price, best.card.rarity, set.serie))}` : ""}${adv ? `<br><span class="spent">Paid ${money0(packState.price)} · sell-all proceeds ${money(sellTotal)} (88%) · <b class="pl ${sellTotal >= packState.price ? "gain" : "loss"}">${sellTotal >= packState.price ? "+" : "−"}${money(Math.abs(sellTotal - packState.price))} ${sellTotal >= packState.price ? "profit" : "loss"}</b> · balance <b data-balance-live>${balanceLabel()}</b></span>` : ""}</div>
      <div class="summary-grid">
        ${pulls.map((p, i) => {
          const bt = fan() ? fan().celebrationTier(cardValue(p.price, p.card.rarity, set.serie)) : 0;
          wishEntryOf(p.card, set, p.price);
          return `
          <div class="pull-tile${bt ? " big-pull big-pull-" + bt : ""}" data-card-id="${esc(p.card.id)}" style="animation-delay:${Math.min(i * 14, 110)}ms">
            <div class="thumb">${cardFrontHTML(p.card, "low")}${p.finish !== "normal" ? `<div class="holo-shine"></div>` : ""}${pinBtnHTML(p.card.id, p.card.name)}</div>
            <div class="pname">${esc(p.card.name)}${p.isNew ? `<span class="badge new">NEW!</span>` : p.ownedCount ? `<span class="badge dupe">×${p.ownedCount} owned</span>` : ""}${p.wishlistHit ? `<span class="badge wish-hit">★ Wishlist hit!</span>` : ""}${bt ? `<span class="badge big-badge">${bt === 3 ? "$1,000+" : bt === 2 ? "$200+" : "$50+"} pull</span>` : ""}</div>
            <div class="prarity">${set.id === "promovault" ? esc(PROMO_SET_NAMES[p.card.setId] || "Promo") + " · " : ""}#${esc(p.card.localId)} · ${esc(p.card.rarity)}${p.firstEdition ? " · 1st Ed" : FIRST_ED_SETS.has(set.id) ? " · Unlimited" : ""}${p.finish === "holo" && !MODERN_SERIES.has(set.serie) ? " · Holo" : p.finish === "reverse" ? " · Reverse" : ""}</div>
            ${p.price != null ? `<div class="pprice">${money(p.price)}</div>` : (false ? "" : `<div class="pprice">${money(cardValue(p.price, p.card.rarity, set.serie))} <span class="est">est. floor</span></div>`)}
            ${buyLinksHTML(p.card, set, { firstEdition: p.firstEdition })}
            ${adv && p.uid && cardValue(p.price, p.card.rarity, set.serie) >= 50
              ? (() => { const held = adventure.cards.find((x) => x.uid === p.uid);
                  return held ? `<div class="summary-grade">${gradeBtnHTML(held).replace("Grade ·", "♛ Grade it? ·")}</div>` : ""; })()
              : ""}
          </div>`; }).join("")}
      </div>
      ${adv ? `<p class="summary-grading-link">♛ Slab a hit? <button type="button" class="link-btn" id="summary-grading">Open Grading</button> — $50, or a free voucher from login Day 2.</p>` : ""}
    </div>`;
  $("#stage-actions").classList.add("sticky-actions");
  keepOpeningInView();
  $("#stage-hint").textContent = adv
    ? "Pulls added to your Adventure collection — sell them any time from the Adventure tab."
    : "All pulls saved to your binder.";
  const summaryDailyLocked = adv && set.id === "promovault" && promoVaultBoughtToday();
  $("#stage-actions").innerHTML = adv ? `
    <button class="btn" id="rip-another"${summaryDailyLocked ? " disabled" : ""}>${summaryDailyLocked ? `Promo Vault bought today — back tomorrow · ${money0(packPrice(set))}` : `OPEN AGAIN · ${money0(packPrice(set))}`}</button>
    <div class="summary-actions-row">
      <button class="btn secondary" id="sell-pulls">Sell all · ${money(sellTotal)}</button>
      <button class="btn secondary" id="summary-done">Done</button>
    </div>` : `
    <button class="btn" id="rip-another">OPEN AGAIN · FREE</button>
    <div class="summary-actions-row">
      <button class="btn secondary" id="go-binder">View binder</button>
      <button class="btn secondary" id="summary-done">Done</button>
    </div>`;
  bindFanButtons(area);
  bindGradeButtons(area);
  const sg = $("#summary-grading");
  if (sg) sg.addEventListener("click", () => openGradingHub());
  if (!resumedSummary && best) {
    const bt = fan() ? fan().celebrationTier(cardValue(best.price, best.card.rarity, set.serie)) : 0;
    if (bt >= 2) celebratePull(cardValue(best.price, best.card.rarity, set.serie), null);
  }
  if (adv && typeof Game !== "undefined") Game.renderSummary(area.querySelector(".summary"), packState.id);
  if (typeof Cloud !== "undefined") Cloud.announcePack(set, pulls, packState.id, packState.mode); // big-hit announcements into trainer chat
  $("#rip-another").addEventListener("click", () => {
    showPack(set);
    if (adv) startRip(1, -0.25); // "Buy another" buys and rips in one tap (startRip handles a short balance)
  });
  const gb = $("#go-binder"); if (gb) gb.addEventListener("click", () => switchView("binder"));
  // Explicit exit: summary must never be a trap whose only way out is
  // paying to open again. Done / × returns to the sealed pack stage;
  // pulls are already credited (and sold ones already paid out).
  const exitSummary = () => { showPack(set); window.scrollTo({ top: 0, behavior: REDUCED_MOTION ? "auto" : "smooth" }); };
  const sd = $("#summary-done"); if (sd) sd.addEventListener("click", exitSummary);
  const sc = $("#summary-close"); if (sc) sc.addEventListener("click", exitSummary);
  const sp = $("#sell-pulls");
  if (sp) sp.addEventListener("click", () => {
    const uids = new Set(pulls.map((p) => p.uid).filter(Boolean));
    const before = adventure.cards.length;
    sellAdventureCards(adventure.cards.filter((c) => uids.has(c.uid)));
    if (adventure.cards.length < before) {
      if (adventure.cards.some((c) => uids.has(c.uid))) { sp.disabled = true; sp.textContent = "Sold (♥ kept)"; clearPendingPack(); return; }
      sp.disabled = true; sp.textContent = "Sold";
      clearPendingPack(); // pack fully resolved; nothing left to resume
    }
  });
}

/* Resume a pack that was interrupted by closing/reloading mid-rip or
   mid-reveal. Payment and crediting are completed idempotently first, so
   the pack is never lost and never double-counted. Returns true if a
   pack was resumed. */
async function resumePendingPack() {
  if (!pendingPack) return false;
  const set = SETS.find((s) => s.id === pendingPack.setId);
  if (!set) { clearPendingPack(); return false; }
  if (pendingPack.mode === "adventure" && !applyPendingPayment()) {
    // Never paid and no longer affordable: nothing was taken, nothing lost.
    clearPendingPack();
    toast("That interrupted pack was never charged, so it was cancelled.");
    return false;
  }
  const pulls = pendingPack.pulls.map((p) => ({ ...p, card: { ...p.card } }));
  // Flags were stamped at commit; only re-derive for pre-flag saves that
  // were never credited (a credited pack already looks "held").
  if (!pendingPack.credited && pulls.some((p) => p.ownedCount == null)) annotatePackPulls(pulls);
  recordPulls(set, pulls, pendingPack.mode, pendingPack.id);
  setTimeout(refreshCollectionViews, 0);
  pendingPack.pulls = serializePulls(pulls);
  pendingPack.credited = true;
  savePendingPack();
  playMode = pendingPack.mode === "adventure" ? "adventure" : "free";
  applyPlayModeUI();
  await selectSet(set.id, { resume: true });
  packState = { set, pulls, index: Math.min(Math.max(0, pendingPack.index || 0), pulls.length - 1),
                phase: pendingPack.phase === "summary" ? "summary" : "reveal",
                mode: playMode, price: pendingPack.price || 0, paid: true,
                id: pendingPack.id, flipped: !!pendingPack.flipped };
  updateStatsChip(); updateBinderProgress(); renderSelector(); renderOwnHits(); renderAdventure(false);
  switchView("rip", { keepMode: true });
  if (packState.phase === "summary") showSummary(); else showReveal();
  toast(`Welcome back — resuming your ${set.name} pack. Your cards are safe.`);
  return true;
}

/* ---------------- set selection ---------------- */
function filteredSets(query, era) {
  const q = (query || "").trim().toLowerCase();
  return SETS.filter((s) =>
    (!era || era === "all" || s.serie === era) &&
    (!q || s.name.toLowerCase().includes(q) || s.id.toLowerCase() === q));
}
function chaseThumb(set, size = "low") {
  if (set.chase) return cardFrontHTML({ ...set.chase, setId: set.id }, size);
  return placeholderHTML(set.name, "", "", set.id);
}
/* Jump chips mirror the era dropdown: the chip matching the current
   filter is highlighted, whichever control set it. "Newest" is an action,
   not a filter, so it never stays highlighted. */
function syncEraChips() {
  const era = $("#era-filter").value;
  document.querySelectorAll("[data-jump]").forEach((b) => {
    const on = b.dataset.jump === era;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

/* Mystic tile anatomy (Dec 19 pass 2): art composite (pack -5deg back-left,
   chase card +3deg front-right overlapping), centered name, thin set-progress
   meter (ever-pulled %, no numeric label), one inset price button. Nothing
   else on the tile — odds/meta live in Pack Details / aria-label. */
function tileHue(set) {
  const art = packArt(set);
  return (art.foil && art.foil[0]) || (FOIL[set.serie] || FOIL.base)[0];
}
function tileArtHTML(set) {
  return `<span class="tile-art" aria-hidden="true">
      <span class="tile-pack mini-pack" style="${packStyle(set)}">${packHTML(set, true)}</span>
      <span class="tile-chase">${chaseThumb(set)}</span>
    </span>`;
}
function tileMeterHTML(set) {
  const pct = set.total ? Math.min(100, Math.round((pulledInSet(set.id) / set.total) * 100)) : 0;
  return `<span class="tile-meter" aria-hidden="true"><i data-prog="${esc(set.id)}" style="width:${pct}%"></i></span>`;
}
function tileInnerHTML(set, priceLabel) {
  return `${tileArtHTML(set)}
      <span class="tile-name">${esc(set.name)}</span>
      ${tileMeterHTML(set)}
      <span class="tile-price">${priceLabel}</span>`;
}
function renderSelector() {
  const query = $("#set-search").value, era = $("#era-filter").value;
  syncEraChips();
  const sets = filteredSets(query, era);
  const filtered = !!(query.trim() || (era && era !== "all"));
  $("#selector-note").innerHTML =
    `${sets.length} of ${SETS.length} boosters` +
    `<span id="selector-balance">${playMode === "adventure" ? ` · Adventure prices · balance ${balanceLabel()}` : ""}</span>` +
    (filtered ? ` · <button class="link-btn" id="clear-selector-filters">Clear filters</button>` : "");
  const clearBtn = $("#clear-selector-filters");
  if (clearBtn) clearBtn.addEventListener("click", () => clearFilters("#set-search", "#era-filter", renderSelector));
  $("#booster-scroll").innerHTML = sets.length ? sets.map((s) => {
    const price = packPrice(s);
    const locked = playMode === "adventure" && !canAfford(price);
    const daily = s.id === "promovault" && playMode === "adventure";
    const bought = daily && promoVaultBoughtToday();
    const priceLabel = playMode === "adventure" ? (kingTest() ? "FREE · TEST ∞" : money0(price)) : "FREE";
    return `
    <button class="pack-tile booster-chip${currentSet && s.id === currentSet.id ? " active" : ""}${locked || bought ? " locked" : ""}${bought ? " daily-locked" : ""}" data-set="${esc(s.id)}" data-price="${price}" data-name="${esc(s.name)}" style="--tile-hue:${tileHue(s)}" aria-label="${esc(s.name)}${daily ? ", limit 1 per day in Adventure" : ""}${bought ? ", bought today, back tomorrow" : locked ? `, need ${money(price - adventure.balance)} more` : ""}" title="${esc(s.name)}${daily ? " — limit 1 per day in Adventure" : ""}${bought ? " — bought today, back tomorrow" : ""}">
      ${tileInnerHTML(s, priceLabel)}
    </button>`;
  }).join("")
    : `<div class="empty-state">No boosters match that search.<br>
       <button class="btn secondary small" id="clear-selector-filters-empty">Show all ${SETS.length} boosters</button></div>`;
  const clearEmpty = $("#clear-selector-filters-empty");
  if (clearEmpty) clearEmpty.addEventListener("click", () => clearFilters("#set-search", "#era-filter", renderSelector));
  document.querySelectorAll(".booster-chip").forEach((el) =>
    el.addEventListener("click", () => {
      selectSet(el.dataset.set);
      // Selector sits below the stage — bring the updated pack into view
      // so the tap visibly changes the stage, price, and Best Hits.
      const wrap = document.querySelector(".stage-wrap");
      if (wrap) wrap.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" });
    }));
  renderSelectorStates();
  const activeChip = document.querySelector(".booster-chip.active");
  if (activeChip && activeChip.scrollIntoView) {
    const scroller = $("#booster-scroll");
    if (scroller) scroller.scrollLeft = Math.max(0, activeChip.offsetLeft - scroller.clientWidth / 2 + activeChip.clientWidth / 2);
  }
}
function renderSelectorStates() {
  document.querySelectorAll("[data-prog]").forEach((el) => {
    const set = SETS.find((s) => s.id === el.dataset.prog);
    if (!set || !set.total) return;
    el.style.width = Math.min(100, Math.round((pulledInSet(set.id) / set.total) * 100)) + "%";
  });
  document.querySelectorAll(".booster-chip").forEach((el) => {
    el.classList.toggle("active", !!currentSet && el.dataset.set === currentSet.id);
  });
  updateAffordability(); // every tile's locked/"need $X more", not just Promo Vault
}
function renderBoosters() {
  const query = $("#boosters-search").value, era = $("#boosters-era").value;
  const sets = filteredSets(query, era);
  const filtered = !!(query.trim() || (era && era !== "all"));
  $("#boosters-count").innerHTML = `${sets.length} of ${SETS.length} boosters` +
    (filtered ? ` · <button class="link-btn" id="clear-boosters-filters">Clear filters</button>` : "");
  const clearBtn = $("#clear-boosters-filters");
  if (clearBtn) clearBtn.addEventListener("click", () => clearFilters("#boosters-search", "#boosters-era", renderBoosters));
  $("#boosters-grid").innerHTML = sets.map((s) => `
    <button class="pack-tile booster-card" data-set="${esc(s.id)}" style="--tile-hue:${tileHue(s)}" aria-label="${esc(s.name)}, free play${s.id === "promovault" ? ", limit 1 per day in Adventure" : ""}, chase ${esc(s.chase ? s.chase.name : "—")}">
      ${tileInnerHTML(s, "FREE")}
    </button>`).join("") || `<div class="empty-state">No boosters match that search.<br>
    <button class="btn secondary small" id="clear-boosters-filters-empty">Show all ${SETS.length} boosters</button></div>`;
  const clearEmpty = $("#clear-boosters-filters-empty");
  if (clearEmpty) clearEmpty.addEventListener("click", () => clearFilters("#boosters-search", "#boosters-era", renderBoosters));
  document.querySelectorAll(".booster-card").forEach((el) =>
    el.addEventListener("click", () => { setPlayMode("free", false); selectSet(el.dataset.set); switchView("rip"); window.scrollTo({ top: 0, behavior: "smooth" }); }));
}
async function selectSet(id, opts = {}) {
  const set = SETS.find((s) => s.id === id);
  if (!set) return;
  currentSet = set;
  $("#set-name").textContent = set.name;
  $("#set-meta").textContent = set.id === "promovault"
    ? `Promos · every era · ${set.total.toLocaleString()} cards · ${packSize(set)} per pack · limit 1/day in Adventure`
    : `${ERA_NAME[set.serie] || set.serie} · ${(set.release || "").slice(0, 4)} · ${set.total} cards · ${packSize(set)} per pack`;
  const logo = $("#set-logo");
  if (set.logo) { logo.src = set.logo + ".webp"; logo.alt = set.name + " logo"; logo.hidden = false; logo.onerror = () => { logo.hidden = true; }; }
  else logo.hidden = true;
  updateBinderProgress();
  renderSelectorStates();
  updateStageBackdrop(set);
  if (!opts.resume) showPack(set);
  loadBestHits(set);
  const binderSel = $("#binder-set");
  if (binderSel && binderSel.value !== set.id) { binderSel.value = set.id; renderBinder(); }
  saveUI();
}

/* ---------------- best hits ---------------- */
let hitsToken = 0;
async function loadBestHits(set) {
  const token = ++hitsToken;
  const mbc = $("#main-badge-chip");
  if (mbc) mbc.addEventListener("click", () => switchView("binder"));
  const rail = $("#hits-rail");
  $("#best-hits-sub").textContent = set.id === "promovault"
    ? "Ancient Mew ~1 of 20 packs · jackpot promos ~1 of 80 · top promo chases"
    : `Top 5 chase cards in ${set.name}`;
  rail.innerHTML = `<div class="rail-skeleton">${"<div class=\"skeleton\"></div>".repeat(5)}</div>`;
  try {
    const cards = await fetchCardsForSet(set);
    if (token !== hitsToken) return;
    let candidates;
    if (set.id === "promovault") {
      // Ancient Mew + WOTC icons are guaranteed candidates; the rest of
      // the rail is priced from modern holo promos so real chase values
      // (Armored Mewtwo, Pikachu promos…) can outrank the estimates.
      const featured = cards.filter((c) => VAULT_VALUES[c.id] != null);
      const modern = cards.filter((c) => ["smp", "mep", "swshp", "svp"].includes(c.setId) &&
        c.variants && c.variants.holo && VAULT_VALUES[c.id] == null);
      // Jackpot tier is real and pullable (rare chase slot), so the rail
      // shows the true top chases, not just sampled modern holos.
      const jackpots = cards.filter((c) => vaultValue(c) > VAULT_JACKPOT_MIN)
        .sort((a, b) => vaultValue(b) - vaultValue(a)).slice(0, 12);
      candidates = [...featured, ...jackpots, ...sample(modern, 16)];
    } else {
      candidates = [...cards].sort((a, b) => tier(b.rarity) - tier(a.rarity)).slice(0, 36);
    }
    let ranked;
    if (set.serie === "tcgp") {
      ranked = candidates.slice(0, 5).map((card) => ({ card, price: null }));
    } else {
      const priced = await Promise.all(candidates.map(async (card) => {
        let price = await fetchPrice(card, card.variants && card.variants.holo ? "holo" : "normal", false);
        if (price == null && VAULT_VALUES[card.id] != null) price = VAULT_VALUES[card.id];
        return { card, price };
      }));
      if (token !== hitsToken) return;
      ranked = priced.sort((a, b) => (b.price || 0) - (a.price || 0) || tier(b.card.rarity) - tier(a.card.rarity)).slice(0, 5);
      if (set.id === "promovault" && !ranked.some((r) => r.card.id === "miscp-001")) {
        const mew = priced.find((r) => r.card.id === "miscp-001");
        if (mew) ranked = [...ranked.slice(0, 4), mew];
      }
    }
    rail.innerHTML = ranked.map(({ card, price }, i) => {
      const owned = collection.owned[card.id] ||
        (adventure.cards.some((c) => c.id === card.id) ? { count: adventure.cards.filter((c) => c.id === card.id).length } : null);
      return `<div class="hit-tile" data-cid="${esc(card.id)}" data-card-id="${esc(card.id)}">
        <div class="thumb"><span class="rank">#${i + 1}</span>${cardFrontHTML(card, "low")}${wishStarHTML(wishEntryOf(card, set, price))}</div>
        <div class="pname">${esc(card.name)}</div>
        <div class="prarity">${set.id === "promovault" ? esc(PROMO_SET_NAMES[card.setId] || "Promo") + " · " : ""}#${esc(card.localId)} · ${esc(card.rarity)}</div>
        ${price != null ? `<div class="pprice">${money(price)}</div>` : ""}
        <div class="powned${owned ? " owned" : ""}">${owned ? `In your collection ×${owned.count}` : "Not pulled yet"}</div>
        ${buyLinksHTML(card, set)}
      </div>`;
    }).join("");
    bindFanButtons(rail);
  } catch (err) {
    if (token === hitsToken) rail.innerHTML = `<p class="muted">Couldn't load Best Hits right now.</p>`;
    console.error(err);
  }
}
function allPullRecords() {
  // free-play pull history plus every Adventure card still held
  const advRows = adventure.cards.map((c) => ({ id: c.id, name: c.name, image: c.image, localId: c.localId, rarity: c.rarity, setId: c.setId,
    price: c.price, finish: c.finish, firstEdition: c.firstEdition, adv: true, value: cardSell(c) }));
  const freeRows = collection.pulls.map((p) => { const st = findSet(p.setId); return { ...p, value: cardValue(p.price, p.rarity, st && st.serie) }; });
  return [...freeRows, ...advRows];
}
function renderOwnHits() {
  const rail = $("#own-hits");
  if (!rail) return;
  const seen = new Set();
  const best = allPullRecords().filter((p) => p.value > 0).sort((a, b) => b.value - a.value)
    .filter((p) => { const k = String(p.id || (p.name + "|" + p.setId + "|" + p.localId)); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 5);
  if (!best.length) {
    rail.innerHTML = `<p class="muted">${collection.totalPacks || adventure.packsOpened ? "No priced pulls yet — Pocket cards don't carry market prices." : "Rip a pack to start your collection."}</p>`;
    return;
  }
  rail.innerHTML = best.map((p, i) => {
    const set = findSet(p.setId);
    return `<div class="hit-tile">
      <div class="thumb"><span class="rank">#${i + 1}</span>${cardFrontHTML(p, "low")}</div>
      <div class="pname">${esc(p.name)}${p.firstEdition ? `<span class="badge first">1ST ED</span>` : ""}${p.adv ? `<span class="adv-flag" title="Adventure">ADV</span>` : ""}</div>
      <div class="prarity">${esc(set ? set.name : p.setId)} · #${esc(p.localId)}</div>
      <div class="pprice">${money(p.value)}${p.price == null ? " est." : ""}</div>
      ${buyLinksHTML(p, set, { firstEdition: p.firstEdition })}
    </div>`;
  }).join("");
}


/* ---------------- set-completion badges ----------------
   Pulling every card in a set earns a round badge cropped from that set's pack art.
   Adventure completions are announced in chat (registered players); free-play
   completions earn the badge quietly. One "main" badge shows next to your name. */
const LS_BADGES = "ppo-badges-v1";
let badges = (() => {
  const b = loadJSON(LS_BADGES, null);
  return b && typeof b === "object" ? { pulled: b.pulled || {}, earned: b.earned || {}, main: b.main || null, announced: b.announced || {} }
    : { pulled: {}, earned: {}, main: null, announced: {} };
})();
function saveBadges() { try { localStorage.setItem(LS_BADGES, JSON.stringify(badges)); } catch { /* ignore */ } }
function seedPulled() {
  for (const [id, o] of Object.entries(collection.owned)) { const k = o.setId; if (!k) continue; const a = new Set(badges.pulled[k] || []); a.add(id); badges.pulled[k] = [...a]; }
  for (const c of adventure.cards) { const k = c.setId; if (!k) continue; const a = new Set(badges.pulled[k] || []); a.add(c.id); badges.pulled[k] = [...a]; }
  saveBadges();
}
function notePulled(set, pulls, mode) {
  if (!set || !pulls) return;
  const key = mode === "adventure" ? "adv" : "free";
  const have = new Set(badges.pulled[set.id] || []);
  const before = have.size;
  for (const p of pulls) if (p.card && p.card.id) have.add(p.card.id);
  badges.pulled[set.id] = [...have];
  saveBadges();
  if (have.size !== before || !badges.earned[set.id]) checkSetComplete(set, mode).catch(() => {});
}
async function checkSetComplete(set, mode) {
  if (badges.earned[set.id]) return;
  let cards;
  try { cards = await fetchCardsForSet(set); } catch { return; }
  if (!cards.length) return;
  const have = new Set(badges.pulled[set.id] || []);
  // cards already owned before badge tracking existed still count
  for (const c of cards) if (collection.owned[c.id] || adventure.cards.some((a) => a.id === c.id)) have.add(c.id);
  badges.pulled[set.id] = [...have];
  const done = cards.every((c) => have.has(c.id));
  if (!done) { saveBadges(); return; }
  badges.earned[set.id] = { at: Date.now(), mode: mode === "adventure" ? "adventure" : "free", name: set.name };
  if (!badges.main) badges.main = set.id; // default: the first badge earned
  saveBadges();
  adventure.bonusSpins = bonusSpins() + 1;
  saveAdventure();
  toast(`🏅 Set complete — you earned the ${set.name} badge and +1 bonus spin!`);
  chime(3);
  if (typeof Cloud !== "undefined" && Cloud.badgeEarned) Cloud.badgeEarned(set.id, badges.earned[set.id].mode, badges.pulled[set.id] || []);
  renderBadgeShelf();
}
function badgeArt(set) {
  return packPhoto(set);
}
function badgeHTML(setId, cls = "") {
  const set = SETS.find((s) => s.id === setId);
  if (!set) return "";
  const src = badgeArt(set);
  return `<span class="set-badge ${cls}" title="${esc(set.name)} set complete" aria-label="${esc(set.name)} badge">${src ? `<img src="${esc(src)}" alt="" loading="lazy" data-remove-on-error>` : ""}<span class="set-badge-name">${esc(set.name)}</span></span>`;
}
function mainBadgeId() { return badges.main && badges.earned[badges.main] ? badges.main : (Object.keys(badges.earned)[0] || null); }
function renderBadgeShelf() {
  // Badge shelf lives on the Binder page only; the equipped badge is the
  // header avatar (plus leaderboard identity).
  renderBadgeBox(document.getElementById("badge-shelf"));
  renderAvatar();
}
function renderAvatar() {
  const btn = document.getElementById("avatar-btn");
  if (!btn) return;
  const id = mainBadgeId();
  const set = id && SETS.find((s) => s.id === id);
  const art = set ? badgeArt(set) : null;
  const user = (typeof Cloud !== "undefined" && Cloud.user) || null;
  if (art) {
    btn.innerHTML = `<img src="${esc(art)}" alt="" data-remove-on-error>`;
    btn.title = `Avatar: ${set.name} badge — tap to change in Binder`;
  } else if (user) {
    btn.innerHTML = `<span class="avatar-fallback" aria-hidden="true">${esc(user.username.slice(0, 1).toUpperCase())}</span>`;
    btn.title = "Complete a set to earn a badge avatar — tap for Binder";
  } else {
    btn.innerHTML = `<span class="avatar-fallback ball-fallback" aria-hidden="true"></span>`;
    btn.title = "Complete a set to earn a badge avatar — tap for Binder";
  }
  btn.setAttribute("aria-label", btn.title);
}
window.PPOAvatar = { render: renderAvatar };
window.PPOBadges = { html: badgeHTML, render: renderBadgeShelf,
  // merge server badges for a registered player (server is the source of truth for earned badges + main choice)
  merge(srv) {
    if (!srv || !Array.isArray(srv.earned)) return;
    for (const id of srv.earned) if (!badges.earned[id]) badges.earned[id] = { at: Date.now(), mode: "adventure", name: (SETS.find((s) => s.id === id) || {}).name || id };
    if (srv.main) badges.main = srv.main;
    saveBadges(); renderBadgeShelf();
  },
  // on sign-in: push locally earned badges the server doesn't have yet (server verifies completion)
  async sync() {
    if (typeof Cloud === "undefined" || !Cloud.user || !Cloud.getBadges) return;
    const srv = await Cloud.getBadges();
    if (!srv) return;
    const have = new Set(srv.earned || []);
    for (const id of Object.keys(badges.earned)) if (!have.has(id)) await Cloud.badgeEarned(id, badges.earned[id].mode, badges.pulled[id] || []);
    window.PPOBadges.merge(await Cloud.getBadges());
  } };
function renderBadgeBox(box) {
  if (!box) return;
  const ids = Object.keys(badges.earned).sort((a, b) => badges.earned[a].at - badges.earned[b].at);
  const main = mainBadgeId();
  box.innerHTML = `<div class="section-head"><h3>Set badges</h3><span>${ids.length} earned · pull every card in a set to earn its badge</span></div>` +
    (ids.length ? `<div class="badge-grid">${ids.map((id) => `<button type="button" class="badge-pick${id === main ? " main" : ""}" data-main-badge="${esc(id)}" aria-pressed="${id === main}" title="${id === main ? "Your main badge" : "Make this your main badge"}">${badgeHTML(id)}${id === main ? '<span class="badge-main-tag">MAIN</span>' : ""}</button>`).join("")}</div>
      <p class="hint">Tap a badge to wear it as your avatar — it shows in the header and next to your name on the leaderboard.</p>`
    : `<p class="muted">No badges yet. Complete a set in the Binder to earn one.</p>`);
  box.querySelectorAll("[data-main-badge]").forEach((b) => b.addEventListener("click", async () => {
    const id = b.dataset.mainBadge;
    badges.main = id; saveBadges(); renderBadgeShelf();
    const set = SETS.find((s) => s.id === id);
    if (typeof Cloud !== "undefined" && Cloud.user && Cloud.setMainBadge) {
      // Server needs the badge row before it accepts a main choice; the
      // earn-time claim is fire-and-forget, so re-claim here first.
      if (Cloud.badgeEarned) await Cloud.badgeEarned(id, (badges.earned[id] || {}).mode, badges.pulled[id] || []).catch(() => null);
      const r = await Cloud.setMainBadge(id).catch(() => null);
      if (!r || r.ok === false) { toast("Badge saved on this device — sign-in sync didn't confirm, try again."); return; }
    }
    toast(`🏅 Avatar badge: ${set ? set.name : id} — now your header avatar.`);
  }));
}

/* ---------------- binder ---------------- */
let binderToken = 0;
let binderPages = [], binderPage = 0, binderPageKey = "", binderTurning = false, binderSetShown = null;
/* 3×3 pocket pages with a page-turn animation (arrows, swipe, ←/→ keys). */
function renderBinderPage(dir) {
  const grid = $("#binder-grid");
  const page = binderPages[binderPage] || [];
  const padded = [...page];
  if (binderPages.length) while (padded.length < 9) padded.push(`<div class="binder-tile pocket-blank" aria-hidden="true"><div class="thumb"><div class="pocket-empty blank"></div></div></div>`);
  const paint = () => {
    grid.innerHTML = padded.join("");
    if (binderSetShown) bindBinderTiles(grid, binderSetShown);
    grid.querySelectorAll("[data-bfav]").forEach((el) => el.addEventListener("click", (e) => {
      e.stopPropagation();
      const on = toggleFav(el.dataset.bfav);
      toast(on ? "Locked ♥ — your Adventure copies are protected from bulk selling." : "Unlocked.");
      renderBinder();
    }));
    bindFanButtons(grid);
  };
  if (dir && !REDUCED_MOTION) {
    binderTurning = true;
    grid.classList.remove("turn-next", "turn-prev"); void grid.offsetWidth;
    grid.classList.add(dir > 0 ? "turn-out-next" : "turn-out-prev");
    setTimeout(() => {
      paint();
      grid.classList.remove("turn-out-next", "turn-out-prev");
      grid.classList.add(dir > 0 ? "turn-next" : "turn-prev");
      setTimeout(() => { grid.classList.remove("turn-next", "turn-prev"); binderTurning = false; }, 420);
    }, 200);
  } else paint();
  const label = $("#binder-page-label");
  if (label) label.textContent = binderPages.length ? `Page ${binderPage + 1} / ${binderPages.length}` : "";
  const prev = $("#binder-prev"), next = $("#binder-next");
  if (prev) prev.disabled = binderPage <= 0;
  if (next) next.disabled = binderPage >= binderPages.length - 1;
}
function turnBinder(dir) {
  const to = binderPage + dir;
  if (binderTurning || to < 0 || to >= binderPages.length) return;
  binderPage = to;
  renderBinderPage(dir);
  crinkle(0.35, 0.12);
}
function bindBinderTiles(grid, set) {
  binderSetShown = set;
  grid.querySelectorAll("[data-missing]").forEach((el) => {
    const go = async () => {
      // take the player to the pack that contains this card
      const keepMode = playMode === "adventure";
      if (keepMode) setPlayMode("adventure", false);
      await selectSet(set.id);
      renderSelector();
      switchView("rip", { keepMode });
      toast(`Rip ${set.name} packs to pull this card.`);
    };
    el.addEventListener("click", go);
    el.addEventListener("keydown", (e) => {
      if (e.target.closest && e.target.closest("button, a")) return; // star/pin keys are theirs
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
    });
  });
}
function initBinderPager() {
  const prev = $("#binder-prev"), next = $("#binder-next"), book = $("#binder-book");
  if (prev) prev.addEventListener("click", () => turnBinder(-1));
  if (next) next.addEventListener("click", () => turnBinder(1));
  if (!book) return;
  let sx = null, sy = null;
  book.addEventListener("touchstart", (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  book.addEventListener("touchend", (e) => {
    if (sx == null) return;
    if (!e.changedTouches || !e.changedTouches.length) { sx = null; return; }
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) turnBinder(dx < 0 ? 1 : -1);
  }, { passive: true });
  document.addEventListener("keydown", (e) => {
    if (!$("#view-binder").classList.contains("active") || /input|select|textarea/i.test(document.activeElement.tagName)) return;
    if (e.key === "ArrowRight" && binderPages.length) { e.preventDefault(); e.stopImmediatePropagation(); turnBinder(1); }
    if (e.key === "ArrowLeft" && binderPages.length) { e.preventDefault(); e.stopImmediatePropagation(); turnBinder(-1); }
  }, true);
}
async function renderBinder() {
  const setId = $("#binder-set").value || (currentSet && currentSet.id);
  const set = findSet(setId);
  renderBinderStats();
  renderOwnHits();
  renderBadgeShelf();
  renderWishlist();
  renderGlassCase();
  if (!set) return;
  renderBinderSetProgress(set);
  const token = ++binderToken;
  const grid = $("#binder-grid");
  grid.innerHTML = `${"<div class=\"skeleton\" style=\"aspect-ratio:.62\"></div>".repeat(12)}`;
  try {
    const cards = await fetchCardsForSet(set);
    if (token !== binderToken) return;
    const filter = $("#binder-filter").value;
    const source = ($("#binder-source") || {}).value || "both";
    const sortBy = ($("#binder-sort") || {}).value || "number";
    // owned = free-play binder, Adventure cards held, or both merged
    const advOwned = {};
    for (const c of adventure.cards) {
      if (c.setId !== set.id && !(set.id === "promovault" && cards.some((x) => x.id === c.id))) continue;
      const o = advOwned[c.id] || (advOwned[c.id] = { count: 0, price: null, adv: 0, bestGraded: null });
      o.count++; o.adv++; if (c.price != null && (o.price == null || c.price > o.price)) o.price = c.price;
      if (cardGrade(c) && (!o.bestGraded || cardGrade(c).overall > cardGrade(o.bestGraded).overall)) o.bestGraded = c;
    }
    const ownedOf = (id) => {
      const f = source !== "adventure" ? collection.owned[id] : null;
      const a = source !== "free" ? advOwned[id] : null;
      if (!f && !a) return null;
      return { count: (f ? f.count : 0) + (a ? a.count : 0), price: (a && a.price != null) ? a.price : f ? f.price : null, adv: a ? a.adv : 0, bestGraded: a ? a.bestGraded : null };
    };
    const valOf = (c) => { const o = ownedOf(c.id); return o ? cardValue(o.price, c.rarity, set.serie) : -1; };
    const byNumber = (a, b) => {
      if (set.id === "promovault") {
        const d = PROMO_SET_ORDER.indexOf(a.setId) - PROMO_SET_ORDER.indexOf(b.setId);
        if (d) return d;
      }
      return String(a.localId).localeCompare(String(b.localId), undefined, { numeric: true });
    };
    const sorted = [...cards].sort((a, b) =>
      sortBy === "value" ? (valOf(b) - valOf(a)) || byNumber(a, b)
      : sortBy === "rarity" ? (tier(b.rarity) - tier(a.rarity)) || byNumber(a, b)
      : sortBy === "name" ? a.name.localeCompare(b.name) || byNumber(a, b)
      : byNumber(a, b));
    const tiles = sorted.filter((c) => {
      const owned = !!ownedOf(c.id);
      return filter === "all" || (filter === "owned" && owned) || (filter === "missing" && !owned)
        || (filter === "holo" && owned && tier(c.rarity) >= 78) || (filter === "locked" && isLocked(c));
    }).map((c) => {
      const owned = ownedOf(c.id);
      const fav = owned && owned.adv ? `<button class="fav-btn binder-fav${isLocked(c) ? " on" : ""}" data-bfav="${esc(c.id)}" aria-pressed="${isLocked(c)}" title="${isLocked(c) ? "Locked — never bulk-sold. Tap to unlock" : "Lock your Adventure copies (never bulk-sold)"}">${isLocked(c) ? "♥" : "♡"}</button>` : "";
      const entry = wishEntryOf(c, set, owned ? owned.price : null);
      return `<div class="binder-tile${owned ? "" : " missing"}" data-card-id="${esc(c.id)}"${owned ? "" : ` data-missing="${esc(c.id)}" role="button" tabindex="0" title="Not pulled yet — go rip ${esc(set.name)}" aria-label="${esc(c.name)} — not pulled yet. Go to the ${esc(set.name)} pack."`}>
        <div class="thumb">${owned ? cardFrontHTML(c, "low") : `<div class="pocket-empty"><span class="pocket-num">#${esc(c.localId)}</span><span class="pocket-go">Go pull it →</span></div>`}${owned && owned.count > 1 ? `<span class="count">×${owned.count}</span>` : ""}${owned && owned.adv ? `<span class="adv-flag" title="${owned.adv} in your Adventure collection">ADV</span>` : ""}${owned && owned.bestGraded ? gradeBadgeHTML(owned.bestGraded) : ""}${wishStarHTML(entry)}${owned ? pinBtnHTML(c.id, c.name) : ""}${fav}</div>
        <div class="pname">${esc(c.name)}</div>
        <div class="pmeta">${set.id === "promovault" ? esc(PROMO_SET_NAMES[c.setId] || "Promo") + " · " : ""}#${esc(c.localId)} · ${esc(c.rarity)}${owned ? ` · ${money(owned.bestGraded ? cardSell(owned.bestGraded) : cardValue(owned.price, c.rarity, set.serie))}${owned.bestGraded ? " slabbed" : owned.price == null ? (set.serie === "tcgp" ? " digital" : " est.") : ""}` : ""}</div>
        ${buyLinksHTML(c, set)}
      </div>`;
    });
    binderPages = [];
    for (let i = 0; i < tiles.length; i += 9) binderPages.push(tiles.slice(i, i + 9));
    const pageKey = [set.id, source, filter, sortBy].join("|");
    if (pageKey !== binderPageKey) { binderPageKey = pageKey; binderPage = 0; }
    binderPage = Math.max(0, Math.min(binderPage, binderPages.length - 1));
    renderBinderSetProgress(set, cards);
    renderBinderPage(0);
    if (!tiles.length) grid.innerHTML = `<p class="muted">Nothing here yet for this filter.</p>`;
    bindBinderTiles(grid, set);
    /* Lock/star/pin buttons are bound in renderBinderPage's paint(); binding
       them again here double-toggled the ♥ lock on every click. */
  } catch (err) {
    if (token === binderToken) grid.innerHTML = `<p class="muted">Couldn't load this binder. Check your connection and retry.</p>`;
    console.error(err);
  }
}
function renderBinderStats() {
  const ids = new Set(Object.keys(collection.owned));
  for (const c of adventure.cards) ids.add(c.id);
  const totalCards = Object.values(collection.owned).reduce((a, o) => a + o.count, 0) + adventure.cards.length;
  const recs = allPullRecords();
  const best = recs.reduce((a, p) => (!a || p.value > a.value ? p : a), null);
  const packs = collection.totalPacks + adventure.packsOpened;
  $("#binder-stats").innerHTML = `
    <div class="stat"><b>${packs}</b><span>PACKS RIPPED</span></div>
    <div class="stat"><b>${ids.size}</b><span>UNIQUE CARDS</span></div>
    <div class="stat"><b>${totalCards}</b><span>TOTAL PULLS</span></div>
    <div class="stat"><b>${money(collectionValue() + adventureGradedCollectionValue())}</b><span>COLLECTION VALUE (SLABS INCL.)</span></div>
    <div class="stat"><b>${money(adventureSellAllValue())}</b><span>ADVENTURE SELL-ALL (88%)</span></div>
    <div class="stat"><b>${best && best.value > 0 ? money(best.value) : "—"}</b><span>BEST PULL${best ? " · " + esc(best.name).toUpperCase() : ""}</span></div>`;
}

/* ---------------- adventure mode ----------------
   In-game dollars only. Daily wheel -> buy packs -> sell pulls at market. */
/* Per-set Adventure prices from the 2026-12-14 economy audit
   (ECONOMY_AUDIT.md): 3,000 simulated packs/set with the real draw
   logic and outlier-robust card values. Owner philosophy (same day):
   real-life odds — packs mostly even-or-loss, target EV/price ~0.70-0.90
   (vintage ~0.65, Base Set a mountain-top premium); the daily wheel is
   the income engine. Promo Vault stays the one generous daily ritual.
   Sets whose cards
   have no market data in TCGdex (DP, most XY, late EX) price at
   bargain-bin levels because their pulls only sell at rarity floors. */
const PACK_PRICE_OVERRIDES = {
  // base
  "base1": 150,
  "base2": 70,
  "base3": 55,
  "base4": 60,
  "base5": 120,

  // gym
  "gym1": 180,
  "gym2": 160,

  // neo
  "neo1": 40,
  "neo2": 65,
  "si1": 185,
  "neo3": 95,
  "neo4": 120,

  // lc
  "lc": 155,

  // ecard
  "ecard1": 275,
  "ecard2": 395,
  "ecard3": 500,

  // ex
  "ex1": 45,
  "ex2": 80,
  "ex3": 85,
  "ex4": 175,
  "ex5": 60,
  "ex6": 120,

  // pop
  "pop1": 90,

  // ex
  "ex7": 285,
  "ex8": 115,
  "ex9": 75,

  // pop
  "pop2": 85,

  // ex
  "ex10": 140,
  "ex11": 4,
  "ex12": 4,

  // pop
  "pop3": 100,

  // ex
  "ex13": 4,

  // pop
  "pop4": 295,

  // ex
  "ex14": 4,
  "ex15": 4,
  "ex16": 4,

  // pop
  "pop5": 200,

  // dp
  "dp1": 4,
  "dp2": 4,

  // pop
  "pop6": 35,

  // dp
  "dp3": 4,
  "dp4": 4,

  // pop
  "pop7": 30,

  // dp
  "dp5": 4,
  "dp6": 4,

  // pop
  "pop8": 25,

  // dp
  "dp7": 4,

  // pl
  "pl1": 35,

  // pop
  "pop9": 25,

  // pl
  "pl2": 50,
  "pl3": 55,
  "pl4": 65,

  // hgss
  "hgss1": 80,
  "hgss2": 30,
  "hgss3": 70,
  "hgss4": 25,

  // col
  "col1": 165,

  // bw
  "bw1": 16,

  // mc
  "2011bw": 2,

  // bw
  "bw2": 11,
  "bw3": 14,
  "bw4": 20,
  "bw5": 40,

  // mc
  "2012bw": 14,

  // bw
  "bw6": 25,
  "dv1": 480,
  "bw7": 30,
  "bw8": 45,
  "bw9": 35,
  "bw10": 25,
  "bw11": 70,

  // xy
  "xy1": 4,
  "xy2": 4,

  // mc
  "2014xy": 10,

  // xy
  "xy3": 4,
  "xy4": 4,
  "xy5": 4,
  "dc1": 4,
  "xy6": 4,
  "xy7": 4,
  "xy8": 4,

  // mc
  "2015xy": 10,

  // xy
  "xy9": 4,
  "g1": 4,
  "xy10": 4,
  "xy11": 4,

  // mc
  "2016xy": 4,

  // xy
  "xy12": 14,

  // sm
  "sm1": 6,
  "sm2": 6,

  // mc
  "2017sm": 10,

  // sm
  "sm3": 15,
  "sm3.5": 6,
  "sm4": 6,
  "sm5": 6,
  "sm6": 6,
  "sm7": 6,
  "sm7.5": 6,

  // mc
  "2018sm": 4,

  // sm
  "sm8": 6,
  "sm9": 6,
  "det1": 4,
  "sm10": 6,
  "sm11": 6,
  "sm115": 5,

  // mc
  "2019sm": 7,

  // sm
  "sm12": 6,

  // swsh
  "swsh1": 5,
  "swsh2": 5,
  "swsh3": 4,
  "swsh3.5": 8,
  "swsh4": 4,

  // mc
  "2021swsh": 15,

  // swsh
  "swsh4.5": 5,
  "swsh5": 6,
  "swsh6": 7,
  "swsh7": 21,
  "cel25": 15,
  "swsh8": 11,
  "swsh9": 5,
  "swsh10": 4,
  "swsh10.5": 10,

  // mc
  "2022swsh": 1,

  // swsh
  "swsh11": 7,
  "swsh12": 5,
  "swsh12.5": 4,

  // sv
  "sv01": 7,
  "sv02": 7,

  // mc
  "2023sv": 1,

  // sv
  "sv03": 5,
  "sv03.5": 10,
  "sv04": 4,
  "sv04.5": 6,
  "sv05": 6,
  "sv06": 5,
  "sv06.5": 6,
  "sv07": 5,
  "sv08": 4,

  // mc
  "2024sv": 1,

  // sv
  "sv08.5": 6,
  "sv09": 3,
  "sv10": 4,
  "sv10.5b": 14,
  "sv10.5w": 10,

  // me
  "me01": 5,
  "me02": 6,
  "me02.5": 6,
  "me03": 4,
  "me04": 3,
  "me05": 4,
  "30th": 98,
  "me06": 5,
  "promovault": 15,
};
/* Pack prices target EV/price ~0.70-0.90 (see ECONOMY_AUDIT.md), so a good
   pull moves you up the ladder and the daily wheel is a boost, not the engine. */
const ERA_PACK_PRICE = {
  base: 75, gym: 100, neo: 60, lc: 95, ecard: 250, ex: 40, pop: 60,
  dp: 3, pl: 35, hgss: 40, col: 110, bw: 20, mc: 6, xy: 3, sm: 4,
  swsh: 4, sv: 6, tcgp: 2, me: 8, promo: 15,
};
function packPrice(set) {
  if (!set) return 0;
  const st = typeof PACK_STATS !== "undefined" && PACK_STATS[set.id];
  if (st && st.price > 0) return st.price; // retuned so every pack returns ~85% of its price on average
  if (PACK_PRICE_OVERRIDES[set.id] != null) return PACK_PRICE_OVERRIDES[set.id];
  let base = ERA_PACK_PRICE[set.serie] ?? 10;
  // gentle age curve inside an era: older printings cost a bit more
  const year = parseInt((set.release || "2025").slice(0, 4), 10);
  if (set.serie === "swsh") base = year <= 2020 ? 14 : year === 2021 ? 12 : year === 2022 ? 10 : 9;
  if (set.serie === "sv") base = year <= 2023 ? 6 : 5;
  if (set.serie === "sm") base = year <= 2017 ? 18 : year === 2018 ? 15 : 13;
  if (set.serie === "ex") base = year <= 2004 ? 70 : year === 2005 ? 62 : 55;
  return base;
}
/* MARKET value of an owned Adventure card (name kept from the sell-rate
   era): TCGplayer market, or the rarity floor when unpriced; kept TCG
   Pocket cards use their small digital value. The shop pays payoutOf()
   = 88% of this when you actually sell. */
function rawCardValue(c) { // ungraded market value
  const st = typeof findSet === "function" ? findSet(c.setId) : null;
  if ((st && st.serie === "tcgp") || /^(A\d|B\d)/.test(c.setId || "")) return pocketValue(c.rarity);
  return sellValue(c.price, c.rarity);
}
/* COLLECTOR/display value INCLUDING the grading multiplier for slabbed
   copies — Binder, Glass Case, showcase, Free Market. NOT the cash
   basis: leaderboard net worth and sell-to-system use RAW value only
   (rawCardValue), so grading never prints system cash or board score.
   The Worker mirrors this split (lbCardValue raw / marketCardValue
   graded, grade recomputed from uid+cardId). */
function cardSell(c) {
  const raw = rawCardValue(c);
  const g = typeof window !== "undefined" && window.PPOGrading && c && c.grade
    ? PPOGrading.cleanGrade(c.grade) : null;
  return g ? PPOGrading.gradedValue(raw, g.overall) : raw;
}
/* What the shop actually pays for this copy: 88% of RAW, slab or not. */
function sellPayout(c) { return payoutOf(rawCardValue(c)); }
function sellValue(price, rarity) {
  if (price != null && price > 0) return price;
  // No market listing in the data source: rarity-tier floor so a pull is never worth $0
  // (and EX/DP/XY-era cards without price data don't all sit at 10 cents).
  const t = tier(rarity);
  if (t >= 90) return 25;
  if (t >= 80) return 12;
  if (t >= 78) return 8;
  if (t >= 70) return 2.5;
  if (t >= 40) return 0.6;
  return 0.25;
}
/* Effective in-game value: market price, or the rarity floor when TCGdex
   has no listing — an unpriced promo is never worth $0. TCG Pocket cards
   are digital-only and stay priceless in free-play displays. */
function cardValue(price, rarity, serie) {
  // TCG Pocket cards kept from older saves get a small flat digital-card value so they never show blank.
  if (serie === "tcgp") return pocketValue(rarity);
  return sellValue(price, rarity);
}
function pocketValue(rarity) {
  const t = tier(rarity);
  return t >= 95 ? 1 : t >= 85 ? 0.5 : t >= 70 ? 0.25 : 0.1;
}
/* One valuation basis everywhere (shared/valuation.js, same code the
   Worker leaderboard runs): held cards at MARKET value for net worth /
   score; sell-all proceeds (88%) shown separately wherever both appear. */
function adventureCollectionValue() { // held cards at RAW market value (leaderboard basis)
  const values = adventure.cards.map(rawCardValue);
  return typeof window !== "undefined" && window.PPOValuation ? PPOValuation.heldMarketValue(values)
    : Math.round(values.reduce((a, v) => a + v, 0) * 100) / 100;
}
function adventureGradedCollectionValue() { // collector display value, slabs at premium
  const values = adventure.cards.map(cardSell);
  return typeof window !== "undefined" && window.PPOValuation ? PPOValuation.heldMarketValue(values)
    : Math.round(values.reduce((a, v) => a + v, 0) * 100) / 100;
}
function adventureSellAllValue() { // what Sell everything actually pays (88% of RAW, per-card rounding)
  const values = adventure.cards.map(rawCardValue);
  return typeof window !== "undefined" && window.PPOValuation ? PPOValuation.sellAllProceeds(values)
    : Math.round(values.reduce((a, v) => a + payoutOf(v), 0) * 100) / 100;
}
function adventureNetWorth() { // balance + held at RAW market — the leaderboard score basis (slab premium excluded)
  return typeof window !== "undefined" && window.PPOValuation ? PPOValuation.netWorth(adventure.balance, adventureCollectionValue())
    : Math.round((adventure.balance + adventureCollectionValue()) * 100) / 100;
}
function advRank() {
  if (typeof Game !== "undefined") return Game.titleLine();
  const nw = adventureNetWorth();
  if (nw >= 1000) return "Vintage whale";
  if (nw >= 500) return "High roller";
  if (nw >= 250) return "Serious collector";
  if (nw >= 100) return "Pack hunter";
  if (nw > 0) return "Getting started";
  return "Fresh start";
}

/* ---- daily wheel ---- */
const WHEEL_PRIZES = [ // value, weight (%)
  { value: 25, weight: 34, color: "#2b5cff" },
  { value: 35, weight: 20, color: "#7a4bff" },
  { value: 50, weight: 18, color: "#00a8a8" },
  { value: 75, weight: 12, color: "#37d67a" },
  { value: 100, weight: 7, color: "#e8b13c" },
  { value: 150, weight: 4, color: "#ff7a3c" },
  { value: 250, weight: 3, color: "#e3350d" },
  { value: 500, weight: 2, color: "#f5c518" },
];
function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function canSpinToday() { return adventure.lastSpin !== localDateKey(); }
function msUntilMidnight() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next - now;
}
function fmtCountdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${h}h ${String(m).padStart(2, "0")}m ${String(sec).padStart(2, "0")}s`;
}
let wheelRotation = 0;
let wheelSpinning = false;
let wheelExpanded = false; // tap the minimized strip to peek at the spent wheel
function wheelSegments() {
  // segment angle proportional to weight, with a visual floor so the jackpot is visible
  const total = WHEEL_PRIZES.reduce((a, p) => a + Math.max(p.weight, 2), 0);
  let start = 0;
  return WHEEL_PRIZES.map((p) => {
    const sweep = (Math.max(p.weight, 2) / total) * 360;
    const seg = { ...p, start, sweep, mid: start + sweep / 2 };
    start += sweep;
    return seg;
  });
}
function renderWheel() {
  const wheel = $("#wheel");
  if (!wheel) return;
  const segs = wheelSegments();
  const stops = segs.map((s) => `${s.color} ${s.start.toFixed(2)}deg ${(s.start + s.sweep - 0.8).toFixed(2)}deg, rgba(7,9,14,0.85) ${(s.start + s.sweep - 0.8).toFixed(2)}deg ${(s.start + s.sweep).toFixed(2)}deg`).join(", ");
  wheel.style.background = `conic-gradient(from 0deg, ${stops})`;
  wheel.style.transform = `rotate(${wheelRotation}deg)`;
  wheel.innerHTML = segs.map((s) => {
    const rad = ((s.mid - 90) * Math.PI) / 180;
    const r = s.sweep < 18 ? 35.5 : 34;
    const x = 50 + Math.cos(rad) * r, y = 50 + Math.sin(rad) * r;
    const size = s.sweep < 14 ? 10.5 : s.sweep < 20 ? 12 : s.value >= 250 ? 15 : 14;
    return `<span class="wheel-label" style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%;font-size:${size}px;transform:translate(-50%,-50%) rotate(${(s.mid - 90).toFixed(2)}deg)">$${s.value}</span>`;
  }).join("");
  const btn = $("#wheel-spin");
  const status = $("#wheel-status");
  // No spins left (daily used, no bonus): collapse to a slim strip so the
  // shop/stats get the space. A spin becoming available re-expands it.
  const panel = $("#wheel-panel");
  const strip = $("#wheel-strip");
  if (canSpinWheel() || wheelSpinning) wheelExpanded = false;
  const minimized = !wheelSpinning && !canSpinWheel() && !wheelExpanded;
  if (panel) panel.classList.toggle("minimized", minimized);
  if (strip) {
    strip.hidden = !minimized;
    strip.setAttribute("aria-expanded", String(!minimized && !canSpinWheel()));
    const cd = strip.querySelector("[data-countdown]");
    if (cd) cd.textContent = fmtCountdown(msUntilMidnight());
  }
  if (wheelSpinning) { btn.disabled = true; btn.textContent = "···"; return; }
  const bonus = bonusSpins();
  const bonusTxt = bonus ? `<span class="bonus-spins">${bonus} bonus spin${bonus === 1 ? "" : "s"}</span>` : "";
  if (canSpinToday()) {
    btn.disabled = false; btn.textContent = "SPIN";
    status.innerHTML = "Your free spin is ready. Prizes $25–$500." + (bonus ? " · " + bonusTxt + " banked" : "");
  } else if (bonus) {
    btn.disabled = false; btn.textContent = "SPIN";
    status.innerHTML = `${bonusTxt} · next free spin in <b data-countdown>${fmtCountdown(msUntilMidnight())}</b>`;
  } else {
    btn.disabled = true; btn.textContent = "DONE";
    status.innerHTML = `Next free spin in <b data-countdown>${fmtCountdown(msUntilMidnight())}</b>`;
  }
  $("#wheel-odds").innerHTML = WHEEL_PRIZES.map((p) =>
    `<div><b>${money0(p.value)}</b><span>${p.weight}% chance</span></div>`).join("");
}
function animateBalance(from, to) {
  const el = $("#adv-balance");
  if (!el) return;
  el.classList.remove("tick"); void el.offsetWidth; el.classList.add("tick");
  if (REDUCED_MOTION || from === to) { balanceAnimating = false; el.textContent = balanceLabel(); return; }
  balanceAnimating = true; // renderBalance()/renderAdventure() leave the wallet alone until this lands
  const t0 = performance.now(), dur = 900;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const eased = 1 - Math.pow(1 - k, 3);
    el.textContent = k < 1 ? money(from + (to - from) * eased) : balanceLabel(); // end on the live balance (bonuses may land mid-animation)
    if (k < 1) requestAnimationFrame(step);
    else balanceAnimating = false;
  };
  requestAnimationFrame(step);
}
/* ---------- bonus wheel spins ----------
   +1 bonus spin for every 5 trainer levels and +1 for every set badge earned.
   They stack, work after the daily spin is used, and live in the Adventure save. */
function bonusSpins() { return Math.max(0, Math.floor(adventure.bonusSpins || 0)); }
function grantBonusSpins(n, why) {
  adventure.bonusSpins = bonusSpins() + n;
  saveAdventure();
  toast(`🎡 +${n} bonus spin${n === 1 ? "" : "s"}${why ? " — " + why : ""}!`);
  renderWheel(); updateStatsChip();
}
function syncLevelBonusSpins() {
  if (typeof Game === "undefined" || !Game.levelInfo) return;
  const lvl = Game.levelInfo().lvl;
  const due = Math.floor(lvl / 5);
  const got = Math.floor(adventure.lvlSpinGrants || 0);
  if (due > got) { adventure.lvlSpinGrants = due; grantBonusSpins(due - got, `level ${due * 5}`); }
}
function canSpinWheel() { return canSpinToday() || bonusSpins() > 0; }
function spinWheel() {
  if (wheelSpinning || !canSpinWheel()) return;
  wheelSpinning = true;
  const spinBtn = $("#wheel-spin");
  if (spinBtn) { spinBtn.classList.add("pressed"); spinBtn.disabled = true; spinBtn.textContent = "···"; }
  if (!canSpinToday()) adventure.bonusSpins = bonusSpins() - 1; // daily spin first, then bonus spins
  else adventure.lastSpin = localDateKey();
  adventure.spins = (adventure.spins || 0) + 1;
  if (window.trackEvent) trackEvent("wheel_spin");
  if (window.Cloud && Cloud.maybeGuestSavePrompt) Cloud.maybeGuestSavePrompt("spin");
  saveAdventure(); updateStatsChip();
  const prize = weightedPick(WHEEL_PRIZES.map((p) => [p.weight, p]));
  const seg = wheelSegments().find((s) => s.value === prize.value);
  // land the segment mid under the top pointer, with a little jitter inside the segment
  const jitter = (Math.random() - 0.5) * Math.max(2, seg.sweep * 0.55);
  const targetMod = ((360 - seg.mid + jitter) % 360 + 360) % 360;
  const currentMod = ((wheelRotation % 360) + 360) % 360;
  const delta = ((targetMod - currentMod) + 360) % 360;
  const from = wheelRotation;
  const to = from + (REDUCED_MOTION ? 360 : 360 * 6) + delta;
  const wheel = $("#wheel");
  const status = $("#wheel-status");
  const btn = $("#wheel-spin");
  btn.disabled = true; btn.textContent = "···";
  status.textContent = "Spinning…";
  const dur = REDUCED_MOTION ? 500 : 5200;
  const t0 = performance.now();
  let lastSegIndex = -1;
  const frame = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const eased = 1 - Math.pow(1 - k, 4); // long smooth deceleration
    wheelRotation = from + (to - from) * eased;
    wheel.style.transform = `rotate(${wheelRotation}deg)`;
    const pointerAngle = ((360 - (wheelRotation % 360)) % 360 + 360) % 360;
    const segs = wheelSegments();
    const idx = segs.findIndex((s) => pointerAngle >= s.start && pointerAngle < s.start + s.sweep);
    if (idx !== lastSegIndex && k < 0.98) {
      lastSegIndex = idx;
      crinkle(0.12, 0.03); buzz(3);
    }
    if (k < 1) { requestAnimationFrame(frame); return; }
    wheelSpinning = false;
    const before = adventure.balance;
    adventure.balance += prize.value;
    saveAdventure(); updateStatsChip();
    renderAdventure(false);
    animateBalance(before, adventure.balance);
    status.innerHTML = `You won <b>${money0(prize.value)}</b> — balance ${money(adventure.balance)}.`;
    buzz(prize.value >= 250 ? [30, 60, 30, 60, 60] : [16, 40, 24]);
    crinkle(0.9, 0.22);
    if (prize.value >= 100) confetti();
    if (typeof Game !== "undefined") Game.onSpin(prize.value);
    toast(`Wheel prize: +${money0(prize.value)} Adventure dollars`);
    renderWheel();
    status.innerHTML = `You won <b>${money0(prize.value)}</b> — balance ${money(adventure.balance)}. Next spin in <b data-countdown>${fmtCountdown(msUntilMidnight())}</b>`;
  };
  requestAnimationFrame(frame);
}
let lastSeenDateKey = null;
setInterval(() => {
  if (typeof document === "undefined") return;
  const todayKey = localDateKey();
  if (lastSeenDateKey && lastSeenDateKey !== todayKey && SETS.length) {
    // Midnight rollover with the page open: unlock daily wheel + Promo Vault.
    if (packState && packState.phase === "sealed" && currentSet) showPack(currentSet);
    renderSelector();
    renderAdventure(false);
  }
  lastSeenDateKey = todayKey;
  document.querySelectorAll("[data-countdown]").forEach((el) => {
    el.textContent = fmtCountdown(msUntilMidnight());
  });
  if (canSpinToday()) {
    const dot = $("#spin-dot"); if (dot) dot.hidden = false;
    const btn = $("#wheel-spin");
    if (btn && btn.disabled && !wheelSpinning && $("#view-adventure").classList.contains("active")) renderWheel();
  }
}, 1000);

/* ---- adventure rendering ---- */
/* First-run hero (playtest finding 5): a brand-new player (no spins, no
   Adventure packs) used to land on the achievements wall with the wheel
   buried under it. The hero sits at the top of Adventure until the
   first Adventure pack is opened: step 1 spin, step 2 open a pack.
   Returning players (packsOpened > 0) never see it. Achievements are
   collapsed by default over the same window (game.js). */
function isFirstRunAdventure() { return !adventure.packsOpened; }
function renderFirstRun() {
  const el = document.getElementById("adv-first-run");
  if (!el) return;
  if (!isFirstRunAdventure() || kingTest()) {
    el.hidden = true; el.innerHTML = ""; delete el.dataset.state;
    return;
  }
  const cheapest = SETS.length ? Math.min(...SETS.map(packPrice)) : 3;
  const needSpin = !adventure.spins || (adventure.balance < cheapest && canSpinWheel());
  const state = needSpin ? "spin" : "pack";
  el.hidden = false;
  if (el.dataset.state === state && el.innerHTML) { // keep CTA focus; balance span is live-updated
    const b = el.querySelector("[data-balance-live]");
    if (b) b.textContent = balanceLabel();
    return;
  }
  el.dataset.state = state;
  el.innerHTML = `
    <div class="adv-first-run-text">
      <p class="adv-first-run-eyebrow">👋 Welcome, Trainer!</p>
      <h3>Spin the wheel <span aria-hidden="true">→</span> Open your first pack</h3>
      <p>${state === "spin"
        ? "Your free daily spin pays $25–$500 in Adventure dollars. That's your pack money — no real money, ever."
        : `You've got pack money. Cheapest packs start at ${money0(cheapest)} — pick one in the shop and rip it.`}</p>
      <p class="adv-first-run-balance">Balance <b data-balance-live>${balanceLabel()}</b></p>
    </div>
    <button type="button" class="btn adv-first-run-cta" id="adv-first-run-cta">${state === "spin" ? "🎡 Spin the wheel" : "🎴 Open your first pack"}</button>`;
  el.querySelector("#adv-first-run-cta").addEventListener("click", () => {
    if (state === "spin") { goToWheel(); return; }
    const shop = document.getElementById("adv-shop-panel");
    if (shop) {
      shop.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" });
      shop.classList.remove("spotlight"); void shop.offsetWidth; shop.classList.add("spotlight");
    }
  });
}
function renderAdventure(scrollWheel) {
  const bal = $("#adv-balance");
  if (!bal) return;
  if (!wheelSpinning && !balanceAnimating) bal.textContent = balanceLabel();
  $("#adv-networth").textContent = advNetworthText();
  renderFirstRun();
  $("#adv-rank").textContent = advRank();
  const stats = [
    [balanceLabel(), "BALANCE"],
    [adventure.packsOpened, "PACKS OPENED"],
    [money(adventure.totalSpent), "TOTAL SPENT"],
    [money(adventure.totalSold), "TOTAL SOLD"],
    [adventure.cards.length, "CARDS HELD"],
    [adventure.bestPull ? money(adventure.bestPull.price) : "—",
     "BEST PULL" + (adventure.bestPull ? " · " + adventure.bestPull.name.toUpperCase() : "")],
  ];
  $("#adv-stats").innerHTML = stats.map(([v, l]) =>
    `<div class="stat"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");
  const cheapest = SETS.length ? Math.min(...SETS.map(packPrice)) : 3;
  const broke = $("#adv-broke");
  broke.classList.remove("welcome");
  if (!kingTest() && adventure.balance < cheapest && adventure.cards.length === 0 && adventure.spins) {
    // (no spins + no packs: the first-run hero above is the welcome — no duplicate banner)
    broke.hidden = false;
    broke.innerHTML = canSpinToday()
      ? `You're broke — but today's free spin is waiting. Spin the wheel to get back in the game.`
      : `You're broke. Tomorrow's free wheel spin is your way back — next spin in <b data-countdown>${fmtCountdown(msUntilMidnight())}</b>.`;
  } else if (!kingTest() && adventure.balance < cheapest) {
    broke.hidden = false;
    broke.innerHTML = `Balance is under the cheapest pack (${money0(cheapest)}). Sell some cards below${canSpinToday() ? " or spin today's wheel" : ""} to keep ripping.`;
  } else broke.hidden = true;
  renderWheel();
  if (typeof Game !== "undefined") { Game.render(); if (Game.renderAchievementsTop) Game.renderAchievementsTop(); }
  renderShop();
  renderGradingEntry();
  renderAdventureCollection();
  updateStatsChip();
  void scrollWheel;
}
function shortRarity(r) {
  return ({ "Special illustration rare": "SIR", "Illustration rare": "IR", "Hyper rare": "Hyper", "Mega Hyper Rare": "Mega Hyper", "Ultra Rare": "Ultra", "Double rare": "Double", "ACE SPEC Rare": "ACE SPEC", "Rare Holo": "Holo", "Holo Rare": "Holo", "1st Edition pack": "1st Ed pack", "Secret Rare": "Secret" })[r] || r;
}
function renderShop() {
  const grid = $("#shop-grid");
  if (!grid || !SETS.length) return;
  const query = $("#shop-search").value, era = $("#shop-era").value;
  let sets = filteredSets(query, era);
  const filtered = !!(query.trim() || (era && era !== "all"));
  const note = $("#shop-note");
  if (note) {
    note.innerHTML = `${sets.length} of ${SETS.length} packs · on average a pack returns about 85% of its price, but the typical pack returns less — a few big hits carry the average` +
      (filtered ? ` · <button class="link-btn" id="clear-shop-filters">Clear filters</button>` : "");
    const clearBtn = $("#clear-shop-filters");
    if (clearBtn) clearBtn.addEventListener("click", () => clearFilters("#shop-search", "#shop-era", renderShop));
  }
  const sort = $("#shop-sort").value;
  sets = [...sets].sort((a, b) =>
    sort === "price-desc" ? packPrice(b) - packPrice(a)
    : sort === "newest" ? String(b.release).localeCompare(String(a.release))
    : sort === "oldest" ? String(a.release).localeCompare(String(b.release))
    : packPrice(a) - packPrice(b));
  grid.innerHTML = sets.length ? sets.map((s) => {
    const price = packPrice(s);
    const locked = !canAfford(price);
    const daily = s.id === "promovault";
    const bought = daily && promoVaultBoughtToday();
    return `
    <button class="pack-tile shop-card${locked || bought ? " locked" : ""}${bought ? " daily-locked" : ""}" data-shop-set="${esc(s.id)}" data-price="${price}" data-name="${esc(s.name)}" style="--tile-hue:${tileHue(s)}"
      aria-label="${esc(s.name)} pack, ${money0(price)}${daily ? ", limit 1 per day in Adventure" : ""}${locked ? `, need ${money(price - adventure.balance)} more` : bought ? ", bought today, back tomorrow" : ""}">
      ${tileInnerHTML(s, kingTest() ? "FREE · TEST ∞" : money0(price))}
    </button>`;
  }).join("") : `<div class="empty-state">No packs match that search.<br>
    <button class="btn secondary small" id="clear-shop-filters-empty">Show all ${SETS.length} packs</button></div>`;
  const clearEmpty = $("#clear-shop-filters-empty");
  if (clearEmpty) clearEmpty.addEventListener("click", () => clearFilters("#shop-search", "#shop-era", renderShop));
  grid.querySelectorAll("[data-shop-set]").forEach((el) =>
    el.addEventListener("click", () => {
      setPlayMode("adventure", false);
      selectSet(el.dataset.shopSet);
      renderSelector();
      switchView("rip", { keepMode: true });
    }));
}
function renderAdventureCollection() {
  const wrap = $("#adv-coll");
  if (!wrap) return;
  const cards = [...adventure.cards].sort((a, b) => (isLocked(b) - isLocked(a)) || cardSell(b) - cardSell(a));
  $("#adv-coll-sub").textContent = cards.length
    ? `${cards.length} cards · raw market ${money(adventureCollectionValue())}${adventureGradedCollectionValue() > adventureCollectionValue() ? ` · slab value ${money(adventureGradedCollectionValue())}` : ""} · sell-all proceeds ${money(adventureSellAllValue())} (88% of raw)`
    : "Sell at 88% of TCGplayer market. Unpriced cards get a rarity-based floor ($0.10–$15).";
  if (!cards.length) {
    wrap.innerHTML = `<div class="empty-state">No Adventure cards yet.<br>Spin the wheel, buy a pack, and your pulls land here — ready to sell.</div>`;
    return;
  }
  wrap.innerHTML = cards.map((c, i) => {
    const set = findSet(c.setId);
    return `<div class="adv-tile" style="animation-delay:${Math.min(i, 20) * 30}ms">
      <div class="thumb">${cardGrade(c) ? slabHTML(c, { mini: true }) : cardFrontHTML(c, "low")}${gradeBadgeHTML(c)}</div>
      <div class="pname">${esc(c.name)}${c.firstEdition ? `<span class="badge first">1ST ED</span>` : ""}</div>
      <div class="pmeta">${esc(set ? set.name : c.setId)} · #${esc(c.localId)}${c.finish === "holo" ? " · Holo" : c.finish === "reverse" ? " · Reverse" : ""}${!c.firstEdition && FIRST_ED_SETS.has(c.setId) ? " · Unlimited" : ""}</div>
      <div class="pprice">${money(cardSell(c))}${cardGrade(c) ? ` <span class="est">slabbed · raw ${money(rawCardValue(c))} · shop pays raw</span>` : c.price == null ? (cardSell(c) === pocketValue(c.rarity) && /^(A\d|B\d)/.test(c.setId || "") ? " (digital)" : " (est. floor)") : ""}</div>
      ${gradeBtnHTML(c)}
      <div class="adv-tile-actions">
        <button class="fav-btn${isLocked(c) ? " on" : ""}" data-fav="${esc(c.id)}" aria-pressed="${isLocked(c)}" aria-label="${isLocked(c) ? "Unlock" : "Lock"} ${esc(c.name)}" title="${isLocked(c) ? "Locked — tap to unlock" : "Lock as a favorite (never bulk-sold)"}">${isLocked(c) ? "♥" : "♡"}</button>
        ${isLocked(c) ? `<button class="sell-btn" disabled aria-label="${esc(c.name)} is locked">🔒 Locked</button>` : `<button class="sell-btn" data-sell="${esc(c.uid)}" aria-label="Sell ${esc(c.name)} to shop for ${money(sellPayout(c))} (88% of raw)">Sell · ${money(sellPayout(c))}</button>`}
      </div>
    </div>`;
  }).join("");
  wrap.querySelectorAll("[data-sell]").forEach((el) =>
    el.addEventListener("click", () => {
      const card = adventure.cards.find((c) => c.uid === el.dataset.sell);
      if (card && !isLocked(card)) sellAdventureCards([card], true);
    }));
  bindGradeButtons(wrap);
  wrap.querySelectorAll("[data-fav]").forEach((el) =>
    el.addEventListener("click", () => {
      const on = toggleFav(el.dataset.fav);
      toast(on ? "Locked ♥ — protected from bulk selling." : "Unlocked — this card can be sold again.");
      renderAdventureCollection();
    }));
}
/* One-time repricing of cards saved before the 2026-12-14 pricing fix: vintage
   Unlimited pulls had been picking up 1st Edition / other-print prices (a plain
   Jungle Pidgeot at $37.40), and holo-only promos' non-holo copies were inflated.
   Re-prices stored vintage + promo-era cards with the corrected rules. */
const REPRICE_SERIES = new Set(["base", "gym", "neo", "lc", "ecard", "ex", "pop", "mc", "dp", "pl", "hgss", "col"]);
async function repriceStoredCards() {
  const FLAG = "ppo-reprice-v5"; // v5: market-accurate pricing (no foil rarity ceiling, no vintage mid substitution)
  try { if (localStorage.getItem(FLAG)) return; } catch { return; }
  const serieOf = (setId) => { const st = SETS.find((x) => x.id === setId) || SETS.find((x) => (x.subs || []).includes(setId)); return st && st.serie; };
  const jobs = [];
  for (const c of adventure.cards) if (REPRICE_SERIES.has(serieOf(c.setId)) || c.price == null) jobs.push({ o: c, card: { id: c.id, setId: c.setId, rarity: c.rarity }, finish: c.finish || "normal", fe: !!c.firstEdition });
  for (const p of collection.pulls) if (REPRICE_SERIES.has(serieOf(p.setId)) || p.price == null) jobs.push({ o: p, card: { id: p.id || p.cardId, setId: p.setId, rarity: p.rarity }, finish: p.finish || "normal", fe: !!p.firstEdition });
  for (const [id, o] of Object.entries(collection.owned)) if (REPRICE_SERIES.has(serieOf(o.setId)) || o.price == null) jobs.push({ o, card: { id, setId: o.setId, rarity: o.rarity }, finish: "normal", fe: false, owned: true });
  let i = 0, changed = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < jobs.length) {
      const j = jobs[i++];
      if (!j.card.id) continue;
      // owned[] keeps the best finish seen; use holo for holo-rarity cards
      const finish = j.owned && /holo/i.test(j.o.rarity || "") ? "holo" : j.finish;
      const price = await fetchPrice(j.card, finish, j.fe);
      if (price != null && price !== j.o.price) { j.o.price = price; changed++; }
    }
  }));
  if (changed) {
    saveAdventure(); saveCollection(); updateStatsChip();
  }
  try { localStorage.setItem(FLAG, "1"); } catch { /* ignore */ }
}
/* Favorites are locked: a ♥ card (by card id) never goes in a bulk sale. */
function isLocked(c) { return !!(adventure.favs && c && adventure.favs[c.id]); }
function unlocked(list) { return list.filter((c) => !isLocked(c) && !isGrading(c)); }
function toggleFav(cardId) {
  adventure.favs = adventure.favs || {};
  if (adventure.favs[cardId]) delete adventure.favs[cardId]; else adventure.favs[cardId] = true;
  saveAdventure();
  return !!adventure.favs[cardId];
}
function sellAdventureCards(cards, single = false) {
  const scanning = cards.filter(isGrading).length;
  if (scanning) { cards = cards.filter((c) => !isGrading(c)); toast(`${scanning} card${scanning === 1 ? " is" : "s are"} at RipBooster Grading — reveal the grade before selling.`); }
  if (!single) {
    const keep = cards.filter(isLocked).length;
    cards = unlocked(cards);
    if (keep) toast(`Kept ${keep} locked ♥ card${keep === 1 ? "" : "s"} — unlock them to sell.`);
  }
  if (!cards.length) { if (!single) return 0; toast("Nothing to sell there."); return 0; }
  const uids = new Set(cards.map((c) => c.uid));
  const total = Math.round(cards.reduce((a, c) => a + sellPayout(c), 0) * 100) / 100; // 88% of raw, slabs included
  const before = adventure.balance;
  adventure.cards = adventure.cards.filter((c) => !uids.has(c.uid));
  adventure.balance += total;
  adventure.totalSold += total;
  saveAdventure();
  if (window.trackEvent) trackEvent("grading_submit");
  if (window.Cloud && Cloud.uploadSave) Cloud.uploadSave(true).catch(() => {}); // ordered queue: sale lands before any later sync
  if (typeof Game !== "undefined") Game.onSell(cards.length, total);
  renderAdventure(false);
  refreshCollectionViews();
  animateBalance(before, adventure.balance);
  if (playMode === "adventure" && currentSet) { updateBinderProgress(); renderSelector(); }
  crinkle(0.5, 0.12); buzz(14);
  toast(`Sold ${cards.length} card${cards.length === 1 ? "" : "s"} for ${money(total)}`);
  return total;
}

/* ---------------- showcase binder (top 32, shareable) ---------------- */
let showcasePage = 0;
let showcaseCards = [];
let showcaseShared = false;
function top32Cards() {
  const byId = new Map();
  for (const [id, o] of Object.entries(collection.owned)) {
    byId.set(id, { id, name: o.name, image: o.image, localId: o.localId,
                   rarity: o.rarity, setId: o.setId, price: o.price, source: "Free play" });
  }
  for (const c of adventure.cards) {
    const existing = byId.get(c.id);
    if (!existing || cardSell(c) > (existing.gradedValue != null ? existing.gradedValue : sellValue(existing.price, existing.rarity))) {
      byId.set(c.id, { id: c.id, name: c.name, image: c.image, localId: c.localId,
                       rarity: c.rarity, setId: c.setId, price: c.price, source: "Adventure",
                       grade: cardGrade(c) ? c.grade : null, uid: c.uid,
                       gradedValue: cardGrade(c) ? cardSell(c) : null });
    }
  }
  const ranked = [...byId.values()]
    .sort((a, b) => (b.gradedValue != null ? b.gradedValue : cardSell(b)) -
                    (a.gradedValue != null ? a.gradedValue : sellValue(a.price, a.rarity)));
  const f = fan();
  return f ? f.orderShowcase(ranked, cleanFavorites(), 32) : ranked.slice(0, 32);
}
/* Codec lives in shared/fan.js: [id, price] pairs, pinned favorites add a
   third element `1` — old links decode unchanged, old clients reading a new
   link ignore the flag and show the same favorites-first order. */
function encodeShowcase(cards) {
  const f = fan();
  if (f) return f.encodeShowcase(cards.map((c) =>
    c.gradedValue != null ? { ...c, price: c.gradedValue } : c));
  const payload = JSON.stringify(cards.map((c) => [c.id, c.price == null ? null : Math.round(c.price * 100) / 100]));
  return btoa(unescape(encodeURIComponent(payload)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decodeShowcase(code) {
  const f = fan();
  if (f) return f.decodeShowcase(code);
  try {
    const b64 = code.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(decodeURIComponent(escape(atob(b64))));
    if (!Array.isArray(payload)) return null;
    return payload.filter((e) => Array.isArray(e) && typeof e[0] === "string" && /^[\w.-]+$/.test(e[0]))
      .slice(0, 32)
      .map(([id, price]) => ({ id, price: typeof price === "number" ? price : null, favorite: false }));
  } catch { return null; }
}
function showcaseShareUrl() {
  const cards = showcaseShared ? showcaseCards : top32Cards();
  return `${location.origin}${location.pathname}#showcase=${encodeShowcase(cards)}`;
}
async function fetchCardDetail(id) {
  try {
    const res = await fetch(`${REST}/cards/${encodeURIComponent(id)}`);
    if (!res.ok) return null;
    const d = await res.json();
    return { id: d.id, name: d.name, image: IMAGE_OVERRIDES[d.id] || d.image || IMAGE_FALLBACKS[d.id] || null, localId: d.localId,
             rarity: d.rarity, setId: d.set && d.set.id };
  } catch { return null; }
}
function renderShowcasePage() {
  const pageEl = $("#showcase-page");
  const perPage = 8;
  const pages = 4;
  showcasePage = Math.max(0, Math.min(pages - 1, showcasePage));
  const slice = showcaseCards.slice(showcasePage * perPage, showcasePage * perPage + perPage);
  const slots = [];
  for (let i = 0; i < perPage; i++) {
    const c = slice[i];
    const rank = showcasePage * perPage + i + 1;
    if (!c) {
      slots.push(`<div class="showcase-slot empty"><div class="thumb">${rank}</div>
        <div class="pmeta">Empty slot</div></div>`);
      continue;
    }
    const set = findSet(c.setId);
    wishEntryOf(c, set, c.price);
    slots.push(`<div class="showcase-slot${c.favorite ? " pinned" : ""}" data-card-id="${esc(c.id)}">
      <div class="thumb"><span class="rank">#${rank}</span>${c.grade ? slabHTML(c, { mini: true }) : cardFrontHTML(c, "low")}${c.grade ? gradeBadgeHTML(c) : ""}${showcaseShared ? "" : pinBtnHTML(c.id, c.name || c.id)}</div>
      <div class="pname">${esc(c.name || c.id)}${c.favorite ? `<span class="badge pin-tag">📌 Favorite</span>` : ""}</div>
      <div class="pmeta">${esc(set ? set.name : (c.setId || ""))}${c.localId ? " · #" + esc(c.localId) : ""}${c.source ? " · " + esc(c.source) : ""}</div>
      ${c.gradedValue != null ? `<div class="pprice">${money(c.gradedValue)} <span class="est">slabbed · raw ${money(c.price)}</span></div>` : c.price != null ? `<div class="pprice">${money(c.price)}</div>` : (c.rarity ? `<div class="pprice">${money(cardValue(c.price, c.rarity))} est.</div>` : "")}
      ${buyLinksHTML({ ...c, name: c.name || c.id }, set, { firstEdition: c.firstEdition })}
    </div>`);
  }
  pageEl.style.setProperty("--page-dir", showcasePageDir + "px");
  pageEl.innerHTML = slots.join("");
  if (!showcaseShared) bindFanButtons(pageEl, () => renderShowcase());
  pageEl.style.animation = "none"; void pageEl.offsetWidth; pageEl.style.animation = "";
  $("#showcase-dots").innerHTML = Array.from({ length: pages }, (_, i) =>
    `<button data-page="${i}" class="${i === showcasePage ? "active" : ""}" aria-label="Binder page ${i + 1} of ${pages}"></button>`).join("");
  $("#showcase-dots").querySelectorAll("[data-page]").forEach((el) =>
    el.addEventListener("click", () => {
      showcasePageDir = Number(el.dataset.page) > showcasePage ? 18 : -18;
      showcasePage = Number(el.dataset.page);
      renderShowcasePage();
    }));
  $("#showcase-prev").disabled = showcasePage === 0;
  $("#showcase-next").disabled = showcasePage === pages - 1;
}
let showcasePageDir = 18;
function renderShowcase() {
  showcaseShared = false;
  showcaseCards = top32Cards();
  showcasePage = 0;
  const pinnedCount = showcaseCards.filter((c) => c.favorite).length;
  $("#showcase-title").textContent = "Showcase Binder";
  $("#showcase-sub").textContent = pinnedCount
    ? `📌 ${pinnedCount} pinned favorite${pinnedCount === 1 ? "" : "s"} up front, then your best cards by value. Pin more from the Binder or pack results.`
    : "Your 32 best cards across free play and Adventure. 📌 Pin favorites from the Binder to put them up front.";
  $("#showcase-banner").hidden = true;
  const total = showcaseCards.reduce((a, c) => a + (c.gradedValue != null ? c.gradedValue : cardValue(c.price, c.rarity)), 0);
  $("#showcase-total").innerHTML = showcaseCards.length
    ? `Top ${showcaseCards.length} · ${money(total)} <span>combined market value</span>`
    : `No cards yet`;
  $("#showcase-hint").textContent = showcaseCards.length < 32
    ? `Rip ${32 - showcaseCards.length} more unique card${32 - showcaseCards.length === 1 ? "" : "s"} to fill every slot. Share works with what you have.`
    : "Four pages of eight. Share the link — anyone who opens it sees this exact binder.";
  renderShowcasePage();
}
async function loadSharedShowcase(code) {
  const entries = decodeShowcase(code);
  showcaseShared = true;
  showcasePage = 0;
  switchView("showcase");
  $("#showcase-title").textContent = "Shared Showcase Binder";
  $("#showcase-sub").textContent = entries && entries.some((e) => e.favorite)
    ? "Someone's showcase — 📌 favorites up front, then best by value."
    : "Someone's 32 best cards.";
  const banner = $("#showcase-banner");
  banner.hidden = false;
  banner.innerHTML = `<span>You're viewing a shared binder — your own collection is untouched.</span>
    <button class="btn small" id="showcase-cta">Rip your own packs</button>`;
  $("#showcase-cta").addEventListener("click", () => {
    history.replaceState(null, "", location.pathname + location.search);
    showcaseShared = false;
    switchView("rip");
  });
  if (!entries || !entries.length) {
    showcaseCards = [];
    $("#showcase-total").textContent = "That share link looks broken.";
    $("#showcase-hint").textContent = "The binder code couldn't be read. Ask for a fresh link, or start your own showcase.";
    renderShowcasePage();
    return;
  }
  $("#showcase-total").textContent = "Loading shared binder…";
  $("#showcase-page").innerHTML = `${"<div class=\"skeleton\" style=\"aspect-ratio:.62\"></div>".repeat(8)}`;
  const detailed = await Promise.all(entries.map(async (e) => {
    const d = await fetchCardDetail(e.id);
    return d ? { ...d, price: e.price, favorite: !!e.favorite }
      : { id: e.id, name: e.id, price: e.price, setId: e.id.split("-")[0], favorite: !!e.favorite };
  }));
  showcaseCards = detailed;
  const total = detailed.reduce((a, c) => a + cardValue(c.price, c.rarity), 0);
  $("#showcase-total").innerHTML = `Top ${detailed.length} · ${money(total)} <span>combined market value</span>`;
  $("#showcase-hint").textContent = "Prices are from when this binder was shared.";
  renderShowcasePage();
}
async function shareShowcase() {
  const url = showcaseShareUrl();
  const title = "My Pokémon Showcase Binder";
  const text = "My 32 best Pokémon pulls — check the binder:";
  if (navigator.share) {
    try { await navigator.share({ title, text, url }); return; }
    catch (e) { if (e && e.name === "AbortError") return; }
  }
  await copyShowcaseLink(url);
}
async function copyShowcaseLink(url = showcaseShareUrl()) {
  try {
    await navigator.clipboard.writeText(url);
    toast("Showcase link copied — send it to anyone.");
  } catch {
    prompt("Copy your showcase link:", url);
  }
}
function checkSharedHash() {
  const m = location.hash.match(/#showcase=([A-Za-z0-9_-]+)/);
  if (m) { loadSharedShowcase(m[1]); return true; }
  return false;
}


/* ---------------- leaderboard (registered players, ranked by Adventure earnings) ----------------
   Earnings = net gain = cash on hand + MARKET value of Adventure cards held (a run starts at $0
   and nothing is handed out except through play), so spending on packs can never raise it and
   selling to the shop dips it by the 12% house cut. One basis everywhere: shared/valuation.js.
   The server computes it from each account's cloud save and applies plausibility caps
   (worker/index.js, documented in README). */
let lbState = { entries: [], me: null, signedIn: false, available: null, loading: false, total: 0 };
const LB_TOP = 25;
function lbEarningsLocal() { // local mirror of the server score: balance + held at market
  return Math.max(0, adventureNetWorth());
}
function lbSkeleton() {
  return `<div class="lb-rows">${'<div class="skeleton lb-skeleton"></div>'.repeat(6)}</div>`;
}
function renderLeaderboardMe() {
  const box = $("#lb-me");
  if (!box) return;
  const cloud = typeof Cloud !== "undefined" && Cloud.enabled;
  if (!cloud) {
    box.innerHTML = `<div class="lb-guest"><b>The leaderboard lives on the online version of the game.</b> Your Adventure earnings so far: ${money(lbEarningsLocal())}.</div>`;
    return;
  }
  if (!Cloud.user) {
    box.innerHTML = `<div class="lb-guest"><div><b>Register to appear on the leaderboard.</b> Only registered players are ranked. Your Adventure earnings so far: <b>${money(lbEarningsLocal())}</b> — they come with you when you sign up, plus a $500 signup bonus.</div>
      <div class="lb-guest-actions"><button class="btn small" type="button" data-lb-auth="register">Create account</button><button class="btn secondary small" type="button" data-lb-auth="login">Sign in</button></div></div>`;
    box.querySelectorAll("[data-lb-auth]").forEach((btn) => btn.addEventListener("click", () => Cloud.authForm(btn.dataset.lbAuth)));
    return;
  }
  const me = lbState.me;
  if (lbState.testAccount || kingTest()) {
    box.innerHTML = `<div class="lb-you-card"><span>You · <b>${esc(Cloud.user.username)}</b></span><span>Host test account — free packs until Dec 26, excluded from the leaderboard</span></div>`;
    return;
  }
  box.innerHTML = me
    ? `<div class="lb-you-card"><span>You · <b>${esc(Cloud.user.username)}</b></span><span>${me.rank ? `Rank <b>#${me.rank}</b> of ${lbState.total}` : "Not ranked yet"}</span><span>Earnings <b>${money(me.earnings)}</b></span></div>`
    : `<div class="lb-you-card"><span>You · <b>${esc(Cloud.user.username)}</b></span><span>Earnings <b>${money(lbEarningsLocal())}</b></span></div>`;
}
function renderLeaderboardList() {
  const list = $("#lb-list");
  if (!list) return;
  if (lbState.loading && !lbState.entries.length) { list.innerHTML = lbSkeleton(); return; }
  if (lbState.available === false) {
    list.innerHTML = `<div class="empty-state">The leaderboard isn't available right now — check back soon.</div>`;
    return;
  }
  if (!lbState.entries.length) {
    list.innerHTML = `<div class="empty-state">No ranked players yet — the top spot is wide open.</div>`;
    return;
  }
  const meName = typeof Cloud !== "undefined" && Cloud.user ? Cloud.user.username.toLowerCase() : null;
  const row = (e, i) => {
    const isYou = !!meName && e.username.toLowerCase() === meName;
    return `<div class="lb-row${e.rank <= 3 ? " medal-" + e.rank : ""}${isYou ? " you" : ""}" style="animation-delay:${Math.min(i, 20) * 35}ms">
      <span class="lb-rank">${e.rank}</span>
      <span class="lb-who"><b>${e.badge ? badgeHTML(e.badge, "mini") : ""}${esc(e.username)}${isYou ? ' <em class="lb-you-tag">you</em>' : ""}</b></span>
      <span class="lb-score">${money(e.earnings)}</span>
    </div>`;
  };
  let html = `<div class="lb-head"><span>#</span><span>Player</span><span>Earnings</span></div><div class="lb-rows">` + lbState.entries.map(row).join("") + `</div>`;
  const me = lbState.me;
  if (me && me.rank && me.rank > lbState.entries.length) {
    html += `<div class="lb-gap" aria-hidden="true">···</div><div class="lb-rows">` + row({ ...me, username: Cloud.user.username }, 0) + `</div>`;
  }
  list.innerHTML = html;
}
/* ---------------- ♛ Top Slabs (public graded-card showcase) ----------------
   Derived server-side from saves (worker/slabs.js): graded Adventure
   copies ranked by slabbed value, grades recomputed. Fetched with the
   leaderboard — same cadence, no extra polling loop — and isolated so
   a slabs hiccup never takes the board down with it. */
let tsState = { entries: [], available: null, loading: false };
function renderTopSlabs() {
  const box = $("#top-slabs");
  if (!box) return;
  if (tsState.loading && !tsState.entries.length) {
    box.innerHTML = `<div class="ts-grid">${'<div class="skeleton ts-skeleton"></div>'.repeat(4)}</div>`;
    return;
  }
  if (tsState.available === false) {
    box.innerHTML = `<div class="empty-state">Top Slabs isn't available right now — check back soon.</div>`;
    return;
  }
  if (!tsState.entries.length) {
    box.innerHTML = `<div class="empty-state">♛ No slabs yet — be the first. Grade a card from the Adventure tab ($50, or the free Day 2 voucher) and chase the top spot.</div>`;
    return;
  }
  const meName = typeof Cloud !== "undefined" && Cloud.user ? Cloud.user.username.toLowerCase() : null;
  box.innerHTML = `<div class="ts-grid">` + tsState.entries.map((e, i) => {
    const c = { ...e.card, grade: e.grade };
    const isYou = !!meName && e.username.toLowerCase() === meName;
    return `<button type="button" class="ts-tile${e.grade.pristine ? " pristine" : ""}${isYou ? " you" : ""}" data-top-slab="${i}"
      aria-label="#${e.rank} ${esc(e.card.name)} PSA-style simulated grade ${fmtGrade(e.grade.overall)}${e.grade.pristine ? " pristine" : ""}, ${money(e.slabbedValue)} slabbed, owned by ${esc(e.username)} — view report">
      <span class="ts-rank">#${e.rank}</span>
      ${slabHTML(c, { mini: true })}
      <span class="ts-val">${money(e.slabbedValue)} <small>slabbed</small></span>
      <span class="ts-owner">${e.host ? "👑 " : ""}${esc(e.username)}${e.host ? ' <em class="ts-host-tag">host</em>' : ""}${isYou ? ' <em class="lb-you-tag">you</em>' : ""}</span>
    </button>`;
  }).join("") + `</div>`;
  box.querySelectorAll("[data-top-slab]").forEach((el) =>
    el.addEventListener("click", () => openTopSlabReport(tsState.entries[Number(el.dataset.topSlab)])));
}
/* Tap a slab -> the same simulated report the owner sees (subgrades +
   TAG notes come from the server payload; no uid is exposed). */
function openTopSlabReport(e) {
  if (!e || !e.card || !e.grade) return;
  const G = grading();
  const c = { ...e.card, grade: e.grade };
  const g = cardGrade(c);
  if (!G || !g) return;
  closeGradingModal();
  const rows = G.SUBGRADE_KEYS.map((k) =>
    `<div class="gr-row"><span>${k.toUpperCase()} <small>${Math.round(G.SUBGRADE_WEIGHTS[k] * 100)}%</small></span>
     <b>${fmtGrade(g.sub[k])}</b><p>${esc((e.notes && e.notes[k]) || "")}</p></div>`).join("");
  const m = document.createElement("div");
  m.id = "grading-modal"; m.className = "lc-modal";
  m.innerHTML = `<div class="lc-card grading-card" role="dialog" aria-modal="true" aria-label="Top PSA-style simulated grades report">
    <button type="button" class="lc-close" aria-label="Close">✕</button>
    <div class="slab-wrap">${slabHTML(c)}</div>
    <div class="grade-report">
      <h4>♛ #${e.rank} PSA-style simulated grade — ${fmtGrade(g.overall)} ${esc(g.label)}</h4>
      ${rows}
      <p class="gr-value">Owned by <b>${e.host ? "👑 " : ""}${esc(e.username)}</b>${e.host ? " (host)" : ""} · raw ${money(e.rawValue)} → slabbed <b>${money(e.slabbedValue)}</b> (${G.gradeMultiplier(g.overall)}× collector value) · simulated grade; no certification number</p>
    </div>
    <button type="button" class="btn" data-gr-close>Done</button></div>`;
  document.body.appendChild(m);
  m.addEventListener("click", (ev) => {
    if (ev.target === m || ev.target.classList.contains("lc-close") || ev.target.hasAttribute("data-gr-close")) closeGradingModal();
  });
}
async function fetchTopSlabs() {
  const cloud = typeof Cloud !== "undefined" && Cloud.enabled;
  if (!cloud) { tsState.available = false; renderTopSlabs(); return; }
  tsState.loading = true; renderTopSlabs();
  try {
    const res = await fetch(`/api/top-slabs?top=24`, { credentials: "same-origin", headers: { Accept: "application/json" } });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error("top-slabs");
    tsState.available = true;
    tsState.entries = Array.isArray(data.entries) ? data.entries : [];
  } catch {
    tsState.available = false;
    tsState.entries = [];
  }
  tsState.loading = false;
  renderTopSlabs();
}
async function fetchLeaderboard() {
  const cloud = typeof Cloud !== "undefined" && Cloud.enabled;
  if (!cloud) { lbState.available = false; renderLeaderboardMe(); renderLeaderboardList(); fetchTopSlabs(); return; }
  lbState.loading = true;
  renderLeaderboardMe(); renderLeaderboardList();
  try {
    if (Cloud.user) { try { await Cloud.uploadSave(); } catch { /* rank from the last save */ } }
    const [res] = await Promise.all([
      fetch(`/api/leaderboard?top=${LB_TOP}`, { credentials: "same-origin", headers: { Accept: "application/json" } }),
      fetchTopSlabs(), // same cadence as the board; failure stays isolated inside
    ]);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error("leaderboard");
    lbState.available = true;
    lbState.entries = Array.isArray(data.entries) ? data.entries : [];
    lbState.me = data.me || null;
    lbState.testAccount = !!data.testAccount;
    lbState.signedIn = !!data.signedIn;
    lbState.total = data.total || lbState.entries.length;
  } catch {
    lbState.available = false;
    lbState.entries = [];
    lbState.me = null;
  }
  lbState.loading = false;
  renderLeaderboardMe(); renderLeaderboardList();
}
function renderLeaderboard() { fetchLeaderboard(); }

/* ---------------- views & init ---------------- */
/* Jump straight to the daily wheel: scroll it into view, flash it, and focus SPIN. */
function goToWheel() {
  switchView("adventure");
  requestAnimationFrame(() => {
    const panel = document.querySelector(".wheel-panel");
    if (!panel) return;
    if (panel.classList.contains("minimized")) { wheelExpanded = true; renderWheel(); }
    panel.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "center" });
    panel.classList.remove("spotlight"); void panel.offsetWidth; panel.classList.add("spotlight");
    const spin = $("#wheel-spin"); if (spin && !spin.disabled) setTimeout(() => spin.focus({ preventScroll: true }), 400);
  });
}
/* A paid Adventure pack mid-reveal keeps its mode; everything else that
   lands on the Rip tab is free play. Adventure ripping is entered only
   explicitly (shop card, Adventure segmented control) via
   { keepMode: true } — tapping the Rip tab can never surface prices, the
   wheel, Lucky Charms or a balance gate. */
function paidPackInFlight() {
  return !!(packState && packState.paid && ["ripping", "reveal", "summary"].includes(packState.phase));
}
function switchView(name, opts = {}) {
  document.body.dataset.view = name;
  if (name !== "rip") flushOpeningRefresh();
  if (window.trackEvent) trackEvent("pageview", { view: name }); if (typeof closeSheets === "function") closeSheets();
  if (name === "rip" && !opts.keepMode && playMode !== "free" && !paidPackInFlight()) setPlayMode("free", false);
  document.querySelectorAll(".tab").forEach((t) => {
    const on = t.dataset.view === name;
    t.classList.toggle("active", on);
    t.setAttribute("aria-selected", on ? "true" : "false");
    t.tabIndex = on ? 0 : -1; // roving tabindex: one tab stop for the tablist
  });
  // Phone bottom bar hides some tabs; if the active view's tab is hidden
  // (opened via More), keep the tablist reachable via the first visible tab.
  const activeTab = document.querySelector(".tab.active");
  if (activeTab && activeTab.offsetParent === null) {
    const firstVisible = [...document.querySelectorAll(".tab")].find((t) => t.offsetParent !== null);
    if (firstVisible) firstVisible.tabIndex = 0;
  }
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
  if (name === "boosters") renderBoosters();
  if (name === "battle" && typeof renderBattle === "function") renderBattle();
  if (name === "market" && typeof fmEnterMarket === "function") fmEnterMarket();
  if (name === "arcade" && typeof renderArcade === "function") renderArcade();
  if (name === "binder") renderBinder();
  if (name === "adventure") {
    // arriving at the shop starts fresh — an old search from last time hid most packs
    const wasActive = document.getElementById("view-adventure").dataset.seen === "1" && document.getElementById("view-adventure").classList.contains("was-active");
    if (!wasActive) { const ss = $("#shop-search"); if (ss) ss.value = ""; }
    renderAdventure(true);
  }
  document.querySelectorAll(".view").forEach((v) => { v.classList.toggle("was-active", v.id === "view-" + name); v.dataset.seen = "1"; });
  if (name === "showcase" && !showcaseShared) renderShowcase();
  if (name === "leaderboard") renderLeaderboard();
  if (name === "stats" && window.PPOAnalytics) PPOAnalytics.renderStats();
  if (name === "rip" && packState && packState.phase === "sealed" && currentSet) {
    // Re-render so a new calendar day unlocks Promo Vault without a reload.
    showPack(currentSet);
    renderSelectorStates();
  }
  window.scrollTo({ top: 0, behavior: REDUCED_MOTION ? "auto" : "smooth" });
}
function applyPlayModeUI() {
  const mode = playMode;
  $("#mode-free").classList.toggle("active", mode === "free");
  $("#mode-adv").classList.toggle("active", mode === "adventure");
  $("#mode-free").setAttribute("aria-pressed", mode === "free" ? "true" : "false");
  $("#mode-adv").setAttribute("aria-pressed", mode === "adventure" ? "true" : "false");
  const pill = $("#stage-mode-pill");
  if (pill) { pill.textContent = mode === "adventure" ? "ADVENTURE · PAID" : "FREE PLAY"; pill.className = "stage-mode-pill " + (mode === "adventure" ? "adv" : "free"); }
  $("#mode-note").innerHTML = mode === "adventure"
    ? `<b class="mode-pill adv">ADVENTURE</b> Packs are paid from your balance — <b id="mode-bal">${balanceLabel()}</b>. Sell hits to climb. Wheel, shop &amp; collection live on the Adventure tab.`
    : `<b class="mode-pill free">FREE PLAY</b> Unlimited rips, every set — no balance, pulls go to your binder.`;
  updateStatsChip();
}
function setPlayMode(mode, goRip = true) {
  playMode = mode;
  applyPlayModeUI();
  saveUI();
  if (currentSet) { updateBinderProgress(); showPack(currentSet); }
  renderSelector();
  if (goRip) switchView("rip", { keepMode: true });
}
function fillEraSelect(sel) {
  sel.innerHTML = `<option value="all">All eras</option>` +
    ERAS.map(([id, name]) => `<option value="${id}">${name}</option>`).join("");
}
/* Keyboard play: Space / Enter / → flips and advances cards (or rips a sealed pack). */
function onGlobalKey(e) {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && t !== document.body && /^(INPUT|SELECT|TEXTAREA|BUTTON|A)$/.test(t.tagName)) return;
  if (document.querySelector("#game-modal:not([hidden])")) return;
  if (!$("#view-rip").classList.contains("active") || !packState) return;
  if (![" ", "Enter", "ArrowRight"].includes(e.key)) return;
  if (t && t.id === "flip-card" && e.key !== "ArrowRight") return; // element handler already covers it
  if (packState.phase === "reveal") { const f = $("#flip-card"); if (f) { e.preventDefault(); f.click(); } }
  else if (packState.phase === "sealed" && e.key !== "ArrowRight") { const b = $("#rip-btn"); if (b && !b.disabled) { e.preventDefault(); b.click(); } }
}
/* Tablist keyboard nav (WAI-ARIA tabs pattern, automatic activation):
   Left/Right move between visible tabs, Home/End jump to the ends.
   Hidden tabs (phone bottom bar shows five of nine) are skipped. */
function onTabListKey(e) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const tabs = [...document.querySelectorAll(".tab")].filter((t) => t.offsetParent !== null);
  const i = tabs.indexOf(document.activeElement);
  if (i < 0 || !tabs.length) return;
  e.preventDefault();
  const next = e.key === "Home" ? tabs[0]
    : e.key === "End" ? tabs[tabs.length - 1]
    : tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
  switchView(next.dataset.view);
  next.focus();
}
async function init() {
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => switchView(t.dataset.view)));
  const tablist = document.querySelector(".tabs");
  if (tablist) tablist.addEventListener("keydown", onTabListKey);
  fillEraSelect($("#era-filter")); fillEraSelect($("#boosters-era"));
  $("#set-search").addEventListener("input", renderSelector);
  $("#era-filter").addEventListener("change", renderSelector);
  document.querySelectorAll("[data-jump]").forEach((btn) => btn.addEventListener("click", () => {
    const jump = btn.dataset.jump;
    /* Active state is synced from the era filter inside renderSelector. */
    if (jump === "newest") {
      $("#set-search").value = ""; $("#era-filter").value = "all";
      renderSelector();
      const newest = SETS[SETS.length - 1];
      if (newest) selectSet(newest.id);
      const scroller = $("#booster-scroll");
      if (scroller) scroller.scrollLeft = scroller.scrollWidth;
      return;
    }
    $("#era-filter").value = jump;
    renderSelector();
    const scroller = $("#booster-scroll");
    if (scroller) scroller.scrollLeft = 0;
  }));
  $("#boosters-search").addEventListener("input", renderBoosters);
  $("#boosters-era").addEventListener("change", renderBoosters);
  $("#binder-filter").addEventListener("change", renderBinder);
  initBinderPager();
  seedPulled(); renderBadgeShelf();
  gradingTick(); setInterval(gradingTick, 5000);
  setTimeout(() => syncLoginCalendar().catch(() => {}), 1200);
  setInterval(() => { updateLoginDot(); }, 60000);
  for (const id of ["#binder-source", "#binder-sort"]) { const el = $(id); if (el) el.addEventListener("change", renderBinder); }
  $("#binder-set").addEventListener("change", renderBinder);
  const changePackBtn = $("#change-pack");
  if (changePackBtn) changePackBtn.addEventListener("click", () => openPackSheet("selector"));
  initMysticChrome();
  $("#mode-free").addEventListener("click", () => setPlayMode("free"));
  $("#mode-adv").addEventListener("click", () => setPlayMode("adventure"));
  const spinBtn = $("#wheel-spin");
  // pointerdown fires on first tap even if a click gets swallowed by the
  // view-transition animation; spinWheel's own guard prevents double spins.
  spinBtn.addEventListener("pointerdown", (e) => { e.preventDefault(); spinWheel(); });
  spinBtn.addEventListener("click", spinWheel);
  $("#adv-go-rip").addEventListener("click", () => switchView("battle"));
  const advMarket = $("#adv-go-market"); if (advMarket) advMarket.addEventListener("click", () => switchView("market"));
  $("#adv-go-leaderboard").addEventListener("click", () => switchView("leaderboard"));
  const howTo = $("#how-to");
  if (howTo) {
    try { howTo.open = localStorage.getItem("ppo-howto-v1") === "open"; } catch { /* closed */ }
    howTo.addEventListener("toggle", () => { try { localStorage.setItem("ppo-howto-v1", howTo.open ? "open" : "closed"); } catch { /* ignore */ } });
  }
  const wb = $("#rip-wheel-banner");
  if (wb) wb.addEventListener("click", goToWheel);
  const wheelStrip = $("#wheel-strip");
  if (wheelStrip) wheelStrip.addEventListener("click", () => { wheelExpanded = true; renderWheel(); });
  $("#wheel-odds-btn").addEventListener("click", () => {
    const o = $("#wheel-odds");
    o.hidden = !o.hidden;
  });
  fillEraSelect($("#shop-era"));
  if (typeof initBattle === "function") initBattle();
  $("#shop-search").addEventListener("input", renderShop);
  $("#shop-era").addEventListener("change", renderShop);
  $("#shop-sort").addEventListener("change", renderShop);
  $("#sell-dupes").addEventListener("click", async () => {
    const seen = new Set(); const dupes = [];
    for (const c of [...adventure.cards].sort((a, b) => cardSell(b) - cardSell(a))) { // keep the best copy (slab wins)
      if (seen.has(c.id) && !isLocked(c)) dupes.push(c); else seen.add(c.id);
    }
    if (!dupes.length) { toast("No duplicates to sell."); return; }
    const dv = dupes.reduce((a, c) => a + sellPayout(c), 0);
    if (!(await appConfirm(`Sell ${dupes.length} duplicate card${dupes.length === 1 ? "" : "s"} for ${money(dv)}? You keep one copy of each.`))) return;
    sellAdventureCards(dupes);
  });
  $("#sell-bulk").addEventListener("click", async () => {
    const bulk = unlocked(adventure.cards).filter((c) => rawCardValue(c) < 5);
    if (!bulk.length) { toast("No bulk under $5 right now."); return; }
    const bv = bulk.reduce((a, c) => a + sellPayout(c), 0);
    if (!(await appConfirm(`Sell ${bulk.length} bulk card${bulk.length === 1 ? "" : "s"} (under $5 each) for ${money(bv)}?`))) return;
    sellAdventureCards(bulk);
  });
  $("#sell-all").addEventListener("click", async () => {
    const all = unlocked(adventure.cards);
    if (!all.length) { toast(adventure.cards.length ? "Everything left is locked ♥." : "Nothing to sell."); return; }
    const locked = adventure.cards.length - all.length;
    if (!(await appConfirm(`Sell ${all.length} Adventure card${all.length === 1 ? "" : "s"} for ${money(all.reduce((a, c) => a + sellPayout(c), 0))}?${locked ? ` Your ${locked} locked ♥ card${locked === 1 ? " stays" : "s stay"}.` : ""}`))) return;
    sellAdventureCards(all);
  });
  $("#showcase-share").addEventListener("click", shareShowcase);
  $("#showcase-copy").addEventListener("click", () => copyShowcaseLink());
  $("#showcase-prev").addEventListener("click", () => { showcasePageDir = -18; showcasePage--; renderShowcasePage(); });
  $("#showcase-next").addEventListener("click", () => { showcasePageDir = 18; showcasePage++; renderShowcasePage(); });
  setSound(soundOn);
  const snd = $("#sound-toggle"); if (snd) snd.addEventListener("click", () => { setSound(!soundOn); if (soundOn) crinkle(0.5, 0.1); });
  document.addEventListener("keydown", onGlobalKey);
  window.addEventListener("hashchange", () => { if (!checkSharedHash() && showcaseShared) { showcaseShared = false; renderShowcase(); } });
  $("#reset-set").addEventListener("click", async () => {
    const setId = $("#binder-set").value;
    const set = SETS.find((s) => s.id === setId);
    if (!set || !(await appConfirm(`Reset your ${set.name} binder? This removes its pulls from this browser.`))) return;
    for (const [id, o] of Object.entries(collection.owned)) if (o.setId === setId) delete collection.owned[id];
    collection.pulls = collection.pulls.filter((p) => p.setId !== setId);
    collection.totalPacks -= collection.packsBySet[setId] || 0;
    delete collection.packsBySet[setId];
    if (pendingPack && pendingPack.setId === setId && pendingPack.mode === "free") clearPendingPack();
    saveCollection(); updateStatsChip(); updateBinderProgress(); renderBinder(); renderSelectorStates();
    toast(`${set.name} binder reset.`);
  });
  $("#reset-all").addEventListener("click", async () => {
    if (!(await appConfirm("Reset your whole collection? Every pack and pull in this browser will be cleared."))) return;
    collection = { owned: {}, packsBySet: {}, totalPacks: 0, pulls: [], countedPacks: [] };
    if (pendingPack && pendingPack.mode === "free") clearPendingPack();
    saveCollection(); updateStatsChip(); updateBinderProgress(); renderBinder(); renderSelectorStates();
    toast("Collection reset. Fresh binder, fresh luck.");
  });
  updateStatsChip();
  $("#pack-area").innerHTML = `<div class="stage-msg" style="width:min(320px,80vw)"><div class="skeleton" style="aspect-ratio:.62"></div><p>Loading 167 boosters…</p></div>`;
  try {
    const [res, fbRes, psRes] = await Promise.all([
      fetch("data/sets.json?v=20261214-fix12"),
      fetch("data/image-fallbacks.json?v=20261214-fix12").catch(() => null),
      fetch("data/pack-stats.json?v=20261223-pricing").catch(() => null),
    ]);
    if (psRes && psRes.ok) { try { PACK_STATS = await psRes.json(); } catch { PACK_STATS = {}; } }
    if (!res.ok) throw new Error("sets.json " + res.status);
    ALL_SETS = await res.json();
    // Pokémon TCG Pocket is digital-only (no real market), so it leaves the shop, Adventure and pack pools.
    // DIGITAL_SETS stays available so Pocket cards already in a save still show in the Binder.
    DIGITAL_SETS = ALL_SETS.filter((s) => s.serie === "tcgp");
    SETS = ALL_SETS.filter((s) => s.serie !== "tcgp");
    if (fbRes && fbRes.ok) { try { IMAGE_FALLBACKS = await fbRes.json(); } catch { IMAGE_FALLBACKS = {}; } }
  } catch (err) {
    $("#pack-area").innerHTML = `<div class="stage-msg">Couldn't load the booster catalog.<br><button class="btn" id="catalog-reload">Reload</button></div>`;
    const reloadBtn = $("#catalog-reload");
    if (reloadBtn) reloadBtn.addEventListener("click", () => location.reload());
    console.error(err);
    return;
  }
  $("#brand-sub").textContent = `${SETS.length} boosters · Base Set → Mega Evolution`;
  const ownedPocket = DIGITAL_SETS.filter((s) => Object.values(collection.owned).some((o) => o.setId === s.id) || adventure.cards.some((c) => c.setId === s.id));
  $("#binder-set").innerHTML = SETS.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${esc((s.release || "").slice(0, 4))})</option>`).join("") +
    ownedPocket.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (TCG Pocket · digital)</option>`).join("");
  // Safari can restore stale form values on reload — a leftover era filter
  // silently narrowed the selector to Base-era packs only. Always start
  // unfiltered; filters are a deliberate in-session choice.
  for (const sel of ["#set-search", "#shop-search", "#boosters-search"]) $(sel).value = "";
  for (const sel of ["#era-filter", "#shop-era", "#boosters-era"]) $(sel).value = "all";
  $("#shop-sort").value = "price-asc";
  const savedUI = loadJSON(LS_UI, null);
  playMode = "free"; // always land in free play; Adventure is entered explicitly
  applyPlayModeUI();
  renderSelector();
  renderBoosters();
  renderAdventure(false);
  const resumed = await resumePendingPack();
  if (!resumed) {
    /* SEO landing pages deep-link /#set=<id> to preselect that booster. */
    const hashSet = (location.hash.match(/[#&]set=([A-Za-z0-9._-]+)/) || [])[1];
    const lastSet = hashSet && SETS.some((s) => s.id === hashSet) ? hashSet
      : savedUI && SETS.some((s) => s.id === savedUI.setId) ? savedUI.setId : "base1";
    await selectSet(lastSet);
    renderSelector();
  }
  checkSharedHash();
  if (typeof battleBoot === "function") battleBoot();
  setTimeout(repriceStoredCards, 2500); // one-time fix for saves priced before the 1st Edition / Unlimited split
  if (new URLSearchParams(location.search).has("test")) {
    window.__ppoTest = {
      Game: typeof Game !== "undefined" ? Game : null, rarityLevel, chime, setSound,
      get adventure() { return adventure; },
      get collection() { return collection; },
      resetSpin() { adventure.lastSpin = null; saveAdventure(); renderAdventure(false); },
      setBalance(n) { adventure.balance = n; saveAdventure(); renderAdventure(false); updateStatsChip(); },
      spinWheel, packPrice, sellValue, cardValue, top32Cards, encodeShowcase, decodeShowcase, showcaseShareUrl,
      sellAdventureCards, setPlayMode, switchView, renderLeaderboard,
      renderBalance, updateAffordability, renderFirstRun, isFirstRunAdventure,
      adventureNetWorth, adventureCollectionValue, adventureSellAllValue, lbEarningsLocal,
      get pendingPack() { return pendingPack; },
      get packState() { return packState; },
      selectSet, startRip, showReveal, showSummary, resumePendingPack, revealAll, openZoom, toggleFav, isLocked, priceFromVariants, repriceStoredCards, get PACK_STATS() { return PACK_STATS; },
      toggleWishlistCard, togglePinnedCard, annotatePackPulls, celebratePull, renderWishlist,
      get wishlist() { return cleanWishlist(); }, get showcaseFavorites() { return cleanFavorites(); },
      promoVaultBoughtToday, localDateKey,
      drawPack, fetchCardsForSet, renderSelector, renderShop, renderBinder, cardFrontHTML, imgUrl, resolveImage, placeholderHTML,
      get IMAGE_FALLBACKS() { return IMAGE_FALLBACKS; },
      get SETS() { return SETS; },
      get currentSet() { return currentSet; },
    };
  }
}
if (typeof document !== "undefined" && document.querySelector("#pack-area")) {
  document.addEventListener("DOMContentLoaded", () => { init(); try { initMonetize(); } catch (e) { console.error(e); } });
}
/* Exported for local logic tests under Node; unused in the browser. */
if (typeof module !== "undefined" && module.exports) {
  module.exports = { tier, bucket, packSize, drawPack, weightedPick, sample,
    packPrice, WHEEL_PRIZES, wheelSegments, sellValue, encodeShowcase, decodeShowcase,
    VAULT_VALUES, VAULT_ANCIENT_MEW_ODDS };
}

/* ---------------- in-game PSA-style simulated grading ----------------
   $50 fee (or a free voucher from login-calendar Day 2), 15-second scan
   with magnifier + laser, TAG-style subgrade report, glass case in the
   Binder. Hidden condition is deterministic per copy (shared/grading.js
   seeded by uid+cardId) — same copy always grades the same, slabbed
   copies can't regrade, and the Worker recomputes the grade for
   leaderboard/market valuation. Queue + vouchers live in the Adventure
   save, so they cloud-sync and survive reload. */
const grading = () => (typeof window !== "undefined" ? window.PPOGrading : null);
const gradeVouchers = () => Math.max(0, Math.floor(Number(adventure.gradeVouchers) || 0));
const gradingQueue = () => (Array.isArray(adventure.gradingQueue) ? adventure.gradingQueue : []);
const isGrading = (c) => !!c && gradingQueue().some((q) => q.uid === c.uid);
const cardGrade = (c) => (grading() && c && c.grade ? grading().cleanGrade(c.grade) : null);
function isVintageCard(c) {
  const st = typeof findSet === "function" ? findSet(c.setId) : null;
  return !!(grading() && grading().isVintageSerie(st && st.serie));
}
const fmtGrade = (g) => (Number.isInteger(g) ? String(g) : Number(g).toFixed(1));

/* Red/white PSA-style slab label, explicitly identified as simulated. */
function slabLabelHTML(c, g) {
  const set = findSet(c.setId);
  const year = set && set.release ? String(set.release).slice(0, 4) + " " : "";
  return `<div class="slab-label psa-style-label${g.pristine ? " pristine" : ""}">
    <div class="slab-brand"><span class="slab-mark" aria-hidden="true">▰</span><span>PSA-STYLE<br>SIMULATED</span></div>
    <div class="slab-meta">
      <b>${esc((year + (set ? set.name : c.setId)).toUpperCase())}</b>
      <span>#${esc(c.localId || "?")} ${esc(c.name.toUpperCase())}${c.firstEdition ? " · 1ST ED" : ""}</span>
      <span class="slab-subs">CENTERING ${fmtGrade(g.sub.centering)} · CORNERS ${fmtGrade(g.sub.corners)}<br>EDGES ${fmtGrade(g.sub.edges)} · SURFACE ${fmtGrade(g.sub.surface)}</span>
    </div>
    <div class="slab-grade"><b>${fmtGrade(g.overall)}</b><span>${esc(g.label)}</span></div>
    <span class="psa-disclaimer">SIMULATED • NOT PSA CERTIFIED</span>
  </div>`;
}
function slabHTML(c, opts = {}) {
  const g = cardGrade(c);
  if (!g) return `<div class="slab">${cardFrontHTML(c, "low")}</div>`;
  return `<div class="slab psa-style-slab${g.pristine ? " pristine" : ""}${opts.mini ? " mini" : ""}" title="PSA-style simulated grade ${fmtGrade(g.overall)} ${esc(g.label)} — not PSA certified">
    ${slabLabelHTML(c, g)}<div class="slab-card">${cardFrontHTML(c, "low")}</div></div>`;
}
const gradeBadgeHTML = (c) => {
  const g = cardGrade(c);
  return g ? `<span class="grade-badge${g.pristine ? " pristine" : ""}" title="PSA-style simulated grade ${fmtGrade(g.overall)} ${esc(g.label)} — not PSA certified">♛ ${fmtGrade(g.overall)}</span>` : "";
};
/* Grade / scanning / report button for an Adventure copy. */
function gradeBtnHTML(c) {
  if (cardGrade(c))
    return `<button type="button" class="grade-btn slabbed" data-grade-report="${esc(c.uid)}">♛ ${fmtGrade(cardGrade(c).overall)} · Simulated report</button>`;
  if (isGrading(c)) {
    const q = gradingQueue().find((x) => x.uid === c.uid);
    const ready = q && Date.now() >= q.readyAt;
    return `<button type="button" class="grade-btn scanning" data-grade-open="${esc(c.uid)}">${ready ? "✨ Reveal grade" : "🔍 Scanning…"}</button>`;
  }
  const v = gradeVouchers();
  return `<button type="button" class="grade-btn" data-grade="${esc(c.uid)}">${v ? "Simulate grade · FREE voucher" : "Simulate grade · $50"}</button>`;
}
function bindGradeButtons(root) {
  if (!root) return;
  root.querySelectorAll("[data-grade]").forEach((el) =>
    el.addEventListener("click", (e) => { e.stopPropagation(); submitGrading(el.dataset.grade); }));
  root.querySelectorAll("[data-grade-open]").forEach((el) =>
    el.addEventListener("click", (e) => { e.stopPropagation(); openGradingModal(el.dataset.gradeOpen); }));
  root.querySelectorAll("[data-grade-report]").forEach((el) =>
    el.addEventListener("click", (e) => { e.stopPropagation(); openGradeReport(el.dataset.gradeReport); }));
}

async function submitGrading(uid) {
  const G = grading(); if (!G) return;
  const c = adventure.cards.find((x) => x.uid === uid);
  if (!c || cardGrade(c) || isGrading(c)) return;
  const raw = rawCardValue(c);
  const vouchers = gradeVouchers();
  const useVoucher = vouchers > 0;
  if (!useVoucher && adventure.balance < G.GRADE_FEE) {
    toast(`Grading costs $50 — your balance is ${money(adventure.balance)}. Day 2 of the login calendar grants a free voucher.`);
    return;
  }
  const hint = raw < 40
    ? `\n\n⚠️ Raw value ${money(raw)}: grading usually only pays off on $100+ cards (9.5 = 1.8× raw, 10 = 2.5×). Grade it anyway?`
    : `\n\nRaw ${money(raw)} → a 9.5 makes it ${money(G.gradedValue(raw, 9.5))}, a 10 makes it ${money(G.gradedValue(raw, 10))} collector value. Premium cashes out in the Free Market — shop + leaderboard stay raw.`;
  const ok = await appConfirm(
    `Run a PSA-style simulated grade for ${c.name}? ${useVoucher ? "Uses 1 free voucher (" + vouchers + " left)." : "$50 from your balance."} Simulated scan takes ~15 seconds.${hint}`,
    useVoucher ? "Use voucher" : "Grade it — $50");
  if (!ok) return;
  // Re-check after the confirm: state may have moved under us.
  if (!adventure.cards.some((x) => x.uid === uid) || isGrading(c)) return;
  if (useVoucher) adventure.gradeVouchers = gradeVouchers() - 1;
  else {
    if (adventure.balance < G.GRADE_FEE) { toast("Balance changed — not enough for the $50 fee."); return; }
    adventure.balance = Math.round((adventure.balance - G.GRADE_FEE) * 100) / 100;
    adventure.totalSpent = Math.round(((Number(adventure.totalSpent) || 0) + G.GRADE_FEE) * 100) / 100;
  }
  adventure.gradingQueue = [...gradingQueue(),
    { uid, submittedAt: Date.now(), readyAt: Date.now() + G.GRADE_WAIT_MS, notified: false }];
  saveAdventure();
  if (window.Cloud && Cloud.uploadSave) Cloud.uploadSave(true).catch(() => {});
  refreshCollectionViews();
  openGradingModal(uid);
}

/* Attach the deterministic grade once the scan completes. Idempotent. */
function finalizeGrading(uid) {
  const G = grading(); if (!G) return null;
  const c = adventure.cards.find((x) => x.uid === uid);
  adventure.gradingQueue = gradingQueue().filter((q) => q.uid !== uid);
  if (!c) { saveAdventure(); return null; }
  const fresh = !cardGrade(c);
  if (fresh) {
    const g = G.gradeForCopy(c.uid, c.id, isVintageCard(c));
    c.grade = { ...g, gradedAt: Date.now() };
  }
  saveAdventure();
  const upload = (window.Cloud && Cloud.uploadSave)
    ? Cloud.uploadSave(true).catch(() => {}) : Promise.resolve();
  if (fresh) {
    if (window.trackEvent) trackEvent("grading_reveal");
    /* 9.5+ reveals announce in global chat. The server re-derives the
       grade from the synced save and dedupes per copy, so this is
       fire-and-forget after the upload lands. */
    if (G.shouldAnnounceGrade(cardGrade(c)) && window.Cloud && Cloud.user) {
      upload.then(() => fetch("/api/grade-announce", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uid }),
      })).catch(() => {});
    }
  }
  refreshCollectionViews();
  return c;
}

let gradingModalTimer = 0;
function closeGradingModal() {
  const m = document.getElementById("grading-modal");
  if (m) m.remove();
  if (gradingModalTimer) { clearInterval(gradingModalTimer); gradingModalTimer = 0; }
}
function gradeReportHTML(c) {
  const G = grading(), g = cardGrade(c);
  if (!G || !g) return "";
  const notes = G.gradeNotes(c.uid, c.id, g);
  const raw = rawCardValue(c);
  const rows = G.SUBGRADE_KEYS.map((k) =>
    `<div class="gr-row"><span>${k.toUpperCase()} <small>${Math.round(G.SUBGRADE_WEIGHTS[k] * 100)}%</small></span>
     <b>${fmtGrade(g.sub[k])}</b><p>${esc(notes[k])}</p></div>`).join("");
  return `<div class="grade-report">
    <h4>♛ PSA-style simulated grade report — ${fmtGrade(g.overall)} ${esc(g.label)}</h4>
    <p class="psa-report-note">Fan-made simulation only. Not PSA grading or certification; no real certificate number or PSA affiliation.</p>
    ${rows}
    <p class="gr-value">Raw ${money(raw)} → slabbed <b>${money(cardSell(c))}</b> (${G.gradeMultiplier(g.overall)}× collector value) · sell to shop ${money(sellPayout(c))} (88% of raw) · Free Market trades at slabbed value</p>
  </div>`;
}
function openGradeReport(uid) {
  const c = adventure.cards.find((x) => x.uid === uid);
  if (!c || !cardGrade(c)) return;
  closeGradingModal();
  const m = document.createElement("div");
  m.id = "grading-modal"; m.className = "lc-modal";
  m.innerHTML = `<div class="lc-card grading-card" role="dialog" aria-modal="true" aria-label="PSA-style simulated grading report">
    <button type="button" class="lc-close" aria-label="Close">✕</button>
    <div class="slab-wrap">${slabHTML(c)}</div>${gradeReportHTML(c)}
    <button type="button" class="btn" data-gr-close>Done</button></div>`;
  document.body.appendChild(m);
  m.addEventListener("click", (e) => {
    if (e.target === m || e.target.classList.contains("lc-close") || e.target.hasAttribute("data-gr-close")) closeGradingModal();
  });
}
/* The scan: magnifier sweep + laser line over the card, subgrade checks
   ticking in as the 15 seconds elapse; closing keeps it scanning. */
function openGradingModal(uid) {
  const c = adventure.cards.find((x) => x.uid === uid);
  if (!c) return;
  if (cardGrade(c)) { openGradeReport(uid); return; }
  const q = gradingQueue().find((x) => x.uid === uid);
  if (!q) return;
  closeGradingModal();
  const m = document.createElement("div");
  m.id = "grading-modal"; m.className = "lc-modal";
  m.innerHTML = `<div class="lc-card grading-card" role="dialog" aria-modal="true" aria-label="PSA-style simulated grading scan">
    <button type="button" class="lc-close" aria-label="Close — scan keeps running">✕</button>
    <h3 class="am-title">♛ PSA-style Simulated Grading</h3>
    <p class="lc-sub" id="gr-status">Scanning ${esc(c.name)}…</p>
    <div class="scan-stage" id="gr-stage">
      <div class="scan-card">${cardFrontHTML(c, "low")}<div class="scan-laser"></div><div class="scan-mag" aria-hidden="true">🔍</div></div>
    </div>
    <div class="scan-checks" id="gr-checks">
      ${["Centering", "Corners", "Edges", "Surface"].map((k) =>
        `<span data-check="${k}">○ ${k}</span>`).join("")}
    </div>
    <div class="scan-bar"><i id="gr-bar"></i></div>
    <p class="hint" id="gr-hint">You can close this — the scan keeps running and survives a reload.</p>
    <div id="gr-result"></div>
  </div>`;
  document.body.appendChild(m);
  m.addEventListener("click", (e) => {
    if (e.target === m || e.target.classList.contains("lc-close") || e.target.hasAttribute("data-gr-close")) closeGradingModal();
  });
  const total = Math.max(1, q.readyAt - q.submittedAt);
  const tick = () => {
    if (!document.getElementById("grading-modal")) { closeGradingModal(); return; }
    const left = q.readyAt - Date.now();
    const frac = Math.max(0, Math.min(1, 1 - left / total));
    const bar = document.getElementById("gr-bar");
    if (bar) bar.style.width = Math.round(frac * 100) + "%";
    document.querySelectorAll("#gr-checks [data-check]").forEach((el, i) => {
      const done = frac >= (i + 1) / 4;
      el.classList.toggle("done", done);
      el.textContent = (done ? "✓ " : "○ ") + el.dataset.check;
    });
    const status = document.getElementById("gr-status");
    if (left > 0) {
      if (status) status.textContent = `Scanning ${c.name}… ${Math.ceil(left / 1000)}s`;
      return;
    }
    // Ready: reveal the slab.
    if (gradingModalTimer) { clearInterval(gradingModalTimer); gradingModalTimer = 0; }
    const done = finalizeGrading(uid);
    if (!done) { closeGradingModal(); return; }
    const g = cardGrade(done);
    const stage = document.getElementById("gr-stage");
    if (stage) stage.innerHTML = `<div class="slab-wrap reveal">${slabHTML(done)}</div>`;
    if (status) status.innerHTML = `♛ <b>Simulated ${fmtGrade(g.overall)} ${esc(g.label)}</b> — ${esc(done.name)}`;
    const hint = document.getElementById("gr-hint"); if (hint) hint.remove();
    const checks = document.getElementById("gr-checks"); if (checks) checks.remove();
    const result = document.getElementById("gr-result");
    if (result) result.innerHTML = gradeReportHTML(done) +
      `<button type="button" class="btn" data-gr-close>Into the glass case</button>`;
    if (g.pristine) { confetti(160, true); setTimeout(() => confetti(120, true), 500); chime(5); buzz([40, 80, 40, 80, 120]); }
    else if (g.overall >= 10) { confetti(110, true); chime(4); buzz([30, 60, 30, 60, 90]); }
    else if (g.overall >= 9.5) { confetti(60); chime(3); }
    else chime(2);
  };
  tick();
  if (gradingQueue().some((x) => x.uid === uid)) gradingModalTimer = setInterval(tick, 250);
}
/* Ready scans announce once; queue state itself is in the save. */
function gradingTick() {
  let changed = false;
  for (const q of gradingQueue()) {
    if (!q.notified && Date.now() >= q.readyAt) {
      q.notified = true; changed = true;
      const c = adventure.cards.find((x) => x.uid === q.uid);
      toast(`♛ Simulated grading done${c ? " — " + c.name : ""}! Tap Reveal in your collection or the Glass Case.`);
      chime(3);
    }
  }
  if (changed) { saveAdventure(); refreshCollectionViews(); }
}
/* Binder glass case: top 10 slabs on shelves + in-flight scans. */
function renderGlassCase() {
  const box = document.getElementById("glass-case");
  if (!box) return;
  const graded = adventure.cards.filter((c) => cardGrade(c))
    .sort((a, b) => cardGrade(b).overall - cardGrade(a).overall || cardSell(b) - cardSell(a));
  const queue = gradingQueue()
    .map((q) => ({ q, c: adventure.cards.find((x) => x.uid === q.uid) })).filter((x) => x.c);
  const v = gradeVouchers();
  if (!graded.length && !queue.length && !v) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  const top = graded.slice(0, 10);
  box.innerHTML = `
    <div class="gc-head"><h3>🏆 Simulated Grades · Glass Case</h3>
      <span>${graded.length} slab${graded.length === 1 ? "" : "s"} · top ${top.length} on display${v ? ` · 🎟️ ${v} free grading voucher${v === 1 ? "" : "s"}` : ""}</span></div>
    ${queue.length ? `<div class="gc-queue">${queue.map(({ q, c }) =>
      `<span class="gc-scan">🔍 ${esc(c.name)} — ${Date.now() >= q.readyAt
        ? `<button type="button" class="link-btn" data-grade-open="${esc(c.uid)}">✨ Reveal grade</button>`
        : `scanning, ${Math.max(1, Math.ceil((q.readyAt - Date.now()) / 1000))}s`}</span>`).join("")}</div>` : ""}
    ${top.length ? `<div class="gc-shelves">${top.map((c) => `
      <button type="button" class="gc-slab" data-grade-report="${esc(c.uid)}" aria-label="${esc(c.name)} PSA-style simulated grade ${fmtGrade(cardGrade(c).overall)} — view report">
        ${slabHTML(c, { mini: true })}
        <span class="gc-val">${money(cardSell(c))}</span>
      </button>`).join("")}</div>
    <p class="hint">Grade Adventure cards from the Adventure tab ($50, or a free voucher from login Day 2). These simulated grades affect collector value only: a 10 is worth 2.5× raw in the Free Market. Grading under ~$100 raw is usually -EV; leaderboard value stays raw. PSA-style is presentation only, not PSA grading or certification.</p>`
    : `<p class="hint">No simulated grades yet — grade an Adventure card ($50${v ? ", or use your free voucher" : ""}) to display it here.</p>`}`;
  bindGradeButtons(box);
}



/* ---------------- Grading hub: one obvious door to grading ----------------
   The Adventure entry card + More menu + binder note + pack summary all
   land here: fee/voucher rules, in-flight scans, and your best ungraded
   Adventure cards with Grade buttons (same submitGrading flow). */
function gradingCandidates(limit = 12) {
  return adventure.cards
    .filter((c) => !cardGrade(c) && !isGrading(c))
    .sort((x, y) => rawCardValue(y) - rawCardValue(x))
    .slice(0, limit);
}
function renderGradingEntry() {
  const sub = document.getElementById("grading-entry-sub");
  if (!sub) return;
  const v = gradeVouchers(), q = gradingQueue().length;
  const graded = adventure.cards.filter((c) => cardGrade(c)).length;
  const best = gradingCandidates(1)[0];
  const bits = [];
  if (v) bits.push(`🎟️ ${v} free voucher${v === 1 ? "" : "s"} ready`);
  if (q) bits.push(`🔍 ${q} scan${q === 1 ? "" : "s"} in flight`);
  if (graded) bits.push(`♛ ${graded} slab${graded === 1 ? "" : "s"} in your Glass Case`);
  if (best) bits.push(`Best candidate: ${best.name} · ${money(rawCardValue(best))} raw`);
  sub.textContent = bits.length ? bits.join(" · ")
    : "Rip Adventure packs, then request a PSA-style simulated grade for your best pull here.";
}
let gradingHubTimer = 0;
function closeGradingHub() {
  const m = document.getElementById("grading-hub-modal");
  if (m) m.remove();
  if (gradingHubTimer) { clearInterval(gradingHubTimer); gradingHubTimer = 0; }
}
function gradingHubBodyHTML() {
  const G = grading();
  const v = gradeVouchers();
  const queue = gradingQueue()
    .map((q) => ({ q, c: adventure.cards.find((x) => x.uid === q.uid) })).filter((x) => x.c);
  const graded = adventure.cards.filter((c) => cardGrade(c));
  const cands = gradingCandidates(12);
  const rows = cands.map((c) => {
    const raw = rawCardValue(c), set = findSet(c.setId);
    return `<div class="gh-row">
      <div class="gh-thumb">${cardFrontHTML(c, "low")}</div>
      <div class="gh-meta"><b>${esc(c.name)}${c.firstEdition ? " · 1st Ed" : ""}</b>
        <span>${esc(set ? set.name : c.setId)} · #${esc(c.localId)}${c.finish === "reverse" ? " · Reverse" : c.finish === "holo" ? " · Holo" : ""}</span>
        <span>Raw <b>${money(raw)}</b>${G ? ` → 9.5 ${money(G.gradedValue(raw, 9.5))} · 10 ${money(G.gradedValue(raw, 10))}` : ""}</span></div>
      ${gradeBtnHTML(c)}
    </div>`;
  }).join("");
  return `
    <p class="lc-sub"><b>$50 per simulated grade</b>${v ? ` — or use a free voucher (🎟️ ${v} ready)` : " — free voucher on login-calendar Day 2"} · ~15-second scan · balance <b>${balanceLabel()}</b></p>
    <p class="psa-sim-notice">Fan-made PSA-style simulation only — not PSA grading or certification. RipBooster is not affiliated with PSA, and no real certification numbers are issued.</p>
    <p class="hint">A simulated 9.5 is worth 1.8× raw, a 10 is 2.5× — collector value that cashes out in the Free Market (shop + leaderboard stay raw). Grading under ~$100 raw is usually -EV.</p>
    ${queue.length ? `<h4 class="gh-head">🔍 Scanning</h4><div class="gh-list">${queue.map(({ q, c }) =>
      `<div class="gh-row"><div class="gh-thumb">${cardFrontHTML(c, "low")}</div>
        <div class="gh-meta"><b>${esc(c.name)}</b><span>${Date.now() >= q.readyAt ? "Scan done!" : `Scanning… ${Math.max(1, Math.ceil((q.readyAt - Date.now()) / 1000))}s`}</span></div>
        ${gradeBtnHTML(c)}</div>`).join("")}</div>` : ""}
    <h4 class="gh-head">Your best ungraded Adventure cards</h4>
    ${rows ? `<div class="gh-list">${rows}</div>`
      : `<p class="hint">${adventure.cards.length
          ? "Everything you hold is already slabbed or scanning. Nice."
          : "No Adventure cards yet — spin the wheel, buy a pack in the Adventure shop, and your pulls will show up here ready to grade."}</p>`}
    <div class="gh-foot">
      <span>${graded.length ? `♛ ${graded.length} slab${graded.length === 1 ? "" : "s"} graded` : "No slabs yet"}</span>
      <button type="button" class="btn secondary small" id="gh-glass-case">🏆 Glass Case</button>
    </div>`;
}
function openGradingHub() {
  closeGradingHub();
  const m = document.createElement("div");
  m.id = "grading-hub-modal"; m.className = "lc-modal";
  m.innerHTML = `<div class="lc-card grading-card grading-hub" role="dialog" aria-modal="true" aria-label="RipBooster Grading">
    <button type="button" class="lc-close" aria-label="Close">✕</button>
    <h3 class="am-title">♛ PSA-style Simulated Grading</h3>
    <div id="grading-hub-body">${gradingHubBodyHTML()}</div>
  </div>`;
  document.body.appendChild(m);
  const wire = () => {
    m.querySelectorAll("[data-grade]").forEach((el) =>
      el.addEventListener("click", (e) => { e.stopPropagation(); closeGradingHub(); submitGrading(el.dataset.grade); }));
    m.querySelectorAll("[data-grade-open]").forEach((el) =>
      el.addEventListener("click", (e) => { e.stopPropagation(); closeGradingHub(); openGradingModal(el.dataset.gradeOpen); }));
    const gc = m.querySelector("#gh-glass-case");
    if (gc) gc.addEventListener("click", () => {
      closeGradingHub(); switchView("binder");
      const box = document.getElementById("glass-case");
      if (box && !box.hidden) setTimeout(() => box.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" }), 60);
      else toast("Your Glass Case fills up once you grade a card ♛");
    });
  };
  wire();
  m.addEventListener("click", (e) => {
    if (e.target === m || e.target.classList.contains("lc-close")) closeGradingHub();
  });
  // Keep scan countdowns honest while the hub is open.
  gradingHubTimer = setInterval(() => {
    const body = document.getElementById("grading-hub-body");
    if (!body) { closeGradingHub(); return; }
    if (gradingQueue().length) { body.innerHTML = gradingHubBodyHTML(); wire(); }
  }, 1000);
}

/* ---------------- 7-day daily login calendar ----------------
   Cycles every 7 days; missing a day resets to Day 1. Days are US Eastern.
   Claimed spins become bonus spins. Guests track locally; registered players
   claim on the server (one claim per Eastern day, rewards applied to the cloud save). */
const LS_LOGIN = "ppo-login-cal-v1";
const LOGIN_REWARDS = [
  { day: 1, label: "Free wheel spin", icon: "🎡", spins: 1 },
  { day: 2, label: "$100 + free grading", icon: "♛", cash: 100, voucher: 1 },
  { day: 3, label: "Free wheel spin", icon: "🎡", spins: 1 },
  { day: 4, label: "$200", icon: "💵", cash: 200 },
  { day: 5, label: "Lucky Charm", icon: "🍀", charm: 1 },
  { day: 6, label: "2 free wheel spins", icon: "🎡", spins: 2 },
  { day: 7, label: "Free Base Set pack + $300", icon: "🎁", cash: 300, pack: 1 },
];
let loginCal = (() => { const c = loadJSON(LS_LOGIN, null); return c && typeof c === "object" ? c : { last: null, next: 1, seen: null }; })();
let loginTestDate = (() => { try { return new URLSearchParams(location.search).has("test") ? sessionStorage.getItem("ppo-cal-testdate") : null; } catch { return null; } })(); // test hook: pretend "today" is this Eastern date (YYYY-MM-DD)
function saveLoginCal() { try { localStorage.setItem(LS_LOGIN, JSON.stringify(loginCal)); } catch { /* ignore */ } }
function easternDayKey(d = new Date()) {
  if (loginTestDate) return loginTestDate;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function dayDiff(a, b) { return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000); }
/* Which day number is claimable today, and whether it was already claimed. */
function loginStatus() {
  const today = easternDayKey();
  if (loginCal.last === today) return { today, claimed: true, day: ((loginCal.next + 5) % 7) + 1, reset: false };
  const gap = loginCal.last ? dayDiff(loginCal.last, today) : null;
  const reset = gap != null && gap > 1 && loginCal.next !== 1;
  const day = gap === 1 ? (loginCal.next || 1) : 1;
  return { today, claimed: false, day, reset };
}
function loginSignedIn() { return typeof Cloud !== "undefined" && Cloud.enabled && !!Cloud.user; }
function applyLoginReward(r) {
  if (r.cash) adventure.balance = Math.round((adventure.balance + r.cash) * 100) / 100;
  if (r.spins) adventure.bonusSpins = bonusSpins() + r.spins;
  if (r.charm && typeof Game !== "undefined" && Game.addCharm) Game.addCharm(r.charm);
  else if (r.charm) { adventure.game = adventure.game || {}; adventure.game.charms = (adventure.game.charms || 0) + r.charm; }
  if (r.pack) adventure.freeBasePacks = (adventure.freeBasePacks || 0) + r.pack;
  if (r.voucher) adventure.gradeVouchers = gradeVouchers() + r.voucher;
  saveAdventure();
  if (typeof renderAdventure === "function") renderAdventure(false);
  if (typeof renderWheel === "function") renderWheel();
}
async function claimLoginReward() {
  const st = loginStatus();
  if (st.claimed) return;
  let reward = LOGIN_REWARDS[st.day - 1];
  if (loginSignedIn() && Cloud.calendarClaim) {
    // Flush every queued save first: the server applies the reward on top
    // of the newest cloud save, so a just-sold card can never be rolled
    // back by the claim. If the flush fails, don't claim yet.
    if (Cloud.flushSave && !(await Cloud.flushSave())) {
      toast("Couldn't sync your latest progress — check your connection, then claim.");
      renderLoginCalendar(); return;
    }
    const res = await Cloud.calendarClaim(loginTestDate);
    if (!res || !res.ok) { toast((res && res.error) || "Couldn't claim right now — try again."); if (res && res.state) { loginCal = { ...res.state, seen: loginCal.seen }; saveLoginCal(); } renderLoginCalendar(); return; }
    loginCal = { ...res.state, seen: loginCal.seen }; saveLoginCal();
    // Apply only the reward delta locally; replacing the whole adventure
    // object with the server's copy is what used to erase fresh sales.
    if (res.reward) applyLoginReward(res.reward);
    else if (res.adventure) { Object.assign(adventure, res.adventure); saveAdventure(); }
    reward = res.reward || reward;
  } else {
    applyLoginReward(reward);
    loginCal = { last: st.today, next: (st.day % 7) + 1, seen: st.today };
    saveLoginCal();
  }
  markCalendarSeen();
  toast("Day " + st.day + " reward claimed: " + reward.label + "!");
  chime(2);
  renderLoginCalendar();
  updateLoginDot();
  if (typeof renderAdventure === "function") renderAdventure(false);
}
function loginCalendarHTML() {
  const st = loginStatus();
  const tomorrowDay = st.claimed ? (loginCal.next || 1) : (st.day % 7) + 1;
  const cells = LOGIN_REWARDS.map((r) => {
    const claimed = st.claimed ? (st.day === 7 ? true : r.day <= st.day) : r.day < st.day;
    const today = !st.claimed && r.day === st.day;
    return '<div class="lc-day' + (claimed ? " claimed" : "") + (today ? " today" : "") + (r.day === 7 ? " big" : "") + '">' +
      '<span class="lc-n">Day ' + r.day + '</span><span class="lc-ico">' + (claimed ? "✓" : r.icon) + '</span><span class="lc-rew">' + esc(r.label) + "</span>" +
      (today ? '<button type="button" class="btn lc-claim" id="lc-claim">Claim</button>' : "") + "</div>";
  }).join("");
  return '<h3 class="am-title" id="lc-title">Daily login calendar</h3>' +
    '<p class="lc-sub">' + (st.claimed ? "Today's reward is claimed. Come back tomorrow!" : "Day " + st.day + " is ready to claim.") + "</p>" +
    '<div class="lc-grid">' + cells + "</div>" +
    '<p class="lc-next">Tomorrow: <b>Day ' + tomorrowDay + " · " + esc(LOGIN_REWARDS[tomorrowDay - 1].label) + "</b></p>" +
    '<p class="lc-warn">⚠️ Miss a day and the calendar resets to Day 1. Days roll over at midnight US Eastern.</p>' +
    (st.reset ? '<p class="lc-reset">You missed a day, so your calendar restarted at Day 1.</p>' : "") +
    (loginSignedIn() ? "" : '<p class="hint">Playing as a guest: your calendar is saved in this browser only.</p>');
}
function renderLoginCalendar() {
  const box = document.getElementById("login-cal");
  if (!box) return;
  box.innerHTML = loginCalendarHTML();
  const b = document.getElementById("lc-claim");
  if (b) b.addEventListener("click", async () => { b.disabled = true; await claimLoginReward(); });
}
function openLoginCalendar() {
  if (!loginSignedIn()) return; // the daily calendar is for registered, signed-in players only
  let m = document.getElementById("login-cal-modal");
  if (!m) {
    m = document.createElement("div");
    m.id = "login-cal-modal"; m.className = "lc-modal"; m.hidden = true;
    m.innerHTML = '<div class="lc-card" role="dialog" aria-modal="true" aria-labelledby="lc-title"><button type="button" class="lc-close" aria-label="Close calendar">✕</button><div id="login-cal"></div></div>';
    document.body.appendChild(m);
    m.addEventListener("click", (e) => { if (e.target === m || e.target.classList.contains("lc-close")) closeLoginCalendar(); });
  }
  markCalendarSeen();
  renderLoginCalendar();
  m.hidden = false;
  updateLoginDot();
}
const LS_LOGIN_SEEN = "ppo-login-seen-v1";
let calendarShownThisPage = false;
const seenKey = () => easternDayKey() + ":" + (typeof Cloud !== "undefined" && Cloud.user ? Cloud.user.username || Cloud.user.id : "");
function calendarSeenToday() {
  if (calendarShownThisPage) return true;
  try { return localStorage.getItem(LS_LOGIN_SEEN) === seenKey(); } catch { return false; }
}
function markCalendarSeen() {
  calendarShownThisPage = true;
  try { localStorage.setItem(LS_LOGIN_SEEN, seenKey()); } catch { /* ignore */ }
  loginCal.seen = easternDayKey(); saveLoginCal();
}
function closeLoginCalendar() { const m = document.getElementById("login-cal-modal"); if (m) m.hidden = true; }
function updateLoginDot() {
  const btn = document.getElementById("account-btn");
  if (!btn) return;
  const unclaimed = loginSignedIn() && !loginStatus().claimed;
  btn.classList.toggle("lc-dot", unclaimed);
}
async function syncLoginCalendar() {
  if (!loginSignedIn()) { updateLoginDot(); return; } // guests and signed-out visitors never get the popup
  if (loginSignedIn() && Cloud.calendarGet) {
    const res = await Cloud.calendarGet(loginTestDate);
    if (res && res.state) { loginCal = { ...res.state, seen: loginCal.seen }; saveLoginCal(); }
  }
  updateLoginDot();
  // Auto-open only on the first visit of the day, and never once today's reward is claimed.
  if (!calendarSeenToday() && !loginStatus().claimed) openLoginCalendar();
  else renderLoginCalendar();
}
window.PPOLogin = { open: openLoginCalendar, sync: syncLoginCalendar, dot: updateLoginDot,
  setDate(d) { try { if (d) sessionStorage.setItem("ppo-cal-testdate", d); else sessionStorage.removeItem("ppo-cal-testdate"); } catch {} loginTestDate = d || null; renderLoginCalendar(); updateLoginDot(); } };

/* ---------------- Mystic-style chrome: sheets, More, chase peek, fast open ---------------- */
let fastOpen = (() => { try { return localStorage.getItem("ppo-fast-open") === "on"; } catch { return false; } })();
function applyFastOpen() {
  document.body.classList.toggle("fast-open", fastOpen);
  document.querySelectorAll("#fast-toggle,#fast-toggle-sheet").forEach((b) => {
    b.setAttribute("aria-pressed", fastOpen ? "true" : "false"); b.classList.toggle("on", fastOpen);
  });
  const mf = document.querySelector("#more-fast");
  if (mf) { mf.textContent = fastOpen ? "Fast open: On ⚡" : "Fast open: Off"; mf.setAttribute("aria-pressed", fastOpen ? "true" : "false"); }
}
function countUpPrice(el) {
  if (!el || REDUCED_MOTION || fastOpen) return;
  const target = parseFloat(el.dataset.countup);
  if (!isFinite(target) || target <= 0) return;
  const t0 = performance.now(), dur = 220;
  const step = (t) => {
    if (!el.isConnected) return;
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = money(target * e);
    if (k < 1) requestAnimationFrame(step); else el.textContent = money(target);
  };
  requestAnimationFrame(step);
}
const sheetHomes = new Map();
function sheetMoveIn(el, body) {
  if (!el || el.parentElement === body) return;
  if (!sheetHomes.has(el)) sheetHomes.set(el, { parent: el.parentElement, next: el.nextSibling });
  body.appendChild(el);
}
function sheetRestore() {
  for (const [el, home] of sheetHomes) {
    if (home.next && home.next.parentElement === home.parent) home.parent.insertBefore(el, home.next);
    else home.parent.appendChild(el);
  }
  sheetHomes.clear();
}
function openSheet(id) {
  const bd = $("#sheet-backdrop"), sh = $(id);
  if (!bd || !sh) return;
  bd.hidden = false; sh.hidden = false;
  requestAnimationFrame(() => { bd.classList.add("show"); sh.classList.add("show"); });
  document.body.classList.add("sheet-open");
}
function closeSheets() {
  const bd = $("#sheet-backdrop");
  document.querySelectorAll(".bottom-sheet").forEach((s) => { s.classList.remove("show"); s.hidden = true; });
  if (bd) { bd.classList.remove("show"); bd.hidden = true; }
  document.body.classList.remove("sheet-open");
  sheetRestore();
}
function openPackSheet(focus) {
  const mobile = window.matchMedia("(max-width: 820px)").matches;
  if (!mobile) {
    const target = focus === "selector" ? document.querySelector(".selector") : $("#best-hits");
    if (target) target.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" });
    return;
  }
  const body = $("#pack-sheet-body");
  $("#pack-sheet-title").textContent = currentSet ? currentSet.name : "Pack details";
  sheetMoveIn(document.querySelector(".selector"), body);
  sheetMoveIn($("#best-hits"), body);
  openSheet("#pack-sheet");
  if (focus === "selector") body.scrollTop = 0;
}
/* Mystic-style marquee: the set's good cards scroll continuously behind
   the pack in two dimmed rows moving opposite directions. Built from the
   Best Hits rail (top 5 chases), repeated to fill the stage and doubled
   so the -50% loop is seamless. */
function refreshChasePeek() {
  const tracks = document.querySelectorAll(".chase-marquee .marquee-track");
  if (!tracks.length) return;
  let imgs = [...document.querySelectorAll("#hits-rail img.cardface")].map((i) => i.currentSrc || i.src).filter(Boolean);
  if (!imgs.length && currentSet && currentSet.chase) {
    const art = imgUrl({ ...currentSet.chase, setId: currentSet.id }, "low");
    if (art) imgs = [art];
  }
  tracks.forEach((track, row) => {
    if (!imgs.length) { track.innerHTML = ""; return; }
    const seq = imgs.map((_, i) => imgs[(i + row * 2) % imgs.length]);
    const half = [...seq, ...seq, ...seq];
    track.innerHTML = [...half, ...half].map((src) => `<img alt="" src="${esc(src)}">`).join("");
  });
}
function initMysticChrome() {
  document.body.dataset.view = document.body.dataset.view || "rip";
  applyFastOpen();
  const toggleFast = () => {
    fastOpen = !fastOpen;
    try { localStorage.setItem("ppo-fast-open", fastOpen ? "on" : "off"); } catch { /* ignore */ }
    applyFastOpen();
  };
  document.querySelectorAll("#fast-toggle,#fast-toggle-sheet").forEach((ft) => ft.addEventListener("click", toggleFast));
  const mf = $("#more-fast"); if (mf) mf.addEventListener("click", toggleFast);
  const pd = $("#pack-details-btn");
  if (pd) pd.addEventListener("click", () => openPackSheet("details"));
  const bd = $("#sheet-backdrop");
  if (bd) bd.addEventListener("click", closeSheets);
  const px = $("#pack-sheet-x"); if (px) px.addEventListener("click", closeSheets);
  const mx = $("#more-sheet-x"); if (mx) mx.addEventListener("click", closeSheets);
  const ha = $("#header-arcade"); if (ha) ha.addEventListener("click", () => switchView("arcade"));
  const hm = $("#header-market"); if (hm) hm.addEventListener("click", () => switchView("market"));
  const av = $("#avatar-btn"); if (av) av.addEventListener("click", () => {
    switchView("binder");
    const shelf = document.getElementById("badge-shelf");
    if (shelf) setTimeout(() => shelf.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" }), 60);
  });
  const more = $("#tab-more");
  if (more) more.addEventListener("click", () => openSheet("#more-sheet"));
  const sm = $("#stage-more");
  if (sm) sm.addEventListener("click", () => openSheet("#more-sheet"));
  const sb = $("#stage-back");
  if (sb) sb.addEventListener("click", () => switchView("boosters"));
  document.querySelectorAll("[data-more-view]").forEach((b) =>
    b.addEventListener("click", () => { closeSheets(); switchView(b.dataset.moreView); }));
  const mstats = $("#more-stats");
  if (mstats) mstats.addEventListener("click", () => { closeSheets(); switchView("stats"); });
  const ma = $("#more-account");
  if (ma) ma.addEventListener("click", () => { closeSheets(); const ab = $("#account-btn"); if (ab && !ab.hidden) ab.click(); });
  const mg = $("#more-grading");
  if (mg) mg.addEventListener("click", () => { closeSheets(); openGradingHub(); });
  const ge = $("#grading-entry-btn");
  if (ge) ge.addEventListener("click", () => openGradingHub());
  const bg = $("#binder-grading-btn");
  if (bg) bg.addEventListener("click", () => openGradingHub());
  const ms = $("#more-sound");
  if (ms) ms.addEventListener("click", () => { setSound(!soundOn); if (soundOn) crinkle(0.5, 0.1); toast(soundOn ? "Sound on 🔊" : "Sound off 🔇"); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheets(); });
  const rail = $("#hits-rail");
  if (rail && window.MutationObserver) new MutationObserver(() => refreshChasePeek()).observe(rail, { childList: true });
  refreshChasePeek();
}

/* Rehydrate in-memory state after Cloud.refreshSave() pulls a newer save
   (Free Market trades mutate the server save directly). */
window.__ppoReloadState = function () {
  adventure = loadAdventure();
  collection = loadCollection();
  wishlist = loadJSON(LS_WISHLIST, []);
  showcaseFavorites = loadJSON(LS_FAVORITES, []);
  try { renderAdventure(false); } catch { /* view not ready */ }
  try { refreshCollectionViews(); } catch { /* view not ready */ }
  // market trades moved balance/cards server-side: every display follows
  try { renderBalance(); updateAffordability(); } catch { /* view not ready */ }
};


