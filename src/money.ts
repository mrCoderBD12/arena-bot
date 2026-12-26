/**
 * Balances, stakes and prizes are integer micro-dollars ($1 = 1,000,000).
 * Litecoin amounts are integer litoshi (1 LTC = 100,000,000). Never use floats for money.
 * Test balances made before the switch to dollars keep their value at $100 per LTC.
 */
export const USD = 1_000_000;
export const CENT = 10_000;
export const COIN = 100_000_000;

export function parseUsd(input: string): number {
  const m = /^\$?\s*(\d{1,7})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!m) throw new Error('Enter an amount in dollars, such as 5 or 12.50');
  const value = Number(m[1]) * USD + Number((m[2] ?? '').padEnd(2, '0')) * CENT;
  if (value <= 0) throw new Error('Amount must be more than zero');
  return value;
}

export function formatUsd(micros: number): string {
  const abs = Math.abs(micros);
  const frac = String(abs % USD).padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${micros < 0 ? '-' : ''}$${Math.floor(abs / USD).toLocaleString('en-US')}.${frac}`;
}

/** Just the number, for copying into a wallet. */
export const ltcAmount = (litoshi: number) => `${Math.floor(litoshi / COIN)}.${String(litoshi % COIN).padStart(8, '0')}`;
export const formatLtc = (litoshi: number) => `${ltcAmount(litoshi)} LTC`;

/** price: micro-dollars for 1 LTC. Rounds down. */
export const usdToLtc = (micros: number, price: number) => Number((BigInt(micros) * BigInt(COIN)) / BigInt(price));
/** Rounds down to a whole cent. */
export const ltcToUsd = (litoshi: number, price: number) => Math.floor(Number((BigInt(litoshi) * BigInt(price)) / BigInt(COIN)) / CENT) * CENT;
