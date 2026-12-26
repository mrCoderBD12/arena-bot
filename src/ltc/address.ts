import { sha256 } from '@noble/hashes/sha2.js';
import { bech32, bech32m, createBase58check } from '@scure/base';

const b58c = createBase58check(sha256);
export type Net = 'mainnet' | 'testnet';
const HRP = { mainnet: 'ltc', testnet: 'tltc' } as const;
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/**
 * The output script (hex) that pays an address, or null if the address is not valid here.
 * Payments are matched by script, because one script can be written as more than one address.
 */
export function addressScript(addr: string, net: Net): string | null {
  if (addr.toLowerCase().startsWith(`${HRP[net]}1`)) {
    for (const codec of [bech32, bech32m]) {
      try {
        const { prefix, words } = codec.decode(addr as `${string}1${string}`);
        const program = codec.fromWords(words.slice(1));
        if (prefix !== HRP[net]) return null;
        if (words[0] === 0 && codec === bech32 && (program.length === 20 || program.length === 32)) return `00${program.length.toString(16)}${hex(program)}`;
        if (words[0] === 1 && codec === bech32m && program.length === 32) return `5120${hex(program)}`;
        return null;
      } catch { /* try the other checksum */ }
    }
    return null;
  }
  try {
    const raw = b58c.decode(addr), hash = hex(raw.slice(1));
    if (raw.length !== 21) return null;
    // Old '3...' and '2...' script addresses are refused: they look the same as Bitcoin's.
    if (raw[0] === (net === 'mainnet' ? 0x30 : 0x6f)) return `76a914${hash}88ac`;
    if (raw[0] === (net === 'mainnet' ? 0x32 : 0x3a)) return `a914${hash}87`;
  } catch { /* not base58 */ }
  return null;
}
export const isValidAddress = (addr: string, net: Net) => addressScript(addr, net) !== null;
