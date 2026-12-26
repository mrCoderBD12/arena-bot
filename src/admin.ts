import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { config } from './config.ts';
import { db, sha256 } from './db.ts';
import { adjust, getUser, history, UserError } from './ledger.ts';
import { flagsOf, newKey, normalise, pretty, type Match } from './matches.ts';
import { formatUsd, parseUsd } from './money.ts';
import { daily, player, report, type Player } from './report.ts';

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

export const PAGE = 50;
const SORTS: Record<string, string> = {
  balance: 'balance DESC', user: 'user COLLATE NOCASE', joined: 'joined_at DESC', seen: 'last_seen DESC', wins: 'wins DESC', deposited: 'deposited DESC', flagged: 'flagged DESC',
};
const likeOf = (search: string) => `%${search.replace(/[\\%_]/g, '\\$&')}%`;

function players(search: string, sort: string, page: number) {
  const where = `(user LIKE @q ESCAPE '\\' OR username LIKE @q ESCAPE '\\' OR user_id = @s)`;
  const args = { q: likeOf(search), s: search };
  return {
    rows: db.prepare(`SELECT * FROM players WHERE ${where} ORDER BY ${SORTS[sort] ?? SORTS.balance}, user_id LIMIT ${PAGE} OFFSET @o`).all({ ...args, o: page * PAGE }) as Player[],
    total: (db.prepare(`SELECT COUNT(*) n FROM (SELECT u.name user, u.username, u.id user_id  FROM users u) WHERE ${where}`).get(args) as { n: number }).n,
    page, size: PAGE,
  };
}

