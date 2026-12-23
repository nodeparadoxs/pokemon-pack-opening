// Mystic-style interface chrome must stay wired: stylesheet shipped,
// bottom-bar More + pack sheet present, every view reachable, CTA labels.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const build = readFileSync(new URL("../scripts/build-cf.mjs", import.meta.url), "utf8");
const css = readFileSync(new URL("../mystic.css", import.meta.url), "utf8");
const cloud = readFileSync(new URL("../cloud.js", import.meta.url), "utf8");

test("mystic stylesheet is linked and shipped in cf build", () => {
  assert.match(html, /mystic\.css\?v=/);
  assert.match(build, /"mystic\.css"/);
});
test("all seven views remain reachable from nav", () => {
  for (const v of ["rip", "adventure", "battle", "boosters", "binder", "showcase", "leaderboard"])
    assert.match(html, new RegExp(`data-view="${v}"`));
  assert.match(html, /id="tab-more"/);
  assert.match(html, /data-more-view="boosters"/);
  assert.match(html, /data-more-view="showcase"/);
});
test("pack details sheet, fast open, good-card marquee present", () => {
  for (const id of ["pack-sheet", "more-sheet", "pack-details-btn", "fast-toggle"])
    assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /chase-marquee/);
  assert.doesNotMatch(html, /marquee-row r2/); // one centered row, like Mystic
  assert.match(css, /@keyframes marquee-scroll/);
  assert.match(css, /\.marquee-track img\{[^}]*opacity:\.58/);
  assert.match(app, /marquee-track/);
  assert.match(app, /function openPackSheet/);
  assert.match(app, /ppo-fast-open/);
});
test("CTA carries price / free state; skip-to-results present", () => {
  assert.match(app, /OPEN · \$\{money0\(packPrice\(set\)\)\}/);
  assert.match(app, /"RIP FREE"/);
  assert.match(app, /SKIP TO RESULTS/);
  assert.match(app, /rarity-pips/);
});

