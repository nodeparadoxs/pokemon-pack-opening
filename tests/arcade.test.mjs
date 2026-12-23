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
  assert.equal(new Set(wordle.answers).size, wordle.answers.length);
  for (const w of wordle.answers) assert.match(w, /^[A-Z]{5}$/);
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
    return [p.chain, p.variant, p.at ?? ""].join(":");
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
  for (const w of wordle.answers) assert.ok(valid.has(w), w);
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
  assert.match(css, /base\/base1\/4\/high\.webp/);
  assert.match(arcade, /autocompleteSpecies/);
  assert.match(arcade, /ArrowDown/);
  assert.match(arcade, /msUntilEasternMidnight|easternDayKey/);
  assert.match(arcade, /New Arcade day/);
  assert.match(arcade, /Game\.addXP/);
  assert.doesNotMatch(arcade, /adventure\.balance\s*\+=/);
  for (const g of ["wordle", "shard", "blur", "zoom", "silhouette", "price", "dex", "type", "evolution"])
    assert.match(arcade, new RegExp(`id: "${g}"`));
});
