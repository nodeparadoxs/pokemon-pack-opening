/* Free Market rules shared by the browser, the Worker, and the Node tests.
   Pure logic only: price bands, tax, expiry, sorting/filtering, and the
   TCGdex price extraction used to value a Wanted card server-side.

   Economy guards (Christmas leaderboard is live until Dec 25):
     - every price (sale, auction start/bid, wanted) must sit inside
       [50%, 250%] of the card's market value, so the market can't be used
       to gift value in either direction (overpay a friend / dump a chase
       card for a cent);
     - 5% tax is burned on every completed trade;
     - escrow everywhere: listed cards and wanted/bid money leave the
       owner's save until the trade settles or is cancelled/expired. */
import { cleanGrade } from "./grading.js";
export const MARKET_TAX_RATE = 0.05;
export const MARKET_MIN_RATIO = 0.5;
export const MARKET_MAX_RATIO = 2.5;
export const MARKET_SALE_TTL_MS = 7 * 86400000;
export const MARKET_WANT_TTL_MS = 7 * 86400000;
export const MARKET_AUCTION_TTL_MS = 24 * 3600000;
export const MARKET_MAX_ACTIVE = 30;      // open listings+wants per player
export const MARKET_MIN_BID_STEP = 0.05;  // auctions must move by at least this
export const MARKET_OFFER_TTL_MS = 24 * 3600000; // request-to-buy offers live 24h
export const MARKET_OFFER_MIN_ASK_RATIO = 0.5;   // offers start at 50% of the ask
export const MARKET_KINDS = ["sale", "auction"];

export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/* Seller proceeds after the 5% burn. Tax is rounded up to the cent so the
   burn never rounds away on small sales. */
export function marketProceeds(price) {
  const p = round2(price);
  const tax = Math.ceil(p * MARKET_TAX_RATE * 100) / 100;
  return { price: p, tax: round2(tax), proceeds: round2(p - tax) };
}

/* Allowed price band for a card worth `value`. The floor is also at least
   one cent so bulk commons can still trade. */
export function priceBand(value) {
  const v = round2(value);
  return {
    value: v,
    min: Math.max(0.01, round2(v * MARKET_MIN_RATIO)),
    max: Math.max(0.01, round2(v * MARKET_MAX_RATIO)),
  };
}
export function validateMarketPrice(price, value) {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) return { error: "Enter a price above $0." };
  if (Math.abs(p - round2(p)) > 0.0001) return { error: "Prices go to the cent — two decimals max." };
  const band = priceBand(value);
  if (round2(p) < band.min)
    return { error: `Too cheap — the floor for this card is $${band.min.toFixed(2)} (50% of its $${band.value.toFixed(2)} market value). The band stops value-gifting.` };
  if (round2(p) > band.max)
    return { error: `Too steep — the cap for this card is $${band.max.toFixed(2)} (250% of its $${band.value.toFixed(2)} market value).` };
  return { price: round2(p), ...band };
}
/* Next minimum bid: current bid + max(5¢, 2% rounded up to the cent),
   never above the 250% cap. Returns null when the cap is already hit. */
export function minNextBid(currentBid, value) {
  const band = priceBand(value);
  const cur = round2(currentBid);
  if (cur >= band.max) return null;
  const step = Math.max(MARKET_MIN_BID_STEP, Math.ceil(cur * 0.02 * 100) / 100);
  return Math.min(band.max, round2(cur + step));
}
export function validateBid(amount, currentBid, value) {
  const a = Number(amount);
  if (!Number.isFinite(a) || a <= 0) return { error: "Enter a bid above $0." };
  if (Math.abs(a - round2(a)) > 0.0001) return { error: "Bids go to the cent — two decimals max." };
  const band = priceBand(value);
  if (round2(a) > band.max)
    return { error: `Bids cap at $${band.max.toFixed(2)} (250% of market value).` };
  const min = minNextBid(currentBid, value);
  if (min == null) return { error: "This auction is already at the price cap." };
  if (round2(a) < min) return { error: `Bid at least $${min.toFixed(2)} to take the lead.` };
  return { amount: round2(a), ...band };
}

