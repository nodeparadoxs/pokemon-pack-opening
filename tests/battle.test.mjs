// Rip Battle pure logic: validation, totals, winner, hit announcements.
import test from "node:test";
import assert from "node:assert/strict";
import { validBattleName, battleTotal, packTotal, battleWinner,
  validateBattleResult, battleHitAnnouncements, BATTLE_PACK_COUNTS, BATTLE_LEGACY_PACK_COUNTS,
  battleSequentialReveal, battleMigrateArenaState, battlePadSplit,
  BATTLE_PAD_GOOD_MIN, BATTLE_BOTS, battleBotByKey, pickBattleBot,
  battleBotQuip, battleBotReveal } from "../shared/battle.js";

const card = (value, name = "Card") => ({ id: "base1-4", name, image: "https://assets.tcgdex.net/en/base/base1/4/low.webp", rarity: "Rare", value });
const pack = (values, setId = "base1") => ({ setId, cards: values.map((v) => card(v)) });

test("pack counts are 1/2/3", () => assert.deepEqual(BATTLE_PACK_COUNTS, [1, 2, 3]));
test("legacy 5/10-pack battles can still submit", () => {
  assert.deepEqual(BATTLE_LEGACY_PACK_COUNTS, [5, 10]);
  for (const n of [5, 10]) {
    const r = validateBattleResult(Array.from({ length: n }, () => pack([1])), { packCount: n, expectedSetId: "base1" });
    assert.equal(r.packs.length, n);
  }
});
test("2-pack and 3-pack results validate", () => {
  assert.equal(validateBattleResult([pack([1]), pack([2])], { packCount: 2, expectedSetId: "base1" }).total, 3);
  assert.equal(validateBattleResult([pack([1]), pack([2]), pack([3])], { packCount: 3, expectedSetId: "base1" }).total, 6);
});

test("guest names 2-20 clean chars", () => {
  assert.equal(validBattleName("King"), null);
  assert.equal(validBattleName("xX Ripper_Xx"), null);
  assert.match(validBattleName("K"), /2–20/);
  assert.match(validBattleName("a".repeat(21)), /2–20/);
  assert.match(validBattleName("<script>"), /letters/);
  assert.match(validBattleName(""), /2–20/);
});

test("totals recomputed from card values, rounded to cents", () => {
  assert.equal(packTotal(pack([1.01, 2.5, 0.1])), 3.61);
  assert.equal(battleTotal([pack([10, 5]), pack([2.25])]), 17.25);
  assert.equal(battleTotal([]), 0);
});

test("winner: highest total, tie is a draw", () => {
  assert.equal(battleWinner(100, 99.99), "creator");
  assert.equal(battleWinner(50, 50.01), "opponent");
  assert.equal(battleWinner(42.5, 42.5), "draw");
});

test("result validation: exact pack count and confirmed set", () => {
  const ok = validateBattleResult([pack([5, 1]), pack([20])], { packCount: 4, expectedSetId: "base1" });
  // 4 is not a legal battle size (new or legacy)
  assert.match(ok.error, /Bad pack count/);
  const good = validateBattleResult([pack([5, 1])], { packCount: 1, expectedSetId: "base1" });
  assert.equal(good.total, 6);
  assert.equal(good.packs[0].total, 6);
  assert.match(validateBattleResult([pack([5])], { packCount: 3, expectedSetId: "base1" }).error, /exactly/);
  assert.match(validateBattleResult([pack([5], "base2")], { packCount: 1, expectedSetId: "base1" }).error, /confirmed/);
});

