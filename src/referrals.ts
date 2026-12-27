import { bus } from './bus.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { accountAge } from './fraud.ts';
import { balance, currentOwner, getUser, isLocked, transfer, UserError } from './ledger.ts';
import { newKey, normalise } from './matches.ts';
import { CENT, formatUsd } from './money.ts';

/** waiting: the invited player has not done enough yet. review: staff decide. */
export interface Referral {
  id: number; user_id: string; referrer_id: string; bonus: number; status: 'waiting' | 'review' | 'paid' | 'rejected';
  by_staff: string | null; staff_message: string | null; at: number; ready_at: number | null; closed_at: number | null;
}
export interface Check { level: 'good' | 'warn' | 'bad'; text: string }

const DAY = 86_400_000;
/** A new player can enter an invite code this long after accepting the terms. */
export const CLAIM_DAYS = 7;
export const getReferral = (id: number) => db.prepare('SELECT * FROM referrals WHERE id = ?').get(id) as Referral | undefined;
export const referralOf = (user: string) => db.prepare('SELECT * FROM referrals WHERE user_id = ?').get(user) as Referral | undefined;

/** Each player has one permanent invite code. */
export function inviteCode(user: string): string {
  const find = () => (db.prepare('SELECT code FROM referral_codes WHERE user_id = ?').get(user) as { code: string } | undefined)?.code;
  for (let i = 0; i < 20; i++) {
    const code = find();
    if (code) return code;
    db.prepare('INSERT OR IGNORE INTO referral_codes(code, user_id) VALUES (?, ?)').run(newKey(6), user);
  }
  throw new Error('no free invite code');
}

/** Why this player cannot enter a code, or null if they can. */
function blocked(user: string): string | null {
  const u = getUser(user);
  if (!u?.accepted_at) return 'Accept the terms first.';
  if (u.frozen) return 'Your account is frozen. Contact staff.';
  if (referralOf(user)) return 'You already used an invite code.';
  if (Date.now() - u.accepted_at > CLAIM_DAYS * DAY) return `Invite codes are only for new players, in their first ${CLAIM_DAYS} days.`;
  if (db.prepare('SELECT 1 FROM recoveries WHERE new_id = ? OR old_id = ?').get(user, user)) return 'This account belongs to an earlier player, so it cannot use an invite code.';
  return null;
}
export const canClaim = (user: string) => blocked(user) === null;

export function claimReferral(user: string, code: string): Referral {
  return db.transaction(() => {
    const no = blocked(user);
    if (no) throw new UserError(no);
    const row = db.prepare('SELECT user_id FROM referral_codes WHERE code = ?').get(normalise(code)) as { user_id: string } | undefined;
    const friend = row && currentOwner(row.user_id);
    if (!friend || getUser(friend)!.frozen) throw new UserError('This invite code is not valid.');
    if (friend === user) throw new UserError('You cannot use your own invite code.');
    if (referralOf(friend)?.referrer_id === user) throw new UserError('You invited this player, so they cannot invite you.');
    const id = db.prepare(`INSERT INTO referrals(user_id, referrer_id, bonus, status, at) VALUES (?, ?, ?, 'waiting', ?)`).run(user, friend, config.referralBonus, Date.now()).lastInsertRowid;
    return getReferral(Number(id))!;
  })();
}

export function progress(r: Referral) {
  const deposited = (db.prepare(`SELECT COALESCE(SUM(amount), 0) s FROM transfers WHERE kind = 'deposit' AND dst = ?`).get(r.user_id) as { s: number }).s;
  // Matches with the inviter, or with others they invited, prove nothing. Neither does one that ends at once.
  const { n } = db.prepare(`SELECT COUNT(*) n FROM (SELECT CASE p0 WHEN @u THEN p1 ELSE p0 END other FROM matches
      WHERE (p0 = @u OR p1 = @u) AND status = 'settled' AND started_at IS NOT NULL AND ended_at - started_at >= 60000)
    WHERE other != @r AND other NOT IN (SELECT user_id FROM referrals WHERE referrer_id = @r)`).get({ u: r.user_id, r: r.referrer_id }) as { n: number };
  const cups = (db.prepare(`SELECT COUNT(*) n FROM entries e JOIN tournaments t ON t.id = e.tournament_id WHERE e.user_id = ? AND e.status = 'in' AND e.place IS NOT NULL AND t.status = 'done'`).get(r.user_id) as { n: number }).n;
  const matches = n + cups;
  return { deposited, matches, done: deposited >= config.referralDeposit && matches >= config.referralMatches };
}

