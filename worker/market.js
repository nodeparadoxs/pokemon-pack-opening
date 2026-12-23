/* Free Market: player-to-player card trading (FOR SALE / WANTED / AUCTION),
   MapleStory-MTS style. Cards and money are escrowed out of Adventure saves
   into market tables; every settlement is a small state machine whose steps
   are idempotent (each save mutation carries a txn marker inside the save),
   so a crash or a save-sync conflict mid-trade is finished by the recovery
   sweeper instead of duplicating or eating a card. The sweeper runs lazily
   on market requests and from the 5-minute cron.
   Deps are injected from worker/index.js (auth, rate limits, card values)
   so this module is unit-testable with a mock D1. */
import { MARKET_MAX_ACTIVE, marketProceeds, validateMarketPrice, validateBid,
  minNextBid, marketExpiry, filterListings, cleanMarketCard, priceFromCardDetail,
  round2 } from "../shared/market.js";

const tablesReadyByDb = new WeakMap();
export function ensureMarketTables(env) {
  let tablesReady = tablesReadyByDb.get(env.DB);
  if (!tablesReady) {
    tablesReady = (async () => {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS market_listings (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL,
        seller_id TEXT NOT NULL, seller_name TEXT NOT NULL,
        card TEXT NOT NULL, card_id TEXT NOT NULL, set_id TEXT NOT NULL,
        price REAL NOT NULL, value REAL NOT NULL, status TEXT NOT NULL,
        buyer_id TEXT, buyer_name TEXT,
        current_bid REAL, high_bidder_id TEXT, high_bidder_name TEXT,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, settled_at INTEGER)`).run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS market_wants (
        id TEXT PRIMARY KEY, wanter_id TEXT NOT NULL, wanter_name TEXT NOT NULL,
        card TEXT NOT NULL, card_id TEXT NOT NULL, set_id TEXT NOT NULL,
        price REAL NOT NULL, value REAL NOT NULL, status TEXT NOT NULL,
        fulfiller_id TEXT, fulfiller_name TEXT,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, settled_at INTEGER)`).run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS market_bids (
        id TEXT PRIMARY KEY, listing_id TEXT NOT NULL,
        bidder_id TEXT NOT NULL, bidder_name TEXT NOT NULL,
        amount REAL NOT NULL, status TEXT NOT NULL,
        created_at INTEGER NOT NULL, settled_at INTEGER)`).run();
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS market_listings_open ON market_listings(status, kind, expires_at)").run();
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS market_wants_open ON market_wants(status, expires_at)").run();
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS market_bids_listing ON market_bids(listing_id, status)").run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS market_bots (
        user_id TEXT PRIMARY KEY, username TEXT NOT NULL, persona TEXT NOT NULL,
        created_at INTEGER NOT NULL, last_topup_day TEXT)`).run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS market_bot_spend (
        day TEXT PRIMARY KEY, total REAL NOT NULL DEFAULT 0)`).run();
    })().catch((e) => { tablesReadyByDb.delete(env.DB); throw e; });
    tablesReadyByDb.set(env.DB, tablesReady);
  }
  return tablesReady;
}

/* ---------- Adventure save mutation (conditional, idempotent) ----------
   fn(adv) returns {error} to abort with nothing written, or mutates adv.
   The txn marker is written in the same conditional save write as the
   mutation, so replaying a step after a crash is a no-op. */
function advDefaults(adv) {
  if (!adv || typeof adv !== "object" || Array.isArray(adv)) adv = {};
  if (typeof adv.balance !== "number" || !Number.isFinite(adv.balance)) adv.balance = 0;
  if (!Array.isArray(adv.cards)) adv.cards = [];
  if (typeof adv.totalSpent !== "number") adv.totalSpent = 0;
  if (typeof adv.totalSold !== "number") adv.totalSold = 0;
  return adv;
}
export async function mutateAdv(env, userId, txnId, fn) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const s = await env.DB.prepare("SELECT data, version FROM saves WHERE user_id = ?1").bind(userId).first();
    let snap = { v: 1, keys: {} };
    try { if (s && s.data) snap = JSON.parse(s.data); } catch { snap = { v: 1, keys: {} }; }
    if (!snap.keys || typeof snap.keys !== "object") snap.keys = {};
    let adv = {};
    try { const raw = snap.keys["ppo-adventure-v1"]; adv = typeof raw === "string" ? JSON.parse(raw) : (raw || {}); } catch { adv = {}; }
    adv = advDefaults(adv);
    if (txnId && adv.marketTxns && adv.marketTxns[txnId]) return { ok: true, already: true, adv };
    const res = fn(adv) || {};
    if (res.error) return res;
    if (txnId) {
      adv.marketTxns = adv.marketTxns && typeof adv.marketTxns === "object" ? adv.marketTxns : {};
      adv.marketTxns[txnId] = Date.now();
      const keys = Object.keys(adv.marketTxns);
      if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete adv.marketTxns[k];
    }
    snap.keys["ppo-adventure-v1"] = JSON.stringify(adv);
    const data = JSON.stringify(snap);
    if (data.length > 900 * 1024) return { error: "Save is too large to trade right now." };
    const version = (s ? s.version : 0) + 1, t = Date.now();
    if (s) {
      const w = await env.DB.prepare("UPDATE saves SET data = ?2, version = ?3, updated_at = ?4 WHERE user_id = ?1 AND version = ?5")
        .bind(userId, data, version, t, s.version).run();
      if (w.meta && w.meta.changes) return { ok: true, adv, version };
    } else {
      try {
        await env.DB.prepare("INSERT INTO saves (user_id, data, version, updated_at) VALUES (?1, ?2, ?3, ?4)")
          .bind(userId, data, version, t).run();
        return { ok: true, adv, version };
      } catch { /* raced insert: retry on the fresh row */ }
    }
  }
  return { error: "Sync conflict — try again in a moment.", conflict: true };
}
export async function readAdv(env, userId) {
  const s = await env.DB.prepare("SELECT data FROM saves WHERE user_id = ?1").bind(userId).first();
  if (!s) return advDefaults({});
  try {
    const snap = JSON.parse(s.data || "{}");
    const raw = snap && snap.keys && snap.keys["ppo-adventure-v1"];
    return advDefaults(typeof raw === "string" ? JSON.parse(raw) : (raw || {}));
  } catch { return advDefaults({}); }
}
/* Money helpers. totalSpent/totalSold move with market money so the
   leaderboard earnings identity (balance + held value) stays exact:
   buyer spent += price, seller sold += proceeds. Escrow debits count as
   spent until refunded, so escrowed cash doesn't inflate earnings. */
const debit = (adv, amt) => {
  if (round2(adv.balance) < round2(amt)) return false;
  adv.balance = round2(adv.balance - amt);
  adv.totalSpent = round2(adv.totalSpent + amt);
  return true;
};
const refundDebit = (adv, amt) => {
  adv.balance = round2(adv.balance + amt);
  adv.totalSpent = round2(Math.max(0, adv.totalSpent - amt));
};
const creditSale = (adv, proceeds) => {
  adv.balance = round2(adv.balance + proceeds);
  adv.totalSold = round2(adv.totalSold + proceeds);
};
const addCard = (adv, card) => {
  if (card.uid && adv.cards.some((c) => c.uid === card.uid)) return;
  adv.cards.push(card);
};

/* ---------- settlement state machines ---------- */
async function setListing(env, id, status, extra = "") {
  await env.DB.prepare(`UPDATE market_listings SET status = ?2 ${extra} WHERE id = ?1`).bind(id, status).run();
}
async function processListing(env, deps, row) {
  const card = JSON.parse(row.card);
  if (row.status === "pending") {
    const r = await mutateAdv(env, row.seller_id, `mkt:list:${row.id}:escrow`, (adv) => {
      const i = adv.cards.findIndex((c) => c.uid === card.uid);
      if (i < 0) return { error: "gone" };
      adv.cards.splice(i, 1);
    });
    if (r.ok) await setListing(env, row.id, "open");
    else await setListing(env, row.id, "cancelled", ", settled_at = " + deps.now());
    return;
  }
  if (row.status === "cancelling" || row.status === "expiring") {
    const r = await mutateAdv(env, row.seller_id, `mkt:list:${row.id}:return`, (adv) => addCard(adv, card));
    if (r.ok) await setListing(env, row.id, row.status === "cancelling" ? "cancelled" : "expired",
      ", settled_at = " + deps.now());
    return;
  }
  if (row.status === "settling" && row.kind === "sale") {
    const { proceeds } = marketProceeds(row.price);
    const buy = await mutateAdv(env, row.buyer_id, `mkt:buy:${row.id}:buyer`, (adv) => {
      if (!debit(adv, row.price)) return { error: "funds" };
      addCard(adv, card);
    });
    if (!buy.ok) { // buyer can't pay after all: reopen, nothing moved
      await env.DB.prepare("UPDATE market_listings SET status = 'open', buyer_id = NULL, buyer_name = NULL WHERE id = ?1 AND status = 'settling'")
        .bind(row.id).run();
      return;
    }
    const sell = await mutateAdv(env, row.seller_id, `mkt:buy:${row.id}:seller`, (adv) => creditSale(adv, proceeds));
    if (sell.ok) await setListing(env, row.id, "sold", ", settled_at = " + deps.now());
    return;
  }
  if (row.status === "settling" && row.kind === "auction") {
    const { proceeds } = marketProceeds(row.current_bid);
    const win = await mutateAdv(env, row.high_bidder_id, `mkt:auc:${row.id}:winner`, (adv) => addCard(adv, card));
    if (!win.ok) return;
    const sell = await mutateAdv(env, row.seller_id, `mkt:auc:${row.id}:seller`, (adv) => creditSale(adv, proceeds));
    if (!sell.ok) return;
    await env.DB.prepare("UPDATE market_bids SET status = 'won', settled_at = ?2 WHERE listing_id = ?1 AND status = 'active'")
      .bind(row.id, deps.now()).run();
    await setListing(env, row.id, "sold", ", buyer_id = high_bidder_id, buyer_name = high_bidder_name, settled_at = " + deps.now());
  }
}
async function processWant(env, deps, row) {
  const card = JSON.parse(row.card);
  if (row.status === "pending") {
    const r = await mutateAdv(env, row.wanter_id, `mkt:want:${row.id}:escrow`, (adv) => {
      if (!debit(adv, row.price)) return { error: "funds" };
    });
    if (!r.ok) await env.DB.prepare("UPDATE market_wants SET status = 'cancelled', settled_at = ?2 WHERE id = ?1")
      .bind(row.id, deps.now()).run();
    else await env.DB.prepare("UPDATE market_wants SET status = 'open' WHERE id = ?1").bind(row.id).run();
    return;
  }
  if (row.status === "cancelling" || row.status === "expiring") {
    const r = await mutateAdv(env, row.wanter_id, `mkt:want:${row.id}:refund`, (adv) => refundDebit(adv, row.price));
    if (r.ok) await env.DB.prepare("UPDATE market_wants SET status = ?2, settled_at = ?3 WHERE id = ?1")
      .bind(row.id, row.status === "cancelling" ? "cancelled" : "expired", deps.now()).run();
    return;
  }
  if (row.status === "settling") {
    const { proceeds } = marketProceeds(row.price);
    const give = await mutateAdv(env, row.fulfiller_id, `mkt:want:${row.id}:fulfiller`, (adv) => {
      const i = adv.cards.findIndex((c) => c.uid === card.uid);
      if (i < 0) return { error: "gone" };
      adv.cards.splice(i, 1);
      creditSale(adv, proceeds);
    });
    if (!give.ok) {
      await env.DB.prepare("UPDATE market_wants SET status = 'open', fulfiller_id = NULL, fulfiller_name = NULL WHERE id = ?1 AND status = 'settling'")
        .bind(row.id).run();
      return;
    }
    const get = await mutateAdv(env, row.wanter_id, `mkt:want:${row.id}:wanter`, (adv) => addCard(adv, card));
    if (get.ok) await env.DB.prepare("UPDATE market_wants SET status = 'fulfilled', settled_at = ?2 WHERE id = ?1")
      .bind(row.id, deps.now()).run();
  }
}
async function processBid(env, deps, bid) {
  if (bid.status === "pending") {
    const esc = await mutateAdv(env, bid.bidder_id, `mkt:bid:${bid.id}:escrow`, (adv) => {
      if (!debit(adv, bid.amount)) return { error: "funds" };
    });
    if (!esc.ok) {
      await env.DB.prepare("UPDATE market_bids SET status = 'rejected', settled_at = ?2 WHERE id = ?1")
        .bind(bid.id, deps.now()).run();
      return;
    }
    const promote = await env.DB.prepare(
      `UPDATE market_listings SET current_bid = ?2, high_bidder_id = ?3, high_bidder_name = ?4
       WHERE id = ?1 AND status = 'open' AND kind = 'auction' AND expires_at > ?5
         AND (current_bid IS NULL OR current_bid < ?2)`)
      .bind(bid.listing_id, bid.amount, bid.bidder_id, bid.bidder_name, deps.now()).run();
    if (promote.meta && promote.meta.changes) {
      await env.DB.prepare("UPDATE market_bids SET status = 'refunding' WHERE listing_id = ?1 AND status = 'active' AND id != ?2")
        .bind(bid.listing_id, bid.id).run();
      await env.DB.prepare("UPDATE market_bids SET status = 'active' WHERE id = ?1").bind(bid.id).run();
    } else {
      await env.DB.prepare("UPDATE market_bids SET status = 'refunding' WHERE id = ?1").bind(bid.id).run();
    }
    return;
  }
  if (bid.status === "refunding") {
    const r = await mutateAdv(env, bid.bidder_id, `mkt:bid:${bid.id}:refund`, (adv) => refundDebit(adv, bid.amount));
    if (r.ok) await env.DB.prepare("UPDATE market_bids SET status = 'refunded', settled_at = ?2 WHERE id = ?1")
      .bind(bid.id, deps.now()).run();
  }
}

/* Expire open rows, then drive every transitional row one step. Bounded
   and best-effort per row; the next sweep picks up anything left. */
export async function marketSweep(env, deps) {
  await ensureMarketTables(env);
  const t = deps.now();
  await env.DB.prepare(
    `UPDATE market_listings SET status = CASE WHEN kind = 'auction' AND current_bid IS NOT NULL THEN 'settling' ELSE 'expiring' END
     WHERE status = 'open' AND expires_at <= ?1`).bind(t).run();
  await env.DB.prepare("UPDATE market_wants SET status = 'expiring' WHERE status = 'open' AND expires_at <= ?1").bind(t).run();
  const listings = (await env.DB.prepare(
    "SELECT * FROM market_listings WHERE status IN ('pending','settling','cancelling','expiring') ORDER BY created_at ASC LIMIT 25").all()).results;
  for (const row of listings) { try { await processListing(env, deps, row); } catch (e) { console.error("market listing sweep", row.id, e && e.message); } }
  const wants = (await env.DB.prepare(
    "SELECT * FROM market_wants WHERE status IN ('pending','settling','cancelling','expiring') ORDER BY created_at ASC LIMIT 25").all()).results;
  for (const row of wants) { try { await processWant(env, deps, row); } catch (e) { console.error("market want sweep", row.id, e && e.message); } }
  const bids = (await env.DB.prepare(
    "SELECT * FROM market_bids WHERE status IN ('pending','refunding') ORDER BY created_at ASC LIMIT 25").all()).results;
  for (const bid of bids) { try { await processBid(env, deps, bid); } catch (e) { console.error("market bid sweep", bid.id, e && e.message); } }
}
export async function marketHasObligations(env, userId) {
  try {
    await ensureMarketTables(env);
    const r = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM market_listings WHERE seller_id = ?1 AND status IN ('pending','open','settling','cancelling','expiring'))
            + (SELECT COUNT(*) FROM market_wants WHERE wanter_id = ?1 AND status IN ('pending','open','settling','cancelling','expiring'))
            + (SELECT COUNT(*) FROM market_bids WHERE bidder_id = ?1 AND status IN ('pending','active','refunding')) AS c`)
      .bind(userId).first();
    return !!(r && r.c > 0);
  } catch { return false; }
}

