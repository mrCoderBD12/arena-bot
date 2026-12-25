import Database from 'better-sqlite3';
import { createHash, randomBytes } from 'node:crypto';
import { config } from './config.ts';

export const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = FULL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  accepted_at INTEGER,
  frozen INTEGER NOT NULL DEFAULT 0,
  addr_index INTEGER UNIQUE,
  address TEXT UNIQUE,
  watch_until INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER NOT NULL DEFAULT 0
);

-- Double-entry book. 'external' is the outside world and the only account that may go negative.
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0 OR id = 'external')
);
CREATE TABLE IF NOT EXISTS transfers (
  id INTEGER PRIMARY KEY,
  src TEXT NOT NULL REFERENCES accounts(id),
  dst TEXT NOT NULL REFERENCES accounts(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  at INTEGER NOT NULL,
  UNIQUE (kind, ref)
);
CREATE INDEX IF NOT EXISTS transfers_src ON transfers(src);
CREATE INDEX IF NOT EXISTS transfers_dst ON transfers(dst);

CREATE TABLE IF NOT EXISTS queue (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  game TEXT NOT NULL, stake INTEGER NOT NULL, at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  game TEXT NOT NULL,
  stake INTEGER NOT NULL,
  fee_bps INTEGER NOT NULL,
  p0 TEXT NOT NULL REFERENCES users(id),
  p1 TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('waiting','active','held','settled','refunded')),
  state TEXT,
  winner INTEGER,
  reason TEXT,
  server_seed TEXT NOT NULL,
  seed_hash TEXT NOT NULL,
  client_seed0 TEXT, client_seed1 TEXT,
  risk INTEGER NOT NULL DEFAULT 0,
  thread_id TEXT,
  created_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS matches_status ON matches(status);

CREATE TABLE IF NOT EXISTS moves (
  match_id TEXT NOT NULL REFERENCES matches(id),
  n INTEGER NOT NULL, seat INTEGER NOT NULL, data TEXT NOT NULL,
  ms INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (match_id, n)
);

CREATE TABLE IF NOT EXISTS match_keys (
  match_id TEXT NOT NULL REFERENCES matches(id), seat INTEGER NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  PRIMARY KEY (match_id, seat)
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id), seat INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS logins (
  match_id TEXT NOT NULL, user_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL, device TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS logins_user ON logins(user_id);

CREATE TABLE IF NOT EXISTS flags (
  id INTEGER PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id),
  code TEXT NOT NULL, score INTEGER NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS deposits (
  txid TEXT NOT NULL, vout INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id), amount INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','credited','below_min')),
  at INTEGER NOT NULL,
  PRIMARY KEY (txid, vout)
);
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  address TEXT NOT NULL, amount INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('requested','paid','rejected')),
  txid TEXT, by_staff TEXT, at INTEGER NOT NULL
);
INSERT OR IGNORE INTO accounts(id) VALUES ('external'), ('escrow'), ('house');

CREATE TABLE IF NOT EXISTS safekeys (
  user_id TEXT PRIMARY KEY REFERENCES users(id), key_hash TEXT NOT NULL UNIQUE, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS recoveries (
  id INTEGER PRIMARY KEY,
  old_id TEXT NOT NULL REFERENCES users(id), new_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('pending','disputed','done','denied')),
  ready_at INTEGER NOT NULL, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_keys (key_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL);
`);
// Added after the first version: the account a recovered user moved to.
if (!(db.pragma('table_info(users)') as { name: string }[]).some((c) => c.name === 'moved_to'))
  db.exec('ALTER TABLE users ADD COLUMN moved_to TEXT REFERENCES users(id)');

export const getSetting = (key: string) =>
  (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
export const setSetting = (key: string, value: string) =>
  void db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Prevents a database that holds testnet balances from being reused with real coins, or the reverse. */
const boundNetwork = getSetting('network');
if (boundNetwork && boundNetwork !== config.network)
  throw new Error(`${config.dbPath} was created for ${boundNetwork}. Use a new DB_PATH for ${config.network}.`);
setSetting('network', config.network);

if (!config.ipSalt) {
  config.ipSalt = getSetting('ip_salt') ?? randomBytes(16).toString('hex');
  setSetting('ip_salt', config.ipSalt);
}