export const marketExpiry = (kind, t) =>
  t + (kind === "auction" ? MARKET_AUCTION_TTL_MS : kind === "want" ? MARKET_WANT_TTL_MS
    : kind === "offer" ? MARKET_OFFER_TTL_MS : MARKET_SALE_TTL_MS);

/* Request-to-buy offer on a FOR SALE listing: at least 50% of the ask,
   never above the ask (that's what BUY NOW is for), and still inside the
   global 50-250% of market-value band so offers can't gift value. */
export function offerBand(ask, value) {
  const band = priceBand(value);
  if (ask == null) // chat request-to-buy: no ask, global value band only
    return { ask: null, value: band.value, min: Math.max(band.min, 0.01), max: band.max };
  return { ask: round2(ask), value: band.value,
    min: Math.max(band.min, round2(ask * MARKET_OFFER_MIN_ASK_RATIO), 0.01),
    max: Math.min(round2(ask), band.max) };
}
export function validateOffer(amount, ask, value) {
  const a = Number(amount);
  if (!Number.isFinite(a) || a <= 0) return { error: "Enter an offer above $0." };
  if (Math.abs(a - round2(a)) > 0.0001) return { error: "Offers go to the cent — two decimals max." };
  const band = offerBand(ask, value);
  if (band.min > band.max)
    return { error: "This listing's price leaves no room for an offer — BUY NOW or pass." };
  if (round2(a) < band.min)
    return { error: band.ask != null
      ? `Too low — offers start at $${band.min.toFixed(2)} (50% of the $${band.ask.toFixed(2)} ask, and at least 50% of market value).`
      : `Too low — offers start at $${band.min.toFixed(2)} (50% of its $${band.value.toFixed(2)} market value).` };
  if (round2(a) > band.max)
    return { error: band.ask != null
      ? `Offers cap at the $${band.max.toFixed(2)} ask — use BUY NOW to take it instantly.`
      : `Offers cap at $${band.max.toFixed(2)} (250% of market value).` };
  return { amount: round2(a), ...band };
}

/* Browse filtering/sorting, shared so client and server agree. Rows carry
   {cardName, setId, era, price, createdAt, expiresAt, value}. */
export function filterListings(rows, { q = "", setId = "", era = "", sort = "newest" } = {}) {
  const needle = String(q || "").trim().toLowerCase();
  let out = (rows || []).filter((r) =>
    (!needle || String(r.cardName || "").toLowerCase().includes(needle)) &&
    (!setId || r.setId === setId) &&
    (!era || r.era === era));
  const by = {
    newest: (a, b) => b.createdAt - a.createdAt,
    ending: (a, b) => a.expiresAt - b.expiresAt,
    "price-asc": (a, b) => a.price - b.price,
    "price-desc": (a, b) => b.price - a.price,
    deal: (a, b) => (a.price / Math.max(0.01, a.value)) - (b.price / Math.max(0.01, b.value)),
  };
  out = out.slice().sort(by[sort] || by.newest);
  return out;
}

/* Sanitize a card snapshot coming out of a save / request body into the
   shape the market stores. Returns null when it isn't a usable card. */
export function cleanMarketCard(c) {
  if (!c || typeof c !== "object") return null;
  const id = String(c.id || "").slice(0, 60);
  const name = String(c.name || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80);
  const setId = String(c.setId || "").slice(0, 40);
  if (!id || !name || !setId) return null;
  const image = typeof c.image === "string" && /^https:\/\/(assets\.tcgdex\.net|tcgplayer-cdn\.tcgplayer\.com|images\.pokemontcg\.io)\//.test(c.image)
    ? c.image.slice(0, 300) : null;
  return {
    uid: typeof c.uid === "string" ? c.uid.slice(0, 80) : null,
    id, name, setId,
    localId: String(c.localId || "").slice(0, 20),
    rarity: String(c.rarity || "").slice(0, 60),
    image,
    price: c.price == null ? null : (Number.isFinite(Number(c.price)) ? round2(c.price) : null),
    finish: ["normal", "holo", "reverse"].includes(c.finish) ? c.finish : "normal",
    firstEdition: !!c.firstEdition,
    grade: cleanGrade(c.grade), // PPO slab travels with the card (null = raw)
    ts: Number(c.ts) || null,
  };
}