test("result validation: card count, value caps, image allowlist", () => {
  const many = { setId: "base1", cards: Array.from({ length: 13 }, () => card(1)) };
  assert.match(validateBattleResult([many], { packCount: 1, expectedSetId: "base1" }).error, /wrong number/);
  assert.match(validateBattleResult([pack([-1])], { packCount: 1 }).error, /out of range/);
  assert.match(validateBattleResult([pack([999999])], { packCount: 1 }).error, /out of range/);
  assert.match(validateBattleResult([pack([20000, 20000])], { packCount: 1 }).error, /pack total/);
  const evil = validateBattleResult([{ setId: "base1", cards: [{ ...card(5), image: "https://evil.example/x.png" }] }],
    { packCount: 1, expectedSetId: "base1" });
  assert.equal(evil.packs[0].cards[0].image, null);
  const noId = validateBattleResult([{ setId: "base1", cards: [{ ...card(5), id: "" }] }], { packCount: 1 });
  assert.match(noId.error, /missing its id/);
});

test("hit announcements: $20+ cards biggest-first, else best card", () => {
  const packs = [pack([1, 25, 3]), pack([120, 20, 0.5])];
  const hits = battleHitAnnouncements(packs);
  assert.deepEqual(hits.map((h) => h.value), [120, 25, 20]);
  assert.deepEqual(hits.map((h) => h.pack), [2, 1, 2]);
  const quiet = battleHitAnnouncements([pack([1, 7.5, 2])]);
  assert.equal(quiet.length, 1);
  assert.equal(quiet[0].value, 7.5);
  assert.deepEqual(battleHitAnnouncements([]), []);
  const heater = battleHitAnnouncements(Array.from({ length: 10 }, () => pack([50, 60])));
  assert.equal(heater.length, 10); // capped, no chat flood
});

test("sequential reveal maps a card total onto pack-by-pack position", () => {
  assert.deepEqual(battleSequentialReveal([10, 10, 10], 0), { pack: 0, shown: 0, revealed: 0 });
  assert.deepEqual(battleSequentialReveal([10, 10, 10], 4), { pack: 0, shown: 4, revealed: 4 });
  // exactly one pack shown: stay on it, waiting for "Next pack"
  assert.deepEqual(battleSequentialReveal([10, 10, 10], 10), { pack: 0, shown: 10, revealed: 10 });
  assert.deepEqual(battleSequentialReveal([10, 10, 10], 11), { pack: 1, shown: 1, revealed: 11 });
  assert.deepEqual(battleSequentialReveal([10, 10, 10], 30), { pack: 2, shown: 10, revealed: 30 });
  assert.deepEqual(battleSequentialReveal([10, 10], 999), { pack: 1, shown: 10, revealed: 20 }); // clamped
  assert.deepEqual(battleSequentialReveal([], 5), { pack: 0, shown: 0, revealed: 0 });
});

test("old row-by-row arena state migrates without losing packs", () => {
  const packs = [pack([1, 2, 3]), pack([4, 5, 6]), pack([7, 8, 9])];
  // row 1 flipped past + current row face up = 2 cards revealed per pack = 6 total
  const m = battleMigrateArenaState({ packs, row: 1, flipped: true, sent: 2 });
  assert.equal(m.packs, packs); // same drawn packs, no reroll
  assert.deepEqual({ pack: m.pack, shown: m.shown, sent: m.sent }, { pack: 1, shown: 3, sent: 2 });
  // nothing flipped yet
  assert.deepEqual(battleMigrateArenaState({ packs, row: 0, flipped: false, sent: 0 }),
    { packs, pack: 0, shown: 0, sent: 0 });
  // fully revealed old arena lands all-revealed, ready to submit
  const done = battleMigrateArenaState({ packs, row: 3, flipped: false, sent: 3 });
  assert.deepEqual({ pack: done.pack, shown: done.shown }, { pack: 2, shown: 3 });
  // new-format state passes through, clamped
  assert.deepEqual(battleMigrateArenaState({ packs, pack: 9, shown: 99, sent: 4 }),
    { packs, pack: 2, shown: 3, sent: 4 });
  assert.equal(battleMigrateArenaState(null), null);
  assert.equal(battleMigrateArenaState({ packs: [] }), null);
});