/** Signs of a second account. They help staff decide. None of them is proof, and neither is their absence. */
export function checks(r: Referral): Check[] {
  const out: Check[] = [];
  const add = (level: Check['level'], text: string) => out.push({ level, text });
  const invited = r.user_id, by = r.referrer_id;
  // The inviter, and everyone else they invited.
  const ring = (db.prepare('SELECT user_id FROM referrals WHERE referrer_id = ? AND user_id != ?').all(by, invited) as { user_id: string }[]).map((x) => x.user_id);
  const who = (ids: string[]) => ids.slice(0, 5).map((id) => (id === by ? 'the inviter' : `<@${id}>`)).join(', ');
  const same = (column: 'device' | 'ip_hash') => (db.prepare(`SELECT DISTINCT b.user_id id FROM logins a JOIN logins b ON a.${column} = b.${column} WHERE a.user_id = ? AND b.user_id != ?`).all(invited, invited) as { id: string }[])
    .map((x) => x.id).filter((id) => id === by || ring.includes(id));
  const device = same('device'), ip = same('ip_hash').filter((id) => !device.includes(id));
  if (device.length) add('bad', `Same browser as ${who(device)}`);
  if (ip.length) add('warn', `Same internet address as ${who(ip)}. This can also be family, a shared Wi-Fi or a mobile network`);
  if (!db.prepare('SELECT 1 FROM logins WHERE user_id = ?').get(invited)) add('warn', 'Never opened a match page, so browser and internet address are unknown');
  else if (!db.prepare('SELECT 1 FROM logins WHERE user_id = ?').get(by)) add('warn', 'The inviter never opened a match page, so the two cannot be compared');
  else if (!device.length && !ip.length) add('good', 'Different browser and internet address');

  const wallet = (db.prepare(`SELECT DISTINCT b.user_id id FROM withdrawals a JOIN withdrawals b ON a.address = b.address WHERE a.user_id = ? AND b.user_id != ?`).all(invited, invited) as { id: string }[]).map((x) => x.id);
  if (wallet.length) add('bad', `Withdrew to the same Litecoin address as ${who(wallet)}`);

  const days = Math.floor(accountAge(invited) / DAY);
  if (days < 7) add('bad', `Discord account is only ${days} days old`);
  else if (days < 30) add('warn', `Discord account is ${days} days old`);
  else add('good', `Discord account is ${Number.isFinite(days) ? (days < 730 ? `${days} days` : `${Math.floor(days / 365)} years`) : 'not new'}${Number.isFinite(days) ? ' old' : ''}`);

  const together = (db.prepare(`SELECT COUNT(*) n FROM matches WHERE stake > 0 AND started_at IS NOT NULL AND ((p0 = @a AND p1 = @b) OR (p0 = @b AND p1 = @a))`).get({ a: invited, b: by }) as { n: number }).n;
  if (together) add('warn', `Played ${together} staked ${together === 1 ? 'match' : 'matches'} against the inviter`);
  const flagged = (db.prepare('SELECT COUNT(*) n FROM matches WHERE risk > 0 AND (p0 = ? OR p1 = ?)').get(invited, invited) as { n: number }).n;
  if (flagged) add('warn', `${flagged} of their matches have fraud flags`);
  if (getUser(invited)!.frozen) add('bad', 'The invited account is frozen');
  if (getUser(currentOwner(by))!.frozen) add('bad', 'The inviter is frozen');
  const lately = (db.prepare('SELECT COUNT(*) n FROM referrals WHERE referrer_id = ? AND at > ? AND id != ?').get(by, r.at - DAY, r.id) as { n: number }).n;
  if (lately >= 4) add('warn', `The inviter brought ${lately + 1} players in about a day`);
  const refused = (db.prepare(`SELECT COUNT(*) n FROM referrals WHERE referrer_id = ? AND status = 'rejected'`).get(by) as { n: number }).n;
  if (refused) add('warn', `${refused} earlier ${refused === 1 ? 'invite' : 'invites'} of this inviter ${refused === 1 ? 'was' : 'were'} rejected`);
  return out;
}
export const verdict = (c: Check[]): Check => (c.some((x) => x.level === 'bad') ? { level: 'bad', text: 'Probably a second account' }
  : c.some((x) => x.level === 'warn') ? { level: 'warn', text: 'Look closer' } : { level: 'good', text: 'Looks like a real player' });

/** The house pays from the fees it earned, and the owner covers the rest. */
function fromHouse(to: string, amount: number, kind: string, id: number, ref: string) {
  const short = amount - balance('house');
  if (short > 0) transfer('external', 'house', short, 'sponsor', ref);
  transfer('house', to, amount, kind, String(id));
}
export const friendBonus = (deposit: number) => {
  const extra = Math.round((deposit * config.friendBps) / 10_000 / CENT) * CENT;
  return config.friendMax ? Math.min(extra, config.friendMax) : extra;
};
/**
 * Pays an approved player the extra on their first deposit, once. It must be their first deposit ever, made after
 * they entered the code. If they deposit before staff decide, it is paid at the approval.
 */
