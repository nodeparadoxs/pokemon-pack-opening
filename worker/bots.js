/* ---------- self-running bot trainers (chat announcements only) ----------
   A Cron Trigger calls runBots() every 5 minutes. Bots live in their own D1 table,
   have no login, and appear on the leaderboard while BOTS_ON_LEADERBOARD is on. They only post hit and badge
   announcements, shown exactly like real players' posts. */
import SETS_DATA from "../data/sets.json";
import { usernameIsClean } from "../shared/filter.js";
import { BOT_NAMES } from "./bot-names.js";

export const BOT_TRAINERS = BOT_NAMES.filter(([n]) => usernameIsClean(n));

const BOT_SET_IDS = new Set(BOT_TRAINERS.map((b) => b[1]));
const HIT_RARITY_TIER = /illustration rare|special illustration|hyper rare|secret|crown|rainbow|gold|shiny|ultra rare|full art|mega attack|amazing|radiant|legend|prime/i;

export async function isBotName(env, username) {
  if (BOT_NAMES.some(([n]) => n.toLowerCase() === String(username).toLowerCase())) return true;
  try {
    const row = await env.DB.prepare("SELECT 1 FROM bots WHERE username = ?1 COLLATE NOCASE").bind(username).first();
    return !!row;
  } catch { /* table missing */ }
  return BOT_NAMES.some(([n]) => n.toLowerCase() === String(username).toLowerCase());
}

/* ---- organic leaderboard earnings ----
   Each bot has a start amount (with cents) and an average daily pace. Its earnings at any moment are
   computed from those plus deterministic noise: every day gains a different amount, some days a pack
   is "bought" and the total dips, now and then a hit adds a jump, and the amount drifts a little by the
   hour. Nothing is written per tick, and the same inputs always give the same number. */
