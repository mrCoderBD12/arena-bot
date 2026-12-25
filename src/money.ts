/** All amounts are integer litoshi (1 LTC = 100,000,000). Never use floats for money. */
export const COIN = 100_000_000;

export function parseLtc(input: string): number {
  const m = /^(\d{1,8})(?:\.(\d{1,8}))?$/.exec(input.trim());
  if (!m) throw new Error('Enter an amount such as 0.05 (up to 8 decimals)');
  const value = Number(m[1]) * COIN + Number((m[2] ?? '').padEnd(8, '0'));
  if (value <= 0) throw new Error('Amount must be more than zero');
  return value;
}

export function formatLtc(litoshi: number): string {
  const sign = litoshi < 0 ? '-' : '';
  const abs = Math.abs(litoshi);
  const frac = String(abs % COIN).padStart(8, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${sign}${Math.floor(abs / COIN)}.${frac} LTC`;
}
