import test from "node:test";
import assert from "node:assert/strict";
import { MONETIZE, cardSearchQuery, cardTcgplayerUrl, cardEbayUrl, affiliateActive } from "../shared/monetize.js";

const plain = { ...MONETIZE, tcgplayerAffiliateBase: "", ebayCampaignId: "" };

test("config points the coffee link at Michael's page", () => {
  assert.equal(MONETIZE.buyMeACoffeeUrl, "https://buymeacoffee.com/knowlogic");
});

test("plain TCGplayer / eBay search URLs for an exact card", () => {
  const card = { name: "Snorlax", localId: "11" };
  assert.equal(cardSearchQuery(card, { name: "Jungle" }), "Snorlax Jungle 11");
  assert.equal(cardTcgplayerUrl(card, { name: "Jungle" }, {}, plain),
    "https://www.tcgplayer.com/search/pokemon/product?q=Snorlax%20Jungle%2011&view=grid");
  assert.equal(cardEbayUrl(card, { name: "Jungle" }, {}, plain),
    "https://www.ebay.com/sch/i.html?_nkw=Snorlax%20Jungle%2011%20pokemon%20card");
});

test("special characters in card names are encoded, not lost", () => {
  const mime = cardTcgplayerUrl({ name: "Mr. Mime", localId: "6" }, { name: "Jungle" }, {}, plain);
  assert.equal(new URL(mime).searchParams.get("q"), "Mr. Mime Jungle 6");
  const nido = cardEbayUrl({ name: "Nidoran♂", localId: "55" }, { name: "Base Set" }, {}, plain);
  assert.ok(nido.includes("%E2%99%82"), nido);
  assert.equal(new URL(nido).searchParams.get("_nkw"), "Nidoran♂ Base Set 55 pokemon card");
  const ff = cardTcgplayerUrl({ name: "Farfetch'd", localId: "27" }, "Base Set", {}, plain);
  assert.equal(new URL(ff).searchParams.get("q"), "Farfetch'd Base Set 27");
  const amp = cardEbayUrl({ name: "Pikachu & Zekrom GX", localId: "33" }, { name: "Team Up" }, {}, plain);
  assert.equal(new URL(amp).searchParams.get("_nkw"), "Pikachu & Zekrom GX Team Up 33 pokemon card");
});

test("promo vault uses the promo's own set name; 1st Edition is added when known", () => {
  assert.equal(cardSearchQuery({ name: "Mew", localId: "8", setId: "basep" }, { id: "promovault", name: "Promo Vault" }, { setName: "Wizards Black Star" }),
    "Mew Wizards Black Star 8");
  assert.equal(cardSearchQuery({ name: "Charizard", localId: "4" }, { name: "Base Set" }, { firstEdition: true }),
    "Charizard Base Set 4 1st Edition");
});

test("affiliate params are injected only when IDs are set", () => {
  const card = { name: "Charizard", localId: "4" };
  const set = { name: "Base Set" };
  assert.equal(affiliateActive(plain), false);
  assert.ok(!cardTcgplayerUrl(card, set, {}, plain).includes("partner.tcgplayer"));
  assert.ok(!cardEbayUrl(card, set, {}, plain).includes("campid"));

  const tcg = { ...plain, tcgplayerAffiliateBase: "https://partner.tcgplayer.com/c/111/222/333" };
  const u = cardTcgplayerUrl(card, set, {}, tcg);
  assert.ok(u.startsWith("https://partner.tcgplayer.com/c/111/222/333?u="), u);
  assert.equal(decodeURIComponent(u.split("?u=")[1]), cardTcgplayerUrl(card, set, {}, plain));
  const tcg2 = { ...plain, tcgplayerAffiliateBase: "https://partner.tcgplayer.com/c/111/222/333?u=" };
  assert.equal(cardTcgplayerUrl(card, set, {}, tcg2), u);
  assert.equal(affiliateActive(tcg), true);

  const eb = { ...plain, ebayCampaignId: "5338999999" };
  const e = new URL(cardEbayUrl(card, set, {}, eb));
  assert.equal(e.searchParams.get("_nkw"), "Charizard Base Set 4 pokemon card");
  assert.equal(e.searchParams.get("campid"), "5338999999");
  assert.equal(e.searchParams.get("mkrid"), "711-53200-19255-0");
  assert.equal(e.searchParams.get("mkcid"), "1");
  assert.equal(e.searchParams.get("mkevt"), "1");
  assert.equal(affiliateActive(eb), true);
});

test("missing card fields still produce a valid search", () => {
  assert.equal(cardSearchQuery({}, null), "");
  assert.doesNotThrow(() => new URL(cardTcgplayerUrl({ name: "Pikachu" }, null, {}, plain)));
});