/* Extract a USD market price from a TCGdex card detail payload (the same
   source the client prices pulls from). TCGplayer marketPrice for the exact
   finish/edition is the price; the only clamp is the thin-listing outlier
   rule (market > 3x its own mid and > $50 -> mid). Cardmarket is a fill
   for when TCGplayer has no price, never a cap — its trend/trend-holo
   fields don't split prints reliably (Southern Islands Mew: trend EUR1034
   vs trend-holo EUR72 for the same reverse foil). */
export function priceFromCardDetail(detail, finish = "normal", firstEdition = false) {
  if (!detail || typeof detail !== "object") return null;
  let vs = Array.isArray(detail.variants_detailed) ? detail.variants_detailed : [];
  if (!vs.some((v) => v && v.pricing) && detail.pricing) vs = [...vs, { type: "card", pricing: detail.pricing }];
  const want = firstEdition
    ? (finish === "holo" ? ["1st-edition-holofoil", "1stEditionHolofoil"] : ["1st-edition", "1stEditionNormal"])
    : finish === "holo" ? ["unlimited-holofoil", "holofoil"]
    : finish === "reverse" ? ["reverseHolofoil", "reverse-holofoil", "normal"]
    : ["unlimited", "normal"];
  let price = null, cm = null;
  for (const v of vs) {
    const pr = (v && v.pricing) || {};
    if (pr.cardmarket && cm == null) {
      const c = pr.cardmarket;
      /* Foil fill: whichever of trend/trend-holo actually describes the foil
         product (they swap roles on foil-only prints). Plain fill: never
         above the holo trend (thin plain trend on holo-only products). */
      const trend = finish === "normal" && !firstEdition
        ? (c["trend-holo"] > 0 && (c.trend ?? c.avg) != null
            ? Math.min(c.trend ?? c.avg, c["trend-holo"]) : (c.trend ?? c.avg))
        : Math.max(c.trend || 0, c["trend-holo"] || 0, c.avg || 0) || null;
      if (trend != null && Number(trend) > 0) cm = Number(trend) * 1.08;
    }
    if (price == null && pr.tcgplayer) {
      for (const w of want) {
        const x = pr.tcgplayer[w];
        if (x && x.marketPrice != null && Number(x.marketPrice) > 0) {
          const mp = Number(x.marketPrice), mid = Number(x.midPrice) || 0;
          price = mid > 0 && mp > 3 * mid && mp > 50 ? mid : mp;
          break;
        }
      }
    }
  }
  if (price == null) price = cm;
  return price != null && price > 0 ? round2(price) : null;
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOMarket = { MARKET_TAX_RATE, MARKET_MIN_RATIO, MARKET_MAX_RATIO, MARKET_SALE_TTL_MS,
    MARKET_WANT_TTL_MS, MARKET_AUCTION_TTL_MS, MARKET_OFFER_TTL_MS, MARKET_MAX_ACTIVE, round2,
    marketProceeds, priceBand, validateMarketPrice, minNextBid, validateBid, offerBand,
    validateOffer, marketExpiry, filterListings, cleanMarketCard, priceFromCardDetail };
}

/* A stale device must never overwrite a save that contains market trades
   it hasn't seen: if the current cloud save carries txn markers the
   incoming snapshot lacks, the upload is a trade rollback. */
export function missingMarketTxns(currentData, incomingData) {
  const txnsOf = (data) => {
    try {
      const snap = JSON.parse(data || "{}");
      const raw = snap && snap.keys && snap.keys["ppo-adventure-v1"];
      const adv = typeof raw === "string" ? JSON.parse(raw) : raw;
      return adv && adv.marketTxns && typeof adv.marketTxns === "object"
        ? Object.keys(adv.marketTxns) : [];
    } catch { return []; }
  };
  const incoming = new Set(txnsOf(incomingData));
  return txnsOf(currentData).filter((k) => !incoming.has(k));
}
