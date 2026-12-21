/* Rip Battle pure logic, shared by the Worker (authoritative validation),
   the browser (totals / replay), and node tests. No DOM, no fetch. */

export const BATTLE_PACK_COUNTS = [1, 2, 3];
/* Sizes older battles were created with; they can still be finished and viewed. */
export const BATTLE_LEGACY_PACK_COUNTS = [5, 10];
export const BATTLE_MODES = ["same", "own"];
export const BATTLE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const BATTLE_HIT_MIN = 20;      // system chat announces cards at/above this
export const BATTLE_MAX_CARD = 25000;  // mirrors leaderboard single-card ceiling
export const BATTLE_MAX_PACK = 30000;  // sanity ceiling per pack
export const BATTLE_MAX_CARDS_PER_PACK = 12;
export const BATTLE_RESULT_MAX_BYTES = 256 * 1024;

const IMG_OK = /^https:\/\/(assets\.tcgdex\.net|tcgplayer-cdn\.tcgplayer\.com|images\.pokemontcg\.io|tcg\.pokemon\.com)\//;
const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
  .replace(/\s+/g, " ").trim().slice(0, max);
const round2 = (n) => Math.round(n * 100) / 100;

/* Guest display names: 2–20 chars, letters/numbers/space/_ . - only.
   Profanity screening (usernameIsClean) is applied by the caller. */
export function validBattleName(name) {
  const n = clean(name, 40);
  if (n.length < 2 || n.length > 20) return "Names are 2–20 characters.";
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.\-]*$/u.test(n)) return "Names can use letters, numbers, spaces, _ . or -.";
  return null;
}
export const cleanBattleName = (name) => clean(name, 20);

export function packTotal(pack) {
  return round2((pack && Array.isArray(pack.cards) ? pack.cards : [])
    .reduce((a, c) => a + (Number(c && c.value) || 0), 0));
}
export function battleTotal(packs) {
  return round2((Array.isArray(packs) ? packs : []).reduce((a, p) => a + packTotal(p), 0));
}
/* "creator" | "opponent" | "draw" from the two server-recomputed totals. */
export function battleWinner(creatorTotal, opponentTotal) {
  const a = round2(Number(creatorTotal) || 0), b = round2(Number(opponentTotal) || 0);
  if (a === b) return "draw";
  return a > b ? "creator" : "opponent";
}

/* Validate + normalize a submitted result. packs: [{setId, cards:[{id,name,
   image,rarity,value}]}]. expectedSetId (the set this player committed to)
   must match every pack. Totals are recomputed here from card values —
   a client-sent total is never trusted. */
export function validateBattleResult(packs, { packCount, expectedSetId } = {}) {
  if (!BATTLE_PACK_COUNTS.includes(packCount) && !BATTLE_LEGACY_PACK_COUNTS.includes(packCount)) return { error: "Bad pack count." };
  if (!Array.isArray(packs) || packs.length !== packCount)
    return { error: `This battle is ${packCount} pack${packCount === 1 ? "" : "s"} — submit exactly that many.` };
  let bytes = 0;
  try { bytes = JSON.stringify(packs).length; } catch { return { error: "Result isn't valid JSON." }; }
  if (bytes > BATTLE_RESULT_MAX_BYTES) return { error: "Result is too large." };
  const out = [];
  for (const pack of packs) {
    if (!pack || typeof pack !== "object") return { error: "Malformed pack." };
    const setId = clean(pack.setId, 40);
    if (!setId) return { error: "Pack is missing its set." };
    if (expectedSetId && setId !== expectedSetId)
      return { error: "Every pack must come from the booster you confirmed." };
    if (!Array.isArray(pack.cards) || !pack.cards.length || pack.cards.length > BATTLE_MAX_CARDS_PER_PACK)
      return { error: "A pack has the wrong number of cards." };
    const cards = [];
    for (const c of pack.cards) {
      if (!c || typeof c !== "object") return { error: "Malformed card." };
      const value = Number(c.value);
      if (!Number.isFinite(value) || value < 0 || value > BATTLE_MAX_CARD)
        return { error: "A card value is out of range." };
      const image = typeof c.image === "string" && c.image.length < 300 && IMG_OK.test(c.image) ? c.image : null;
      cards.push({
        id: clean(c.id, 60), name: clean(c.name, 80) || "Card",
        image, rarity: clean(c.rarity, 40), value: round2(value),
      });
      if (!cards[cards.length - 1].id) return { error: "A card is missing its id." };
    }
    const total = packTotal({ cards });
    if (total > BATTLE_MAX_PACK) return { error: "A pack total is out of range." };
    out.push({ setId, cards, total });
  }
  return { packs: out, total: battleTotal(out) };
}

/* System-chat good hits for one player's result: every card >= $20
   (biggest first, capped so a 10-pack heater can't flood chat); if they
   pulled nothing that big, their single best card still gets announced. */
