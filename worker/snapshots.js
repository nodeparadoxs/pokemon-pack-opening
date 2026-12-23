/* Server save snapshots (2026-12-23): keep the last 10 synced versions
   of every account save in D1 so a bad sync / accidental reset can be
   rolled back by the host. Recorded on every successful save write
   (client sync, calendar claim, Free Market settlement). Restore is
   king-only and itself writes a new version + snapshot, so a restore
   can be undone by restoring the pre-restore snapshot. */

export const SNAPSHOT_KEEP = 10;

const tablesReady = new WeakMap();
export function ensureSnapshotTables(env) {
  if (!tablesReady.has(env.DB)) {
    tablesReady.set(env.DB, (async () => {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS save_snapshots (
        user_id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL,
        created_at INTEGER NOT NULL, PRIMARY KEY (user_id, version))`).run();
    })().catch((e) => { tablesReady.delete(env.DB); throw e; }));
  }
  return tablesReady.get(env.DB);
}

/* Record one synced version and prune to the newest SNAPSHOT_KEEP.
   Best-effort: a snapshot failure must never fail the save itself. */
export async function recordSnapshot(env, userId, version, data, nowMs = Date.now()) {
  try {
    await ensureSnapshotTables(env);
    await env.DB.prepare(
      "INSERT OR REPLACE INTO save_snapshots (user_id, version, data, created_at) VALUES (?1, ?2, ?3, ?4)"
    ).bind(userId, version, data, nowMs).run();
    await env.DB.prepare(
      "DELETE FROM save_snapshots WHERE user_id = ?1 AND version NOT IN " +
      "(SELECT version FROM save_snapshots WHERE user_id = ?1 ORDER BY version DESC LIMIT ?2)"
    ).bind(userId, SNAPSHOT_KEEP).run();
  } catch (e) { console.error("snapshot", e && e.stack || e); }
}

async function kingOnly(request, env, deps) {
  const user = await deps.currentUser(request, env);
  return user && String(user.username).toLowerCase() === "king" ? user : null;
}
async function userByName(env, username) {
  if (typeof username !== "string" || !username.trim()) return null;
  return env.DB.prepare("SELECT id, username FROM users WHERE username = ?1 COLLATE NOCASE")
    .bind(username.trim()).first();
}

/* GET /api/admin/snapshots?username=X — king only. Lists versions (no data). */
export async function snapshotsList(request, env, deps) {
  if (!(await kingOnly(request, env, deps)))
    return deps.err("Snapshots are for the host account only.", 403);
  const username = new URL(request.url).searchParams.get("username") || "";
  const target = await userByName(env, username);
  if (!target) return deps.err("No account with that username.", 404);
  await ensureSnapshotTables(env);
  const rows = (await env.DB.prepare(
    "SELECT version, created_at, LENGTH(data) AS bytes FROM save_snapshots " +
    "WHERE user_id = ?1 ORDER BY version DESC LIMIT ?2"
  ).bind(target.id, SNAPSHOT_KEEP).all()).results;
  const cur = await env.DB.prepare("SELECT version, updated_at FROM saves WHERE user_id = ?1")
    .bind(target.id).first();
  return deps.json({ ok: true, username: target.username,
    currentVersion: cur ? cur.version : null, currentUpdatedAt: cur ? cur.updated_at : null,
    snapshots: rows.map((r) => ({ version: r.version, createdAt: r.created_at, bytes: r.bytes })) });
}

/* POST /api/admin/snapshots/restore {username, version} — king only.
   Writes the snapshot back as a NEW save version (so clients pick it up
   as a normal newer sync) and snapshots that too. */
export async function snapshotRestore(request, env, deps) {
  if (!(await kingOnly(request, env, deps)))
    return deps.err("Snapshots are for the host account only.", 403);
  const body = await deps.readJSON(request);
  const target = body && await userByName(env, body.username);
  if (!target) return deps.err("No account with that username.", 404);
  const version = Math.floor(Number(body.version));
  if (!Number.isFinite(version) || version < 1) return deps.err("Pick a snapshot version.", 400);
  await ensureSnapshotTables(env);
  const snap = await env.DB.prepare(
    "SELECT data FROM save_snapshots WHERE user_id = ?1 AND version = ?2"
  ).bind(target.id, version).first();
  if (!snap) return deps.err("That snapshot no longer exists (only the last " + SNAPSHOT_KEEP + " are kept).", 404);
  const cur = await env.DB.prepare("SELECT version FROM saves WHERE user_id = ?1").bind(target.id).first();
  const newVersion = (cur ? cur.version : 0) + 1;
  const t = deps.now();
  if (cur) {
    await env.DB.prepare("UPDATE saves SET data = ?2, version = ?3, updated_at = ?4 WHERE user_id = ?1")
      .bind(target.id, snap.data, newVersion, t).run();
  } else {
    await env.DB.prepare("INSERT INTO saves (user_id, data, version, updated_at) VALUES (?1, ?2, ?3, ?4)")
      .bind(target.id, snap.data, newVersion, t).run();
  }
  await recordSnapshot(env, target.id, newVersion, snap.data, t);
  return deps.json({ ok: true, username: target.username, restoredVersion: version, newVersion });
}
