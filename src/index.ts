import { requireNode } from './node-check.ts';

requireNode();
// Loaded after the check, so an old Node gives the message above instead of crashing.
const { config } = await import('./config.ts');
const { audit } = await import('./ledger.ts');
const { startInvoices } = await import('./invoices.ts');
const { processRecoveries } = await import('./recovery.ts');
const { purgeMatches, resumeClocks, tick } = await import('./matches.ts');
const { processTournaments } = await import('./tournaments.ts');
const { processReferrals } = await import('./referrals.ts');
const { startChecks } = await import('./cheat.ts');
const { startWeb } = await import('./web/server.ts');
const { startBot } = await import('./discord/bot.ts');

if (!config.discordToken || !config.guildId) {
  console.error('Set DISCORD_TOKEN and GUILD_ID in .env. To try the games without Discord, run: npm run demo');
  process.exit(1);
}
const problems = audit();
if (problems.length) { console.error('Ledger check failed, refusing to start:', problems); process.exit(1); }

resumeClocks();
await startWeb();
console.log(`Website on port ${config.port}, public address ${config.publicUrl}`);
await startBot();
setInterval(tick, 500);
purgeMatches();
setInterval(purgeMatches, 3_600_000);
setInterval(processTournaments, 10_000);
setInterval(processRecoveries, 30_000);
setInterval(processReferrals, 30_000);
void startInvoices();
startChecks();
if (config.ltcAddress) console.log(`Deposits go to ${config.ltcAddress} (${config.network})`);
else console.warn('Deposits are off. Turn them on with: npm run address -- YOUR_LITECOIN_ADDRESS');
