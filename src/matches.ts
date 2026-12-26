import { CENT } from './money.ts';
import { randomBytes, randomInt } from 'node:crypto';
import { bus } from './bus.ts';
import { config } from './config.ts';
import { db, sha256 } from './db.ts';
import { board, chessMove, chessTimeout, chessTurn, newChess, type ChessState } from './games/chess.ts';
import { legalTokens, ludoMove, ludoRoll, newLudo, type LudoState } from './games/ludo.ts';
import { IllegalMove, other, type Outcome, type Seat } from './games/types.ts';
import { inspect, shouldHold, type Flag } from './fraud.ts';
import { balance, getUser, isLocked, transfer, UserError } from './ledger.ts';

export type Game = 'chess' | 'ludo';
export interface Match {
  id: string; game: Game; stake: number; fee_bps: number; p0: string; p1: string;
  status: 'waiting' | 'active' | 'held' | 'settled' | 'refunded';
  state: string | null; winner: Seat | null; reason: string | null;
  server_seed: string; seed_hash: string; client_seed0: string | null; client_seed1: string | null;
  risk: number; thread_id: string | null; created_at: number; started_at: number | null; ended_at: number | null;
}

export const getMatch = (id: string) => db.prepare('SELECT * FROM matches WHERE id = ?').get(id) as Match | undefined;
const must = (id: string) => { const m = getMatch(id); if (!m) throw new UserError('Match not found.'); return m; };
export const flagsOf = (id: string) => db.prepare('SELECT code, score, detail FROM flags WHERE match_id = ?').all(id) as Flag[];
/** What the winner gets. The fee is rounded down to a whole cent. */
export const prize = (stake: number, feeBps: number) => stake * 2 - Math.floor((stake * 2 * feeBps) / 10_000 / CENT) * CENT;
export const payout = (m: Match) => prize(m.stake, m.fee_bps);
export const openMatchOf = (user: string) =>
  db.prepare(`SELECT * FROM matches WHERE status IN ('waiting','active') AND (p0 = ? OR p1 = ?)`).get(user, user) as Match | undefined;
export const seatOf = (m: Match, user: string): Seat | null => (m.p0 === user ? 0 : m.p1 === user ? 1 : null);

/* ---------- matchmaking ---------- */

const QUEUE_TTL = 10 * 60_000;

/** Joins the queue, or starts a match at once if someone is waiting for the same game and stake. */
export function enqueue(user: string, game: Game, stake: number): Match | null {
  const u = getUser(user);
  if (!u?.accepted_at) throw new UserError('Accept the rules first.');
  if (u.frozen) throw new UserError('Your account is frozen. Contact staff.');
  if (isLocked(user)) throw new UserError('This account is being recovered. Open Safekey in the wallet channel.');
  if (!config.stakes.includes(stake)) throw new UserError('That stake is not available.');
  if (openMatchOf(user)) throw new UserError('Finish your current match first.');
  if (balance(user) < stake) throw new UserError('Not enough balance for that stake.');

  const match = db.transaction(() => {
    db.prepare('DELETE FROM queue WHERE user_id = ? OR at < ?').run(user, Date.now() - QUEUE_TTL);
    const waiting = db.prepare(`SELECT q.user_id FROM queue q JOIN users u ON u.id = q.user_id JOIN accounts a ON a.id = q.user_id
      WHERE q.game = ? AND q.stake = ? AND u.frozen = 0 AND a.balance >= q.stake ORDER BY q.at LIMIT 1`).get(game, stake) as { user_id: string } | undefined;
    if (!waiting) {
      db.prepare('INSERT INTO queue VALUES (?, ?, ?, ?)').run(user, game, stake, Date.now());
      return null;
    }
    db.prepare('DELETE FROM queue WHERE user_id = ?').run(waiting.user_id);
    return create(game, stake, waiting.user_id, user);
  })();
  if (match) bus.emit('match:created', match);
  return match;
}
/** Who is waiting for an opponent, without names. */
export const queueCounts = () => db.prepare('SELECT game, stake, COUNT(*) n FROM queue WHERE at >= ? GROUP BY game, stake ORDER BY game, stake')
  .all(Date.now() - QUEUE_TTL) as { game: Game; stake: number; n: number }[];
export const leaveQueue = (user: string) => db.prepare('DELETE FROM queue WHERE user_id = ?').run(user).changes > 0;

function create(game: Game, stake: number, a: string, b: string): Match {
  const id = randomBytes(5).toString('hex');
  const [p0, p1] = randomInt(2) ? [a, b] : [b, a];
  const seed = randomBytes(32).toString('hex');
  db.prepare(`INSERT INTO matches(id, game, stake, fee_bps, p0, p1, status, server_seed, seed_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`).run(id, game, stake, config.feeBps, p0, p1, seed, sha256(seed), Date.now());
  if (stake > 0) for (const p of [p0, p1]) transfer(p, 'escrow', stake, 'stake', `${id}:${p}`);
  return must(id);
}

