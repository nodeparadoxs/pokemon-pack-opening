// Copies the static site into cf-public/ for Workers Static Assets.
// The Worker itself (worker/index.js + shared/filter.js + shared/progress.js) is bundled by wrangler.
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
const out = "cf-public";
export const STATIC_FILES = ["index.html", "privacy.html", "favicon.svg", "app.js", "game.js", "cloud.js", "battle.js", "market.js", "arcade.js", "analytics.js", "mystic-shop.js", "styles.css", "mystic-shop.css", "game.css", "cloud.css", "mystic.css", "polish.css",
  "pack-art.js", "pack-art.css", "ripbooster-theme.css", "psa-style.css",
  "data/sets.json", "data/image-fallbacks.json", "data/pack-stats.json", "data/arcade-data.json", "data/wordle.json", "data/mystic-pools-lite.json", "shared/filter.js", "shared/progress.js", "shared/battle.js", "shared/market.js", "shared/arcade.js", "shared/monetize.js", "shared/sfx.js", "shared/valuation.js", "shared/pricing.js", "shared/fan.js", "shared/grading.js", "shared/analytics.js", "shared/backup.js", "shared/mystic-packs.js"];
rmSync(out, { recursive: true, force: true });
mkdirSync(out + "/data", { recursive: true });
mkdirSync(out + "/shared", { recursive: true });
mkdirSync(out + "/assets", { recursive: true });
cpSync("assets/packs", out + "/assets/packs", { recursive: true });
for (const f of STATIC_FILES) cpSync(f, out + "/" + f);
/* _headers (Workers Static Assets, same format as Cloudflare Pages).
   Path rules match the URL path only — query strings (?v= cache-busts)
   can't be matched, so "immutable only for versioned assets" isn't
   expressible here. Instead: HTML/JS/CSS revalidate every load (they're
   ?v=-busted, so a fresh copy is one conditional request), /data/* gets
   a short 5-minute cache (arcade data is fetched unversioned), and
   /assets/* (pack art) gets a week — pack art URLs carry ?v=
   in the app, so a replaced pack still busts. No `immutable`: file
   names aren't content-hashed.
   CSP: script-src 'self' with no unsafe-inline (inline handlers were
   removed; app.js uses a delegated capture-phase error listener).
   style-src keeps 'unsafe-inline' because templates emit style="..."
   attributes (animation delays, progress widths, tile hues) — moving
   those to classes is a bigger refactor; style injection can't run
   script. Images: TCGdex scans/logos, TCGplayer CDN + pokemontcg
   (chat hit thumbs), official card back, PokeAPI artwork via GitHub.
   Connect: own API + TCGdex GraphQL/REST. Affiliate/coffee links are
   plain navigation, no frame/script needed. frame-ancestors 'none':
   showcase sharing is a same-origin #hash link, nothing embeds us. */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https://assets.tcgdex.net https://tcgplayer-cdn.tcgplayer.com https://images.pokemontcg.io https://tcg.pokemon.com https://raw.githubusercontent.com",
  "connect-src 'self' https://api.tcgdex.net",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
writeFileSync(out + "/_headers", `/*
  Content-Security-Policy: ${CSP}
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
/
  Cache-Control: no-cache, must-revalidate
/*.html
  Cache-Control: no-cache, must-revalidate
/*.js
  Cache-Control: no-cache, must-revalidate
/*.css
  Cache-Control: no-cache, must-revalidate
/shared/*
  Cache-Control: no-cache, must-revalidate
/data/*
  Cache-Control: public, max-age=300
/assets/*
  Cache-Control: public, max-age=604800
`);
console.log("cf-public ready:", STATIC_FILES.length, "files");
