import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bech32, bech32m, createBase58check } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { config } from '../config.ts';
import { db, getSetting } from '../db.ts';

const b58c = createBase58check(sha256);
type Net = 'mainnet' | 'testnet';
const HRP = { mainnet: 'ltc', testnet: 'tltc' } as const;

// Wallets label the same public key data with different version bytes.
const PUBLIC: Record<string, Net | 'any'> = {
  '0488b21e': 'any', '04b24746': 'any', // xpub, zpub (used by Electrum-LTC on mainnet)
  '019da462': 'mainnet', '01b26ef6': 'mainnet', // Ltub, Mtub
  '043587cf': 'testnet', '045f1cf6': 'testnet', '0436f6e1': 'testnet', // tpub, vpub, ttub
};

export function parseXpub(key: string, net: Net): HDKey {
  let raw: Uint8Array;
  try { raw = b58c.decode(key); } catch { throw new Error('LTC_XPUB is not a valid extended key'); }
  const version = Buffer.from(raw.slice(0, 4)).toString('hex');
  if (raw.length === 78 && raw[45] === 0) throw new Error('LTC_XPUB is a PRIVATE key. Use the public key only, and treat that wallet as exposed.');
  const allowed = PUBLIC[version];
  if (!allowed) throw new Error('LTC_XPUB has an unknown type. Use a native segwit (zpub/vpub) account key.');
  if (allowed !== 'any' && allowed !== net) throw new Error(`LTC_XPUB is a ${allowed} key but LTC_NETWORK is ${net}`);
  const standard = Uint8Array.from(raw);
  standard.set([0x04, 0x88, 0xb2, 0x1e]);
  return HDKey.fromExtendedKey(b58c.encode(standard));
}

/** Native segwit receive address at <account>/0/index. */
export function deriveAddress(account: HDKey, index: number, net: Net): string {
  const pub = account.deriveChild(0).deriveChild(index).publicKey!;
  return bech32.encode(HRP[net], [0, ...bech32.toWords(ripemd160(sha256(pub)))]);
}

export function isValidAddress(addr: string, net: Net): boolean {
  const lower = addr.toLowerCase();
  if (lower.startsWith(`${HRP[net]}1`)) {
    for (const codec of [bech32, bech32m]) {
      try {
        const { prefix, words } = codec.decode(addr as `${string}1${string}`);
        const program = codec.fromWords(words.slice(1));
        if (prefix !== HRP[net]) return false;
        if (words[0] === 0) return codec === bech32 && (program.length === 20 || program.length === 32);
        return words[0] === 1 && codec === bech32m && program.length === 32;
      } catch { /* try the other checksum */ }
    }
    return false;
  }
  try {
    const raw = b58c.decode(addr);
    // Old '3...' and '2...' script addresses are refused: they look the same as Bitcoin's.
    return raw.length === 21 && (net === 'mainnet' ? [0x30, 0x32] : [0x6f, 0x3a]).includes(raw[0]!);
  } catch { return false; }
}

let account: HDKey | null = null;
/** Gives each user one permanent deposit address and asks the watcher to check it often for a day. */
export function depositAddress(userId: string): string {
  account ??= parseXpub(config.ltcXpub, config.network);
  return db.transaction(() => {
    const u = db.prepare('SELECT address FROM users WHERE id = ?').get(userId) as { address: string | null };
    let address = u.address;
    if (!address) {
      // nextAddress survives a database clear: an address must never be given to a second person,
      // or the first person's old payments would be credited again.
      const index = Math.max((db.prepare('SELECT COALESCE(MAX(addr_index), -1) + 1 AS n FROM users').get() as { n: number }).n, Number(getSetting('nextAddress') ?? 0));
      address = deriveAddress(account!, index, config.network);
      db.prepare('UPDATE users SET addr_index = ?, address = ? WHERE id = ?').run(index, address, userId);
    }
    db.prepare('UPDATE users SET watch_until = ? WHERE id = ?').run(Date.now() + 86_400_000, userId);
    return address;
  })();
}
