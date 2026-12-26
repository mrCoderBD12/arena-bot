import { Chess } from 'chess.js';
import { bus } from './bus.ts';
import { config } from './config.ts';
import { db, getSetting, setSetting } from './db.ts';
import { Engine, findEngine, type Verdict } from './engine.ts';
import type { ChessState } from './games/chess.ts';
import type { Flag } from './fraud.ts';

/**
 * Compares chess moves with Stockfish. Strong people often find the engine's move too, so only positions
 * that say something are counted, and the limits were set with real games (see "Fraud checks" in the README).
 * Changing FROM, NODES or the rules in count() means measuring the limits again.
 */
const FROM = 16; // the first eight moves of each side are often learned by heart
const NODES = 100_000;

interface Row extends Verdict { ply: number }
interface Game { id: string; p0: string; p1: string; status: string; state: string | null; winner: number | null }
/** n: counted moves. hits: same move as the engine. loss: winning chance given away, in percent, summed. */
export interface Score { n: number; hits: number; loss: number }

const percent = (cp: number) => 100 / (1 + Math.exp(-0.00368208 * cp));

/** Scores both sides. A move is scored once the position after it was looked at too. */
export function count(moves: string[], rows: Row[]): [Score, Score] {
  const out: [Score, Score] = [{ n: 0, hits: 0, loss: 0 }, { n: 0, hits: 0, loss: 0 }];
  const at = new Map(rows.map((r) => [r.ply, r])), c = new Chess();
  let taken: string | null = null; // where the last move captured
  moves.forEach((san, ply) => {
    const r = at.get(ply), legal = r ? c.moves().length : 0, m = c.move(san), next = at.get(ply + 1);
    const recapture = !!r && taken === r.best.slice(2, 4);
    taken = m.captured ? m.to : null;
    const after = next ? -next.cp : c.isCheckmate() ? 10_000 : c.isGameOver() ? 0 : null;
    // Left out: few choices, taking back, a decided game, and positions where one move is plainly the only one.
    if (!r || after === null || legal < 6 || recapture || Math.abs(r.cp) > 500 || r.second === null || percent(r.cp) - percent(r.second) > 20) return;
    const s = out[ply % 2]!;
    s.n++;
    if (m.from + m.to + (m.promotion ?? '') === r.best) s.hits++;
    else s.loss += Math.max(0, percent(r.cp) - percent(after));
  });
  return out;
}

/* ---------- verdict ---------- */

const rate = (s: Score) => s.hits / s.n, given = (s: Score) => s.loss / s.n;
/** One match is enough only if many moves could be counted. Honest strong players do have short games without a mistake. */
export const sure = (s: Score) => (s.n >= 30 && rate(s) >= 0.78 && given(s) <= 0.35) || (s.n >= 22 && rate(s) >= 0.86 && given(s) <= 0.3);
/** Several matches together: nobody keeps this up by hand in fast games. */
export const sureLong = (s: Score) => (s.n >= 35 && rate(s) >= 0.7 && given(s) <= 0.5) || (s.n >= 60 && rate(s) >= 0.62 && given(s) <= 0.8);
/** The match that triggers the alarm has to look the same, so a clean match is never held for older ones. */
const likely = (s: Score) => rate(s) >= 0.5 && given(s) <= 1.2;

const rowsOf = (id: string) => db.prepare('SELECT ply, best, cp, second FROM chess_checks WHERE match_id = ? ORDER BY ply').all(id) as Row[];
const movesOf = (g: { state: string | null }) => (g.state ? (JSON.parse(g.state) as ChessState).moves : []);

/** The last matches of a player that were fully checked, without this one. */
const past = (user: string, except: string) => db.prepare(`SELECT t.n, t.hits, t.loss FROM chess_totals t JOIN matches m ON m.id = t.match_id
  WHERE ((m.p0 = @user AND t.seat = 0) OR (m.p1 = @user AND t.seat = 1)) AND m.id != @except AND t.n > 0 ORDER BY m.ended_at DESC LIMIT 14`).all({ user, except }) as Score[];
const add = (a: Score, b: Score): Score => ({ n: a.n + b.n, hits: a.hits + b.hits, loss: a.loss + b.loss });
const words = (s: Score) => `${s.hits} of ${s.n} moves (${Math.round((s.hits / s.n) * 100)}%) were the engine's first choice, losing ${(s.loss / s.n).toFixed(1)}% winning chance per move`;

