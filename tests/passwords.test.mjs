import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { changePassword, updateEmail, forgotPassword, validateResetToken,
  resetPassword, adminResetLink, createResetToken, passwordError, emailError,
  RESET_TTL_MS } from "../worker/passwords.js";

/* ---------- mock D1 + deps (same shape as worker/index.js) ---------- */
function mockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
             pass_hash TEXT NOT NULL, salt TEXT NOT NULL, iters INTEGER NOT NULL,
             email TEXT, created_at INTEGER NOT NULL);
           CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
             created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);`);
  const conv = (sql, args) => {
    const order = [];
    const out = sql.replace(/\?(\d+)/g, (_, n) => { order.push(Number(n) - 1); return "?"; });
    return [out, order.map((i) => args[i])];
  };
  return {
    _db: db,
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async first() { const [s, a] = conv(sql, args); return db.prepare(s).get(...a) || null; },
        async all() { const [s, a] = conv(sql, args); return { results: db.prepare(s).all(...a) }; },
        async run() { const [s, a] = conv(sql, args); const r = db.prepare(s).run(...a);
          return { meta: { changes: Number(r.changes) } }; },
      };
      return stmt;
    },
  };
}
const enc = new TextEncoder();
const b64 = (buf) => Buffer.from(buf).toString("base64");
const unb64 = (s) => new Uint8Array(Buffer.from(s, "base64"));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256(str) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(str))); }
async function pbkdf2(password, saltBytes, iters = 1000) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return b64(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: iters }, key, 256));
}
function harness({ mailConfigured = true } = {}) {
  const env = { DB: mockD1() };
  if (mailConfigured) { env.RESEND_API_KEY = "test-key"; env.RESET_EMAIL_FROM = "RipBooster <reset@ripbooster.com>"; }
  let t = 1_800_000_000_000;
  const sent = [];
  const rate = new Map();
  const deps = {
    json: (obj, status = 200) => ({ status, body: obj }),
    err: (msg, status = 400) => ({ status, body: { error: msg } }),
    now: () => t,
    limited: async (env2, key, limit, windowSec) => {
      const cur = rate.get(key);
      if (!cur || cur.resetAt <= t) { rate.set(key, { count: 1, resetAt: t + windowSec * 1000 }); return false; }
      cur.count++;
      return cur.count > limit;
    },
    sha256, pbkdf2, b64, unb64, pbkdf2Iters: 1000,
    ipOf: () => "203.0.113.7",
    readJSON: async (req) => req._body ?? null,
    cleanText: (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max),
    cookie: (req, name) => {
      for (const part of (req.headers.get("Cookie") || "").split(/;\s*/)) {
        const i = part.indexOf("=");
        if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
      }
      return null;
    },
    timingSafeEqual: (a, b) => a.length === b.length && a === b,
    randomToken: (bytes = 32) => hex(crypto.getRandomValues(new Uint8Array(bytes))),
    currentUser: async (req, env2) => {
      const tok = deps.cookie(req, "ppo_sid");
      if (!tok) return null;
      return env2.DB.prepare(
        "SELECT u.id, u.username, u.email, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id " +
        "WHERE s.token_hash = ?1 AND s.expires_at > ?2").bind(await sha256(tok), t).first();
    },
    sendEmail: mailConfigured ? async (env2, mail) => { sent.push(mail); return true; } : undefined,
  };
  const req = (body, cookieTok) => ({
    url: "https://ripbooster.com/api/x", _body: body,
    headers: new Headers(cookieTok ? { Cookie: "ppo_sid=" + cookieTok } : {}),
  });
  async function addUser(id, username, password, email = null) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    env.DB._db.prepare("INSERT INTO users VALUES (?,?,?,?,?,?,?)")
      .run(id, username, await pbkdf2(password, salt), b64(salt), 1000, email, t);
  }
  async function addSession(userId) {
    const tok = deps.randomToken();
    env.DB._db.prepare("INSERT INTO sessions VALUES (?,?,?,?)")
      .run(await sha256(tok), userId, t, t + 30 * 86400000);
    return tok;
  }
  const userRow = (id) => env.DB._db.prepare("SELECT * FROM users WHERE id = ?").get(id);
  const sessionCount = (id) => env.DB._db.prepare(
    "SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?").get(id).c;
  return { env, deps, req, addUser, addSession, userRow, sessionCount, sent,
    advance: (ms) => { t += ms; } };
}

test("password/email validation", () => {
  assert.match(passwordError("short", "king"), /8–128/);
  assert.match(passwordError("KINGKING", "kingking"), /username/);
  assert.equal(passwordError("long-enough-1", "king"), null);
  assert.match(emailError("not-an-email"), /doesn't look right/);
  assert.equal(emailError("a@b.co"), null);
  assert.equal(emailError(""), null);
});

test("change password: wrong current rejected; correct keeps this session, kills others", async () => {
  const h = harness();
  await h.addUser("u1", "player", "old-password-1", "p@example.com");
  const mine = await h.addSession("u1");
  await h.addSession("u1"); // other device
  const before = h.userRow("u1").pass_hash;

  let r = await changePassword(h.req(
    { currentPassword: "wrong-password", newPassword: "new-password-1" }, mine), h.env, h.deps);
  assert.equal(r.status, 401);
  assert.equal(h.userRow("u1").pass_hash, before);
  assert.equal(h.sessionCount("u1"), 2);

  r = await changePassword(h.req(
    { currentPassword: "old-password-1", newPassword: "old-password-1" }, mine), h.env, h.deps);
  assert.equal(r.status, 400); // same as current

  r = await changePassword(h.req(
    { currentPassword: "old-password-1", newPassword: "new-password-1" }, mine), h.env, h.deps);
  assert.equal(r.status, 200);
  assert.notEqual(h.userRow("u1").pass_hash, before);
  assert.equal(h.sessionCount("u1"), 1); // only this device stays signed in

  // old password no longer verifies, new one does
  r = await changePassword(h.req(
    { currentPassword: "old-password-1", newPassword: "third-password" }, mine), h.env, h.deps);
  assert.equal(r.status, 401);
  r = await changePassword(h.req(
    { currentPassword: "new-password-1", newPassword: "third-password" }, mine), h.env, h.deps);
  assert.equal(r.status, 200);

  // signed out = no change
  r = await changePassword(h.req(
    { currentPassword: "third-password", newPassword: "fourth-password" }), h.env, h.deps);
  assert.equal(r.status, 401);
});

test("recovery email: password-gated, unique, clearable", async () => {
  const h = harness();
  await h.addUser("u1", "player", "player-pass-1");
  await h.addUser("u2", "other", "other-pass-1", "taken@example.com");
  const tok = await h.addSession("u1");

  let r = await updateEmail(h.req({ email: "me@example.com", password: "nope-nope" }, tok), h.env, h.deps);
  assert.equal(r.status, 401);
  assert.equal(h.userRow("u1").email, null);

  r = await updateEmail(h.req({ email: "TAKEN@example.com", password: "player-pass-1" }, tok), h.env, h.deps);
  assert.equal(r.status, 409);

  r = await updateEmail(h.req({ email: "bad", password: "player-pass-1" }, tok), h.env, h.deps);
  assert.equal(r.status, 400);

  r = await updateEmail(h.req({ email: "me@example.com", password: "player-pass-1" }, tok), h.env, h.deps);
  assert.equal(r.status, 200);
  assert.equal(h.userRow("u1").email, "me@example.com");

  r = await updateEmail(h.req({ email: "", password: "player-pass-1" }, tok), h.env, h.deps);
  assert.equal(r.status, 200);
  assert.equal(h.userRow("u1").email, null);
});

test("forgot: identical answer for exists / no-email / nonexistent; mail only to real inbox", async () => {
  const h = harness();
  await h.addUser("u1", "player", "player-pass-1", "p@example.com");
  await h.addUser("u2", "noemail", "noemail-pass-1");

  const answers = [];
  for (const identifier of ["player", "p@example.com", "noemail", "ghost", "ghost@example.com"]) {
    answers.push(await forgotPassword(h.req({ identifier }), h.env, h.deps));
  }
  for (const a of answers) assert.deepEqual(a, answers[0]); // no enumeration
  assert.equal(answers[0].body.delivery, "email");
  assert.equal(h.sent.length, 2); // by username + by email, both to the same inbox
  assert.ok(h.sent.every((m) => m.to === "p@example.com"));
  const link = h.sent[1].links[0].url;
  assert.match(link, /^https:\/\/ripbooster\.com\/#reset=[a-f0-9]{64}$/);
  // second request invalidated the first link
  const firstToken = h.sent[0].links[0].url.split("#reset=")[1];
  const v = await validateResetToken(h.req({ token: firstToken }), h.env, h.deps);
  assert.equal(v.status, 400);
});

test("forgot with no mail provider: generic unavailable, no token minted", async () => {
  const h = harness({ mailConfigured: false });
  await h.addUser("u1", "player", "player-pass-1", "p@example.com");
  const a = await forgotPassword(h.req({ identifier: "player" }), h.env, h.deps);
  const b = await forgotPassword(h.req({ identifier: "ghost" }), h.env, h.deps);
  assert.deepEqual(a, b);
  assert.equal(a.body.delivery, "unavailable");
  const rows = h.env.DB._db.prepare(
    "SELECT COUNT(*) AS c FROM sqlite_master WHERE name = 'password_resets'").get();
  assert.equal(rows.c, 0); // nothing created that couldn't be delivered
});

test("reset: single use, signs out everywhere, new password works", async () => {
  const h = harness();
  await h.addUser("u1", "player", "player-pass-1", "p@example.com");
  const tok = await h.addSession("u1");
  await h.addSession("u1");
  await forgotPassword(h.req({ identifier: "player" }), h.env, h.deps);
  const token = h.sent[0].links[0].url.split("#reset=")[1];
  // only the hash is at rest
  const stored = h.env.DB._db.prepare("SELECT token_hash FROM password_resets").get();
  assert.notEqual(stored.token_hash, token);
  assert.equal(stored.token_hash, await sha256(token));

  let r = await validateResetToken(h.req({ token }), h.env, h.deps);
  assert.equal(r.status, 200);
  assert.equal(r.body.username, "player");

  // a too-short password doesn't burn the link
  r = await resetPassword(h.req({ token, newPassword: "short" }), h.env, h.deps);
  assert.equal(r.status, 400);
  r = await validateResetToken(h.req({ token }), h.env, h.deps);
  assert.equal(r.status, 200);

  r = await resetPassword(h.req({ token, newPassword: "brand-new-pass" }), h.env, h.deps);
  assert.equal(r.status, 200);
  assert.equal(h.sessionCount("u1"), 0); // signed out everywhere

  // replay is dead
  r = await resetPassword(h.req({ token, newPassword: "another-pass-1" }), h.env, h.deps);
  assert.equal(r.status, 400);
  r = await validateResetToken(h.req({ token }), h.env, h.deps);
  assert.equal(r.status, 400);

  // new password verifies, old doesn't
  const tok2 = await h.addSession("u1");
  r = await changePassword(h.req(
    { currentPassword: "player-pass-1", newPassword: "whatever-123" }, tok2), h.env, h.deps);
  assert.equal(r.status, 401);
  r = await changePassword(h.req(
    { currentPassword: "brand-new-pass", newPassword: "whatever-123" }, tok2), h.env, h.deps);
  assert.equal(r.status, 200);
  assert.ok(tok); // (pre-reset session was invalidated above)
});

test("reset token expires after 1 hour", async () => {
  const h = harness();
  await h.addUser("u1", "player", "player-pass-1", "p@example.com");
  const { token, expiresAt } = await createResetToken(h.env, h.deps, "u1", "admin");
  assert.equal(expiresAt - 1_800_000_000_000, RESET_TTL_MS);
  h.advance(RESET_TTL_MS - 1000);
  let r = await validateResetToken(h.req({ token }), h.env, h.deps);
  assert.equal(r.status, 200);
  h.advance(2000); // now past expiry
  r = await validateResetToken(h.req({ token }), h.env, h.deps);
  assert.equal(r.status, 400);
  r = await resetPassword(h.req({ token, newPassword: "brand-new-pass" }), h.env, h.deps);
  assert.equal(r.status, 400);
});

test("admin reset link: king only, mints a working link", async () => {
  const h = harness();
  await h.addUser("k1", "king", "king-password-1");
  await h.addUser("u1", "player", "player-pass-1");
  const kingTok = await h.addSession("k1");
  const playerTok = await h.addSession("u1");

  let r = await adminResetLink(h.req({ username: "player" }, playerTok), h.env, h.deps);
  assert.equal(r.status, 403);
  r = await adminResetLink(h.req({ username: "player" }), h.env, h.deps);
  assert.equal(r.status, 403);
  r = await adminResetLink(h.req({ username: "ghost" }, kingTok), h.env, h.deps);
  assert.equal(r.status, 404);

  r = await adminResetLink(h.req({ username: "PLAYER" }, kingTok), h.env, h.deps);
  assert.equal(r.status, 200);
  assert.equal(r.body.username, "player");
  assert.equal(r.body.hasEmail, false);
  const token = r.body.resetUrl.split("#reset=")[1];
  const done = await resetPassword(h.req({ token, newPassword: "rescued-pass-1" }), h.env, h.deps);
  assert.equal(done.status, 200);
});

test("client wiring: forgot link, reset landing, recovery email, stats generator", () => {
  const cloud = readFileSync(new URL("../cloud.js", import.meta.url), "utf8");
  assert.match(cloud, /Forgot password\?/);
  assert.match(cloud, /\/api\/password\/forgot/);
  assert.match(cloud, /\[#&\]reset=\(\[a-f0-9\]\{64\}\)/);
  assert.match(cloud, /\/api\/password\/reset\/validate/);
  assert.match(cloud, /Add recovery email/);
  assert.match(cloud, /Email \(for password recovery\)/);
  assert.match(cloud, /Change password/);
  assert.match(cloud, /\/api\/account\/password/);
  assert.match(cloud, /\/api\/account\/email/);
  const analytics = readFileSync(new URL("../analytics.js", import.meta.url), "utf8");
  assert.match(analytics, /Generate reset link/);
  assert.match(analytics, /\/api\/admin\/password-reset-link/);
  const privacy = readFileSync(new URL("../privacy.html", import.meta.url), "utf8");
  assert.match(privacy, /password reset link/);
  assert.doesNotMatch(privacy, /doesn't send mail/);
  const worker = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
  for (const route of ["/api/password/forgot", "/api/password/reset", "/api/account/password",
    "/api/account/email", "/api/admin/password-reset-link"])
    assert.ok(worker.includes(route), route);
});
