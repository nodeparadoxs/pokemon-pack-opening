/* Pure progress / sync / test-account logic shared by the browser, the
   Cloudflare Worker, and the Node tests. No DOM, no storage, no fetch:
   callers pass plain stats in and render or persist the rows that come out. */

/* ---------- host test account ("king") ----------
   Michael's own account gets free Adventure purchases for one week of
   testing, through the end of 2026-12-26 US Eastern (= 2026-12-27T04:59:59Z,
   EST is UTC-5). While active the account is excluded from the leaderboard
   so test rips can never farm the Christmas board. To remove the feature
   after expiry, delete this block and its call sites (worker user payload +
   lbStandings filter, app.js kingTest()). No D1 flag is involved: the
   username + this expiry are the whole mechanism, so deploying the Worker
   is the only live step that activates it. */
export const TEST_ACCOUNT = { username: "king", expiresAt: Date.parse("2026-12-27T04:59:59Z") };
export function isTestUnlimited(username, nowMs = Date.now()) {
  return typeof username === "string" &&
    username.toLowerCase() === TEST_ACCOUNT.username &&
    nowMs <= TEST_ACCOUNT.expiresAt;
}

/* ---------- registration: bring-progress opt-in ----------
   The checkbox is the whole decision. Checked (or no checkbox because the
   browser had nothing worth bringing and the player still chose to merge)
   means the guest save AND its daily state move into the new account
   together. Unchecked means a true fresh start: no save upload, and the
   browser's local progress is cleared so it cannot resurrect later. */
export function registrationDecision({ bringChecked, hasLocalProgress }) {
  if (bringChecked) return { uploadSave: true, seedCalendar: true, clearLocal: false };
  return { uploadSave: false, seedCalendar: false, clearLocal: !!hasLocalProgress };
}

/* ---------- cloud-save revision check ----------
   A save may only land on top of the exact revision the writer based it
   on. `force` is for the very first save of an account (nothing to
   clobber); it must never let a stale snapshot overwrite a newer one,
   which is how a bulk sale used to silently roll back. */
export function saveDecision({ currentVersion, baseVersion, force }) {
  if (currentVersion == null) return { ok: true };
  if (baseVersion === currentVersion) return { ok: true };
  return { ok: false, conflict: true, version: currentVersion };
}

/* ---------- achievement progress math ---------- */
export const clampPct = (current, target) => {
  const c = Math.max(0, Number(current) || 0);
  const t = Math.max(1, Number(target) || 1);
  return Math.min(100, Math.round((c / t) * 100));
};
const row = (id, icon, name, desc, current, target, fmt) => {
  const c = Math.max(0, Number(current) || 0);
  const t = Math.max(1, Number(target) || 1);
  return { id, icon, name, desc, current: Math.min(c, t), rawCurrent: c, target: t,
           pct: clampPct(c, t), done: c >= t, label: fmt ? fmt(Math.min(c, t), t) : `${Math.min(c, t)} / ${t}` };
};
const moneyFmt = (c, t) => `$${Math.round(c).toLocaleString("en-US")} / $${Math.round(t).toLocaleString("en-US")}`;

/* One progress row per achievement. `s` is a plain stats snapshot assembled
   by game.js from the Adventure save + binder; every field is optional. */
