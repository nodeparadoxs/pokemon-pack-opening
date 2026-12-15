/* Card-value rules shared by the Worker (leaderboard, authoritative) and mirrored in app.js.
   1. Ceilings: commons/uncommons can't be worth more than a few dollars, whatever finish.
      TCGplayer reverse-holo "market" prices for old commons are thin (one or two listings)
      and had inflated EX-era commons to $40-$90 (Hidden Legends Plusle $76.55).
   2. Floors: a card with no market price at all is worth a rarity-based amount, never blank. */
/* What the shop pays when a player sells a card: 88% of market value. */
export const SELL_RATE = 0.88;
export const VINTAGE_SET = /^(base|gym|neo|si|lc|ecard)\d*$/;

export function lowRarityKind(rarity) {
  const r = String(rarity || "").toLowerCase().trim();
  if (r === "common" || r === "one diamond") return "common";
  if (r === "uncommon" || r === "two diamond") return "uncommon";
  return null;
}
/* Highest value a Common/Uncommon can have. WOTC-era sets get more headroom (a Base Set
   Pikachu common is a real $8 card); a 1st Edition print may be worth 3x. */
export function rarityCeiling(rarity, setId, firstEdition) {
  const k = lowRarityKind(rarity);
  if (!k) return Infinity;
  const vint = VINTAGE_SET.test(String(setId || ""));
  let cap = k === "common" ? (vint ? 8 : 3) : (vint ? 12 : 5);
  if (firstEdition) cap *= 3;
  return cap;
}
export function capLowRarity(price, rarity, setId, firstEdition) {
  if (price == null) return price;
  const c = rarityCeiling(rarity, setId, firstEdition);
  return price > c ? c : price;
}
/* Value of a card that has no market listing, by rarity tier (tier numbers match app.js tier()). */
export function unpricedFloor(t) {
  if (t >= 90) return 25;
  if (t >= 80) return 12;
  if (t >= 78) return 8;
  if (t >= 70) return 2.5;
  if (t >= 40) return 0.6;
  return 0.25;
}
/* Digital-only TCG Pocket cards kept in old saves. */
export function pocketValue(t) { return t >= 95 ? 1 : t >= 85 ? 0.5 : t >= 70 ? 0.25 : 0.1; }
export const isDigitalSetId = (id) => /^(A\d|B\d)/.test(String(id || ""));
