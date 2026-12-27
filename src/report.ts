import { audit, balance } from './ledger.ts';
import { db } from './db.ts';

const DAY = 86_400_000;
/** Finished matches per UTC day, oldest first, with empty days included. */
export function daily(days: number) {
  const today = Math.floor(Date.now() / DAY);
  const rows = db.prepare(`SELECT ended_at / ${DAY} d, game, COUNT(*) n FROM matches WHERE status IN ('settled','held') AND ended_at >= ? GROUP BY 1, 2`)
    .all((today - days + 1) * DAY) as { d: number; game: string; n: number }[];
  return Array.from({ length: days }, (_, i) => {
    const d = today - days + 1 + i, n = (g: string) => rows.find((r) => r.d === d && r.game === g)?.n ?? 0;
    return { day: d * DAY, chess: n('chess'), ludo: n('ludo') };
  });
}

export interface Player {
  user: string; username: string | null; user_id: string; safekey: string | null; safekey_at: number | null; balance: number;
  deposited: number; withdrawn: number; staked: number; won: number; wins: number; losses: number; draws: number; flagged: number;
  status: string; moved_to: string | null; note: string; joined_at: number | null; last_seen: number | null;
}
export const player = (id: string) => db.prepare('SELECT * FROM players WHERE user_id = ?').get(id) as Player | undefined;
export interface Rank { user_id: string; wins: number; losses: number }
export const leaderboard = (game: 'chess' | 'ludo', limit = 10) => db.prepare(`
  SELECT u.id user_id, SUM((m.winner = 0) = (m.p0 = u.id)) wins, SUM((m.winner = 0) != (m.p0 = u.id)) losses
  FROM matches m JOIN users u ON u.id IN (m.p0, m.p1) WHERE m.game = ? AND m.status = 'settled' AND m.winner IS NOT NULL AND u.frozen = 0
  GROUP BY u.id HAVING wins > 0 ORDER BY wins DESC, losses LIMIT ?`).all(game, limit) as Rank[];

export function report(from: number, to: number) {
  const sum = (sql: string) => (db.prepare(sql).get(from, to) as { s: number | null }).s ?? 0;
  const kind = (k: string) => sum(`SELECT SUM(amount) s FROM transfers WHERE kind = '${k}' AND at >= ? AND at < ?`);
  const count = (where: string) => sum(`SELECT COUNT(*) s FROM matches WHERE ${where} AND ended_at >= ? AND ended_at < ?`);
  const top = db.prepare(`SELECT CASE winner WHEN 0 THEN p0 ELSE p1 END id, COUNT(*) wins FROM matches
    WHERE CASE winner WHEN 0 THEN p0 ELSE p1 END NOT LIKE 'removed-%' AND winner IS NOT NULL AND status = 'settled' AND ended_at >= ? AND ended_at < ? GROUP BY 1 ORDER BY 2 DESC LIMIT 5`).all(from, to) as { id: string; wins: number }[];
  return {
    chess: count(`game = 'chess' AND status != 'refunded'`), ludo: count(`game = 'ludo' AND status != 'refunded'`),
    refunded: count(`status = 'refunded'`), flagged: count('risk > 0'),
    held: (db.prepare(`SELECT COUNT(*) s FROM matches WHERE status = 'held'`).get() as { s: number }).s,
    deposits: kind('deposit'), withdrawals: kind('withdraw'), staked: kind('stake'), fees: kind('fee'), entries: kind('entry_fee'), prizes: kind('prize'), referrals: kind('referral'), depositBonus: kind('deposit_bonus'),
    tournaments: sum(`SELECT COUNT(*) s FROM tournaments WHERE status = 'done' AND ended_at >= ? AND ended_at < ?`), adjusted: kind('adjust_in') - kind('adjust_out'),
    owed: (db.prepare(`SELECT COALESCE(SUM(a.balance), 0) s FROM accounts a JOIN users u ON u.id = a.id`).get() as { s: number }).s + balance('escrow'),
    house: balance('house'), top, problems: audit(),
  };
}
