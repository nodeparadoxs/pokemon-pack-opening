import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MONETIZE, cardSearchQuery, cardTcgplayerUrl, cardEbayUrl, affiliateActive, buyLinksEnabled } from "../shared/monetize.js";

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

test("Buy real card links are switched off by default; coffee is unaffected", () => {
  assert.equal(MONETIZE.buyLinksEnabled, false);
  assert.equal(buyLinksEnabled(), false);
  assert.equal(buyLinksEnabled({ ...MONETIZE, buyLinksEnabled: true }), true);
  // only a literal true turns them on
  assert.equal(buyLinksEnabled({ ...MONETIZE, buyLinksEnabled: "true" }), false);
  assert.equal(buyLinksEnabled({ ...MONETIZE, buyLinksEnabled: undefined }), false);
  assert.equal(MONETIZE.buyMeACoffeeUrl, "https://buymeacoffee.com/knowlogic");
});

test("URL helpers still build card links while the links are hidden (ready to re-enable)", () => {
  const card = { name: "Charizard", localId: "4" };
  assert.equal(buyLinksEnabled(), false);
  assert.equal(cardTcgplayerUrl(card, { name: "Base Set" }, {}, plain),
    "https://www.tcgplayer.com/search/pokemon/product?q=Charizard%20Base%20Set%204&view=grid");
  assert.equal(cardEbayUrl(card, { name: "Base Set" }, {}, plain),
    "https://www.ebay.com/sch/i.html?_nkw=Charizard%20Base%20Set%204%20pokemon%20card");
  const src = readFileSync(new URL("../shared/monetize.js", import.meta.url), "utf8");
  assert.match(src, /buyLinksEnabled, affiliateActive/); // exposed to the browser as window.PPOMonetize.buyLinksEnabled
});

test("every Buy real card entry point goes through the flag, and coffee stays in the page", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  // the single renderer bails out when the flag is off, before any markup is built
  const fn = app.slice(app.indexOf("function buyLinksHTML("), app.indexOf("function initMonetize("));
  assert.match(fn, /if \(!M\.buyLinksEnabled \|\| !M\.buyLinksEnabled\(\)\) return "";/);
  assert.ok(fn.indexOf("buyLinksEnabled()") < fn.indexOf("buy-lbl"));
  // every place that shows buy links uses that renderer (reveal, summary, best pulls, best hits, binder, showcase)
  const calls = app.match(/\$\{buyLinksHTML\(/g) || [];
  assert.equal(calls.length, 6);
  assert.doesNotMatch(html, /buy-lbl|class="buy-link"/);
  // footer affiliate disclosure only shows while buy links are enabled, and its empty wrapper is hidden otherwise
  assert.match(app, /showDisclosure = M\.affiliateActive\(\) && !!\(M\.buyLinksEnabled && M\.buyLinksEnabled\(\)\)/);
  assert.match(app, /wrap\.hidden = true/);
  // Buy me a coffee: footer bubble above the disclaimer + More menu link, untouched
  assert.match(html, /<a class="coffee-bubble" data-coffee href="https:\/\/buymeacoffee\.com\/knowlogic"[^>]*><span class="coffee-heart" aria-hidden="true">❤️<\/span> Buy me a coffee<\/a>/);
  assert.match(html, /<a class="more-coffee" data-coffee href="https:\/\/buymeacoffee\.com\/knowlogic"[^>]*>☕ Buy me a coffee<\/a>/);
  // main moved the coffee bubble above the SEO/FAQ block (176578a); it must still sit in the page, before that block
  assert.ok(html.indexOf('class="coffee-bubble"') > 0);
  assert.ok(html.indexOf('class="coffee-bubble"') < html.indexOf('<section class="seo-faq"'));
});
