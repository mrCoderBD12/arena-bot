import { requireNode } from './node-check.ts';

requireNode();
// Loaded after the check, so an old Node gives the message above instead of crashing.
const { config } = await import('./config.ts');
const { audit } = await import('./ledger.ts');
const { parseXpub } = await import('./ltc/address.ts');
const { startWatcher } = await import('./ltc/watcher.ts');
const { processRecoveries } = await import('./recovery.ts');
const { resumeClocks, tick } = await import('./matches.ts');
const { startWeb } = await import('./web/server.ts');
const { startBot } = await import('./discord/bot.ts');

if (!config.discordToken || !config.guildId) {
  console.error('Set DISCORD_TOKEN and GUILD_ID in .env. To try the games without Discord, run: npm run demo');
  process.exit(1);
}
if (config.ltcXpub) parseXpub(config.ltcXpub, config.network); // fail early on a wrong or private key
const problems = audit();
if (problems.length) { console.error('Ledger check failed, refusing to start:', problems); process.exit(1); }

resumeClocks();
await startWeb();
console.log(`Website on port ${config.port}, public address ${config.publicUrl}`);
await startBot();
setInterval(tick, 500);
setInterval(processRecoveries, 30_000);
if (config.ltcXpub) void startWatcher();
else console.warn('LTC_XPUB is empty: deposits are off, only free matches will work.');
