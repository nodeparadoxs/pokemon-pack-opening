/* Pure fan-suggestion logic (playtest review, Dec 23): chase-card wishlist,
   showcase favorites, NEW vs duplicate pull flags, big-pull celebration
   tiers, set-completion math and the showcase share codec.
   No DOM, no storage, no fetch — app.js persists/renders, tests import this. */

export const WISHLIST_CAP = 100;
export const FAVORITES_CAP = 32; // showcase slots

const cleanId = (id) => (typeof id === "string" && /^[\w.-]+$/.test(id) ? id : null);
const cleanStr = (v, max = 120) => (typeof v === "string" ? v.slice(0, max) : "");
const cleanPrice = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null);

/* ---------- wishlist (ppo-wishlist-v1) ----------
   Entries snapshot the card's display facts at star time so the Binder
   section renders without a catalog fetch. */
export function sanitizeWishlist(list) {
  const out = [], seen = new Set();
  for (const e of Array.isArray(list) ? list : []) {
    const id = e && cleanId(e.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: cleanStr(e.name) || id,
      setId: cleanStr(e.setId, 40),
      setName: cleanStr(e.setName, 80),
      localId: cleanStr(e.localId, 20),
      rarity: cleanStr(e.rarity, 60),
      image: typeof e.image === "string" && /^https:\/\//.test(e.image) ? e.image.slice(0, 300) : null,
      price: cleanPrice(e.price),
      addedAt: typeof e.addedAt === "number" ? e.addedAt : 0,
    });
    if (out.length >= WISHLIST_CAP) break;
  }
  return out;
}
export const wishlistHas = (list, id) => sanitizeWishlist(list).some((e) => e.id === id);
/* Returns { list, added, removed, full } — never mutates the input. */
export function toggleWishlist(list, entry) {
  const cur = sanitizeWishlist(list);
  const id = entry && cleanId(entry.id);
  if (!id) return { list: cur, added: false, removed: false, full: false };
  if (cur.some((e) => e.id === id))
    return { list: cur.filter((e) => e.id !== id), added: false, removed: true, full: false };
  if (cur.length >= WISHLIST_CAP)
    return { list: cur, added: false, removed: false, full: true };
  const [clean] = sanitizeWishlist([{ ...entry, addedAt: entry.addedAt || Date.now() }]);
  return { list: [...cur, clean], added: true, removed: false, full: false };
}
export const removeWishlist = (list, id) =>
  sanitizeWishlist(list).filter((e) => e.id !== id);

/* ---------- showcase favorites (ppo-favorites-v1) ----------
   Ordered card ids, pin order = showcase front order. Distinct from the
   Adventure ♥ lock (adventure.favs), which protects from bulk selling. */
export function sanitizeFavorites(list) {
  const out = [], seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const id = cleanId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id); out.push(id);
    if (out.length >= FAVORITES_CAP) break;
  }
  return out;
}
export function toggleFavorite(list, id) {
  const cur = sanitizeFavorites(list);
  const clean = cleanId(id);
  if (!clean) return { list: cur, added: false, removed: false, full: false };
  if (cur.includes(clean))
    return { list: cur.filter((x) => x !== clean), added: false, removed: true, full: false };
  if (cur.length >= FAVORITES_CAP)
    return { list: cur, added: false, removed: false, full: true };
  return { list: [...cur, clean], added: true, removed: false, full: false };
}

/* ---------- NEW vs duplicate + wishlist-hit annotation ----------
   Call BEFORE crediting the pack. `everPulled` = every card id ever pulled
   (free + Adventure, sold copies included); `ownedCounts` = copies held
   right now per id (Map or plain object). Same-pack duplicates: the first
   copy can be NEW, later copies in the same pack are dupes. */
export function annotatePulls(cardIds, { everPulled = [], ownedCounts = {}, wishlistIds = [] } = {}) {
  const ever = new Set(everPulled);
  const wish = new Set(wishlistIds);
  const countOf = (id) => {
    const v = ownedCounts instanceof Map ? ownedCounts.get(id) : ownedCounts[id];
    return Math.max(0, Number(v) || 0);
  };
  const seenInPack = new Set(), copiesInPack = new Map();
  return (cardIds || []).map((id) => {
    const isNew = !!id && !ever.has(id) && !seenInPack.has(id);
    if (id) {
      seenInPack.add(id);
      copiesInPack.set(id, (copiesInPack.get(id) || 0) + 1);
    }
    return {
      id,
      isNew,
      dupe: !!id && !isNew,
      ownedCount: id ? countOf(id) + (copiesInPack.get(id) || 0) : 0,
      wishlistHit: !!id && wish.has(id),
    };
  });
}

