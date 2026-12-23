/* First-party analytics rules (2026-12-23, ripbooster.com launch).
   Pure logic shared by browser (window.PPOAnalyticsRules), Worker
   (worker/analytics.js) and Node tests. No DOM, no storage, no fetch.

   Privacy shape: the client sends only an event type + a small allowlisted
   dimension (view / set / game / trade kind / referrer HOST). No PII, no
   usernames, no card pulls, no full URLs. The Worker stores daily
   aggregate counters plus a one-way hash of the visitor IP (never the IP
   itself) so daily uniques / returning visitors can be counted; visitor
   hashes are pruned after 90 days unseen. Do Not Track is honored on
   both sides. No third-party trackers, no analytics cookies. */

export const ANALYTICS_TYPES = [
  "pageview", "session_start", "signup", "login", "pack_open",
  "wheel_spin", "arcade_play", "market_trade", "grading_submit", "grading_reveal",
  "battle_create", "battle_join", "bonus_grant",
];
export const ANALYTICS_VIEWS = [
  "rip", "battle", "adventure", "binder", "leaderboard", "arcade",
  "market", "boosters", "showcase", "stats",
];
export const ANALYTICS_GAMES = [
  "wordle", "shard", "blur", "zoom", "silhouette", "price", "dex",
  "type", "evolution",
];
export const ANALYTICS_TRADE_KINDS = [
  "list", "buy", "bid", "want", "fulfill", "offer", "offer_accept",
  "offer_decline", "cancel", "chat_offer",
];
export const ANALYTICS_RETENTION_DAYS = 90;

const SET_ID_OK = /^[a-z0-9][a-z0-9._-]{0,39}$/i;
const HOST_OK = /^[a-z0-9][a-z0-9.-]{0,79}$/i;

/* Referrer -> host only ("direct" when absent/same-site). Never a path,
   query or full URL, so shared links can't leak ids into analytics. */
export function referrerHost(ref, ownHost) {
  if (!ref || typeof ref !== "string") return "direct";
  let host = ref.trim().toLowerCase();
  try { host = new URL(host).hostname; } catch { /* already a host */ }
  host = host.replace(/^www\./, "");
  if (!host || (ownHost && host === String(ownHost).toLowerCase().replace(/^www\./, ""))) return "direct";
  return HOST_OK.test(host) ? host : "direct";
}

/* Validate one client event -> { type, key } aggregate bucket, or null.
   key is the single dimension stored beside the counter:
     pageview      -> view            session_start -> referrer host
     pack_open     -> "mode:setId"    arcade_play   -> game
     market_trade  -> kind            everything else -> ""            */
export function normalizeEvent(body, ownHost) {
  if (!body || typeof body !== "object") return null;
  const type = typeof body.type === "string" ? body.type : "";
  if (!ANALYTICS_TYPES.includes(type)) return null;
  const meta = body.meta && typeof body.meta === "object" ? body.meta : {};
  let key = "";
  if (type === "pageview") {
    if (!ANALYTICS_VIEWS.includes(meta.view)) return null;
    key = meta.view;
  } else if (type === "session_start") {
    key = referrerHost(meta.ref, ownHost);
  } else if (type === "pack_open") {
    const mode = meta.mode === "adventure" ? "adventure" : meta.mode === "free" ? "free" : null;
    if (!mode || typeof meta.set !== "string" || !SET_ID_OK.test(meta.set)) return null;
    key = mode + ":" + meta.set.toLowerCase();
  } else if (type === "arcade_play") {
    if (!ANALYTICS_GAMES.includes(meta.game)) return null;
    key = meta.game;
  } else if (type === "market_trade") {
    if (!ANALYTICS_TRADE_KINDS.includes(meta.kind)) return null;
    key = meta.kind;
  }
  return { type, key };
}

