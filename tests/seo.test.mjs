import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SETS, SET_BY_SLUG, setSlug, slugify, robotsTxt, sitemapXml,
  setPageHtml, setsIndexHtml, seoRoute, SITE_ORIGIN } from "../worker/seo.js";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const req = (path, method = "GET") => new Request(SITE_ORIGIN + path, { method });

test("slugs: unique, url-safe, cover every set", () => {
  assert.equal(SETS.length, 167);
  assert.equal(SET_BY_SLUG.size, SETS.length);
  for (const s of SETS) assert.match(setSlug(s), /^[a-z0-9]+(-[a-z0-9]+)*$/, s.name);
  assert.equal(slugify("McDonald's Collection 2024"), "mcdonalds-collection-2024");
  assert.equal(SET_BY_SLUG.get("base-set").id, "base1");
});

test("robots.txt allows all, blocks api, links sitemap", () => {
  const r = robotsTxt();
  assert.match(r, /User-agent: \*\nAllow: \//);
  assert.match(r, /Disallow: \/api\//);
  assert.match(r, new RegExp(`Sitemap: ${SITE_ORIGIN}/sitemap\\.xml`));
});

test("sitemap lists home, sets index, every set page, privacy", () => {
  const xml = sitemapXml();
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.equal(locs.length, SETS.length + 3);
  assert.equal(new Set(locs).size, locs.length);
  assert.ok(locs.includes(SITE_ORIGIN + "/"));
  assert.ok(locs.includes(SITE_ORIGIN + "/sets"));
  assert.ok(locs.includes(SITE_ORIGIN + "/sets/base-set"));
  assert.ok(locs.includes(SITE_ORIGIN + "/privacy.html"));
  assert.match(xml, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
});

test("set page: unique title/desc, canonical, OG, chase, stats, CTA, related", () => {
  const base = SET_BY_SLUG.get("base-set");
  const html = setPageHtml(base);
  assert.match(html, /<title>Open Base Set Booster Packs Online Free — RipBooster<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/ripbooster\.com\/sets\/base-set">/);
  assert.match(html, /property="og:image" content="https:\/\/ripbooster\.com\/assets\/packs\/base1\.webp"/);
  assert.match(html, /Charizard/); // chase
  assert.match(html, /\$80/); // Adventure pack price from pack-stats
  assert.match(html, /Average pack value \(EV\)/);
  assert.match(html, /href="\/#set=base1"/); // deep-link CTA
  assert.match(html, /href="\/sets\/jungle"/); // related same-era set
  assert.match(html, /application\/ld\+json/);
  // titles unique across all set pages
  const titles = new Set(SETS.map((s) => setPageHtml(s).match(/<title>([^<]+)<\/title>/)[1]));
  assert.equal(titles.size, SETS.length);
});

test("sets index links every set page", () => {
  const html = setsIndexHtml();
  for (const s of SETS) assert.ok(html.includes(`href="/sets/${setSlug(s)}"`), s.name);
  assert.match(html, /<link rel="canonical" href="https:\/\/ripbooster\.com\/sets">/);
});

test("seoRoute serves robots/sitemap/sets, falls through otherwise", async () => {
  const robots = seoRoute(req("/robots.txt"));
  assert.equal(robots.status, 200);
  assert.match(robots.headers.get("content-type"), /text\/plain/);
  const sm = seoRoute(req("/sitemap.xml"));
  assert.match(sm.headers.get("content-type"), /application\/xml/);
  assert.match(await sm.text(), /<urlset/);
  const page = seoRoute(req("/sets/jungle/")); // trailing slash tolerated
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Open Jungle Booster Packs/);
  assert.equal(seoRoute(req("/sets/not-a-set")), null);
  assert.equal(seoRoute(req("/")), null);
  assert.equal(seoRoute(req("/sets/jungle", "POST")), null);
});

test("home: meta, JSON-LD, FAQ, favicon, verification placeholders", () => {
  const html = read("index.html");
  assert.match(html, /<meta name="description" content="Free Pokémon pack simulator: open booster packs online/);
  assert.match(html, /<meta name="theme-color" content="#0c0e11">/);
  assert.match(html, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml">/);
  assert.match(html, /google-site-verification/);
  assert.match(html, /msvalidate\.01/);
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const types = ld["@graph"].map((n) => n["@type"]);
  assert.ok(types.includes("WebApplication") && types.includes("FAQPage"));
  assert.match(html, /class="seo-faq"/);
  assert.match(html, /href="\/sets"/);
  assert.match(html, /app\.js\?v=20261223-seo1/);
  assert.match(html, /styles\.css\?v=20261223-seo1/);
});

test("app.js preselects set from #set= deep link; favicon + build wiring", () => {
  assert.match(read("app.js"), /\[#&\]set=\(\[A-Za-z0-9\._-\]\+\)/);
  assert.match(read("favicon.svg"), /<svg/);
  assert.match(read("scripts/build-cf.mjs"), /"favicon\.svg"/);
  assert.match(read("worker/index.js"), /seoRoute\(request\)/);
  assert.match(read("styles.css"), /\.seo-faq\{/);
});
