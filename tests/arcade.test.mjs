// Arcade daily games: 365+ distinct puzzles per game, ET midnight reset,
// wordle scoring, autocomplete, streaks, header wiring.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as A from "../shared/arcade.js";

const data = JSON.parse(readFileSync(new URL("../data/arcade-data.json", import.meta.url), "utf8"));
const wordle = JSON.parse(readFileSync(new URL("../data/wordle.json", import.meta.url), "utf8"));
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const cloud = readFileSync(new URL("../cloud.js", import.meta.url), "utf8");
const arcade = readFileSync(new URL("../arcade.js", import.meta.url), "utf8");
const build = readFileSync(new URL("../scripts/build-cf.mjs", import.meta.url), "utf8");
const css = readFileSync(new URL("../mystic.css", import.meta.url), "utf8");

test("data: 1025 species, 365+ wordle answers, 1460+ cards", () => {
  assert.equal(data.species.length, 1025);
  assert.ok(wordle.answers.length >= 365, wordle.answers.length);
  assert.equal(new Set(wordle.answers.map(([w]) => w)).size, wordle.answers.length);
  for (const [w, g] of wordle.answers) { assert.match(w, /^[A-Z]{5}$/); assert.ok(g >= 0 && g <= 9, w); }
  assert.ok(wordle.answers.filter(([, g]) => g === 0).length >= 365, "timeless lore pool");
  assert.ok(data.cards.length >= 1460, data.cards.length);
  assert.equal(new Set(data.cards.map((c) => c[0])).size, data.cards.length);
  const species = new Set(data.species.map((s) => s[0]));
  for (const c of data.cards) assert.ok(species.has(c[2]), c[2]);
  assert.ok(data.evolutions.length >= 150);
});

test("every game: 365 consecutive days, 365 distinct puzzles", () => {
  const days = Array.from({ length: 365 }, (_, i) => i);
  const distinct = (fn) => new Set(days.map(fn)).size;
  assert.equal(distinct((d) => A.wordleAnswerFor(d, wordle.answers)), 365);
  for (const g of A.IMAGE_GAMES)
    assert.equal(distinct((d) => A.cardFor(g, d, data.cards)[0]), 365, g);
  assert.equal(distinct((d) => A.dexFor(d, data.species).dex), 365);
  assert.equal(distinct((d) => JSON.stringify(A.priceRoundsFor(d, data.cards).map(([a, b]) => [a[0], b[0]]))), 365);
  assert.equal(distinct((d) => JSON.stringify(A.typeRoundsFor(d).map((q) => [q.atk, q.def.join("/"), q.ask]))), 365);
  assert.equal(distinct((d) => {
    const p = A.evolutionFor(d, data.evolutions);
    return [p.chain, p.variant, p.at ?? "", p.shuffle ?? ""].join(":");
  }), 365);
});

test("seed determinism + epoch day index", () => {
  assert.equal(A.dayIndexFor("2026-12-23"), 0);
  assert.equal(A.dayIndexFor("2027-12-23"), 365);
  assert.equal(A.wordleAnswerFor(10, wordle.answers), A.wordleAnswerFor(10, wordle.answers));
  assert.notEqual(A.wordleAnswerFor(10, wordle.answers), A.wordleAnswerFor(11, wordle.answers));
  assert.equal(A.cardFor("zoom", 42, data.cards)[0], A.cardFor("zoom", 42, data.cards)[0]);
});

