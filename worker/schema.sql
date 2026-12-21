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
  status TEXT NOT NULL, announced INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, finished_at INTEGER
);
CREATE TABLE IF NOT EXISTS battle_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, battle_id TEXT NOT NULL, kind TEXT NOT NULL,
  sender TEXT, text TEXT NOT NULL, meta TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS battle_messages_battle ON battle_messages(battle_id, id);
