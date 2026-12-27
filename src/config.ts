import { existsSync } from 'node:fs';
import { isValidAddress } from './ltc/address.ts';
import { parseUsd } from './money.ts';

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
  /** Every deposit goes to this one address. The bot never has its private key. */
  ltcAddress: env('LTC_ADDRESS'),
  explorerUrl: env('LTC_EXPLORER_API', network === 'mainnet' ? 'https://litecoinspace.org/api' : 'https://litecoinspace.org/testnet/api').replace(/\/$/, ''),
  confirmations: num('DEPOSIT_CONFIRMATIONS', 3, 1, 100),
  /** How long the LTC amount of a deposit stays valid. */
  invoiceMinutes: num('INVOICE_MINUTES', 60, 10, 1440),
  minDeposit: parseUsd(env('MIN_DEPOSIT_USD', '0.5')),
  /** A payment that is clearly different from what was asked is credited without staff only up to this value. */
  autoPartial: parseUsd(env('AUTO_PARTIAL_USD', '50')),
  minWithdraw: parseUsd(env('MIN_WITHDRAW_USD', '2')),

  /** Paid to a player for each friend they bring, after staff approve it. */
  referralBonus: parseUsd(env('REFERRAL_BONUS_USD', '0.25')),
  /** The friend gets this much extra on their first deposit, in basis points: 5% = 500. */
  friendBps: Math.round(num('REFERRED_DEPOSIT_PERCENT', 5, 0, 100) * 100),
  /** Most dollars that bonus can be. 0 is no limit. */
  friendMax: /^0+(\.0+)?$/.test(env('REFERRED_DEPOSIT_MAX_USD', '0')) ? 0 : parseUsd(env('REFERRED_DEPOSIT_MAX_USD', '0')),
  /** What the friend must do before staff are asked. 0 turns a step off, and both are off by default. */
  referralDeposit: /^0+(\.0+)?$/.test(env('REFERRAL_DEPOSIT_USD', '0')) ? 0 : parseUsd(env('REFERRAL_DEPOSIT_USD', '0')),
  referralMatches: Math.floor(num('REFERRAL_MATCHES', 0, 0, 100)),
  /** Shown with the invite code, so players can share it. */
  serverInvite: env('SERVER_INVITE', 'https://discord.gg/your-server'),

  /** Stake tiers in dollars. 0 is a free practice match. */
  stakes: env('STAKES_USD', '0,1,2,4,10').split(',').map((s) => (s.trim() === '0' ? 0 : parseUsd(s.trim()))),
  /** Fee in basis points: 5% = 500. Taken from the pot of a won match, never from a draw. */
  feeBps: Math.round(num('FEE_PERCENT', 5, 0, 50) * 100),

  chessMinutes: num('CHESS_MINUTES', 5, 1, 60),
  chessIncrement: num('CHESS_INCREMENT_SECONDS', 3, 0, 60),
  ludoTurnSeconds: num('LUDO_TURN_SECONDS', 25, 5, 120),
  matchDays: num('MATCH_DAYS', 7, 1, 365), // match pages and threads are deleted this long after the end
  joinMinutes: num('JOIN_MINUTES', 10, 1, 60),

  /** Payouts whose risk score reaches this are held until staff decide. */
  holdScore: num('FRAUD_HOLD_SCORE', 60, 1, 1000),
  /** Path of Stockfish. Empty: look in the usual places. */
  chessEngine: env('CHESS_ENGINE'),
  ipSalt: env('IP_SALT'),

  /** Wait before a safekey recovery completes, so the old account can object. */
  recoveryHours: num('RECOVERY_HOURS', 24, 0, 720),
};
if (config.ltcAddress && !isValidAddress(config.ltcAddress, config.network)) throw new Error(`LTC_ADDRESS is not a Litecoin ${config.network} address. Set it with: npm run address -- YOUR_ADDRESS`);
