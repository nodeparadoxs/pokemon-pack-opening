/* SEO foundation: robots.txt, sitemap.xml, /sets index and programmatic
   /sets/<slug> landing pages, rendered by the Worker from bundled data
   (data/sets.json + data/pack-stats.json) — no 167 static files to deploy.
   Pages are real content for search engines and humans alike: chase card,
   Adventure pack price / expected value, set facts, related sets, and a
   CTA deep-linking into the simulator preselected on that set (/#set=<id>,
   handled in app.js init). */
import SETS_DATA from "../data/sets.json" with { type: "json" };
import PACK_STATS from "../data/pack-stats.json" with { type: "json" };

export const SITE_ORIGIN = "https://ripbooster.com";
/* Bump when set data / page copy changes materially; feeds sitemap lastmod. */
export const SEO_UPDATED = "2026-12-23";

/* Alternate hosts that must funnel to the canonical domain (301, path+query
   preserved). www is attached as a Worker custom domain and the old
   workers.dev URL is where pre-domain battle/share links point. */
export const ALT_HOSTS = new Set([
  "www.ripbooster.com",
  "pokemon-pack-opening.stuff4rad.workers.dev",
]);

/* Returns a redirect Response for alternate hosts, else null. GET/HEAD get
   a classic 301; other methods get 308 so an API call that still hits the
   old host keeps its method and body instead of being downgraded to GET. */
export function canonicalRedirect(request) {
  const url = new URL(request.url);
  if (!ALT_HOSTS.has(url.hostname)) return null;
  const status = request.method === "GET" || request.method === "HEAD" ? 301 : 308;
  return new Response(null, {
    status,
    headers: { Location: SITE_ORIGIN + url.pathname + url.search,
      "Cache-Control": "public, max-age=86400" },
  });
}

