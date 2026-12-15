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
