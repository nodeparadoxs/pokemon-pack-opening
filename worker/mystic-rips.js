/* All-rips feed for the mystery pack shop (pass 2, 2027-01-02).
   Public recent rips; POST records one rip (registered or guest —
   guest name is sanitized, never trusted as identity). Showcase+ bands
   announce in chat for registered players via deps.insertChat.
   Validation bounds values to the pack's real band ceiling (pool
   ceiling for top tiers) so the feed can't be spammed with fake
   $1,000,000 pulls; it is a display feed, not a money ledger — balance
   lives in the save, leaderboard caps bound that side. */
import { MYSTIC_PACKS, MYSTIC_BANDS, MYSTIC_GRADES } from "../shared/mystic-packs.js";

const POOL_CEILING = 36800; // Mewtwo Star PRISTINE slab, pass-1 sim
export const ANNOUNCE_BANDS = new Set(["Showcase", "Grail", "God pull"]);

export async function ensureMysticTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS mystic_rips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT, player TEXT NOT NULL,
    pack TEXT NOT NULL, pack_name TEXT NOT NULL, style TEXT NOT NULL,
    band TEXT NOT NULL, grade TEXT NOT NULL,
    card_id TEXT, card_name TEXT NOT NULL, slab_value REAL NOT NULL,
    created_at INTEGER NOT NULL)`).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS mystic_rips_created ON mystic_rips(created_at DESC)").run();
}

/* Pure validation; returns a clean record or null. */
export function validateRip(body, cleanText) {
  if (!body || typeof body !== "object") return null;
  const pack = MYSTIC_PACKS.find((p) => p.id === body.pack);
  if (!pack) return null;
  const style = body.style === "high" ? "high" : body.style === "normal" ? "normal" : null;
  if (!style) return null;
  const band = MYSTIC_BANDS[style].bands.find((b) => b.name === body.band);
  if (!band) return null;
  if (!MYSTIC_GRADES.some((g) => g.grade === body.grade)) return null;
  const slabValue = Math.round((Number(body.slabValue) || 0) * 100) / 100;
  const ceiling = Math.min(band.hi * pack.price, POOL_CEILING);
  /* Floor slack: an unfillable top band returns the nearest real card,
     which can sit below band floor at the pool ceiling edge. */
  if (!(slabValue > 0) || slabValue > ceiling * 1.02) return null;
  const cardName = cleanText(body.cardName, 60);
  if (!cardName) return null;
  const cardId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/.test(body.cardId || "") ? body.cardId : null;
  return { pack: pack.id, packName: pack.name, style, band: band.name,
    grade: body.grade, cardId, cardName, slabValue };
}

export async function mysticRipsList(request, env, deps) {
  await ensureMysticTables(env);
  const url = new URL(request.url);
  const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get("limit") || "20", 10) || 20));
  const rows = (await env.DB.prepare(
    "SELECT player, pack, pack_name, style, band, grade, card_id, card_name, slab_value, created_at FROM mystic_rips ORDER BY id DESC LIMIT ?1")
    .bind(limit).all()).results;
  return deps.json({ rips: rows.map((r) => ({
    player: r.player, pack: r.pack, packName: r.pack_name, style: r.style,
    band: r.band, grade: r.grade, cardId: r.card_id, cardName: r.card_name,
    slabValue: r.slab_value, ts: r.created_at })) });
}

export async function mysticRipPost(request, env, deps, user) {
  const body = await deps.readJSON(request);
  if (!body) return deps.err("Invalid request.");
  const rec = validateRip(body, deps.cleanText);
  if (!rec) return deps.err("Invalid rip.");
  const who = user ? "u:" + user.id : "ip:" + await deps.sha256(deps.ipOf(request));
  if (await deps.limited(env, "mystic-burst:" + who, 1, 3) ||
      await deps.limited(env, "mystic-hour:" + who, 120, 3600)) {
    return deps.err("Slow down a little.", 429);
  }
  await ensureMysticTables(env);
  const player = user ? user.username : "A guest trainer";
  const row = await env.DB.prepare(
    `INSERT INTO mystic_rips (user_id, player, pack, pack_name, style, band, grade, card_id, card_name, slab_value, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) RETURNING id`)
    .bind(user ? user.id : null, player, rec.pack, rec.packName, rec.style, rec.band,
      rec.grade, rec.cardId, rec.cardName, rec.slabValue, deps.now()).first();
  if (row && row.id % 100 === 0) {
    await env.DB.prepare("DELETE FROM mystic_rips WHERE id < ?1").bind(row.id - 2000).run();
  }
  if (user && ANNOUNCE_BANDS.has(rec.band) && deps.insertChat) {
    const text = `${player} pulled ${rec.cardName} RB ${rec.grade} from a ${rec.packName} — $${rec.slabValue.toFixed(2)} (${rec.band})!`;
    await deps.insertChat(env, "hit", user, text,
      { card: rec.cardName, set: rec.packName, rarity: rec.band, price: rec.slabValue,
        cardId: rec.cardId, mystic: true, grade: rec.grade });
  }
  return deps.json({ ok: true, id: row ? row.id : null });
}
