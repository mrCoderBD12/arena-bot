import { config } from './config.ts';
import { db } from './db.ts';
import { formatUsd } from './money.ts';
import type { Match } from './matches.ts';

export interface Flag { code: string; score: number; detail: string }

const DAY = 86_400_000;
const accountAge = (id: string) => (/^\d{15,}$/.test(id) ? Date.now() - (Number(BigInt(id) >> 22n) + 1_420_070_400_000) : Infinity);

/** Looks for collusion and automated play in a finished match. Signals are hints for staff, not proof. */
export function inspect(m: Match): Flag[] {
  if (m.stake === 0) return [];
  const flags: Flag[] = [];
  const add = (code: string, score: number, detail: string) => flags.push({ code, score, detail });

  const shared = (col: 'device' | 'ip_hash') =>
    db.prepare(`SELECT 1 FROM logins a JOIN logins b ON a.${col} = b.${col}
      WHERE a.user_id = ? AND b.user_id = ? AND a.at > ? AND b.at > ? LIMIT 1`).get(m.p0, m.p1, Date.now() - 30 * DAY, Date.now() - 30 * DAY);
  if (shared('device')) add('SAME_DEVICE', 100, 'Both accounts have logged in from the same browser');
  else if (shared('ip_hash')) add('SAME_IP', 60, 'Both accounts have used the same IP address');

  const pair = db.prepare(`SELECT p0, p1, winner FROM matches WHERE stake > 0 AND winner IS NOT NULL AND id != ? AND ended_at > ?
      AND ((p0 = ? AND p1 = ?) OR (p0 = ? AND p1 = ?))`).all(m.id, Date.now() - DAY, m.p0, m.p1, m.p1, m.p0) as { p0: string; p1: string; winner: number }[];
  const winners = [...pair.map((r) => (r.winner === 0 ? r.p0 : r.p1)), ...(m.winner === null ? [] : [m.winner === 0 ? m.p0 : m.p1])];
  if (winners.length >= 5) {
    add('REPEAT_PAIR', 30, `These two played ${winners.length} staked matches in 24 hours`);
    const top = Math.max(winners.filter((w) => w === m.p0).length, winners.filter((w) => w === m.p1).length);
    if (top / winners.length >= 0.8) add('ONE_SIDED_PAIR', 40, `One of them won ${top} of ${winners.length}`);
  }

  const moves = db.prepare('SELECT seat, ms FROM moves WHERE match_id = ? ORDER BY n').all(m.id) as { seat: number; ms: number }[];
  if (m.winner !== null && moves.length < 8) add('QUICK_LOSS', 35, `Match ended after only ${moves.length} actions`);

  if (m.game === 'chess' && m.winner !== null) {
    // People speed up and slow down. A steady rhythm after the opening suggests a relayed engine.
    const t = moves.filter((x) => x.seat === m.winner).slice(6).map((x) => x.ms);
    if (t.length >= 15) {
      const mean = t.reduce((a, b) => a + b, 0) / t.length;
      const cv = Math.sqrt(t.reduce((a, b) => a + (b - mean) ** 2, 0) / t.length) / mean;
      if (mean > 1500 && cv < 0.25) add('STEADY_TIMING', 45, `Winner's move times are unusually even (about ${(mean / 1000).toFixed(1)}s each)`);
    }
  }
  for (const id of [m.p0, m.p1]) if (accountAge(id) < 7 * DAY) add('NEW_ACCOUNT', 20, `<@${id}> has a Discord account less than 7 days old`);
  return flags;
}

export const shouldHold = (flags: Flag[]) => flags.reduce((a, f) => a + f.score, 0) >= config.holdScore;

export function withdrawalNotes(userId: string): string[] {
  const one = (sql: string) => (db.prepare(sql).get(userId) as { s: number | null }).s ?? 0;
  const notes: string[] = [];
  const deposited = one(`SELECT SUM(amount) s FROM transfers WHERE kind = 'deposit' AND dst = ?`);
  const staked = one(`SELECT SUM(amount) s FROM transfers WHERE kind IN ('stake','entry') AND src = ?`);
  if (deposited > 0 && staked < deposited / 2) notes.push('Played less than half of what they deposited');
  const added = one(`SELECT SUM(amount) s FROM transfers WHERE kind = 'adjust_in' AND dst = ?`);
  if (added) notes.push(`Staff added ${formatUsd(added)} to this balance by hand`);
  const flagged = (db.prepare(`SELECT COUNT(DISTINCT m.id) s FROM flags f JOIN matches m ON m.id = f.match_id WHERE m.p0 = ? OR m.p1 = ?`).get(userId, userId) as { s: number }).s;
  if (flagged) notes.push(`${flagged} of their matches have fraud flags`);
  if (db.prepare(`SELECT 1 FROM recoveries WHERE new_id = ? AND status = 'done' AND ready_at > ?`).get(userId, Date.now() - 7 * DAY)) notes.push('Took over another account with a safekey in the last 7 days');
  return notes;
}