/* ---------- HTTP handlers ---------- */
function publicListing(deps, row, user) {
  const card = JSON.parse(row.card);
  const set = deps.sets.find((s) => s.id === row.set_id) ||
    deps.sets.find((s) => (s.subs || []).includes(row.set_id));
  return {
    id: row.id, kind: row.kind, card, cardName: card.name, setId: row.set_id,
    setName: set ? set.name : row.set_id, era: set ? set.serie : "",
    seller: row.seller_name, sellerBot: !!row.seller_is_bot, price: row.price, value: row.value,
    currentBid: row.current_bid, highBidder: row.high_bidder_name,
    nextBid: row.kind === "auction" ? (row.current_bid == null ? row.price : minNextBid(row.current_bid, row.value)) : null,
    status: row.status, createdAt: row.created_at, expiresAt: row.expires_at,
    mine: !!(user && user.id === row.seller_id),
    leading: !!(user && user.id === row.high_bidder_id),
  };
}
function publicWant(deps, row, user) {
  const card = JSON.parse(row.card);
  const set = deps.sets.find((s) => s.id === row.set_id) ||
    deps.sets.find((s) => (s.subs || []).includes(row.set_id));
  return {
    id: row.id, kind: "want", card, cardName: card.name, setId: row.set_id,
    setName: set ? set.name : row.set_id, era: set ? set.serie : "",
    seller: row.wanter_name, sellerBot: !!row.wanter_is_bot, wanter: row.wanter_name, price: row.price, value: row.value,
    status: row.status, createdAt: row.created_at, expiresAt: row.expires_at,
    mine: !!(user && user.id === row.wanter_id),
  };
}
async function trader(request, env, deps) {
  const user = await deps.currentUser(request, env);
  if (!user) return { error: deps.err("Sign in to trade on the Free Market.", 401) };
  return { user };
}
/* Core trade ops take a user object directly so market bots
   (worker/market-bots.js) trade through the exact same escrow/band/tax
   machinery as HTTP players. They return {status, data}. */
