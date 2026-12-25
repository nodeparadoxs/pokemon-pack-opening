/* Monetization links shared by the browser (window.PPOMonetize).
   Everything is configured here; nothing else in the site hard-codes these URLs.

   "Buy real card" links are plain TCGplayer / eBay search links for the exact card
   until affiliate IDs are pasted in below. Once an ID is set, every link carries it
   automatically and a short affiliate disclosure is shown next to the links.

   buyLinksEnabled (below) turns every "Buy real card" link on the site on or off. It is
   currently false: the links are hidden, but all the affiliate code stays in place. */

export const MONETIZE = {
  buyMeACoffeeUrl: "https://buymeacoffee.com/knowlogic",

  // Master switch for the "Buy real card" (TCGplayer / eBay) links everywhere on the site.
  // false = no buy-card links and no affiliate disclosure are rendered (the URL helpers below
  // keep working, so flipping this to true brings every link back). Buy me a coffee is unaffected.
  buyLinksEnabled: false,

  // TCGplayer affiliate program (runs on Impact). Once approved, Impact gives you a
  // tracking link that looks like  https://partner.tcgplayer.com/c/1234567/987654/5678
  // Paste that tracking link here (with or without a trailing "?u="). Leave "" for plain links.
  tcgplayerAffiliateBase: "",

  // eBay Partner Network. Once approved, paste your numeric campaign ID (campid), e.g. "5338123456".
  // Leave "" for plain links.
  ebayCampaignId: "",
  // eBay Partner Network rotation ID for ebay.com search links (US). Normally leave as is.
  ebayRotationId: "711-53200-19255-0",
};

export const AFFILIATE_DISCLOSURE = "Affiliate links: we may earn a small commission if you buy, at no extra cost to you.";

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/* Card names keep their printed symbols (Mr. Mime, Nidoran♂, Farfetch'd, Pikachu ★); only
   whitespace is normalised. encodeURIComponent handles the rest. */
export function cardSearchQuery(card, set, opts = {}) {
  const c = card || {};
  const parts = [clean(c.name)];
  let setName = typeof set === "string" ? clean(set) : clean(set && set.name);
  if (opts.setName) setName = clean(opts.setName);
  if (setName && setName.toLowerCase() !== "promo vault") parts.push(setName);
  const num = clean(c.localId ?? c.number);
  if (num) parts.push(num);
  if (opts.firstEdition) parts.push("1st Edition");
  return parts.filter(Boolean).join(" ");
}

/* Whether the "Buy real card" links should be rendered at all. */
export function buyLinksEnabled(cfg = MONETIZE) {
  return cfg.buyLinksEnabled === true;
}

export function affiliateActive(cfg = MONETIZE) {
  return !!(clean(cfg.tcgplayerAffiliateBase) || clean(cfg.ebayCampaignId));
}

export function cardTcgplayerUrl(card, set, opts = {}, cfg = MONETIZE) {
  const q = cardSearchQuery(card, set, opts);
  const dest = "https://www.tcgplayer.com/search/pokemon/product?q=" + encodeURIComponent(q) + "&view=grid";
  const base = clean(cfg.tcgplayerAffiliateBase);
  if (!base) return dest;
  if (/[?&]u=$/.test(base)) return base + encodeURIComponent(dest);
  return base + (base.includes("?") ? "&" : "?") + "u=" + encodeURIComponent(dest);
}

export function cardEbayUrl(card, set, opts = {}, cfg = MONETIZE) {
  const q = cardSearchQuery(card, set, opts) + " pokemon card";
  let url = "https://www.ebay.com/sch/i.html?_nkw=" + encodeURIComponent(q);
  const camp = clean(cfg.ebayCampaignId);
  if (camp) {
    url += "&mkcid=1&mkrid=" + encodeURIComponent(clean(cfg.ebayRotationId) || "711-53200-19255-0") +
      "&siteid=0&campid=" + encodeURIComponent(camp) + "&customid=&toolid=10001&mkevt=1";
  }
  return url;
}

if (typeof window !== "undefined") {
  window.PPOMonetize = { MONETIZE, AFFILIATE_DISCLOSURE, cardSearchQuery, buyLinksEnabled, affiliateActive, cardTcgplayerUrl, cardEbayUrl };
}