/* ---------- big-pull celebration tiers ---------- */
export const CELEBRATION_TIERS = [
  { tier: 1, min: 50, label: "$50+ pull", confetti: 45 },
  { tier: 2, min: 200, label: "$200+ pull", confetti: 95 },
  { tier: 3, min: 1000, label: "$1,000+ pull", confetti: 170 },
];
export function celebrationTier(value) {
  const v = Number(value) || 0;
  let t = 0;
  for (const row of CELEBRATION_TIERS) if (v >= row.min) t = row.tier;
  return t;
}
/* Reduced motion: static glow, zero particles. Sound only when sound is on
   (the chime itself also checks, this keeps the plan honest for tests). */
export function celebrationPlan(value, { reducedMotion = false, soundOn = true } = {}) {
  const tier = celebrationTier(value);
  const row = CELEBRATION_TIERS.find((r) => r.tier === tier);
  return {
    tier,
    label: row ? row.label : "",
    confetti: tier && !reducedMotion ? row.confetti : 0,
    glow: tier > 0,
    sound: tier > 0 && !!soundOn,
    waves: tier === 3 && !reducedMotion ? 2 : tier ? 1 : 0,
  };
}

/* ---------- set completion ---------- */
export function setCompletion(have, total) {
  const t = Math.max(0, Math.floor(Number(total) || 0));
  const h = Math.min(t, Math.max(0, Math.floor(Number(have) || 0)));
  return { have: h, total: t, pct: t ? Math.round((h / t) * 100) : 0, complete: t > 0 && h >= t };
}

/* ---------- showcase ordering + share codec ----------
   Input cards are value-ranked (best first). Pinned favorites move to the
   front in pin order (even if ranked below the cut), the rest keep their
   value order, then the 32-slot cut applies. Favorites the player no
   longer holds simply don't appear. */
export function orderShowcase(cards, favoriteIds = [], limit = 32) {
  const byId = new Map();
  for (const c of cards || []) if (c && c.id && !byId.has(c.id)) byId.set(c.id, c);
  const favs = sanitizeFavorites(favoriteIds);
  const favSet = new Set(favs);
  const front = favs.filter((id) => byId.has(id)).map((id) => ({ ...byId.get(id), favorite: true }));
  const rest = [...byId.values()].filter((c) => !favSet.has(c.id)).map((c) => ({ ...c, favorite: false }));
  return [...front, ...rest].slice(0, Math.max(0, limit));
}

const b64encode = (s) => {
  const bin = typeof btoa === "function" ? btoa(unescape(encodeURIComponent(s)))
    : Buffer.from(s, "utf8").toString("base64");
  return bin.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64decode = (code) => {
  const b64 = String(code).replace(/-/g, "+").replace(/_/g, "/");
  return typeof atob === "function" ? decodeURIComponent(escape(atob(b64)))
    : Buffer.from(b64, "base64").toString("utf8");
};
/* Share format stays a JSON array of [id, price] pairs; a pinned favorite
   adds a third element `1`. Old links decode unchanged, and old clients
   reading a new link ignore the flag and show the same (favorites-first)
   order — backward compatible both ways. */
export function encodeShowcase(cards) {
  const payload = JSON.stringify((cards || []).slice(0, 32).map((c) => {
    const pair = [c.id, cleanPrice(c.price)];
    if (c.favorite) pair.push(1);
    return pair;
  }));
  return b64encode(payload);
}
export function decodeShowcase(code) {
  try {
    const payload = JSON.parse(b64decode(code));
    if (!Array.isArray(payload)) return null;
    const seen = new Set(), out = [];
    for (const e of payload) {
      if (!Array.isArray(e) || !cleanId(e[0]) || seen.has(e[0])) continue;
      seen.add(e[0]);
      out.push({ id: e[0], price: cleanPrice(e[1]), favorite: e[2] === 1 });
      if (out.length >= 32) break;
    }
    return out;
  } catch { return null; }
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOFan = {
    WISHLIST_CAP, FAVORITES_CAP, sanitizeWishlist, wishlistHas, toggleWishlist, removeWishlist,
    sanitizeFavorites, toggleFavorite, annotatePulls, CELEBRATION_TIERS,
    celebrationTier, celebrationPlan, setCompletion, orderShowcase,
    encodeShowcase, decodeShowcase,
  };
}