export function payFriendBonus(id: number): number {
  const paid = db.transaction(() => {
    const r = getReferral(id);
    if (r?.status !== 'paid' || db.prepare(`SELECT 1 FROM transfers WHERE kind = 'deposit_bonus' AND ref = ?`).get(String(id))) return null;
    const to = currentOwner(r.user_id);
    if (getUser(to)!.frozen || isLocked(to)) return null; // tried again later
    const first = db.prepare(`SELECT amount, at FROM transfers WHERE kind = 'deposit' AND dst IN (?, ?) ORDER BY id LIMIT 1`).get(r.user_id, to) as { amount: number; at: number } | undefined;
    if (!first || first.at < r.at) return null;
    const amount = friendBonus(first.amount);
    if (amount < CENT) return null;
    fromHouse(to, amount, 'deposit_bonus', id, `b${id}`);
    return { user: to, amount };
  })();
  if (paid) bus.emit('referral:deposit', paid);
  return paid?.amount ?? 0;
}
function payFriendBonuses() {
  for (const { id } of db.prepare(`SELECT r.id FROM referrals r WHERE r.status = 'paid' AND r.user_id NOT LIKE 'removed-%' AND NOT EXISTS (SELECT 1 FROM transfers WHERE kind = 'deposit_bonus' AND ref = CAST(r.id AS TEXT))`).all() as { id: number }[])
    try { payFriendBonus(id); } catch (e) { console.error(`deposit bonus ${id}`, e); }
}
bus.on('invoice', (v) => { if (v.status === 'paid') payFriendBonuses(); }); // at once, so the player sees the full balance

/** Sends everyone who did enough to staff. */
export function processReferrals() {
  payFriendBonuses();
  for (const r of db.prepare(`SELECT * FROM referrals WHERE status = 'waiting'`).all() as Referral[]) {
    try {
      if (!progress(r).done) continue;
      db.prepare(`UPDATE referrals SET status = 'review', ready_at = ? WHERE id = ?`).run(Date.now(), r.id);
      bus.emit('referral', getReferral(r.id)!);
    } catch (e) { console.error(`referral ${r.id}`, e); }
  }
}

/** Staff decide. Approving also unlocks the first deposit bonus of the invited player. */
export function decideReferral(id: number, staff: string, approve: boolean): Referral {
  const done = db.transaction(() => {
    const r = getReferral(id);
    if (!r) throw new UserError('This referral no longer exists.');
    if (r.status === 'waiting' && approve) throw new UserError('This player has not finished the steps yet.');
    if (r.status !== 'review' && r.status !== 'waiting') throw new UserError('This referral was already decided.');
    const to = currentOwner(r.referrer_id);
    if (approve) {
      if (staff === to || staff === r.user_id) throw new UserError('This is your own referral. Another staff member has to decide.');
      if (getUser(to)!.frozen) throw new UserError('The inviter is frozen. Unfreeze them first, or reject.');
      if (isLocked(to)) throw new UserError('The account of the inviter is being recovered. Decide that first.');
      fromHouse(to, r.bonus, 'referral', id, `r${id}`);
    }
    db.prepare('UPDATE referrals SET status = ?, by_staff = ?, closed_at = ? WHERE id = ?').run(approve ? 'paid' : 'rejected', staff, Date.now(), id);
    return getReferral(id)!;
  })();
  bus.emit('referral', done);
  if (approve) try { payFriendBonus(id); } catch (e) { console.error(`deposit bonus ${id}`, e); } // the approval itself is done, and this is tried again
  return done;
}

/** What a player sees about the people they invited. */
export const inviteStats = (user: string) => db.prepare(`SELECT COUNT(*) total, COALESCE(SUM(status = 'waiting'), 0) waiting, COALESCE(SUM(status = 'review'), 0) review, COALESCE(SUM(status = 'paid'), 0) paid,
  COALESCE(SUM(CASE status WHEN 'paid' THEN bonus END), 0) earned FROM referrals WHERE referrer_id = ?`).get(user) as { total: number; waiting: number; review: number; paid: number; earned: number };

/** What the invited player gets, in words. Empty if it is off. */
export const friendOffer = config.friendBps ? `${config.friendBps / 100}% extra on their first deposit${config.friendMax ? `, up to ${formatUsd(config.friendMax)}` : ''}` : '';
/** What an invited player has to do, in words. Empty if nothing. */
export const steps = [config.referralDeposit > 0 && `deposit ${formatUsd(config.referralDeposit)} or more`, config.referralMatches > 0 && `finish ${config.referralMatches} matches`].filter(Boolean).join(' and ');