export function dashboard(days: number, search: string, sort = 'balance', page = 0) {
  const like = likeOf(search);
  const names = `(SELECT name FROM users WHERE id = m.p0) n0, (SELECT name FROM users WHERE id = m.p1) n1`;
  const held = db.prepare(`SELECT m.*, ${names} FROM matches m WHERE status = 'held' ORDER BY ended_at`).all() as Match[];
  const { top: _top, ...totals } = report(Date.now() - days * 86_400_000, Date.now() + 1);
  return {
    network: config.network, totals, daily: daily(14),
    counts: db.prepare(`SELECT (SELECT COUNT(*) FROM users) players, (SELECT COUNT(*) FROM users WHERE last_seen > @t) seen,
      (SELECT COUNT(*) FROM matches WHERE status IN ('waiting','active')) live, (SELECT COUNT(*) FROM queue WHERE at > @q) queued`)
      .get({ t: Date.now() - days * 86_400_000, q: Date.now() - 600_000 }),
    held: held.map((m) => ({ ...publicMatch(m), flags: flagsOf(m.id) })),
    withdrawals: db.prepare(`SELECT w.*, u.name FROM withdrawals w JOIN users u ON u.id = w.user_id ORDER BY w.status = 'requested' DESC, w.id DESC LIMIT 100`).all(),
    invoices: db.prepare(`SELECT i.*, u.name FROM invoices i JOIN users u ON u.id = i.user_id ORDER BY i.status = 'review' DESC, i.id DESC LIMIT 100`).all(),
    depositAddress: config.ltcAddress,
    tournaments: db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM entries WHERE tournament_id = t.id AND status = 'in') joined, (SELECT SUM(prize) FROM entries WHERE tournament_id = t.id) paid
      FROM tournaments t ORDER BY t.status IN ('open','closed','review') DESC, t.starts_at DESC LIMIT 50`).all(),
    recoveries: db.prepare(`SELECT r.*, o.name old_name, n.name new_name FROM recoveries r JOIN users o ON o.id = r.old_id JOIN users n ON n.id = r.new_id
      ORDER BY r.status IN ('pending','disputed') DESC, r.id DESC LIMIT 50`).all(),
    matches: (db.prepare(`SELECT * FROM (SELECT m.*, ${names} FROM matches m) WHERE id LIKE @q ESCAPE '\\' OR n0 LIKE @q ESCAPE '\\' OR n1 LIKE @q ESCAPE '\\' OR p0 = @s OR p1 = @s
      ORDER BY created_at DESC LIMIT 100`).all({ q: like, s: search }) as Match[]).map(publicMatch),
    players: players(search, sort, page),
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
  const p = player(id);
  if (!p) throw new UserError('Player not found.');
  return {
    ...p, history: history(id, 50),
    matches: (db.prepare(`SELECT m.*, a.name n0, b.name n1 FROM matches m JOIN users a ON a.id = m.p0 JOIN users b ON b.id = m.p1
      WHERE m.p0 = @id OR m.p1 = @id ORDER BY m.created_at DESC LIMIT 20`).all({ id }) as Match[]).map(publicMatch),
    // Other accounts seen on the same browser or IP address: the first thing to check for cheating.
    linked: db.prepare(`SELECT u.id, u.name, MAX(b.device = a.device) device FROM logins a JOIN logins b ON b.user_id != a.user_id AND (b.device = a.device OR b.ip_hash = a.ip_hash)
      JOIN users u ON u.id = b.user_id WHERE a.user_id = ? GROUP BY u.id LIMIT 20`).all(id),
  };
}

export function setNote(id: string, note: string) {
  db.prepare('UPDATE users SET note = ? WHERE id = ?').run(note.trim().slice(0, 500), id);
}

/** Dollars, like "5" or "-2.50". Returns what was done, for the log. */
export function adjustBalance(id: string, text: string, reason: string): string {
  const minus = text.trim().startsWith('-');
  let amount: number;
  try { amount = parseUsd(text.trim().replace(/^[+-]/, '')); } catch (e) { throw new UserError((e as Error).message); }
  if (!reason.trim()) throw new UserError('Give a reason. It is saved in the admin log.');
  if (getUser(id)?.moved_to) throw new UserError('This account was moved. Change the new account instead.');
  adjust(id, minus ? -amount : amount, randomBytes(8).toString('hex'));
  return `${minus ? 'removed' : 'added'} ${formatUsd(amount)}: ${reason.trim().slice(0, 200)}`;
}

/** Every player, for Excel or Google Sheets. */
export function playersCsv(): string {
  const usd = (n: number) => (n / 1e6).toFixed(2);
  const date = (n: number | null) => (n ? new Date(n).toISOString().slice(0, 19).replace('T', ' ') : '');
  const text = (s: string | null) => {
    const v = s ?? '';
    return `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replaceAll('"', '""')}"`; // a name must not run as a formula
  };
  const id = (s: string | null) => (s ? `"=""${s}"""` : ''); // spreadsheets round 19-digit numbers
  const head = 'user,username,user_id,safekey,balance_usd,deposited_usd,withdrawn_usd,staked_usd,won_usd,wins,losses,draws,flagged,status,joined_utc,last_seen_utc,note';
  const rows = (db.prepare('SELECT * FROM players ORDER BY balance DESC').all() as Player[]).map((p) => [
    text(p.user), text(p.username), id(p.user_id), text(p.safekey), ...[p.balance, p.deposited, p.withdrawn, p.staked, p.won].map(usd),
    p.wins, p.losses, p.draws, p.flagged, p.status, date(p.joined_at), date(p.last_seen), text(p.note)].join(','));
  return `\ufeff${[head, ...rows].join('\r\n')}\r\n`;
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
  const running = n(`SELECT COUNT(*) n FROM tournaments WHERE status IN ('open','closed','review')`);
  if (running) out.push(`${running} unfinished tournaments`);
  if (config.network === 'mainnet') {
    if (n('SELECT COALESCE(SUM(a.balance), 0) n FROM accounts a JOIN users u ON u.id = a.id')) out.push('players still have real balances');
    if (n(`SELECT COUNT(*) n FROM withdrawals WHERE status = 'requested'`)) out.push('unpaid withdrawals');
    if (n(`SELECT COUNT(*) n FROM invoices WHERE status IN ('open','checking','review')`)) out.push('unfinished deposits');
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
    // Bans outlive a clear. Accounts closed by a recovery are not bans.
    const frozen = db.prepare('SELECT id, name, username, note, created_at FROM users WHERE frozen = 1 AND moved_to IS NULL').all() as { id: string; name: string }[];
    for (const t of ['flags', 'moves', 'match_keys', 'sessions', 'logins', 'queue', 'deposits', 'invoices', 'entries', 'tournaments', 'withdrawals', 'recoveries', 'safekeys', 'matches', 'transfers', 'accounts'])
      db.prepare(`DELETE FROM ${t}`).run();
    db.prepare('UPDATE users SET moved_to = NULL').run();
    db.prepare('DELETE FROM users').run();
    db.prepare(`INSERT INTO accounts(id) VALUES ('external'), ('escrow'), ('house')`).run();
    for (const u of frozen) {
      db.prepare('INSERT INTO users(id, name, username, note, created_at, frozen) VALUES (@id, @name, @username, @note, @created_at, 1)').run(u);
      db.prepare('INSERT INTO accounts(id) VALUES (?)').run(u.id);
    }
    log(admin, `cleared the database, backup ${file}`);
  })();
  return file;
}
