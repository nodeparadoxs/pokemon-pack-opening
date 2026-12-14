import SETS_DATA from "../data/sets.json";
/* Pokémon Pack Opening — Cloudflare Worker.
   Static assets (index.html, app.js, …) are served by Workers Static Assets;
   this script only runs for /api/* (and anything not found as an asset).

   Bindings: DB (D1). Tables: see worker/schema.sql.
   Endpoints:
     POST /api/register  {username, password, email?, save?}
     POST /api/login     {username, password}
     POST /api/logout
     GET  /api/me                      -> { user, save }
     GET  /api/save | PUT /api/save    {data, baseVersion, force?}
     GET  /api/chat?after=ID           -> { messages, now }
     POST /api/chat      {text}        (registered players only)
     POST /api/hit       {card, set, rarity, price, image}
     GET|POST /api/leaderboard         (port of the Vercel/Upstash function)
     GET  /api/health */
import { maskProfanity, usernameIsClean } from "../shared/filter.js";

const SESSION_DAYS = 30;
const PBKDF2_ITERS = 100000; // Workers' WebCrypto maximum
const MAX_BODY = 1024 * 1024;
const MAX_SAVE = 900 * 1024;
const CHAT_MAX = 200;
const LB = { netWorth: 50000, bestPullValue: 10000, packsOpened: 100000, perPackCeiling: 1200, wheelCeiling: 500, ratePerHour: 30 };

/* ---------- helpers ---------- */
const enc = new TextEncoder();
const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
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
async function readJSON(request) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_BODY) return null;
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try { return JSON.parse(text || "{}"); } catch { return null; }
}
function cookie(request, name) {
  const c = request.headers.get("Cookie") || "";
  for (const part of c.split(/;\s*/)) { const i = part.indexOf("="); if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1)); }
  return null;
}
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
    "SELECT u.id, u.username, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?1 AND s.expires_at > ?2"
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
  const cur = await env.DB.prepare("SELECT version, updated_at FROM saves WHERE user_id = ?1").bind(userId).first();
  if (cur && !force && baseVersion !== cur.version) return { conflict: true, version: cur.version, updatedAt: cur.updated_at };
  const version = (cur ? cur.version : 0) + 1;
  const t = now();
  await env.DB.prepare("INSERT INTO saves (user_id, data, version, updated_at) VALUES (?1, ?2, ?3, ?4) " +
    "ON CONFLICT(user_id) DO UPDATE SET data = ?2, version = ?3, updated_at = ?4").bind(userId, data, version, t).run();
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
  if (exists) return err("That username is taken.", 409);
  const salt = new Uint8Array(16); crypto.getRandomValues(salt);
  const hash = await pbkdf2(password, salt);
  const id = randomToken(12);
  try {
    await env.DB.prepare("INSERT INTO users (id, username, pass_hash, salt, iters, email, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .bind(id, username, hash, b64(salt), PBKDF2_ITERS, email || null, now()).run();
  } catch { return err("That username is taken.", 409); }
  let save = null;
  if (typeof body.save === "string" && body.save.length > 2) {
    const r = await saveBlob(env, id, body.save, null, true);
    if (!r.error) save = { version: r.version, updatedAt: r.updatedAt };
  }
  const setCookie = await startSession(env, id);
  return json({ ok: true, user: { username }, save }, 200, { "Set-Cookie": setCookie });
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
  const u = await env.DB.prepare("SELECT id, username, pass_hash, salt, iters FROM users WHERE username = ?1 COLLATE NOCASE").bind(username).first();
  // hash anyway when the user doesn't exist, so timing doesn't reveal usernames
  const hash = await pbkdf2(password, u ? unb64(u.salt) : new Uint8Array(16), u ? u.iters : PBKDF2_ITERS);
  if (!u || !timingSafeEqual(hash, u.pass_hash)) return err("Wrong username or password.", 401);
  const setCookie = await startSession(env, u.id);
  return json({ ok: true, user: { username: u.username } }, 200, { "Set-Cookie": setCookie });
}
async function logout(request, env) {
  const tok = cookie(request, "ppo_sid");
  if (tok && /^[a-f0-9]{64}$/.test(tok)) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(await sha256(tok)).run();
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
}

