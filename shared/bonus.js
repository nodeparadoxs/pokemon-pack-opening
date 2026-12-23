/* $500 signup bonus (2026-12-23, RipBooster launch — Michael: everyone
   who signs up gets $500 Adventure cash; existing accounts get it once
   on next login/sync too).
   Pure save-shape logic shared by the Worker (authoritative grant) and
   Node tests. The one-time claim itself lives server-side in D1
   (worker/bonus.js signup_bonus table) — the flag stamped into the save
   (adv.signupBonus500) is only a display/dedupe marker, never proof:
   deleting it from an edited save cannot re-claim, and setting it
   cannot block a grant the server still owes. No DOM, no storage. */

export const SIGNUP_BONUS = 500;
export const BONUS_FLAG = "signupBonus500";
const ADV_KEY = "ppo-adventure-v1";
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

function parseSave(data) {
  if (typeof data !== "string" || !data) return null;
  let o;
  try { o = JSON.parse(data); } catch { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  if (!o.keys || typeof o.keys !== "object" || Array.isArray(o.keys)) o.keys = {};
  return o;
}
function parseAdv(o) {
  const raw = o.keys[ADV_KEY];
  if (typeof raw === "string") {
    try { const a = JSON.parse(raw); return a && typeof a === "object" && !Array.isArray(a) ? a : null; }
    catch { return null; }
  }
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
}
/* Default Adventure state for a brand-new account (mirrors the client's
   loadAdventure() fallback in app.js), bonus already in the balance. */
export function defaultAdventure() {
  return { balance: SIGNUP_BONUS, lastSpin: null, packsOpened: 0, totalSpent: 0,
    totalSold: 0, bestPull: null, cards: [], onboarded: false, spins: 0,
    countedPacks: [], pendingPaidId: null, lastPromoVaultBuy: null,
    [BONUS_FLAG]: true };
}
export function defaultBonusSave() {
  return JSON.stringify({ v: 1, keys: { [ADV_KEY]: JSON.stringify(defaultAdventure()) }, at: Date.now() });
}
/* Add the bonus to a save blob. Returns:
     { data, status: "applied" }  balance +$500, flag stamped
     { data, status: "already" }  flag was already set — untouched
     null                         save/Adventure shape unusable; the
                                  caller keeps the claim pending and
                                  retries on the next sync instead of
                                  burning the one-time grant.
   A save with no Adventure key yet gets a fresh Adventure state
   carrying the bonus (other keys preserved). */
export function applySignupBonus(data) {
  const o = parseSave(data);
  if (!o) return null;
  let adv = parseAdv(o);
  if (o.keys[ADV_KEY] != null && !adv) return null; // corrupt Adventure: don't burn the grant
  if (!adv) adv = { ...defaultAdventure(), balance: 0, [BONUS_FLAG]: false };
  if (adv[BONUS_FLAG]) return { data, status: "already" };
  adv.balance = round2((Number.isFinite(Number(adv.balance)) ? Number(adv.balance) : 0) + SIGNUP_BONUS);
  adv[BONUS_FLAG] = true;
  o.keys[ADV_KEY] = JSON.stringify(adv);
  return { data: JSON.stringify(o), status: "applied" };
}
/* Does this save blob already carry the bonus flag? (client dedupe) */
export function saveHasBonus(data) {
  const o = parseSave(data);
  if (!o) return false;
  const adv = parseAdv(o);
  return !!(adv && adv[BONUS_FLAG]);
}
