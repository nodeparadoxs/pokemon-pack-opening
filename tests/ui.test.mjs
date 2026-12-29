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

test("chat back as header toggle: closed by default, no polling while closed", () => {
  assert.match(cloud, /const CHAT_ENABLED = true/);
  assert.match(html, /id="header-chat"[^>]*aria-expanded="false"[^>]*aria-controls="chat-panel">CHAT</);
  assert.match(html, /id="chat" hidden[^>]*data-chat-enabled="true"/);
  assert.match(cloud, /setChatOpen\(false\); \/\/ always starts closed/);
  assert.match(cloud, /c\.hidden = !open;/);
  assert.match(cloud, /if \(!CHAT_ENABLED \|\| !enabled \|\| !chatOpen\(\)\) return; \/\/ closed = no polling/);
  assert.match(cloud, /if \(!CHAT_ENABLED \|\| !chatOpen\(\)\) return; \/\/ only poll while/);
  assert.match(cloud, /else clearTimeout\(pollTimer\); \/\/ no polling while closed/);
  assert.match(cloud, /#header-chat"\);[\s\S]*?addEventListener\("click", \(\) => setChatOpen\(!chatOpen\(\)\)\)/);
  assert.doesNotMatch(css, /\.chat\{display:none!important\}/);
  assert.match(css, /\.chat\{position:fixed/);
});
test("pixel header labels replace icons; Adventure wheel near top", () => {
  assert.match(html, /family=Press\+Start\+2P/);
  assert.match(html, /id="header-arcade"[^>]*>MINI GAMES</);
  assert.match(html, /id="header-market"[^>]*>BUY\/SELL</);
  assert.ok(html.indexOf('id="header-arcade"') < html.indexOf('id="header-market"'));
  assert.ok(html.indexOf('id="header-market"') < html.indexOf('id="header-chat"'));
  assert.ok(html.indexOf('id="header-chat"') < html.indexOf('id="avatar-btn"'));
  assert.match(css, /\.header-pixel-btn\{[^}]*"Press Start 2P"/);
  assert.match(css, /body\[data-view="arcade"\] \.pixel-arcade/);
  assert.match(css, /\.pixel-chat\.on/);
  // phone width budget: brand text hidden, 8px pixel labels
  assert.match(css, /@media \(max-width:820px\)\{\s*\.brand-text\{display:none\}/);
  assert.match(css, /\.header-pixel-btn\{height:36px;padding:0 7px;font-size:8px\}/);
  // Adventure DOM order: balance -> hero -> wheel -> shop -> collection -> achievements/quests
  const order = ["adv-balance", "adv-first-run", "wheel-panel", "adv-shop-panel", "adv-coll", "ach-top", "adv-game"];
  for (let i = 1; i < order.length; i++)
    assert.ok(html.indexOf(order[i - 1]) < html.indexOf(order[i]), order[i - 1] + " before " + order[i]);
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
  assert.match(battle, /Vs Random/); // instant bot match
  assert.match(battle, /\/api\/battles\/random/);
  assert.match(battle, /bot-progress/); // paced server reveal
  assert.match(battle, /new random bot/); // rematch rerolls persona
  assert.match(worker, /battleCreateRandom/);
  assert.match(worker, /opponent_is_bot/);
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

test("main badge is the header avatar and equip claims before setting main", () => {
  assert.match(html, /id="avatar-btn"/);
  assert.doesNotMatch(html, /main-badge-chip/);
  assert.match(app, /function renderAvatar/);
  assert.match(app, /badgeArt\(set\)/);
  assert.match(app, /avatar-btn.*switchView\("binder"\)/s);
  // equip: re-claim (server badge row) before setMainBadge, real result toasted
  const equip = app.slice(app.indexOf("[data-main-badge]"));
  assert.ok(equip.indexOf("await Cloud.badgeEarned") < equip.indexOf("await Cloud.setMainBadge"));
  assert.match(equip, /Avatar badge: /);
});

test("privacy: footer tells the truth and privacy page ships", () => {
  assert.doesNotMatch(html, /no account, no tracking/);
  assert.match(html, /href="privacy\.html"/);
  assert.match(html, /public leaderboard/);
  assert.match(html, /don't sell your data/);
  const privacy = readFileSync(new URL("../privacy.html", import.meta.url), "utf8");
  assert.match(build, /"privacy\.html"/);
  for (const s of [/local storage/, /cloud save/, /ppo_sid/, /Delete account/, /[Aa]ffiliate/, /leaderboard/, /Free Market/, /Rip Battle/, /contact email to be added/])
    assert.match(privacy, s);
  // deletion path the page promises actually exists in the account panel
  assert.match(cloud, /Delete account/);
  assert.match(cloud, /\/api\/account/);
});

test("desktop header tiers: right cluster never clips at 1024-1440", () => {
  assert.match(css, /\.header-right\{[^}]*flex:none/);
  assert.match(css, /\.topbar\{flex-wrap:nowrap\}/);
  assert.match(css, /\.tabs\{min-width:0\}/);
  assert.match(css, /\.tab\{white-space:nowrap\}/);
  // tier 1 (<=1480, covers 1440): stats chip sheds first
  assert.match(css, /max-width:1560px\)\{[\s\S]*?\.stats-chip\{display:none\}/);
  // tier 2 (<=1280, covers 1265/1200): compact tabs, short Ranks label
  assert.match(css, /@media \(min-width:821px\) and \(max-width:1280px\)/);
  assert.match(css, /max-width:1280px\)\{[\s\S]*?\.tl-short\{display:inline\}/);
  // tier 3 (<=1100, covers 1024): icon tabs, active keeps its label
  assert.match(css, /@media \(min-width:821px\) and \(max-width:1100px\)/);
  assert.match(css, /max-width:1100px\)\{[\s\S]*?\.tab svg\{display:block/);
  assert.match(css, /\.tab\.active span\{display:inline\}/);
  // phone header/bottom bar untouched by the desktop tiers
  assert.match(css, /@media \(max-width:820px\)\{[\s\S]*?\.account-btn,\.stats-chip,#sound-toggle\{display:none!important\}/);
});

test("tab a11y: main tabs + panels wired, roving tabindex, arrow keys", () => {
  for (const v of ["rip", "battle", "adventure", "binder", "leaderboard", "arcade", "market", "boosters", "showcase"]) {
    assert.match(html, new RegExp(`id="tab-${v}" aria-controls="view-${v}" aria-selected="(true|false)" aria-label="\\w+" tabindex="(-1|0)"`));
    assert.match(html, new RegExp(`id="view-${v}" class="view[^"]*" role="tabpanel" aria-labelledby="tab-${v}"`));
  }
  assert.match(html, /role="tablist" aria-label="Views"/);
  assert.match(app, /t\.tabIndex = on \? 0 : -1/);
  assert.match(app, /function onTabListKey/);
  for (const k of ["ArrowLeft", "ArrowRight", "Home", "End"]) assert.match(app, new RegExp(k));
  assert.match(app, /tablist\.addEventListener\("keydown", onTabListKey\)/);
  // click handlers unchanged
  assert.match(app, /\.tab"\)\.forEach\(\(t\) => t\.addEventListener\("click", \(\) => switchView\(t\.dataset\.view\)\)\)/);
});

test("tab a11y: Free Market tabs + panel, keyboard nav, focus restored", () => {
  const market = readFileSync(new URL("../market.js", import.meta.url), "utf8");
  assert.match(market, /role="tablist" aria-label="Free Market sections"/);
  assert.match(market, /role="tab" id="fm-tab-\$\{id\}" aria-controls="fm-panel"/);
  assert.match(market, /aria-selected="\$\{FM\.tab === id\}" tabindex="\$\{FM\.tab === id \? 0 : -1\}"/);
  assert.match(market, /role="tabpanel" id="fm-panel" aria-labelledby="fm-tab-\$\{FM\.tab\}"/);
  for (const k of ["ArrowLeft", "ArrowRight", "Home", "End"]) assert.match(market, new RegExp(k));
  assert.match(market, /FM\.focusTab = true; fmLoad\(\)/);
  assert.match(market, /if \(FM\.focusTab\)/);
  // click handlers unchanged
  assert.match(market, /\[data-fm-tab\]"\)\.forEach\(\(b\) => b\.addEventListener\("click"/);
});

test("social meta: canonical, OG and Twitter cards with absolute image", () => {
  assert.match(html, /<link rel="canonical" href="https:\/\/ripbooster\.com\/">/);
  assert.match(html, /property="og:title"/);
  assert.match(html, /property="og:url" content="https:\/\/ripbooster\.com\/"/);
  assert.match(html, /property="og:image" content="https:\/\/ripbooster\.com\/assets\/packs\/base1\.webp"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /name="twitter:image" content="https:\/\/ripbooster\.com\/assets\/packs\/base1\.webp"/);
  assert.match(html, /name="description" content="Free Pokémon pack simulator: open booster packs online[^"]*\$500 signup bonus/);
});

test("rebrand: RipBooster title, header, disclaimer", () => {
  assert.match(html, /<title>RipBooster — Rip Every Pokémon Booster<\/title>/);
  assert.match(html, /property="og:site_name" content="RipBooster"/);
  assert.match(html, /<h1>RipBooster<\/h1>/);
  assert.match(html, /RipBooster is a fan-made simulator, not affiliated with Nintendo, Game Freak, or The Pokémon Company\./);
  assert.doesNotMatch(html, /Pokémon Pack Opening/);
});

test("headers: CSP without inline script, HSTS, cache tiers, worker aligned", () => {
  assert.match(build, /script-src 'self'/);
  assert.doesNotMatch(build, /script-src 'self' 'unsafe-inline'/);
  assert.match(build, /style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com/);
  assert.match(build, /img-src 'self' data: https:\/\/assets\.tcgdex\.net/);
  assert.match(build, /https:\/\/raw\.githubusercontent\.com/);
  assert.match(build, /connect-src 'self' https:\/\/api\.tcgdex\.net/);
  assert.match(build, /frame-ancestors 'none'/);
  assert.match(build, /Strict-Transport-Security: max-age=31536000; includeSubDomains/);
  assert.match(build, /Permissions-Policy: camera=\(\), microphone=\(\), geolocation=\(\)/);
  assert.match(build, /X-Content-Type-Options: nosniff/);
  assert.match(build, /Referrer-Policy: strict-origin-when-cross-origin/);
  assert.match(build, /\/assets\/\*\n {2}Cache-Control: public, max-age=604800/);
  assert.match(build, /\/data\/\*\n {2}Cache-Control: public, max-age=300/);
  assert.match(build, /\/\*\.html\n {2}Cache-Control: no-cache, must-revalidate/);
  // no inline event handlers anywhere the CSP would block
  const arcade = readFileSync(new URL("../arcade.js", import.meta.url), "utf8");
  for (const src of [html, app, cloud, arcade]) assert.doesNotMatch(src, /\son[a-z]+="/);
  assert.match(app, /data-img-fallback/);
  assert.match(app, /addEventListener\("error"/);
  // worker API responses carry the same security headers
  const worker = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  assert.match(worker, /"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"/);
  assert.match(worker, /"Strict-Transport-Security": "max-age=31536000; includeSubDomains"/);
  assert.match(worker, /"X-Content-Type-Options": "nosniff"/);
});

/* ---- playtest batch 2: stale balance / first-run / Charizard ---- */
import vm from "node:vm";

test("balance mutation repaints chooser tiles + every balance display (finding 3)", () => {
  const slice = (start, end) => {
    const a = app.indexOf(start), b = app.indexOf(end, a);
    assert.ok(a >= 0 && b > a, "slice " + start);
    return app.slice(a, b);
  };
  const mkTile = (cls, dataset) => {
    const classes = new Set(cls.split(" "));
    return { dataset, attrs: {},
      classList: { contains: (c) => classes.has(c),
        toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); } },
      setAttribute(k, v) { this.attrs[k] = v; }, _classes: classes };
  };
  const shopTile = mkTile("pack-tile shop-card", { shopSet: "base2", price: "39", name: "Jungle" });
  const selTile = mkTile("pack-tile booster-chip", { set: "base2", price: "39", name: "Jungle" });
  const selBal = { textContent: "" };
  const live = [{ textContent: "" }, { textContent: "" }];
  let marketSynced = null;
  const code = [
    "const canAfford = (p) => adventure.balance >= p;",
    "const balanceLabel = () => '$' + adventure.balance.toFixed(2);",
    "const money = (n) => '$' + Number(n).toFixed(2);",
    "const money0 = (n) => '$' + Math.round(n);",
    "const kingTest = () => false;",
    "const promoVaultBoughtToday = () => false;",
    "const packPrice = () => 39;",
    "const updateStatsChip = () => {};",
    "const adventureNetWorth = () => adventure.balance;",
    "const adventureCollectionValue = () => 0;",
    "const adventureSellAllValue = () => 0;",
    slice("/* ---- central balance rendering", "/* ---- end central balance rendering ---- */"),
    "globalThis.__x = { renderBalance, updateAffordability, scheduleBalanceRender };",
  ].join("\n");
  const ctx = vm.createContext({ console, setTimeout, clearTimeout,
    adventure: { balance: 10, cards: [], packsOpened: 1, spins: 1 },
    playMode: "adventure", wheelSpinning: false, packState: null, currentSet: null,
    window: { fmSyncBalance: (b) => { marketSynced = b; } },
    document: {
      getElementById: (id) => (id === "selector-balance" ? selBal : null),
      querySelectorAll: (sel) => sel.includes("data-balance-live") ? live : [shopTile, selTile],
    } });
  vm.runInContext(code, ctx);
  const { renderBalance, updateAffordability } = ctx.__x;
  updateAffordability(); renderBalance();
  assert.ok(shopTile._classes.has("locked") && selTile._classes.has("locked"));
  assert.match(shopTile.attrs["aria-label"], /need \$29\.00 more/);
  assert.match(selTile.attrs["aria-label"], /need \$29\.00 more/);
  assert.match(selBal.textContent, /balance \$10\.00/);
  // mutation (wheel prize / pack buy / quest cash all land here)
  ctx.adventure.balance = 100;
  updateAffordability(); renderBalance();
  assert.ok(!shopTile._classes.has("locked") && !selTile._classes.has("locked"));
  assert.doesNotMatch(shopTile.attrs["aria-label"], /need .* more/);
  assert.doesNotMatch(selTile.attrs["aria-label"], /need .* more/);
  assert.match(selBal.textContent, /balance \$100\.00/);
  assert.deepEqual(live.map((e) => e.textContent), ["$100.00", "$100.00"]); // summary + hero
  assert.equal(marketSynced, 100); // Free Market cash bar
  // every mutation funnels through saveAdventure -> scheduleBalanceRender
  let scheduled = 0, stored = null;
  const saveCode = slice("function saveAdventure() {", "/* Promo Vault is deliberately");
  const ctx2 = vm.createContext({ console, adventure: { balance: 5 }, LS_ADV: "k",
    localStorage: { setItem: (k, v) => { stored = v; } },
    scheduleBalanceRender: () => { scheduled++; } });
  vm.runInContext(saveCode + "\nglobalThis.__save = saveAdventure;", ctx2);
  ctx2.__save();
  assert.equal(scheduled, 1);
  assert.match(stored, /"balance":5/);
  // scheduler coalesces, retries mid-spin instead of dropping, repaints all
  const sched = slice("function scheduleBalanceRender(delay", "/* ---- end central balance rendering ---- */");
  assert.match(sched, /renderBalance\(\)/);
  assert.match(sched, /updateAffordability\(\)/);
  assert.match(sched, /wheelSpinning\) \{ scheduleBalanceRender\(250\); return; \}/);
  assert.match(sched, /renderAdventure\(false\)/);
  const market = readFileSync(new URL("../market.js", import.meta.url), "utf8");
  assert.match(market, /function fmSyncBalance\(balance\)/);
  assert.match(market, /querySelector\("\.fm-cash b"\)/);
  assert.match(app, /data-price="\$\{price\}" data-name=/); // tiles carry what updateAffordability needs
  assert.match(app, /id="selector-balance"/);
  assert.match(app, /data-balance-live/); // summary + first-run hero
});

test("first-run Adventure: hero first, achievements collapsed until first pack (finding 5)", () => {
  const game = readFileSync(new URL("../game.js", import.meta.url), "utf8");
  // hero slot sits above achievements in the Adventure view
  assert.ok(html.indexOf('id="adv-first-run"') < html.indexOf('id="ach-top"'));
  assert.match(html, /id="adv-shop-panel"/);
  assert.match(app, /function isFirstRunAdventure\(\) \{ return !adventure\.packsOpened; \}/);
  assert.match(app, /Spin the wheel <span aria-hidden="true">→<\/span> Open your first pack/);
  assert.match(app, /data-balance-live>\$\{balanceLabel\(\)\}/);
  assert.match(app, /state === "spin"\) \{ goToWheel\(\); return; \}/); // CTA scrolls to + focuses wheel
  assert.match(app, /getElementById\("adv-shop-panel"\)/);
  assert.match(app, /renderFirstRun\(\);/); // painted by renderAdventure + renderBalance
  // collapse default logic, run for real
  const a = game.indexOf("const ACH_COLLAPSED_KEY"), b = game.indexOf("function renderAchievementsTop", a);
  assert.ok(a >= 0 && b > a);
  const run = (packsOpened, stored) => {
    const ctx = vm.createContext({ console, adventure: { packsOpened },
      localStorage: { getItem: () => stored } });
    vm.runInContext(game.slice(a, b) + "\nglobalThis.__c = achCollapsed;", ctx);
    return ctx.__c();
  };
  assert.equal(run(0, null), true);  // new player: collapsed
  assert.equal(run(3, null), false); // returning player: unchanged (expanded)
  assert.equal(run(0, "0"), false);  // explicit expand persists
  assert.equal(run(3, "1"), true);   // explicit collapse persists
  assert.match(game, /aria-expanded="' \+ !collapsed \+ '" aria-controls="ach-body"/);
  assert.match(game, /localStorage\.setItem\(ACH_COLLAPSED_KEY/);
  // Rip/home first-run already has one obvious primary action; no hint added
  assert.match(app, /"RIP FREE"/);
  assert.match(html, /id="stage-hint">Swipe across the top of the pack/);
});

test("arcade Charizard streak art is constrained in hub cards and headers", () => {
  const arcade = readFileSync(new URL("../arcade.js", import.meta.url), "utf8");
  assert.match(arcade, /<img class="arc-zard" src="\$\{A\.artworkUrl\(6\)\}"/);
  // hub cards clip any overflow
  assert.match(css, /\.arc-card\{[^}]*overflow:hidden/);
  // streak circle fixed small in every context (hub 46px, headers 56px)
  assert.match(css, /\.arc-streak\{[^}]*width:46px;height:46px;max-width:46px;max-height:46px/);
  assert.match(css, /\.arc-streak\.big\{width:56px;height:56px;max-width:56px;max-height:56px\}/);
  assert.match(css, /\.arc-card \.arc-streak\{width:46px;height:46px/);
  assert.match(css, /\.arc-game-head \.arc-streak,\.arc-total \.arc-streak\{width:56px;height:56px/);
  // the <img> itself is sized to its circle (inset:0 alone kept intrinsic size)
  assert.match(css, /\.arc-zard\{[^}]*width:100%;height:100%;max-width:100%;max-height:100%;[^}]*object-fit:contain/);
  assert.doesNotMatch(css, /\.arc-zard\{[^}]*background-image/);
  // cache-busted changed assets (fan-suggestions batch bumped its own files)
  for (const f of ["game.js", "game.css"])
    assert.match(html, new RegExp(f.replace(".", "\\.") + "\\?v=20261223-playtest2"), f);
  for (const f of ["styles.css"])
    assert.match(html, new RegExp(f.replace(".", "\\.") + "\\?v=20261223-seo2"), f);
  // Top Slabs batch bumped its own files
  for (const f of ["market.js", "shared/market.js", "shared/analytics.js",
    "cloud.js", "analytics.js", "cloud.css"])
    assert.match(html, new RegExp(f.replace(".", "\\.") + "\\?v=20261223-topslabs1"), f);
  // Coffee-move batch bumped mystic.css
  for (const f of ["mystic.css"])
    assert.match(html, new RegExp(f.replace(".", "\\.") + "\\?v=20261223-coffee1"), f);
  // 15s grading-scan batch bumped its own files
  for (const f of ["shared/grading.js"])
    assert.match(html, new RegExp(f.replace(".", "\\.") + "\\?v=20261223-gradescan15"), f);
  // SEO batch bumped app.js (deep-link preselect)
  for (const f of ["app.js"])
    assert.match(html, new RegExp(f.replace(".", "\\.") + "\\?v=20261229-mobile-opening1"), f);
});

test("coffee bubble sits above the SEO/FAQ block, exactly once", () => {
  const bubbles = html.match(/class="coffee-bubble"/g) || [];
  assert.equal(bubbles.length, 1);
  const coffeeAt = html.indexOf("coffee-bubble-row");
  const seoAt = html.indexOf('class="seo-faq"');
  const mainEnd = html.indexOf("</main>");
  assert.ok(mainEnd > -1 && coffeeAt > mainEnd, "below the app");
  assert.ok(coffeeAt < seoAt, "above the SEO text");
  assert.match(html, /data-coffee href="https:\/\/buymeacoffee\.com\/knowlogic"/);
});
