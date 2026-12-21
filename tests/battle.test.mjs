// Rip Battle pure logic: validation, totals, winner, hit announcements.
import test from "node:test";
import assert from "node:assert/strict";
import { validBattleName, battleTotal, packTotal, battleWinner,
  validateBattleResult, battleHitAnnouncements, BATTLE_PACK_COUNTS } from "../shared/battle.js";

const card = (value, name = "Card") => ({ id: "base1-4", name, image: "https://assets.tcgdex.net/en/base/base1/4/low.webp", rarity: "Rare", value });
const pack = (values, setId = "base1") => ({ setId, cards: values.map((v) => card(v)) });

test("pack counts are 1/3/5", () => assert.deepEqual(BATTLE_PACK_COUNTS, [1, 3, 5]));
test("legacy 10-pack battles can still submit", () => { const r = validateBattleResult(Array.from({length:10},()=>pack([1])), { packCount: 10, expectedSetId: "base1" }); assert.equal(r.packs.length, 10); });
test("3-pack results validate", () => { const r = validateBattleResult([pack([1]),pack([2]),pack([3])], { packCount: 3, expectedSetId: "base1" }); assert.equal(r.total, 6); });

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
  const ok = validateBattleResult([pack([5, 1]), pack([20])], { packCount: 2, expectedSetId: "base1" });
  // 2 is not a legal battle size
  assert.match(ok.error, /Bad pack count/);
  const good = validateBattleResult([pack([5, 1])], { packCount: 1, expectedSetId: "base1" });
  assert.equal(good.total, 6);
  assert.equal(good.packs[0].total, 6);
  assert.match(validateBattleResult([pack([5])], { packCount: 5, expectedSetId: "base1" }).error, /exactly/);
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
