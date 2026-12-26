import { config } from '../config.ts';
import { UserError } from '../ledger.ts';
import { USD } from '../money.ts';

const SOURCES: [string, (j: any) => unknown][] = [
  ['https://litecoinspace.org/api/v1/prices', (j) => j.USD],
  ['https://api.coinbase.com/v2/prices/LTC-USD/spot', (j) => j.data.amount],
  ['https://api.kraken.com/0/public/Ticker?pair=LTCUSD', (j) => (Object.values(j.result)[0] as { c: string[] }).c[0]],
];
let last: { price: number; at: number } | null = null;
let running: Promise<number> | null = null;
let fixed: number | null = null;
/** For the demo and the tests. Dollars for 1 LTC, or null to use the live price again. */
export const fixPrice = (usd: number | null) => { fixed = usd === null ? null : Math.round(usd * USD); last = null; };

/** Picks one price, or null if the answers cannot be trusted. */
export function agree(prices: number[], needed: number): number | null {
  const p = prices.filter((x) => Number.isFinite(x) && x > 1 && x < 100_000).sort((a, b) => a - b);
  if (p.length < needed) return null;
  if (p.length >= 3) return p[Math.floor(p.length / 2)]!; // one wrong source cannot move the middle
  if (p.at(-1)! > p[0]! * 1.03) return null;
  return p[0]!;
}

async function load(): Promise<number> {
  const found = await Promise.allSettled(SOURCES.map(async ([url, pick]) => {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'arena-bot' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return Number(pick(await r.json()));
  }));
  // Real money needs two sources that agree.
  const usd = agree(found.flatMap((f) => (f.status === 'fulfilled' ? [f.value] : [])), config.network === 'mainnet' ? 2 : 1);
  if (usd === null) {
    if (last && Date.now() - last.at < 5 * 60_000) return last.price;
    console.error('No trusted LTC price:', found.map((f, i) => `${new URL(SOURCES[i]![0]).host} ${f.status === 'fulfilled' ? f.value : f.reason?.cause?.code ?? f.reason?.message}`).join(', '));
    throw new UserError('The LTC price is not available right now. Try again in a minute.');
  }
  last = { price: Math.round(usd * USD), at: Date.now() };
  return last.price;
}

/** Micro-dollars for 1 LTC, at most a minute old. */
export async function getPrice(): Promise<number> {
  if (fixed) return fixed;
  if (last && Date.now() - last.at < 60_000) return last.price;
  running ??= load().finally(() => { running = null; });
  return running;
}
