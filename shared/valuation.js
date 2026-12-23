/* Adventure valuation — ONE basis everywhere (2026-12-23 decision):
   score / net worth = balance + held cards at full RAW market value
   (slab/grade premium excluded — collector value, Free Market only).
   The shop still pays 88% of market when you sell, so selling a card
   swaps market value for 88% cash and the score dips by that 12% house
   cut. Sell-all proceeds are a separate, clearly-labelled number.
   Shared by the browser (window.PPOValuation), the Worker leaderboard
   (authoritative), and the Node tests, so client and server can never
   drift onto different bases again. No DOM, no storage, no fetch. */
import { SELL_RATE } from "./pricing.js";

export { SELL_RATE };
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
export const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

/* Market value of held cards, from an iterable of per-card market values
   (callers resolve price/floor/digital rules for their side). */
export function heldMarketValue(values) {
  let total = 0;
  for (const v of values || []) total += num(v);
  return round2(total);
}
/* What selling every one of those cards to the shop actually pays:
   88% per card, rounded per card exactly like the sell buttons. */
export function sellAllProceeds(values) {
  let total = 0;
  for (const v of values || []) total += Math.round(num(v) * SELL_RATE * 100) / 100;
  return round2(total);
}
/* The score. Balance may be any finite number; held is market value. */
export function netWorth(balance, heldMarket) {
  const b = Number(balance);
  return round2((Number.isFinite(b) ? b : 0) + num(heldMarket));
}

/* ---------- leaderboard earnings (server-authoritative form) ----------
   Earnings = net gain = balance + market value of Adventure cards held
   (a run starts at $0 and nothing is handed out except through play).
   Computed via the identity so plausibility caps can bound each input:
     rewards = balance + spent - sold   (cash that came from play)
     pulled  = heldMarket + sold        (held at market; sold already
                                         converted to 88% cash, so it
                                         counts at what it became)
     earnings = cappedRewards + cappedPulled - spent
              == balance + heldMarket on an honest, uncapped save.
   Selling therefore lowers earnings by the 12% shop cut, and buying a
   pack can never raise it. Free Market escrow stays excluded: a listed
   card leaves `cards` (held drops), escrowed cash/bids debit balance
   and count as spent until refunded (earnings drop by the escrow), and
   settlement moves card/proceeds exactly once — see worker/market.js. */
export const LB_CAPS = {
  maxCard: 25000,          // no single card counts for more than this
  perPackCards: 12,        // a run can't hold more cards than it opened
  perPackCardValue: 1500,  // ...nor hold cards worth more than this per pack opened (plus the base)
  baseCardValue: 2000,
  baseCash: 1500,          // cash-in ceiling = base + per day + per pack
  perDayCash: 800,
  perDayCalendar: 300,
  perPackCash: 40,
  hardMax: 1000000,
};
export function leaderboardEarnings(input = {}) {
  const balance = num(input.balance);
  const spent = num(input.totalSpent);
  const sold = num(input.totalSold);
  const packs = Math.floor(num(input.packsOpened));
  const spins = Math.floor(num(input.spins));
  const heldCount = Math.floor(num(input.heldCount));
  const days = Math.max(1, Math.floor(num(input.accountAgeDays)) || 1);
  let held = num(input.heldMarket); // MARKET value — never the 88% sell price
  let capped = false;
  const cap = (v, max) => { if (v > max) { capped = true; return max; } return v; };
  // you can't hold more cards than your packs contained
  if (heldCount > packs * LB_CAPS.perPackCards + 5) {
    capped = true;
    held = held * ((packs * LB_CAPS.perPackCards + 5) / heldCount);
  }
  /* Pulled-value ceiling, scaled by 1/SELL_RATE: the pre-2026-12-23 cap
     bounded held cards at their 88% sell value, so dividing preserves
     exactly the same headroom for a legit held collection now that held
     counts at market. An edited save gains no extra room beyond the
     same market-basis uplift every honest score gets. */
  const pulledCap = (LB_CAPS.baseCardValue + packs * LB_CAPS.perPackCardValue) / SELL_RATE;
  const pulled = cap(held + sold, pulledCap);
  const rewards = cap(Math.max(0, balance + spent - sold),
    LB_CAPS.baseCash + days * (LB_CAPS.perDayCash + LB_CAPS.perDayCalendar) + packs * LB_CAPS.perPackCash);
  let earnings = rewards + pulled - spent;
  // nothing earned before a first spin or pack
  if (!spins && !packs && earnings > 0) { capped = true; earnings = 0; }
  earnings = cap(Math.max(0, earnings), LB_CAPS.hardMax);
  return { earnings: round2(earnings), capped, held: round2(held), rewards: round2(rewards) };
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOValuation = { SELL_RATE, heldMarketValue, sellAllProceeds, netWorth, leaderboardEarnings, LB_CAPS };
}
