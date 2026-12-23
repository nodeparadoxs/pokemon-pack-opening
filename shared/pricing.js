/* Card-value rules shared by the Worker (leaderboard, authoritative) and mirrored in app.js.

   Pricing philosophy (2026-12-23, Michael flagged Southern Islands reverse Mew
   showing $8 against a $694.68 TCGplayer market, and 1st Edition Jungle
   Snorlax showing its $368 mid instead of its $560 market):
   TCGplayer marketPrice for the exact finish/edition IS the price. Caps only
   exist for demonstrably thin/broken data, never to second-guess a real market.

   1. Foil finishes (reverse/holo) have NO rarity ceiling. A Common-rarity
      reverse foil is a different product from the plain common — Southern
      Islands Mew ($695), Legendary Collection reverses ($100-$1,500+), and
      EX-era reverse commons ($15-$220, verified live 2026-12-23) are real
      markets. Thin spikes are caught at pricing time by the market-vs-mid
      outlier clamp in app.js / shared/market.js, not by rarity.
   2. Southern Islands / Legendary Collection / e-Card are exempt entirely:
      every card in them is a special print, whatever its printed rarity.
   3. The remaining ceiling is a backstop for plain (normal-finish)
      commons/uncommons whose price has NO corroboration (mid price or
      Cardmarket nowhere near it) — that shape is a data glitch or a finish
      mix-up, not a market. A corroborated price always passes.
   4. Floors: a card with no market price at all is worth a rarity-based
      amount, never blank. */
/* What the shop pays when a player sells a card: 88% of market value. */
export const SELL_RATE = 0.88;
export const VINTAGE_SET = /^(base|gym|neo|si|lc|ecard)\d*$/;
/* Sets where printed rarity says nothing about value (special prints only). */
export const CEILING_EXEMPT_SET = /^(si|lc|ecard)\d*$/;

export function lowRarityKind(rarity) {
  const r = String(rarity || "").toLowerCase().trim();
  if (r === "common" || r === "one diamond") return "common";
  if (r === "uncommon" || r === "two diamond") return "uncommon";
  return null;
}
/* Backstop ceiling for an UNCORROBORATED normal-finish Common/Uncommon.
   Foil finishes and exempt sets: no ceiling. WOTC-era plain cards get real
   headroom (Base Pikachu, 1st Edition commons); modern plain bulk does not. */
export function rarityCeiling(rarity, setId, firstEdition, finish = "normal") {
  const k = lowRarityKind(rarity);
  if (!k) return Infinity;
  if (finish === "reverse" || finish === "holo") return Infinity;
  if (CEILING_EXEMPT_SET.test(String(setId || ""))) return Infinity;
  const vint = VINTAGE_SET.test(String(setId || ""));
  let cap = k === "common" ? (vint ? 25 : 3) : (vint ? 40 : 5);
  if (firstEdition) cap *= 4;
  return cap;
}
/* `corroborated`: the price was backed by its own mid price or Cardmarket
   at pricing time (or was vetted when the card was pulled and saved).
   Corroborated prices are never capped. */
export function capLowRarity(price, rarity, setId, firstEdition, finish = "normal", corroborated = false) {
  if (price == null || corroborated) return price;
  const c = rarityCeiling(rarity, setId, firstEdition, finish);
  return price > c ? c : price;
}
/* Outlier clamp for a TCGplayer price point: marketPrice is trusted unless
   it wildly exceeds its own mid (thin listing, one absurd ask) — then mid
   is the honest number. Vintage no longer substitutes mid wholesale:
   market $560 / mid $368 (1st Ed Snorlax) is a real market, not an outlier. */
export function saneMarketPrice(marketPrice, midPrice) {
  const mp = Number(marketPrice), mid = Number(midPrice) || 0;
  if (!(mp > 0)) return mp;
  return mid > 0 && mp > 3 * mid && mp > 50 ? mid : mp;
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
