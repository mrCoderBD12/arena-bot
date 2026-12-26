/** Saves the Litecoin address that receives every deposit: npm run address -- <address> */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { isValidAddress } from './ltc/address.ts';

const args = process.argv.slice(2), address = args.find((a) => !a.startsWith('--')) ?? '';
const stop = (text: string): never => { console.error(text); process.exit(1); };
const net = (['mainnet', 'testnet'] as const).find((n) => isValidAddress(address, n))
  ?? stop('That is not a Litecoin address this bot can use. It should start with ltc1, L or M (or tltc1 for test coins).\nUse it like this: npm run address -- ltc1...');
if (!existsSync('.env')) stop('No .env file here. Run this inside the arena-bot folder.');
let text = readFileSync('.env', 'utf8');
const read = (k: string) => text.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1]!.trim() ?? '';
const write = (k: string, v: string) => { const line = `${k}=${v}`, at = new RegExp(`^${k}=.*$`, 'm'); text = at.test(text) ? text.replace(at, () => line) : `${text.replace(/\n*$/, '\n')}${line}\n`; };

const before = read('LTC_NETWORK') || 'testnet';
if (net !== before) {
  if (net === 'mainnet' && !args.includes('--real'))
    stop(`This is a REAL Litecoin address, and the bot is in test mode.\nPlayers would use real money. If you want that, run:\n\n  npm run address -- ${address} --real\n`);
  // Test balances must never become real money, so each network has its own database. Channels are kept.
  const from = read('DB_PATH') || 'arena.db', to = `arena-${net}.db`;
  if (!existsSync(to) && existsSync(from)) {
    const old = new Database(from, { readonly: true }), db = new Database(to);
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    for (const r of old.prepare(`SELECT key, value FROM settings WHERE key LIKE 'ch:%' OR key LIKE 'msg:%' OR key IN ('staffRole', 'ip_salt')`).all() as { key: string; value: string }[])
      db.prepare('INSERT INTO settings VALUES (?, ?)').run(r.key, r.value);
    old.close(); db.close();
  }
  write('LTC_NETWORK', net); write('DB_PATH', to);
  console.log(`Switched to ${net === 'mainnet' ? 'REAL Litecoin' : 'test mode'}. Players start with empty balances in ${to}. The old database stays in ${from}.`);
}
write('LTC_ADDRESS', address);
writeFileSync('.env', text);
console.log(`Saved. Deposits go to:\n${address}\nCheck that this is your own address, then run: pm2 restart arena`);
