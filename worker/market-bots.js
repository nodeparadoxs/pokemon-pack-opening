/* Free Market bots: 8 trainer accounts that keep the shelves stocked.
   They are real rows in `users` (unusable password hash, so nobody can sign
   in as one) flagged in `market_bots`, shown with a 🤖 next to their name,
   and excluded from the leaderboard. They trade through the exact same
   core ops as HTTP players (worker/market.js *For functions), so escrow,
   the 50–250% price band and the 5% tax all apply to them identically.

   Quality floor: bots only list/want/buy/bid/offer on good cards
   ($15+ market value, occasional $8-15, never under $8); cheap legacy
   bot listings/wants are pruned on tick. Bots also answer request-to-buy
   offers on their listings and make offers on good human listings.
   Economy guard (Christmas leaderboard locks Dec 25): bot money paying a
   leaderboard human would distort the race, so bot->human spend is capped
   at $25 per trade and $75/day across all bots (ledger: market_bot_spend).
   No cap vs king (off-board test account) or bot-vs-bot. Bot wanted posts
   are capped at $25 and counted in the ledger at posting time, since the
   fulfiller isn't known in advance. Bot balances top up slowly ($20/day
   when low, capped) and binders restock from real TCGdex cards, so the
   market doesn't dry up; total injection is bounded and play-money only.

   Seeding is lazy + idempotent: first cron tick or market browse creates
   the accounts/saves; binder cards are fetched progressively under a
   per-tick fetch budget so no single request hammers TCGdex. */
import { ensureMarketTables, readAdv, mutateAdv, createListingFor, buyListingFor,
  bidListingFor, createWantFor, fulfillWantFor, cancelListingFor, cancelWantFor,
  createOfferFor, acceptOfferFor, declineOfferFor } from "./market.js";
import { round2, priceFromCardDetail, cleanMarketCard } from "../shared/market.js";

export const BOT_HUMAN_TRADE_CAP = 25;   // max bot->human $ per trade
export const BOT_HUMAN_DAY_CAP = 75;     // max bot->human $ per UTC day, all bots
export const BOT_LISTING_TARGET = 32;    // keep ~25-40 open bot listings
/* Quality floor (Michael, Dec 23: "mostly only post and want to buy good
   cards. None of cheap stuff it floods the market"): bots never list,
   want, buy, bid on or offer on cards under $8 market value, and the
   $8-15 tier is only an occasional sprinkle — the shelves are $15+. */
export const BOT_CARD_FLOOR = 8;         // nothing under this, ever
export const BOT_GOOD_FLOOR = 15;        // "good card" tier
export const BOT_MID_TIER_CHANCE = 0.15; // how often an $8-15 card is used
export const botQualityOk = (value, rng = Math.random) =>
  value >= BOT_GOOD_FLOOR || (value >= BOT_CARD_FLOOR && rng() < BOT_MID_TIER_CHANCE);
/* Slab premium: bots pay closer to (graded) value for 9.5/10 slabs —
   value already includes the grade multiplier (deps.cardValue), this
   just loosens their buy ratio. Caps vs humans still apply. */
export function slabBuyRatio(def, listing) {
  let grade = null;
  try { grade = JSON.parse(listing.card || "{}").grade; } catch { grade = null; }
  const g = grade ? Number(grade.overall) : 0;
  const bonus = g >= 10 ? 0.12 : g >= 9.5 ? 0.07 : g >= 9 ? 0.03 : 0;
  return Math.min(1.02, (def.buyRatio || 0.9) + bonus);
}
const BOT_TICK_GAP_MS = 4 * 60000;       // browse ticks throttled to this
const FETCH_BUDGET = 36;                 // TCGdex detail fetches per tick
const TOPUP_AMOUNT = 20, TOPUP_FLOOR = 60, BALANCE_CAP = 450;

