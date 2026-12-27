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

-- What the chess engine thinks of each position, and the sums per player once a match is fully checked.
CREATE TABLE IF NOT EXISTS chess_checks (
  match_id TEXT NOT NULL REFERENCES matches(id), ply INTEGER NOT NULL,
  best TEXT NOT NULL, cp INTEGER NOT NULL, second INTEGER, PRIMARY KEY (match_id, ply)
);
CREATE TABLE IF NOT EXISTS chess_totals (
  match_id TEXT NOT NULL REFERENCES matches(id), seat INTEGER NOT NULL,
  n INTEGER NOT NULL, hits INTEGER NOT NULL, loss REAL NOT NULL, PRIMARY KEY (match_id, seat)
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

-- From versions that gave every player an own address. Nothing is added here now.
CREATE TABLE IF NOT EXISTS deposits (
  txid TEXT NOT NULL, vout INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id), amount INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','credited','below_min')),
  at INTEGER NOT NULL,
  PRIMARY KEY (txid, vout)
);
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  usd INTEGER NOT NULL, ltc INTEGER NOT NULL UNIQUE, price INTEGER NOT NULL, address TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','checking','review','paid','rejected','expired','cancelled')),
  txid TEXT, vout INTEGER, received INTEGER, credit INTEGER, reason TEXT,
  channel TEXT, message TEXT, by_staff TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, closed_at INTEGER, missing_since INTEGER
);
CREATE INDEX IF NOT EXISTS invoices_status ON invoices(status);
CREATE INDEX IF NOT EXISTS invoices_user ON invoices(user_id);
-- Payments that were credited. Survives a database clear, so none can be used twice.
CREATE TABLE IF NOT EXISTS used_outputs (txid TEXT NOT NULL, vout INTEGER NOT NULL, PRIMARY KEY (txid, vout));
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  address TEXT NOT NULL, amount INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('requested','paid','rejected')),
  txid TEXT, by_staff TEXT, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tournaments (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, map TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('solo','duo','squad')),
  starts_at INTEGER NOT NULL, closes_at INTEGER NOT NULL,
  fee INTEGER NOT NULL, slots INTEGER NOT NULL, min INTEGER NOT NULL, prizes TEXT NOT NULL, kill_prize INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','closed','review','done','cancelled')),
  room_id TEXT, room_pass TEXT, results TEXT, rev INTEGER NOT NULL DEFAULT 0,
  message TEXT, staff_message TEXT, reason TEXT, created_at INTEGER NOT NULL, ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY, tournament_id INTEGER NOT NULL REFERENCES tournaments(id), user_id TEXT NOT NULL REFERENCES users(id),
  slot INTEGER NOT NULL, name TEXT NOT NULL, pubg_id TEXT NOT NULL, team TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('in','out')), place INTEGER, kills INTEGER NOT NULL DEFAULT 0, prize INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entries_user ON entries(tournament_id, user_id) WHERE status = 'in';
CREATE UNIQUE INDEX IF NOT EXISTS entries_slot ON entries(tournament_id, slot) WHERE status = 'in';
CREATE UNIQUE INDEX IF NOT EXISTS entries_pubg ON entries(tournament_id, pubg_id COLLATE NOCASE) WHERE status = 'in';
CREATE INDEX IF NOT EXISTS entries_player ON entries(user_id);
-- Who invited whom. Each player can be invited once. IDs are never reused, so an old staff card cannot decide a new referral.
CREATE TABLE IF NOT EXISTS referral_codes (code TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id));
CREATE TABLE IF NOT EXISTS referrals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id), referrer_id TEXT NOT NULL REFERENCES users(id),
  bonus INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('waiting','review','paid','rejected')),
  by_staff TEXT, staff_message TEXT, at INTEGER NOT NULL, ready_at INTEGER, closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS referrals_by ON referrals(referrer_id);
