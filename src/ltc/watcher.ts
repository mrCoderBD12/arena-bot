import { bus } from '../bus.ts';
import { config } from '../config.ts';
import { db } from '../db.ts';
import { currentOwner, transfer } from '../ledger.ts';

const GENESIS = {
  mainnet: '12a765e31ffd4059bada1e25190f6e98c99d9714d334efa41a195a7e7e04bfe2',
  testnet: '4966625a4b2851d9fdee139e56211a0d88575f59ed816ff5e6a63deb4e3e29a0',
};

export interface Tx {
  txid: string;
  vin: { is_coinbase?: boolean }[];
  vout: { scriptpubkey_address?: string; value: number }[];
  status: { confirmed: boolean; block_height?: number };
}

async function api(path: string): Promise<string> {
  const r = await fetch(config.explorerUrl + path, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`explorer ${path.split('/')[1]}: HTTP ${r.status}`);
  return r.text();
}

/** Refuses to run if the explorer serves another chain, so worthless testnet coins can never be credited as real. */
export async function checkNetwork() {
  const hash = (await api('/block-height/0')).trim();
  if (hash !== GENESIS[config.network]) throw new Error(`LTC_EXPLORER_API does not serve Litecoin ${config.network}`);
}

async function transactions(address: string): Promise<Tx[]> {
  const all = JSON.parse(await api(`/address/${address}/txs`)) as Tx[];
  let page = all.filter((t) => t.status.confirmed);
  const known = db.prepare(`SELECT 1 FROM deposits WHERE txid = ? AND status != 'pending'`);
  while (page.length >= 25 && !page.some((t) => known.get(t.txid))) {
    page = JSON.parse(await api(`/address/${address}/txs/chain/${page.at(-1)!.txid}`)) as Tx[];
    all.push(...page);
  }
  return all;
}

/** Records new payments and credits confirmed ones. Safe to repeat: each output is credited once. */
export function applyTransactions(userId: string, address: string, txs: Tx[], tip: number) {
  const seen = new Set<string>();
  const owner = currentOwner(userId); // payments to a recovered account's old address follow the money
  for (const tx of txs) tx.vout.forEach((out, vout) => {
    if (out.scriptpubkey_address !== address || !Number.isSafeInteger(out.value) || out.value <= 0) return;
    seen.add(`${tx.txid}:${vout}`);
    const row = db.prepare('SELECT status FROM deposits WHERE txid = ? AND vout = ?').get(tx.txid, vout) as { status: string } | undefined;
    if (row && row.status !== 'pending') return;
    const conf = tx.status.confirmed && tx.status.block_height ? tip - tx.status.block_height + 1 : 0;
    const need = tx.vin.some((i) => i.is_coinbase) ? Math.max(100, config.confirmations) : config.confirmations;
    const small = out.value < config.minDeposit;
    if (!row) {
      db.prepare('INSERT INTO deposits VALUES (?, ?, ?, ?, ?, ?)').run(tx.txid, vout, userId, out.value, small ? 'below_min' : 'pending', Date.now());
      if (!small && conf < need) bus.emit('deposit:pending', { userId: owner, amount: out.value, txid: tx.txid });
    }
    if (small || conf < need) return;
    db.transaction(() => {
      db.prepare(`UPDATE deposits SET status = 'credited' WHERE txid = ? AND vout = ?`).run(tx.txid, vout);
      transfer('external', owner, out.value, 'deposit', `${tx.txid}:${vout}`);
    })();
    bus.emit('deposit:credited', { userId: owner, amount: out.value, txid: tx.txid });
  });
  // A pending payment that vanished was replaced or dropped.
  for (const d of db.prepare(`SELECT txid, vout FROM deposits WHERE user_id = ? AND status = 'pending'`).all(userId) as { txid: string; vout: number }[])
    if (!seen.has(`${d.txid}:${d.vout}`)) db.prepare('DELETE FROM deposits WHERE txid = ? AND vout = ?').run(d.txid, d.vout);
}

/** Recently used addresses are checked every round, the rest about once an hour. */
export async function pollDeposits() {
  const now = Date.now();
  const users = db.prepare(`SELECT id, address FROM users u WHERE address IS NOT NULL AND (watch_until > ? OR checked_at < ?
      OR EXISTS (SELECT 1 FROM deposits d WHERE d.user_id = u.id AND d.status = 'pending')) ORDER BY checked_at LIMIT 50`)
    .all(now, now - 3_600_000) as { id: string; address: string }[];
  if (!users.length) return;
  const tip = Number(await api('/blocks/tip/height'));
  if (!Number.isInteger(tip) || tip <= 0) throw new Error('explorer returned a bad block height');
  for (const u of users) {
    applyTransactions(u.id, u.address, await transactions(u.address), tip);
    db.prepare('UPDATE users SET checked_at = ? WHERE id = ?').run(Date.now(), u.id);
  }
}

export async function startWatcher() {
  let verified = false;
  for (;;) {
    try {
      if (!verified) { await checkNetwork(); verified = true; console.log(`Watching Litecoin ${config.network} deposits`); }
      await pollDeposits();
    } catch (e) { console.error('Deposit watcher:', (e as Error).message); }
    await new Promise((r) => setTimeout(r, 30_000));
  }
}
