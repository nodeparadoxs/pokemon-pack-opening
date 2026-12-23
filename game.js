/* Adventure Mode game layer — trainer levels, daily quests, achievements,
   daily-wheel streaks, random encounters and Lucky Charms.

   Everything lives in adventure.game (inside the existing ppo-adventure-v1
   localStorage object), so it ships with the same save, reset and
   leaderboard-sanity rules as the rest of Adventure. Cash rewards are kept
   deliberately small (the daily wheel stays the income engine); progression
   is mostly XP, titles, badges and Lucky Charms. Loaded after app.js and
   called through the global Game object (guarded with typeof in app.js). */
"use strict";
const Game = (() => {
  /* ---------- state ---------- */
  function S() {
    const a = adventure;
    const s = a.game || (a.game = {});
    if (typeof s.xp !== "number") s.xp = 0;
    if (typeof s.streak !== "number") s.streak = 0;
    if (typeof s.bestStreak !== "number") s.bestStreak = 0;
    if (!("lastSpinKey" in s)) s.lastSpinKey = null;
    if (typeof s.charms !== "number") s.charms = 0;
    if (!("charmArmed" in s)) s.charmArmed = false;
    if (!s.ach) s.ach = {};
    if (!s.stats) s.stats = {};
    const st = s.stats;
    for (const k of ["holo", "ultra", "firstEd", "encounters", "questsDone", "questDays", "charmsUsed", "jackpots",
                     "godPacks", "sales", "bestBulkSale"]) if (typeof st[k] !== "number") st[k] = 0;
    if (!st.chase || typeof st.chase !== "object") st.chase = {};
    if (!st.eraHolo || typeof st.eraHolo !== "object") st.eraHolo = {};
    for (const k of ["maxVal", "bestProfit"]) if (typeof st[k] !== "number") st[k] = 0;
    if (!Array.isArray(st.sets)) st.sets = [];
    if (!s.eras) s.eras = {};
    if (!Array.isArray(s.hist)) s.hist = [];
    if (!Array.isArray(s.xpPacks)) s.xpPacks = [];
    if (typeof s.sinceEnc !== "number") s.sinceEnc = 0;
    if (typeof s.sinceHolo !== "number") s.sinceHolo = 0;
    if (typeof s.sinceUltra !== "number") s.sinceUltra = 0;
    return s;
  }
  const CHARM_CAP = 5;
  let lastReport = null;

  /* ---------- levels ---------- */
  const needFor = (lvl) => 100 + 60 * (lvl - 1);
  function levelInfo(xp = S().xp) {
    let lvl = 1, rem = xp;
    while (rem >= needFor(lvl)) { rem -= needFor(lvl); lvl++; }
    return { lvl, into: rem, need: needFor(lvl), pct: Math.round((rem / needFor(lvl)) * 100) };
  }
  const TITLES = [[1, "Rookie Trainer"], [3, "Youngster"], [5, "Pack Hunter"], [8, "Card Collector"], [12, "Gym Challenger"],
    [16, "Elite Collector"], [20, "Champion"], [30, "Pokémon Master"]];
  function titleFor(lvl) { let t = TITLES[0][1]; for (const [l, n] of TITLES) if (lvl >= l) t = n; return t; }
  function titleLine() { const li = levelInfo(); return "Lv " + li.lvl + " · " + titleFor(li.lvl); }

  /* ---------- reporting ---------- */
  function newReport(packId) { return { packId, xp: 0, lines: [], levelUps: [], ach: [], quests: [], t: Date.now() }; }
  function gameToast(icon, title, text, kind) {
    let box = document.getElementById("game-toasts");
    if (!box) {
      box = document.createElement("div");
      box.id = "game-toasts"; box.setAttribute("aria-live", "polite"); box.setAttribute("role", "status");
      document.body.appendChild(box);
    }
    const el = document.createElement("div");
    el.className = "game-toast " + (kind || "");
    el.innerHTML = `<span class="gt-icon" aria-hidden="true">${icon}</span><div><b>${esc(title)}</b><span>${esc(text)}</span></div>`;
    box.appendChild(el);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 400); }, 4600);
  }
  function gainCash(n) { adventure.balance = Math.max(0, adventure.balance + n); }
  function gainXP(n, rep, why) {
    const s = S();
    const before = levelInfo().lvl;
    s.xp += n;
    if (rep) { rep.xp += n; if (why) rep.lines.push(["xp", "+" + n + " XP — " + why]); }
    const after = levelInfo().lvl;
    for (let l = before + 1; l <= after; l++) {
      const cash = Math.min(15, 2 + l);
      gainCash(cash);
      let charm = false;
      if (l % 5 === 0 && s.charms < CHARM_CAP) { s.charms++; charm = true; }
      if (l % 5 === 0 && typeof syncLevelBonusSpins === "function") setTimeout(syncLevelBonusSpins, 0); // every 5 levels: +1 bonus wheel spin
      const lu = { lvl: l, title: titleFor(l), cash, charm };
      if (rep) rep.levelUps.push(lu); else announceLevel(lu);
    }
  }
  function announceLevel(lu) {
    gameToast("⭐", "Level " + lu.lvl + " — " + lu.title, "+" + money0(lu.cash) + (lu.charm ? " and a Lucky Charm!" : ""), "level");
    chime(3); buzz([20, 40, 20, 40, 60]);
    if (typeof confetti === "function" && !REDUCED_MOTION) confetti();
  }
  function announceAch(a) {
    gameToast(a.icon, "Achievement: " + a.name, a.desc, "ach");
    chime(2);
  }
  function announceQuest(q) {
    gameToast("✅", "Quest complete", questText(q) + " · +" + money0(questReward(q).cash) + " · +" + questReward(q).xp + " XP", "quest");
    chime(1);
  }
  function emit(rep, kind, payload) {
    if (rep) { rep[kind].push(payload); return; }
    if (kind === "ach") announceAch(payload);
    else if (kind === "quests") announceQuest(payload);
  }

  /* ---------- daily quests ---------- */
  function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) { let a = seed; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const QUEST_TYPES = {
    packs: { goals: [2, 3], text: (g) => "Open " + g + " pack" + (g > 1 ? "s" : ""), cash: (g) => g * 2, xp: (g) => 30 * g },
    sets: { goals: [2], text: (g) => "Rip packs from " + g + " different sets", cash: () => 5, xp: () => 70 },
    spend: { goals: [20, 40], text: (g) => "Spend " + money0(g) + " on packs", cash: (g) => (g >= 40 ? 8 : 5), xp: (g) => g * 2 },
    holo: { goals: [1], text: () => "Pull a holo rare or better", cash: () => 5, xp: () => 60 },
    ultra: { goals: [1], text: () => "Pull an ultra rare, illustration rare or better", cash: () => 10, xp: () => 150 },
    value: { goals: [3, 5, 10], text: (g) => "Pull a single card worth " + money0(g) + "+", cash: (g) => (g >= 10 ? 8 : g >= 5 ? 5 : 3), xp: (g) => g * 8 },
    fresh: { goals: [4, 6], text: (g) => "Add " + g + " new cards to your collection", cash: (g) => g, xp: (g) => g * 12 },
    sell: { goals: [3, 5], text: (g) => "Sell " + g + " cards", cash: (g) => g, xp: (g) => g * 8 },
    spin: { goals: [1], text: () => "Spin the daily wheel", cash: () => 2, xp: () => 30 },
  };
  function questText(q) { return QUEST_TYPES[q.t].text(q.goal); }
  function questReward(q) { return { cash: QUEST_TYPES[q.t].cash(q.goal), xp: QUEST_TYPES[q.t].xp(q.goal) }; }
  function ensureQuests() {
    const s = S();
    const day = localDateKey();
    if (s.quests && s.quests.day === day) return s.quests;
    const r = rng(hash("ppo-quests-" + day));
    const pool = Object.keys(QUEST_TYPES).filter((k) => !(k === "spin" && adventure.lastSpin === day) && !(k === "ultra" && r() < 0.5));
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const list = pool.slice(0, 3).map((t) => {
      const goals = QUEST_TYPES[t].goals;
      return { t, goal: goals[Math.floor(r() * goals.length)], p: 0, done: false, sets: [] };
    });
    s.quests = { day, list, bonus: false };
    saveAdventure();
    return s.quests;
  }
  function bump(rep, type, amount, extra) {
    const qs = ensureQuests();
    for (const q of qs.list) {
      if (q.done || q.t !== type) continue;
      if (type === "sets") { if (extra && !q.sets.includes(extra)) { q.sets.push(extra); q.p = q.sets.length; } }
      else q.p = Math.min(q.goal, q.p + amount);
      if (q.p >= q.goal) completeQuest(q, rep);
    }
  }
  function completeQuest(q, rep) {
    const s = S();
    q.done = true; q.p = q.goal;
    const rw = questReward(q);
    gainCash(rw.cash); gainXP(rw.xp, rep, null);
    s.stats.questsDone++;
    emit(rep, "quests", q);
    const qs = s.quests;
    if (!qs.bonus && qs.list.every((x) => x.done)) {
      qs.bonus = true; s.stats.questDays++;
      gainCash(10); gainXP(100, rep, null);
      let charm = false;
      if (s.charms < CHARM_CAP) { s.charms++; charm = true; }
      const line = ["bonus", "All daily quests clear — +$10, +100 XP" + (charm ? ", +1 Lucky Charm" : "")];
      if (rep) rep.lines.push(line); else gameToast("🏆", "Daily quests cleared", "+$10 · +100 XP" + (charm ? " · Lucky Charm" : ""), "quest");
    }
  }

  /* ---------- achievements ---------- */
  const A = [
    { id: "first_pack", icon: "🎴", name: "First Rip", desc: "Open your first Adventure pack", xp: 50, test: () => adventure.packsOpened >= 1 },
    { id: "packs_10", icon: "📦", name: "Pack Rat", desc: "Open 10 packs", xp: 100, cash: 5, test: () => adventure.packsOpened >= 10 },
    { id: "packs_50", icon: "🗃️", name: "Booster Addict", desc: "Open 50 packs", xp: 250, cash: 15, test: () => adventure.packsOpened >= 50 },
    { id: "packs_100", icon: "💯", name: "Centurion", desc: "Open 100 packs", xp: 500, cash: 25, charm: 1, test: () => adventure.packsOpened >= 100 },
    { id: "packs_500", icon: "🏭", name: "Pack Factory", desc: "Open 500 packs", xp: 1000, cash: 50, charm: 1, test: () => adventure.packsOpened >= 500 },
    { id: "holo_25", icon: "🌟", name: "Holo Hoarder", desc: "Pull 25 holos", xp: 200, cash: 10, test: () => S().stats.holo >= 25 },
    { id: "holo_100", icon: "🔆", name: "Holo Vault", desc: "Pull 100 holos", xp: 500, cash: 25, test: () => S().stats.holo >= 100 },
    { id: "val50", icon: "💸", name: "Serious Hit", desc: "Pull a card worth $50+", xp: 175, cash: 10, test: () => S().stats.maxVal >= 50 },
    { id: "chase_mew", icon: "🎬", name: "Movie Theater Mew", desc: "Pull Ancient Mew from the Promo Vault", xp: 300, cash: 20, test: () => !!S().stats.chase.ancientMew },
    { id: "chase_surfing", icon: "🏄", name: "Surf's Up", desc: "Pull Surfing Pikachu", xp: 200, cash: 10, test: () => !!S().stats.chase.surfingPikachu },
    { id: "chase_zard", icon: "🔥", name: "The Charizard", desc: "Pull Base Set Charizard", xp: 500, cash: 40, charm: 1, test: () => !!S().stats.chase.baseCharizard },
    { id: "god_pack", icon: "🙏", name: "God Pack", desc: "Open a pack where every card is worth $10+", xp: 400, cash: 25, test: () => S().stats.godPacks >= 1 },
    { id: "era_master", icon: "🌍", name: "Era Master", desc: "Pull a holo from every era", xp: 600, cash: 40, charm: 1, test: () => ERAS.filter(([id]) => id !== "promo").every(([id]) => S().stats.eraHolo[id]) },
    { id: "first_sale", icon: "🤝", name: "First Sale", desc: "Sell your first card", xp: 50, test: () => S().stats.sales >= 1 || adventure.totalSold > 0 },
    { id: "bulk_seller", icon: "🧺", name: "Bulk Seller", desc: "Sell 10+ cards in one bulk sale", xp: 150, cash: 10, test: () => S().stats.bestBulkSale >= 10 },
    { id: "showcase32", icon: "🖼️", name: "Full Showcase", desc: "Fill all 32 Showcase slots", xp: 250, cash: 15, test: () => typeof top32Cards === "function" && top32Cards().length >= 32 },
    { id: "streak14", icon: "📅", name: "Fortnight Faithful", desc: "Spin the wheel 14 days in a row", xp: 400, cash: 25, charm: 1, test: () => S().bestStreak >= 14 },
    { id: "holo", icon: "✨", name: "Holo Hunter", desc: "Pull a holo rare or better", xp: 50, test: () => S().stats.holo >= 1 },
    { id: "ultra", icon: "🌈", name: "Secret Hunter", desc: "Pull an ultra rare / illustration rare or better", xp: 150, cash: 10, test: () => S().stats.ultra >= 1 },
    { id: "val25", icon: "💵", name: "Nice Hit", desc: "Pull a card worth $25+", xp: 100, cash: 5, test: () => S().stats.maxVal >= 25 },
    { id: "val100", icon: "💎", name: "Big Hit", desc: "Pull a card worth $100+", xp: 250, cash: 15, test: () => S().stats.maxVal >= 100 },
    { id: "val500", icon: "👑", name: "Jackpot Pull", desc: "Pull a card worth $500+", xp: 600, cash: 50, charm: 1, test: () => S().stats.maxVal >= 500 },
    { id: "first_ed", icon: "1️⃣", name: "First Edition!", desc: "Pull a 1st Edition card", xp: 100, test: () => S().stats.firstEd >= 1 },
    { id: "profit", icon: "📈", name: "In the Black", desc: "Pull a pack worth $20+ more than you paid", xp: 120, cash: 5, test: () => S().stats.bestProfit >= 20 },
    { id: "sets5", icon: "🧭", name: "Explorer", desc: "Rip packs from 5 different sets", xp: 100, test: () => S().stats.sets.length >= 5 },
    { id: "sets25", icon: "🗺️", name: "Globetrotter", desc: "Rip packs from 25 different sets", xp: 300, cash: 20, test: () => S().stats.sets.length >= 25 },
    { id: "eras4", icon: "⏳", name: "Time Traveler", desc: "Rip packs from 4 different eras", xp: 200, cash: 10, test: () => Object.keys(S().eras).length >= 4 },
    { id: "vintage", icon: "📜", name: "Vintage Vibes", desc: "Open a Base Set–era or e-Card pack", xp: 150, cash: 10, test: () => ["base", "gym", "neo", "lc", "ecard"].some((e) => S().eras[e]) },
    { id: "pocket", icon: "📱", name: "Going Digital", desc: "Open a TCG Pocket pack", xp: 50, test: () => !!S().eras.tcgp },
    { id: "sold100", icon: "🏷️", name: "Card Flipper", desc: "Sell $100 of cards", xp: 100, test: () => adventure.totalSold >= 100 },
    { id: "sold1000", icon: "🏦", name: "Market Mogul", desc: "Sell $1,000 of cards", xp: 300, cash: 25, test: () => adventure.totalSold >= 1000 },
    { id: "streak3", icon: "🔥", name: "On a Roll", desc: "Spin the wheel 3 days in a row", xp: 100, test: () => S().bestStreak >= 3 },
    { id: "streak7", icon: "🗓️", name: "Weekly Ritual", desc: "Spin the wheel 7 days in a row", xp: 250, charm: 1, test: () => S().bestStreak >= 7 },
    { id: "wheel500", icon: "🎡", name: "Wheel of Fortune", desc: "Land the $500 wheel jackpot", xp: 200, test: () => S().stats.jackpots >= 1 },
    { id: "lvl5", icon: "⭐", name: "Level 5", desc: "Reach trainer level 5", xp: 0, cash: 5, test: () => levelInfo().lvl >= 5 },
    { id: "lvl10", icon: "🌟", name: "Level 10", desc: "Reach trainer level 10", xp: 0, cash: 15, test: () => levelInfo().lvl >= 10 },
    { id: "lvl20", icon: "🏅", name: "Champion", desc: "Reach trainer level 20", xp: 0, cash: 40, test: () => levelInfo().lvl >= 20 },
    { id: "nw250", icon: "💰", name: "Serious Collector", desc: "Reach $250 net worth", xp: 100, test: () => adventureNetWorth() >= 250 },
    { id: "nw1000", icon: "🐋", name: "Vintage Whale", desc: "Reach $1,000 net worth", xp: 400, cash: 25, test: () => adventureNetWorth() >= 1000 },
    { id: "enc1", icon: "❗", name: "Wild Encounter", desc: "Meet your first random encounter", xp: 50, test: () => S().stats.encounters >= 1 },
    { id: "enc8", icon: "🧳", name: "Seasoned Adventurer", desc: "Handle 8 encounters", xp: 200, charm: 1, test: () => S().stats.encounters >= 8 },
    { id: "quest1", icon: "📝", name: "Daily Duty", desc: "Clear all three daily quests", xp: 100, test: () => S().stats.questDays >= 1 },
    { id: "quest7", icon: "🎖️", name: "Dedicated", desc: "Clear all daily quests on 7 days", xp: 400, cash: 25, charm: 1, test: () => S().stats.questDays >= 7 },
  ];
  function evaluate(rep) {
    const s = S();
    let again = true, guard = 0;
    while (again && guard++ < 5) { // unlocking can raise XP/level and unlock more
      again = false;
      for (const a of A) {
        if (s.ach[a.id] || !a.test()) continue;
        s.ach[a.id] = Date.now();
        if (a.cash) gainCash(a.cash);
        if (a.charm && s.charms < CHARM_CAP) s.charms += a.charm;
        if (a.xp) gainXP(a.xp, rep, null);
        emit(rep, "ach", a);
        again = true;
      }
    }
  }

  /* ---------- events from the game ---------- */
  function onPack(set, pulls, packId, price, charmUsed) {
    const s = S();
    if (s.xpPacks.includes(packId)) return; // idempotent
    s.xpPacks = [...s.xpPacks, packId].slice(-100);
    const rep = newReport(packId);
    lastReport = rep;
    const st = s.stats;
    if (charmUsed) { s.charms = Math.max(0, s.charms - 1); s.charmArmed = false; st.charmsUsed++; rep.lines.push(["charm", "Lucky Charm used — the better of two packs"]); }
    let xp = 20 + Math.min(30, Math.round(Math.sqrt(Math.max(0, price)) * 3));
    let holo = 0, ultra = 0, fresh = 0, total = 0, best = null;
    for (const p of pulls) {
      const t = tier(p.card.rarity);
      const v = cardValue(p.price, p.card.rarity, set.serie);
      total += sellValue(p.price, p.card.rarity);
      if (p.isNew) { fresh++; xp += 3; }
      if (t >= 78 || p.finish === "holo") { holo++; xp += 8; } // any holo counts: vintage, McDonald's and promo holos too
      if (t >= 92) ultra++;
      if (p.firstEdition) st.firstEd++;
      if (v >= 500) xp += 200; else if (v >= 100) xp += 75; else if (v >= 20) xp += 25;
      if (!best || v > best.v) best = { name: p.card.name, v };
      if (v > st.maxVal) st.maxVal = v;
    }
    st.holo += holo; st.ultra += ultra;
    if (holo) st.eraHolo[set.serie] = true;
    for (const p of pulls) {
      if (p.card.id === "miscp-001") st.chase.ancientMew = true;
      if (p.card.id === "basep-28") st.chase.surfingPikachu = true;
      if (p.card.id === "base1-4") st.chase.baseCharizard = true;
    }
    if (pulls.length >= 5 && pulls.every((p) => cardValue(p.price, p.card.rarity, set.serie) >= 10)) st.godPacks++;
    s.sinceHolo = holo ? 0 : s.sinceHolo + 1;
    s.sinceUltra = ultra ? 0 : s.sinceUltra + 1;
    if (!st.sets.includes(set.id)) st.sets.push(set.id);
    s.eras[set.serie] = true;
    st.bestProfit = Math.max(st.bestProfit, total - price);
    s.hist.unshift({ t: Date.now(), set: set.name, paid: price, value: total, best: best ? best.name : "", bv: best ? best.v : 0 });
    s.hist = s.hist.slice(0, 40);
    gainXP(xp, rep, "pack opened" + (fresh ? ", " + fresh + " new" : "") + (holo ? ", " + holo + " holo+" : ""));
    bump(rep, "packs", 1);
    bump(rep, "sets", 1, set.id);
    bump(rep, "spend", price);
    if (holo) bump(rep, "holo", 1);
    if (ultra) bump(rep, "ultra", 1);
    if (fresh) bump(rep, "fresh", fresh);
    // value quests carry their own dollar threshold
    ensureQuests().list.forEach((q) => { if (q.t === "value" && !q.done && best && best.v >= q.goal) { q.p = q.goal; completeQuest(q, rep); } });
    s.sinceEnc++;
    evaluate(rep);
    saveAdventure();
  }
  function onSell(count, total) {
    lastSellAt = Date.now(); cancelEncounter(); // selling must never be interrupted by a popup
    const s = S();
    s.stats.sales += count;
    if (count > s.stats.bestBulkSale) s.stats.bestBulkSale = count;
    void total;
    ensureQuests();
    gainXP(Math.min(20, count), null, null);
    bump(null, "sell", count);
    evaluate(null);
    saveAdventure();
    void s;
  }
  function onSpin(value) {
    const s = S();
    const today = localDateKey();
    if (s.lastSpinKey === today) return;
    const y = new Date(); y.setDate(y.getDate() - 1);
    s.streak = s.lastSpinKey === localDateKey(y) ? s.streak + 1 : 1;
    s.bestStreak = Math.max(s.bestStreak, s.streak);
    s.lastSpinKey = today;
    if (value >= 500) s.stats.jackpots++;
    ensureQuests();
    gainXP(15 + Math.min(s.streak, 7) * 5, null, null);
    let note = "";
    if (s.streak % 7 === 0) { gainCash(25); if (s.charms < CHARM_CAP) s.charms++; note = "7-day streak bonus: +$25 and a Lucky Charm!"; }
    else if (s.streak === 3) { gainCash(10); note = "3-day streak bonus: +$10!"; }
    if (s.streak > 1) gameToast("🔥", s.streak + "-day wheel streak", note || "Keep it going tomorrow for bigger bonuses.", "streak");
    if (note) chime(3);
    bump(null, "spin", 1);
    evaluate(null);
    saveAdventure();
    updateStatsChip();
    renderAdventure(false);
  }

  /* ---------- Lucky Charm ---------- */
  function charmArmed(set) { const s = S(); return s.charms > 0 && s.charmArmed && set.id !== "promovault"; }
  function packScore(pulls) {
    let top = 0, sum = 0;
    for (const p of pulls) { const t = tier(p.card.rarity); top = Math.max(top, t); sum += t * t / 100; }
    return top * 1000 + sum;
  }
  function betterPack(a, b) { return packScore(b) > packScore(a) ? b : a; }
  function afterShowPack(set) {
    const s = S();
    const old = document.getElementById("charm-chip");
    if (old) old.remove();
    if (playMode !== "adventure" || s.charms < 1 || set.id === "promovault" || packState.phase !== "sealed") return;
    const b = document.createElement("button");
    b.id = "charm-chip"; b.className = "btn secondary charm-chip"; b.type = "button";
    const paint = () => {
      b.setAttribute("aria-pressed", s.charmArmed ? "true" : "false");
      b.classList.toggle("armed", !!s.charmArmed);
      b.innerHTML = "🍀 Lucky Charm ×" + s.charms + " · " + (s.charmArmed ? "ARMED" : "off");
      b.title = "Rolls two packs and keeps the one with the better hit. Uses one charm when you rip.";
    };
    paint();
    b.addEventListener("click", () => { s.charmArmed = !s.charmArmed; saveAdventure(); paint(); crinkle(0.4, 0.06); });
    $("#stage-actions").appendChild(b);
  }

  /* ---------- random encounters ---------- */
  const rand100 = () => Math.random() * 100;
  const ENCOUNTERS = [
    { id: "pikachu", icon: "⚡", title: "A wild Pikachu appears!", text: "It crackles out of the empty wrapper and stares at your pile of cards.",
      choices: [
        { label: "Pet it", run: () => ({ msg: "It purrs happily and leaves you a coin.", cash: 3, xp: 25 }) },
        { label: "Share a berry", run: () => rand100() < 50 ? ({ msg: "Pikachu leaves a shiny gift behind!", cash: 12, xp: 30 }) : ({ msg: "It munches the berry and wanders off, content.", xp: 15 }) },
        { label: "Let it go", pass: true, run: () => ({ msg: "Pikachu scampers away.", xp: 5 }) } ] },
    { id: "rocket", icon: "🅡", title: "Team Rocket ambush!", text: "“Hand over your best pull!” A grunt blocks the road.",
      choices: [
        { label: "Battle! (55% win)", run: () => rand100() < 55 ? ({ msg: "You win! The grunt drops $18 in the scuffle.", cash: 18, xp: 50 }) : ({ msg: "You lose the scuffle and drop $8.", cash: -8, xp: 15 }) },
        { label: "Run away", pass: true, run: () => ({ msg: "You escape, a little out of breath.", xp: 5 }) } ] },
    { id: "merchant", icon: "🧳", title: "Traveling merchant", text: "“Psst. A Lucky Charm for $12 — rolls two packs and keeps the better one.”",
      ok: () => S().charms < CHARM_CAP,
      choices: [
        { label: "Buy for $12", need: 12, run: () => ({ msg: "Deal! A Lucky Charm joins your bag.", cash: -12, charm: 1, xp: 10 }) },
        { label: "Not today", pass: true, run: () => ({ msg: "The merchant shrugs and moves on.", xp: 5 }) } ] },
    { id: "oak", icon: "🔬", title: "Professor Oak's lab", text: "“Fascinating — duplicates! I'll pay a research bonus for one.”",
      ok: () => dupes().length > 0,
      choices: [
        { label: "Donate cheapest duplicate", run: () => {
            const d = dupes().sort((a, b) => sellValue(a.price, a.rarity) - sellValue(b.price, b.rarity))[0];
            if (!d) return { msg: "No duplicates left to donate.", xp: 5 };
            const bonus = Math.min(10, Math.round(sellValue(d.price, d.rarity) * 0.25) + 2);
            const v = sellAdventureCards([d]);
            return { msg: "Sold " + d.name + " for " + money(v) + " plus a " + money0(bonus) + " research bonus.", cash: bonus, xp: 40 }; } },
        { label: "Keep them", pass: true, run: () => ({ msg: "Oak nods politely.", xp: 5 }) } ] },
    { id: "dig", icon: "🌿", title: "Something shiny in the grass", text: "A glint under the tall grass catches your eye.",
      choices: [
        { label: "Dig it up", run: () => { const r = rand100(); return r < 50 ? { msg: "A few coins!", cash: 5, xp: 15 } : r < 80 ? { msg: "A wad of bills!", cash: 10, xp: 20 } : r < 95 ? { msg: "A real treasure!", cash: 25, xp: 40 } : { msg: "A Lucky Charm!", charm: 1, xp: 40 }; } },
        { label: "Ignore it", pass: true, run: () => ({ msg: "You walk on.", xp: 5 }) } ] },
    { id: "rival", icon: "🥊", title: "Your rival challenges you!", text: "“Let's see whose collection is stronger!” Higher levels win more often.",
      choices: [
        { label: "Accept", run: () => { const odds = 40 + Math.min(30, levelInfo().lvl * 2); return rand100() < odds ? { msg: "Victory! Your rival pays up.", cash: 20, xp: 60 } : { msg: "You lose this time — but you learned a lot.", xp: 20 }; } },
        { label: "Decline", pass: true, run: () => ({ msg: "Your rival smirks.", xp: 5 }) } ] },
  ];
  function dupes() {
    const seen = new Set(), out = [];
    for (const c of adventure.cards) { if (seen.has(c.id)) out.push(c); else seen.add(c.id); }
    return out;
  }
  function modalEl() {
    let m = document.getElementById("game-modal");
    if (!m) {
      m = document.createElement("div");
      m.id = "game-modal"; m.hidden = true;
      m.innerHTML = '<div class="gm-backdrop" data-gm-dismiss></div><div class="gm-card" role="dialog" aria-modal="true" aria-labelledby="gm-title"><div id="gm-body"></div></div>';
      document.body.appendChild(m);
      // tapping outside the card always gets you out (same as Escape / passing)
      m.addEventListener("click", (e) => { if (e.target.closest("[data-gm-dismiss]") && m._esc) m._esc(); });
    }
    return m;
  }
  function openModal(html, onEsc) {
    const m = modalEl();
    $("#gm-body").innerHTML = html;
    m.hidden = false;
    m._esc = onEsc;
    const first = m.querySelector("button:not([disabled])"); if (first) first.focus();
    document.body.classList.add("modal-open");
  }
  function closeModal() { const m = modalEl(); m.hidden = true; m._esc = null; document.body.classList.remove("modal-open"); }
  document.addEventListener("keydown", (e) => {
    const m = document.getElementById("game-modal");
    if (!m || m.hidden) return;
    if (e.key === "Escape" && m._esc) { e.preventDefault(); m._esc(); }
    if (e.key === "Tab") {
      const btns = [...m.querySelectorAll("button:not([disabled])")];
      if (!btns.length) return;
      const i = btns.indexOf(document.activeElement);
      e.preventDefault();
      btns[(i + (e.shiftKey ? -1 : 1) + btns.length) % btns.length].focus();
    }
  });
  function applyResult(res) {
    const s = S();
    if (res.cash) gainCash(res.cash);
    if (res.charm && s.charms < CHARM_CAP) s.charms += res.charm;
    if (res.xp) gainXP(res.xp, null, null);
    s.stats.encounters++;
    evaluate(null);
    saveAdventure(); updateStatsChip(); renderAdventure(false);
  }
  function showEncounter(ev) {
    const s = S();
    s.sinceEnc = 0; saveAdventure();
    const choose = (c) => {
      const res = c.run();
      applyResult(res);
      const bits = [];
      if (res.cash) bits.push((res.cash > 0 ? "+" : "−") + money0(Math.abs(res.cash)));
      if (res.xp) bits.push("+" + res.xp + " XP");
      if (res.charm) bits.push("+1 Lucky Charm");
      openModal('<div class="gm-icon" aria-hidden="true">' + ev.icon + '</div><h3 id="gm-title">' + esc(ev.title) + '</h3><p>' + esc(res.msg) + '</p><p class="gm-bits">' + esc(bits.join(" · ")) + '</p><button class="btn" id="gm-ok">Continue</button>', closeModal);
      $("#gm-ok").addEventListener("click", closeModal);
      if (res.cash > 0 || res.charm) chime(2);
    };
    const pass = ev.choices.find((c) => c.pass) || ev.choices[ev.choices.length - 1];
    openModal('<div class="gm-icon" aria-hidden="true">' + ev.icon + '</div><p class="eyebrow">Random encounter</p><h3 id="gm-title">' + esc(ev.title) + '</h3><p>' + esc(ev.text) + '</p><div class="gm-choices">' +
      ev.choices.map((c, i) => '<button class="btn' + (c.pass ? " secondary" : "") + '" data-ch="' + i + '"' + (c.need && adventure.balance < c.need ? " disabled" : "") + '>' + esc(c.label) + '</button>').join("") + '</div>', () => choose(pass));
    document.querySelectorAll("#gm-body [data-ch]").forEach((b) => b.addEventListener("click", () => choose(ev.choices[+b.dataset.ch])));
    chime(1); buzz([12, 30, 12]);
  }
  let encTimer = null, lastSellAt = 0;
  function cancelEncounter() { if (encTimer) { clearTimeout(encTimer); encTimer = null; } }
  function maybeEncounter(packId) {
    const s = S();
    if (s.encPack === packId) return;
    if (Date.now() - lastSellAt < 8000) return; // never right after a sale
    s.encPack = packId;
    const due = s.sinceEnc >= 6 || (s.sinceEnc >= 2 && Math.random() < 0.3) || (s.stats.encounters === 0 && adventure.packsOpened >= 3);
    if (!due) return;
    const pool = ENCOUNTERS.filter((e) => !e.ok || e.ok());
    const ev = pool[Math.floor(Math.random() * pool.length)];
    cancelEncounter();
    encTimer = setTimeout(() => {
      encTimer = null;
      if (!packState || packState.id !== packId || packState.phase !== "summary") return;
      if (Date.now() - lastSellAt < 8000) return;            // a sell flow started meanwhile
      if (document.body.classList.contains("modal-open")) return;
      if (document.hidden || !(document.getElementById("view-rip") || {classList:{contains:()=>true}}).classList.contains("active")) return;
      showEncounter(ev);
    }, 1100);
  }

  /* ---------- rendering ---------- */
  function renderSummary(summaryEl, packId) {
    const rep = lastReport && lastReport.packId === packId ? lastReport : null;
    if (!summaryEl) return;
    if (rep) {
      lastReport = null;
      const s = S();
      const li = levelInfo();
      const prev = levelInfo(s.xp - rep.xp);
      const before = prev.lvl === li.lvl ? prev.pct : 0;
      const lines = rep.lines.map(([k, t]) => '<li class="gr-' + k + '">' + esc(t) + '</li>');
      for (const l of rep.levelUps) lines.push('<li class="gr-level">⭐ Level ' + l.lvl + ' — ' + esc(l.title) + ' (+' + money0(l.cash) + (l.charm ? ', +1 Lucky Charm' : '') + ')</li>');
      for (const q of rep.quests) lines.push('<li class="gr-quest">✅ Quest: ' + esc(questText(q)) + ' (+' + money0(questReward(q).cash) + ')</li>');
      for (const a of rep.ach) lines.push('<li class="gr-ach">' + a.icon + ' ' + esc(a.name) + ' — ' + esc(a.desc) + '</li>');
      const quests = ensureQuests().list.map((q) => '<span class="gr-q' + (q.done ? " done" : "") + '">' + (q.done ? "✓ " : "") + esc(questText(q)) + (q.done ? "" : " (" + q.p + "/" + q.goal + ")") + '</span>').join("");
      const panel = document.createElement("div");
      panel.className = "game-rewards";
      panel.innerHTML = '<div class="gr-head"><b>Lv ' + li.lvl + ' · ' + esc(titleFor(li.lvl)) + '</b><span>+' + rep.xp + ' XP</span></div>' +
        '<div class="xp-bar"><i style="width:' + before + '%"></i></div><ul>' + lines.join("") + '</ul><div class="gr-quests">' + quests + '</div>';
      const head = summaryEl.querySelector(".pack-total");
      if (head) head.after(panel); else summaryEl.prepend(panel);
      requestAnimationFrame(() => requestAnimationFrame(() => { const bar = panel.querySelector(".xp-bar i"); if (bar) bar.style.width = li.pct + "%"; }));
      for (const l of rep.levelUps) announceLevel(l);
      for (const q of rep.quests) announceQuest(q);
      for (const a of rep.ach) announceAch(a);
    }
    maybeEncounter(packId);
  }

  /* Progress snapshot for shared/progress.js achievementRows(). Chase
     flags also read the ever-pulled binder record, so a chase pulled
     before this tracking existed (or since sold) still counts. */
  function achSnapshot() {
    const s = S(), st = s.stats;
    const pulledHas = (id) => {
      try {
        if (typeof collection !== "undefined" && collection.owned[id]) return true;
        if (adventure.cards.some((c) => c.id === id)) return true;
        if (typeof badges !== "undefined" && badges.pulled)
          return Object.values(badges.pulled).some((ids) => ids && ids.includes(id));
      } catch { /* ignore */ }
      return false;
    };
    return {
      packsOpened: adventure.packsOpened, holo: st.holo, ultra: st.ultra,
      maxVal: st.maxVal, firstEd: st.firstEd, bestProfit: st.bestProfit,
      setsRipped: st.sets.length, erasRipped: Object.keys(s.eras).length,
      eraHoloCount: ERAS.filter(([id]) => id !== "promo" && st.eraHolo[id]).length,
      eraTotal: ERAS.filter(([id]) => id !== "promo").length,
      vintage: ["base", "gym", "neo", "lc", "ecard"].some((e) => s.eras[e]),
      pocket: !!s.eras.tcgp,
      chase: {
        ancientMew: !!st.chase.ancientMew || pulledHas("miscp-001"),
        surfingPikachu: !!st.chase.surfingPikachu || pulledHas("basep-28"),
        baseCharizard: !!st.chase.baseCharizard || pulledHas("base1-4"),
      },
      godPacks: st.godPacks,
      soldCount: st.sales || (adventure.totalSold > 0 ? 1 : 0),
      bestBulkSale: st.bestBulkSale, totalSold: adventure.totalSold,
      showcaseCount: typeof top32Cards === "function" ? top32Cards().length : 0,
      bestStreak: s.bestStreak, jackpots: st.jackpots,
      level: levelInfo().lvl, netWorth: adventureNetWorth(),
      encounters: st.encounters, questDays: st.questDays,
    };
  }
  function achRowHTML(r) {
    return '<div class="ach-row' + (r.done ? " done" : "") + '">' +
      '<span class="ach-row-icon" aria-hidden="true">' + r.icon + '</span>' +
      '<div class="ach-row-main"><b>' + esc(r.name) + (r.done ? ' <span class="ach-done-tag">DONE</span>' : "") + '</b>' +
      '<small>' + esc(r.desc) + '</small>' +
      '<span class="ach-bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + r.target + '" aria-valuenow="' + r.current + '" aria-label="' + esc(r.name) + ' progress"><i style="width:' + r.pct + '%"></i></span></div>' +
      '<span class="ach-row-num">' + esc(r.label) + '<small>' + r.pct + '%</small></span></div>';
  }
  /* Achievements at the top of Adventure: a progress bar for every one,
     plus a bar per started set (ever-pulled, selling never erases it). */
  /* Collapsed by default until the first Adventure pack is opened, so a
     new player's first screen is the hero + wheel, not this wall. The
     toggle is explicit and persisted: once a player chooses, their
     choice sticks (expanded before the first pack, or collapsed after). */
  const ACH_COLLAPSED_KEY = "ppo-ach-collapsed-v1";
  function achCollapsed() {
    try {
      const v = localStorage.getItem(ACH_COLLAPSED_KEY);
      if (v === "1") return true;
      if (v === "0") return false;
    } catch { /* storage blocked: fall through to the default */ }
    return !adventure.packsOpened;
  }
  function renderAchievementsTop() {
    const box = document.getElementById("ach-top");
    if (!box) return;
    if (!window.PPOProgress) { setTimeout(renderAchievementsTop, 300); return; }
    const rows = PPOProgress.achievementRows(achSnapshot());
    const done = rows.filter((r) => r.done).length;
    let setRows = [];
    try {
      const bySet = {};
      const add = (setId, id) => { if (!setId || !id) return; (bySet[setId] = bySet[setId] || new Set()).add(id); };
      if (typeof badges !== "undefined" && badges.pulled)
        for (const [setId, ids] of Object.entries(badges.pulled)) (ids || []).forEach((id) => add(setId, id));
      if (typeof collection !== "undefined")
        for (const [id, o] of Object.entries(collection.owned)) add(o.setId, id);
      for (const c of adventure.cards) add(c.setId, c.id);
      setRows = PPOProgress.setCompletionRows(typeof SETS !== "undefined" ? SETS : [], bySet);
    } catch { setRows = []; }
    const overall = rows.length ? Math.round((done / rows.length) * 100) : 0;
    const collapsed = achCollapsed();
    box.classList.toggle("collapsed", collapsed);
    box.innerHTML =
      '<div class="section-head"><h3>Achievements</h3><span>' + done + ' / ' + rows.length + ' complete</span>' +
      '<button type="button" class="link-btn ach-toggle" id="ach-toggle" aria-expanded="' + !collapsed + '" aria-controls="ach-body">' +
      (collapsed ? "Show ▾" : "Hide ▴") + '</button></div>' +
      '<span class="ach-bar ach-overall"><i style="width:' + overall + '%"></i></span>' +
      '<div class="ach-scroll" id="ach-body"' + (collapsed ? " hidden" : "") + '><div class="ach-rows">' + rows.map(achRowHTML).join("") + '</div>' +
      (setRows.length
        ? '<h4 class="ach-sets-head">Set completion — ever pulled, sold cards still count</h4><div class="ach-rows">' + setRows.map(achRowHTML).join("") + '</div>'
        : '<p class="muted">Rip a pack and your set-completion bars will show up here.</p>') +
      '</div>';
    const toggle = box.querySelector("#ach-toggle");
    if (toggle) toggle.addEventListener("click", () => {
      try { localStorage.setItem(ACH_COLLAPSED_KEY, achCollapsed() ? "0" : "1"); } catch { /* ignore */ }
      renderAchievementsTop();
      const t2 = box.querySelector("#ach-toggle");
      if (t2) t2.focus(); // innerHTML rebuild drops focus; put it back on the toggle
    });
  }

  function render() {
    const box = document.getElementById("adv-game");
    if (!box) return;
    const s = S();
    const li = levelInfo();
    const qs = ensureQuests();
    const today = localDateKey();
    const y = new Date(); y.setDate(y.getDate() - 1);
    const atRisk = s.streak > 0 && s.lastSpinKey === localDateKey(y) && adventure.lastSpin !== today;
    const streakTxt = s.lastSpinKey === today || atRisk ? s.streak : 0;
    const done = qs.list.filter((q) => q.done).length;
    const unlocked = A.filter((a) => s.ach[a.id]).length;
    const eras = ERAS.filter(([id]) => id !== "promo");
    box.innerHTML =
      '<div class="trainer-card"><div class="lvl-badge" aria-label="Level ' + li.lvl + '"><span>LV</span><b>' + li.lvl + '</b></div>' +
      '<div class="tc-main"><div class="tc-title">' + esc(titleFor(li.lvl)) + '</div>' +
      '<div class="xp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + li.need + '" aria-valuenow="' + li.into + '" aria-label="Experience"><i style="width:' + li.pct + '%"></i></div>' +
      '<div class="tc-sub">' + li.into + ' / ' + li.need + ' XP to level ' + (li.lvl + 1) + '</div></div>' +
      '<div class="tc-chips"><span class="chip streak' + (atRisk ? " risk" : "") + '" title="Spin the daily wheel on consecutive days. Bonuses at 3 and 7 days.">🔥 ' + (streakTxt ? streakTxt + '-day streak' : 'Spin today to start a streak') + (atRisk ? " · spin today!" : "") + '</span>' +
      '<span class="chip charm" title="Lucky Charm: rolls two packs and keeps the better hit. Arm it on the Rip tab before you rip.">🍀 ' + s.charms + ' Lucky Charm' + (s.charms === 1 ? "" : "s") + '</span></div></div>' +
      '<div class="game-cols"><section><div class="section-head"><h3>Daily quests</h3><span>' + done + '/' + qs.list.length + ' · resets at midnight</span></div><ul class="quest-list">' +
      qs.list.map((q) => { const rw = questReward(q); return '<li class="quest' + (q.done ? " done" : "") + '"><div class="q-main"><b>' + esc(questText(q)) + '</b><span>' + (q.done ? "Complete" : q.p + " / " + q.goal) + '</span><div class="q-bar"><i style="width:' + Math.round(q.p / q.goal * 100) + '%"></i></div></div><div class="q-reward">+' + money0(rw.cash) + '<small>+' + rw.xp + ' XP</small></div></li>'; }).join("") +
      '</ul><p class="q-bonus' + (qs.bonus ? " got" : "") + '">' + (qs.bonus ? "✓ Bonus claimed: +$10, +100 XP, +1 Lucky Charm" : "Clear all three: +$10, +100 XP and a Lucky Charm") + '</p></section>' +
      '<section><div class="section-head"><h3>Era passport</h3><span>' + eras.filter(([id]) => s.eras[id]).length + '/' + eras.length + ' stamped</span></div><div class="passport">' +
      eras.map(([id, name]) => '<span class="stamp' + (s.eras[id] ? " got" : "") + '" title="' + esc(name) + '">' + esc(name) + '</span>').join("") + '</div>' +
      '<div class="drought"><span>Packs since last holo+: <b>' + s.sinceHolo + '</b></span><span>since last ultra/illustration rare: <b>' + s.sinceUltra + '</b></span></div></section></div>' +
      '<p class="muted ach-pointer">🏆 ' + unlocked + ' / ' + A.length + ' achievements unlocked — progress bars are at the top of this tab.</p>' +
      '<details class="ach-wrap"><summary><h3>Pack log</h3><span>' + s.hist.length + ' recent</span></summary>' +
      (s.hist.length ? '<ul class="hist">' + s.hist.slice(0, 12).map((h) => { const d = h.value - h.paid; return '<li><b>' + esc(h.set) + '</b><span>paid ' + money(h.paid) + ' · worth ' + money(h.value) + '</span><em class="' + (d >= 0 ? "gain" : "loss") + '">' + (d >= 0 ? "+" : "−") + money(Math.abs(d)) + '</em></li>'; }).join("") + '</ul>' : '<p class="muted">Open an Adventure pack to start your log.</p>') + '</details>';
  }

  return { render, renderAchievementsTop, achCollapsed, achSnapshot, onPack, onSell, onSpin, renderSummary, afterShowPack, charmArmed, betterPack, titleLine, levelInfo,
           addXP: (n, why) => { gainXP(n, null, why); if (typeof saveAdventure === "function") saveAdventure(); render(); },
           addCharm: (n = 1) => { const s = S(); s.charms = Math.min(CHARM_CAP, (s.charms || 0) + n); render(); }, state: S, ensureQuests, evaluate, achievements: A, encounters: ENCOUNTERS, showEncounter, QUEST_TYPES };
})();
if (typeof window !== "undefined") window.Game = Game;
