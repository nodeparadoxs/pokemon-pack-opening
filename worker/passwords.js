/* Password management (2026-12-23): change password, recovery email,
   forgot-password reset tokens, king-only support reset links.

   Reset tokens: 32 random bytes, only the sha256 hash is stored in D1
   (password_resets), 1-hour expiry, single use (atomic claim), and
   issuing a new link invalidates earlier unused ones for that account.
   The link is https://ripbooster.com/#reset=TOKEN — the token rides in
   the fragment, so it never reaches server logs or Referer headers.

   Email sending: no mail provider is configured on this Worker yet.
   The sender below switches on when both are set on the Worker:
     RESEND_API_KEY   (secret)
     RESET_EMAIL_FROM (var, e.g. "RipBooster <reset@ripbooster.com>")
   Resend also needs ripbooster.com verified there (SPF/DKIM DNS
   records, added in the Cloudflare zone). Until then the forgot
   endpoint creates no token (nothing could deliver it) and answers
   with delivery:"unavailable" — the same answer for every identifier,
   so it reveals nothing about accounts. The king-only admin endpoint
   mints a link the host can hand over manually in the meantime. */

export const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
const EMAIL_OK = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const GENERIC_FORGOT =
  "If that matches an account with an email on file, a one-time reset link is on its way — " +
  "check your inbox (and spam). It expires in 1 hour.";

export function passwordError(password, username) {
  if (typeof password !== "string" || password.length < 8 || password.length > 128)
    return "Passwords need 8–128 characters.";
  if (username && password.toLowerCase() === String(username).toLowerCase())
    return "Password can't be your username.";
  return null;
}
export function emailError(email) {
  if (email && (email.length > 120 || !EMAIL_OK.test(email)))
    return "That email doesn't look right.";
  return null;
}
export const emailConfigured = (env) => !!(env && env.RESEND_API_KEY && env.RESET_EMAIL_FROM);