export function cheatFlags(m: Game): Flag[] {
  const moves = movesOf(m), flags: Flag[] = [];
  if (moves.length <= FROM) return flags;
  count(moves, rowsOf(m.id)).forEach((now, seat) => {
    const user = seat ? m.p1 : m.p0;
    // Only a winner's payout can be held. For the loser it is a warning, so an honest winner still gets paid.
    const score = m.winner === 1 - seat ? 10 : 70;
    if (sure(now)) return void flags.push({ code: 'ENGINE_MOVES', score, detail: `<@${user}> in this match: ${words(now)}${steady(m.id, seat)}` });
    const before = past(user, m.id), all = before.reduce(add, now);
    if (now.n >= 5 && before.length >= 2 && sureLong(all) && likely(now)) flags.push({ code: 'ENGINE_MATCHES', score, detail: `<@${user}> over their last ${before.length + 1} matches: ${words(all)}` });
  });
  return flags;
}
/** Even move times mean little alone, so they are only mentioned next to a real finding. */
function steady(id: string, seat: number): string {
  const t = (db.prepare('SELECT ms FROM moves WHERE match_id = ? AND seat = ? ORDER BY n').all(id, seat) as { ms: number }[]).slice(6).map((x) => x.ms);
  if (t.length < 15) return '';
  const mean = t.reduce((a, b) => a + b, 0) / t.length, cv = Math.sqrt(t.reduce((a, b) => a + (b - mean) ** 2, 0) / t.length) / mean;
  return mean > 1500 && cv < 0.25 ? `. Move times are also unusually even, about ${(mean / 1000).toFixed(1)}s each` : '';
}

/* ---------- background work ---------- */

let engine: { analyse(fen: string, nodes: number): Promise<Verdict> } | undefined, busy = false, again = false;
export const checksOn = () => !!engine;

/** One position that still needs a look. Finished matches come first. */
function nextJob(): { id: string; ply: number; fen: string } | { done: Game } | null {
  const games = db.prepare(`SELECT id, p0, p1, status, state, winner FROM matches WHERE game = 'chess' AND checked = 0 AND state IS NOT NULL AND started_at >= ?
    ORDER BY status = 'active', started_at`).all(Number(getSetting('chessChecksFrom'))) as Game[];
  for (const g of games) {
    const moves = movesOf(g), have = new Set(rowsOf(g.id).map((r) => r.ply)), c = new Chess();
    for (let ply = 0; ply <= moves.length; ply++) {
      if (ply >= FROM && !have.has(ply) && !c.isGameOver()) return { id: g.id, ply, fen: c.fen() };
      if (ply < moves.length) c.move(moves[ply]!);
    }
    if (g.status !== 'active') return { done: g };
  }
  return null;
}

/** Everything about the match is known now. Usually this only confirms what was found when it ended. */
function complete(g: Game) {
  const added = db.transaction(() => {
    count(movesOf(g), rowsOf(g.id)).forEach((s, seat) => db.prepare('INSERT OR REPLACE INTO chess_totals VALUES (?, ?, ?, ?, ?)').run(g.id, seat, s.n, s.hits, s.loss));
    db.prepare('UPDATE matches SET checked = 1 WHERE id = ?').run(g.id);
    const old = db.prepare(`SELECT detail FROM flags WHERE match_id = ? AND code LIKE 'ENGINE%'`).all(g.id) as { detail: string }[];
    const fresh = cheatFlags(g).filter((f) => !old.some((o) => o.detail.split('>')[0] === f.detail.split('>')[0])); // once per player
    for (const f of fresh) {
      db.prepare('INSERT INTO flags(match_id, code, score, detail, at) VALUES (?, ?, ?, ?, ?)').run(g.id, f.code, f.score, f.detail, Date.now());
      db.prepare('UPDATE matches SET risk = risk + ? WHERE id = ?').run(f.score, g.id);
    }
    return fresh.length;
  })();
  if (added) bus.emit('match:flagged', g.id);
}

export async function work() {
  if (!engine) return;
  if (busy) { again = true; return; }
  busy = true;
  try {
    do {
      again = false;
      for (let job = nextJob(); job; job = nextJob()) {
        if ('done' in job) { complete(job.done); continue; }
        const v = await engine.analyse(job.fen, NODES);
        db.prepare('INSERT OR REPLACE INTO chess_checks VALUES (?, ?, ?, ?, ?)').run(job.id, job.ply, v.best, v.cp, v.second);
      }
    } while (again);
  } catch (e) { console.error('Chess check:', (e as Error).message); } // tried again with the next move or minute
  finally { busy = false; }
}

/** Looks at moves while people play, so the result is there when the match ends and the payout can be held. */
export function startChecks(use = engine) {
  const path = findEngine(config.chessEngine);
  if (!use && !path) return void console.log('Chess engine check is off, because Stockfish is not installed. Run: apt-get install -y stockfish');
  engine = use ?? new Engine(path!);
  if (!getSetting('chessChecksFrom')) setSetting('chessChecksFrom', String(Date.now())); // older matches are left alone
  bus.on('match:update', () => void work());
  setInterval(() => void work(), 60_000).unref();
  void work();
  if (path) console.log('Chess engine check is on.');
}