export const slugify = (name) =>
  String(name || "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export const SETS = SETS_DATA;
export const setSlug = (set) => slugify(set.name);
export const SET_BY_SLUG = new Map(SETS.map((s) => [setSlug(s), s]));

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "$" + Number(n).toFixed(2).replace(/\.00$/, "");
const year = (set) => (set.release || "").slice(0, 4);
const isPocket = (set) => /^(A|B)\d/.test(set.id);

export function robotsTxt() {
  return [
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/",
    "",
    `Sitemap: ${SITE_ORIGIN}/sitemap.xml`,
    "",
  ].join("\n");
}

export function sitemapXml() {
  const urls = [
    { loc: SITE_ORIGIN + "/", priority: "1.0", changefreq: "daily" },
    { loc: SITE_ORIGIN + "/sets", priority: "0.9", changefreq: "weekly" },
    ...SETS.map((s) => ({
      loc: `${SITE_ORIGIN}/sets/${setSlug(s)}`, priority: "0.8", changefreq: "weekly",
    })),
    { loc: SITE_ORIGIN + "/faq", priority: "0.7", changefreq: "monthly" },
    { loc: SITE_ORIGIN + "/privacy.html", priority: "0.3", changefreq: "monthly" },
  ];
  const body = urls.map((u) =>
    `  <url><loc>${u.loc}</loc><lastmod>${SEO_UPDATED}</lastmod>` +
    `<changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

const PAGE_CSS = `
*{box-sizing:border-box}body{margin:0;background:#0c0e11;color:#e8ecf1;font:16px/1.6 Inter,system-ui,sans-serif}
a{color:#ffd23f}main{max-width:880px;margin:0 auto;padding:24px 20px 64px}
.brand{font-weight:800;font-size:20px;color:#fff;text-decoration:none}.brand b{color:#ffd23f}
h1{font-size:clamp(28px,5vw,42px);line-height:1.15;margin:28px 0 8px}
h2{margin:36px 0 10px;font-size:22px}.sub{color:#9aa7b4;margin:0 0 20px}
.cta{display:inline-block;background:#ffd23f;color:#111;font-weight:800;padding:14px 26px;border-radius:12px;text-decoration:none;font-size:18px}
.cta:hover{background:#ffdf6b}.stats{display:flex;flex-wrap:wrap;gap:12px;margin:24px 0}
.stat{background:#151a20;border:1px solid #232b34;border-radius:12px;padding:12px 16px;min-width:140px}
.stat b{display:block;font-size:20px}.stat span{color:#9aa7b4;font-size:13px}
.chase{display:flex;gap:20px;flex-wrap:wrap;align-items:flex-start;margin:16px 0}
.chase img{width:220px;border-radius:12px}
.related{display:flex;flex-wrap:wrap;gap:8px;padding:0;list-style:none}
.related a{display:inline-block;background:#151a20;border:1px solid #232b34;border-radius:999px;padding:6px 14px;text-decoration:none;color:#e8ecf1}
.related a:hover{border-color:#ffd23f}
.era h2{margin-bottom:4px}.era ul{columns:2;column-gap:32px;padding-left:18px}
@media(max-width:560px){.era ul{columns:1}}
footer{border-top:1px solid #232b34;margin-top:48px;padding-top:16px;color:#9aa7b4;font-size:14px}`;

function pageShell({ title, description, canonical, ogImage, ogImageAlt, jsonLd, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#0c0e11">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="RipBooster">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
${ogImage ? `<meta property="og:image" content="${esc(ogImage)}">
<meta property="og:image:type" content="image/webp">
<meta property="og:image:width" content="420">
<meta property="og:image:alt" content="${esc(ogImageAlt || title)}">
<meta name="twitter:image" content="${esc(ogImage)}">
<meta name="twitter:image:alt" content="${esc(ogImageAlt || title)}">` : ""}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ""}
<style>${PAGE_CSS}</style>
</head>
<body>
<main>
<a class="brand" href="/">Rip<b>Booster</b></a>
${body}
<footer>
<p>RipBooster is a free fan-made Pokémon pack simulator — open booster packs online from Base Set to Mega Evolution, no real money involved. Not affiliated with Nintendo, Game Freak, or The Pokémon Company. Card data &amp; images from <a href="https://tcgdex.dev" rel="noopener">TCGdex</a>.</p>
<p><a href="/">Open packs free</a> · <a href="/sets">All booster sets</a> · <a href="/faq">FAQ &amp; guides</a> · <a href="/privacy.html">Privacy</a></p>
</footer>
</main>
</body>
</html>
`;
}

export function relatedSets(set, limit = 8) {
  return SETS.filter((s) => s.id !== set.id && s.serie === set.serie).slice(0, limit);
}

export function setPageHtml(set) {
  const slug = setSlug(set);
  const canonical = `${SITE_ORIGIN}/sets/${slug}`;
  const stats = PACK_STATS[set.id] || null;
  const chase = set.chase || null;
  const title = `Open ${set.name} Booster Packs Online Free — RipBooster`;
  const description = stats
    ? `Rip ${set.name} (${year(set)}) Pokémon booster packs free online. Chase the ${chase ? chase.name : "hits"} — Adventure packs ${money(stats.price)}, average pull value ${money(stats.ev)}. Real pull rates, real TCGplayer prices, $500 signup bonus.`
    : `Rip ${set.name} (${year(set)}) Pokémon booster packs free online on RipBooster. Chase the ${chase ? chase.name : "hits"} with real pull rates and real card prices.`;
  const packArt = `${SITE_ORIGIN}/assets/packs/${set.id}.webp`;
  const related = relatedSets(set);
  const odds = stats && Array.isArray(stats.odds) ? stats.odds : [];

  const statCards = [
    stats ? `<div class="stat"><b>${money(stats.price)}</b><span>Adventure pack price</span></div>` : "",
    stats ? `<div class="stat"><b>${money(stats.ev)}</b><span>Average pack value (EV)</span></div>` : "",
    stats ? `<div class="stat"><b>${money(stats.med)}</b><span>Median pack value</span></div>` : "",
    stats ? `<div class="stat"><b>${stats.beat}%</b><span>of packs beat the price</span></div>` : "",
    `<div class="stat"><b>${set.total}</b><span>Cards in set</span></div>`,
    `<div class="stat"><b>${year(set)}</b><span>Release year</span></div>`,
  ].join("");

  const eraSets = SETS.filter((x) => x.serie === set.serie);
  const eraPos = eraSets.findIndex((x) => x.id === set.id) + 1;
  const evRatio = stats ? Math.round((stats.ev / stats.price) * 100) : null;
  const depth = `<p>${esc(set.name)} is set ${eraPos} of ${eraSets.length} in the ${esc(set.serieName)} era on RipBooster, released ${esc(set.release || year(set))} with ${set.total} cards in the checklist${set.official && set.official !== set.total ? ` (${set.official} officially numbered)` : ""}. ${chase ? `Its headline chase is the ${esc(chase.name)}${chase.rarity ? `, a ${esc(chase.rarity)}` : ""} — the pull ${esc(set.name)} rippers are hunting. ` : ""}${stats ? `In Adventure mode a ${esc(set.name)} pack costs ${money(stats.price)} and returns ${money(stats.ev)} in card value on average (${evRatio}% of the price, like real sealed product), with a median pack worth ${money(stats.med)} and ${stats.beat}% of packs beating the price — so most of the value is concentrated in the hits, exactly as it is when you crack a real ${esc(set.name)} booster.` : `Free-play ${esc(set.name)} rips are unlimited, so you can hunt the chase as long as you like.`}${isPocket(set) ? ` ${esc(set.name)} is a Pokémon TCG Pocket set, so its cards are digital-only and priced on rarity rather than a physical market.` : ""}</p>`;

  const body = `
<h1>Open ${esc(set.name)} booster packs online — free</h1>
<p class="sub">${esc(set.serieName)} era · released ${esc(set.release || year(set))} · ${set.total} cards${isPocket(set) ? " · Pokémon TCG Pocket (digital)" : ""}</p>
<p><a class="cta" href="/#set=${esc(set.id)}">🎴 Rip a ${esc(set.name)} pack free</a></p>
<p>RipBooster is a free Pokémon pack opening simulator: tear open ${esc(set.name)} boosters with pull rates modeled on the real set and card values from real TCGplayer market prices. Free-play rips are unlimited; Adventure mode adds a pack shop, daily wheel, grading, trading and a leaderboard — new accounts start with a $500 bonus.</p>
<div class="stats">${statCards}</div>
${depth}
${chase ? `<h2>The chase: ${esc(chase.name)}</h2>
<div class="chase">
${chase.image ? `<img src="${esc(chase.image)}${chase.image.includes("tcgplayer") ? "" : "/high.webp"}" alt="${esc(chase.name)} — ${esc(set.name)} chase card" loading="lazy">` : ""}
<div><p>Every ${esc(set.name)} rip is hunting the <b>${esc(chase.name)}</b> (${esc(chase.rarity || "chase card")}). Pull it in Adventure and you can grade it in a black-and-gold RipBooster slab, list it on the Free Market, or hold it for the leaderboard — held cards count at full market value.</p>
${odds.length ? `<p><b>Hit odds per pack:</b> ${odds.map(([label, pct]) => `${esc(label)} ~${pct}%`).join(" · ")}</p>` : ""}
<p><a href="/#set=${esc(set.id)}">Start ripping ${esc(set.name)} →</a></p></div>
</div>` : ""}
<h2>How ${esc(set.name)} packs work on RipBooster</h2>
<p>Packs follow the real ${esc(set.name)} structure — rarity slots, holo and reverse-holo finishes${stats && odds.some(([l]) => /1st/i.test(l)) ? ", and a chance at a full 1st Edition pack" : ""} — so a rip feels like cracking the real thing, minus the ${stats ? money(stats.price) : "sealed"} price tag. Sell pulls back to the shop at 88% of market, trade with other players and bots on the Free Market, battle a friend pack-for-pack, or grade your best hit and chase the Top Slabs board.</p>
${related.length ? `<h2>More ${esc(set.serieName)} boosters</h2>
<ul class="related">${related.map((s) => `<li><a href="/sets/${setSlug(s)}">${esc(s.name)} (${year(s)})</a></li>`).join("")}</ul>` : ""}
<p><a href="/sets">Browse all ${SETS.length} booster sets →</a></p>`;

  return pageShell({
    title, description, canonical, ogImage: packArt, ogImageAlt: `${set.name} Pokémon booster pack art — RipBooster`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "WebPage",
      name: title,
      description,
      url: canonical,
      isPartOf: { "@type": "WebSite", name: "RipBooster", url: SITE_ORIGIN + "/" },
      about: { "@type": "Thing", name: `${set.name} Pokémon booster pack` },
    },
    body,
  });
}

export function setsIndexHtml() {
  const eras = [];
  for (const s of SETS) {
    let era = eras.find((e) => e.name === s.serieName);
    if (!era) { era = { name: s.serieName, sets: [] }; eras.push(era); }
    era.sets.push(s);
  }
  const title = `All ${SETS.length} Pokémon Booster Sets — Open Packs Online Free | RipBooster`;
  const description = `Every Pokémon booster set from Base Set (1999) to Mega Evolution — open packs online free on RipBooster with real pull rates, real TCGplayer prices, grading, trading and battles.`;
  const body = `
<h1>Open every Pokémon booster pack online — free</h1>
<p class="sub">${SETS.length} sets · Base Set 1999 → Mega Evolution · real pull rates, real prices</p>
<p><a class="cta" href="/">🎴 Start ripping free</a></p>
<p>RipBooster is a free Pokémon pack simulator. Pick any set below to see its chase card, pack price and expected value, then rip it in the simulator — unlimited free play, or Adventure mode with a $500 signup bonus, daily wheel, pack shop, card grading, Free Market trading and Rip Battles.</p>
${eras.map((era) => `<section class="era"><h2>${esc(era.name)}</h2><ul>${
    era.sets.map((s) => `<li><a href="/sets/${setSlug(s)}">${esc(s.name)}</a> (${year(s)})</li>`).join("")
  }</ul></section>`).join("")}`;
  return pageShell({
    title, description, canonical: SITE_ORIGIN + "/sets",
    ogImage: SITE_ORIGIN + "/assets/packs/base1.webp", ogImageAlt: "Base Set Pokémon booster pack art — RipBooster",
    jsonLd: {
      "@context": "https://schema.org", "@type": "CollectionPage",
      name: title, description, url: SITE_ORIGIN + "/sets",
      isPartOf: { "@type": "WebSite", name: "RipBooster", url: SITE_ORIGIN + "/" },
    },
    body,
  });
}


/* One /faq page carrying the how-it-works, odds and grading guides as
   anchored sections (Michael: keep it off the app UI, in the dropdown).
   Every number below is from the live game code/data — wheel prizes,
   sell rate, market tax, grading rubric/multipliers, pack EV stats. */
const FAQ_SECTIONS = [
  {
    id: "how-it-works", heading: "How RipBooster works",
    items: [
      ["What is RipBooster?",
       `RipBooster is a free Pokémon pack opening simulator: open booster packs online from all ${SETS.length} sets, Base Set (1999) through Mega Evolution, with pull rates modeled on the real packs and card values from real TCGplayer market prices. No download, no real money — Adventure dollars are in-game only and can't be bought or cashed out.`],
      ["What's the difference between free play and Adventure mode?",
       "Free play is unlimited ripping of any set, just for the pulls — cards land in your Binder. Adventure mode is the game: you get a balance (new accounts start with a $500 signup bonus), buy packs from the shop at their Adventure price, and everything you pull has value. Sell pulls back to the shop, trade them, grade them, and climb the leaderboard, where your score is your balance plus your held cards at full market value."],
      ["How do I earn more Adventure dollars?",
       "The daily wheel is the income engine: one free spin a day paying $25 to $500. A login calendar pays out over your first days (Day 2 includes a free grading voucher), quests and achievements reward ripping and collecting, and selling or trading pulls converts cards back into balance. Adventure packs are priced like real sealed product — average pull value runs below the pack price — so the wheel and smart selling are how you stay ahead."],
      ["What is the Free Market?",
       "Player-to-player trading with escrow: list cards for sale, post wants, or run a 24-hour auction, priced between 50% and 250% of market value. Trades settle through escrow so neither side can vanish with the goods, and a 5% tax is burned on every completed trade. Bot traders keep the market liquid around the clock, and you can also make offers on listings or request to buy a card someone just pulled in chat."],
      ["What is Rip Battle?",
       "Pack-for-pack battles: pick 1, 2 or 3 packs, send a friend the battle link (or hit Vs Random to fight a bot instantly), and both sides rip. Highest total pull value wins. Hits are announced live in the battle chat, and battles are free — no Adventure dollars change hands."],
      ["What are the Arcade mini-games?",
       "Nine daily Pokémon games — PokéWordle, Shard Assemble, Blur Guess, Zoom Guess, Silhouette, Price Duel, Pokédex Number, Type Matchup and Evolution Order — with a fresh puzzle in each every day, streaks, and XP. They pay out in bragging rights, not Adventure cash."],
    ],
  },
  {
    id: "odds", heading: "Pack odds, prices and expected value",
    items: [
      ["Are the pull rates real?",
       "Pull rates are modeled on each set's real pack structure: rarity slots, holo and reverse-holo finishes, subset cards (Trainer Galleries, Radiant Collection, shiny vaults and the like) only in their real slots, and on vintage WOTC sets a chance that the whole pack rolls 1st Edition. Every set page lists its hit odds per pack — for example a Base Set pack carries roughly a 3% shot at a Rare Holo in the rare slot."],
      ["Where do card prices come from?",
       "Real TCGplayer market prices for the exact finish and edition you pulled — a reverse holo is priced as a reverse holo, a 1st Edition stamp is priced as 1st Edition. Prices refresh from TCGdex data, so a card's value moves with the real market. TCG Pocket cards are digital-only and priced on rarity instead."],
      ["Why does a pack cost more than its average value?",
       "Because that's how real sealed product works. Adventure pack prices are set so average pull value (EV) runs at roughly 85% of the price: a Base Set pack costs $80 with $64.17 average value and a $26.05 median, and about 13% of packs beat the price. Most packs lose a little; the hits pay for everything. Each set page shows its price, EV, median and beat-the-price rate so you can pick your spots with open eyes."],
      ["What do I get when I sell a card?",
       "The shop pays 88% of market value, instantly. Holding is worth more on the leaderboard (held cards count at 100%), and the Free Market can beat the shop if another player wants the card — minus the 5% trade tax. Selling is the fast, certain option; that's the trade."],
      ["What is the Promo Vault?",
       "A once-a-day Adventure pack ($15) of promo cards across eras, built around the Ancient Mew chase. It's the one pack with a daily limit."],
    ],
  },
  {
    id: "grading", heading: "RipBooster Grading guide",
    items: [
      ["How does grading work?",
       "Submit any Adventure card from the ♛ Grading hub: $50 per card, or free with a voucher (login calendar Day 2 grants one). The scan takes about 15 seconds — magnifier, laser, subgrade checkmarks — then your card comes back in a black-and-gold RipBooster slab with a grade from 6 to 10, subgrades, condition notes and a cert number. Your top 10 slabs live in the Binder Glass Case, and 9.5+ grades announce in chat and can make the Top Slabs board."],
      ["What do the subgrades mean?",
       "Four subgrades, each 6–10 in half steps: Centering (35% of the grade), Corners (25%), Edges (20%) and Surface (20%). The overall grade is the weighted mean, capped at your lowest subgrade + 1 — one weak subgrade drags the whole slab, just like real grading. All four 10s is a PRISTINE. Each card copy has a fixed hidden condition, so the same copy always grades the same; re-submitting can't reroll it."],
      ["How likely is a 10?",
       "On modern cards: a 10 about 5% of the time, 9.5 about 24%, 9 about 35%, 8.5 about 20%, 8 or below about 16%, and PRISTINE (all 10s) about 0.9%. Vintage cards grade harsher, like real life: a 10 about 2% of the time and PRISTINE about 0.1%."],
      ["What does a grade do to a card's value?",
       "Slabbed value is raw market value times a grade multiplier: 10 = 2.5×, 9.5 = 1.8×, 9 = 1.45×, 8.5 = 1.2×, 8 = 1.08×, 7.5 = 1.02×, 7 = 1×, and below 7 = 0.9× — a bad slab is a warning label. That premium is collector value: it cashes out only when another player or bot buys the slab on the Free Market. The leaderboard and shop sell-back always pay on raw value, so grading can never print system cash."],
      ["When is grading worth the $50?",
       "Expected multiplier is about 1.47× on modern cards and 1.38× on vintage, so the break-even raw value is roughly $106 modern / $131 vintage — and that's only if the slab actually sells at its premium. Grading a $20 card is a $50 lottery ticket on a 10; grading a $300 chase is a real play. The hub shows each candidate's 9.5 and 10 potential values before you commit."],
    ],
  },
];

export function faqPageHtml() {
  const title = "RipBooster FAQ — How It Works, Pack Odds & Grading Guide";
  const description = "How RipBooster works: free Pokémon pack simulator, Adventure mode, daily wheel, Free Market trading, Rip Battles, real pull rates and pack expected value, and the RipBooster Grading rubric with subgrades and slab multipliers.";
  const canonical = SITE_ORIGIN + "/faq";
  const body = `
<h1>RipBooster FAQ &amp; guides</h1>
<p class="sub">How the game works · pack odds &amp; prices · grading rubric</p>
<p><a class="cta" href="/">🎴 Open packs free</a></p>
<p>${FAQ_SECTIONS.map((sec) => `<a href="#${sec.id}">${esc(sec.heading)}</a>`).join(" · ")}</p>
${FAQ_SECTIONS.map((sec) => `<section id="${sec.id}"><h2>${esc(sec.heading)}</h2>${
    sec.items.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join("")
  }</section>`).join("")}
<p><a href="/sets">Browse all ${SETS.length} booster sets →</a></p>`;
  return pageShell({
    title, description, canonical,
    ogImage: SITE_ORIGIN + "/assets/packs/base1.webp",
    ogImageAlt: "Base Set Pokémon booster pack art — RipBooster",
    jsonLd: {
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebPage", name: title, description, url: canonical,
          isPartOf: { "@type": "WebSite", name: "RipBooster", url: SITE_ORIGIN + "/" } },
        { "@type": "FAQPage", mainEntity: FAQ_SECTIONS.flatMap((sec) =>
            sec.items.map(([q, a]) => ({ "@type": "Question", name: q,
              acceptedAnswer: { "@type": "Answer", text: a } }))) },
      ],
    },
    body,
  });
}

const SEO_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; style-src 'unsafe-inline'; img-src 'self' https://assets.tcgdex.net https://tcgplayer-cdn.tcgplayer.com; base-uri 'self'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

/* Returns a Response for SEO routes, or null to fall through to assets. */
export function seoRoute(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (path === "/robots.txt") {
    return new Response(robotsTxt(), {
      headers: { ...SEO_HEADERS, "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=86400" },
    });
  }
  if (path === "/sitemap.xml") {
    return new Response(sitemapXml(), {
      headers: { ...SEO_HEADERS, "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=86400" },
    });
  }
  if (path === "/faq") {
    return new Response(faqPageHtml(), {
      headers: { ...SEO_HEADERS, "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=3600" },
    });
  }
  if (path === "/sets") {
    return new Response(setsIndexHtml(), {
      headers: { ...SEO_HEADERS, "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=3600" },
    });
  }
  const m = path.match(/^\/sets\/([a-z0-9-]+)$/);
  if (m) {
    const set = SET_BY_SLUG.get(m[1]);
    if (!set) return null; // unknown slug -> asset 404
    return new Response(setPageHtml(set), {
      headers: { ...SEO_HEADERS, "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=3600" },
    });
  }
  return null;
}
