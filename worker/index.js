import { readBoundedJSON, isCrossOriginMutation, cookie } from "./request.js";
import { runBots, isBotName, syncBots, botEarnings } from "./bots.js";
import { marketApi, marketSweep, marketHasObligations } from "./market.js";
import { runMarketBots, marketBotIds, excludeMarketBots, MARKET_BOT_NAMES } from "./market-bots.js";
import { missingMarketTxns } from "../shared/market.js";
import { analyticsEvent, analyticsSummary, analyticsPrune } from "./analytics.js";
import { recordSnapshot, snapshotsList, snapshotRestore, ensureSnapshotTables } from "./snapshots.js";
import { SIGNUP_BONUS, registerBonus, prepareUploadBonus, grantBonusOnLoad, markBonusApplied, ensureBonusTables } from "./bonus.js";
import { changePassword, updateEmail, forgotPassword, validateResetToken, resetPassword,
  adminResetLink, passwordsPrune, ensurePasswordTables } from "./passwords.js";
import { topSlabs, gradeAnnounce } from "./slabs.js";
import { mysticRipsList, mysticRipPost } from "./mystic-rips.js";
import { seoRoute, canonicalRedirect } from "./seo.js";
import SETS_DATA from "../data/sets.json";
/* Pokémon Pack Opening — Cloudflare Worker.
   Static assets (index.html, app.js, …) are served by Workers Static Assets;
   this script only runs for /api/* (and anything not found as an asset).

   Bindings: DB (D1). Tables: see worker/schema.sql.
   Endpoints:
     POST /api/register  {username, password, email?, save?}
     POST /api/login     {username, password}
     POST /api/logout
     POST /api/account/password {currentPassword, newPassword}
     POST /api/account/email    {email, password}   recovery email
     POST /api/password/forgot  {identifier}        generic answer, no enumeration
     POST /api/password/reset   {token, newPassword} (+ /validate)
     POST /api/admin/password-reset-link {username} king-only support link
     GET  /api/me                      -> { user, save }
     GET  /api/save | PUT /api/save    {data, baseVersion, force?}
     GET  /api/chat?after=ID           -> { messages, now }
     POST /api/chat      {text}        (registered players only)
     POST /api/hit       {card, set, rarity, price, image}
     POST /api/grade-announce {uid}    9.5+ slab reveal -> chat (server-derived)
     GET  /api/top-slabs               public Top Slabs showcase (derived from saves)
     GET|POST /api/leaderboard         (port of the Vercel/Upstash function)
     POST /api/analytics/event         {type, meta?, sid?} first-party beacon
     GET  /api/analytics/summary       king-only dashboard aggregates
     GET  /api/health */
import { maskProfanity, usernameIsClean, containsLink, LINK_MESSAGE } from "../shared/filter.js";
import { capLowRarity, unpricedFloor, pocketValue, isDigitalSetId } from "../shared/pricing.js";
import { leaderboardEarnings, LB_CAPS } from "../shared/valuation.js";
import { verifiedGrade, gradeMultiplier, isVintageSerie } from "../shared/grading.js";
import { isTestUnlimited, saveDecision, TEST_ACCOUNT } from "../shared/progress.js";
import { BATTLE_PACK_COUNTS, BATTLE_MODES, BATTLE_TTL_MS, BATTLE_HIT_MIN, validBattleName, cleanBattleName,
  validateBattleResult, battleWinner, battleHitAnnouncements,
  pickBattleBot, battleBotByKey, battleBotQuip, battleBotReveal } from "../shared/battle.js";
/* Host test account ("king"): free packs client-side through 2026-12-26 ET
   and excluded from leaderboard standings while active. See progress.js. */
const userPayload = (username, email) => ({ username, email: email || null, testUnlimited: isTestUnlimited(username) });

const SESSION_DAYS = 30;
const PBKDF2_ITERS = 100000; // Workers' WebCrypto maximum
const MAX_BODY = 1024 * 1024;
const MAX_SAVE = 900 * 1024;
const CHAT_MAX = 200;
const LB = { netWorth: 50000, bestPullValue: 10000, packsOpened: 100000, perPackCeiling: 1200, wheelCeiling: 500, ratePerHour: 30 };

/* ---------- helpers ---------- */
const enc = new TextEncoder();
/* API responses bypass _headers (that's static-assets only), so the
   security headers live here too, aligned with scripts/build-cf.mjs. */
const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), {
  status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    ...headers,
  },
});
const err = (msg, status = 400, extra = {}) => json({ error: msg, ...extra }, status);
const now = () => Date.now();
function b64(buf) { let s = ""; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); }
function unb64(str) { const s = atob(str); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; }
function hex(buf) { return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join(""); }
async function sha256(str) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(str))); }
function randomToken(bytes = 32) { const a = new Uint8Array(bytes); crypto.getRandomValues(a); return hex(a); }
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function pbkdf2(password, saltBytes, iters = PBKDF2_ITERS) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: iters }, key, 256);
  return b64(bits);
}
const readJSON = request => readBoundedJSON(request, MAX_BODY);
function sessionCookie(token, maxAge) {
  return "ppo_sid=" + (token || "") + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAge;
}
const ipOf = (request) => request.headers.get("CF-Connecting-IP") || "0.0.0.0";
/* Fixed-window counter in D1. Returns true when the caller is over the limit. */
async function limited(env, key, limit, windowSec) {
  const t = now();
  const row = await env.DB.prepare(
    "INSERT INTO rate (key, count, reset_at) VALUES (?1, 1, ?2) " +
    "ON CONFLICT(key) DO UPDATE SET count = CASE WHEN reset_at < ?3 THEN 1 ELSE count + 1 END, " +
    "reset_at = CASE WHEN reset_at < ?3 THEN ?2 ELSE reset_at END RETURNING count"
  ).bind(key, t + windowSec * 1000, t).first();
  if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM rate WHERE reset_at < ?1").bind(t).run();
  return row && row.count > limit;
}
const cleanText = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/* ---------- auth ---------- */
async function currentUser(request, env) {
  const tok = cookie(request, "ppo_sid");
  if (!tok || !/^[a-f0-9]{64}$/.test(tok)) return null;
  const row = await env.DB.prepare(
    "SELECT u.id, u.username, u.email, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?1 AND s.expires_at > ?2"
  ).bind(await sha256(tok), now()).first();
  return row || null;
}
async function startSession(env, userId) {
  const tok = randomToken();
  const t = now();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)")
    .bind(await sha256(tok), userId, t, t + SESSION_DAYS * 86400000).run();
  if (Math.random() < 0.05) await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?1").bind(t).run();
  return sessionCookie(tok, SESSION_DAYS * 86400);
}
function validUsername(u) {
  if (typeof u !== "string") return "Pick a username.";
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,19}$/.test(u)) return "Usernames are 3–20 letters, numbers, _ . or - (start with a letter or number).";
  if (!usernameIsClean(u)) return "That username isn't allowed — please choose another.";
  return null;
}
async function saveBlob(env, userId, data, baseVersion, force) {
  data = await clampBonusSpins(env, userId, data);
  if (typeof data !== "string" || data.length > MAX_SAVE) return { error: "Save is missing or too large.", status: 413 };
  try { const o = JSON.parse(data); if (!o || typeof o !== "object" || Array.isArray(o)) throw 0; } catch { return { error: "Save must be a JSON object.", status: 400 }; }
  const cur = await env.DB.prepare("SELECT data, version, updated_at FROM saves WHERE user_id = ?1").bind(userId).first();
  // A snapshot missing market txn markers the cloud save has would roll
  // back settled trades (duplicate cards/cash). Force a cloud reload.
  if (cur && missingMarketTxns(cur.data, data).length)
    return { conflict: true, marketRollback: true, version: cur.version, updatedAt: cur.updated_at };
  // force only ever creates the first save; it never overrides an existing
  // revision (a stale force-upload used to roll back fresh sales).
  const decision = saveDecision({ currentVersion: cur ? cur.version : null, baseVersion, force });
  if (!decision.ok) return { conflict: true, version: cur.version, updatedAt: cur.updated_at };
  const version = (cur ? cur.version : 0) + 1;
  const t = now();
  if (cur) {
    // conditional write: lands only on the exact revision it was based on
    const res = await env.DB.prepare("UPDATE saves SET data = ?2, version = ?3, updated_at = ?4 WHERE user_id = ?1 AND version = ?5")
      .bind(userId, data, version, t, cur.version).run();
    if (!res.meta || !res.meta.changes) {
      const fresh = await env.DB.prepare("SELECT version, updated_at FROM saves WHERE user_id = ?1").bind(userId).first();
      return { conflict: true, version: fresh ? fresh.version : cur.version, updatedAt: fresh ? fresh.updated_at : cur.updated_at };
    }
  } else {
    try {
      await env.DB.prepare("INSERT INTO saves (user_id, data, version, updated_at) VALUES (?1, ?2, ?3, ?4)")
        .bind(userId, data, version, t).run();
    } catch {
      const fresh = await env.DB.prepare("SELECT version, updated_at FROM saves WHERE user_id = ?1").bind(userId).first();
      return { conflict: true, version: fresh ? fresh.version : version, updatedAt: fresh ? fresh.updated_at : t };
    }
  }
  await recordSnapshot(env, userId, version, data, t);
  return { version, updatedAt: t };
}

