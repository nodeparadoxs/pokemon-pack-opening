/* ---------- self-running bot trainers (chat announcements only) ----------
   A Cron Trigger calls runBots() every 5 minutes. Bots live in their own D1 table,
   have no login, and never appear on the leaderboard. They only post hit and badge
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

async function ensureBots(env) {
  const n = await env.DB.prepare("SELECT COUNT(*) AS c FROM bots").first();
  if (n && n.c >= BOT_TRAINERS.length) {
    const unset = await env.DB.prepare("SELECT COUNT(*) AS c FROM bots WHERE started_at IS NULL").first();
    if (!unset || !unset.c) return;
  }
  const t = Date.now();
  const stmts = BOT_TRAINERS.map(([u, b], i) => {
    // spread-out starting earnings and slow daily growth, deterministic per bot
    const base = 140 + ((i * 137) % 20) * 85 + (i % 3) * 20;   // about $140-$1,800
    const rate = 18 + ((i * 7) % 9) * 5;                          // about $18-$58 per day
    return env.DB.prepare("INSERT OR IGNORE INTO bots (id, username, main_badge, packs, hits, base_earnings, daily_rate, started_at) VALUES (?1, ?2, ?3, 0, 0, ?4, ?5, ?6)").bind(i + 1, u, b, base, rate, t);
  });
  await env.DB.batch(stmts);
  // bots created before earnings existed: give them their spread-out base and growth
  const ups = BOT_TRAINERS.map((_, i) => {
    const base = 140 + ((i * 137) % 20) * 85 + (i % 3) * 20;
    const rate = 18 + ((i * 7) % 9) * 5;
    return env.DB.prepare("UPDATE bots SET base_earnings = ?2, daily_rate = ?3, started_at = ?4 WHERE id = ?1 AND started_at IS NULL").bind(i + 1, base, rate, t);
  });
  await env.DB.batch(ups);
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
  const vs = detail.variants_detailed || [];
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
  const v = pull.price || 0;
  return v >= 20 || HIT_RARITY_TIER.test(pull.rarity);
}

async function postChat(env, kind, bot, text, meta) {
  await env.DB.prepare("INSERT INTO chat (kind, user_id, username, text, meta, created_at) VALUES (?1, NULL, ?2, ?3, ?4, ?5)")
    .bind(kind, bot.username, text, JSON.stringify({ ...meta, botBadge: bot.main_badge }), Date.now()).run();
}

export { openPack };
export async function runBots(env, opts = {}) {
  await ensureBots(env);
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
  const packs = 1 + (Math.random() < 0.5 ? 1 : 0) + (Math.random() < 0.2 ? 1 : 0);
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
