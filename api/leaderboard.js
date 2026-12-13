"use strict";
/* Leaderboard API — Vercel serverless function backed by Upstash Redis REST.
   Storage is connected by the owner in the Vercel dashboard (Marketplace ->
   Upstash Redis -> connect to project), which injects KV_REST_API_URL /
   KV_REST_API_TOKEN (UPSTASH_REDIS_REST_URL / _TOKEN also accepted).
   Without those env vars the API reports { configured: false } and the UI
   shows a friendly "warming up" state. No secrets live in this repo.

   Data model:
     lb:players   HASH  playerId -> JSON entry (includes private contact)
     lb:networth  ZSET  playerId scored by best net worth
     lb:bestpull  ZSET  playerId scored by best single pull value
     lb:rl:*      rate-limit counters (hashed IP / player id, hourly)
   The public GET never returns contact info or player ids. */

const crypto = require("crypto");

const MAX_BODY = 8192;
const LIMITS = {
  netWorth: 50000,        // hard cap; a legit Adventure run is far below this
  bestPullValue: 10000,   // priciest pack-pullable cards are ~$1-2k in our data
  packsOpened: 100000,
  perPackCeiling: 1200,   // max plausible net-worth gain attributed to one pack
  wheelCeiling: 500,      // biggest daily-wheel prize; net worth above this needs packs
  ratePerHour: 30,        // submissions per IP per hour
};
const PROFANITY = ["fuck", "shit", "bitch", "cunt", "nigger", "nigga", "faggot", "whore", "slut", "dickhead", "pussy"];

function redisConfig(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || "";
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || "";
  if (!url || !token) return null;
  return { url: url.replace(/\/$/, ""), token };
}

