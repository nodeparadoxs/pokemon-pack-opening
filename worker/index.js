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
    ? (await env.DB.prepare("SELECT id, kind, username, text, meta, created_at FROM chat WHERE id > ?1 ORDER BY id ASC LIMIT 60").bind(after).all()).results
    : (await env.DB.prepare("SELECT id, kind, username, text, meta, created_at FROM chat ORDER BY id DESC LIMIT 40").all()).results.reverse();
  return json({ messages: rows.map((r) => ({ id: r.id, kind: r.kind, user: r.username, text: r.text, meta: r.meta ? JSON.parse(r.meta) : null, at: r.created_at })), now: now() });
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

/* ---------- leaderboard (port of api/leaderboard.js) ---------- */
function lbNickname(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 20) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.\-']*$/u.test(name)) return null;
  if (!usernameIsClean(name)) return null;
  return name;
}
function lbContact(raw) {
  if (raw == null || raw === "") return "";
  if (typeof raw !== "string") return null;
  const c = raw.trim().slice(0, 80);
  if (/[<>]/.test(c)) return null;
  if (/\s/.test(c.replace(/^@/, "")) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) return null;
  return c;
}
function lbShowcase(raw) {
  if (raw == null || raw === "") return "";
  if (typeof raw !== "string" || raw.length > 2000) return null;
  let u; try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" && u.hostname !== "localhost") return null;
  if (!u.hash.startsWith("#showcase=")) return null;
  return raw;
}
function lbValidate(body) {
  if (!body || typeof body !== "object") return { error: "Invalid submission." };
  const playerId = typeof body.playerId === "string" ? body.playerId : "";
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(playerId)) return { error: "Invalid player id." };
  const nickname = lbNickname(body.nickname);
  if (!nickname) return { error: "Nickname must be 2–20 characters (letters, numbers, spaces, _ . -) and clean." };
  const contact = lbContact(body.contact);
  if (contact === null) return { error: "Contact looks invalid — use an email or a handle like @name." };
  const showcase = lbShowcase(body.showcase);
  if (showcase === null) return { error: "Showcase link must be a share link from this site." };
  const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : NaN; };
  const netWorth = Math.round(n(body.netWorth) * 100) / 100;
  const balance = body.balance == null ? null : Math.round(n(body.balance) * 100) / 100;
  const bestPullValue = Math.round(n(body.bestPullValue || 0) * 100) / 100;
  const packsOpened = Math.floor(n(body.packsOpened || 0));
  const bestPullName = typeof body.bestPullName === "string" ? maskProfanity(body.bestPullName.trim().replace(/[<>"']/g, "").slice(0, 60)).text : "";
  if (!(netWorth >= 0) || netWorth > LB.netWorth) return { error: "Net worth out of range." };
  if (!(bestPullValue >= 0) || bestPullValue > LB.bestPullValue) return { error: "Best pull out of range." };
  if (!(packsOpened >= 0) || packsOpened > LB.packsOpened) return { error: "Packs opened out of range." };
  if (balance != null && (!(balance >= 0) || balance > netWorth + 0.01)) return { error: "Balance can't exceed net worth." };
  const ceiling = LB.wheelCeiling + packsOpened * LB.perPackCeiling;
  if (netWorth > ceiling) return { error: "That net worth isn't plausible for that many packs — keep ripping and resubmit." };
  if (bestPullValue > ceiling) return { error: "That best pull isn't plausible for that many packs." };
  if (bestPullValue > 0 && packsOpened < 1) return { error: "Open a pack before posting a best pull." };
  return { entry: { playerId, nickname, contact, showcase, netWorth, balance, bestPullValue, bestPullName, packsOpened, updatedAt: now() } };
}
function lbMerge(existing, incoming) {
  if (!existing) return { ...incoming, createdAt: incoming.updatedAt };
  const keep = (existing.bestPullValue || 0) > incoming.bestPullValue;
  return { ...existing, nickname: incoming.nickname, contact: incoming.contact || existing.contact || "",
    showcase: incoming.showcase || existing.showcase || "", netWorth: Math.max(existing.netWorth || 0, incoming.netWorth),
    balance: incoming.balance, bestPullValue: keep ? existing.bestPullValue : incoming.bestPullValue,
    bestPullName: keep ? existing.bestPullName : incoming.bestPullName, packsOpened: Math.max(existing.packsOpened || 0, incoming.packsOpened),
    updatedAt: incoming.updatedAt, createdAt: existing.createdAt || incoming.updatedAt };
}
const lbPublic = (e, rank) => ({ rank, nickname: e.nickname, netWorth: e.netWorth, bestPullValue: e.bestPullValue || 0,
  bestPullName: e.bestPullName || "", packsOpened: e.packsOpened || 0, showcase: e.showcase || "", updatedAt: e.updatedAt });
async function lbRank(env, col, playerId) {
  const me = await env.DB.prepare("SELECT " + col + " AS v FROM lb WHERE player_id = ?1").bind(playerId).first();
  if (!me) return null;
  const r = await env.DB.prepare("SELECT COUNT(*) AS c FROM lb WHERE " + col + " > ?1").bind(me.v).first();
  return (r ? r.c : 0) + 1;
}
async function leaderboard(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET") {
    const col = url.searchParams.get("board") === "bestpull" ? "bestpull" : "networth";
    const rows = (await env.DB.prepare("SELECT data FROM lb ORDER BY " + col + " DESC, updated_at ASC LIMIT 50").all()).results;
    const me = url.searchParams.get("me") || "";
    return json({ configured: true, board: col, entries: rows.map((r, i) => lbPublic(JSON.parse(r.data), i + 1)),
      yourRank: /^[A-Za-z0-9_-]{8,64}$/.test(me) ? await lbRank(env, col, me) : null });
  }
  if (request.method === "POST") {
    const body = await readJSON(request);
    if (!body) return err("Invalid or oversized submission.");
    const { entry, error } = lbValidate(body);
    if (error) return err(error);
    if (await limited(env, "lb-ip:" + await sha256(ipOf(request)), LB.ratePerHour, 3600) || await limited(env, "lb-p:" + entry.playerId, LB.ratePerHour, 3600)) {
      return err("Too many submissions — try again in a bit.", 429);
    }
    const ex = await env.DB.prepare("SELECT data FROM lb WHERE player_id = ?1").bind(entry.playerId).first();
    const merged = lbMerge(ex ? JSON.parse(ex.data) : null, entry);
    await env.DB.prepare("INSERT INTO lb (player_id, data, networth, bestpull, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) " +
      "ON CONFLICT(player_id) DO UPDATE SET data = ?2, networth = ?3, bestpull = ?4, updated_at = ?5")
      .bind(entry.playerId, JSON.stringify(merged), merged.netWorth, merged.bestPullValue || 0, merged.updatedAt).run();
    const rank = await lbRank(env, "networth", entry.playerId);
    return json({ configured: true, ok: true, rank, bestPullRank: await lbRank(env, "bestpull", entry.playerId), entry: lbPublic(merged, rank) });
  }
  return err("Method not allowed.", 405, {});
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
  if (p === "/api/me" && m === "GET") {
    if (!user) return json({ user: null });
    const s = await env.DB.prepare("SELECT data, version, updated_at FROM saves WHERE user_id = ?1").bind(user.id).first();
    return json({ user: { username: user.username, createdAt: user.created_at }, save: s ? { data: s.data, version: s.version, updatedAt: s.updated_at } : null });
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