const ok = (data) => ({ status: 200, data: { ok: true, ...data } });
const fail = (msg, status = 400) => ({ status, data: { error: msg } });
const wrap = (deps, r) => r.status === 200 ? deps.json(r.data) : deps.err(r.data.error, r.status);

async function activeCount(env, userId) {
  const r = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM market_listings WHERE seller_id = ?1 AND status IN ('pending','open'))
          + (SELECT COUNT(*) FROM market_wants WHERE wanter_id = ?1 AND status IN ('pending','open')) AS c`)
    .bind(userId).first();
  return r ? r.c : 0;
}
const setOf = (deps, setId) => deps.sets.find((s) => s.id === setId) ||
  deps.sets.find((s) => (s.subs || []).includes(setId)) || null;

async function browse(request, env, deps, url) {
  const user = await deps.currentUser(request, env);
  const kind = ["sale", "auction", "want"].includes(url.searchParams.get("kind"))
    ? url.searchParams.get("kind") : "sale";
  const q = deps.cleanText(url.searchParams.get("q") || "", 60);
  const setId = deps.cleanText(url.searchParams.get("set") || "", 40);
  const era = deps.cleanText(url.searchParams.get("era") || "", 20);
  const sort = url.searchParams.get("sort") || "newest";
  let rows;
  if (kind === "want") {
    rows = (await env.DB.prepare(
      `SELECT w.*, mb.user_id AS wanter_is_bot FROM market_wants w
       LEFT JOIN market_bots mb ON mb.user_id = w.wanter_id
       WHERE w.status = 'open' AND w.expires_at > ?1 ORDER BY w.created_at DESC LIMIT 300`)
      .bind(deps.now()).all()).results.map((r) => publicWant(deps, r, user));
  } else {
    rows = (await env.DB.prepare(
      `SELECT l.*, mb.user_id AS seller_is_bot FROM market_listings l
       LEFT JOIN market_bots mb ON mb.user_id = l.seller_id
       WHERE l.status = 'open' AND l.kind = ?1 AND l.expires_at > ?2 ORDER BY l.created_at DESC LIMIT 300`)
      .bind(kind, deps.now()).all()).results.map((r) => publicListing(deps, r, user));
  }
  rows = filterListings(rows, { q, setId, era, sort }).slice(0, 120);
  const me = user ? { username: user.username, balance: round2((await readAdv(env, user.id)).balance),
    testAccount: deps.isTestUnlimited(user.username) } : null;
  return deps.json({ ok: true, kind, listings: rows, me, now: deps.now() });
}
async function mine(request, env, deps) {
  const user = await deps.currentUser(request, env);
  if (!user) return deps.err("Sign in to see your market page.", 401);
  const listings = (await env.DB.prepare(
    "SELECT * FROM market_listings WHERE seller_id = ?1 AND status IN ('pending','open','settling') ORDER BY created_at DESC LIMIT 60")
    .bind(user.id).all()).results.map((r) => publicListing(deps, r, user));
  const wants = (await env.DB.prepare(
    "SELECT * FROM market_wants WHERE wanter_id = ?1 AND status IN ('pending','open','settling') ORDER BY created_at DESC LIMIT 60")
    .bind(user.id).all()).results.map((r) => publicWant(deps, r, user));
  const bids = (await env.DB.prepare(
    `SELECT b.*, l.card AS lcard, l.seller_name, l.current_bid, l.expires_at AS lexpires
     FROM market_bids b JOIN market_listings l ON l.id = b.listing_id
     WHERE b.bidder_id = ?1 AND b.status IN ('pending','active') ORDER BY b.created_at DESC LIMIT 60`)
    .bind(user.id).all()).results.map((b) => ({
      id: b.id, listingId: b.listing_id, amount: b.amount, status: b.status,
      card: JSON.parse(b.lcard), seller: b.seller_name, currentBid: b.current_bid,
      expiresAt: b.lexpires, leading: b.status === "active",
    }));
  const adv = await readAdv(env, user.id);
  return deps.json({ ok: true, listings, wants, bids,
    me: { username: user.username, balance: round2(adv.balance),
      testAccount: deps.isTestUnlimited(user.username) }, now: deps.now() });
}
export async function createListingFor(env, deps, user, body) {
  if (!body) return fail("Invalid request.");
  const kind = body.kind === "auction" ? "auction" : "sale";
  const uid = typeof body.uid === "string" ? body.uid.slice(0, 80) : "";
  if (!uid) return fail("Pick a card to list.");
  if (await deps.limited(env, "mkt-create:" + user.id, 20, 3600))
    return fail("Too many listings this hour — slow down.", 429);
  if ((await activeCount(env, user.id)) >= MARKET_MAX_ACTIVE)
    return fail(`You already have ${MARKET_MAX_ACTIVE} open listings/wants. Close some first.`, 409);
  const adv = await readAdv(env, user.id);
  const owned = adv.cards.find((c) => c.uid === uid);
  if (!owned) return fail("That card isn't in your Adventure collection (it may need a cloud sync first).", 404);
  if (adv.favs && adv.favs[owned.id]) return fail("That card is locked ♥ — unlock it in the Binder before listing.", 409);
  const set = setOf(deps, owned.setId);
  if (!set || set.serie === "tcgp") return fail("That card can't be traded on the market.", 422);
  const card = cleanMarketCard(owned);
  if (!card) return fail("That card can't be traded on the market.", 422);
  const value = round2(deps.cardValue(card));
  const check = validateMarketPrice(body.price, value);
  if (check.error) return fail(check.error, 422);
  const id = deps.randomToken(9), t = deps.now();
  await env.DB.prepare(`INSERT INTO market_listings (id, kind, seller_id, seller_name, card, card_id, set_id,
      price, value, status, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', ?10, ?11)`)
    .bind(id, kind, user.id, user.username, JSON.stringify(card), card.id, card.setId,
      check.price, value, t, marketExpiry(kind, t)).run();
  const row = await env.DB.prepare("SELECT * FROM market_listings WHERE id = ?1").bind(id).first();
  await processListing(env, deps, row);
  const fresh = await env.DB.prepare("SELECT * FROM market_listings WHERE id = ?1").bind(id).first();
  if (fresh.status !== "open") return fail("Couldn't escrow that card — it may have just been sold or listed. Sync and try again.", 409);
  return ok({listing: publicListing(deps, fresh, user) });
}
export async function cancelListingFor(env, deps, user, id) {
  const row = await env.DB.prepare("SELECT * FROM market_listings WHERE id = ?1").bind(id).first();
  if (!row) return fail("Listing not found.", 404);
  if (row.seller_id !== user.id) return fail("Only the seller can cancel this listing.", 403);
  if (row.status !== "open") return fail("This listing can't be cancelled now.", 409);
  if (row.kind === "auction" && row.current_bid != null)
    return fail("This auction has bids — it has to run to the end.", 409);
  const claim = await env.DB.prepare(
    "UPDATE market_listings SET status = 'cancelling' WHERE id = ?1 AND status = 'open' AND current_bid IS NULL")
    .bind(id).run();
  if (!claim.meta || !claim.meta.changes) return fail("This listing can't be cancelled now.", 409);
  await processListing(env, deps, { ...row, status: "cancelling" });
  return ok({});
}
export async function buyListingFor(env, deps, user, id) {
  if (await deps.limited(env, "mkt-buy:" + user.id, 60, 3600))
    return fail("Too many trades this hour — slow down.", 429);
  const row = await env.DB.prepare("SELECT * FROM market_listings WHERE id = ?1").bind(id).first();
  if (!row || row.kind !== "sale") return fail("Listing not found.", 404);
  if (row.seller_id === user.id) return fail("You can't buy your own listing.", 409);
  if (row.status !== "open" || row.expires_at <= deps.now()) return fail("That listing is no longer available.", 409);
  const adv = await readAdv(env, user.id);
  if (round2(adv.balance) < row.price)
    return fail(`Not enough Adventure cash — you have $${round2(adv.balance).toFixed(2)}, this costs $${row.price.toFixed(2)}.`, 402);
  const claim = await env.DB.prepare(
    "UPDATE market_listings SET status = 'settling', buyer_id = ?2, buyer_name = ?3 WHERE id = ?1 AND status = 'open' AND expires_at > ?4")
    .bind(id, user.id, user.username, deps.now()).run();
  if (!claim.meta || !claim.meta.changes) return fail("Someone just bought that one.", 409);
  await processListing(env, deps, { ...row, status: "settling", buyer_id: user.id, buyer_name: user.username });
  const fresh = await env.DB.prepare("SELECT * FROM market_listings WHERE id = ?1").bind(id).first();
  if (fresh.status === "open") return fail("Your balance changed — the purchase didn't go through.", 402);
  if (fresh.status !== "sold") return ok({pending: true,
    message: "Purchase is settling — your card will land in a moment." });
  return ok({listing: publicListing(deps, fresh, user),
    paid: row.price, tax: marketProceeds(row.price).tax });
}
export async function bidListingFor(env, deps, user, id, body) {
  if (!body) return fail("Invalid request.");
  if (await deps.limited(env, "mkt-bid:" + user.id, 60, 3600))
    return fail("Too many bids this hour — slow down.", 429);
  const row = await env.DB.prepare("SELECT * FROM market_listings WHERE id = ?1").bind(id).first();
  if (!row || row.kind !== "auction") return fail("Auction not found.", 404);
  if (row.seller_id === user.id) return fail("You can't bid on your own auction.", 409);
  if (row.status !== "open" || row.expires_at <= deps.now()) return fail("That auction has ended.", 409);
  const amount = Number(body.amount);
  if (row.current_bid == null) {
    const check = validateMarketPrice(amount, row.value);
    if (check.error) return fail(check.error, 422);
    if (round2(amount) < row.price) return fail(`The starting bid is $${row.price.toFixed(2)}.`, 422);
  } else {
    const check = validateBid(amount, row.current_bid, row.value);
    if (check.error) return fail(check.error, 422);
  }
  const adv = await readAdv(env, user.id);
  if (round2(adv.balance) < round2(amount))
    return fail(`Not enough Adventure cash to escrow that bid — you have $${round2(adv.balance).toFixed(2)}.`, 402);
  const bidId = deps.randomToken(9);
  await env.DB.prepare(`INSERT INTO market_bids (id, listing_id, bidder_id, bidder_name, amount, status, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6)`)
    .bind(bidId, id, user.id, user.username, round2(amount), deps.now()).run();
  const bid = await env.DB.prepare("SELECT * FROM market_bids WHERE id = ?1").bind(bidId).first();
  await processBid(env, deps, bid);
  await marketSweep(env, deps); // refund whoever was outbid, right away
  const freshBid = await env.DB.prepare("SELECT * FROM market_bids WHERE id = ?1").bind(bidId).first();
  const fresh = await env.DB.prepare("SELECT * FROM market_listings WHERE id = ?1").bind(id).first();
  if (freshBid.status === "rejected") return fail("Your balance changed — the bid didn't go through.", 402);
  return ok({leading: freshBid.status === "active",
    listing: publicListing(deps, fresh, user) });
}
export async function createWantFor(env, deps, user, body) {
  if (!body) return fail("Invalid request.");
  const cardId = deps.cleanText(body.cardId || "", 60);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(cardId)) return fail("Pick a card to want.");
  if (await deps.limited(env, "mkt-want:" + user.id, 20, 3600))
    return fail("Too many wanted posts this hour — slow down.", 429);
  if ((await activeCount(env, user.id)) >= MARKET_MAX_ACTIVE)
    return fail(`You already have ${MARKET_MAX_ACTIVE} open listings/wants. Close some first.`, 409);
  const finish = ["normal", "holo", "reverse"].includes(body.finish) ? body.finish : "normal";
  const firstEdition = !!body.firstEdition;
  let detail = null;
  try { detail = await deps.fetchCardDetail(cardId); } catch { detail = null; }
  if (!detail || !detail.id) return fail("Couldn't look that card up — try again in a moment.", 502);
  const setId = (detail.set && detail.set.id) || cardId.replace(/-[^-]*$/, "");
  const set = setOf(deps, setId);
  if (!set || set.serie === "tcgp") return fail("That card can't be traded on the market.", 422);
  const price = priceFromCardDetail(detail, finish, firstEdition);
  const card = cleanMarketCard({
    uid: null, id: detail.id, name: detail.name, setId, localId: detail.localId,
    rarity: detail.rarity, image: detail.image || null, price, finish, firstEdition,
  });
  if (!card) return fail("That card can't be traded on the market.", 422);
  const value = round2(deps.cardValue(card));
  const check = validateMarketPrice(body.price, value);
  if (check.error) return fail(check.error, 422);
  const adv = await readAdv(env, user.id);
  if (round2(adv.balance) < check.price)
    return fail(`Not enough Adventure cash to escrow that offer — you have $${round2(adv.balance).toFixed(2)}.`, 402);
  const id = deps.randomToken(9), t = deps.now();
  await env.DB.prepare(`INSERT INTO market_wants (id, wanter_id, wanter_name, card, card_id, set_id,
      price, value, status, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', ?9, ?10)`)
    .bind(id, user.id, user.username, JSON.stringify(card), card.id, card.setId,
      check.price, value, t, marketExpiry("want", t)).run();
  const row = await env.DB.prepare("SELECT * FROM market_wants WHERE id = ?1").bind(id).first();
  await processWant(env, deps, row);
  const fresh = await env.DB.prepare("SELECT * FROM market_wants WHERE id = ?1").bind(id).first();
  if (fresh.status !== "open") return fail("Your balance changed — the wanted post didn't go through.", 402);
  return ok({want: publicWant(deps, fresh, user) });
}
export async function cancelWantFor(env, deps, user, id) {
  const row = await env.DB.prepare("SELECT * FROM market_wants WHERE id = ?1").bind(id).first();
  if (!row) return fail("Wanted post not found.", 404);
  if (row.wanter_id !== user.id) return fail("Only the poster can cancel this want.", 403);
  if (row.status !== "open") return fail("This want can't be cancelled now.", 409);
  const claim = await env.DB.prepare(
    "UPDATE market_wants SET status = 'cancelling' WHERE id = ?1 AND status = 'open'").bind(id).run();
  if (!claim.meta || !claim.meta.changes) return fail("This want can't be cancelled now.", 409);
  await processWant(env, deps, { ...row, status: "cancelling" });
  return ok({});
}
export async function fulfillWantFor(env, deps, user, id, body) {
  if (!body) return fail("Invalid request.");
  if (await deps.limited(env, "mkt-fulfill:" + user.id, 60, 3600))
    return fail("Too many trades this hour — slow down.", 429);
  const row = await env.DB.prepare("SELECT * FROM market_wants WHERE id = ?1").bind(id).first();
  if (!row) return fail("Wanted post not found.", 404);
  if (row.wanter_id === user.id) return fail("You can't fulfill your own want.", 409);
  if (row.status !== "open" || row.expires_at <= deps.now()) return fail("That want is no longer open.", 409);
  const wantCard = JSON.parse(row.card);
  const adv = await readAdv(env, user.id);
  const uid = typeof body.uid === "string" ? body.uid.slice(0, 80) : "";
  const owned = adv.cards.find((c) => c.uid === uid);
  if (!owned || owned.id !== row.card_id)
    return fail("Pick a copy of that card from your Adventure collection.", 404);
  if ((owned.finish || "normal") !== (wantCard.finish || "normal") || !!owned.firstEdition !== !!wantCard.firstEdition)
    return fail("That copy's finish/print doesn't match the want.", 422);
  if (adv.favs && adv.favs[owned.id]) return fail("That card is locked ♥ — unlock it in the Binder first.", 409);
  // the delivered copy keeps its own uid/price; escrow moves it as-is
  const delivered = cleanMarketCard(owned);
  const claim = await env.DB.prepare(
    "UPDATE market_wants SET status = 'settling', fulfiller_id = ?2, fulfiller_name = ?3, card = ?4 WHERE id = ?1 AND status = 'open' AND expires_at > ?5")
    .bind(id, user.id, user.username, JSON.stringify(delivered), deps.now()).run();
  if (!claim.meta || !claim.meta.changes) return fail("Someone just fulfilled that want.", 409);
  await processWant(env, deps, { ...row, status: "settling", fulfiller_id: user.id,
    fulfiller_name: user.username, card: JSON.stringify(delivered) });
  const fresh = await env.DB.prepare("SELECT * FROM market_wants WHERE id = ?1").bind(id).first();
  if (fresh.status === "open") return fail("That copy is no longer in your collection — nothing moved.", 409);
  if (fresh.status !== "fulfilled") return ok({pending: true,
    message: "Trade is settling — payment lands in a moment." });
  return ok({want: publicWant(deps, fresh, user),
    received: marketProceeds(row.price).proceeds, tax: marketProceeds(row.price).tax });
}


