// Mystic-style interface chrome must stay wired: stylesheet shipped,
// bottom-bar More + pack sheet present, every view reachable, CTA labels.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const build = readFileSync(new URL("../scripts/build-cf.mjs", import.meta.url), "utf8");

test("mystic stylesheet is linked and shipped in cf build", () => {
  assert.match(html, /mystic\.css\?v=/);
  assert.match(build, /"mystic\.css"/);
});
test("all seven views remain reachable from nav", () => {
  for (const v of ["rip", "adventure", "swipe", "boosters", "binder", "showcase", "leaderboard"])
    assert.match(html, new RegExp(`data-view="${v}"`));
  assert.match(html, /id="tab-more"/);
  assert.match(html, /data-more-view="boosters"/);
  assert.match(html, /data-more-view="showcase"/);
});
test("pack details sheet, fast open, chase peek present", () => {
  for (const id of ["pack-sheet", "more-sheet", "pack-details-btn", "fast-toggle"])
    assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /chase-peek left/);
  assert.match(app, /function openPackSheet/);
  assert.match(app, /ppo-fast-open/);
});
test("CTA carries price / free state; skip-to-results present", () => {
  assert.match(app, /OPEN · \$\{money0\(packPrice\(set\)\)\}/);
  assert.match(app, /"RIP FREE"/);
  assert.match(app, /SKIP TO RESULTS/);
  assert.match(app, /rarity-pips/);
});