const MODERN = ["sv03.5", "sv08.5", "sv08", "sv04.5", "sv06", "swsh12.5", "swsh11", "swsh7"];
const VINTAGE = ["base1", "base2", "base3", "base4"];
export const MARKET_BOT_DEFS = [
  { name: "BargainBee", persona: "bargain hunter", acceptRatio: 0.92, balance: 220, sets: MODERN,
    buyRatio: 0.85, listRatio: [0.95, 1.15], activity: 0.9, maxCard: 60 },
  { name: "VintageVince", persona: "vintage lister", acceptRatio: 0.94, balance: 300, sets: VINTAGE,
    buyRatio: 0.9, listRatio: [0.95, 1.3], activity: 0.7, maxCard: 120 },
  { name: "ModernMia", persona: "modern lister", acceptRatio: 0.92, balance: 200, sets: MODERN,
    buyRatio: 0.9, listRatio: [0.9, 1.2], activity: 0.8, maxCard: 80 },
  { name: "AuctionAndy", persona: "auctioneer", acceptRatio: 0.9, balance: 250, sets: [...MODERN, ...VINTAGE],
    buyRatio: 0.9, listRatio: [0.85, 1.0], activity: 0.8, maxCard: 80, auctionBias: 0.8 },
  { name: "WhaleWanda", persona: "whale", acceptRatio: 0.95, balance: 400, sets: [...VINTAGE, "sv03.5", "swsh7"],
    buyRatio: 0.95, listRatio: [1.0, 1.4], activity: 0.55, maxCard: 200 },
  { name: "WantListWes", persona: "want poster", acceptRatio: 0.93, balance: 180, sets: MODERN,
    buyRatio: 0.9, listRatio: [0.95, 1.2], activity: 0.75, maxCard: 60, wantBias: 0.7 },
  { name: "FlipFlopFinn", persona: "flipper", acceptRatio: 0.95, balance: 260, sets: [...MODERN, ...VINTAGE],
    buyRatio: 0.88, listRatio: [1.1, 1.4], activity: 0.85, maxCard: 90 },
  { name: "SteadySue", persona: "balanced", acceptRatio: 0.91, balance: 170, sets: [...MODERN, ...VINTAGE],
    buyRatio: 0.9, listRatio: [0.9, 1.15], activity: 0.65, maxCard: 70 },
];
export const MARKET_BOT_NAMES = MARKET_BOT_DEFS.map((b) => b.name);
const botId = (i) => "mktbot" + (i + 1);

const botTablesReadyByDb = new WeakMap();
export async function ensureBotTables(env) {
  await ensureMarketTables(env); // creates market_bots + market_bot_spend too
  let ready = botTablesReadyByDb.get(env.DB);
  if (!ready) {
    ready = env.DB.prepare("CREATE TABLE IF NOT EXISTS bot_state (k TEXT PRIMARY KEY, v TEXT)").run()
      .catch((e) => { botTablesReadyByDb.delete(env.DB); throw e; });
    botTablesReadyByDb.set(env.DB, ready);
  }
  return ready;
}
export async function marketBotIds(env) {
  try {
    await ensureBotTables(env);
    const rows = (await env.DB.prepare("SELECT user_id FROM market_bots").all()).results;
    return new Set(rows.map((r) => r.user_id));
  } catch { return new Set(); }
}
/* Leaderboard filter (worker/index.js lbStandings): market bots never rank. */
export const excludeMarketBots = (rows, ids) => rows.filter((r) => !ids.has(r.id));

const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
async function humanSpendToday(env, t) {
  const row = await env.DB.prepare("SELECT total FROM market_bot_spend WHERE day = ?1")
    .bind(dayOf(t)).first();
  return row ? round2(row.total) : 0;
}
async function recordHumanSpend(env, t, amount) {
  await env.DB.prepare(
    `INSERT INTO market_bot_spend (day, total) VALUES (?1, ?2)
     ON CONFLICT(day) DO UPDATE SET total = round(total + ?2, 2)`)
    .bind(dayOf(t), round2(amount)).run();
}
/* May a bot pay `amount` to this counterparty? Bots and king: uncapped.
   Leaderboard humans: per-trade + daily caps. Returns true when allowed;
   callers recordHumanSpend after a successful capped trade. */