test("eastern midnight boundary (EST + EDT)", () => {
  // 2026-12-23 04:59 UTC = Dec 22 23:59 EST; 05:00 UTC = Dec 23 00:00 EST
  assert.equal(A.easternDayKey(new Date("2026-12-23T04:59:00Z")), "2026-12-22");
  assert.equal(A.easternDayKey(new Date("2026-12-23T05:00:00Z")), "2026-12-23");
  // EDT: 2027-07-01 03:59 UTC = Jun 30 23:59 EDT; 04:00 = Jul 1
  assert.equal(A.easternDayKey(new Date("2027-07-01T03:59:00Z")), "2027-06-30");
  assert.equal(A.easternDayKey(new Date("2027-07-01T04:00:00Z")), "2027-07-01");
  const ms = A.msUntilEasternMidnight(new Date("2026-12-23T05:00:00Z"));
  assert.ok(Math.abs(ms - 24 * 3600000) < 2000, ms);
  const ms2 = A.msUntilEasternMidnight(new Date("2026-12-23T04:59:30Z"));
  assert.ok(Math.abs(ms2 - 30000) < 2000, ms2);
});

test("wordle scoring incl. duplicate letters", () => {
  assert.deepEqual(A.scoreWordle("EEVEE", "EEVEE"),
    ["correct", "correct", "correct", "correct", "correct"]);
  assert.deepEqual(A.scoreWordle("SPEED", "EEVEE"),
    ["absent", "absent", "present", "correct", "absent"]);
  assert.deepEqual(A.scoreWordle("EPEEE", "EEVEE"),
    ["correct", "absent", "present", "correct", "correct"]);
  assert.deepEqual(A.scoreWordle("EERIE", "EEVEE"),
    ["correct", "correct", "absent", "absent", "correct"]);
  assert.deepEqual(A.scoreWordle("ARBOK", "ZUBAT"),
    ["present", "absent", "correct", "absent", "absent"]);
  const valid = new Set(wordle.guesses.split(" "));
  for (const [w] of wordle.answers) assert.ok(valid.has(w), w);
  assert.ok(valid.size >= 2000);
});

test("autocomplete: Za -> Zapdos first, prefix before contains", () => {
  const za = A.autocompleteSpecies("Za", data.species);
  assert.equal(za[0].name, "Zapdos");
  assert.equal(za[0].dex, 145);
  assert.deepEqual(za[0].types, ["electric", "flying"]);
  const chu = A.autocompleteSpecies("chu", data.species);
  assert.ok(chu.some((x) => x.name === "Pikachu"));
  assert.equal(A.autocompleteSpecies("", data.species).length, 0);
  assert.ok(A.nameMatches("zapdos", "Zapdos"));
  assert.ok(A.nameMatches("Mr Mime", "Mr. Mime"));
  assert.ok(A.nameMatches("nidoran", "Nidoran♀"));
  assert.ok(!A.nameMatches("Zapdos", "Articuno"));
});

test("blur/zoom/shard progression; zoom crop avoids face zone", () => {
  assert.ok(A.blurFor(0) > A.blurFor(3) && A.blurFor(3) > A.blurFor(6));
  assert.equal(A.blurFor(0, true), 0);
  assert.equal(A.zoomFor(0), 8);
  assert.equal(A.zoomFor(6), 1);
  assert.equal(A.zoomFor(0, true), 1);
  for (let d = 0; d < 365; d++) {
    const o = A.zoomOrigin(d);
    // never center-top face zone
    assert.ok(!(o.x > 30 && o.x < 70 && o.y < 55), `${d} ${o.x},${o.y}`);
    assert.ok(o.y >= 30);
  }
  assert.equal(A.shardConvergence(0, 0), 0);
  assert.ok(A.shardConvergence(60000, 0) > A.shardConvergence(1000, 0));
  assert.ok(A.shardConvergence(0, 3) > A.shardConvergence(0, 1));
  assert.equal(A.shardConvergence(0, 0, true), 1);
});

test("type chart + rounds have exactly one satisfying option", () => {
  assert.equal(A.typeMultiplier("electric", ["water", "flying"]), 4);
  assert.equal(A.typeMultiplier("electric", ["ground"]), 0);
  assert.equal(A.typeMultiplier("fairy", ["dragon", "dark"]), 4);
  assert.ok(A.typeQuestions().length >= 365 * 1);
  for (let d = 0; d < 60; d++) for (const q of A.typeRoundsFor(d)) {
    const ok = q.options.filter((t) => {
      const m = A.typeMultiplier(t, q.def);
      return q.ask === "super" ? m > 1 : q.ask === "immune" ? m === 0 : (m < 1 && m > 0);
    });
    assert.deepEqual(ok, [q.atk]);
    assert.equal(q.options.length, 4);
  }
});

