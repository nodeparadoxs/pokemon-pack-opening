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
  assert.equal(locs.length, SETS.length + 4);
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
  assert.match(html, /app\.js\?v=20261229-mobile-opening1/);
  assert.match(html, /styles\.css\?v=20261223-seo2/);
});

test("app.js preselects set from #set= deep link; favicon + build wiring", () => {
  assert.match(read("app.js"), /\[#&\]set=\(\[A-Za-z0-9\._-\]\+\)/);
  assert.match(read("favicon.svg"), /<svg/);
  assert.match(read("scripts/build-cf.mjs"), /"favicon\.svg"/);
  assert.match(read("worker/index.js"), /seoRoute\(request\)/);
  assert.match(read("styles.css"), /\.seo-faq\{/);
});

import { canonicalRedirect, faqPageHtml } from "../worker/seo.js";

test("canonical redirect: www + workers.dev -> ripbooster.com, path+query kept", () => {
  for (const host of ["www.ripbooster.com", "pokemon-pack-opening.stuff4rad.workers.dev"]) {
    const r = canonicalRedirect(new Request(`https://${host}/sets/base-set?x=1`));
    assert.equal(r.status, 301);
    assert.equal(r.headers.get("location"), "https://ripbooster.com/sets/base-set?x=1");
    const battle = canonicalRedirect(new Request(`https://${host}/#battle=abc`));
    assert.equal(battle.headers.get("location"), "https://ripbooster.com/");
    const post = canonicalRedirect(new Request(`https://${host}/api/login`, { method: "POST" }));
    assert.equal(post.status, 308); // method/body preserved for API stragglers
  }
  assert.equal(canonicalRedirect(new Request("https://ripbooster.com/")), null);
  assert.equal(canonicalRedirect(new Request("https://ripbooster.com/api/me")), null);
});

test("faq page: sections, anchors, FAQ JSON-LD matches visible Q&A", async () => {
  const html = faqPageHtml();
  assert.match(html, /<title>RipBooster FAQ — How It Works, Pack Odds &amp; Grading Guide<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/ripbooster\.com\/faq">/);
  for (const id of ["how-it-works", "odds", "grading"])
    assert.ok(html.includes(`id="${id}"`) && html.includes(`href="#${id}"`), id);
  assert.match(html, /88% of market/); // sell rate, real number
  assert.match(html, /2\.5×/); // grade-10 multiplier
  assert.match(html, /\$500 signup bonus/);
  const ld = JSON.parse(html.match(/application\/ld\+json">([^<]+)</)[1]);
  const faq = ld["@graph"].find((n) => n["@type"] === "FAQPage");
  assert.ok(faq.mainEntity.length >= 12);
  for (const q of faq.mainEntity) assert.ok(html.includes(q.name.replace(/&/g, "&amp;")), q.name);
  const res = seoRoute(req("/faq"));
  assert.equal(res.status, 200);
  assert.ok(sitemapXml().includes(SITE_ORIGIN + "/faq</loc>"));
});

test("set pages: unique depth paragraph + og image alt/dims", () => {
  const paras = new Set();
  for (const s of SETS) {
    const html = setPageHtml(s);
    assert.match(html, /property="og:image:alt" content="[^"]+booster pack art/);
    assert.match(html, /property="og:image:width" content="420"/);
    const m = html.match(/is set \d+ of \d+ in the [^<]+/);
    assert.ok(m, s.name);
    paras.add(m[0]);
  }
  assert.ok(paras.size > 100, `depth paragraphs mostly unique: ${paras.size}`);
});

test("noindex: api disallowed + X-Robots-Tag wired in worker", () => {
  assert.match(robotsTxt(), /Disallow: \/api\//);
  const worker = read("worker/index.js");
  assert.match(worker, /canonicalRedirect\(request\)/);
  assert.match(worker, /headers\.set\("X-Robots-Tag", "noindex"\)/);
  const html = read("index.html");
  assert.match(html, /href="\/faq"/); // More menu + footer link
  assert.match(html, /og:image:height" content="717"/);
});