export function botMayPay({ amount, counterpartyIsBot, counterpartyIsKing, spentToday }) {
  if (counterpartyIsBot || counterpartyIsKing) return { ok: true, capped: false };
  if (round2(amount) > BOT_HUMAN_TRADE_CAP) return { ok: false, capped: true };
  if (round2(spentToday + amount) > BOT_HUMAN_DAY_CAP) return { ok: false, capped: true };
  return { ok: true, capped: true };
}

/* ---------- card supply (real TCGdex cards, cached set lists) ---------- */
const setListCache = new Map(); // setId -> {at, cards}
async function setCards(env, deps, setId) {
  const hit = setListCache.get(setId);
  if (hit && deps.now() - hit.at < 6 * 3600000) return hit.cards;
  const cards = await deps.fetchSetCards(setId);
  const list = (cards || []).filter((c) => c && c.id && c.image);
  setListCache.set(setId, { at: deps.now(), cards: list });
  return list;
}
/* Draw up to `count` real cards for a bot binder. Each candidate costs one
   detail fetch from the shared tick budget; cards are kept when their
   market value sits in a tradable range for the persona. */
async function drawCards(env, deps, def, count, budget, rng) {
  const out = [];
  let attempts = 0;
  while (out.length < count && budget.left > 0 && attempts < count * 8) {
    attempts++;
    const setId = def.sets[Math.floor(rng() * def.sets.length)];
    let list;
    try { list = await setCards(env, deps, setId); } catch { continue; }
    if (!list.length) continue;
    // bias toward the back of the set list, where rares/hits sit
    const pool = list.slice(Math.floor(list.length * (rng() < 0.85 ? 0.55 : 0.3)));
    const pickCard = pool[Math.floor(rng() * pool.length)];
    if (!pickCard || out.some((c) => c.id === pickCard.id)) continue;
    budget.left--;
    let detail = null;
    try { detail = await deps.fetchCardDetail(pickCard.id); } catch { continue; }
    if (!detail || !detail.id) continue;
    const price = priceFromCardDetail(detail, "normal", false);
    const card = cleanMarketCard({
      uid: "bot:" + def.name + ":" + detail.id + ":" + Math.floor(rng() * 1e9).toString(36),
      id: detail.id, name: detail.name, setId, localId: detail.localId,
      rarity: detail.rarity, image: detail.image || pickCard.image || null,
      price, finish: "normal", firstEdition: false, ts: deps.now(),
    });
    if (!card) continue;
    const value = round2(deps.cardValue(card));
    if (!botQualityOk(value, rng) || value > def.maxCard) continue;
    out.push(card);
  }
  return out;
}