/* ---------- match keys and web sessions ---------- */

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O or 1/I
export const normalise = (k: string) => k.toUpperCase().replace(/[^0-9A-Z]/g, '');

export const newKey = (length: number) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
export const pretty = (k: string) => k.replace(/(.{4})(?=.)/g, '$1-');

/** Issues a one-time login key. An earlier unused key for the same player stops working. */
export function issueKey(matchId: string, user: string): string {
  const m = must(matchId);
  const seat = seatOf(m, user);
  if (seat === null) throw new UserError('You are not a player in this match.');
  if (m.status !== 'waiting' && m.status !== 'active') throw new UserError('This match is over.');
  const raw = newKey(12);
  db.prepare('INSERT INTO match_keys VALUES (?, ?, ?) ON CONFLICT(match_id, seat) DO UPDATE SET key_hash = excluded.key_hash').run(matchId, seat, sha256(raw));
  return pretty(raw);
}

export function login(key: string, ip: string, device: string): { token: string; matchId: string; seat: Seat } {
  return db.transaction(() => {
    const row = db.prepare('DELETE FROM match_keys WHERE key_hash = ? RETURNING match_id, seat').get(sha256(normalise(key))) as { match_id: string; seat: Seat } | undefined;
    const m = row && getMatch(row.match_id);
    if (!m || (m.status !== 'waiting' && m.status !== 'active')) throw new UserError('This key is wrong, already used, or expired. Get a new one in Discord.');
    const token = randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM sessions WHERE (match_id = ? AND seat = ?) OR expires_at < ?').run(m.id, row.seat, Date.now());
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(sha256(token), m.id, row.seat, Date.now() + config.matchDays * 86_400_000);
    db.prepare('INSERT INTO logins VALUES (?, ?, ?, ?, ?)').run(m.id, row.seat === 0 ? m.p0 : m.p1, sha256(config.ipSalt + ip), device, Date.now());
    return { token, matchId: m.id, seat: row.seat };
  })();
}
export const session = (token: string) =>
  db.prepare('SELECT match_id AS matchId, seat FROM sessions WHERE token_hash = ? AND expires_at > ?').get(sha256(token), Date.now()) as { matchId: string; seat: Seat } | undefined;

/* ---------- play ---------- */

/** Marks a player ready. The client seed is chosen after the server seed hash is public, so neither side controls the dice. */
export function join(matchId: string, seat: Seat, clientSeed: string) {
  if (!/^[0-9a-f]{32}$/.test(clientSeed)) throw new UserError('Bad client seed.');
  const m = must(matchId);
  if (m.status !== 'waiting') return;
  db.prepare(`UPDATE matches SET client_seed${seat} = COALESCE(client_seed${seat}, ?) WHERE id = ?`).run(clientSeed, matchId);
  const now = Date.now();
  const r = must(matchId);
  if (r.client_seed0 && r.client_seed1) {
    const state = r.game === 'chess' ? newChess(now, config.chessMinutes) : newLudo(now, randomInt(2) as Seat);
    db.prepare(`UPDATE matches SET status = 'active', started_at = ?, state = ? WHERE id = ?`).run(now, JSON.stringify(state), matchId);
    bus.emit('match:started', must(matchId));
  }
  bus.emit('match:update', matchId);
}

export type Action =
  | { t: 'move'; from: string; to: string; promotion?: string }
  | { t: 'roll' } | { t: 'token'; token: number }
  | { t: 'resign' } | { t: 'draw' };