async function redisPipeline(cfg, commands, fetchImpl = fetch) {
  const res = await fetchImpl(`${cfg.url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
  });
  if (!res.ok) throw new Error(`redis ${res.status}`);
  const data = await res.json();
  return data.map((r) => {
    if (r && r.error) throw new Error(`redis: ${r.error}`);
    return r ? r.result : null;
  });
}

function cleanNickname(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 20) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.\-']*$/u.test(name)) return null;
  const squashed = name.toLowerCase().replace(/[^a-z]/g, "");
  if (PROFANITY.some((w) => squashed.includes(w))) return null;
  return name;
}

function cleanContact(raw) {
  if (raw == null || raw === "") return "";
  if (typeof raw !== "string") return null;
  const c = raw.trim().slice(0, 80);
  if (/[<>\s]/.test(c.replace(/^@/, "")) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) return null;
  if (/[<>]/.test(c)) return null;
  return c;
}

function cleanShowcase(raw) {
  if (raw == null || raw === "") return "";
  if (typeof raw !== "string" || raw.length > 2000) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" && u.hostname !== "localhost") return null;
  if (!u.hash.startsWith("#showcase=")) return null;
  return raw;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

/* Returns { entry } or { error } — pure, unit-testable. */
function validateSubmission(body) {
  if (!body || typeof body !== "object") return { error: "Invalid submission." };
  const playerId = typeof body.playerId === "string" ? body.playerId : "";
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(playerId)) return { error: "Invalid player id." };
  const nickname = cleanNickname(body.nickname);
  if (!nickname) return { error: "Nickname must be 2–20 characters (letters, numbers, spaces, _ . -)." };
  const contact = cleanContact(body.contact);
  if (contact === null) return { error: "Contact looks invalid — use an email or a handle like @name." };
  const showcase = cleanShowcase(body.showcase);
  if (showcase === null) return { error: "Showcase link must be a share link from this site." };

  const netWorth = Math.round(num(body.netWorth) * 100) / 100;
  const balance = body.balance == null ? null : Math.round(num(body.balance) * 100) / 100;
  const bestPullValue = Math.round(num(body.bestPullValue || 0) * 100) / 100;
  const packsOpened = Math.floor(num(body.packsOpened || 0));
  const bestPullName = typeof body.bestPullName === "string"
    ? body.bestPullName.trim().replace(/[<>"']/g, "").slice(0, 60) : "";

  if (!(netWorth >= 0) || netWorth > LIMITS.netWorth) return { error: "Net worth out of range." };
  if (!(bestPullValue >= 0) || bestPullValue > LIMITS.bestPullValue) return { error: "Best pull out of range." };
  if (!(packsOpened >= 0) || packsOpened > LIMITS.packsOpened) return { error: "Packs opened out of range." };
  if (balance != null && (!(balance >= 0) || balance > netWorth + 0.01)) return { error: "Balance can't exceed net worth." };
  // Plausibility: the wheel alone tops out at $500; anything above that has to
  // have come out of packs, and one pack can't plausibly be worth a fortune.
  const ceiling = LIMITS.wheelCeiling + packsOpened * LIMITS.perPackCeiling;
  if (netWorth > ceiling) return { error: "That net worth isn't plausible for that many packs — keep ripping and resubmit." };
  if (bestPullValue > ceiling) return { error: "That best pull isn't plausible for that many packs." };
  if (bestPullValue > 0 && packsOpened < 1) return { error: "Open a pack before posting a best pull." };

  return {
    entry: {
      playerId, nickname, contact, showcase,
      netWorth, balance, bestPullValue, bestPullName, packsOpened,
      updatedAt: Date.now(),
    },
  };
}

/* Merge a submission into the stored entry: keep the player's best numbers. */
function mergeEntry(existing, incoming) {
  if (!existing) return { ...incoming, createdAt: incoming.updatedAt };
  const keepBestPull = (existing.bestPullValue || 0) > incoming.bestPullValue;
  return {
    ...existing,
    nickname: incoming.nickname,
    contact: incoming.contact || existing.contact || "",
    showcase: incoming.showcase || existing.showcase || "",
    netWorth: Math.max(existing.netWorth || 0, incoming.netWorth),
    balance: incoming.balance,
    bestPullValue: keepBestPull ? existing.bestPullValue : incoming.bestPullValue,
    bestPullName: keepBestPull ? existing.bestPullName : incoming.bestPullName,
    packsOpened: Math.max(existing.packsOpened || 0, incoming.packsOpened),
    updatedAt: incoming.updatedAt,
    createdAt: existing.createdAt || incoming.updatedAt,
  };
}

/* Public shape — contact and playerId are stripped here, always. */
function publicEntry(e, rank) {
  return {
    rank,
    nickname: e.nickname,
    netWorth: e.netWorth,
    bestPullValue: e.bestPullValue || 0,
    bestPullName: e.bestPullName || "",
    packsOpened: e.packsOpened || 0,
    showcase: e.showcase || "",
    updatedAt: e.updatedAt,
  };
}

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd) return fwd.split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
}
function rateKey(kind, value) {
  const bucket = Math.floor(Date.now() / 3600000);
  const hash = crypto.createHash("sha256").update(`ppo-lb:${value}`).digest("hex").slice(0, 24);
  return `lb:rl:${kind}:${hash}:${bucket}`;
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  if (req.body && typeof req.body === "object") {
    if (JSON.stringify(req.body).length > MAX_BODY) return null;
    return req.body;
  }
  if (typeof req.body === "string") {
    if (req.body.length > MAX_BODY) return null;
    try { return JSON.parse(req.body); } catch { return null; }
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { return null; }
}

async function handler(req, res) {
  const cfg = redisConfig();
  const url = new URL(req.url, "http://localhost");

  if (req.method === "GET") {
    if (!cfg) return send(res, 200, { configured: false, entries: [] });
    const board = url.searchParams.get("board") === "bestpull" ? "lb:bestpull" : "lb:networth";
    const me = url.searchParams.get("me") || "";
    try {
      const cmds = [["ZREVRANGE", board, 0, 49]];
      if (/^[A-Za-z0-9_-]{8,64}$/.test(me)) cmds.push(["ZREVRANK", board, me]);
      const [ids, myRankRaw] = await redisPipeline(cfg, cmds);
      let entries = [];
      if (ids && ids.length) {
        const [rows] = await redisPipeline(cfg, [["HMGET", "lb:players", ...ids]]);
        entries = ids.map((id, i) => {
          try { return rows[i] ? publicEntry(JSON.parse(rows[i]), i + 1) : null; }
          catch { return null; }
        }).filter(Boolean);
      }
      return send(res, 200, {
        configured: true,
        board: board === "lb:bestpull" ? "bestpull" : "networth",
        entries,
        yourRank: myRankRaw == null ? null : Number(myRankRaw) + 1,
      });
    } catch (err) {
      console.error("leaderboard GET failed", err);
      return send(res, 200, { configured: false, entries: [], warming: true });
    }
  }

  if (req.method === "POST") {
    if (!cfg) return send(res, 503, { configured: false, error: "Leaderboard storage isn't connected yet." });
    const body = await readBody(req);
    if (!body) return send(res, 400, { error: "Invalid or oversized submission." });
    const { entry, error } = validateSubmission(body);
    if (error) return send(res, 400, { error });
    try {
      const [ipCount, playerCount] = await redisPipeline(cfg, [
        ["INCR", rateKey("ip", clientIp(req))],
        ["INCR", rateKey("player", entry.playerId)],
      ]);
      await redisPipeline(cfg, [
        ["EXPIRE", rateKey("ip", clientIp(req)), 3700],
        ["EXPIRE", rateKey("player", entry.playerId), 3700],
      ]);
      if (Number(ipCount) > LIMITS.ratePerHour || Number(playerCount) > LIMITS.ratePerHour) {
        return send(res, 429, { error: "Too many submissions — try again in a bit." });
      }
      const [existingRaw] = await redisPipeline(cfg, [["HGET", "lb:players", entry.playerId]]);
      let existing = null;
      try { existing = existingRaw ? JSON.parse(existingRaw) : null; } catch { existing = null; }
      const merged = mergeEntry(existing, entry);
      await redisPipeline(cfg, [
        ["HSET", "lb:players", entry.playerId, JSON.stringify(merged)],
        ["ZADD", "lb:networth", merged.netWorth, entry.playerId],
        ["ZADD", "lb:bestpull", merged.bestPullValue || 0, entry.playerId],
      ]);
      const [rankRaw, bestRankRaw] = await redisPipeline(cfg, [
        ["ZREVRANK", "lb:networth", entry.playerId],
        ["ZREVRANK", "lb:bestpull", entry.playerId],
      ]);
      return send(res, 200, {
        configured: true,
        ok: true,
        rank: rankRaw == null ? null : Number(rankRaw) + 1,
        bestPullRank: bestRankRaw == null ? null : Number(bestRankRaw) + 1,
        entry: publicEntry(merged, rankRaw == null ? null : Number(rankRaw) + 1),
      });
    } catch (err) {
      console.error("leaderboard POST failed", err);
      return send(res, 502, { error: "Leaderboard storage hiccup — try again shortly." });
    }
  }

  res.setHeader("Allow", "GET, POST");
  return send(res, 405, { error: "Method not allowed." });
}

module.exports = handler;
module.exports._test = {
  redisConfig, redisPipeline, cleanNickname, cleanContact, cleanShowcase,
  validateSubmission, mergeEntry, publicEntry, LIMITS,
};
