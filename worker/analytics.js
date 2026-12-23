/* First-party analytics (2026-12-23, ripbooster.com launch).
   POST /api/analytics/event   {type, meta?, sid?}  fire-and-forget beacon
   GET  /api/analytics/summary king-only dashboard data (today / 7d / 30d)

   Storage is aggregate-only: one counter row per (day, type, key) plus a
   daily-uniques row per (day, hashed IP). Raw IPs are never stored — the
   visitor hash is sha256(salt | ip) truncated, the same one-way approach
   as the rate-limit keys. A visitors table (hash, first/last day) powers
   "returning visitors"; hashes unseen for 90 days are pruned by cron.
   No usernames, no PII, no third-party anything. Do Not Track honored. */
import { normalizeEvent, analyticsDayKey, addDayKey, summarizeRange,
  ANALYTICS_RETENTION_DAYS } from "../shared/analytics.js";

const tablesReady = new WeakMap();
export function ensureAnalyticsTables(env) {
  if (!tablesReady.has(env.DB)) {
    tablesReady.set(env.DB, (async () => {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS analytics_daily (
        day TEXT NOT NULL, type TEXT NOT NULL, key TEXT NOT NULL DEFAULT '',
        count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, type, key))`).run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS analytics_uniques (
        day TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (day, hash))`).run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS analytics_visitors (
        hash TEXT PRIMARY KEY, first_day TEXT NOT NULL, last_day TEXT NOT NULL)`).run();
    })().catch((e) => { tablesReady.delete(env.DB); throw e; }));
  }
  return tablesReady.get(env.DB);
}

const dnt = (request) => request.headers.get("DNT") === "1" ||
  request.headers.get("Sec-GPC") === "1";

/* deps: { json, err, now, limited, sha256, ipOf, readJSON, currentUser } */
export async function analyticsEvent(request, env, deps) {
  if (dnt(request)) return deps.json({ ok: true, dnt: true });
  const body = await deps.readJSON(request);
  const ev = body && normalizeEvent(body, new URL(request.url).hostname);
  if (!ev) return deps.err("Unknown event.", 400);
  const ipHash = (await deps.sha256("ppo-analytics-v1|" + deps.ipOf(request))).slice(0, 32);
  // generous for real play (pageviews + pack opens), stops beacon floods
  if (await deps.limited(env, "analytics:" + ipHash, 600, 600))
    return deps.err("Too many events.", 429);
  await ensureAnalyticsTables(env);
  const day = analyticsDayKey(deps.now());
  await env.DB.prepare(
    "INSERT INTO analytics_daily (day, type, key, count) VALUES (?1, ?2, ?3, 1) " +
    "ON CONFLICT(day, type, key) DO UPDATE SET count = count + 1"
  ).bind(day, ev.type, ev.key).run();
  // daily unique + returning-visitor bookkeeping, once per hash per day
  const seen = await env.DB.prepare(
    "INSERT OR IGNORE INTO analytics_uniques (day, hash) VALUES (?1, ?2)"
  ).bind(day, ipHash).run();
  if (seen.meta && seen.meta.changes) {
    await env.DB.prepare(
      "INSERT INTO analytics_visitors (hash, first_day, last_day) VALUES (?1, ?2, ?2) " +
      "ON CONFLICT(hash) DO UPDATE SET last_day = ?2"
    ).bind(ipHash, day).run();
  }
  return deps.json({ ok: true });
}

async function rangeSummary(env, today, span) {
  const days = [];
  for (let i = span - 1; i >= 0; i--) days.push(addDayKey(today, -i));
  const from = days[0];
  const rows = (await env.DB.prepare(
    "SELECT day, type, key, count FROM analytics_daily WHERE day >= ?1 AND day <= ?2"
  ).bind(from, today).all()).results;
  /* visitors = distinct hashes that day; returning = first seen before
     that day. (A visitor counted on multiple days counts once per day —
     "visitor-days", the honest aggregate without storing identities.) */
  const uniques = (await env.DB.prepare(
    "SELECT u.day AS day, COUNT(*) AS visitors, " +
    "SUM(CASE WHEN v.first_day < u.day THEN 1 ELSE 0 END) AS returning_count " +
    "FROM analytics_uniques u LEFT JOIN analytics_visitors v ON v.hash = u.hash " +
    "WHERE u.day >= ?1 AND u.day <= ?2 GROUP BY u.day"
  ).bind(from, today).all()).results
    .map((r) => ({ day: r.day, visitors: r.visitors || 0, returning: r.returning_count || 0 }));
  return summarizeRange(rows, uniques, days);
}

export async function analyticsSummary(request, env, deps) {
  const user = await deps.currentUser(request, env);
  if (!user || String(user.username).toLowerCase() !== "king")
    return deps.err("Stats are for the host account only.", 403);
  await ensureAnalyticsTables(env);
  const today = analyticsDayKey(deps.now());
  const [d1, d7, d30] = [
    await rangeSummary(env, today, 1),
    await rangeSummary(env, today, 7),
    await rangeSummary(env, today, 30),
  ];
  const totals = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM users) AS accounts, " +
    "(SELECT COUNT(*) FROM analytics_visitors) AS knownVisitors"
  ).first().catch(() => null);
  return deps.json({ ok: true, today, ranges: { today: d1, "7d": d7, "30d": d30 },
    accounts: totals ? totals.accounts : null,
    knownVisitors: totals ? totals.knownVisitors : null });
}

/* Cron prune: visitor hashes + daily uniques older than the retention
   window go away; aggregate daily counters (no identifiers) stay. */
export async function analyticsPrune(env, nowMs = Date.now()) {
  await ensureAnalyticsTables(env);
  const cutoff = addDayKey(analyticsDayKey(nowMs), -ANALYTICS_RETENTION_DAYS);
  await env.DB.prepare("DELETE FROM analytics_uniques WHERE day < ?1").bind(cutoff).run();
  await env.DB.prepare("DELETE FROM analytics_visitors WHERE last_day < ?1").bind(cutoff).run();
}
