import test from "node:test";
import assert from "node:assert/strict";
import {
  TEST_ACCOUNT, isTestUnlimited, registrationDecision, saveDecision,
  clampPct, achievementRows, setCompletionRows,
} from "../shared/progress.js";

/* ---- host test account ("king") ---- */
test("king is unlimited through 2026-12-26 end of day ET, then expires", () => {
  assert.equal(TEST_ACCOUNT.username, "king");
  assert.ok(isTestUnlimited("king", Date.parse("2026-12-19T18:00:00Z")));
  assert.ok(isTestUnlimited("King", Date.parse("2026-12-27T04:59:59Z"))); // Dec 26 23:59:59 EST
  assert.ok(!isTestUnlimited("king", Date.parse("2026-12-27T05:00:00Z"))); // Dec 27 00:00 EST
  assert.ok(!isTestUnlimited("king2", Date.parse("2026-12-19T18:00:00Z")));
  assert.ok(!isTestUnlimited(null));
  assert.ok(!isTestUnlimited(undefined));
});

/* ---- registration opt-out (HIGH bug 1) ---- */
test("unchecked bring-progress = fresh start: no upload, no calendar seed, clear local", () => {
  assert.deepEqual(
    registrationDecision({ bringChecked: false, hasLocalProgress: true }),
    { uploadSave: false, seedCalendar: false, clearLocal: true });
});
test("checked bring-progress moves save AND calendar together", () => {
  assert.deepEqual(
    registrationDecision({ bringChecked: true, hasLocalProgress: true }),
    { uploadSave: true, seedCalendar: true, clearLocal: false });
});
test("unchecked with nothing to bring clears nothing", () => {
  assert.deepEqual(
    registrationDecision({ bringChecked: false, hasLocalProgress: false }),
    { uploadSave: false, seedCalendar: false, clearLocal: false });
});

/* ---- versioned saves (HIGH bug 2: sale rollback) ---- */
test("first save may be forced; force never overrides an existing revision", () => {
  assert.equal(saveDecision({ currentVersion: null, baseVersion: null, force: true }).ok, true);
  assert.equal(saveDecision({ currentVersion: 7, baseVersion: 3, force: true }).ok, false);
  assert.equal(saveDecision({ currentVersion: 7, baseVersion: null, force: true }).ok, false);
});
test("save lands only on the exact revision it was based on", () => {
  assert.equal(saveDecision({ currentVersion: 7, baseVersion: 7, force: false }).ok, true);
  const stale = saveDecision({ currentVersion: 8, baseVersion: 7, force: false });
  assert.equal(stale.ok, false);
  assert.equal(stale.conflict, true);
  assert.equal(stale.version, 8);
});

/* ---- achievement progress math ---- */
test("clampPct bounds and rounds", () => {
  assert.equal(clampPct(0, 10), 0);
  assert.equal(clampPct(5, 10), 50);
  assert.equal(clampPct(25, 10), 100);
  assert.equal(clampPct(-3, 10), 0);
  assert.equal(clampPct(1, 3), 33);
});
test("achievementRows covers every required tier with current/target/%", () => {
  const rows = achievementRows({
    packsOpened: 120, holo: 30, ultra: 2, maxVal: 75, firstEd: 1, bestProfit: 25,
    setsRipped: 9, erasRipped: 5, eraHoloCount: 7, eraTotal: 18, vintage: true,
    chase: { ancientMew: true, surfingPikachu: false, baseCharizard: false },
    godPacks: 0, soldCount: 14, bestBulkSale: 12, totalSold: 640,
    showcaseCount: 32, bestStreak: 9, jackpots: 0, level: 12, netWorth: 830,
    encounters: 3, questDays: 2,
  });
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  for (const id of ["packs_10", "packs_50", "packs_100", "packs_500", "holo_25", "holo_100",
    "val50", "val100", "val500", "chase_mew", "chase_surfing", "chase_zard", "era_master",
    "streak3", "streak7", "streak14", "lvl5", "lvl10", "lvl20", "nw250", "nw1000",
    "god_pack", "first_sale", "bulk_seller", "showcase32"])
    assert.ok(byId[id], "missing row " + id);
  assert.deepEqual([byId.packs_100.current, byId.packs_100.target, byId.packs_100.pct, byId.packs_100.done],
    [100, 100, 100, true]); // current capped at target
  assert.equal(byId.packs_500.pct, 24);
  assert.equal(byId.val50.done, true);
  assert.equal(byId.val100.label, "$75 / $100");
  assert.deepEqual([byId.chase_mew.current, byId.chase_mew.done], [1, true]);
  assert.deepEqual([byId.chase_zard.current, byId.chase_zard.pct, byId.chase_zard.done], [0, 0, false]);
  assert.deepEqual([byId.era_master.current, byId.era_master.target], [7, 18]);
  assert.equal(byId.bulk_seller.done, true);
  assert.equal(byId.showcase32.done, true);
  assert.equal(byId.streak14.pct, 64);
  for (const r of rows) {
    assert.ok(r.pct >= 0 && r.pct <= 100, r.id);
    assert.equal(r.done, r.rawCurrent >= r.target, r.id);
    assert.ok(r.label.includes("/"), r.id);
  }
});
test("achievementRows tolerates an empty snapshot (fresh account)", () => {
  const rows = achievementRows();
  assert.ok(rows.length >= 40);
  assert.ok(rows.every((r) => r.current === 0 && !r.done));
});

/* ---- set completion: ever-pulled, sold cards still count ---- */
test("setCompletionRows: started sets only, deduped, closest first", () => {
  const sets = [
    { id: "base1", name: "Base Set", total: 102 },
    { id: "sv1", name: "Scarlet & Violet", total: 198 },
    { id: "xy1", name: "XY", total: 146 },
  ];
  const rows = setCompletionRows(sets, {
    base1: ["base1-1", "base1-2", "base1-2", "base1-4"], // dupe pulled twice
    sv1: new Set(["sv1-1"]),
    // xy1 never started -> excluded
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].setId, "base1");
  assert.deepEqual([rows[0].current, rows[0].target, rows[0].label], [3, 102, "3 / 102"]);
  assert.equal(rows[1].setId, "sv1");
});
test("setCompletionRows handles missing data", () => {
  assert.deepEqual(setCompletionRows([], {}), []);
  assert.deepEqual(setCompletionRows(null, null), []);
  assert.deepEqual(setCompletionRows([{ id: "x", name: "X", total: 0 }], { x: ["x-1"] }), []);
});
