// Copies the static site into cf-public/ for Workers Static Assets.
// The Worker itself (worker/index.js + shared/filter.js + shared/progress.js) is bundled by wrangler.
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
const out = "cf-public";
export const STATIC_FILES = ["index.html", "app.js", "game.js", "cloud.js", "battle.js", "market.js", "arcade.js", "styles.css", "game.css", "cloud.css", "mystic.css",
  "data/sets.json", "data/image-fallbacks.json", "data/pack-stats.json", "data/arcade-data.json", "data/wordle.json", "shared/filter.js", "shared/progress.js", "shared/battle.js", "shared/market.js", "shared/arcade.js", "shared/monetize.js"];
rmSync(out, { recursive: true, force: true });
mkdirSync(out + "/data", { recursive: true });
mkdirSync(out + "/shared", { recursive: true });
mkdirSync(out + "/assets", { recursive: true });
cpSync("assets/packs", out + "/assets/packs", { recursive: true });
for (const f of STATIC_FILES) cpSync(f, out + "/" + f);
// same caching rule as vercel.json: always revalidate (files are cache-busted with ?v=)
writeFileSync(out + "/_headers", "/*\n  Cache-Control: no-cache, must-revalidate\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n");
console.log("cf-public ready:", STATIC_FILES.length, "files");