CREATE INDEX IF NOT EXISTS referrals_status ON referrals(status);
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
/** Upgrades databases made by an earlier version. */
function addColumn(table: string, name: string, type: string): boolean {
  if ((db.pragma(`table_info(${table})`) as { name: string }[]).some((c) => c.name === name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  return true;
}
addColumn('users', 'moved_to', 'TEXT REFERENCES users(id)'); // the account a recovered user moved to
addColumn('matches', 'checked', 'INTEGER NOT NULL DEFAULT 0'); // compared with the chess engine
addColumn('users', 'username', 'TEXT'); // Discord @name; "name" is the display name
addColumn('users', 'note', `TEXT NOT NULL DEFAULT ''`); // private staff note
addColumn('users', 'last_seen', 'INTEGER');
if (addColumn('users', 'created_at', 'INTEGER')) db.exec('UPDATE users SET created_at = accepted_at');
// The exact LTC to send. Withdrawals from before dollars were promised in LTC, so that amount stays.
if (addColumn('withdrawals', 'ltc', 'INTEGER')) db.exec('UPDATE withdrawals SET ltc = amount');
addColumn('withdrawals', 'channel', 'TEXT');
addColumn('withdrawals', 'message', 'TEXT');
addColumn('withdrawals', 'closed_at', 'INTEGER');
addColumn('withdrawals', 'staff_message', 'TEXT'); // the card in the staff channel
addColumn('invoices', 'staff_message', 'TEXT');
addColumn('invoices', 'extended', 'INTEGER NOT NULL DEFAULT 0'); // got extra time after a transaction ID that did not match
addColumn('invoices', 'start_height', 'INTEGER'); // newest block when the invoice was made
addColumn('invoices', 'pending', 'TEXT'); // JSON: unconfirmed payments that were already on their way then
addColumn('safekeys', 'hint', 'TEXT'); // last 4 characters, so staff can tell keys apart

/**
 * One readable row per player. The admin panel, the CSV export and /profile use it,
 * and you can open it directly: SELECT * FROM players;
 */
db.exec(`
CREATE INDEX IF NOT EXISTS matches_p0 ON matches(p0);
CREATE INDEX IF NOT EXISTS matches_p1 ON matches(p1);
CREATE INDEX IF NOT EXISTS withdrawals_user ON withdrawals(user_id);
CREATE INDEX IF NOT EXISTS logins_device ON logins(device);
CREATE INDEX IF NOT EXISTS logins_ip ON logins(ip_hash);
DROP VIEW IF EXISTS players;
CREATE VIEW players AS
SELECT u.name AS user, u.username, u.id AS user_id,
  CASE WHEN s.user_id IS NULL THEN NULL ELSE '****' || COALESCE(s.hint, '') END AS safekey, s.at AS safekey_at,
  a.balance,
  (SELECT COALESCE(SUM(amount), 0) FROM transfers WHERE dst = u.id AND kind = 'deposit') AS deposited,
  (SELECT COALESCE(SUM(amount), 0) FROM withdrawals WHERE user_id = u.id AND status = 'paid') AS withdrawn,
  (SELECT COALESCE(SUM(amount), 0) FROM transfers WHERE src = u.id AND kind IN ('stake','entry')) AS staked,
  (SELECT COALESCE(SUM(amount), 0) FROM transfers WHERE dst = u.id AND kind IN ('payout','prize')) AS won,
  (SELECT COUNT(*) FROM matches WHERE status = 'settled' AND ((p0 = u.id AND winner = 0) OR (p1 = u.id AND winner = 1))) AS wins,
  (SELECT COUNT(*) FROM matches WHERE status = 'settled' AND ((p0 = u.id AND winner = 1) OR (p1 = u.id AND winner = 0))) AS losses,
  (SELECT COUNT(*) FROM matches WHERE status = 'settled' AND winner IS NULL AND (p0 = u.id OR p1 = u.id)) AS draws,
  (SELECT COUNT(*) FROM matches WHERE risk > 0 AND (p0 = u.id OR p1 = u.id)) AS flagged,
  CASE WHEN u.moved_to IS NOT NULL THEN 'moved' WHEN u.frozen THEN 'frozen'
    WHEN EXISTS (SELECT 1 FROM recoveries r WHERE r.old_id = u.id AND r.status IN ('pending','disputed')) THEN 'locked'
    WHEN u.accepted_at IS NULL THEN 'new' ELSE 'active' END AS status,
  u.moved_to, u.note, u.created_at AS joined_at, u.last_seen
FROM users u JOIN accounts a ON a.id = u.id LEFT JOIN safekeys s ON s.user_id = u.id
WHERE u.id NOT LIKE 'removed-%';
`);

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
if (!getSetting('unit')) {
  if (config.network === 'mainnet' && db.prepare('SELECT 1 FROM accounts a JOIN users u ON u.id = a.id WHERE a.balance > 0').get())
    throw new Error(`${config.dbPath} holds real balances in LTC, from before this version counted in dollars. Pay the players out with the old version first, then use a new DB_PATH.`);
  setSetting('unit', 'usd');
}

if (!config.ipSalt) {
  config.ipSalt = getSetting('ip_salt') ?? randomBytes(16).toString('hex');
  setSetting('ip_salt', config.ipSalt);
}