/* ---------- chat ---------- */
async function chatList(request, env) {
  const url = new URL(request.url);
  const after = Math.max(0, parseInt(url.searchParams.get("after") || "0", 10) || 0);
  const rows = after
    ? (await env.DB.prepare("SELECT id, kind, username, text, meta, created_at, (SELECT p.main_badge FROM profiles p WHERE p.user_id = chat.user_id) AS badge FROM chat WHERE id > ?1 ORDER BY id ASC LIMIT 60").bind(after).all()).results
    : (await env.DB.prepare("SELECT id, kind, username, text, meta, created_at, (SELECT p.main_badge FROM profiles p WHERE p.user_id = chat.user_id) AS badge FROM chat ORDER BY id DESC LIMIT 40").all()).results.reverse();
  return json({ messages: rows.map((r) => ({ id: r.id, kind: r.kind, user: r.username, text: r.text, meta: r.meta ? JSON.parse(r.meta) : null, at: r.created_at, badge: r.badge || null })), now: now() });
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
  if (await limited(env, "chat-burst:" + user.id, 4, 10) || await limited(env, "chat-min:" + user.id, 30, 600)) {
    return err("Slow down a little — you're sending messages too fast.", 429);
  }
  const last = await env.DB.prepare("SELECT text, created_at FROM chat WHERE user_id = ?1 AND kind = 'chat' ORDER BY id DESC LIMIT 1").bind(user.id).first();
  const { text, flagged } = maskProfanity(raw);
  if (last && last.text === text && now() - last.created_at < 60000) return err("You just said that.", 429);
  const id = await insertChat(env, "chat", user, text, null);
  return json({ ok: true, id, text, filtered: flagged });
}
const HIT_RARITY = /illustration|hyper|secret|special|crown|star|rainbow|gold|shiny|ultra|full art|black white|mega attack|amazing|radiant|lv\.x|prime|legend/i;
const IMG_OK = /^https:\/\/(assets\.tcgdex\.net|tcgplayer-cdn\.tcgplayer\.com|images\.pokemontcg\.io)\//;
async function hitPost(request, env, user) {
  const body = await readJSON(request);
  if (!body) return err("Invalid request.");
  const card = cleanText(body.card, 60), set = cleanText(body.set, 60), rarity = cleanText(body.rarity, 40);
  const price = Math.round(Math.min(10000, Math.max(0, Number(body.price) || 0)) * 100) / 100;
  if (!card || !set) return err("Missing card.");
  if (!user) return err("Only registered players post hit announcements.", 401);
  if (body.mode !== "adventure") return err("Only Adventure pulls are announced in chat.");
  if (!(price >= 20 || HIT_RARITY.test(rarity))) return err("Only big hits are announced.");
  const who = user ? "u:" + user.id : "ip:" + await sha256(ipOf(request));
  if (await limited(env, "hit-burst:" + who, 1, 12) || await limited(env, "hit-hour:" + who, 30, 3600)) return err("Too many announcements.", 429);
  const name = user ? user.username : "A guest trainer";
  const c = maskProfanity(card).text, s = maskProfanity(set).text;
  const text = name + " pulled " + c + (rarity ? " (" + rarity + ")" : "") + " from " + s + (price > 0 ? " — $" + price.toFixed(2) : "") + "!";
  const image = typeof body.image === "string" && IMG_OK.test(body.image) && body.image.length < 300 ? body.image : null;
  const id = await insertChat(env, "hit", user, text, { card: c, set: s, rarity, price, image, guest: !user });
  return json({ ok: true, id });
}

/* ---------- leaderboard: registered players ranked by Adventure earnings ----------
   Earnings = balance + value of Adventure cards still held + total spent on packs
   (= every dollar the run has taken in). Computed here from each account's cloud save;
   clients can't post a score. Plausibility caps stop edited saves from topping the board. */