function hash01(n) {
  let x = (Math.imul(n | 0, 0x9e3779b1) ^ 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
export function botSeed(i) {
  const base = 30 + 560 * Math.pow(hash01(i * 17 + 3), 1.7) + hash01(i * 29 + 5) * 0.99;   // about $30 - $590, with cents
  const rate = 3.5 + 21 * Math.pow(hash01(i * 41 + 11), 1.3);                              // about $3.50 - $24.50 per day
  return { base: Math.round(base * 100) / 100, rate: Math.round(rate * 100) / 100 };
}
/* Pack-by-pack earnings. Time is cut into 5-minute slots; in each slot a bot may open one pack
   (more often in the evening). A pack costs a real-looking price and returns what its cards are
   worth: usually 15-70% of the price, now and then 70-160%, rarely 1.6-4x, once in a long while
   a big hit. Averaged out a bot loses a little on packs and earns its keep from the daily wheel
   and quest cash, so the curve climbs unevenly with dips and jumps and never moves in round
   steps. Everything is a pure function of the time, so every request sees the same board. */
const SLOT_MS = 5 * 60000;
const PACK_MENU = [1.5, 3.25, 4.5, 6, 8.25, 10.5, 13, 16.75, 24];
function slotDelta(id, s, rate) {
  const hour = ((s * SLOT_MS) / 3600000) % 24;
  const hf = 0.4 + 1.2 * (0.5 + 0.5 * Math.sin(((hour - 14) / 24) * 2 * Math.PI));
  const p = Math.min(0.5, (rate / 2 / 288) * hf);
  if (hash01(id * 7919 + s * 31 + 1) >= p) return 0;
  const top = Math.min(PACK_MENU.length, 3 + Math.floor(rate / 4));
  const cost = PACK_MENU[Math.floor(hash01(id * 104729 + s * 17 + 2) * top)];
  const u = hash01(id * 15485863 + s * 13 + 3), h = hash01(id * 32452843 + s * 7 + 4);
  const ratio = u < 0.62 ? 0.15 + 0.55 * h : u < 0.9 ? 0.7 + 0.9 * h : u < 0.985 ? 1.6 + 2.4 * h : 4 + 9 * h;
  return Math.round((cost * ratio - cost) * 100) / 100;
}
export function botEarnings(b, t) {
  const id = Number(b.id) || 1;
  const start = Number(b.started_at) || t;
  const rate = Number(b.daily_rate) || 0;
  let e = Number(b.base_earnings) || 0;
  const days = Math.max(0, (t - start) / 86400000);
  const WINDOW = 21;
  let from = Math.floor(start / SLOT_MS);
  const to = Math.floor(t / SLOT_MS);
  if (days > WINDOW) { e += (days - WINDOW) * rate * 0.7; from = to - WINDOW * 288; }
  for (let s = from; s <= to; s++) e += slotDelta(id, s, rate);
  const d0 = Math.floor(start / 86400000), d1 = Math.floor(t / 86400000);
  for (let d = Math.max(d0, d1 - WINDOW); d <= d1; d++) {
    const at = (d + 0.2 + 0.7 * hash01(id * 61 + d * 3 + 5)) * 86400000;
    if (at >= start && at <= t) e += Math.round((rate * (0.35 + 1.3 * hash01(id * 1009 + d * 7 + 1)) + 4 * hash01(id * 5 + d)) * 100) / 100;
    if (hash01(id * 457 + d * 19 + 4) < 0.3) {
      const at2 = (d + 0.1 + 0.8 * hash01(id * 83 + d * 11 + 6)) * 86400000;
      if (at2 >= start && at2 <= t) e += Math.round((5 + 18 * hash01(id * 211 + d * 17 + 6)) * 100) / 100;
    }
  }
  return Math.max(5.13, Math.round(e * 100) / 100);
}

let synced = false;
/* Seeds the bots, renames any whose name changed in bot-names.js (carrying their chat history across),
   and re-seeds earnings once per ECON version. Cheap and idempotent; runs from the cron and the leaderboard. */
const ECON_VERSION = "v3";
export async function syncBots(env, force = false) {
  if (synced && !force) return;
  const rows = (await env.DB.prepare("SELECT id, username, started_at FROM bots").all()).results;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const econ = await env.DB.prepare("SELECT v FROM bot_state WHERE k = 'BOT_ECON'").first();
  const reseed = !econ || econ.v !== ECON_VERSION;
  const t = Date.now();
  const stmts = [];
  BOT_TRAINERS.forEach(([name, badge], idx) => {
    const id = idx + 1, seed = botSeed(id), row = byId.get(id);
    if (!row) {
      stmts.push(env.DB.prepare("INSERT OR IGNORE INTO bots (id, username, main_badge, packs, hits, base_earnings, daily_rate, started_at) VALUES (?1, ?2, ?3, 0, 0, ?4, ?5, ?6)").bind(id, name, badge, seed.base, seed.rate, t));
      return;
    }
    if (row.username !== name) {
      stmts.push(env.DB.prepare("UPDATE bots SET username = ?2, main_badge = ?3 WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM users WHERE username = ?2 COLLATE NOCASE)").bind(id, name, badge));
      // history: the bot's posts keep their place in chat under the new name (only rows that belong to the bot, user_id NULL)
      stmts.push(env.DB.prepare("UPDATE chat SET username = ?2, text = REPLACE(text, ?3, ?2) WHERE user_id IS NULL AND username = ?3 COLLATE NOCASE AND EXISTS (SELECT 1 FROM bots WHERE id = ?1 AND username = ?2)").bind(id, name, row.username));
    }
    if (reseed || row.started_at == null) {
      stmts.push(env.DB.prepare("UPDATE bots SET base_earnings = ?2, daily_rate = ?3, started_at = ?4 WHERE id = ?1").bind(id, seed.base, seed.rate, t));
    }
  });
  if (reseed) stmts.push(env.DB.prepare("INSERT INTO bot_state (k, v) VALUES ('BOT_ECON', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1").bind(ECON_VERSION));
  if (stmts.length) await env.DB.batch(stmts);
  synced = true;
}

function easternHour(d = new Date()) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false }).format(d)) % 24;
}

async function tcg(path) {
  const r = await fetch("https://api.tcgdex.net/v2/en/" + path);
  if (!r.ok) throw new Error("tcgdex " + r.status);
  return r.json();
}

function priceOf(detail) {
  let vs = detail.variants_detailed || [];
  if (!vs.some((v) => v.pricing) && detail.pricing) vs = [...vs, { pricing: detail.pricing }]; // newer cards price at card level
  let best = null;
  for (const v of vs) {
    const t = v.pricing && v.pricing.tcgplayer;
    if (!t) continue;
    for (const k of ["holofoil", "unlimited-holofoil", "normal", "unlimited", "reverse-holofoil", "1st-edition-holofoil"]) {
      const x = t[k];
      if (x && x.marketPrice > 0) { best = best == null ? x.marketPrice : Math.max(best, x.marketPrice); break; }
    }
  }
  if (best == null) {
    for (const v of vs) { const c = v.pricing && v.pricing.cardmarket; if (c && c.trend > 0) { best = Math.round(c.trend * 1.08 * 100) / 100; break; } }
  }
  return best == null ? null : Math.round(best * 100) / 100;
}

