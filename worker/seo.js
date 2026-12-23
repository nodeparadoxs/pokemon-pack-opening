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

function pageShell({ title, description, canonical, ogImage, jsonLd, body }) {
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
${ogImage ? `<meta property="og:image" content="${esc(ogImage)}">\n<meta name="twitter:image" content="${esc(ogImage)}">` : ""}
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
<p><a href="/">Open packs free</a> · <a href="/sets">All booster sets</a> · <a href="/privacy.html">Privacy</a></p>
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

  const body = `
<h1>Open ${esc(set.name)} booster packs online — free</h1>
<p class="sub">${esc(set.serieName)} era · released ${esc(set.release || year(set))} · ${set.total} cards${isPocket(set) ? " · Pokémon TCG Pocket (digital)" : ""}</p>
<p><a class="cta" href="/#set=${esc(set.id)}">🎴 Rip a ${esc(set.name)} pack free</a></p>
<p>RipBooster is a free Pokémon pack opening simulator: tear open ${esc(set.name)} boosters with pull rates modeled on the real set and card values from real TCGplayer market prices. Free-play rips are unlimited; Adventure mode adds a pack shop, daily wheel, grading, trading and a leaderboard — new accounts start with a $500 bonus.</p>
<div class="stats">${statCards}</div>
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
    title, description, canonical, ogImage: packArt,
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
    ogImage: SITE_ORIGIN + "/assets/packs/base1.webp",
    jsonLd: {
      "@context": "https://schema.org", "@type": "CollectionPage",
      name: title, description, url: SITE_ORIGIN + "/sets",
      isPartOf: { "@type": "WebSite", name: "RipBooster", url: SITE_ORIGIN + "/" },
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
