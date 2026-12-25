import { existsSync } from 'node:fs';
import { parseLtc } from './money.ts';

if (existsSync('.env')) process.loadEnvFile('.env');

const env = (k: string, d = '') => (process.env[k] ?? '').trim() || d;
const num = (k: string, d: number, min: number, max: number) => {
  const n = Number(env(k, String(d)));
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${k} must be a number between ${min} and ${max}`);
  return n;
};

const network = env('LTC_NETWORK', 'testnet');
if (network !== 'testnet' && network !== 'mainnet') throw new Error('LTC_NETWORK must be testnet or mainnet');

export const config = {
  discordToken: env('DISCORD_TOKEN'),
  guildId: env('GUILD_ID'),

  port: num('PORT', 3000, 1, 65535),
  publicUrl: env('PUBLIC_URL', 'http://localhost:3000').replace(/\/$/, ''),
  trustProxy: env('TRUST_PROXY') === '1',
  dbPath: env('DB_PATH', 'arena.db'),

  network: network as 'testnet' | 'mainnet',
  ltcXpub: env('LTC_XPUB'),
  explorerUrl: env('LTC_EXPLORER_API', network === 'mainnet' ? 'https://litecoinspace.org/api' : 'https://litecoinspace.org/testnet/api').replace(/\/$/, ''),
  confirmations: num('LTC_CONFIRMATIONS', 6, 1, 100),
  minDeposit: parseLtc(env('MIN_DEPOSIT', '0.01')),
  minWithdraw: parseLtc(env('MIN_WITHDRAW', '0.02')),

  /** Stake tiers in litoshi. 0 is a free practice match. */
  stakes: env('STAKES', '0,0.01,0.05,0.1,0.5').split(',').map((s) => (s.trim() === '0' ? 0 : parseLtc(s.trim()))),
  /** Fee in basis points: 5% = 500. Taken from the pot of a won match, never from a draw. */
  feeBps: Math.round(num('FEE_PERCENT', 5, 0, 50) * 100),

  chessMinutes: num('CHESS_MINUTES', 5, 1, 60),
  chessIncrement: num('CHESS_INCREMENT_SECONDS', 3, 0, 60),
  ludoTurnSeconds: num('LUDO_TURN_SECONDS', 25, 5, 120),
  joinMinutes: num('JOIN_MINUTES', 10, 1, 60),

  /** Payouts whose risk score reaches this are held until staff decide. */
  holdScore: num('FRAUD_HOLD_SCORE', 60, 1, 1000),
  ipSalt: env('IP_SALT'),

  /** Wait before a safekey recovery completes, so the old account can object. */
  recoveryHours: num('RECOVERY_HOURS', 24, 0, 720),
};
