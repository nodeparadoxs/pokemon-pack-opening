/* Top Slabs showcase + grade announcements (2026-12-23, Michael:
   "ppl like the grading part" -> public flex board).
   Derived from registered players' cloud saves exactly like the
   leaderboard: grades are RECOMPUTED from uid+cardId (verifiedGrade),
   never trusted from the save, and slabbed value = raw market value
   (deps.rawValue, the leaderboard basis) x grade multiplier — the
   same number the Free Market trades at. Only Adventure held cards
   count (escrowed/listed copies are out of adv.cards). Market bots
   are excluded; the host account (king) IS included, marked host.
   Public surface is card + grade + username only, same as the
   leaderboard / chat hit announcements. */
import { verifiedGrade, gradeMultiplier, gradeNotes, isVintageSerie,
  cleanGrade, GRADE_ANNOUNCE_MIN } from "../shared/grading.js";

export const TOP_SLABS_LIMIT = 24;
export const TOP_SLABS_SCAN_USERS = 2000; // cap the save scan per derive
export const TOP_SLABS_SCAN_CARDS = 5000; // per player, graded copies only matter
const CACHE_MS = 60000;
const IMG_OK = /^https:\/\/(assets\.tcgdex\.net|tcgplayer-cdn\.tcgplayer\.com|images\.pokemontcg\.io)\//;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmtGrade = (g) => (Number.isInteger(g) ? String(g) : Number(g).toFixed(1));

function advFromSave(data) {
  try {
    const snap = JSON.parse(data || "{}");
    const raw = snap && snap.keys && snap.keys["ppo-adventure-v1"];
    return (typeof raw === "string" ? JSON.parse(raw) : raw) || {};
  } catch { return {}; }
}
const cleanStr = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

/* One public slab entry from a held card, or null when it isn't a
   usable graded copy. deps: { rawValue(c), setsById } */
export function slabEntry(username, host, c, deps) {
  if (!c || !c.grade || !c.uid || !c.id || !c.setId) return null;
  const set = deps.setsById.get(c.setId);
  if (!set || set.serie === "tcgp") return null; // digital Pocket cards don't slab
  const g = verifiedGrade(c, isVintageSerie(set.serie));
  if (!g) return null;
  const raw = round2(deps.rawValue(c));
  const slabbed = round2(raw * gradeMultiplier(g.overall));
  if (!(slabbed > 0)) return null;
  const claimed = cleanGrade(c.grade);
  return {
    username, host: !!host,
    card: {
      id: cleanStr(c.id, 60), name: cleanStr(c.name, 80), setId: c.setId,
      setName: set.name, localId: cleanStr(c.localId, 20),
      rarity: cleanStr(c.rarity, 60),
      image: typeof c.image === "string" && IMG_OK.test(c.image) && c.image.length < 300 ? c.image : null,
      finish: ["normal", "holo", "reverse"].includes(c.finish) ? c.finish : "normal",
      firstEdition: !!c.firstEdition,
    },
    grade: { ...g, gradedAt: claimed ? claimed.gradedAt : null },
    notes: gradeNotes(c.uid, c.id, g),
    rawValue: raw, slabbedValue: slabbed,
    _uid: c.uid, // dedupe only; stripped before the payload leaves
  };
}

/* Rank every graded Adventure copy across the given save rows.
   rows: [{id, username, data}]; deps adds { excludeIds:Set, isHost }.
   Pure (no D1) so ranking/exclusion is unit-tested directly. */
export function deriveTopSlabs(rows, deps, limit = TOP_SLABS_LIMIT) {
  const out = [];
  for (const r of (rows || []).slice(0, TOP_SLABS_SCAN_USERS)) {
    if (!r || !r.username || (deps.excludeIds && deps.excludeIds.has(r.id))) continue;
    const adv = advFromSave(r.data);
    const cards = Array.isArray(adv.cards) ? adv.cards : [];
    const seen = new Set();
    let scanned = 0;
    for (const c of cards) {
      if (!c || !c.grade) continue;
      if (++scanned > TOP_SLABS_SCAN_CARDS) break;
      if (seen.has(c.uid)) continue; // edited-save duplicate copy
      seen.add(c.uid);
      const e = slabEntry(r.username, deps.isHost && deps.isHost(r.username), c, deps);
      if (e) out.push(e);
    }
  }
  out.sort((a, b) => b.slabbedValue - a.slabbedValue
    || b.grade.overall - a.grade.overall
    || (a.grade.gradedAt || Infinity) - (b.grade.gradedAt || Infinity)
    || a.username.localeCompare(b.username));
  return out.slice(0, Math.max(1, limit)).map((e, i) => {
    const { _uid, ...pub } = e;
    return { rank: i + 1, ...pub };
  });
}

