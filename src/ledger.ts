import { db } from './db.ts';

export class UserError extends Error {}

/** seen: the person did something just now, rather than being mentioned by staff. */
export function ensureUser(id: string, name: string, username: string | null = null, seen = true) {
  const now = Date.now();
  db.prepare(`INSERT INTO users(id, name, username, created_at, last_seen) VALUES (@id, @name, @username, @now, @seen)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, username = COALESCE(excluded.username, username),
      created_at = COALESCE(created_at, excluded.created_at), last_seen = COALESCE(excluded.last_seen, last_seen)`)
    .run({ id, name, username, now, seen: seen ? now : null });
  db.prepare('INSERT OR IGNORE INTO accounts(id) VALUES (?)').run(id);
}

export interface User {
  id: string; name: string; accepted_at: number | null; frozen: number;
  addr_index: number | null; address: string | null; moved_to: string | null;
}
export const getUser = (id: string) => db.prepare('SELECT * FROM users WHERE id = ?').get(id) as User | undefined;

/** True while someone is recovering this account with its safekey. Money must not leave it meanwhile. */
export const isLocked = (id: string) => !!db.prepare(`SELECT 1 FROM recoveries WHERE old_id = ? AND status IN ('pending','disputed')`).get(id);

/** Follows recoveries to the account that now owns the money. */
export function currentOwner(id: string): string {
  for (let i = 0; i < 100; i++) { const next = getUser(id)?.moved_to; if (!next) break; id = next; }
  return id;
}

export const balance = (id: string) =>
  (db.prepare('SELECT balance FROM accounts WHERE id = ?').get(id) as { balance: number } | undefined)?.balance ?? 0;

/**
 * The only function that moves money. (kind, ref) is unique, so repeating a
 * transfer throws instead of paying twice, and CHECK stops an overdraft.
 */
export const transfer = db.transaction((src: string, dst: string, amount: number, kind: string, ref: string) => {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error(`Bad transfer amount ${amount}`);
  if (src !== 'external' && balance(src) < amount) throw new UserError('Not enough balance.');
  db.prepare('INSERT INTO transfers(src, dst, amount, kind, ref, at) VALUES (?, ?, ?, ?, ?, ?)').run(src, dst, amount, kind, ref, Date.now());
  db.prepare('UPDATE accounts SET balance = balance - ? WHERE id = ?').run(amount, src);
  db.prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?').run(amount, dst);
});

export function history(userId: string, limit = 10) {
  return db.prepare('SELECT * FROM transfers WHERE src = ? OR dst = ? ORDER BY id DESC LIMIT ?').all(userId, userId, limit) as
    { src: string; dst: string; amount: number; kind: string; ref: string; at: number }[];
}

/** Staff add (or, if negative, remove) balance by hand. Kept apart from deposits in every report. */
export function adjust(userId: string, amount: number, ref: string) {
  if (amount > 0) transfer('external', userId, amount, 'adjust_in', ref);
  else transfer(userId, 'external', -amount, 'adjust_out', ref);
}

/** Recomputes the book from scratch. Any problem here means money was created or lost. */
export function audit(): string[] {
  const problems: string[] = [];
  const total = (db.prepare('SELECT SUM(balance) s FROM accounts').get() as { s: number }).s;
  if (total !== 0) problems.push(`accounts sum to ${total}, expected 0`);
  const bad = db.prepare(`
    SELECT a.id FROM accounts a WHERE a.balance !=
      COALESCE((SELECT SUM(amount) FROM transfers WHERE dst = a.id), 0) - COALESCE((SELECT SUM(amount) FROM transfers WHERE src = a.id), 0)`).all() as { id: string }[];
  for (const b of bad) problems.push(`account ${b.id} does not match its transfers`);
  const open = (db.prepare(`SELECT COALESCE(SUM(stake * 2), 0) s FROM matches WHERE status IN ('waiting','active','held')`).get() as { s: number }).s
    + (db.prepare(`SELECT COALESCE(SUM(amount), 0) s FROM withdrawals WHERE status = 'requested'`).get() as { s: number }).s
    + (db.prepare(`SELECT COALESCE(SUM(t.fee), 0) s FROM entries e JOIN tournaments t ON t.id = e.tournament_id WHERE e.status = 'in' AND t.status IN ('open','closed','review')`).get() as { s: number }).s;
  if (balance('escrow') !== open) problems.push(`escrow holds ${balance('escrow')}, open matches, tournaments and withdrawals need ${open}`);
  return problems;
}
