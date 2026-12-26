import { bus } from './bus.ts';
import { config } from './config.ts';
import { db, sha256 } from './db.ts';
import { balance, getUser, isLocked, transfer, UserError } from './ledger.ts';
import { leaveQueue, newKey, normalise, pretty } from './matches.ts';

export interface Recovery { id: number; old_id: string; new_id: string; status: 'pending' | 'disputed' | 'done' | 'denied'; ready_at: number; at: number }
const get = (id: number) => db.prepare('SELECT * FROM recoveries WHERE id = ?').get(id) as Recovery | undefined;
const announce = (r: Recovery) => bus.emit('recovery', { id: r.id, oldId: r.old_id, newId: r.new_id, status: r.status });

export const hasSafekey = (user: string) => !!db.prepare('SELECT 1 FROM safekeys WHERE user_id = ?').get(user);

/** Shown once. Only its hash is stored, so nobody can read it from the database. */
export function createSafekey(user: string): string {
  if (isLocked(user)) throw new UserError('This account is being recovered.');
  if (hasSafekey(user)) throw new UserError('You already have a safekey.');
  if (getUser(user)?.moved_to) throw new UserError('This account was moved to another Discord account.');
  const raw = newKey(24);
  db.prepare('INSERT INTO safekeys(user_id, key_hash, at, hint) VALUES (?, ?, ?, ?)').run(user, sha256(raw), Date.now(), raw.slice(-4));
  return pretty(raw);
}
/** Needs the current key, so a hijacked Discord account cannot lock its owner out. */
export function replaceSafekey(user: string, current: string): string {
  if (isLocked(user)) throw new UserError('This account is being recovered.');
  if (!db.prepare('DELETE FROM safekeys WHERE user_id = ? AND key_hash = ?').run(user, sha256(normalise(current))).changes) throw new UserError('That is not your current safekey.');
  return createSafekey(user);
}
/** Staff replace a lost key after checking who is asking. The old one stops working. */
export const issueSafekey = db.transaction((user: string): string => {
  if (isLocked(user)) throw new UserError('This account is being recovered. Decide that first.');
  resetSafekey(user);
  return createSafekey(user);
});
export const resetSafekey = (user: string) => db.prepare('DELETE FROM safekeys WHERE user_id = ?').run(user).changes > 0;

export function startRecovery(newId: string, key: string): Recovery {
  const r = db.transaction(() => {
    const row = db.prepare('SELECT user_id FROM safekeys WHERE key_hash = ?').get(sha256(normalise(key))) as { user_id: string } | undefined;
    if (!row) throw new UserError('That safekey is not valid.');
    const old = getUser(row.user_id)!, me = getUser(newId)!;
    if (old.id === newId) throw new UserError('This is the safekey of the account you are using now.');
    if (old.frozen || me.frozen) throw new UserError('This account is frozen. Contact staff.');
    if (isLocked(old.id) || isLocked(newId)) throw new UserError('A recovery is already running.');
    if (db.prepare(`SELECT 1 FROM recoveries WHERE new_id IN (?, ?) AND status IN ('pending','disputed')`).get(newId, old.id)) throw new UserError('A recovery is already running.');
    leaveQueue(old.id);
    const id = db.prepare(`INSERT INTO recoveries(old_id, new_id, status, ready_at, at) VALUES (?, ?, 'pending', ?, ?)`)
      .run(old.id, newId, Date.now() + config.recoveryHours * 3_600_000, Date.now()).lastInsertRowid;
    return get(Number(id))!;
  })();
  announce(r);
  return r;
}

export function disputeRecovery(oldId: string) {
  const r = db.prepare(`UPDATE recoveries SET status = 'disputed' WHERE old_id = ? AND status = 'pending' RETURNING *`).get(oldId) as Recovery | undefined;
  if (!r) throw new UserError('No recovery is waiting.');
  announce(r);
}

/** Money still tied up in a match or withdrawal would later return to the old account, so wait for it. */
export const busy = (user: string) =>
  !!db.prepare(`SELECT 1 FROM matches WHERE status IN ('waiting','active','held') AND (p0 = ? OR p1 = ?)`).get(user, user)
  || !!db.prepare(`SELECT 1 FROM withdrawals WHERE status = 'requested' AND user_id = ?`).get(user)
  || !!db.prepare(`SELECT 1 FROM entries e JOIN tournaments t ON t.id = e.tournament_id WHERE e.user_id = ? AND e.status = 'in' AND t.status IN ('open','closed','review')`).get(user);

export function decideRecovery(id: number, approve: boolean): Recovery {
  const done = db.transaction(() => {
    const r = get(id);
    if (!r || (r.status !== 'pending' && r.status !== 'disputed')) throw new UserError('This recovery was already decided.');
    if (approve) {
      if (getUser(r.old_id)!.frozen || getUser(r.new_id)!.frozen) throw new UserError('One of the accounts is frozen. Unfreeze it first.');
      if (busy(r.old_id)) throw new UserError('The old account still has an open match, tournament or withdrawal.');
      const amount = balance(r.old_id);
      if (amount > 0) transfer(r.old_id, r.new_id, amount, 'recovery', String(r.id));
      db.prepare('UPDATE users SET moved_to = ?, frozen = 1 WHERE id = ?').run(r.new_id, r.old_id);
      // If an account was recovered away earlier and is now the destination, it becomes live again.
      db.prepare('UPDATE users SET moved_to = NULL WHERE id = ?').run(r.new_id);
      resetSafekey(r.old_id);
    }
    db.prepare('UPDATE recoveries SET status = ? WHERE id = ?').run(approve ? 'done' : 'denied', id);
    if (!approve) resetSafekey(r.old_id); // the key is in dispute, so it must not be usable again
    return get(id)!;
  })();
  announce(done);
  return done;
}

export function processRecoveries(now = Date.now()) {
  for (const r of db.prepare(`SELECT * FROM recoveries WHERE status = 'pending' AND ready_at <= ?`).all(now) as Recovery[]) {
    try {
      if (getUser(r.old_id)!.frozen || getUser(r.new_id)!.frozen) {
        db.prepare(`UPDATE recoveries SET status = 'disputed' WHERE id = ?`).run(r.id);
        announce(get(r.id)!);
      } else if (!busy(r.old_id)) decideRecovery(r.id, true);
    } catch (e) { console.error(`recovery ${r.id}`, e); }
  }
}