const tablesReady = new WeakMap();
export function ensurePasswordTables(env) {
  if (!tablesReady.has(env.DB)) {
    tablesReady.set(env.DB, (async () => {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS password_resets (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'email',
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        used_at INTEGER)`).run();
      await env.DB.prepare(
        "CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id, expires_at)").run();
    })().catch((e) => { tablesReady.delete(env.DB); throw e; }));
  }
  return tablesReady.get(env.DB);
}

/* deps: { json, err, now, limited, sha256, ipOf, readJSON, cleanText,
   currentUser, cookie, pbkdf2, b64, unb64, timingSafeEqual, randomToken,
   pbkdf2Iters, sendEmail? } */

async function hashNewPassword(deps, password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  return { hash: await deps.pbkdf2(password, salt), salt: deps.b64(salt), iters: deps.pbkdf2Iters };
}
async function verifyPassword(env, deps, userId, password) {
  const u = await env.DB.prepare(
    "SELECT id, username, email, pass_hash, salt, iters FROM users WHERE id = ?1").bind(userId).first();
  if (!u) return null;
  const hash = await deps.pbkdf2(typeof password === "string" ? password : "",
    deps.unb64(u.salt), u.iters);
  return deps.timingSafeEqual(hash, u.pass_hash) ? u : null;
}
async function setPassword(env, deps, userId, password) {
  const { hash, salt, iters } = await hashNewPassword(deps, password);
  await env.DB.prepare("UPDATE users SET pass_hash = ?2, salt = ?3, iters = ?4 WHERE id = ?1")
    .bind(userId, hash, salt, iters).run();
}

/* Mint a reset token for one account, invalidating earlier unused
   ones. Returns the raw token (only its hash is stored). */
export async function createResetToken(env, deps, userId, source) {
  await ensurePasswordTables(env);
  const t = deps.now();
  const token = deps.randomToken();
  await env.DB.prepare(
    "UPDATE password_resets SET used_at = ?2 WHERE user_id = ?1 AND used_at IS NULL")
    .bind(userId, t).run();
  await env.DB.prepare(
    "INSERT INTO password_resets (token_hash, user_id, source, created_at, expires_at, used_at) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, NULL)")
    .bind(await deps.sha256(token), userId, source, t, t + RESET_TTL_MS).run();
  return { token, expiresAt: t + RESET_TTL_MS };
}
const resetUrl = (request, token) => new URL(request.url).origin + "/#reset=" + token;

/* Default sender: Resend, only when configured (see header). Tests
   inject deps.sendEmail instead. Returns true when handed to Resend. */
async function sendResetEmail(env, deps, { to, links }) {
  if (deps.sendEmail) return deps.sendEmail(env, { to, links });
  if (!emailConfigured(env)) return false;
  const lines = links.map((l) =>
    `Reset the password for ${l.username}:\n${l.url}`).join("\n\n");
  const htmlLinks = links.map((l) =>
    `<p>Reset the password for <b>${l.username}</b>:<br><a href="${l.url}">${l.url}</a></p>`).join("");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.RESET_EMAIL_FROM, to: [to],
      subject: "Reset your RipBooster password",
      text: `Someone asked to reset a RipBooster password.\n\n${lines}\n\n` +
        "The link works once and expires in 1 hour. If this wasn't you, ignore this email — your password stays the same.",
      html: `<p>Someone asked to reset a RipBooster password.</p>${htmlLinks}` +
        "<p>The link works once and expires in 1 hour. If this wasn't you, ignore this email — your password stays the same.</p>",
    }),
  });
  if (!res.ok) console.error("reset email", res.status, await res.text().catch(() => ""));
  return res.ok;
}

/* POST /api/account/password {currentPassword, newPassword}
   Signed-in change. Other sessions are signed out; this one stays. */
export async function changePassword(request, env, deps) {
  const user = await deps.currentUser(request, env);
  if (!user) return deps.err("Sign in first.", 401);
  if (await deps.limited(env, "pw-change:" + user.id, 10, 600))
    return deps.err("Too many attempts — wait a few minutes.", 429);
  const body = await deps.readJSON(request);
  if (!body) return deps.err("Invalid request.");
  const bad = passwordError(body.newPassword, user.username);
  if (bad) return deps.err(bad);
  if (body.newPassword === body.currentPassword)
    return deps.err("That's already your password — pick a different one.");
  if (!(await verifyPassword(env, deps, user.id, body.currentPassword)))
    return deps.err("Current password is wrong — password not changed.", 401);
  await setPassword(env, deps, user.id, body.newPassword);
  await ensurePasswordTables(env);
  await env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?1").bind(user.id).run();
  const tok = deps.cookie(request, "ppo_sid");
  const keepHash = tok ? await deps.sha256(tok) : "";
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND token_hash != ?2")
    .bind(user.id, keepHash).run();
  return deps.json({ ok: true });
}

/* POST /api/account/email {email, password}
   Add/update/clear the recovery email. Current password required —
   whoever controls the recovery email controls the account. */
export async function updateEmail(request, env, deps) {
  const user = await deps.currentUser(request, env);
  if (!user) return deps.err("Sign in first.", 401);
  if (await deps.limited(env, "email-change:" + user.id, 10, 600))
    return deps.err("Too many attempts — wait a few minutes.", 429);
  const body = await deps.readJSON(request);
  if (!body) return deps.err("Invalid request.");
  const email = deps.cleanText(body.email, 120);
  const bad = emailError(email);
  if (bad) return deps.err(bad);
  if (!(await verifyPassword(env, deps, user.id, body.password)))
    return deps.err("Password is wrong — email not changed.", 401);
  if (email) {
    const taken = await env.DB.prepare(
      "SELECT 1 FROM users WHERE email = ?1 COLLATE NOCASE AND id != ?2").bind(email, user.id).first();
    if (taken) return deps.err("That email is already on another account.", 409);
  }
  await env.DB.prepare("UPDATE users SET email = ?2 WHERE id = ?1")
    .bind(user.id, email || null).run();
  return deps.json({ ok: true, email: email || null });
}

/* POST /api/password/forgot {identifier}
   Username or email. The response is identical whether the account
   exists, has no email, or doesn't exist at all. */
export async function forgotPassword(request, env, deps) {
  const body = await deps.readJSON(request);
  const identifier = deps.cleanText(body && body.identifier, 120);
  const delivery = emailConfigured(env) || deps.sendEmail ? "email" : "unavailable";
  const generic = () => deps.json({ ok: true, delivery, message: GENERIC_FORGOT });
  if (!identifier) return generic();
  const idHash = await deps.sha256("forgot|" + identifier.toLowerCase());
  if (await deps.limited(env, "forgot-ip:" + await deps.sha256(deps.ipOf(request)), 10, 3600) ||
      await deps.limited(env, "forgot-id:" + idHash, 5, 3600))
    return generic(); // rate-limited answers look exactly like normal ones
  if (delivery === "unavailable") return generic(); // nothing could deliver a token
  const rows = (await env.DB.prepare(
    "SELECT id, username, email FROM users " +
    "WHERE username = ?1 COLLATE NOCASE OR email = ?1 COLLATE NOCASE")
    .bind(identifier).all()).results.filter((u) => u.email);
  if (!rows.length) {
    // burn a hash so timing doesn't reveal the miss
    await deps.pbkdf2(identifier, new Uint8Array(16));
    return generic();
  }
  // group by inbox (legacy duplicate emails get one mail, one link each)
  const byEmail = new Map();
  for (const u of rows) {
    const key = u.email.toLowerCase();
    if (!byEmail.has(key)) byEmail.set(key, { to: u.email, links: [] });
    const { token } = await createResetToken(env, deps, u.id, "email");
    byEmail.get(key).links.push({ username: u.username, url: resetUrl(request, token) });
  }
  for (const mail of byEmail.values()) {
    try { await sendResetEmail(env, deps, mail); }
    catch (e) { console.error("reset email", e && e.stack || e); }
  }
  return generic();
}

async function resetRow(env, deps, token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  await ensurePasswordTables(env);
  const row = await env.DB.prepare(
    "SELECT r.token_hash, r.user_id, r.expires_at, r.used_at, u.username " +
    "FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ?1")
    .bind(await deps.sha256(token)).first();
  if (!row || row.used_at || row.expires_at <= deps.now()) return null;
  return row;
}
const RESET_BAD = "That reset link is invalid or has expired — request a fresh one.";

/* POST /api/password/reset/validate {token} — lets the reset page
   show "expired" up front instead of after typing a new password. */
export async function validateResetToken(request, env, deps) {
  if (await deps.limited(env, "reset-check:" + await deps.sha256(deps.ipOf(request)), 30, 600))
    return deps.err("Too many attempts — wait a few minutes.", 429);
  const body = await deps.readJSON(request);
  const row = body && await resetRow(env, deps, body.token);
  if (!row) return deps.err(RESET_BAD, 400);
  return deps.json({ ok: true, username: row.username, expiresAt: row.expires_at });
}

/* POST /api/password/reset {token, newPassword}
   Single use: the token is claimed with a conditional update before
   the password changes, so a replayed link can never work twice.
   All sessions are signed out. */
export async function resetPassword(request, env, deps) {
  if (await deps.limited(env, "reset-ip:" + await deps.sha256(deps.ipOf(request)), 20, 600))
    return deps.err("Too many attempts — wait a few minutes.", 429);
  const body = await deps.readJSON(request);
  if (!body) return deps.err("Invalid request.");
  const row = await resetRow(env, deps, body.token);
  if (!row) return deps.err(RESET_BAD, 400);
  const bad = passwordError(body.newPassword, row.username);
  if (bad) return deps.err(bad); // checked before claiming, so a typo doesn't burn the link
  const claim = await env.DB.prepare(
    "UPDATE password_resets SET used_at = ?2 WHERE token_hash = ?1 AND used_at IS NULL AND expires_at > ?2")
    .bind(row.token_hash, deps.now()).run();
  if (!claim.meta || !claim.meta.changes) return deps.err(RESET_BAD, 400);
  await setPassword(env, deps, row.user_id, body.newPassword);
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(row.user_id).run();
  await env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?1").bind(row.user_id).run();
  return deps.json({ ok: true, username: row.username });
}

/* POST /api/admin/password-reset-link {username} — king only.
   Support path while email sending isn't configured (or the player
   never added an email): mint a link to hand over manually. */
export async function adminResetLink(request, env, deps) {
  const user = await deps.currentUser(request, env);
  if (!user || String(user.username).toLowerCase() !== "king")
    return deps.err("Reset links are for the host account only.", 403);
  if (await deps.limited(env, "admin-reset:" + user.id, 30, 3600))
    return deps.err("Too many reset links — wait a bit.", 429);
  const body = await deps.readJSON(request);
  const username = deps.cleanText(body && body.username, 40);
  const target = username && await env.DB.prepare(
    "SELECT id, username, email FROM users WHERE username = ?1 COLLATE NOCASE")
    .bind(username).first();
  if (!target) return deps.err("No account with that username.", 404);
  const { token, expiresAt } = await createResetToken(env, deps, target.id, "admin");
  return deps.json({ ok: true, username: target.username, hasEmail: !!target.email,
    resetUrl: resetUrl(request, token), expiresAt });
}

/* Cron prune: spent/expired token hashes don't need to linger. */
export async function passwordsPrune(env, nowMs = Date.now()) {
  await ensurePasswordTables(env);
  await env.DB.prepare(
    "DELETE FROM password_resets WHERE expires_at < ?1 OR (used_at IS NOT NULL AND used_at < ?1)")
    .bind(nowMs - 86400000).run();
}