test("chat disabled behind one flag, no entry points", () => {
  assert.match(cloud, /const CHAT_ENABLED = false/);
  assert.match(cloud, /if \(!CHAT_ENABLED\) return;/);
  assert.match(cloud, /if \(!CHAT_ENABLED \|\| !enabled\) return;/);
  assert.doesNotMatch(html, /id="more-chat"/);
  assert.match(html, /id="chat" hidden[^>]*data-chat-enabled="false"/);
  assert.match(css, /\.chat\{display:none!important\}/);
});
test("pack tile anatomy: composite art, name, meter, price only", () => {
  assert.match(app, /function tileInnerHTML/);
  assert.match(app, /tile-art/); assert.match(app, /tile-pack mini-pack/);
  assert.match(app, /tile-chase/); assert.match(app, /tile-name/);
  assert.match(app, /tile-meter/); assert.match(app, /tile-price/);
  for (const cls of ["booster-chip", "booster-card", "shop-card"])
    assert.match(app, new RegExp("pack-tile[^\"]*" + cls + "|" + cls + "[^\"]*pack-tile|pack-tile " + cls));
  assert.doesNotMatch(app, /class="chip-price"/);
  assert.doesNotMatch(app, /class="shop-ev"/);
  assert.doesNotMatch(app, /renderSwipe|initSwipe/);
  assert.match(css, /\.pack-tile\{[^}]*width:204px/);
  assert.match(css, /rotate\(-5deg\)/); assert.match(css, /rotate\(3deg\)/);
  assert.match(css, /--tile-hue/);
});
test("pack summary has an explicit exit, not just Open Again", () => {
  assert.match(app, /id="summary-close"/);
  assert.match(app, /id="summary-done">Done</);
  assert.match(app, /summary-actions-row/);
  assert.match(app, /const exitSummary/);
  assert.doesNotMatch(app, /id="go-adv">Adventure</);
  assert.match(css, /\.summary-close\{[^}]*width:44px/);
  assert.match(css, /body\.summary-open \.stage-tools\{display:none\}/);
});
test("phone stage cannot pan sideways", () => {
  assert.match(css, /html,body\{[^}]*overflow-x:clip/);
  assert.match(css, /overscroll-behavior-x:none/);
  assert.match(css, /\.stage\{[^}]*overflow:clip/);
  assert.doesNotMatch(css, /\.stage-glow\{position:absolute;inset:-/);
});
test("mystic background + phone stage inventory", () => {
  assert.match(css, /#0c0e11/);
  assert.match(css, /radial-gradient\(ellipse 70% 55% at 50% 38%,rgba\(33,120,190,\.55\)/);
  assert.match(html, /id="stage-back"/); assert.match(html, /id="stage-more"/);
  assert.match(html, /id="fast-toggle-sheet"/);
  assert.doesNotMatch(html, /stage-sparkles/);
  // bottom bar order Rip/Battle/Adventure/Binder/Ranks; More in header
  const order = [...html.matchAll(/class="tab[^"]*" data-view="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(order.slice(0, 5), ["rip", "battle", "adventure", "binder", "leaderboard"]);
  assert.match(html, /class="header-more" id="tab-more"/);
});

test("rip battle replaces swipe: tab, view, share link, sealed totals", () => {
  const battle = readFileSync(new URL("../battle.js", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.match(html, /data-view="battle"/);
  assert.match(html, /id="view-battle"/);
  assert.doesNotMatch(html, /data-view="swipe"|id="view-swipe"/);
  assert.match(html, /battle\.js\?v=/);
  assert.match(build, /"battle\.js"/);
  assert.match(build, /"shared\/battle\.js"/);
  assert.match(battle, /\?battle=/); // share link
  assert.match(battle, /navigator\.share/);
  assert.match(battle, /ppo-battle-open-/); // per-pack persistence, no rerolls
  assert.match(battle, /drawPack\(set, cards\)/); // free-play odds
  assert.match(worker, /\/api\/battles/);
  assert.match(worker, /ensureBattleTables/);
  assert.match(css, /\.battle-players/);
  assert.match(battle, /\[1, 2, 3\]\.map/); // pack counts 1/2/3
  assert.match(battle, /Flip card/); // one pack at a time, cards in order
  assert.match(battle, /Next pack/);
  assert.match(battle, /Reveal pack/);
  assert.doesNotMatch(battle, /side by side|row at a time/);
  assert.match(worker, /Pick 1, 2 or 3 packs/);
  // card pad: mat background, good cards on the pad, bulk pile, gold center
  assert.match(battle, /battlePadHTML/);
  assert.match(battle, /battlePadSplit/);
  assert.match(battle, /Bulk pile/);
  assert.match(battle, /data-bp-pile/);
  assert.match(battle, /aria-expanded/);
  assert.match(battle, /bp-deck/); // face-down deck, tap to flip
  assert.match(css, /\.bp-pad\{[^}]*data:image\/webp;base64,/);
  assert.match(css, /\.bp-half\.winner/);
  assert.match(css, /\.bp-center::before/); // gold center line
  assert.doesNotMatch(build, /battle-mat/);
  assert.doesNotMatch(battle, /ba-arena|ba-single|battleColumnsHTML/);
});

test("battle pad action handlers are defined (start/step/reveal/finish)", () => {
  const src = readFileSync(new URL("../battle.js", import.meta.url), "utf8");
  for (const fn of ["battleStart", "battleStep", "battleRevealPack", "battleFinishMine", "battleSendProgress"])
    assert.match(src, new RegExp(`(?:async )?function ${fn}\\(`), fn + " must be defined");
});

test("menu toggles show state and flip real state (sound + fast open)", () => {
  // labels carry current state, not static "on/off"
  assert.match(html, /id="more-sound" aria-pressed="(true|false)">Sound: (On|Off)/);
  assert.match(html, /id="more-fast" aria-pressed="(true|false)">Fast open: (On|Off)/);
  assert.doesNotMatch(html, /Sound on\/off|Fast open on\/off/);
  // setSound / applyFastOpen repaint the menu labels
  assert.match(app, /ms\.textContent = soundOn \? "Sound: On/);
  assert.match(app, /mf\.textContent = fastOpen \? "Fast open: On/);
  // more-sound toggles directly, not via the phone-hidden header button
  assert.match(app, /ms\.addEventListener\("click", \(\) => \{ setSound\(!soundOn\)/);
  assert.doesNotMatch(app, /more-sound[\s\S]{0,200}snd\.click\(\)/);
  // fast open changes reveal behavior, not just a CSS class
  assert.match(app, /fastOpen\) revealAll\(\); else showReveal\(\)/);
  assert.match(app, /ppo-fast-open/);
  assert.match(app, /localStorage\.setItem\(LS_SOUND/);
});

test("main badge is visible in header and equip claims before setting main", () => {
  assert.match(html, /id="main-badge-chip"/);
  assert.match(app, /getElementById\("main-badge-chip"\)/);
  assert.match(app, /chip\.innerHTML = id \? badgeHTML\(id, "mini"\)/);
  assert.match(app, /mbc\.addEventListener\("click", \(\) => switchView\("binder"\)\)/);
  // equip: re-claim (server badge row) before setMainBadge, real result toasted
  const equip = app.slice(app.indexOf("[data-main-badge]"));
  assert.ok(equip.indexOf("await Cloud.badgeEarned") < equip.indexOf("await Cloud.setMainBadge"));
  assert.match(equip, /Main badge: /);
});