async function register(request, env) {
  const body = await readJSON(request);
  if (!body) return err("Invalid request.");
  const username = cleanText(body.username, 40);
  const bad = validUsername(username);
  if (bad) return err(bad);
  const password = typeof body.password === "string" ? body.password : "";
  if (password.length < 8 || password.length > 128) return err("Passwords need 8–128 characters.");
  if (password.toLowerCase() === username.toLowerCase()) return err("Password can't be your username.");
  let email = cleanText(body.email, 120);
  if (email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return err("That email doesn't look right (it's optional — you can leave it blank).");
  if (await limited(env, "reg:" + await sha256(ipOf(request)), 6, 3600)) return err("Too many sign-ups from this network — try again later.", 429);
  const exists = await env.DB.prepare("SELECT 1 FROM users WHERE username = ?1 COLLATE NOCASE").bind(username).first();
  if (await isBotName(env, username)) return err("That username is taken.", 409);
  if (MARKET_BOT_NAMES.some((n) => n.toLowerCase() === username.toLowerCase()))
    return err("That username is taken.", 409);
  if (exists) return err("That username is taken.", 409);
  const salt = new Uint8Array(16); crypto.getRandomValues(salt);
  const hash = await pbkdf2(password, salt);
  const id = randomToken(12);
  try {
    await env.DB.prepare("INSERT INTO users (id, username, pass_hash, salt, iters, email, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .bind(id, username, hash, b64(salt), PBKDF2_ITERS, email || null, now()).run();
  } catch { return err("That username is taken.", 409); }
  let save = null;
  /* $500 signup bonus: claim row first, bonus folded into the save
     being stored (guest balance + $500, or a default save carrying
     it for fresh/opted-out accounts). Marked applied only once the
     save lands; a failed store leaves the claim pending for the
     first good sync. */
  const bonusPrep = await registerBonus(env, id,
    typeof body.save === "string" && body.save.length > 2 ? body.save : null, now());
  {
    const r = await saveBlob(env, id, bonusPrep.data, null, true);
    if (!r.error) {
      save = { version: r.version, updatedAt: r.updatedAt };
      if (bonusPrep.granted || bonusPrep.already) await markBonusApplied(env, id, now());
    }
  }
  if (typeof body.save === "string" && body.save.length > 2) {
    // Bring-progress registrations seed the server calendar from the guest
    // calendar, so daily state moves with the save instead of resetting
    // to Day 1 (which handed out an extra spin). Only with a save: an
    // opted-out fresh account starts a genuinely fresh calendar.
    const cal = body.calendar;
    if (cal && typeof cal === "object") {
      const last = typeof cal.last === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cal.last) && cal.last <= easternDay() ? cal.last : null;
      const next = Math.min(7, Math.max(1, Math.floor(Number(cal.next) || 1)));
      const spins = Math.min(4, Math.max(0, Math.floor(Number(cal.bonusSpins) || 0))); // one cycle grants at most 4
      if (last || next > 1) {
        await env.DB.prepare("INSERT OR IGNORE INTO login_calendar (user_id, last_day, next_day, spins_granted, claims) VALUES (?1, ?2, ?3, ?4, 0)")
          .bind(id, last, next, spins).run().catch(() => {});
      }
    }
  }
  const setCookie = await startSession(env, id);
  return json({ ok: true, user: userPayload(username, email || null), save,
    bonus: { amount: SIGNUP_BONUS, granted: !!(save && bonusPrep.granted) } },
    200, { "Set-Cookie": setCookie });
}
async function login(request, env) {
  const body = await readJSON(request);
  if (!body) return err("Invalid request.");
  const username = cleanText(body.username, 40);
  const password = typeof body.password === "string" ? body.password : "";
  const ipKey = "login-ip:" + await sha256(ipOf(request));
  if (await limited(env, ipKey, 20, 600) || await limited(env, "login-u:" + username.toLowerCase(), 10, 600)) {
    return err("Too many sign-in attempts — wait a few minutes.", 429);
  }
  const u = await env.DB.prepare("SELECT id, username, email, pass_hash, salt, iters FROM users WHERE username = ?1 COLLATE NOCASE").bind(username).first();
  // hash anyway when the user doesn't exist, so timing doesn't reveal usernames
  const hash = await pbkdf2(password, u ? unb64(u.salt) : new Uint8Array(16), u ? u.iters : PBKDF2_ITERS);
  if (!u || !timingSafeEqual(hash, u.pass_hash)) return err("Wrong username or password.", 401);
  const setCookie = await startSession(env, u.id);
  return json({ ok: true, user: userPayload(u.username, u.email) }, 200, { "Set-Cookie": setCookie });
}
async function logout(request, env) {
  const tok = cookie(request, "ppo_sid");
  if (tok && /^[a-f0-9]{64}$/.test(tok)) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(await sha256(tok)).run();
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
}

/* ---------- chat ---------- */
function botBadge(r) { try { const m = r.meta ? JSON.parse(r.meta) : null; return (m && m.botBadge) || null; } catch { return null; } }
async function chatList(request, env) {
  const url = new URL(request.url);
  const after = Math.max(0, parseInt(url.searchParams.get("after") || "0", 10) || 0);
  const rows = after
    ? (await env.DB.prepare("SELECT id, kind, user_id, username, text, meta, created_at, (SELECT p.main_badge FROM profiles p WHERE p.user_id = chat.user_id) AS badge FROM chat WHERE id > ?1 ORDER BY id ASC LIMIT 60").bind(after).all()).results
    : (await env.DB.prepare("SELECT id, kind, user_id, username, text, meta, created_at, (SELECT p.main_badge FROM profiles p WHERE p.user_id = chat.user_id) AS badge FROM chat ORDER BY id DESC LIMIT 40").all()).results.reverse();
  return json({ messages: rows.map((r) => ({ id: r.id, kind: r.kind, user: r.username, text: r.text,
    meta: r.meta ? JSON.parse(r.meta) : null, at: r.created_at, badge: r.badge || botBadge(r),
    // request-to-buy only on a registered trainer's pull/slab (chat bots have no binder)
    requestable: (r.kind === "hit" || r.kind === "grade") && !!r.user_id })), now: now() });
}
async function insertChat(env, kind, user, text, meta) {
  const row = await env.DB.prepare("INSERT INTO chat (kind, user_id, username, text, meta, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id")
    .bind(kind, user ? user.id : null, user ? user.username : null, text, meta ? JSON.stringify(meta) : null, now()).first();
  if (row && row.id % 50 === 0) await env.DB.prepare("DELETE FROM chat WHERE id < ?1").bind(row.id - 1000).run();
  return row ? row.id : null;
}
async function chatPost(request, env, user) {
  if (!user) return err("Register or sign in to chat.", 401);
  const body = await readJSON(request);
  if (!body) return err("Invalid request.");
  const raw = cleanText(body.text, 1000);
  if (!raw) return err("Say something first.");
  if (raw.length > CHAT_MAX) return err("Messages are limited to " + CHAT_MAX + " characters.");
  if (containsLink(raw)) return err(LINK_MESSAGE, 400); // player chat can't contain links
  // 1 message per 3 seconds, 10 per minute per account
  if (await limited(env, "chat-gap:" + user.id, 1, 3) || await limited(env, "chat-min:" + user.id, 10, 60)) {
    return err("Slow down a little — you're sending messages too fast.", 429);
  }
  const last = await env.DB.prepare("SELECT text, created_at FROM chat WHERE user_id = ?1 AND kind = 'chat' ORDER BY id DESC LIMIT 1").bind(user.id).first();
  const { text, flagged } = maskProfanity(raw);
  if (last && last.text === text && now() - last.created_at < 60000) return err("You just said that.", 429);
  const id = await insertChat(env, "chat", user, text, null);
  return json({ ok: true, id, text, filtered: flagged });
}
const HIT_MIN_VALUE = 50; // global chat announces $50+ Adventure pulls only
const IMG_OK = /^https:\/\/(assets\.tcgdex\.net|tcgplayer-cdn\.tcgplayer\.com|images\.pokemontcg\.io)\//;
async function hitPost(request, env, user) {
  const body = await readJSON(request);
  if (!body) return err("Invalid request.");
  const card = cleanText(body.card, 60), set = cleanText(body.set, 60), rarity = cleanText(body.rarity, 40);
  const price = Math.round(Math.min(10000, Math.max(0, Number(body.price) || 0)) * 100) / 100;
  if (!card || !set) return err("Missing card.");
  if (!user) return err("Only registered players post hit announcements.", 401);
  if (body.mode !== "adventure") return err("Only Adventure pulls are announced in chat.");
  if (!(price >= HIT_MIN_VALUE)) return err("Only $50+ hits are announced in chat.");
  const who = user ? "u:" + user.id : "ip:" + await sha256(ipOf(request));
  if (await limited(env, "hit-burst:" + who, 1, 4) || await limited(env, "hit-hour:" + who, 60, 3600)) return err("Too many announcements.", 429);
  const name = user ? user.username : "A guest trainer";
  const c = maskProfanity(card).text, s = maskProfanity(set).text;
  const text = name + " pulled " + c + (rarity ? " (" + rarity + ")" : "") + " from " + s + (price > 0 ? " — $" + price.toFixed(2) : "") + "!";
  const image = typeof body.image === "string" && IMG_OK.test(body.image) && body.image.length < 300 ? body.image : null;
  // card identity so chat viewers can request to buy this exact pull
  const cardId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/.test(body.cardId || "") ? body.cardId : null;
  const uid = typeof body.uid === "string" && body.uid.length <= 80 ? body.uid : null;
  const finish = ["normal", "holo", "reverse"].includes(body.finish) ? body.finish : "normal";
  const id = await insertChat(env, "hit", user, text, { card: c, set: s, rarity, price, image,
    guest: !user, cardId, uid, finish, firstEdition: !!body.firstEdition });
  return json({ ok: true, id });
}

/* ---------- leaderboard: registered players ranked by Adventure earnings ----------
   Earnings = balance + MARKET value of Adventure cards still held (the
   one valuation basis, shared/valuation.js — the shop's 88% sell price
   is not the score). Computed here from each account's cloud save;
   clients can't post a score. Plausibility caps (LB_CAPS) stop edited
   saves from topping the board. */
function lbTier(rarity) {
  const r = String(rarity || "None").toLowerCase();
  const table = [["crown", 100], ["mega hyper rare", 99], ["hyper rare", 98], ["special illustration rare", 96], ["three star", 95],
    ["mega attack rare", 94], ["illustration rare", 92], ["shiny ultra rare", 92], ["rare holo star", 92], ["two star", 90], ["secret rare", 90],
    ["rainbow rare", 90], ["rare secret", 90], ["classic collection", 88], ["shiny rare vmax", 88], ["shiny rare", 86], ["rare shiny", 86],
    ["holo rare vmax", 86], ["holo rare vstar", 86], ["holo rare lv.x", 86], ["one star", 85], ["ultra rare", 85], ["rare ultra", 85],
    ["radiant rare", 84], ["amazing rare", 84], ["holo rare gx", 84], ["holo rare ex", 84], ["trainer gallery rare holo", 84], ["legend", 84],
    ["ace spec rare", 82], ["holo rare v", 82], ["rare break", 82], ["rare prime", 82], ["double rare", 80], ["two shiny", 80], ["holo rare", 78],
    ["rare holo", 78], ["pikachu rare", 75], ["futuristic rare", 88], ["rgb rare", 88], ["black white rare", 92], ["full art trainer", 84],
    ["one star", 85], ["rare", 70], ["four diamond", 60], ["uncommon", 40], ["three diamond", 40], ["two diamond", 20], ["common", 10],
    ["one diamond", 10], ["none", 30]];
  for (const [k, v] of table) if (r.includes(k)) return v;
  return 50;
}
/* Market value of one held card: its saved price (vetted against TCGplayer
   market/mid when pulled — foil commons like Southern Islands reverse Mew
   really are $695, so no rarity ceiling re-crushes them here; LB_CAPS.maxCard
   and the plausibility caps below bound hand-edited saves), and the
   rarity-tier floor when the card has no market price. Digital Pocket cards get a small value. */
const SET_SERIE = new Map(SETS_DATA.map((s) => [s.id, s.serie]));
function lbCardValue(c) {
  if (!c) return 0;
  const t = lbTier(c.rarity);
  if (isDigitalSetId(c.setId)) return pocketValue(t);
  const p = Number(c.price);
  let raw;
  if (Number.isFinite(p) && p > 0) raw = Math.min(capLowRarity(p, c.rarity, c.setId, !!c.firstEdition, c.finish || "normal", true), LB_CAPS.maxCard);
  else raw = unpricedFloor(t);
  /* Leaderboard basis is RAW value, slabbed or not: the grade premium
     is collector value and never counts toward the board (the $50 fee
     still counts in totalSpent, so grading slightly lowers a score).
     EXCEPTION (2027-01-02 spec): mystery-pack pulls ARE slabs — the
     slabbed value is the pull value, so it counts, recomputed here as
     raw x the claimed multiplier clamped to the real grade table. */
  if (c.mystic && Number(c.mystic.mult) > 0) {
    const mult = Math.min(4, Math.max(1.1, Number(c.mystic.mult)));
    return Math.min(Math.round(raw * mult * 100) / 100, LB_CAPS.maxCard);
  }
  return raw;
}
/* Free Market basis: graded premium IS real player-to-player. Grade is
   RECOMPUTED from uid+cardId, never trusted from the save. */
function marketCardValue(c) {
  const raw = lbCardValue(c);
  const g = c ? verifiedGrade(c, isVintageSerie(SET_SERIE.get(c.setId))) : null;
  return g ? Math.round(raw * gradeMultiplier(g.overall) * 100) / 100 : raw;
}
/* Earnings math lives in shared/valuation.js (same code the client uses
   for net worth): balance + held cards at MARKET value, via the capped
   rewards/pulled identity. Selling to the shop pays 88%, so a sale
   lowers the score by the 12% house cut. Escrowed Free Market cards
   are out of adv.cards and escrowed cash counts as spent, so neither
   inflates the board while a trade is open.
   Returns { earnings, capped, held, rewards } for one account. */
function lbEarnings(saveData, createdAt, nowMs) {
  let adv = null;
  try {
    const snap = JSON.parse(saveData || "{}");
    const raw = snap && snap.keys && snap.keys["ppo-adventure-v1"];
    adv = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch { adv = null; }
  if (!adv || typeof adv !== "object") return { earnings: 0, capped: false };
  const cards = Array.isArray(adv.cards) ? adv.cards : [];
  return leaderboardEarnings({
    balance: adv.balance,
    totalSpent: adv.totalSpent,
    totalSold: adv.totalSold,
    packsOpened: adv.packsOpened,
    spins: adv.spins,
    heldCount: cards.length,
    heldMarket: cards.reduce((a, c) => a + lbCardValue(c), 0), // RAW market (mystery slabs at slabbed value), not 88%
    accountAgeDays: Math.max(1, Math.ceil((nowMs - (Number(createdAt) || nowMs)) / 86400000) + 1),
  });
}
/* Free Market deps (worker/market.js): auth, rate limits, card valuation. */
async function fetchCardDetail(cardId) {
  const r = await fetch("https://api.tcgdex.net/v2/en/cards/" + encodeURIComponent(cardId));
  if (!r.ok) throw new Error("tcgdex " + r.status);
  return r.json();
}
async function fetchSetCards(setId) {
  const r = await fetch("https://api.tcgdex.net/v2/en/sets/" + encodeURIComponent(setId));
  if (!r.ok) throw new Error("tcgdex " + r.status);
  const data = await r.json();
  return data.cards || [];
}
const marketDeps = { json, err, now, limited, randomToken, cleanText, readJSON,
  currentUser, isTestUnlimited, cardValue: marketCardValue, sets: SETS_DATA, fetchCardDetail,
  fetchSetCards, botTick: (env, deps) => runMarketBots(env, deps, { budget: 18 }) }; // browse ticks fetch less than cron
/* Top Slabs deps: rawValue is the leaderboard (raw market) basis; the
   slab premium multiplies on top. Host (king) is included + marked,
   unlike the leaderboard where the test account never ranks. */
const SETS_BY_ID = new Map(SETS_DATA.map((s) => [s.id, s]));
const slabsDeps = { json, err, now, limited, readJSON, insertChat,
  rawValue: lbCardValue, setsById: SETS_BY_ID,
  excludeIds: (env) => marketBotIds(env),
  isHost: (username) => String(username || "").toLowerCase() === TEST_ACCOUNT.username,
  mask: (s) => maskProfanity(s).text };
async function botsOnLeaderboard(env) {
  try {
    const row = await env.DB.prepare("SELECT v FROM bot_state WHERE k = 'BOTS_ON_LEADERBOARD'").first();
    if (row && row.v != null) return String(row.v) !== "0";
  } catch { /* no table */ }
  if (env.BOTS_ON_LEADERBOARD != null) return String(env.BOTS_ON_LEADERBOARD) !== "0";
  return true;
}
async function lbStandings(env) {
  const rows = (await env.DB.prepare("SELECT u.id, u.username, u.created_at, s.data FROM users u LEFT JOIN saves s ON s.user_id = u.id").all()).results;
  const t = now();
  const mktBotIds = await marketBotIds(env);
  const list = excludeMarketBots(rows, mktBotIds) // market bots never rank
    .filter((r) => !isTestUnlimited(r.username, t)) // host test account never ranks while active
    .map((r) => ({ id: r.id, username: r.username, ...lbEarnings(r.data, r.created_at, t) }));
  // bot trainers: shown while BOTS_ON_LEADERBOARD is on (D1 bot_state wins over the env var; default on)
  if (await botsOnLeaderboard(env)) {
    try {
      await syncBots(env);
      const bs = (await env.DB.prepare("SELECT id, username, main_badge, base_earnings, daily_rate, started_at FROM bots").all()).results;
      for (const b of bs) list.push({ id: "bot:" + b.id, username: b.username, earnings: botEarnings(b, t), capped: false, botBadge: b.main_badge });
    } catch { /* bots table missing */ }
  }
  list.sort((a, b) => b.earnings - a.earnings || a.username.localeCompare(b.username));
  const ranked = list.filter((e) => e.earnings > 0); // nothing earned yet = not ranked
  ranked.forEach((e, i) => { e.rank = i + 1; });
  return ranked;
}
async function leaderboard(request, env) {
  if (request.method !== "GET") return err("The leaderboard is automatic now — it's computed from registered players' saved progress.", 405, {});
  const url = new URL(request.url);
  const top = Math.min(100, Math.max(1, parseInt(url.searchParams.get("top") || "25", 10) || 25));
  const list = await lbStandings(env);
  const user = await currentUser(request, env);
  const mine = user ? list.find((e) => e.id === user.id) : null;
  const mains = new Map();
  if (list.length) {
    const ps = (await env.DB.prepare("SELECT p.user_id, p.main_badge FROM profiles p WHERE p.main_badge IS NOT NULL AND EXISTS (SELECT 1 FROM badges b WHERE b.user_id = p.user_id AND b.set_id = p.main_badge)").all()).results;
    for (const r of ps) mains.set(r.user_id, r.main_badge);
  }
  const pub = (e) => ({ rank: e.rank, username: e.username, earnings: e.earnings, badge: e.botBadge || mains.get(e.id) || null });
  return json({ ok: true, configured: true, total: list.length, entries: list.slice(0, top).map(pub),
    signedIn: !!user, testAccount: !!(user && isTestUnlimited(user.username)),
    me: mine ? { ...pub(mine), capped: mine.capped } : null });
}


/* ---------- set-completion badges + bonus spins ---------- */
const SET_IDS = new Set(SETS_DATA.map((s) => s.id));
function advFromSave(data) {
  try {
    const snap = JSON.parse(data || "{}");
    const raw = snap && snap.keys && snap.keys["ppo-adventure-v1"];
    return (typeof raw === "string" ? JSON.parse(raw) : raw) || {};
  } catch { return {}; }
}
function levelFromXP(xp) { let lvl = 1, rem = Math.max(0, Number(xp) || 0); while (rem >= 100 + 60 * (lvl - 1)) { rem -= 100 + 60 * (lvl - 1); lvl++; } return lvl; }
async function userBadges(env, userId) {
  const rows = (await env.DB.prepare("SELECT set_id FROM badges WHERE user_id = ?1 ORDER BY earned_at ASC").bind(userId).all()).results;
  const m = await env.DB.prepare("SELECT main_badge FROM profiles WHERE user_id = ?1").bind(userId).first();
  const earned = rows.map((r) => r.set_id);
  const main = m && earned.includes(m.main_badge) ? m.main_badge : (earned[0] || null);
  return { earned, main };
}

const setCardsCache = new Map();
async function setCardIds(setId) {
  if (setCardsCache.has(setId)) return setCardsCache.get(setId);
  const set = SETS_DATA.find((s) => s.id === setId);
  const ids = new Set();
  for (const id of [setId, ...((set && set.subs) || [])]) {
    const r = await fetch("https://api.tcgdex.net/v2/en/sets/" + encodeURIComponent(id));
    if (!r.ok) throw new Error("tcgdex " + r.status);
    const d = await r.json();
    for (const c of d.cards || []) ids.add(c.id);
  }
  if (ids.size) setCardsCache.set(setId, ids);
  return ids;
}
async function verifySetComplete(setId, pulled) {
  if (!Array.isArray(pulled)) return "Badge claim needs your pulled cards for that set.";
  let all;
  try { all = await setCardIds(setId); } catch { return "Couldn't verify that set right now — try again later."; }
  if (!all.size) return "Couldn't verify that set right now — try again later.";
  const have = new Set(pulled.filter((x) => typeof x === "string"));
  for (const id of all) if (!have.has(id)) return "That set isn't complete yet.";
  return true;
}
async function badgeClaim(request, env, user) {
  if (!user) return err("Sign in to save badges.", 401);
  const body = await readJSON(request);
  const setId = body && typeof body.setId === "string" ? body.setId : "";
  if (!SET_IDS.has(setId)) return err("Unknown set.");
  const already = await env.DB.prepare("SELECT 1 FROM badges WHERE user_id = ?1 AND set_id = ?2").bind(user.id, setId).first();
  if (!already) {
    const check = await verifySetComplete(setId, body.pulled);
    if (check !== true) return err(check, 422);
  }
  if (await limited(env, "badge:" + user.id, 60, 3600)) return err("Too many requests.", 429);
  const mode = body.mode === "adventure" ? "adventure" : "free";
  const had = await env.DB.prepare("SELECT 1 FROM badges WHERE user_id = ?1 AND set_id = ?2").bind(user.id, setId).first();
  await env.DB.prepare("INSERT OR IGNORE INTO badges (user_id, set_id, mode, earned_at) VALUES (?1, ?2, ?3, ?4)").bind(user.id, setId, mode, now()).run();
  // default main badge: the first one earned
  const first = await env.DB.prepare("SELECT set_id FROM badges WHERE user_id = ?1 ORDER BY earned_at ASC LIMIT 1").bind(user.id).first();
  if (first) await env.DB.prepare("INSERT OR IGNORE INTO profiles (user_id, main_badge) VALUES (?1, ?2)").bind(user.id, first.set_id).run();
  let announced = false;
  // badge unlocks are announced only for Adventure set completions, once per badge
  if (!had && mode === "adventure") {
    const set = SETS_DATA.find((s) => s.id === setId);
    await insertChat(env, "badge", user, user.username + " completed " + set.name + " and earned its badge! 🏅", { setId, set: set.name });
    announced = true;
  }
  return json({ ok: true, announced, ...(await userBadges(env, user.id)) });
}
async function badgeMain(request, env, user) {
  if (!user) return err("Sign in to choose a badge.", 401);
  const body = await readJSON(request);
  const setId = body && typeof body.setId === "string" ? body.setId : "";
  const owns = await env.DB.prepare("SELECT 1 FROM badges WHERE user_id = ?1 AND set_id = ?2").bind(user.id, setId).first();
  if (!owns) return err("You haven't earned that badge.");
  await env.DB.prepare("INSERT INTO profiles (user_id, main_badge) VALUES (?1, ?2) ON CONFLICT(user_id) DO UPDATE SET main_badge = ?2").bind(user.id, setId).run();
  return json({ ok: true, ...(await userBadges(env, user.id)) });
}
async function badgesGet(env, user) {
  if (!user) return json({ earned: [], main: null });
  return json(await userBadges(env, user.id));
}
/* Bonus spins can't exceed what the account could have earned: one per 5 levels + one per badge. */
async function clampBonusSpins(env, userId, data) {
  try {
    const snap = JSON.parse(data);
    const keys = snap && snap.keys;
    if (!keys || typeof keys["ppo-adventure-v1"] !== "string") return data;
    const adv = JSON.parse(keys["ppo-adventure-v1"]);
    if (!adv || typeof adv !== "object" || adv.bonusSpins == null) return data;
    const lvl = levelFromXP(adv.game && adv.game.xp);
    const n = await env.DB.prepare("SELECT COUNT(*) AS c FROM badges WHERE user_id = ?1").bind(userId).first();
    const cal = await env.DB.prepare("SELECT spins_granted FROM login_calendar WHERE user_id = ?1").bind(userId).first().catch(() => null);
    const max = Math.floor(lvl / 5) + (n ? n.c : 0) + (cal ? cal.spins_granted || 0 : 0);
    const cur = Math.max(0, Math.floor(Number(adv.bonusSpins) || 0));
    if (cur <= max) return data;
    adv.bonusSpins = max;
    keys["ppo-adventure-v1"] = JSON.stringify(adv);
    return JSON.stringify(snap);
  } catch { return data; }
}


/* ---------- 7-day daily login calendar (registered players) ----------
   One claim per US Eastern day. Missing a day resets to Day 1; Day 7 rolls back to Day 1.
   Rewards are applied to the account's cloud save here, so the client can't pick them. */
const LOGIN_REWARDS = [
  { day: 1, label: "Free wheel spin", spins: 1 },
  { day: 2, label: "$100 + free grading", cash: 100, voucher: 1 },
  { day: 3, label: "Free wheel spin", spins: 1 },
  { day: 4, label: "$200", cash: 200 },
  { day: 5, label: "Lucky Charm", charm: 1 },
  { day: 6, label: "2 free wheel spins", spins: 2 },
  { day: 7, label: "Free Base Set pack + $300", cash: 300, pack: 1 },
];
function easternDay(ms = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
function dayGap(a, b) { return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000); }
async function calendarToday(request, env, body) {
  const url = new URL(request.url);
  const t = (body && body.testDate) || url.searchParams.get("testDate");
  if (t && env.CALENDAR_TEST === "1" && /^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  return easternDay();
}
async function calendarRow(env, userId) {
  return env.DB.prepare("SELECT last_day, next_day, spins_granted FROM login_calendar WHERE user_id = ?1").bind(userId).first();
}
function calendarState(row, today) {
  const last = row ? row.last_day : null, next = row ? row.next_day : 1;
  if (last === today) return { last, next, claimed: true, day: ((next + 5) % 7) + 1, reset: false };
  const gap = last ? dayGap(last, today) : null;
  if (gap != null && gap < 0) return { last, next, claimed: true, day: ((next + 5) % 7) + 1, reset: false };
  const day = gap === 1 ? next : 1;
  return { last, next, claimed: false, day, reset: gap != null && gap > 1 && next !== 1 };
}
async function calendarGet(request, env, user) {
  if (!user) return err("Sign in to use the cloud calendar.", 401);
  const today = await calendarToday(request, env, null);
  const st = calendarState(await calendarRow(env, user.id), today);
  return json({ ok: true, today, state: { last: st.last, next: st.next }, claimed: st.claimed, day: st.day, reset: st.reset });
}
async function calendarClaim(request, env, user) {
  if (!user) return err("Sign in to claim on your account.", 401);
  const body = (await readJSON(request)) || {};
  const today = await calendarToday(request, env, body);
  const row = await calendarRow(env, user.id);
  const st = calendarState(row, today);
  if (st.claimed) {
    return json({ ok: false, error: "Today's reward is already claimed. Come back tomorrow!", state: { last: st.last, next: st.next } }, 409);
  }
  const reward = LOGIN_REWARDS[st.day - 1];
  const nextDay = (st.day % 7) + 1;
  // the primary key + conditional update makes a second claim on the same day fail
  const res = await env.DB.prepare(
    "INSERT INTO login_calendar (user_id, last_day, next_day, spins_granted, claims) VALUES (?1, ?2, ?3, ?4, 1) " +
    "ON CONFLICT(user_id) DO UPDATE SET last_day = ?2, next_day = ?3, spins_granted = spins_granted + ?4, claims = claims + 1 " +
    "WHERE login_calendar.last_day IS NULL OR login_calendar.last_day < ?2"
  ).bind(user.id, today, nextDay, reward.spins || 0).run();
  if (!res.meta || !res.meta.changes) {
    const s2 = calendarState(await calendarRow(env, user.id), today);
    return json({ ok: false, error: "Today's reward is already claimed. Come back tomorrow!", state: { last: s2.last, next: s2.next } }, 409);
  }
  // Apply the reward on top of the NEWEST cloud save with a conditional
  // write, retrying if a save lands in between. The old read-modify-write
  // overwrote whatever the player had just done (e.g. a bulk sale) with
  // the stale copy the claim had read.
  let adv = {}, version = 0, landed = false, landedData = null;
  for (let attempt = 0; attempt < 4 && !landed; attempt++) {
    const s = await env.DB.prepare("SELECT data, version FROM saves WHERE user_id = ?1").bind(user.id).first();
    let snap = { v: 1, keys: {} };
    try { if (s && s.data) snap = JSON.parse(s.data); } catch { snap = { v: 1, keys: {} }; }
    if (!snap.keys || typeof snap.keys !== "object") snap.keys = {};
    adv = {};
    try { const raw = snap.keys["ppo-adventure-v1"]; adv = typeof raw === "string" ? JSON.parse(raw) : (raw || {}); } catch { adv = {}; }
    if (!adv || typeof adv !== "object") adv = {};
    if (reward.cash) adv.balance = Math.round(((Number(adv.balance) || 0) + reward.cash) * 100) / 100;
    if (reward.spins) adv.bonusSpins = Math.max(0, Math.floor(Number(adv.bonusSpins) || 0)) + reward.spins;
    if (reward.charm) { adv.game = adv.game && typeof adv.game === "object" ? adv.game : {}; adv.game.charms = Math.min(5, Math.max(0, Math.floor(Number(adv.game.charms) || 0)) + reward.charm); }
    if (reward.pack) adv.freeBasePacks = Math.max(0, Math.floor(Number(adv.freeBasePacks) || 0)) + reward.pack;
    if (reward.voucher) adv.gradeVouchers = Math.max(0, Math.floor(Number(adv.gradeVouchers) || 0)) + reward.voucher;
    snap.keys["ppo-adventure-v1"] = JSON.stringify(adv);
    version = (s ? s.version : 0) + 1;
    if (s) {
      const w = await env.DB.prepare("UPDATE saves SET data = ?2, version = ?3, updated_at = ?4 WHERE user_id = ?1 AND version = ?5")
        .bind(user.id, JSON.stringify(snap), version, now(), s.version).run();
      landed = !!(w.meta && w.meta.changes); if (landed) landedData = JSON.stringify(snap);
    } else {
      try {
        await env.DB.prepare("INSERT INTO saves (user_id, data, version, updated_at) VALUES (?1, ?2, ?3, ?4)")
          .bind(user.id, JSON.stringify(snap), version, now()).run();
        landed = true; landedData = JSON.stringify(snap);
      } catch { landed = false; }
    }
  }
  if (!landed) return json({ ok: false, error: "Sync conflict — try claiming again in a moment.", state: { last: today, next: nextDay } }, 409);
  if (landedData) await recordSnapshot(env, user.id, version, landedData);
  return json({ ok: true, day: st.day, reward, reset: st.reset, state: { last: today, next: nextDay }, adventure: adv, version });
}

/* Delete the account and everything tied to it. Password re-entry required.
   Combined with the client clearing its local save, delete + re-register
   starts genuinely fresh — no inherited progress, no calendar farming. */
async function deleteAccount(request, env, user) {
  if (!user) return err("Sign in first.", 401);
  const body = (await readJSON(request)) || {};
  const password = typeof body.password === "string" ? body.password : "";
  const u = await env.DB.prepare("SELECT pass_hash, salt, iters FROM users WHERE id = ?1").bind(user.id).first();
  if (!u) return err("Account not found.", 404);
  const hash = await pbkdf2(password, unb64(u.salt), u.iters);
  if (!timingSafeEqual(hash, u.pass_hash)) return err("Wrong password — account not deleted.", 401);
  if (await marketHasObligations(env, user.id))
    return err("Close your Free Market listings, wants and bids before deleting your account — escrowed cards and cash have to come home first.", 409);
  await ensureSnapshotTables(env).catch(() => {});
  await ensureBonusTables(env).catch(() => {});
  await ensurePasswordTables(env).catch(() => {});
  const stmts = [
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM saves WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM signup_bonus WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM save_snapshots WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM badges WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM profiles WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM login_calendar WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM chat WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM users WHERE id = ?1").bind(user.id),
  ];
  if (env.DB.batch) await env.DB.batch(stmts);
  else for (const st of stmts) await st.run();
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
}

/* ---------- Rip Battle: 1v1 free-pack battles over a share link ----------
   Creator picks 1/5/10 packs, same booster for both or each their own.
   Packs are drawn client-side with the free-play odds/pricing (trust model:
   values are sanity-capped and totals recomputed here, but a modified
   client could fabricate pulls — same honesty bar as the rest of the site;
   nothing of value rides on it). Fairness sealing: neither side's cards or
   total leave the server until BOTH have submitted, and system good-hit /
   winner announcements post only then, so nobody learns the score to beat.
   Player identity = a per-battle token (sha256 at rest, like sessions). */
let battleTablesReady = null;
function ensureBattleTables(env) {
  if (!battleTablesReady) {
    battleTablesReady = (async () => {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS battles (
        id TEXT PRIMARY KEY, pack_count INTEGER NOT NULL, mode TEXT NOT NULL, set_id TEXT,
        creator_name TEXT NOT NULL, creator_set_id TEXT NOT NULL, creator_token_hash TEXT NOT NULL,
        creator_result TEXT, creator_total REAL, creator_done_at INTEGER,
        opponent_name TEXT, opponent_set_id TEXT, opponent_token_hash TEXT,
        opponent_result TEXT, opponent_total REAL, opponent_done_at INTEGER,
        status TEXT NOT NULL, announced INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, finished_at INTEGER)`).run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS battle_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, battle_id TEXT NOT NULL, kind TEXT NOT NULL,
        sender TEXT, text TEXT NOT NULL, meta TEXT, created_at INTEGER NOT NULL)`).run();
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS battle_messages_battle ON battle_messages(battle_id, id)").run();
    })().catch((e) => { battleTablesReady = null; throw e; });
  }
  return battleTablesReady;
}
/* Live progress (cards revealed so far) so the other player sees good hits as they happen. */
let battleProgressReady = null;
function ensureBattleProgress(env) {
  if (!battleProgressReady) {
    battleProgressReady = (async () => {
      for (const [col, type] of [["creator_progress", "TEXT"], ["opponent_progress", "TEXT"],
          ["opponent_is_bot", "INTEGER NOT NULL DEFAULT 0"], ["bot_key", "TEXT"]]) {
        try { await env.DB.prepare("ALTER TABLE battles ADD COLUMN " + col + " " + type).run(); } catch { /* already there */ }
      }
    })().catch((e) => { battleProgressReady = null; throw e; });
  }
  return battleProgressReady;
}
const battleSetOk = (setId) => {
  const s = SETS_DATA.find((x) => x.id === setId);
  return s && s.serie !== "tcgp" ? s : null; // Pocket is digital-only, never in pack pools
};
const battleSetName = (setId) => { const s = SETS_DATA.find((x) => x.id === setId); return s ? s.name : setId; };
function battleNameError(raw) {
  const bad = validBattleName(raw);
  if (bad) return bad;
  if (!usernameIsClean(cleanBattleName(raw))) return "That name isn't allowed — please choose another.";
  return null;
}
async function battleRow(env, id) {
  if (!/^[a-f0-9]{18}$/.test(String(id || ""))) return null;
  let row = await env.DB.prepare("SELECT * FROM battles WHERE id = ?1").bind(id).first();
  if (row && !["finished", "cancelled", "expired"].includes(row.status) && now() > row.expires_at) {
    await env.DB.prepare("UPDATE battles SET status = 'expired' WHERE id = ?1 AND status NOT IN ('finished','cancelled','expired')").bind(id).run();
    row = { ...row, status: "expired" };
  }
  return row || null;
}
async function battleRole(request, row) {
  const tok = request.headers.get("X-Battle-Token") || "";
  if (!/^[a-f0-9]{64}$/.test(tok)) return null;
  const hash = await sha256(tok);
  if (timingSafeEqual(hash, row.creator_token_hash)) return "creator";
  if (row.opponent_token_hash && timingSafeEqual(hash, row.opponent_token_hash)) return "opponent";
  return null;
}
async function battleSystem(env, battleId, text, meta) {
  await env.DB.prepare("INSERT INTO battle_messages (battle_id, kind, sender, text, meta, created_at) VALUES (?1, 'system', NULL, ?2, ?3, ?4)")
    .bind(battleId, text, meta ? JSON.stringify(meta) : null, now()).run();
}
function battlePublic(row, role) {
  const finished = row.status === "finished";
  const side = (who) => {
    const name = row[who + "_name"];
    if (!name) return null;
    const done = !!row[who + "_done_at"];
    const mine = role === who;
    const isBot = who === "opponent" && !!row.opponent_is_bot;
    const bot = isBot ? battleBotByKey(row.bot_key) : null;
    const botPacks = isBot && row.opponent_result ? JSON.parse(row.opponent_result) : null;
    const botLive = isBot && row.opponent_progress ? JSON.parse(row.opponent_progress) : null;
    return {
      name, setId: row[who + "_set_id"], setName: battleSetName(row[who + "_set_id"]),
      state: done ? "done" : "opening",
      ...(isBot ? { isBot: true, botKey: row.bot_key, persona: bot ? bot.persona : "bot",
        // card counts only — values/packs stay sealed until the reveal finishes
        totalCards: botPacks ? botPacks.reduce((a, p) => a + (p.cards || []).length, 0) : 0,
        revealed: botLive ? botLive.revealed || 0 : 0 } : {}),
      // totals stay sealed until both submitted (nobody learns the score to beat);
      // the cards themselves are shared live as each player reveals them
      total: finished || mine ? row[who + "_total"] : null,
      packs: (finished || mine) && row[who + "_result"] ? JSON.parse(row[who + "_result"]) : null,
      live: !mine && !finished && row[who + "_progress"] ? JSON.parse(row[who + "_progress"]) : null,
    };
  };
  return {
    id: row.id, packCount: row.pack_count, mode: row.mode,
    setId: row.set_id, setName: row.set_id ? battleSetName(row.set_id) : null,
    status: row.status, you: role, vsBot: !!row.opponent_is_bot,
    createdAt: row.created_at, expiresAt: row.expires_at,
    finishedAt: row.finished_at,
    creator: side("creator"), opponent: side("opponent"),
    winner: finished ? battleWinner(row.creator_total, row.opponent_total) : null,
  };
}
async function battleCreate(request, env) {
  const body = await readJSON(request);
  if (!body) return err("Invalid request.");
  const nameErr = battleNameError(body.name);
  if (nameErr) return err(nameErr);
  const packCount = Number(body.packCount);
  if (!BATTLE_PACK_COUNTS.includes(packCount)) return err("Pick 1, 2 or 3 packs.");
  const mode = BATTLE_MODES.includes(body.mode) ? body.mode : null;
  if (!mode) return err("Pick same booster or pick your own.");
  const set = battleSetOk(cleanText(body.setId, 40));
  if (!set) return err("Pick a booster.");
  if (await limited(env, "battle-create:" + await sha256(ipOf(request)), 20, 3600))
    return err("Too many battles from this network — try again later.", 429);
  const id = randomToken(9), token = randomToken(), t = now();
  const name = cleanBattleName(body.name);
  await env.DB.prepare(`INSERT INTO battles (id, pack_count, mode, set_id, creator_name, creator_set_id,
      creator_token_hash, status, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'waiting', ?8, ?9)`)
    .bind(id, packCount, mode, mode === "same" ? set.id : null, name, set.id, await sha256(token), t, t + BATTLE_TTL_MS).run();
  await battleSystem(env, id, `${name} created a ${packCount}-pack battle — ` +
    (mode === "same" ? `both rip ${set.name}.` : `${name} is ripping ${set.name}; challenger picks their own booster.`) +
    " Highest total value wins. Boosters are free.");
  const row = await battleRow(env, id);
  return json({ ok: true, token, role: "creator", battle: battlePublic(row, "creator") });
}

/* POST /api/battles/random {name, packCount, mode, setId, botSetId, botPacks, excludeBotKey?}
   Vs Random: instant match against a random market-bot persona. The bot's
   packs are drawn client-side with the same free-play odds as the player's
   (existing battle trust model — values sanity-capped, total recomputed
   here), then sealed server-side at creation: the player never receives the
   bot's cards/total until the paced reveal (battleBotProgress) completes.
   Persona is picked here so rematches can exclude the previous bot. */
async function battleCreateRandom(request, env) {
  const body = await readJSON(request);
  if (!body) return err("Invalid request.");
  const nameErr = battleNameError(body.name);
  if (nameErr) return err(nameErr);
  const packCount = Number(body.packCount);
  if (!BATTLE_PACK_COUNTS.includes(packCount)) return err("Pick 1, 2 or 3 packs.");
  const mode = BATTLE_MODES.includes(body.mode) ? body.mode : null;
  if (!mode) return err("Pick same booster or pick your own.");
  const set = battleSetOk(cleanText(body.setId, 40));
  if (!set) return err("Pick a booster.");
  const botSet = mode === "same" ? set : battleSetOk(cleanText(body.botSetId, 40));
  if (!botSet) return err("Pick a booster.");
  const check = validateBattleResult(body.botPacks, { packCount, expectedSetId: botSet.id });
  if (check.error) return err(check.error, 422);
  if (await limited(env, "battle-random:" + await sha256(ipOf(request)), 30, 3600))
    return err("Too many battles from this network — try again later.", 429);
  const bot = pickBattleBot(Math.random, cleanText(body.excludeBotKey, 40) || null);
  const id = randomToken(9), token = randomToken(), t = now();
  const name = cleanBattleName(body.name);
  const botName = "\u{1F916} " + bot.name;
  await env.DB.prepare(`INSERT INTO battles (id, pack_count, mode, set_id, creator_name, creator_set_id,
      creator_token_hash, opponent_name, opponent_set_id, opponent_token_hash,
      opponent_result, opponent_total, opponent_is_bot, bot_key,
      status, created_at, expires_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, 'active', ?14, ?15)`)
    .bind(id, packCount, mode, mode === "same" ? set.id : null, name, set.id, await sha256(token),
      botName, botSet.id, await sha256(randomToken()), JSON.stringify(check.packs), check.total,
      bot.key, t, t + BATTLE_TTL_MS).run();
  await battleSystem(env, id, `\u{1F3B2} ${name} matched ${botName} (${bot.persona}) — ` +
    `${packCount} pack${packCount === 1 ? "" : "s"} each, ` +
    (mode === "same" ? `both rip ${set.name}.` : `${name} rips ${set.name}, ${bot.name} rips ${botSet.name}.`) +
    " Highest total value wins. Boosters are free.");
  await env.DB.prepare("INSERT INTO battle_messages (battle_id, kind, sender, text, meta, created_at) VALUES (?1, 'chat', ?2, ?3, NULL, ?4)")
    .bind(id, botName, battleBotQuip(bot, "start", t), t).run();
  const row = await battleRow(env, id);
  return json({ ok: true, token, role: "creator", battle: battlePublic(row, "creator") });
}
/* POST /api/battles/:id/bot-progress {revealed}
   Paced bot reveal: the creator's client ticks this after finishing their own
   packs; the server slices the bot's sealed packs to the revealed count,
   stores it as live progress (pad renders it like a human's live reveals),
   announces $20+ hits + a persona quip, and when the last card flips, marks
   the bot done and finishes the battle if the player is in. Monotonic —
   stale ticks are ignored, so reloads resume instead of rerolling. */
async function battleBotProgress(request, env, id) {
  const body = await readJSON(request);
  if (!body) return err("Invalid progress.", 413);
  const row = await battleRow(env, id);
  if (!row) return err("Battle not found.", 404);
  if (!row.opponent_is_bot) return err("This battle has no bot opponent.", 422);
  const role = await battleRole(request, row);
  if (role !== "creator") return err("Only the player can reveal the bot's packs.", 403);
  if (["cancelled", "expired"].includes(row.status)) return err("This battle is over.", 410);
  if (row.status === "finished") return json({ ok: true, battle: battlePublic(row, role) });
  const packs = JSON.parse(row.opponent_result || "[]");
  const prev = row.opponent_progress ? JSON.parse(row.opponent_progress) : null;
  const prevRevealed = prev ? prev.revealed || 0 : 0;
  const slice = battleBotReveal(packs, body.revealed);
  if (slice.revealed < prevRevealed) return json({ ok: true, stale: true, battle: battlePublic(row, role) });
  if (slice.revealed > prevRevealed) {
    await env.DB.prepare("UPDATE battles SET opponent_progress = ?2 WHERE id = ?1")
      .bind(id, JSON.stringify({ revealed: slice.revealed, packs: slice.packs })).run();
    // announce newly revealed good hits, once each, with a persona quip
    const flat = [];
    packs.forEach((p, i) => (p.cards || []).forEach((c) => flat.push({ ...c, pack: i + 1 })));
    const bot = battleBotByKey(row.bot_key);
    let posted = 0;
    for (let seq = prevRevealed; seq < slice.revealed && posted < 6; seq++) {
      const c = flat[seq];
      if (!c || !(Number(c.value) >= BATTLE_HIT_MIN)) continue;
      posted++;
      await battleSystem(env, id, "\u{1F525} " + row.opponent_name + " just pulled " + c.name +
        (c.rarity ? " (" + c.rarity + ")" : "") + " \u2014 $" + Number(c.value).toFixed(2) + " in pack " + c.pack + "!",
        { card: c.name, rarity: c.rarity, value: c.value, image: c.image, pack: c.pack, player: row.opponent_name, live: true });
      if (bot) await env.DB.prepare("INSERT INTO battle_messages (battle_id, kind, sender, text, meta, created_at) VALUES (?1, 'chat', ?2, ?3, NULL, ?4)")
        .bind(id, row.opponent_name, battleBotQuip(bot, "hit", seq), now()).run();
    }
  }
  let fresh = await battleRow(env, id);
  if (slice.done && !fresh.opponent_done_at) {
    await env.DB.prepare("UPDATE battles SET opponent_done_at = ?2 WHERE id = ?1 AND opponent_done_at IS NULL")
      .bind(id, now()).run();
    fresh = await battleRow(env, id);
    if (fresh.creator_done_at && fresh.status !== "finished") {
      await env.DB.prepare("UPDATE battles SET status = 'finished', finished_at = ?2 WHERE id = ?1 AND status != 'finished'")
        .bind(id, now()).run();
      fresh = await battleRow(env, id);
      await battleFinishAnnounce(env, fresh);
      const bot = battleBotByKey(fresh.bot_key);
      const w = battleWinner(fresh.creator_total, fresh.opponent_total);
      if (bot && w !== "draw") await env.DB.prepare("INSERT INTO battle_messages (battle_id, kind, sender, text, meta, created_at) VALUES (?1, 'chat', ?2, ?3, NULL, ?4)")
        .bind(id, fresh.opponent_name, battleBotQuip(bot, w === "opponent" ? "win" : "lose", fresh.finished_at || now()), now()).run();
      fresh = await battleRow(env, id);
    }
  }
  return json({ ok: true, battle: battlePublic(fresh, role) });
}
async function battleGet(request, env, id) {
  const row = await battleRow(env, id);
  if (!row) return err("Battle not found — the link may be wrong.", 404);
  return json({ ok: true, battle: battlePublic(row, await battleRole(request, row)) });
}
async function battleJoin(request, env, id) {
  const body = await readJSON(request);
  if (!body) return err("Invalid request.");
  const row = await battleRow(env, id);
  if (!row) return err("Battle not found — the link may be wrong.", 404);
  if (row.status === "cancelled") return err("This battle was cancelled.", 410);
  if (row.status === "expired") return err("This battle expired (7 days). Ask for a fresh link.", 410);
  if (row.opponent_name) return err("This battle already has two players.", 409);
  const nameErr = battleNameError(body.name);
  if (nameErr) return err(nameErr);
  const setId = row.mode === "same" ? row.set_id : cleanText(body.setId, 40);
  const set = battleSetOk(setId);
  if (!set) return err("Pick your booster.");
  if (await limited(env, "battle-join:" + await sha256(ipOf(request)), 30, 3600))
    return err("Too many join attempts — try again later.", 429);
  const token = randomToken(), name = cleanBattleName(body.name);
  const res = await env.DB.prepare(`UPDATE battles SET opponent_name = ?2, opponent_set_id = ?3,
      opponent_token_hash = ?4, status = 'active' WHERE id = ?1 AND opponent_name IS NULL AND status = 'waiting'`)
    .bind(id, name, set.id, await sha256(token)).run();
  if (!res.meta || !res.meta.changes) return err("This battle already has two players.", 409);
  await battleSystem(env, id, `${name} joined, ripping ${set.name}. Good luck — highest total wins!`);
  return json({ ok: true, token, role: "opponent", battle: battlePublic(await battleRow(env, id), "opponent") });
}
async function battleFinishAnnounce(env, row) {
  // conditional claim so a race can't double-post hits/winner
  const claim = await env.DB.prepare("UPDATE battles SET announced = 1 WHERE id = ?1 AND announced = 0").bind(row.id).run();
  if (!claim.meta || !claim.meta.changes) return;
  for (const who of ["creator", "opponent"]) {
    const packs = JSON.parse(row[who + "_result"] || "[]");
    for (const hit of battleHitAnnouncements(packs)) {
      if (row[who + "_progress"] && Number(hit.value) >= BATTLE_HIT_MIN) continue; // already announced live as it was revealed
      await battleSystem(env, row.id,
        `🔥 ${row[who + "_name"]} pulled ${hit.name}${hit.rarity ? ` (${hit.rarity})` : ""} — $${Number(hit.value).toFixed(2)} in pack ${hit.pack}!`,
        { card: hit.name, rarity: hit.rarity, value: hit.value, image: hit.image, pack: hit.pack, player: row[who + "_name"] });
    }
  }
  const w = battleWinner(row.creator_total, row.opponent_total);
  const money2 = (n) => "$" + Number(n || 0).toFixed(2);
  await battleSystem(env, row.id, w === "draw"
    ? `🤝 Dead heat — ${row.creator_name} ${money2(row.creator_total)} vs ${row.opponent_name} ${money2(row.opponent_total)}. It's a draw!`
    : `🏆 ${row[w + "_name"]} wins ${money2(row.creator_total)} to ${money2(row.opponent_total)}!`,
    { winner: w, creatorTotal: row.creator_total, opponentTotal: row.opponent_total });
}
/* POST /api/battles/:id/progress {revealed, packs:[{setId, cards:[...]}]}
   Stores the cards this player has revealed so far (validated like a result, but may be partial)
   and announces good hits ($20+) to the battle chat as they are revealed. Never touches totals. */
async function battleProgress(request, env, id) {
  const body = await readJSON(request);
  if (!body) return err("Invalid progress.", 413);
  const row = await battleRow(env, id);
  if (!row) return err("Battle not found.", 404);
  const role = await battleRole(request, row);
  if (!role) return err("Only the two players can report progress.", 403);
  if (["cancelled", "expired"].includes(row.status)) return err("This battle is over.", 410);
  if (row[role + "_done_at"]) return json({ ok: true, ignored: true });
  const packs = Array.isArray(body.packs) ? body.packs : null;
  if (!packs || packs.length > row.pack_count) return err("Bad progress.", 422);
  const revealed = Math.max(0, Math.min(500, Math.floor(Number(body.revealed) || 0)));
  // validate the revealed cards with the same rules as a result; empty columns (nothing revealed yet) are allowed
  const idx = packs.map((p, i) => i).filter((i) => packs[i] && Array.isArray(packs[i].cards) && packs[i].cards.length);
  const clean = packs.map((p) => ({ setId: String((p && p.setId) || ""), cards: [] }));
  if (idx.length) {
    const sub = validateBattleResult(idx.map((i) => packs[i]), { packCount: row.pack_count, expectedSetId: row[role + "_set_id"] });
    let res = sub;
    if (sub.error) {
      // a battle is 1, 2 or 3 packs (legacy 5/10 still finish), so validating a subset can fail the count check: pad with copies instead
      const padded = idx.map((i) => packs[i]);
      while (padded.length < row.pack_count) padded.push(packs[idx[0]]);
      res = validateBattleResult(padded, { packCount: row.pack_count, expectedSetId: row[role + "_set_id"] });
      if (res.error) return err(res.error, 422);
    }
    idx.forEach((i, k) => { clean[i] = { setId: res.packs[k].setId, cards: res.packs[k].cards }; });
  }
  const prev = row[role + "_progress"] ? JSON.parse(row[role + "_progress"]) : null;
  if (prev && prev.revealed > revealed) return json({ ok: true, stale: true });
  await env.DB.prepare("UPDATE battles SET " + role + "_progress = ?2 WHERE id = ?1")
    .bind(id, JSON.stringify({ revealed, packs: clean })).run();
  // good hits: announce each newly revealed card worth $20+, once
  const seen = new Set();
  if (prev) (prev.packs || []).forEach((p, i) => (p.cards || []).forEach((c, j) => seen.add(i + ":" + j)));
  let posted = 0;
  for (let i = 0; i < clean.length && posted < 6; i++) {
    const cards = clean[i].cards || [];
    for (let j = 0; j < cards.length && posted < 6; j++) {
      const c = cards[j];
      if (seen.has(i + ":" + j) || !(Number(c.value) >= BATTLE_HIT_MIN)) continue;
      posted++;
      await battleSystem(env, id, "\u{1F525} " + row[role + "_name"] + " just pulled " + c.name + (c.rarity ? " (" + c.rarity + ")" : "") + " \u2014 $" + Number(c.value).toFixed(2) + " in pack " + (i + 1) + "!",
        { card: c.name, rarity: c.rarity, value: c.value, image: c.image, pack: i + 1, player: row[role + "_name"], live: true });
    }
  }
  return json({ ok: true });
}
async function battleResult(request, env, id) {
  const body = await readJSON(request);
  if (!body) return err("Invalid or oversized result.", 413);
  const row = await battleRow(env, id);
  if (!row) return err("Battle not found.", 404);
  const role = await battleRole(request, row);
  if (!role) return err("Only the two players can submit a result.", 403);
  if (row.status === "cancelled") return err("This battle was cancelled.", 410);
  if (row.status === "expired") return err("This battle expired (7 days).", 410);
  if (row[role + "_done_at"]) return err("Your result is already locked in.", 409);
  const check = validateBattleResult(body.packs, { packCount: row.pack_count, expectedSetId: row[role + "_set_id"] });
  if (check.error) return err(check.error, 422);
  const t = now();
  const res = await env.DB.prepare(
    `UPDATE battles SET ${role}_result = ?2, ${role}_total = ?3, ${role}_done_at = ?4
     WHERE id = ?1 AND ${role}_done_at IS NULL AND status IN ('waiting','active')`)
    .bind(id, JSON.stringify(check.packs), check.total, t).run();
  if (!res.meta || !res.meta.changes) return err("Your result is already locked in.", 409);
  const otherDone = !!row[(role === "creator" ? "opponent" : "creator") + "_done_at"];
  await battleSystem(env, id, `${row[role + "_name"]} finished opening. ` +
    (otherDone ? "Both are in — revealing…" : "Waiting on the other side — totals stay sealed until both are done."));
  let fresh = await battleRow(env, id);
  if (fresh.creator_done_at && fresh.opponent_done_at && fresh.status !== "finished") {
    await env.DB.prepare("UPDATE battles SET status = 'finished', finished_at = ?2 WHERE id = ?1 AND status != 'finished'")
      .bind(id, now()).run();
    fresh = await battleRow(env, id);
    await battleFinishAnnounce(env, fresh);
    fresh = await battleRow(env, id);
  }
  return json({ ok: true, battle: battlePublic(fresh, role) });
}
async function battleCancel(request, env, id) {
  const row = await battleRow(env, id);
  if (!row) return err("Battle not found.", 404);
  const role = await battleRole(request, row);
  if (role !== "creator") return err("Only the creator can cancel.", 403);
  if (row.opponent_name && !row.opponent_is_bot) return err("Your opponent already joined — this battle is on.", 409);
  if (row.status === "finished") return err("This battle is already decided.", 409);
  if (!row.opponent_is_bot && row.status !== "waiting") return err("This battle can't be cancelled now.", 409);
  await env.DB.prepare("UPDATE battles SET status = 'cancelled' WHERE id = ?1 AND status IN ('waiting','active')").bind(id).run();
  await battleSystem(env, id, `${row.creator_name} cancelled the battle.`);
  return json({ ok: true, battle: battlePublic(await battleRow(env, id), role) });
}
async function battleMessages(request, env, id) {
  const row = await battleRow(env, id);
  if (!row) return err("Battle not found.", 404);
  const role = await battleRole(request, row);
  if (!role && row.status !== "finished")
    return err("Battle chat is private until the battle finishes.", 403);
  const url = new URL(request.url);
  const after = Math.max(0, parseInt(url.searchParams.get("after") || "0", 10) || 0);
  const list = after
    ? (await env.DB.prepare("SELECT id, kind, sender, text, meta, created_at FROM battle_messages WHERE battle_id = ?1 AND id > ?2 ORDER BY id ASC LIMIT 80").bind(id, after).all()).results
    : (await env.DB.prepare("SELECT id, kind, sender, text, meta, created_at FROM battle_messages WHERE battle_id = ?1 ORDER BY id DESC LIMIT 60").bind(id).all()).results.reverse();
  return json({ ok: true, messages: list.map((r) => ({
    id: r.id, kind: r.kind, sender: r.sender, text: r.text,
    meta: r.meta ? JSON.parse(r.meta) : null, at: r.created_at,
  })), status: row.status });
}
async function battleMessagePost(request, env, id) {
  const body = await readJSON(request);
  if (!body) return err("Invalid request.");
  const row = await battleRow(env, id);
  if (!row) return err("Battle not found.", 404);
  const role = await battleRole(request, row);
  if (!role) return err("Only the two players can chat here.", 403);
  const raw = cleanText(body.text, 1000);
  if (!raw) return err("Say something first.");
  if (raw.length > CHAT_MAX) return err("Messages are limited to " + CHAT_MAX + " characters.");
  if (containsLink(raw)) return err(LINK_MESSAGE, 400);
  const who = id + ":" + role;
  if (await limited(env, "battle-chat-gap:" + who, 1, 2) || await limited(env, "battle-chat-min:" + who, 15, 60))
    return err("Slow down a little — you're sending messages too fast.", 429);
  const { text, flagged } = maskProfanity(raw);
  const r = await env.DB.prepare("INSERT INTO battle_messages (battle_id, kind, sender, text, meta, created_at) VALUES (?1, 'chat', ?2, ?3, NULL, ?4) RETURNING id")
    .bind(id, row[role + "_name"], text, now()).first();
  if (row.opponent_is_bot && role === "creator") {
    const prior = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM battle_messages WHERE battle_id = ?1 AND kind = 'chat' AND sender = ?2")
      .bind(id, row.creator_name).first();
    if (prior && prior.n <= 1) {
      const bot = battleBotByKey(row.bot_key);
      const reply = bot ? battleBotQuip(bot, "start", now() + 1) : "";
      if (reply) await env.DB.prepare("INSERT INTO battle_messages (battle_id, kind, sender, text, meta, created_at) VALUES (?1, 'chat', ?2, ?3, NULL, ?4)")
        .bind(id, row.opponent_name, reply, now()).run();
    }
  }
  return json({ ok: true, id: r ? r.id : null, text, filtered: flagged });
}

const analyticsDeps = { json, err, now, limited, sha256, ipOf, readJSON, currentUser };
const passwordDeps = { json, err, now, limited, sha256, ipOf, readJSON, cleanText, currentUser,
  cookie, pbkdf2, b64, unb64, timingSafeEqual, randomToken, pbkdf2Iters: PBKDF2_ITERS };

/* ---------- router ---------- */
async function api(request, env) {
  const url = new URL(request.url);
  const p = url.pathname;
  const m = request.method;
  if (isCrossOriginMutation(request)) return err("Cross-site request blocked.", 403);
  if (p === "/api/health") return json({ ok: true, chat: true, accounts: true });
  if (p === "/api/analytics/event" && m === "POST") return analyticsEvent(request, env, analyticsDeps);
  if (p === "/api/analytics/summary" && m === "GET") return analyticsSummary(request, env, analyticsDeps);
  if (p === "/api/admin/snapshots" && m === "GET") return snapshotsList(request, env, analyticsDeps);
  if (p === "/api/admin/snapshots/restore" && m === "POST") return snapshotRestore(request, env, analyticsDeps);
  if (p === "/api/leaderboard") return leaderboard(request, env);
  if (p === "/api/top-slabs") return topSlabs(request, env, slabsDeps);
  if (p === "/api/mystic-rips" && m === "GET") return mysticRipsList(request, env, { json });
  if (p === "/api/calendar" && m === "GET") return calendarGet(request, env, await currentUser(request, env));
  if (p === "/api/calendar/claim" && m === "POST") return calendarClaim(request, env, await currentUser(request, env));
  if (p === "/api/password/forgot" && m === "POST") return forgotPassword(request, env, passwordDeps);
  if (p === "/api/password/reset/validate" && m === "POST") return validateResetToken(request, env, passwordDeps);
  if (p === "/api/password/reset" && m === "POST") return resetPassword(request, env, passwordDeps);
  if (p === "/api/admin/password-reset-link" && m === "POST") return adminResetLink(request, env, passwordDeps);
  if (p === "/api/register" && m === "POST") return register(request, env);
  if (p === "/api/login" && m === "POST") return login(request, env);
  if (p === "/api/logout" && m === "POST") return logout(request, env);
  if (p === "/api/chat" && m === "GET") return chatList(request, env);
  if (p.startsWith("/api/market")) return marketApi(request, env, marketDeps);
  if (p === "/api/battles" && m === "POST") { await ensureBattleTables(env); await ensureBattleProgress(env); return battleCreate(request, env); }
  if (p === "/api/battles/random" && m === "POST") { await ensureBattleTables(env); await ensureBattleProgress(env); return battleCreateRandom(request, env); }
  const bm = p.match(/^\/api\/battles\/([a-f0-9]{18})(\/(join|result|cancel|messages|progress|bot-progress))?$/);
  if (bm) {
    await ensureBattleTables(env); await ensureBattleProgress(env);
    const [, bid, , action] = bm;
    if (!action && m === "GET") return battleGet(request, env, bid);
    if (action === "join" && m === "POST") return battleJoin(request, env, bid);
    if (action === "result" && m === "POST") return battleResult(request, env, bid);
    if (action === "progress" && m === "POST") return battleProgress(request, env, bid);
    if (action === "bot-progress" && m === "POST") return battleBotProgress(request, env, bid);
    if (action === "cancel" && m === "POST") return battleCancel(request, env, bid);
    if (action === "messages" && m === "GET") return battleMessages(request, env, bid);
    if (action === "messages" && m === "POST") return battleMessagePost(request, env, bid);
    return err("Not found.", 404);
  }
  const user = await currentUser(request, env);
  if (p === "/api/chat" && m === "POST") return chatPost(request, env, user);
  if (p === "/api/hit" && m === "POST") return hitPost(request, env, user);
  if (p === "/api/mystic-rips" && m === "POST") return mysticRipPost(request, env,
    { json, err, now, limited, sha256, ipOf, readJSON, cleanText, insertChat }, user);
  if (p === "/api/grade-announce" && m === "POST") return gradeAnnounce(request, env, slabsDeps, user);
  if (p === "/api/badges" && m === "GET") return badgesGet(env, user);
  if (p === "/api/badges" && m === "POST") return badgeClaim(request, env, user);
  if (p === "/api/badges/main" && (m === "PUT" || m === "POST")) return badgeMain(request, env, user);
  if (p === "/api/account" && m === "DELETE") return deleteAccount(request, env, user);
  if (p === "/api/account/password" && m === "POST") return changePassword(request, env, passwordDeps);
  if (p === "/api/account/email" && m === "POST") return updateEmail(request, env, passwordDeps);
  if (p === "/api/me" && m === "GET") {
    if (!user) return json({ user: null });
    /* Existing accounts: one-time $500 signup bonus lands here on
       first authenticated load after launch (idempotent D1 claim). */
    const grant = await grantBonusOnLoad(env, user.id, { now, recordSnapshot });
    const s = grant.save;
    return json({ user: { ...userPayload(user.username, user.email), createdAt: user.created_at }, badges: await userBadges(env, user.id),
      bonusGranted: grant.granted, bonusApplied: grant.applied, bonusAmount: SIGNUP_BONUS,
      save: s ? { data: s.data, version: s.version, updatedAt: s.updated_at } : null });
  }
  if (p === "/api/save") {
    if (!user) return err("Sign in to save to the cloud.", 401);
    if (m === "GET") {
      const grant = await grantBonusOnLoad(env, user.id, { now, recordSnapshot });
      const s = grant.save;
      return json({ bonusGranted: grant.granted, bonusApplied: grant.applied, bonusAmount: SIGNUP_BONUS,
        save: s ? { data: s.data, version: s.version, updatedAt: s.updated_at } : null });
    }
    if (m === "PUT" || m === "POST") {
      const body = await readJSON(request);
      if (!body) return err("Invalid or oversized save.", 413);
      if (await limited(env, "save:" + user.id, 40, 600)) return err("Saving too often.", 429);
      const base = body.baseVersion == null ? null : Number(body.baseVersion);
      /* Pending bonus claim folds into this upload; marked applied
         only once the write lands (conflict = still pending). */
      const prep = await prepareUploadBonus(env, user.id, body.data, now());
      const r = await saveBlob(env, user.id, prep.data, base, !!body.force);
      if (r.error) return err(r.error, r.status);
      if (r.conflict) return json({ conflict: true, marketRollback: !!r.marketRollback, version: r.version, updatedAt: r.updatedAt }, 409);
      if (prep.granted || prep.already) await markBonusApplied(env, user.id, now());
      return json({ ok: true, version: r.version, updatedAt: r.updatedAt, bonusGranted: prep.granted, bonusAmount: SIGNUP_BONUS });
    }
  }
  return err("Not found.", 404);
}

export default {
  async scheduled(event, env, ctx) {
    try { await marketSweep(env, marketDeps); } catch (e) { console.error("market sweep", e && e.stack || e); }
    try { const r = await runBots(env); console.log("bots", JSON.stringify(r)); }
    catch (e) { console.error("bots error", e && e.stack || e); }
    try { const r = await runMarketBots(env, marketDeps); console.log("market bots", JSON.stringify(r)); }
    catch (e) { console.error("market bots error", e && e.stack || e); }
    try { await analyticsPrune(env); } catch (e) { console.error("analytics prune", e && e.stack || e); }
    try { await passwordsPrune(env); } catch (e) { console.error("passwords prune", e && e.stack || e); }
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const redirect = canonicalRedirect(request); // www + workers.dev -> ripbooster.com
    if (redirect) return redirect;
    if (url.pathname.startsWith("/api/")) {
      try {
        const res = await api(request, env);
        const headers = new Headers(res.headers);
        headers.set("X-Robots-Tag", "noindex"); // private API, never index
        return new Response(res.body, { status: res.status, headers });
      }
      catch (e) { console.error("api error", e && e.stack || e); return err("Server hiccup — try again shortly.", 500); }
    }
    const seo = seoRoute(request); // /robots.txt, /sitemap.xml, /faq, /sets, /sets/<slug>
    if (seo) return seo;
    return env.ASSETS.fetch(request);
  },
};
