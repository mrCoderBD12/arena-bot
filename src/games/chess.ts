import { Chess } from 'chess.js';
import { IllegalMove, other, type Outcome, type Seat } from './types.ts';

/** Seat 0 is white. Moves are stored as SAN and replayed, so repetition draws survive a restart. */
export interface ChessState {
  moves: string[];
  clocks: [number, number];
  turnAt: number;
  drawOffer: Seat | null;
}

export const newChess = (now: number, minutes: number): ChessState =>
  ({ moves: [], clocks: [minutes * 60_000, minutes * 60_000], turnAt: now, drawOffer: null });

export function board(s: ChessState): Chess {
  const c = new Chess();
  for (const m of s.moves) c.move(m);
  return c;
}
export const chessTurn = (s: ChessState): Seat => (s.moves.length % 2) as Seat;

const loneKing = (c: Chess, seat: Seat) =>
  c.board().flat().filter((p) => p && p.color === (seat === 0 ? 'w' : 'b')).length === 1;

export function chessTimeout(s: ChessState, now: number): Outcome | null {
  const seat = chessTurn(s);
  if (now - s.turnAt < s.clocks[seat]) return null;
  if (loneKing(board(s), other(seat))) return { winner: null, reason: 'time ran out, but the opponent cannot checkmate' };
  return { winner: other(seat), reason: 'opponent ran out of time' };
}

export function chessMove(s: ChessState, seat: Seat, mv: { from: string; to: string; promotion?: string }, now: number, incrementMs: number): { san: string; outcome: Outcome | null } {
  if (chessTurn(s) !== seat) throw new IllegalMove('It is not your turn.');
  const c = board(s);
  let san: string;
  try {
    san = c.move({ from: mv.from, to: mv.to, promotion: mv.promotion }).san;
  } catch {
    throw new IllegalMove('That move is not legal.');
  }
  s.moves.push(san);
  s.clocks[seat] = s.clocks[seat] - (now - s.turnAt) + incrementMs;
  s.turnAt = now;
  if (s.drawOffer === other(seat)) s.drawOffer = null; // moving declines the offer

  let outcome: Outcome | null = null;
  if (c.isCheckmate()) outcome = { winner: seat, reason: 'checkmate' };
  else if (c.isStalemate()) outcome = { winner: null, reason: 'stalemate' };
  else if (c.isInsufficientMaterial()) outcome = { winner: null, reason: 'insufficient material' };
  else if (c.isThreefoldRepetition()) outcome = { winner: null, reason: 'threefold repetition' };
  else if (c.isDrawByFiftyMoves()) outcome = { winner: null, reason: 'fifty-move rule' };
  return { san, outcome };
}
