import { audit, balance } from './ledger.ts';
import { db } from './db.ts';

export function report(from: number, to: number) {
  const sum = (sql: string) => (db.prepare(sql).get(from, to) as { s: number | null }).s ?? 0;
  const kind = (k: string) => sum(`SELECT SUM(amount) s FROM transfers WHERE kind = '${k}' AND at >= ? AND at < ?`);
  const count = (where: string) => sum(`SELECT COUNT(*) s FROM matches WHERE ${where} AND ended_at >= ? AND ended_at < ?`);
  const top = db.prepare(`SELECT CASE winner WHEN 0 THEN p0 ELSE p1 END id, COUNT(*) wins FROM matches
    WHERE winner IS NOT NULL AND status = 'settled' AND ended_at >= ? AND ended_at < ? GROUP BY 1 ORDER BY 2 DESC LIMIT 5`).all(from, to) as { id: string; wins: number }[];
  return {
    chess: count(`game = 'chess' AND status != 'refunded'`), ludo: count(`game = 'ludo' AND status != 'refunded'`),
    refunded: count(`status = 'refunded'`), flagged: count('risk > 0'),
    held: (db.prepare(`SELECT COUNT(*) s FROM matches WHERE status = 'held'`).get() as { s: number }).s,
    deposits: kind('deposit'), withdrawals: kind('withdraw'), staked: kind('stake'), fees: kind('fee'),
    owed: (db.prepare(`SELECT COALESCE(SUM(a.balance), 0) s FROM accounts a JOIN users u ON u.id = a.id`).get() as { s: number }).s + balance('escrow'),
    house: balance('house'), top, problems: audit(),
  };
}