export function battleHitAnnouncements(packs, cap = 10) {
  const all = [];
  (Array.isArray(packs) ? packs : []).forEach((pack, i) => {
    for (const c of (pack && pack.cards) || []) all.push({ ...c, pack: i + 1 });
  });
  if (!all.length) return [];
  const hits = all.filter((c) => Number(c.value) >= BATTLE_HIT_MIN)
    .sort((a, b) => b.value - a.value).slice(0, cap);
  if (hits.length) return hits;
  return [all.slice().sort((a, b) => b.value - a.value)[0]];
}

/* Sequential one-pack-at-a-time reveal: given each pack's card count and a
   total number of revealed cards, where are we? Cards reveal in order, pack 1
   first. Landing exactly on a pack boundary (and not the last pack) means
   that pack is fully shown and the player taps "Next pack" to move on. */
export function battleSequentialReveal(packLengths, totalRevealed) {
  const lengths = (Array.isArray(packLengths) ? packLengths : []).map((n) => Math.max(0, n | 0));
  const cap = lengths.reduce((a, n) => a + n, 0);
  let left = Math.max(0, Math.min(cap, Math.floor(Number(totalRevealed) || 0)));
  const revealed = left;
  for (let i = 0; i < lengths.length; i++) {
    if (left <= lengths[i]) return { pack: i, shown: left, revealed };
    left -= lengths[i];
  }
  return { pack: Math.max(0, lengths.length - 1), shown: lengths[lengths.length - 1] || 0, revealed };
}

/* Normalize a saved arena state to {packs, pack, shown, sent}. The old arena
   flipped one row across every pack at once and saved {packs, row, flipped,
   sent} (row = rows already flipped past, flipped = current row face up), so
   each pack had row + (flipped ? 1 : 0) cards revealed. Convert that to the
   same total card count mapped onto sequential pack-by-pack reveal — packs
   themselves are untouched, so nobody rerolls mid-battle. `sent` (progress
   already reported) is preserved; the new revealed total is a card count,
   which is >= the old row count the server last saw, so progress never reads
   as stale. Returns null when there are no saved packs. */
export function battleMigrateArenaState(state) {
  if (!state || !Array.isArray(state.packs) || !state.packs.length) return null;
  const packs = state.packs;
  const lengths = packs.map((p) => (p && Array.isArray(p.cards) ? p.cards.length : 0));
  const sent = Math.max(0, state.sent | 0);
  if (typeof state.pack === "number" || typeof state.shown === "number") {
    const pack = Math.max(0, Math.min(packs.length - 1, state.pack | 0));
    const shown = Math.max(0, Math.min(lengths[pack] || 0, state.shown | 0));
    return { packs, pack, shown, sent };
  }
  const perPack = Math.max(0, (state.row | 0) + (state.flipped ? 1 : 0));
  const total = lengths.reduce((a, n) => a + Math.min(perPack, n), 0);
  const { pack, shown } = battleSequentialReveal(lengths, total);
  return { packs, pack, shown, sent };
}

/* Card-pad display split: "good" cards lie face-up on the pad, the rest go
   in the bulk pile. Good = worth at least $2, or a high-rarity pull (tier
   >= 85, the same rarity bar battleIsHit uses in the browser) even when the
   market price is low. tierOf(rarity) is injected because the rarity table
   lives in app.js; without it only the value bar applies. A typical modern
   pack puts 1–3 cards on the pad. Good cards sort biggest-first for the
   showcase row; bulk keeps reveal order (pile top = most recent). */
export const BATTLE_PAD_GOOD_MIN = 2;
export const BATTLE_PAD_GOOD_TIER = 85;
export function battlePadSplit(cards, tierOf) {
  const list = Array.isArray(cards) ? cards : [];
  const good = [], bulk = [];
  for (const c of list) {
    const v = Number(c && c.value) || 0;
    const t = typeof tierOf === "function" ? Number(tierOf(c && c.rarity)) || 0 : 0;
    (v >= BATTLE_PAD_GOOD_MIN || t >= BATTLE_PAD_GOOD_TIER ? good : bulk).push(c);
  }
  good.sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0));
  return {
    good, bulk,
    goodTotal: round2(good.reduce((a, c) => a + (Number(c.value) || 0), 0)),
    bulkTotal: round2(bulk.reduce((a, c) => a + (Number(c.value) || 0), 0)),
  };
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOBattle = { BATTLE_PACK_COUNTS, BATTLE_MODES, BATTLE_TTL_MS, BATTLE_HIT_MIN,
    BATTLE_PAD_GOOD_MIN, BATTLE_PAD_GOOD_TIER, battlePadSplit,
    validBattleName, cleanBattleName, packTotal, battleTotal, battleWinner,
    validateBattleResult, battleHitAnnouncements, battleSequentialReveal, battleMigrateArenaState };
}