test("streak logic: win streaks, breaks, live display", () => {
  let s = null;
  s = A.applyResult(s, "2026-12-23", true);
  assert.equal(s.streak, 1);
  s = A.applyResult(s, "2026-12-24", true);
  assert.equal(s.streak, 2);
  s = A.applyResult(s, "2026-12-24", true); // same day no double count
  assert.equal(s.played, 2);
  assert.equal(A.liveStreak(s, "2026-12-25"), 2); // yesterday's win still live
  assert.equal(A.liveStreak(s, "2026-12-26"), 0); // broken
  s = A.applyResult(s, "2026-12-26", false);
  assert.equal(s.streak, 0);
  assert.equal(s.best, 2);
});

test("header: badge avatar + arcade/market icons wired; shelf binder-only", () => {
  assert.match(html, /id="header-arcade"/);
  assert.match(html, /id="header-market"/);
  assert.match(html, /id="avatar-btn"/);
  assert.match(html, /id="view-arcade"/);
  assert.match(html, /data-more-view="arcade"/);
  assert.doesNotMatch(html, /main-badge-chip/);
  assert.match(app, /function renderAvatar/);
  assert.match(app, /header-arcade.*switchView\("arcade"\)/s);
  assert.match(app, /header-market.*switchView\("market"\)/s);
  assert.match(app, /avatar-btn.*switchView\("binder"\)/s);
  assert.doesNotMatch(cloud, /profile-badges/);
  assert.match(cloud, /ppo-arcade-v1/);
  assert.match(build, /"arcade\.js"/);
  assert.match(build, /"shared\/arcade\.js"/);
  assert.match(build, /"data\/arcade-data\.json"/);
  assert.match(build, /"data\/wordle\.json"/);
});

test("arcade client: charizard streak, autocomplete, midnight rollover, XP only", () => {
  assert.match(arcade, /arc-zard/);
  assert.match(arcade, /arc-flame-num/);
  assert.match(arcade, /artworkUrl\(6\)/); // Charizard official artwork streak
  assert.match(arcade, /autocompleteSpecies/);
  assert.match(arcade, /ArrowDown/);
  assert.match(arcade, /msUntilEasternMidnight|easternDayKey/);
  assert.match(arcade, /New Arcade day/);
  assert.match(arcade, /Game\.addXP/);
  assert.doesNotMatch(arcade, /adventure\.balance\s*\+=/);
  for (const g of ["wordle", "shard", "blur", "zoom", "silhouette", "price", "dex", "type", "evolution"])
    assert.match(arcade, new RegExp(`id: "${g}"`));
});

