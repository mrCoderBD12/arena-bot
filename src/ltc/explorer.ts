import { config } from '../config.ts';

const GENESIS = {
  mainnet: '12a765e31ffd4059bada1e25190f6e98c99d9714d334efa41a195a7e7e04bfe2',
  testnet: '4966625a4b2851d9fdee139e56211a0d88575f59ed816ff5e6a63deb4e3e29a0',
};

export interface Tx {
  txid: string;
  vin: { is_coinbase?: boolean; prevout?: { scriptpubkey: string } | null }[];
  vout: { scriptpubkey: string; value: number }[];
  status: { confirmed: boolean; block_height?: number; block_time?: number };
}

/** null means the explorer answered that it does not exist. Any other failure throws. */
async function api(path: string): Promise<string | null> {
  const r = await fetch(config.explorerUrl + path, { signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`explorer ${path.split('/')[1]}: HTTP ${r.status}`);
  return r.text();
}

let verified = false;
/** Refuses an explorer that serves another chain, so worthless testnet coins can never be credited as real. */
export async function checkNetwork() {
  if (verified) return;
  if ((await api('/block-height/0'))?.trim() !== GENESIS[config.network]) throw new Error(`The explorer does not serve Litecoin ${config.network}`);
  verified = true;
}

export async function getTx(txid: string): Promise<Tx | null> {
  await checkNetwork();
  const body = await api(`/tx/${txid}`);
  if (body === null) return null;
  const tx = JSON.parse(body) as Tx;
  if (tx.txid !== txid || !Array.isArray(tx.vout)) throw new Error('explorer returned a different transaction');
  return tx;
}
export async function getTip(): Promise<number> {
  const tip = Number(await api('/blocks/tip/height'));
  if (!Number.isInteger(tip) || tip <= 0) throw new Error('explorer returned a bad block height');
  return tip;
}
/** Transaction IDs on their way to an address, not in a block yet. */
export async function getPending(address: string): Promise<string[]> {
  await checkNetwork();
  return (JSON.parse((await api(`/address/${address}/txs/mempool`)) ?? '[]') as Tx[]).map((t) => t.txid);
}
/** Payments to an address, newest first, going back until enough() says the rest is too old. */
export async function getAddressTxs(address: string, enough: (tx: Tx) => boolean): Promise<Tx[]> {
  await checkNetwork();
  const all = JSON.parse((await api(`/address/${address}/txs`)) ?? '[]') as Tx[];
  let page = all.filter((t) => t.status.confirmed);
  for (let n = 0; n < 20 && page.length >= 25 && !enough(page.at(-1)!); n++) {
    page = JSON.parse((await api(`/address/${address}/txs/chain/${page.at(-1)!.txid}`)) ?? '[]') as Tx[];
    all.push(...page);
  }
  return all;
}
export const txUrl = (txid: string) => `https://litecoinspace.org/${config.network === 'testnet' ? 'testnet/' : ''}tx/${txid}`;