const pick = (a) => a[Math.floor(Math.random() * a.length)];

/* Open one Adventure pack from a real set: draw the pack's rare/hit slot from the set's
   real card list with era-typical hit odds, then price that card from TCGdex market data. */
async function openPack() {
  const sets = SETS_DATA.filter((s) => s.serie !== "tcgp" && s.id !== "promovault" && !(s.subs && s.subs.length));
  const set = pick(sets);
  const data = await tcg("sets/" + encodeURIComponent(set.id));
  const cards = (data.cards || []).filter((c) => c.image);
  if (!cards.length) return null;
  // the rare / hit slot: sample from the back half of the set list, where rares and hits sit
  const back = cards.slice(Math.floor(cards.length * 0.45));
  const sample = [];
  for (let i = 0; i < 3 && back.length; i++) sample.push(pick(back));
  const details = [];
  for (const c of sample) { try { details.push(await tcg("cards/" + encodeURIComponent(c.id))); } catch { /* skip */ } }
  if (!details.length) return null;
  const isHit = (d) => HIT_RARITY_TIER.test(d.rarity || "") || /rare holo|^rare$|holo rare|double rare/i.test(d.rarity || "");
  const hitPool = details.filter(isHit);
  // most packs' rare slot is a plain rare/holo; upgrade odds similar to real packs
  const chosen = hitPool.length && Math.random() < 0.6 ? pick(hitPool) : pick(details);
  const price = priceOf(chosen);
  return { set, card: chosen, price, rarity: chosen.rarity || "" };
}

function qualifies(pull) {
  if (!pull) return false;
  return (pull.price || 0) >= 50; // same $50+ bar as player hit announcements
}

async function postChat(env, kind, bot, text, meta) {
  await env.DB.prepare("INSERT INTO chat (kind, user_id, username, text, meta, created_at) VALUES (?1, NULL, ?2, ?3, ?4, ?5)")
    .bind(kind, bot.username, text, JSON.stringify({ ...meta, botBadge: bot.main_badge }), Date.now()).run();
}

export { openPack };
export async function runBots(env, opts = {}) {
  await syncBots(env);
  const hour = easternHour();
  const night = hour >= 0 && hour < 7;
  const state = await env.DB.prepare("SELECT v FROM bot_state WHERE k = 'last_post'").first();
  const lastPost = state ? Number(state.v) : 0;
  const nowS = Math.floor(Date.now() / 1000);
  const minGap = night ? 45 * 60 : 14 * 60;
  if (!opts.force && nowS - lastPost < minGap) return { posted: false, reason: "gap" };
  // chance this run produces a post at all (before the pack roll)
  const runChance = night ? 0.18 : 0.55;
  if (!opts.force && Math.random() > runChance) return { posted: false, reason: "quiet" };
  const bots = (await env.DB.prepare("SELECT id, username, main_badge FROM bots").all()).results;
  if (!bots.length) return { posted: false, reason: "nobots" };
  // $50+ hits are rarer, so sample a few more packs per post attempt
  const packs = 3 + Math.floor(Math.random() * 4);
  for (let i = 0; i < packs; i++) {
    let pull = null;
    try { pull = await openPack(); } catch { pull = null; }
    if (!qualifies(pull) && !opts.force) continue;
    if (!pull) continue;
    const bot = pick(bots);
    const price = pull.price || 0;
    const text = bot.username + " pulled " + pull.card.name + (pull.rarity ? " (" + pull.rarity + ")" : "") + " from " + pull.set.name + (price > 0 ? " — $" + price.toFixed(2) : "") + "!";
    const img = pull.card.image ? pull.card.image + "/low.webp" : null;
    await postChat(env, "hit", bot, text, { card: pull.card.name, set: pull.set.name, rarity: pull.rarity, price, image: img });
    await env.DB.prepare("UPDATE bots SET packs = packs + ?2, hits = hits + 1 WHERE id = ?1").bind(bot.id, i + 1).run();
    await env.DB.prepare("INSERT INTO bot_state (k, v) VALUES ('last_post', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1").bind(String(nowS)).run();
    // rarely, the same trainer also completes a set and shows off the badge
    if (Math.random() < 0.06 || opts.badge) {
      const set = SETS_DATA.find((s) => s.id === bot.main_badge) || pull.set;
      await postChat(env, "badge", bot, bot.username + " completed " + set.name + " and earned its badge! 🏅", { setId: set.id, set: set.name });
    }
    return { posted: true, bot: bot.username, text };
  }
  return { posted: false, reason: "no hit" };
}