/* ---------- seeding (lazy, idempotent) ---------- */
export async function seedMarketBots(env, deps, opts = {}) {
  await ensureBotTables(env);
  const rng = opts.rng || Math.random;
  const budget = opts.budget || { left: FETCH_BUDGET };
  const t = deps.now();
  const bots = [];
  for (let i = 0; i < MARKET_BOT_DEFS.length; i++) {
    const def = MARKET_BOT_DEFS[i], id = botId(i);
    // never hijack a human account that registered the name first
    const existing = await env.DB.prepare(
      "SELECT id FROM users WHERE username = ?1 COLLATE NOCASE").bind(def.name).first();
    if (existing && existing.id !== id) continue;
    if (!existing) {
      try {
        await env.DB.prepare(
          `INSERT INTO users (id, username, pass_hash, salt, iters, email, created_at)
           VALUES (?1, ?2, 'bot-no-login', 'bot', 1, NULL, ?3)`)
          .bind(id, def.name, t).run();
      } catch { continue; }
    }
    await env.DB.prepare(
      `INSERT OR IGNORE INTO market_bots (user_id, username, persona, created_at)
       VALUES (?1, ?2, ?3, ?4)`).bind(id, def.name, def.persona, t).run();
    const save = await env.DB.prepare("SELECT user_id FROM saves WHERE user_id = ?1").bind(id).first();
    if (!save) {
      const adv = { balance: def.balance, cards: [], totalSpent: 0, totalSold: 0,
        packsOpened: 0, spins: 0, botSeeded: true };
      const snap = { v: 1, keys: { "ppo-adventure-v1": JSON.stringify(adv) } };
      try {
        await env.DB.prepare("INSERT INTO saves (user_id, data, version, updated_at) VALUES (?1, ?2, 1, ?3)")
          .bind(id, JSON.stringify(snap), t).run();
      } catch { /* raced seed: the other writer's save stands */ }
    }
    bots.push({ id, username: def.name, def });
  }
  // progressive binder fill under the fetch budget
  for (const bot of bots) {
    if (budget.left <= 0) break;
    const adv = await readAdv(env, bot.id);
    const open = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM market_listings WHERE seller_id = ?1 AND status IN ('pending','open')")
      .bind(bot.id).first();
    const held = adv.cards.length + (open ? open.c : 0);
    if (held >= 10) continue;
    const want = Math.min(10 - held, 5);
    const cards = await drawCards(env, deps, bot.def, want, budget, rng);
    if (cards.length) {
      await mutateAdv(env, bot.id, null, (a) => {
        for (const c of cards) if (!a.cards.some((x) => x.uid === c.uid)) a.cards.push(c);
      });
    }
  }
  return bots;
}

/* Slow daily top-up so bots don't go broke buying; bounded injection. */
async function topUpBots(env, deps, bots) {
  const today = dayOf(deps.now());
  for (const bot of bots) {
    const row = await env.DB.prepare(
      "SELECT last_topup_day FROM market_bots WHERE user_id = ?1").bind(bot.id).first();
    if (row && row.last_topup_day === today) continue;
    const adv = await readAdv(env, bot.id);
    if (adv.balance >= TOPUP_FLOOR) continue;
    const amount = Math.min(TOPUP_AMOUNT, BALANCE_CAP - adv.balance);
    if (amount <= 0) continue;
    const r = await mutateAdv(env, bot.id, `mktbot:topup:${bot.id}:${today}`, (a) => {
      a.balance = round2(a.balance + amount);
    });
    if (r.ok) await env.DB.prepare(
      "UPDATE market_bots SET last_topup_day = ?2 WHERE user_id = ?1").bind(bot.id, today).run();
  }
}

