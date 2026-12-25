import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { config } from './config.ts';
import { db, setSetting, getSetting, sha256 } from './db.ts';
import { balance, getUser, history, UserError } from './ledger.ts';
import { flagsOf, newKey, normalise, pretty, type Match } from './matches.ts';
import { report } from './report.ts';

/* ---------- access ---------- */

export function issueAdminKey(user: string): string {
  const raw = newKey(24);
  db.prepare('DELETE FROM admin_keys WHERE user_id = ? OR expires_at < ?').run(user, Date.now());
  db.prepare('INSERT INTO admin_keys VALUES (?, ?, ?)').run(sha256(raw), user, Date.now() + 10 * 60_000);
  return pretty(raw);
}
export function adminLogin(key: string): string {
  const row = db.prepare('DELETE FROM admin_keys WHERE key_hash = ? AND expires_at > ? RETURNING user_id').get(sha256(normalise(key)), Date.now()) as { user_id: string } | undefined;
  if (!row) throw new UserError('This link is wrong, already used, or expired. Run /admin in Discord for a new one.');
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO admin_sessions VALUES (?, ?, ?)').run(sha256(token), row.user_id, Date.now() + 2 * 3_600_000);
  log(row.user_id, 'signed in');
  return token;
}
export const adminOf = (token: string) =>
  (db.prepare('SELECT user_id FROM admin_sessions WHERE token_hash = ? AND expires_at > ?').get(sha256(token), Date.now()) as { user_id: string } | undefined)?.user_id;
export const adminLogout = (token: string) => void db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(sha256(token));
export const log = (user: string, action: string) => void db.prepare('INSERT INTO admin_log(user_id, action, at) VALUES (?, ?, ?)').run(user, action, Date.now());

/* ---------- what the panel shows ---------- */

export function dashboard(days: number, search: string) {
  const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
  const names = `(SELECT name FROM users WHERE id = m.p0) n0, (SELECT name FROM users WHERE id = m.p1) n1`;
  const held = db.prepare(`SELECT m.*, ${names} FROM matches m WHERE status = 'held' ORDER BY ended_at`).all() as Match[];
  const { top: _top, ...totals } = report(Date.now() - days * 86_400_000, Date.now() + 1);
  return {
    network: config.network, totals,
    held: held.map((m) => ({ ...publicMatch(m), flags: flagsOf(m.id) })),
    withdrawals: db.prepare(`SELECT w.*, u.name FROM withdrawals w JOIN users u ON u.id = w.user_id ORDER BY w.status = 'requested' DESC, w.id DESC LIMIT 100`).all(),
    recoveries: db.prepare(`SELECT r.*, o.name old_name, n.name new_name FROM recoveries r JOIN users o ON o.id = r.old_id JOIN users n ON n.id = r.new_id
      ORDER BY r.status IN ('pending','disputed') DESC, r.id DESC LIMIT 50`).all(),
    matches: (db.prepare(`SELECT * FROM (SELECT m.*, ${names} FROM matches m) WHERE id LIKE @q ESCAPE '\\' OR n0 LIKE @q ESCAPE '\\' OR n1 LIKE @q ESCAPE '\\' OR p0 = @s OR p1 = @s
      ORDER BY created_at DESC LIMIT 100`).all({ q: like, s: search }) as Match[]).map(publicMatch),
    players: db.prepare(`SELECT u.id, u.name, u.frozen, u.address, u.moved_to, a.balance, EXISTS (SELECT 1 FROM safekeys s WHERE s.user_id = u.id) safekey,
      (SELECT COUNT(*) FROM matches WHERE p0 = u.id OR p1 = u.id) matches
      FROM users u JOIN accounts a ON a.id = u.id WHERE u.id = @s OR u.name LIKE @q ESCAPE '\\' OR u.address = @s ORDER BY a.balance DESC LIMIT 100`).all({ q: like, s: search }),
    log: db.prepare('SELECT l.*, u.name FROM admin_log l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 50').all(),
    clearBlockers: clearBlockers(),
  };
}
/** Leaves out the server seed: a running Ludo match could be predicted from it. */
const publicMatch = (m: Match) => {
  const { server_seed: _s, state: _t, client_seed0: _a, client_seed1: _b, ...rest } = m;
  return rest;
};
export function playerDetail(id: string) {
  const u = getUser(id);
  if (!u) throw new UserError('Player not found.');
  return { id, name: u.name, balance: balance(id), history: history(id, 50) };
}

/* ---------- backup and clear ---------- */

export function backupTo(file: string) {
  mkdirSync(dirname(file), { recursive: true });
  db.prepare('VACUUM INTO ?').run(file); // a consistent copy, also while games are running
}

export function clearBlockers(): string[] {
  const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const out: string[] = [];
  const open = n(`SELECT COUNT(*) n FROM matches WHERE status IN ('waiting','active','held')`);
  if (open) out.push(`${open} open or held matches`);
  if (config.network === 'mainnet') {
    if (n('SELECT COALESCE(SUM(a.balance), 0) n FROM accounts a JOIN users u ON u.id = a.id')) out.push('players still have real LTC balances');
    if (n(`SELECT COUNT(*) n FROM withdrawals WHERE status = 'requested'`)) out.push('unpaid withdrawals');
    if (n(`SELECT COUNT(*) n FROM deposits WHERE status = 'pending'`)) out.push('deposits waiting for confirmation');
  }
  return out;
}

/** Deletes players, money and history after saving a backup. Returns the backup path. */
export function clearDatabase(admin: string): string {
  const check = () => { const b = clearBlockers(); if (b.length) throw new UserError(`Cannot clear yet: ${b.join(', ')}.`); };
  check();
  const base = config.dbPath === ':memory:' ? '.' : dirname(resolve(config.dbPath));
  const file = join(base, 'backups', `arena-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  backupTo(file);
  db.transaction(() => {
    const next = (db.prepare('SELECT COALESCE(MAX(addr_index), -1) + 1 AS n FROM users').get() as { n: number }).n;
    setSetting('nextAddress', String(Math.max(next, Number(getSetting('nextAddress') ?? 0))));
    // Bans outlive a clear. Accounts closed by a recovery are not bans.
    const frozen = db.prepare('SELECT id, name FROM users WHERE frozen = 1 AND moved_to IS NULL').all() as { id: string; name: string }[];
    for (const t of ['flags', 'moves', 'match_keys', 'sessions', 'logins', 'queue', 'deposits', 'withdrawals', 'recoveries', 'safekeys', 'matches', 'transfers', 'accounts'])
      db.prepare(`DELETE FROM ${t}`).run();
    db.prepare('UPDATE users SET moved_to = NULL').run();
    db.prepare('DELETE FROM users').run();
    db.prepare(`INSERT INTO accounts(id) VALUES ('external'), ('escrow'), ('house')`).run();
    for (const u of frozen) {
      db.prepare('INSERT INTO users(id, name, frozen) VALUES (?, ?, 1)').run(u.id, u.name);
      db.prepare('INSERT INTO accounts(id) VALUES (?)').run(u.id);
    }
    log(admin, `cleared the database, backup ${file}`);
  })();
  return file;
}
