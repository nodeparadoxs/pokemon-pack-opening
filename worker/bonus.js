/* $500 signup bonus — server-authoritative one-time grant.
   The claim row in D1 is the source of truth:
     signup_bonus(user_id PK, amount, granted_at, applied_at)
   granted_at = when the account became eligible (register, or first
   authenticated load/sync after launch for pre-existing accounts);
   applied_at = when the $500 actually landed in a stored save.
   A claim with applied_at NULL is "pending": it applies to the next
   save that lands (register save, /api/me load, or save upload), so a
   failed/conflicting sync never burns it. Edited saves can neither
   re-claim (row exists) nor block it (flag in the save is ignored
   unless the row is still pending and the save already carries it —
   then it just marks applied). King/DOOM included like everyone. */
import { SIGNUP_BONUS, applySignupBonus, defaultBonusSave } from "../shared/bonus.js";

export { SIGNUP_BONUS };
const tablesReady = new WeakSet();
export async function ensureBonusTables(env) {
  if (tablesReady.has(env)) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS signup_bonus (
    user_id TEXT PRIMARY KEY, amount REAL NOT NULL,
    granted_at INTEGER NOT NULL, applied_at INTEGER)`).run();
  tablesReady.add(env);
}
/* Insert the claim if absent. Returns the row (applied_at may be set). */
export async function claimBonus(env, userId, nowMs) {
  await ensureBonusTables(env);
  await env.DB.prepare(
    "INSERT OR IGNORE INTO signup_bonus (user_id, amount, granted_at, applied_at) VALUES (?1, ?2, ?3, NULL)"
  ).bind(userId, SIGNUP_BONUS, nowMs).run();
  return env.DB.prepare("SELECT amount, granted_at, applied_at FROM signup_bonus WHERE user_id = ?1")
    .bind(userId).first();
}
export async function markBonusApplied(env, userId, nowMs) {
  await ensureBonusTables(env);
  await env.DB.prepare(
    "UPDATE signup_bonus SET applied_at = ?2 WHERE user_id = ?1 AND applied_at IS NULL"
  ).bind(userId, nowMs).run();
}
/* Registration: claim + prepare the save that will be stored.
   - bring-progress save: bonus added on top of the guest balance
   - no save (fresh / opted out): a default save carrying the $500
   - unusable save blob: returned untouched, claim stays pending and
     applies on the first good sync instead.
   Caller stores `data` (saveBlob) and only then markBonusApplied()
   when `granted` — a failed store leaves the claim pending. */
export async function registerBonus(env, userId, saveData, nowMs) {
  const row = await claimBonus(env, userId, nowMs);
  if (row && row.applied_at) return { data: saveData, granted: false };
  if (typeof saveData === "string" && saveData.length > 2) {
    const r = applySignupBonus(saveData);
    if (!r) return { data: saveData, granted: false, pending: true };
    return { data: r.data, granted: r.status === "applied", already: r.status === "already" };
  }
  return { data: defaultBonusSave(), granted: true };
}
/* Save upload: if a claim is pending, fold the $500 into the incoming
   snapshot before it lands. Caller marks applied after the write
   succeeds; a version conflict leaves it pending for the retry, and
   two racing uploads can't both land (baseVersion check), so the
   balance only ever gains $500 once. */
export async function prepareUploadBonus(env, userId, data, nowMs) {
  const row = await claimBonus(env, userId, nowMs);
  if (!row || row.applied_at) return { data, granted: false };
  const r = applySignupBonus(data);
  if (!r) return { data, granted: false, pending: true };
  return { data: r.data, granted: r.status === "applied", already: r.status === "already" };
}
/* Authenticated load (/api/me, GET /api/save): existing accounts get
   their one-time $500 folded into the stored save here. Bumps the
   save version + records a snapshot so other devices reconcile onto
   it. Returns { granted, applied, save } — save is the current stored
   save (post-grant) or null. deps: { now, recordSnapshot }. */
export async function grantBonusOnLoad(env, userId, deps) {
  const row = await claimBonus(env, userId, deps.now());
  const readSave = () => env.DB.prepare("SELECT data, version, updated_at FROM saves WHERE user_id = ?1")
    .bind(userId).first();
  if (row && row.applied_at) {
    const s = await readSave();
    return { granted: false, applied: true, save: s || null };
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const s = await readSave();
    const t = deps.now();
    if (!s) {
      // account exists but never synced a save: materialize the
      // default save carrying the bonus
      const data = defaultBonusSave();
      try {
        await env.DB.prepare("INSERT INTO saves (user_id, data, version, updated_at) VALUES (?1, ?2, 1, ?3)")
          .bind(userId, data, t).run();
      } catch { continue; } // a save landed concurrently; retry onto it
      await markBonusApplied(env, userId, t);
      if (deps.recordSnapshot) await deps.recordSnapshot(env, userId, 1, data, t).catch(() => {});
      return { granted: true, applied: true, save: { data, version: 1, updated_at: t } };
    }
    const r = applySignupBonus(s.data);
    if (!r) return { granted: false, applied: false, pending: true, save: s };
    if (r.status === "already") {
      await markBonusApplied(env, userId, t);
      return { granted: false, applied: true, save: s };
    }
    const version = s.version + 1;
    const res = await env.DB.prepare(
      "UPDATE saves SET data = ?2, version = ?3, updated_at = ?4 WHERE user_id = ?1 AND version = ?5"
    ).bind(userId, r.data, version, t, s.version).run();
    if (!res.meta || !res.meta.changes) continue; // raced a sync; re-read
    await markBonusApplied(env, userId, t);
    if (deps.recordSnapshot) await deps.recordSnapshot(env, userId, version, r.data, t).catch(() => {});
    return { granted: true, applied: true, save: { data: r.data, version, updated_at: t } };
  }
  const s = await readSave();
  return { granted: false, applied: false, pending: true, save: s || null };
}