test("gen selector: 365 distinct days per game for 151-only, All, Gen1+2", () => {
  const days = Array.from({ length: 365 }, (_, i) => i);
  const distinct = (fn) => new Set(days.map(fn)).size;
  for (const gens of [[1], A.ALL_GENS, [1, 2], [9]]) {
    const sig = A.genSig(gens);
    const pool = A.speciesInGens(data.species, gens);
    assert.ok(pool.every((sp) => gens.includes(sp.gen)), sig);
    assert.equal(distinct((d) => A.wordleAnswerFor(d, wordle.answers, gens, sig)), 365, "wordle " + sig);
    for (const g of A.IMAGE_GAMES)
      assert.equal(distinct((d) => { const p = A.artPuzzleFor(g, d, pool, sig); return p.dex + ":" + p.variant; }), 365, g + " " + sig);
    assert.equal(distinct((d) => { const p = A.dexPuzzleFor(d, pool, sig); return p.dex + ":" + p.mode; }), 365, "dex " + sig);
    const chains = A.chainsInGens(data.evolutions, data.species, gens);
    assert.equal(distinct((d) => {
      const p = A.evolutionFor(d, chains, sig);
      return [p.names.join(">"), p.variant, p.at ?? "", p.shuffle ?? ""].join(":");
    }), 365, "evolution " + sig);
    assert.equal(distinct((d) => JSON.stringify(A.typeRoundsFor(d, 5, gens, sig, pool)
      .map((q) => [q.dex, q.atk, q.ask]))), 365, "type " + sig);
    const dexOf = new Map(data.species.map(([n], i) => [n, i + 1]));
    let cards = data.cards.filter((c) => dexOf.has(c[2]) && gens.includes(A.genOfDex(dexOf.get(c[2]))));
    if (cards.filter((c) => (c[5] || 0) > 0).length < 10) cards = data.cards;
    assert.equal(distinct((d) => JSON.stringify(A.priceRoundsFor(d, cards, 5, sig)
      .map(([a, b]) => [a[0], b[0]]))), 365, "price " + sig);
  }
  // gen filter respected: 151-only art/dex never leaves Gen 1
  const pool151 = A.speciesInGens(data.species, [1]);
  assert.equal(pool151.length, 151);
  for (let d = 0; d < 365; d++) {
    assert.ok(A.artPuzzleFor("zoom", d, pool151, "1").dex <= 151);
    assert.ok(A.dexPuzzleFor(d, pool151, "1").dex <= 151);
  }
  assert.equal(A.genOfDex(25), 1); assert.equal(A.genOfDex(249), 2);
  assert.equal(A.genOfDex(906), 9); assert.equal(A.GEN_ICONS[0], 25);
  assert.deepEqual(A.normalizeGens([]), A.ALL_GENS);
  assert.equal(A.genSig([2, 1, 1]), "1-2");
});

test("art-only games: official artwork, no card frame; silhouette backdrop", () => {
  assert.match(A.artworkUrl(25), /official-artwork\/25\.png$/);
  assert.match(arcade, /artPuzzleFor/);
  assert.doesNotMatch(arcade, /cardFor\(gameId/);
  assert.match(arcade, /arc-art-stage silhouette/);
  assert.match(css, /\.arc-art-stage\.silhouette\{background:radial-gradient/);
  assert.match(arcade, /never the face first/);
});

test("next-game flow + shard constant motion", () => {
  assert.equal(A.nextGameId(A.GAME_IDS, ["wordle"], "wordle"), "shard");
  assert.equal(A.nextGameId(A.GAME_IDS, A.GAME_IDS, "dex"), null);
  assert.equal(A.nextGameId(A.GAME_IDS, ["wordle", "shard"], "shard"), "blur");
  assert.match(arcade, /Next game:/);
  assert.match(arcade, /All Arcade games done today/);
  assert.match(arcade, /doneFooterHTML/);
  const tile = { dx: 60, dy: -40, rot: 30, phase: 1.3, speed: 0.9 };
  const a = A.shardOffset(tile, 5000, 0.9), b = A.shardOffset(tile, 6500, 0.9);
  assert.notDeepEqual(a, b); // still drifting near convergence
  assert.deepEqual(A.shardOffset(tile, 5000, 1, true), { dx: 0, dy: 0, rot: 0 });
});

test("header pass 2: right cluster, no stray oval on phone, gen chips", () => {
  assert.match(html, /class="header-right"/);
  assert.match(css, /\.header-right\{display:flex/);
  assert.match(css, /\.account-btn,\.stats-chip,#sound-toggle\{display:none!important\}/);
  assert.match(arcade, /data-gen-preset="151"/);
  assert.match(arcade, /151\+ · All/);
  assert.match(arcade, /GEN_ICONS/);
  assert.match(css, /\.arc-gen-chip\.on/);
});
