/* Save backup export/import validation (2026-12-23).
   A backup is the same key set the cloud save syncs, wrapped with a
   format tag + version so imports can be validated before anything is
   overwritten. Pure logic: browser (window.PPOBackup) + Node tests. */

export const BACKUP_FORMAT = "ripbooster-backup";
export const BACKUP_VERSION = 1;
export const BACKUP_KEYS = ["ppo-collection-v1", "ppo-adventure-v1", "ppo-player-v1",
  "ppo-ui-v1", "ppo-base-variant", "ppo-sound-v1", "ppo-badges-v1",
  "ppo-arcade-v1", "ppo-wishlist-v1", "ppo-favorites-v1"];
export const BACKUP_MAX_BYTES = 900 * 1024;
/* keys whose values must be JSON (the rest are short plain strings) */
const JSON_KEYS = new Set(BACKUP_KEYS.filter((k) => k !== "ppo-base-variant" && k !== "ppo-sound-v1"));

export function makeBackup(keys, at = Date.now()) {
  const clean = {};
  for (const k of BACKUP_KEYS) if (typeof (keys || {})[k] === "string") clean[k] = keys[k];
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: at, keys: clean };
}

/* Accepts the backup object or its JSON text (file contents / pasted code).
   Returns { ok, keys, exportedAt } or { ok:false, error }. Nothing is
   applied by this function — the caller confirms overwrite first. */
export function validateBackup(input) {
  let obj = input;
  if (typeof input === "string") {
    if (input.length > BACKUP_MAX_BYTES) return { ok: false, error: "That backup is too large to be a real save." };
    try { obj = JSON.parse(input); } catch { return { ok: false, error: "That doesn't look like a backup code — it isn't valid JSON." }; }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj))
    return { ok: false, error: "That doesn't look like a backup." };
  if (obj.format !== BACKUP_FORMAT)
    return { ok: false, error: "That file isn't a RipBooster backup." };
  if (obj.version !== BACKUP_VERSION)
    return { ok: false, error: "That backup is from a newer version of the game — update and try again." };
  const keys = obj.keys;
  if (!keys || typeof keys !== "object" || Array.isArray(keys))
    return { ok: false, error: "That backup has no save data in it." };
  const names = Object.keys(keys);
  if (!names.length) return { ok: false, error: "That backup has no save data in it." };
  let total = 0;
  const clean = {};
  for (const k of names) {
    if (!BACKUP_KEYS.includes(k)) return { ok: false, error: "That backup contains unexpected data (" + k + ")." };
    if (typeof keys[k] !== "string") return { ok: false, error: "That backup is corrupted (" + k + ")." };
    total += keys[k].length;
    if (total > BACKUP_MAX_BYTES) return { ok: false, error: "That backup is too large to be a real save." };
    if (JSON_KEYS.has(k)) {
      try { JSON.parse(keys[k]); } catch { return { ok: false, error: "That backup is corrupted (" + k + " isn't valid JSON)." }; }
    }
    clean[k] = keys[k];
  }
  if (!clean["ppo-adventure-v1"] && !clean["ppo-collection-v1"])
    return { ok: false, error: "That backup has no game progress in it." };
  return { ok: true, keys: clean, exportedAt: Number(obj.exportedAt) || null };
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOBackup = { BACKUP_FORMAT, BACKUP_VERSION, BACKUP_KEYS, makeBackup, validateBackup };
}
