/** Plays without Discord or LTC: npm run demo -- chess|ludo */
import { requireNode } from './node-check.ts';

requireNode();
process.env.DB_PATH = ':memory:';
process.env.LTC_NETWORK = 'testnet';
process.env.PUBLIC_URL = `http://localhost:${process.env.PORT || 3000}`;
process.env.JOIN_MINUTES = '60';
process.env.LTC_ADDRESS = '';
const { config } = await import('./config.ts');
const { ensureUser, transfer } = await import('./ledger.ts');
const { db } = await import('./db.ts');
const { enqueue, issueKey, tick } = await import('./matches.ts');
const { issueAdminKey } = await import('./admin.ts');
const { startWeb } = await import('./web/server.ts');

const game = process.argv[2] === 'ludo' ? 'ludo' : 'chess';
for (const [id, name] of [['a', 'Alice'], ['b', 'Bob']] as const) {
  ensureUser(id, name);
  transfer('external', id, 10_000_000, 'deposit', `demo:${id}`);
}
db.prepare('UPDATE users SET accepted_at = 1').run();
enqueue('a', game, config.stakes[1] ?? 0);
const m = enqueue('b', game, config.stakes[1] ?? 0)!;
await startWeb();
setInterval(tick, 500);
console.log(`${game} demo. Open each link in a different browser (or one in a private window):`);
console.log(`Admin panel: ${config.publicUrl}/admin.html#${issueAdminKey('demo-admin')}`);
for (const id of ['a', 'b']) console.log(`${id === 'a' ? 'Alice' : 'Bob'}: ${config.publicUrl}/#${issueKey(m.id, id)}`);