/* ---------- behavior tick ---------- */
export async function runMarketBots(env, deps, opts = {}) {
  await ensureBotTables(env);
  const rng = opts.rng || Math.random;
  const t = deps.now();
  if (!opts.force) {
    const row = await env.DB.prepare("SELECT v FROM bot_state WHERE k = 'mkt_bot_last_tick'").first();
    const last = row ? Number(row.v) || 0 : 0;
    if (t - last < BOT_TICK_GAP_MS) return { ticked: false, reason: "throttled" };
    // claim the tick conditionally so cron + browse can't double-run
    const claim = row
      ? await env.DB.prepare("UPDATE bot_state SET v = ?2 WHERE k = 'mkt_bot_last_tick' AND v = ?1")
          .bind(row.v, String(t)).run()
      : await env.DB.prepare("INSERT OR IGNORE INTO bot_state (k, v) VALUES ('mkt_bot_last_tick', ?1)")
          .bind(String(t)).run();
    if (!claim.meta || !claim.meta.changes) return { ticked: false, reason: "claimed" };
  }
  const budget = { left: opts.budget || FETCH_BUDGET };
  const bots = await seedMarketBots(env, deps, { rng, budget });
  if (!bots.length) return { ticked: true, actions: [] };
  await topUpBots(env, deps, bots);
  const botIds = new Set(bots.map((b) => b.id));
  const actions = [];
  let spentToday = await humanSpendToday(env, t);
  const payCheck = (amount, sellerId, sellerName) => botMayPay({
    amount, counterpartyIsBot: botIds.has(sellerId),
    counterpartyIsKing: deps.isTestUnlimited(sellerName), spentToday });
  const recordPay = async (amount, sellerId, sellerName) => {
    const c = payCheck(amount, sellerId, sellerName);
    if (c.capped) { spentToday = round2(spentToday + amount); await recordHumanSpend(env, t, amount); }
  };

  /* Prune cheap bot stock left from before the quality floor: delist
     bot listings under $8 (card returns to the bot binder) and cancel
     cheap bot wants (escrow refunds). Auctions with bids run out. */
  const cheapListings = (await env.DB.prepare(
    `SELECT l.id, l.seller_id, l.seller_name FROM market_listings l
     JOIN market_bots mb ON mb.user_id = l.seller_id
     WHERE l.status = 'open' AND l.value < ?1 AND l.current_bid IS NULL LIMIT 20`)
    .bind(BOT_CARD_FLOOR).all()).results;
  for (const l of cheapListings) {
    const r = await cancelListingFor(env, deps,
      { id: l.seller_id, username: l.seller_name }, l.id);
    if (r.status === 200) actions.push(`${l.seller_name} delisted a cheap card (quality floor)`);
  }
  const cheapWants = (await env.DB.prepare(
    `SELECT w.id, w.wanter_id, w.wanter_name FROM market_wants w
     JOIN market_bots mb ON mb.user_id = w.wanter_id
     WHERE w.status = 'open' AND w.value < ?1 LIMIT 20`)
    .bind(BOT_CARD_FLOOR).all()).results;
  for (const w of cheapWants) {
    const r = await cancelWantFor(env, deps,
      { id: w.wanter_id, username: w.wanter_name }, w.id);
    if (r.status === 200) actions.push(`${w.wanter_name} cancelled a cheap want (quality floor)`);
  }

  /* Answer request-to-buy offers on bot listings: accept at/above the
     persona's share of ask (90-95%), decline lowballs under 80% of ask,
     hold the middle (a near-expiry 85%+ offer gets accepted rather than
     dying). Accepting pays the bot, so no bot->human spend is ledgered. */
  const botOffers = (await env.DB.prepare(
    `SELECT o.*, COALESCE(o.ask, o.value) AS ask, COALESCE(o.card, l.card) AS lcard
     FROM market_offers o LEFT JOIN market_listings l ON l.id = o.listing_id
     JOIN market_bots mb ON mb.user_id = o.seller_id
     WHERE o.status = 'open' AND o.expires_at > ?1 ORDER BY o.created_at ASC LIMIT 20`)
    .bind(t).all()).results;
  for (const o of botOffers) {
    const bot = bots.find((b) => b.id === o.seller_id);
    if (!bot) continue;
    const user = { id: bot.id, username: bot.username };
    const ratio = o.amount / Math.max(0.01, o.ask);
    const nearExpiry = o.expires_at - t < 3 * 3600000;
    try {
      if (ratio >= (bot.def.acceptRatio || 0.92) || (nearExpiry && ratio >= 0.85)) {
        const r = await acceptOfferFor(env, deps, user, o.id);
        if (r.status === 200) actions.push(
          `${bot.username} accepted ${o.buyer_name}'s $${o.amount} offer on ${JSON.parse(o.lcard).name}`);
      } else if (ratio < 0.8) {
        const r = await declineOfferFor(env, deps, user, o.id);
        if (r.status === 200) actions.push(
          `${bot.username} declined a lowball $${o.amount} offer (ask $${o.ask})`);
      }
    } catch (e) { console.error("market bot offer", bot.username, e && e.message); }
  }

  const openBotListings = async () => {
    const r = await env.DB.prepare(
      `SELECT COUNT(*) AS c FROM market_listings l JOIN market_bots mb ON mb.user_id = l.seller_id
       WHERE l.status IN ('pending','open')`).first();
    return r ? r.c : 0;
  };

  // a few bots act per tick, shuffled, personality-weighted
  const actors = bots.slice().sort(() => rng() - 0.5)
    .filter((b) => rng() < b.def.activity).slice(0, 5);
  for (const bot of actors) {
    const user = { id: bot.id, username: bot.username };
    const def = bot.def;
    try {
      /* 1. keep shelves stocked */
      if ((await openBotListings()) < BOT_LISTING_TARGET && rng() < 0.6) {
        const adv = await readAdv(env, bot.id);
        const listable = adv.cards
          .map((c) => ({ c, v: round2(deps.cardValue(c)) }))
          .filter((x) => botQualityOk(x.v, rng))
          .sort((a, b) => (b.v >= BOT_GOOD_FLOOR) - (a.v >= BOT_GOOD_FLOOR) || rng() - 0.5);
        const n = Math.min(listable.length, 1 + Math.floor(rng() * 3));
        for (let i = 0; i < n; i++) {
          const { c, v } = listable[i];
          const ratio = def.listRatio[0] + rng() * (def.listRatio[1] - def.listRatio[0]);
          const price = Math.max(0.01, round2(v * ratio));
          const kind = rng() < (def.auctionBias || 0.25) ? "auction" : "sale";
          const r = await createListingFor(env, deps, user, { uid: c.uid, kind, price });
          if (r.status === 200) actions.push(`${bot.username} listed ${c.name} (${kind}) $${price}`);
        }
        if (n) continue;
      }
      /* 2. fulfill a want we hold (cap vs human wanters) */
      const wants = (await env.DB.prepare(
        "SELECT * FROM market_wants WHERE status = 'open' AND expires_at > ?1 AND wanter_id != ?2 ORDER BY created_at DESC LIMIT 40")
        .bind(t, bot.id).all()).results;
      const adv2 = await readAdv(env, bot.id);
      let acted = false;
      for (const w of wants) {
        const wantCard = JSON.parse(w.card);
        const owned = adv2.cards.find((c) => c.id === w.card_id && !c.grade &&
          (c.finish || "normal") === (wantCard.finish || "normal") &&
          !!c.firstEdition === !!wantCard.firstEdition);
        if (!owned || w.value < BOT_CARD_FLOOR || w.price < round2(w.value * 0.85)) continue;
        if (!payCheck(w.price, w.wanter_id, w.wanter_name).ok) continue;
        const r = await fulfillWantFor(env, deps, user, w.id, { uid: owned.uid });
        if (r.status === 200) {
          await recordPay(w.price, w.wanter_id, w.wanter_name);
          actions.push(`${bot.username} fulfilled want ${wantCard.name} $${w.price}`);
          acted = true;
        }
        break;
      }
      if (acted) continue;
      /* 3. buy a deal (cap vs human sellers) */
      const sales = (await env.DB.prepare(
        `SELECT * FROM market_listings WHERE status = 'open' AND kind = 'sale'
         AND expires_at > ?1 AND seller_id != ?2 ORDER BY price / value ASC LIMIT 40`)
        .bind(t, bot.id).all()).results;
      const deal = sales.find((l) => l.value >= BOT_CARD_FLOOR &&
        (l.value >= BOT_GOOD_FLOOR || rng() < BOT_MID_TIER_CHANCE) &&
        l.price <= round2(l.value * slabBuyRatio(def, l)) &&
        payCheck(l.price, l.seller_id, l.seller_name).ok);
      if (deal && rng() < 0.8) {
        const r = await buyListingFor(env, deps, user, deal.id);
        if (r.status === 200) {
          await recordPay(deal.price, deal.seller_id, deal.seller_name);
          actions.push(`${bot.username} bought ${JSON.parse(deal.card).name} $${deal.price} from ${deal.seller_name}`);
          continue;
        }
      }
      /* 4. bid on an auction under value */
      const auctions = (await env.DB.prepare(
        `SELECT * FROM market_listings WHERE status = 'open' AND kind = 'auction'
         AND expires_at > ?1 AND seller_id != ?2 AND (high_bidder_id IS NULL OR high_bidder_id != ?2)
         ORDER BY created_at DESC LIMIT 40`).bind(t, bot.id).all()).results;
      const target = auctions.find((l) => {
        if (l.value < BOT_CARD_FLOOR) return false;
        const next = l.current_bid == null ? l.price
          : round2(l.current_bid + Math.max(0.05, Math.ceil(l.current_bid * 0.02 * 100) / 100));
        return next <= round2(l.value * slabBuyRatio(def, l)) &&
          payCheck(next, l.seller_id, l.seller_name).ok;
      });
      if (target && rng() < 0.6) {
        const next = target.current_bid == null ? target.price
          : round2(target.current_bid + Math.max(0.05, Math.ceil(target.current_bid * 0.02 * 100) / 100));
        const r = await bidListingFor(env, deps, user, target.id, { amount: next });
        if (r.status === 200 && r.data.leading) {
          await recordPay(next, target.seller_id, target.seller_name);
          actions.push(`${bot.username} bid $${next} on ${JSON.parse(target.card).name}`);
          continue;
        }
      }
      /* 5. make an offer on a good card priced above deal range
         (request-to-buy; escrowed, capped vs humans, ledger-counted at
         offer time like wants since acceptance isn't known yet) */
      if (rng() < 0.55) {
        const myOffers = await env.DB.prepare(
          `SELECT COUNT(*) AS c FROM market_offers WHERE buyer_id = ?1
           AND status IN ('pending','open')`).bind(bot.id).first();
        if ((myOffers ? myOffers.c : 0) < 2) {
          const offerable = sales.filter((l) => l.value >= BOT_GOOD_FLOOR &&
            !botIds.has(l.seller_id));
          for (const l of offerable) {
            const amount = round2(Math.min(l.price * 0.95,
              Math.max(l.price * 0.8, l.value * slabBuyRatio(def, l))));
            if (amount >= l.price || amount < round2(l.price * 0.5) ||
                amount < round2(l.value * 0.5)) continue;
            if (!payCheck(amount, l.seller_id, l.seller_name).ok) continue;
            const dupe = await env.DB.prepare(
              `SELECT id FROM market_offers WHERE listing_id = ?1 AND buyer_id = ?2
               AND status IN ('pending','open','accepting')`).bind(l.id, bot.id).first();
            if (dupe) continue;
            const r = await createOfferFor(env, deps, user, l.id, { amount });
            if (r.status === 200) {
              await recordPay(amount, l.seller_id, l.seller_name);
              actions.push(`${bot.username} offered $${amount} on ${JSON.parse(l.card).name} (ask $${l.price})`);
              acted = true;
            }
            break;
          }
          if (acted) continue;
        }
      }
      /* 6. post a want for a chase card (good cards only; capped $25,
         ledger-counted) */
      const myWants = await env.DB.prepare(
        "SELECT COUNT(*) AS c FROM market_wants WHERE wanter_id = ?1 AND status IN ('pending','open')")
        .bind(bot.id).first();
      if ((myWants ? myWants.c : 0) < 2 && rng() < (def.wantBias || 0.3) && budget.left > 0) {
        const cards = await drawCards(env, deps, def, 1, budget, rng);
        const chase = cards[0];
        if (chase && round2(deps.cardValue(chase)) >= BOT_GOOD_FLOOR) {
          const value = round2(deps.cardValue(chase));
          const offer = Math.min(BOT_HUMAN_TRADE_CAP, round2(value * (0.9 + rng() * 0.2)));
          if (offer >= round2(value * 0.5) &&
              spentToday + offer <= BOT_HUMAN_DAY_CAP) {
            const r = await createWantFor(env, deps, user,
              { cardId: chase.id, price: offer, finish: "normal" });
            if (r.status === 200) {
              spentToday = round2(spentToday + offer);
              await recordHumanSpend(env, t, offer);
              actions.push(`${bot.username} wants ${chase.name} $${offer}`);
            }
          }
        }
      }
    } catch (e) {
      console.error("market bot", bot.username, e && e.message);
    }
  }
  return { ticked: true, actions, spentToday };
}