/* HTTP wrappers: auth + body parsing, then the core op. */
async function createListing(request, env, deps) {
  const { user, error } = await trader(request, env, deps);
  if (error) return error;
  return wrap(deps, await createListingFor(env, deps, user, await deps.readJSON(request)));
}
async function cancelListing(request, env, deps, id) {
  const { user, error } = await trader(request, env, deps);
  if (error) return error;
  return wrap(deps, await cancelListingFor(env, deps, user, id));
}
async function buyListing(request, env, deps, id) {
  const { user, error } = await trader(request, env, deps);
  if (error) return error;
  return wrap(deps, await buyListingFor(env, deps, user, id));
}
async function bidListing(request, env, deps, id) {
  const { user, error } = await trader(request, env, deps);
  if (error) return error;
  return wrap(deps, await bidListingFor(env, deps, user, id, await deps.readJSON(request)));
}
async function createWant(request, env, deps) {
  const { user, error } = await trader(request, env, deps);
  if (error) return error;
  return wrap(deps, await createWantFor(env, deps, user, await deps.readJSON(request)));
}
async function cancelWant(request, env, deps, id) {
  const { user, error } = await trader(request, env, deps);
  if (error) return error;
  return wrap(deps, await cancelWantFor(env, deps, user, id));
}
async function fulfillWant(request, env, deps, id) {
  const { user, error } = await trader(request, env, deps);
  if (error) return error;
  return wrap(deps, await fulfillWantFor(env, deps, user, id, await deps.readJSON(request)));
}

