-- D1 schema for the Cloudflare deployment (idempotent).
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  iters INTEGER NOT NULL,
  email TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS saves (
  user_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  user_id TEXT,
  username TEXT,
  text TEXT NOT NULL,
  meta TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_user ON chat(user_id, id);
CREATE TABLE IF NOT EXISTS rate (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lb (
  player_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  networth REAL NOT NULL,
  bestpull REAL NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lb_networth ON lb(networth DESC);
CREATE INDEX IF NOT EXISTS lb_bestpull ON lb(bestpull DESC);

CREATE TABLE IF NOT EXISTS badges (
  user_id TEXT NOT NULL,
  set_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  earned_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, set_id)
);
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY,
  main_badge TEXT
);

CREATE TABLE IF NOT EXISTS bots (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  main_badge TEXT,
  packs INTEGER NOT NULL DEFAULT 0,
  hits INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bot_state (
  k TEXT PRIMARY KEY,
  v TEXT
);
ALTER TABLE bots ADD COLUMN base_earnings REAL NOT NULL DEFAULT 0;
ALTER TABLE bots ADD COLUMN daily_rate REAL NOT NULL DEFAULT 0;
ALTER TABLE bots ADD COLUMN started_at INTEGER;

CREATE TABLE IF NOT EXISTS login_calendar (
  user_id TEXT PRIMARY KEY,
  last_day TEXT,
  next_day INTEGER NOT NULL DEFAULT 1,
  spins_granted INTEGER NOT NULL DEFAULT 0,
  claims INTEGER NOT NULL DEFAULT 0
);

-- Rip Battle (also created at runtime by ensureBattleTables in worker/index.js,
-- so deploying the Worker is enough; this file stays the full record).
CREATE TABLE IF NOT EXISTS battles (
  id TEXT PRIMARY KEY, pack_count INTEGER NOT NULL, mode TEXT NOT NULL, set_id TEXT,
  creator_name TEXT NOT NULL, creator_set_id TEXT NOT NULL, creator_token_hash TEXT NOT NULL,
  creator_result TEXT, creator_total REAL, creator_done_at INTEGER,
  opponent_name TEXT, opponent_set_id TEXT, opponent_token_hash TEXT,
  opponent_result TEXT, opponent_total REAL, opponent_done_at INTEGER,
  creator_progress TEXT, opponent_progress TEXT,
  opponent_is_bot INTEGER NOT NULL DEFAULT 0, bot_key TEXT,
  status TEXT NOT NULL, announced INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, finished_at INTEGER
);
CREATE TABLE IF NOT EXISTS battle_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, battle_id TEXT NOT NULL, kind TEXT NOT NULL,
  sender TEXT, text TEXT NOT NULL, meta TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS battle_messages_battle ON battle_messages(battle_id, id);

-- Free Market (also created at runtime by ensureMarketTables in
-- worker/market.js, so deploying the Worker is enough).
CREATE TABLE IF NOT EXISTS market_listings (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL,
  seller_id TEXT NOT NULL, seller_name TEXT NOT NULL,
  card TEXT NOT NULL, card_id TEXT NOT NULL, set_id TEXT NOT NULL,
  price REAL NOT NULL, value REAL NOT NULL, status TEXT NOT NULL,
  buyer_id TEXT, buyer_name TEXT,
  current_bid REAL, high_bidder_id TEXT, high_bidder_name TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, settled_at INTEGER
);
CREATE TABLE IF NOT EXISTS market_wants (
  id TEXT PRIMARY KEY, wanter_id TEXT NOT NULL, wanter_name TEXT NOT NULL,
  card TEXT NOT NULL, card_id TEXT NOT NULL, set_id TEXT NOT NULL,
  price REAL NOT NULL, value REAL NOT NULL, status TEXT NOT NULL,
  fulfiller_id TEXT, fulfiller_name TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, settled_at INTEGER
);
CREATE TABLE IF NOT EXISTS market_bids (
  id TEXT PRIMARY KEY, listing_id TEXT NOT NULL,
  bidder_id TEXT NOT NULL, bidder_name TEXT NOT NULL,
  amount REAL NOT NULL, status TEXT NOT NULL,
  created_at INTEGER NOT NULL, settled_at INTEGER
);
CREATE TABLE IF NOT EXISTS market_offers (
  id TEXT PRIMARY KEY, listing_id TEXT,
  source TEXT NOT NULL DEFAULT 'listing', chat_id INTEGER,
  card TEXT, card_id TEXT, set_id TEXT, ask REAL, value REAL,
  buyer_id TEXT NOT NULL, buyer_name TEXT NOT NULL,
  seller_id TEXT NOT NULL, seller_name TEXT NOT NULL,
  amount REAL NOT NULL, status TEXT NOT NULL, close_status TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS market_listings_open ON market_listings(status, kind, expires_at);
CREATE INDEX IF NOT EXISTS market_offers_listing ON market_offers(listing_id, status);
CREATE INDEX IF NOT EXISTS market_offers_buyer ON market_offers(buyer_id, status);
CREATE INDEX IF NOT EXISTS market_offers_seller ON market_offers(seller_id, status);
CREATE INDEX IF NOT EXISTS market_wants_open ON market_wants(status, expires_at);
CREATE INDEX IF NOT EXISTS market_bids_listing ON market_bids(listing_id, status);

-- Free Market bots (also created at runtime by ensureMarketTables /
-- ensureBotTables, so deploying the Worker is enough).
CREATE TABLE IF NOT EXISTS market_bots (
  user_id TEXT PRIMARY KEY, username TEXT NOT NULL, persona TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_topup_day TEXT
);
CREATE TABLE IF NOT EXISTS market_bot_spend (
  day TEXT PRIMARY KEY, total REAL NOT NULL DEFAULT 0
);

-- First-party analytics (also created at runtime by ensureAnalyticsTables
-- in worker/analytics.js). Aggregate counters + hashed-IP daily uniques;
-- raw IPs are never stored. Visitor hashes prune after 90 days unseen.
CREATE TABLE IF NOT EXISTS analytics_daily (
  day TEXT NOT NULL, type TEXT NOT NULL, key TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, type, key)
);
CREATE TABLE IF NOT EXISTS analytics_uniques (
  day TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (day, hash)
);
CREATE TABLE IF NOT EXISTS analytics_visitors (
  hash TEXT PRIMARY KEY, first_day TEXT NOT NULL, last_day TEXT NOT NULL
);

-- Server save snapshots: last 10 synced versions per account (also
-- created at runtime by ensureSnapshotTables in worker/snapshots.js).
-- King-only list/restore via /api/admin/snapshots.
CREATE TABLE IF NOT EXISTS save_snapshots (
  user_id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (user_id, version)
);

-- $500 signup bonus one-time claim (also created at runtime by
-- ensureBonusTables in worker/bonus.js). applied_at NULL = pending:
-- applies to the next save that lands, never twice.
CREATE TABLE IF NOT EXISTS signup_bonus (
  user_id TEXT PRIMARY KEY, amount REAL NOT NULL,
  granted_at INTEGER NOT NULL, applied_at INTEGER
);

-- Password reset tokens (also created at runtime by
-- ensurePasswordTables in worker/passwords.js). Only the sha256 hash
-- of the token is stored; 1-hour expiry, single use, issuing a new
-- link invalidates earlier unused ones for that account.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'email',
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id, expires_at);

-- Mystery pack all-rips feed (also created at runtime by
-- ensureMysticTables in worker/mystic-rips.js).
CREATE TABLE IF NOT EXISTS mystic_rips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT, player TEXT NOT NULL,
  pack TEXT NOT NULL, pack_name TEXT NOT NULL, style TEXT NOT NULL,
  band TEXT NOT NULL, grade TEXT NOT NULL,
  card_id TEXT, card_name TEXT NOT NULL, slab_value REAL NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mystic_rips_created ON mystic_rips(created_at DESC);