/* 60s isolate cache: the board is fetched with every leaderboard view,
   and saves only change on upload — deriving per request would rescan
   every save for a flex board. */
let cache = { at: 0, entries: null };
export function _resetSlabsCache() { cache = { at: 0, entries: null }; }

export async function topSlabs(request, env, deps) {
  if (request.method !== "GET") return deps.err("Top Slabs is computed from registered players' graded cards.", 405, {});
  const url = new URL(request.url);
  const top = Math.min(TOP_SLABS_LIMIT, Math.max(1, parseInt(url.searchParams.get("top") || String(TOP_SLABS_LIMIT), 10) || TOP_SLABS_LIMIT));
  const t = deps.now();
  if (!cache.entries || t - cache.at >= CACHE_MS) {
    const rows = (await env.DB.prepare(
      "SELECT u.id, u.username, s.data FROM users u LEFT JOIN saves s ON s.user_id = u.id LIMIT ?1")
      .bind(TOP_SLABS_SCAN_USERS).all()).results;
    const excludeIds = deps.excludeIds ? await deps.excludeIds(env) : new Set();
    cache = { at: t, entries: deriveTopSlabs(rows, { ...deps, excludeIds }, TOP_SLABS_LIMIT) };
  }
  return deps.json({ ok: true, total: cache.entries.length, entries: cache.entries.slice(0, top) });
}

/* Grade reveal announcement: the client sends only the copy uid; the
   server finds it in the caller's own save, recomputes the grade, and
   posts to global chat only at GRADE_ANNOUNCE_MIN (9.5)+. One post per
   copy ever (dedupe on the chat meta), so reloads/reveals can't spam.
   Meta mirrors a big-hit announcement so Request-to-buy reuses the
   chat-offer escrow flow unchanged. */
export async function gradeAnnounce(request, env, deps, user) {
  if (!user) return deps.err("Only registered players post grade announcements.", 401);
  const body = await deps.readJSON(request);
  if (!body) return deps.err("Invalid request.");
  const uid = typeof body.uid === "string" ? body.uid : "";
  if (!/^[A-Za-z0-9:._-]{1,80}$/.test(uid)) return deps.err("Missing card.");
  const row = await env.DB.prepare("SELECT data FROM saves WHERE user_id = ?1").bind(user.id).first();
  const adv = advFromSave(row && row.data);
  const cards = Array.isArray(adv.cards) ? adv.cards : [];
  const c = cards.find((x) => x && x.uid === uid);
  if (!c) return deps.err("That card isn't in your Adventure collection.", 404);
  const set = deps.setsById.get(c.setId);
  const g = set ? verifiedGrade(c, isVintageSerie(set.serie)) : null;
  if (!g) return deps.err("That card hasn't been graded.", 422);
  if (g.overall < GRADE_ANNOUNCE_MIN)
    return deps.json({ ok: true, announced: false, grade: g.overall, reason: "below-threshold" });
  const dupe = await env.DB.prepare(
    "SELECT id FROM chat WHERE kind = 'grade' AND user_id = ?1 AND instr(meta, ?2) > 0 LIMIT 1")
    .bind(user.id, '"uid":"' + uid + '"').first();
  if (dupe) return deps.json({ ok: true, announced: false, grade: g.overall, reason: "already-announced", id: dupe.id });
  if (await deps.limited(env, "grade-announce:" + user.id, 20, 3600))
    return deps.err("Too many announcements.", 429);
  const entry = slabEntry(user.username, deps.isHost && deps.isHost(user.username), c, deps);
  if (!entry) return deps.err("That card can't be announced.", 422);
  const name = deps.mask ? deps.mask(entry.card.name) : entry.card.name;
  const setName = deps.mask ? deps.mask(entry.card.setName) : entry.card.setName;
  const text = "♛ " + user.username + " graded a " + (g.pristine ? "PRISTINE " : "")
    + fmtGrade(g.overall) + " — " + name + " (" + setName + ") · $"
    + entry.slabbedValue.toFixed(2) + " slabbed";
  const id = await deps.insertChat(env, "grade", user, text, {
    card: name, set: setName, rarity: entry.card.rarity, price: entry.slabbedValue,
    image: entry.card.image, cardId: entry.card.id, uid,
    finish: entry.card.finish, firstEdition: entry.card.firstEdition,
    grade: g.overall, pristine: g.pristine, cert: g.cert, slab: true,
  });
  _resetSlabsCache(); // the new slab should show on the next board fetch
  return deps.json({ ok: true, announced: true, grade: g.overall, id });
}