/* Market trade kind from the API path the client just succeeded on. */
export function tradeKindFromPath(path) {
  const p = String(path || "");
  if (/\/listings\/[^/]+\/buy$/.test(p)) return "buy";
  if (/\/listings\/[^/]+\/bid$/.test(p)) return "bid";
  if (/\/listings\/[^/]+\/offer$/.test(p)) return "offer";
  if (/\/offers\/[^/]+\/accept$/.test(p)) return "offer_accept";
  if (/\/offers\/[^/]+\/decline$/.test(p)) return "offer_decline";
  if (/\/wants\/[^/]+\/fulfill$/.test(p)) return "fulfill";
  if (/\/chat-offers$/.test(p)) return "chat_offer";
  if (/\/cancel$/.test(p)) return "cancel";
  if (/\/listings$/.test(p)) return "list";
  if (/\/wants$/.test(p)) return "want";
  return null;
}

/* US Eastern day key — same day boundary as the Arcade / login calendar,
   so "today" on the dashboard matches the game's today. */
export function analyticsDayKey(ms = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(ms));
}
export function addDayKey(dayKey, delta) {
  const d = new Date(dayKey + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/* Shape raw aggregate rows into the dashboard summary for one range.
   rows: [{day,type,key,count}], uniques: [{day,visitors,returning}]
   Pure so the math is unit-tested without D1. */
export function summarizeRange(rows, uniques, days) {
  const byType = {};
  for (const r of rows) {
    const t = byType[r.type] || (byType[r.type] = { total: 0, keys: {} });
    t.total += r.count;
    if (r.key) t.keys[r.key] = (t.keys[r.key] || 0) + r.count;
  }
  const top = (keys, n = 8) => Object.entries(keys || {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n).map(([key, count]) => ({ key, count }));
  const packKeys = (byType.pack_open && byType.pack_open.keys) || {};
  const packsBySet = {};
  let packsFree = 0, packsAdventure = 0;
  for (const [k, c] of Object.entries(packKeys)) {
    const i = k.indexOf(":");
    const mode = k.slice(0, i), set = k.slice(i + 1);
    if (mode === "adventure") packsAdventure += c; else packsFree += c;
    packsBySet[set] = (packsBySet[set] || 0) + c;
  }
  const series = days.map((day) => {
    const u = uniques.find((x) => x.day === day) || {};
    const sum = (type) => rows.filter((r) => r.day === day && r.type === type)
      .reduce((a, r) => a + r.count, 0);
    return { day, visitors: u.visitors || 0, pageviews: sum("pageview"),
      packs: sum("pack_open"), signups: sum("signup") };
  });
  return {
    visitors: uniques.reduce((a, u) => a + (u.visitors || 0), 0),
    returning: uniques.reduce((a, u) => a + (u.returning || 0), 0),
    sessions: (byType.session_start || {}).total || 0,
    referrers: top((byType.session_start || {}).keys, 6),
    pageviews: (byType.pageview || {}).total || 0,
    pageviewsByView: top((byType.pageview || {}).keys, 10),
    signups: (byType.signup || {}).total || 0,
    logins: (byType.login || {}).total || 0,
    bonusGrants: (byType.bonus_grant || {}).total || 0,
    packs: { total: packsFree + packsAdventure, free: packsFree,
      adventure: packsAdventure, topSets: top(packsBySet, 8) },
    wheelSpins: (byType.wheel_spin || {}).total || 0,
    arcade: { total: (byType.arcade_play || {}).total || 0,
      byGame: top((byType.arcade_play || {}).keys, 9) },
    market: { total: (byType.market_trade || {}).total || 0,
      byKind: top((byType.market_trade || {}).keys, 10) },
    gradings: (byType.grading_submit || {}).total || 0,
    gradingReveals: (byType.grading_reveal || {}).total || 0,
    battles: { created: (byType.battle_create || {}).total || 0,
      joined: (byType.battle_join || {}).total || 0 },
    series,
  };
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOAnalyticsRules = { ANALYTICS_TYPES, ANALYTICS_VIEWS, ANALYTICS_GAMES,
    ANALYTICS_TRADE_KINDS, normalizeEvent, tradeKindFromPath, referrerHost };
}