export async function marketApi(request, env, deps) {
  await ensureMarketTables(env);
  try { await marketSweep(env, deps); } catch (e) { console.error("market sweep", e && e.message); }
  const url = new URL(request.url);
  const p = url.pathname, m = request.method;
  if (p === "/api/market" && m === "GET") {
    // bounded bot tick on browse (throttled inside) so shelves stay alive
    // even if the cron is sparse; failures never block browsing
    if (deps.botTick) { try { await deps.botTick(env, deps); } catch (e) { console.error("market bot tick", e && e.message); } }
    return browse(request, env, deps, url);
  }
  if (p === "/api/market/mine" && m === "GET") return mine(request, env, deps);
  if (p === "/api/market/listings" && m === "POST") return createListing(request, env, deps);
  if (p === "/api/market/wants" && m === "POST") return createWant(request, env, deps);
  const lm = p.match(/^\/api\/market\/listings\/([a-f0-9]{18})\/(cancel|buy|bid)$/);
  if (lm && m === "POST") {
    if (lm[2] === "cancel") return cancelListing(request, env, deps, lm[1]);
    if (lm[2] === "buy") return buyListing(request, env, deps, lm[1]);
    return bidListing(request, env, deps, lm[1]);
  }
  const wm = p.match(/^\/api\/market\/wants\/([a-f0-9]{18})\/(cancel|fulfill)$/);
  if (wm && m === "POST") {
    if (wm[2] === "cancel") return cancelWant(request, env, deps, wm[1]);
    return fulfillWant(request, env, deps, wm[1]);
  }
  return deps.err("Not found.", 404);
}