test("pad split: $2+ or high-rarity on the pad, rest in the bulk pile", () => {
  const tierOf = (r) => ({ "Illustration rare": 92, "Double rare": 80, Rare: 70, Common: 10 })[r] ?? 50;
  const cards = [
    { name: "Bulk A", rarity: "Common", value: 0.14 },
    { name: "Chase", rarity: "Illustration rare", value: 83.4 },
    { name: "Cheap IR", rarity: "Illustration rare", value: 1.1 },   // rarity earns the pad
    { name: "Solid rare", rarity: "Rare", value: 2.0 },              // exactly at the bar
    { name: "Almost", rarity: "Double rare", value: 1.99 },          // under both bars -> pile
    { name: "Bulk B", rarity: "Common", value: 0.2 },
  ];
  const { good, bulk, goodTotal, bulkTotal } = battlePadSplit(cards, tierOf);
  assert.deepEqual(good.map((c) => c.name), ["Chase", "Solid rare", "Cheap IR"]); // biggest first
  assert.deepEqual(bulk.map((c) => c.name), ["Bulk A", "Almost", "Bulk B"]);      // reveal order kept
  assert.equal(goodTotal, 86.5);
  assert.equal(bulkTotal, 2.33);
  assert.equal(BATTLE_PAD_GOOD_MIN, 2);
  // no tier function: value bar only
  assert.deepEqual(battlePadSplit(cards).good.map((c) => c.name), ["Chase", "Solid rare"]);
  assert.deepEqual(battlePadSplit([]), { good: [], bulk: [], goodTotal: 0, bulkTotal: 0 });
  assert.deepEqual(battlePadSplit(null).bulk, []);
});

test("vs random bots: market personas with quips for every moment", () => {
  assert.equal(BATTLE_BOTS.length, 8);
  assert.deepEqual(BATTLE_BOTS.map((b) => b.name),
    ["BargainBee", "VintageVince", "ModernMia", "AuctionAndy",
     "WhaleWanda", "WantListWes", "FlipFlopFinn", "SteadySue"]);
  for (const bot of BATTLE_BOTS) {
    assert.equal(battleBotByKey(bot.key), bot);
    for (const kind of ["start", "hit", "win", "lose"])
      assert.ok(battleBotQuip(bot, kind, 1).length > 3, bot.name + " " + kind);
  }
  assert.equal(battleBotByKey("nope"), null);
  assert.equal(battleBotQuip(null, "hit"), "");
});

test("vs random pick: random persona, rematch excludes the last bot", () => {
  assert.equal(pickBattleBot(() => 0).name, "BargainBee");
  assert.equal(pickBattleBot(() => 0.999).name, "SteadySue");
  for (let i = 0; i < 50; i++)
    assert.notEqual(pickBattleBot(Math.random, "bargainbee").key, "bargainbee");
  // degenerate rand values clamp instead of crashing
  assert.ok(pickBattleBot(() => -5));
  assert.ok(pickBattleBot(() => NaN));
});

test("bot reveal slice: sequential, clamped, done at the last card", () => {
  const packs = [pack([1, 2, 3]), pack([4, 5])];
  const zero = battleBotReveal(packs, 0);
  assert.deepEqual(zero.packs.map((p) => p.cards.length), [0, 0]);
  assert.equal(zero.totalCards, 5);
  assert.equal(zero.done, false);
  const mid = battleBotReveal(packs, 4);
  assert.deepEqual(mid.packs.map((p) => p.cards.map((c) => c.value)), [[1, 2, 3], [4]]);
  assert.equal(mid.done, false);
  const full = battleBotReveal(packs, 999);
  assert.equal(full.revealed, 5);
  assert.equal(full.done, true);
  assert.deepEqual(full.packs.map((p) => p.cards.length), [3, 2]);
  assert.deepEqual(battleBotReveal(null, 3), { revealed: 0, totalCards: 0, done: false, packs: [] });
  assert.equal(battleBotReveal(packs, -2).revealed, 0);
});