const LBP = {
  maxCard: 25000,          // no single card counts for more than this
  perPackCards: 12,        // a run can't hold more cards than it opened
  perPackCardValue: 1500,  // ...nor hold cards worth more than this per pack opened (plus the base)
  baseCardValue: 2000,
  baseCash: 1500,          // cash-in ceiling = base + per day + per pack
  perDayCash: 800,
  perPackCash: 40,
  hardMax: 1000000,
};
const LB_TIER = [[90, 15], [80, 5], [70, 1], [40, 0.25], [0, 0.10]];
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
const lbNum = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
function lbCardValue(c) {
  const p = Number(c && c.price);
  if (Number.isFinite(p) && p > 0) return Math.min(p, LBP.maxCard);
  const t = lbTier(c && c.rarity);
  for (const [min, floor] of LB_TIER) if (t >= min) return floor;
  return 0.10;
}
/* Returns { earnings, capped } for one account. */
function lbEarnings(saveData, createdAt, nowMs) {
  let adv = null;
  try {
    const snap = JSON.parse(saveData || "{}");
    const raw = snap && snap.keys && snap.keys["ppo-adventure-v1"];
    adv = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch { adv = null; }
  if (!adv || typeof adv !== "object") return { earnings: 0, capped: false };
  const balance = lbNum(adv.balance);
  const spent = lbNum(adv.totalSpent);
  const packs = Math.floor(lbNum(adv.packsOpened));
  const spins = Math.floor(lbNum(adv.spins));
  const cards = Array.isArray(adv.cards) ? adv.cards : [];
  let held = cards.reduce((a, c) => a + lbCardValue(c), 0);
  const days = Math.max(1, Math.ceil((nowMs - (Number(createdAt) || nowMs)) / 86400000) + 1);
  let capped = false;
  const cap = (v, max) => { if (v > max) { capped = true; return max; } return v; };
  // you can't hold more cards than your packs contained
  if (cards.length > packs * LBP.perPackCards + 5) { capped = true; held = held * ((packs * LBP.perPackCards + 5) / cards.length); }
  held = cap(held, LBP.baseCardValue + packs * LBP.perPackCardValue);
  // cash taken in can't exceed what the wheel, rewards and packs could plausibly have produced
  const cashIn = cap(balance + spent, LBP.baseCash + days * LBP.perDayCash + packs * LBP.perPackCash);
  // nothing earned before a first spin or pack
  let earnings = cashIn + held;
  if (!spins && !packs && earnings > 0) { capped = true; earnings = 0; }
  earnings = cap(earnings, LBP.hardMax);
  return { earnings: Math.round(earnings * 100) / 100, capped };
}
async function lbStandings(env) {
  const rows = (await env.DB.prepare("SELECT u.id, u.username, u.created_at, s.data FROM users u LEFT JOIN saves s ON s.user_id = u.id").all()).results;
  const t = now();
  const list = rows.map((r) => ({ id: r.id, username: r.username, ...lbEarnings(r.data, r.created_at, t) }));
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
  const pub = (e) => ({ rank: e.rank, username: e.username, earnings: e.earnings, badge: mains.get(e.id) || null });
  return json({ ok: true, configured: true, total: list.length, entries: list.slice(0, top).map(pub),
    signedIn: !!user, me: mine ? { ...pub(mine), capped: mine.capped } : null });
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
    const max = Math.floor(lvl / 5) + (n ? n.c : 0);
    const cur = Math.max(0, Math.floor(Number(adv.bonusSpins) || 0));
    if (cur <= max) return data;
    adv.bonusSpins = max;
    keys["ppo-adventure-v1"] = JSON.stringify(adv);
    return JSON.stringify(snap);
  } catch { return data; }
}

/* ---------- router ---------- */
async function api(request, env) {
  const url = new URL(request.url);
  const p = url.pathname;
  const m = request.method;
  if (m !== "GET" && m !== "HEAD") {
    const origin = request.headers.get("Origin");
    if (origin && new URL(origin).host !== url.host) return err("Cross-site request blocked.", 403);
  }
  if (p === "/api/health") return json({ ok: true, chat: true, accounts: true });
  if (p === "/api/leaderboard") return leaderboard(request, env);
  if (p === "/api/register" && m === "POST") return register(request, env);
  if (p === "/api/login" && m === "POST") return login(request, env);
  if (p === "/api/logout" && m === "POST") return logout(request, env);
  if (p === "/api/chat" && m === "GET") return chatList(request, env);
  const user = await currentUser(request, env);
  if (p === "/api/chat" && m === "POST") return chatPost(request, env, user);
  if (p === "/api/hit" && m === "POST") return hitPost(request, env, user);
  if (p === "/api/badges" && m === "GET") return badgesGet(env, user);
  if (p === "/api/badges" && m === "POST") return badgeClaim(request, env, user);
  if (p === "/api/badges/main" && (m === "PUT" || m === "POST")) return badgeMain(request, env, user);
  if (p === "/api/me" && m === "GET") {
    if (!user) return json({ user: null });
    const s = await env.DB.prepare("SELECT data, version, updated_at FROM saves WHERE user_id = ?1").bind(user.id).first();
    return json({ user: { username: user.username, createdAt: user.created_at }, badges: await userBadges(env, user.id), save: s ? { data: s.data, version: s.version, updatedAt: s.updated_at } : null });
  }
  if (p === "/api/save") {
    if (!user) return err("Sign in to save to the cloud.", 401);
    if (m === "GET") {
      const s = await env.DB.prepare("SELECT data, version, updated_at FROM saves WHERE user_id = ?1").bind(user.id).first();
      return json({ save: s ? { data: s.data, version: s.version, updatedAt: s.updated_at } : null });
    }
    if (m === "PUT" || m === "POST") {
      const body = await readJSON(request);
      if (!body) return err("Invalid or oversized save.", 413);
      if (await limited(env, "save:" + user.id, 40, 600)) return err("Saving too often.", 429);
      const base = body.baseVersion == null ? null : Number(body.baseVersion);
      const r = await saveBlob(env, user.id, body.data, base, !!body.force);
      if (r.error) return err(r.error, r.status);
      if (r.conflict) return json({ conflict: true, version: r.version, updatedAt: r.updatedAt }, 409);
      return json({ ok: true, version: r.version, updatedAt: r.updatedAt });
    }
  }
  return err("Not found.", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await api(request, env); }
      catch (e) { console.error("api error", e && e.stack || e); return err("Server hiccup — try again shortly.", 500); }
    }
    return env.ASSETS.fetch(request);
  },
};