export function achievementRows(s = {}) {
  const chase = s.chase || {};
  return [
    row("first_pack", "🎴", "First Rip", "Open your first Adventure pack", s.packsOpened, 1),
    row("packs_10", "📦", "Pack Rat", "Open 10 packs", s.packsOpened, 10),
    row("packs_50", "🗃️", "Booster Addict", "Open 50 packs", s.packsOpened, 50),
    row("packs_100", "💯", "Centurion", "Open 100 packs", s.packsOpened, 100),
    row("packs_500", "🏭", "Pack Factory", "Open 500 packs", s.packsOpened, 500),
    row("holo", "✨", "Holo Hunter", "Pull a holo rare or better", s.holo, 1),
    row("holo_25", "🌟", "Holo Hoarder", "Pull 25 holos", s.holo, 25),
    row("holo_100", "🔆", "Holo Vault", "Pull 100 holos", s.holo, 100),
    row("ultra", "🌈", "Secret Hunter", "Pull an ultra rare / illustration rare or better", s.ultra, 1),
    row("val25", "💵", "Nice Hit", "Pull a card worth $25+", s.maxVal, 25, moneyFmt),
    row("val50", "💸", "Serious Hit", "Pull a card worth $50+", s.maxVal, 50, moneyFmt),
    row("val100", "💎", "Big Hit", "Pull a card worth $100+", s.maxVal, 100, moneyFmt),
    row("val500", "👑", "Jackpot Pull", "Pull a card worth $500+", s.maxVal, 500, moneyFmt),
    row("chase_mew", "🎬", "Movie Theater Mew", "Pull Ancient Mew from the Promo Vault", chase.ancientMew ? 1 : 0, 1),
    row("chase_surfing", "🏄", "Surf's Up", "Pull Surfing Pikachu", chase.surfingPikachu ? 1 : 0, 1),
    row("chase_zard", "🔥", "The Charizard", "Pull Base Set Charizard", chase.baseCharizard ? 1 : 0, 1),
    row("god_pack", "🙏", "God Pack", "Open a pack where every card is worth $10+", s.godPacks, 1),
    row("first_ed", "1️⃣", "First Edition!", "Pull a 1st Edition card", s.firstEd, 1),
    row("profit", "📈", "In the Black", "Pull a pack worth $20+ more than you paid", s.bestProfit, 20, moneyFmt),
    row("sets5", "🧭", "Explorer", "Rip packs from 5 different sets", s.setsRipped, 5),
    row("sets25", "🗺️", "Globetrotter", "Rip packs from 25 different sets", s.setsRipped, 25),
    row("eras4", "⏳", "Time Traveler", "Rip packs from 4 different eras", s.erasRipped, 4),
    row("era_master", "🌍", "Era Master", "Pull a holo from every era", s.eraHoloCount, s.eraTotal || 1),
    row("vintage", "📜", "Vintage Vibes", "Open a Base Set–era or e-Card pack", s.vintage ? 1 : 0, 1),
    row("pocket", "📱", "Going Digital", "Open a TCG Pocket pack", s.pocket ? 1 : 0, 1),
    row("first_sale", "🤝", "First Sale", "Sell your first card", s.soldCount, 1),
    row("bulk_seller", "🧺", "Bulk Seller", "Sell 10+ cards in one bulk sale", s.bestBulkSale, 10),
    row("sold100", "🏷️", "Card Flipper", "Sell $100 of cards", s.totalSold, 100, moneyFmt),
    row("sold1000", "🏦", "Market Mogul", "Sell $1,000 of cards", s.totalSold, 1000, moneyFmt),
    row("showcase32", "🖼️", "Full Showcase", "Fill all 32 Showcase slots", s.showcaseCount, 32),
    row("streak3", "🔥", "On a Roll", "Spin the wheel 3 days in a row", s.bestStreak, 3),
    row("streak7", "🗓️", "Weekly Ritual", "Spin the wheel 7 days in a row", s.bestStreak, 7),
    row("streak14", "📅", "Fortnight Faithful", "Spin the wheel 14 days in a row", s.bestStreak, 14),
    row("wheel500", "🎡", "Wheel of Fortune", "Land the $500 wheel jackpot", s.jackpots, 1),
    row("lvl5", "⭐", "Level 5", "Reach trainer level 5", s.level, 5),
    row("lvl10", "🌟", "Level 10", "Reach trainer level 10", s.level, 10),
    row("lvl20", "🏅", "Champion", "Reach trainer level 20", s.level, 20),
    row("nw250", "💰", "Serious Collector", "Reach $250 net worth", s.netWorth, 250, moneyFmt),
    row("nw1000", "🐋", "Vintage Whale", "Reach $1,000 net worth", s.netWorth, 1000, moneyFmt),
    row("enc1", "❗", "Wild Encounter", "Meet your first random encounter", s.encounters, 1),
    row("enc8", "🧳", "Seasoned Adventurer", "Handle 8 encounters", s.encounters, 8),
    row("quest1", "📝", "Daily Duty", "Clear all three daily quests", s.questDays, 1),
    row("quest7", "🎖️", "Dedicated", "Clear all daily quests on 7 days", s.questDays, 7),
  ];
}

/* Set-completion rows for every set the player has started. `pulledBySet`
   maps setId -> iterable of unique card ids EVER pulled (sold cards still
   count — progress never goes backwards). Sorted closest-to-done first. */
export function setCompletionRows(sets, pulledBySet) {
  const out = [];
  for (const set of sets || []) {
    const pulled = pulledBySet && pulledBySet[set.id];
    const have = pulled ? new Set(pulled).size : 0;
    if (!have || !set.total) continue;
    out.push({ ...row("set:" + set.id, "🧩", set.name, "Complete the set", have, set.total), setId: set.id });
  }
  return out.sort((a, b) => b.pct - a.pct || b.current - a.current || a.name.localeCompare(b.name));
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOProgress = { TEST_ACCOUNT, isTestUnlimited, registrationDecision, saveDecision,
                         clampPct, achievementRows, setCompletionRows };
}
