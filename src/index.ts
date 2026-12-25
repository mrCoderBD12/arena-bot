import { config } from './config.ts';
import { audit } from './ledger.ts';
import { parseXpub } from './ltc/address.ts';
import { startWatcher } from './ltc/watcher.ts';
import { resumeClocks, tick } from './matches.ts';
import { startWeb } from './web/server.ts';
import { processRecoveries } from './recovery.ts';
import { startBot } from './discord/bot.ts';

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