/** Applies one player action. Only this function changes a running game, so results cannot be self-reported. */
export function act(matchId: string, seat: Seat, a: Action, auto = false) {
  const now = Date.now();
  const m = must(matchId);
  if (m.status !== 'active') throw new IllegalMove('The match is not running.');
  if (!auto && expire(m, now)) return;

  let outcome: Outcome | null = null;
  const save = (state: ChessState | LudoState, data: string, since: number) => {
    db.prepare('UPDATE matches SET state = ? WHERE id = ?').run(JSON.stringify(state), matchId);
    db.prepare('INSERT INTO moves SELECT ?, COALESCE(MAX(n), 0) + 1, ?, ?, ?, ? FROM moves WHERE match_id = ?').run(matchId, seat, data, now - since, now, matchId);
  };

  const ended = db.transaction(() => {
    if (a.t === 'resign') outcome = { winner: other(seat), reason: 'opponent resigned' };
    else if (m.game === 'chess') {
      const s = JSON.parse(m.state!) as ChessState;
      if (a.t === 'draw') {
        if (s.drawOffer === other(seat)) outcome = { winner: null, reason: 'draw agreed' };
        else { s.drawOffer = seat; db.prepare('UPDATE matches SET state = ? WHERE id = ?').run(JSON.stringify(s), matchId); }
      } else if (a.t === 'move') {
        const since = s.turnAt;
        const r = chessMove(s, seat, a, now, config.chessIncrement * 1000);
        save(s, r.san, since);
        outcome = r.outcome;
      } else throw new IllegalMove('Not a chess action.');
    } else {
      const s = JSON.parse(m.state!) as LudoState;
      const since = s.turnAt;
      if (!auto) s.missed[seat] = 0;
      if (a.t === 'roll') {
        const d = ludoRoll(s, seat, { server: m.server_seed, client0: m.client_seed0!, client1: m.client_seed1! }, now);
        save(s, `roll ${d}`, since);
      } else if (a.t === 'token') {
        const r = ludoMove(s, seat, a.token, now);
        save(s, `token ${a.token + 1}`, since);
        outcome = r.outcome;
      } else throw new IllegalMove('Not a Ludo action.');
    }
    return outcome ? finish(matchId, outcome) : null;
  })();
  bus.emit('match:update', matchId);
  if (ended) bus.emit('match:ended', ended);
}

/** Records the result, runs fraud checks, then pays or holds. Always called inside a transaction. */
function finish(matchId: string, o: Outcome): Match {
  db.prepare('UPDATE matches SET winner = ?, reason = ?, ended_at = ? WHERE id = ?').run(o.winner, o.reason, Date.now(), matchId);
  const m = must(matchId);
  const flags = inspect(m);
  for (const f of flags) db.prepare('INSERT INTO flags(match_id, code, score, detail, at) VALUES (?, ?, ?, ?, ?)').run(m.id, f.code, f.score, f.detail, Date.now());
  db.prepare('UPDATE matches SET risk = ? WHERE id = ?').run(flags.reduce((a, f) => a + f.score, 0), m.id);
  if (o.winner !== null && shouldHold(flags)) db.prepare(`UPDATE matches SET status = 'held' WHERE id = ?`).run(m.id);
  else pay(m);
  return must(m.id);
}

function pay(m: Match) {
  if (m.winner === null) return refund(m, 'settled');
  if (m.stake > 0) {
    const win = payout(m);
    transfer('escrow', m.winner === 0 ? m.p0 : m.p1, win, 'payout', m.id);
    if (m.stake * 2 > win) transfer('escrow', 'house', m.stake * 2 - win, 'fee', m.id);
  }
  db.prepare(`UPDATE matches SET status = 'settled' WHERE id = ?`).run(m.id);
}
function refund(m: Match, status: 'settled' | 'refunded') {
  if (m.stake > 0) for (const p of [m.p0, m.p1]) transfer('escrow', p, m.stake, 'refund', `${m.id}:${p}`);
  db.prepare('UPDATE matches SET status = ? WHERE id = ?').run(status, m.id);
}

/** Staff decision on a held match. */
export function resolveHeld(matchId: string, decision: 'release' | 'refund' | 'freeze' | 'freeze-winner'): Match {
  const m = db.transaction(() => {
    const h = must(matchId);
    if (h.status !== 'held') throw new UserError('This match was already decided.');
    if (decision === 'release') pay(h); else refund(h, 'refunded');
    if (decision === 'freeze') for (const p of [h.p0, h.p1]) setFrozen(p, true);
    if (decision === 'freeze-winner') setFrozen(h.winner === 0 ? h.p0 : h.p1, true);
    return must(matchId);
  })();
  bus.emit('match:resolved', m);
  return m;
}
/** Staff stop a match that has not finished. Both stakes go back. */
export function cancelMatch(matchId: string): Match {
  const m = db.transaction(() => {
    const o = must(matchId);
    if (o.status !== 'waiting' && o.status !== 'active') throw new UserError('This match is not running.');
    db.prepare('UPDATE matches SET reason = ?, ended_at = ? WHERE id = ?').run('cancelled by staff', Date.now(), matchId);
    refund(o, 'refunded');
    return must(matchId);
  })();
  bus.emit('match:update', m.id);
  bus.emit('match:ended', m);
  return m;
}
export function setFrozen(user: string, frozen: boolean) {
  db.prepare('UPDATE users SET frozen = ? WHERE id = ?').run(frozen ? 1 : 0, user);
  if (frozen) leaveQueue(user);
}

/* ---------- clocks ---------- */

