// Valuation basis (2026-12-23 decision): score/net worth = balance +
// held cards at MARKET value everywhere. The shop pays 88%, so selling
// dips the score by the house cut; sell-all proceeds are separate.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { netWorth, heldMarketValue, sellAllProceeds, leaderboardEarnings, SELL_RATE }
  from "../shared/valuation.js";

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const worker = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const build = readFileSync(new URL("../scripts/build-cf.mjs", import.meta.url), "utf8");

test("net worth counts held cards at market, sell-all at 88% per card", () => {
  assert.equal(SELL_RATE, 0.88);
  assert.equal(heldMarketValue([100, 50.25, 0, null]), 150.25);
  assert.equal(netWorth(50, 100), 150);
  assert.equal(sellAllProceeds([100]), 88);
  // per-card rounding, exactly like the sell buttons (not 88% of total)
  assert.equal(sellAllProceeds([0.06, 0.06]), 0.1);
});

test("leaderboard earnings == balance + held market on an honest save (client/server parity)", () => {
  const save = { balance: 50, totalSpent: 80, totalSold: 0, packsOpened: 10,
    spins: 5, heldCount: 40, heldMarket: 100, accountAgeDays: 10 };
  const r = leaderboardEarnings(save);
  assert.equal(r.earnings, 150);
  assert.equal(r.earnings, netWorth(save.balance, save.heldMarket)); // same number the client shows
  assert.equal(r.held, 100); // market, not 88
  assert.equal(r.capped, false);
});

test("selling to the shop lowers the score by the 12% house cut", () => {
  const before = leaderboardEarnings({ balance: 50, totalSpent: 80, totalSold: 0,
    packsOpened: 10, spins: 5, heldCount: 1, heldMarket: 100, accountAgeDays: 10 });
  // sell the $100 card for $88: balance +88, held -> 0, sold += 88
  const after = leaderboardEarnings({ balance: 138, totalSpent: 80, totalSold: 88,
    packsOpened: 10, spins: 5, heldCount: 0, heldMarket: 0, accountAgeDays: 10 });
  assert.equal(before.earnings, 150);
  assert.equal(after.earnings, 138);
  assert.equal(before.earnings - after.earnings, 12);
});

test("Free Market escrow is excluded until refund/settlement", () => {
  const base = { balance: 50, totalSpent: 80, totalSold: 0, packsOpened: 10,
    spins: 5, heldCount: 1, heldMarket: 100, accountAgeDays: 10 };
  assert.equal(leaderboardEarnings(base).earnings, 150);
  // listed card escrows out of adv.cards: held drops, score drops with it
  assert.equal(leaderboardEarnings({ ...base, heldCount: 0, heldMarket: 0 }).earnings, 50);
  // want/bid escrow: balance -40, totalSpent +40 (worker/market.js debit)
  assert.equal(leaderboardEarnings({ ...base, balance: 10, totalSpent: 120 }).earnings, 110);
  // refund reverses the debit exactly
  assert.equal(leaderboardEarnings(base).earnings, 150);
});

test("plausibility caps still bound edited saves; nothing before first spin/pack", () => {
  const r = leaderboardEarnings({ balance: 0, totalSpent: 0, totalSold: 0,
    packsOpened: 1, spins: 1, heldCount: 5, heldMarket: 100000, accountAgeDays: 1 });
  assert.equal(r.capped, true);
  // pulled cap preserves pre-change headroom: (2000 + 1500) / 0.88
  assert.equal(r.earnings, Math.round((3500 / 0.88) * 100) / 100);
  assert.equal(leaderboardEarnings({ balance: 500, heldMarket: 500, heldCount: 1 }).earnings, 0);
});

test("worker and client both run the shared market-basis code", () => {
  assert.match(worker, /import \{ leaderboardEarnings, LB_CAPS \} from "\.\.\/shared\/valuation\.js"/);
  assert.match(worker, /heldMarket: cards\.reduce/);
  assert.doesNotMatch(worker, /\* SELL_RATE/); // the old 88% board is gone
  assert.match(app, /PPOValuation\.netWorth\(adventure\.balance, adventureCollectionValue\(\)\)/);
  assert.match(app, /function lbEarningsLocal\(\) \{[^}]*adventureNetWorth\(\)/);
  assert.doesNotMatch(app, /lbEarningsLocal[\s\S]{0,200}payoutOf/);
  // market + sell-all shown as separate labelled numbers
  assert.match(app, /cards \$\{money\(adventureCollectionValue\(\)\)\} raw market · sell-all \$\{money\(adventureSellAllValue\(\)\)\} \(88% of raw\)/);
  assert.match(app, /COLLECTION VALUE \(SLABS INCL\.\)/);
  assert.match(app, /ADVENTURE SELL-ALL \(88%\)/);
  assert.match(app, /Pack market value/);
  assert.match(app, /sell-all proceeds \$\{money\(sellTotal\)\} \(88%\)/);
  // rules copy says it plainly, escrow included
  assert.match(html, /balance \+ the market value of the cards you still hold/);
  assert.match(html, /selling slightly lowers your score by the shop's 12% cut/);
  assert.match(html, /escrowed in the Free Market don't count/);
  assert.match(app, /still hold at full market value\. Selling to the shop pays 88%/);
  // shipped to the browser (valuation imports pricing, so both ship)
  assert.match(html, /shared\/valuation\.js\?v=/);
  assert.match(build, /"shared\/valuation\.js"/);
  assert.match(build, /"shared\/pricing\.js"/);
});
