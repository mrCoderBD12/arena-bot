import { createHmac } from 'node:crypto';
import { IllegalMove, other, type Outcome, type Seat } from './types.ts';

/**
 * Two-player Ludo, four tokens each, opposite corners.
 * Token progress: -1 in the yard, 0..50 on the ring, 51..55 in the home column, 56 finished.
 */
export interface LudoState {
  tokens: [number[], number[]];
  turn: Seat;
  phase: 'roll' | 'move';
  die: number | null;
  sixes: number;
  rolls: number;
  turnAt: number;
  missed: [number, number];
  last: { seat: Seat; die: number; note: string } | null;
}
export const HOME = 56;
const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
export const ringCell = (seat: Seat, p: number) => (p < 0 || p > 50 ? null : (p + (seat === 0 ? 0 : 26)) % 52);

export const newLudo = (now: number, first: Seat): LudoState => ({
  tokens: [[-1, -1, -1, -1], [-1, -1, -1, -1]], turn: first, phase: 'roll', die: null,
  sixes: 0, rolls: 0, turnAt: now, missed: [0, 0], last: null,
});

export interface Seeds { server: string; client0: string; client1: string }
/** Provably fair die: anyone can recompute every roll once the server seed is revealed. */
export function die(seeds: Seeds, n: number): number {
  // Rejection sampling: 252 is the largest multiple of 6 below 256, so every face is equally likely.
  for (let round = 0; ; round++) {
    const h = createHmac('sha256', seeds.server).update(`${seeds.client0}:${seeds.client1}:${n}:${round}`).digest();
    for (const b of h) if (b < 252) return (b % 6) + 1;
  }
}

/** Two tokens of one colour on a normal square form a block: the opponent cannot capture, land on or pass it. */
function blocked(s: LudoState, seat: Seat, from: number, to: number): boolean {
  const foe = other(seat);
  for (let p = Math.max(from + 1, 0); p <= to; p++) {
    const cell = ringCell(seat, p);
    if (cell !== null && !SAFE.has(cell) && s.tokens[foe].filter((t) => ringCell(foe, t) === cell).length > 1) return true;
  }
  return false;
}

export function legalTokens(s: LudoState): number[] {
  if (s.phase !== 'move' || s.die === null) return [];
  const d = s.die;
  return s.tokens[s.turn].flatMap((p, i) => ((p === -1 ? d === 6 : p + d <= HOME && p !== HOME && !blocked(s, s.turn, p, p + d)) ? [i] : []));
}

function pass(s: LudoState, now: number, again: boolean) {
  if (!again) { s.turn = other(s.turn); s.sixes = 0; }
  s.phase = 'roll'; s.die = null; s.turnAt = now;
}

export function ludoRoll(s: LudoState, seat: Seat, seeds: Seeds, now: number): number {
  if (s.turn !== seat || s.phase !== 'roll') throw new IllegalMove('You cannot roll now.');
  const d = die(seeds, s.rolls++);
  s.die = d; s.phase = 'move'; s.turnAt = now;
  s.sixes = d === 6 ? s.sixes + 1 : 0;
  s.last = { seat, die: d, note: '' };
  if (s.sixes === 3) { s.last.note = 'Third six in a row: turn lost'; pass(s, now, false); }
  else if (legalTokens(s).length === 0) { s.last.note = 'No token can move'; pass(s, now, d === 6); }
  return d;
}

export function ludoMove(s: LudoState, seat: Seat, token: number, now: number): { note: string; outcome: Outcome | null } {
  if (s.turn !== seat || !legalTokens(s).includes(token)) throw new IllegalMove('That token cannot move.');
  const d = s.die!;
  const mine = s.tokens[seat];
  mine[token] = mine[token] === -1 ? 0 : mine[token]! + d;
  let note = '';
  const cell = ringCell(seat, mine[token]!);
  if (cell !== null && !SAFE.has(cell)) {
    const foe = other(seat);
    s.tokens[foe].forEach((p, i) => {
      if (ringCell(foe, p) === cell) { s.tokens[foe][i] = -1; note = 'Capture: extra roll'; }
    });
  }
  if (mine[token] === HOME) note = 'Token home: extra roll';
  if (mine.every((p) => p === HOME)) return { note: 'All tokens home', outcome: { winner: seat, reason: 'all tokens home' } };
  if (s.last) s.last.note = note;
  pass(s, now, d === 6 || note !== '');
  return { note, outcome: null };
}
