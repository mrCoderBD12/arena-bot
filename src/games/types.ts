export type Seat = 0 | 1;
/** winner null means a draw */
export interface Outcome { winner: Seat | null; reason: string }
export class IllegalMove extends Error {}
export const other = (s: Seat): Seat => (s === 0 ? 1 : 0);