/** Applies any deadline that has passed. Returns true if it changed the match. */
function expire(m: Match, now: number): boolean {
  if (m.game === 'chess') {
    const o = chessTimeout(JSON.parse(m.state!) as ChessState, now);
    if (!o) return false;
    const ended = db.transaction(() => finish(m.id, o))();
    bus.emit('match:update', m.id);
    bus.emit('match:ended', ended);
    return true;
  }
  const s = JSON.parse(m.state!) as LudoState;
  if (now - s.turnAt < config.ludoTurnSeconds * 1000) return false;
  const seat = s.turn;
  if (++s.missed[seat] >= 3) {
    const ended = db.transaction(() => finish(m.id, { winner: other(seat), reason: 'opponent missed three turns' }))();
    bus.emit('match:update', m.id);
    bus.emit('match:ended', ended);
    return true;
  }
  // Play for the absent player so the opponent is not stuck.
  db.prepare('UPDATE matches SET state = ? WHERE id = ?').run(JSON.stringify(s), m.id);
  if (s.phase === 'roll') act(m.id, seat, { t: 'roll' }, true);
  const after = JSON.parse(must(m.id).state!) as LudoState;
  if (after.turn === seat && after.phase === 'move') act(m.id, seat, { t: 'token', token: legalTokens(after)[0]! }, true);
  return true;
}

export function tick(now = Date.now()) {
  for (const m of db.prepare(`SELECT * FROM matches WHERE status = 'active'`).all() as Match[]) {
    try { expire(m, now); } catch (e) { console.error(`clock error in match ${m.id}`, e); }
  }
  for (const m of db.prepare(`SELECT * FROM matches WHERE status = 'waiting' AND created_at < ?`).all(now - config.joinMinutes * 60_000) as Match[]) {
    const r = db.transaction(() => {
      db.prepare('UPDATE matches SET reason = ?, ended_at = ? WHERE id = ?').run('a player did not join in time', now, m.id);
      refund(m, 'refunded');
      return must(m.id);
    })();
    bus.emit('match:update', m.id);
    bus.emit('match:ended', r);
  }
}

/**
 * Removes the page of matches that ended some days ago: every move, the final position and the logins to it.
 * The result line stays, because balances, statistics and fraud checks are based on it. Discord threads are removed by the bot.
 */
export function purgeMatches(now = Date.now()): number {
  const old = `SELECT id FROM matches WHERE status IN ('settled','refunded') AND ended_at < ${Math.floor(now - config.matchDays * 86_400_000)}`;
  return db.transaction(() => {
    for (const t of ['moves', 'chess_checks', 'sessions', 'match_keys']) db.prepare(`DELETE FROM ${t} WHERE match_id IN (${old})`).run();
    return db.prepare(`UPDATE matches SET state = NULL WHERE state IS NOT NULL AND id IN (${old})`).run().changes;
  })();
}

/** After a restart, nobody should lose time for the outage. */
export function resumeClocks() {
  const now = Date.now();
  for (const m of db.prepare(`SELECT id, state FROM matches WHERE status = 'active'`).all() as Match[])
    db.prepare('UPDATE matches SET state = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(m.state!), turnAt: now }), m.id);
  db.prepare(`UPDATE matches SET created_at = ? WHERE status = 'waiting'`).run(now);
}

/* ---------- what a player's browser sees ---------- */

export function view(matchId: string, seat: Seat) {
  const m = must(matchId);
  const over = m.ended_at !== null;
  const base = {
    id: m.id, game: m.game, status: m.status, seat, stake: m.stake, payout: payout(m), now: Date.now(),
    names: [getUser(m.p0)!.name, getUser(m.p1)!.name], ready: [!!m.client_seed0, !!m.client_seed1],
    joinBy: m.created_at + config.joinMinutes * 60_000,
    winner: m.winner, reason: m.reason, seedHash: m.seed_hash,
    // The server seed stays secret until the game is over.
    seeds: over ? { server: m.server_seed, client0: m.client_seed0, client1: m.client_seed1 } : null,
  };
  if (!m.state) return base;
  if (m.game === 'chess') {
    const s = JSON.parse(m.state) as ChessState;
    const c = board(s);
    const mine = !over && chessTurn(s) === seat;
    const plies = c.history({ verbose: true }).map((x) => [x.from, x.to, x.after.split(' ')[0]]); // for looking back at earlier moves
    return { ...base, chess: {
      fen: c.fen(), san: s.moves, turn: chessTurn(s), clocks: s.clocks, turnAt: s.turnAt, drawOffer: s.drawOffer,
      check: c.inCheck(), plies,
      legal: mine ? c.moves({ verbose: true }).map((x) => ({ from: x.from, to: x.to, promotion: x.promotion })) : [],
    } };
  }
  const s = JSON.parse(m.state) as LudoState;
  return { ...base, ludo: { ...s, turnMs: config.ludoTurnSeconds * 1000, legal: !over && s.turn === seat ? legalTokens(s) : [] } };
}
