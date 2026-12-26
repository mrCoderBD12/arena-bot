import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
const dir = mkdtempSync(join(tmpdir(), 'arena-'));
Object.assign(process.env, { DB_PATH: join(dir, 't.db'), LTC_NETWORK: 'testnet', STAKES: '0,0.01', RECOVERY_HOURS: '24',
  LTC_XPUB: 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs' });
const { db } = await import('../src/db.ts');
const { config } = await import('../src/config.ts');
const L = await import('../src/ledger.ts');
const M = await import('../src/matches.ts');
const R = await import('../src/recovery.ts');
const A = await import('../src/admin.ts');
const W = await import('../src/withdrawals.ts');
const { depositAddress } = await import('../src/ltc/address.ts');
const { applyTransactions } = await import('../src/ltc/watcher.ts');
const { startWeb } = await import('../src/web/server.ts');
const Database = (await import('better-sqlite3')).default;

let n = 0;
const player = (coins = 5_000_000) => {
  const id = `p${++n}`; L.ensureUser(id, id); db.prepare('UPDATE users SET accepted_at = 1 WHERE id = ?').run(id);
  if (coins) L.transfer('external', id, coins, 'deposit', `t:${id}`);
  return id;
};
const later = () => Date.now() + 25 * 3_600_000;
test.afterEach(() => assert.deepEqual(L.audit(), []));

test('safekey: moves balance after the wait, once, and later deposits follow', () => {
  const old = player(), fresh = player(0), key = R.createSafekey(old);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM safekeys').all()).includes(key.replaceAll('-', '')));
  assert.throws(() => R.createSafekey(old), /already have/);
  assert.throws(() => R.startRecovery(old, key), /using now/);
  assert.throws(() => R.startRecovery(fresh, 'WRONG'), /not valid/);
  const addr = depositAddress(old);
  R.startRecovery(fresh, key.toLowerCase());
  assert.throws(() => W.requestWithdrawal(old, addr, 5_000_000), /being recovered/);
  assert.throws(() => M.enqueue(old, 'chess', 0), /being recovered/);
  R.processRecoveries(); assert.equal(L.balance(old), 5_000_000, 'still waiting');
  R.processRecoveries(later()); assert.equal(L.balance(old), 0); assert.equal(L.balance(fresh), 5_000_000);
  R.processRecoveries(later()); assert.equal(L.balance(fresh), 5_000_000);
  assert.throws(() => R.startRecovery(player(), key), /not valid/);
  applyTransactions(old, addr, [{ txid: 'late', vin: [{}], vout: [{ scriptpubkey_address: addr, value: 2_000_000 }], status: { confirmed: true, block_height: 1 } }], 50);
  assert.equal(L.balance(fresh), 7_000_000);
});

test('safekey: objection goes to staff; open match delays; frozen refused', () => {
  const old = player(), fresh = player(0), key = R.createSafekey(old);
  const r = R.startRecovery(fresh, key);
  R.disputeRecovery(old); R.processRecoveries(later());
  assert.equal(L.balance(old), 5_000_000);
  R.decideRecovery(r.id, false);
  assert.throws(() => R.startRecovery(fresh, key), /not valid/, 'denied key is cancelled');
  M.enqueue(old, 'chess', 1_000_000); const m = M.enqueue(player(), 'chess', 1_000_000)!;
  R.startRecovery(fresh, R.createSafekey(old));
  R.processRecoveries(later()); assert.equal(L.balance(fresh), 0);
  M.cancelMatch(m.id); R.processRecoveries(later()); assert.equal(L.balance(fresh), 5_000_000);
  const bad = player(), k = R.createSafekey(bad); M.setFrozen(bad, true);
  assert.throws(() => R.startRecovery(player(), k), /frozen/);
});

test('safekey: replacing needs the current key', () => {
  const u = player(), k = R.createSafekey(u);
  assert.throws(() => R.replaceSafekey(u, 'nope'), /not your current/);
  assert.notEqual(R.replaceSafekey(u, k), k);
});

test('admin panel: access, actions, backup and clear', async () => {
  const server = await startWeb(0), port = (server.address() as { port: number }).port, base = `http://localhost:${port}`;
  let cookie = '';
  const call = (path: string, body?: object, origin = base) => fetch(`${base}/api/admin/${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', origin, cookie }, body: body && JSON.stringify(body) });
  for (const p of ['data', 'backup', 'player/p1']) assert.equal((await call(p)).status, 401);
  assert.equal((await call('do', { action: 'clear', value: 'CLEAR' })).status, 401);
  const key = A.issueAdminKey('boss');
  const r = await call('login', { key }); cookie = r.headers.getSetCookie()[0]!.split(';')[0]!;
  assert.equal((await call('login', { key })).status, 400, 'link works once');
  assert.equal((await call('do', { action: 'freeze', id: 'p1' }, 'http://evil.example')).status, 403);

  const a = player(), b = player(), banned = player(); depositAddress(a);
  const usedIndex = L.getUser(a)!.addr_index!;
  M.enqueue(a, 'ludo', 1_000_000); const m = M.enqueue(b, 'ludo', 1_000_000)!;
  const text = await (await call('data?q=p')).text();
  assert.ok(text.includes(m.id) && !text.includes(m.server_seed), 'secret seed never leaves the server');
  assert.match((await (await call('do', { action: 'clear', value: 'CLEAR' })).json() as any).error, /open or held/);
  assert.equal((await call('do', { action: 'cancel', id: m.id })).status, 200);
  assert.equal((await call('do', { action: 'freeze', id: banned })).status, 200);
  const dump = Buffer.from(await (await call('backup')).arrayBuffer());
  assert.equal(dump.subarray(0, 15).toString(), 'SQLite format 3');

  config.network = 'mainnet';
  assert.match((await (await call('do', { action: 'clear', value: 'CLEAR' })).json() as any).error, /real LTC balances/);
  config.network = 'testnet';
  assert.equal((await call('do', { action: 'clear', value: 'clear' })).status, 400);
  const before = (db.prepare('SELECT COUNT(*) c FROM users').get() as any).c;
  const { backup } = await (await call('do', { action: 'clear', value: 'CLEAR' })).json() as { backup: string };
  assert.ok(existsSync(backup));
  assert.equal((new Database(backup, { readonly: true }).prepare('SELECT COUNT(*) c FROM users').get() as any).c, before);
  assert.equal(L.getUser(a), undefined); assert.equal(L.getUser(banned)!.frozen, 1);
  L.ensureUser('new', 'new'); depositAddress('new');
  assert.ok(L.getUser('new')!.addr_index! > usedIndex, 'old deposit addresses are never reused');
  assert.equal((await call('data')).status, 200);
  await call('logout', {}); assert.equal((await call('data')).status, 401);
  server.closeAllConnections(); server.close();
});

test('the invite link asks for every permission /setup needs', async () => {
  const { inviteUrl } = await import('../src/discord/bot.ts');
  const { PermissionsBitField, PermissionFlagsBits: P } = await import('discord.js');
  const url = new URL(inviteUrl('123'));
  assert.equal(url.origin + url.pathname, 'https://discord.com/oauth2/authorize');
  assert.equal(url.searchParams.get('client_id'), '123');
  assert.equal(url.searchParams.get('scope'), 'bot applications.commands');
  const asked = new PermissionsBitField(BigInt(url.searchParams.get('permissions')!));
  for (const need of ['ManageChannels', 'ManageRoles', 'ViewChannel', 'SendMessages', 'EmbedLinks', 'AttachFiles', 'ManageMessages', 'ManageThreads', 'CreatePrivateThreads', 'SendMessagesInThreads'] as const)
    assert.ok(asked.has(P[need]), `invite link is missing ${need}`);
  assert.ok(!asked.has(P.Administrator), 'should never ask for Administrator');
});

test('player table, notes, hand-made balance changes, safekey issue and CSV', async () => {
  const { player: row, daily, leaderboard } = await import('../src/report.ts');
  const id = '1534544982789197864';
  L.ensureUser(id, '=HYPERLINK("x")', 'mallory');
  L.ensureUser(id, '=HYPERLINK("x")', null, false);
  assert.equal(row(id)!.username, 'mallory', 'a mention does not erase the username');
  assert.equal(row(id)!.status, 'new'); assert.equal(row(id)!.safekey, null);
  A.adjustBalance(id, '0.05', 'test coins'); assert.equal(row(id)!.balance, 5_000_000);
  assert.equal(row(id)!.deposited, 0, 'not counted as a deposit');
  A.adjustBalance(id, '-0.02', 'mistake'); assert.equal(L.balance(id), 3_000_000);
  assert.throws(() => A.adjustBalance(id, '-1', 'x'), /Not enough/);
  assert.throws(() => A.adjustBalance(id, '1', ' '), /reason/);
  assert.throws(() => A.adjustBalance(id, 'lots', 'x'), /amount/);
  const old = R.createSafekey(id), key = R.issueSafekey(id);
  assert.equal(row(id)!.safekey, '****' + key.slice(-4));
  assert.throws(() => R.startRecovery(player(), old), /not valid/);
  A.setNote(id, 'watch, "this"');
  const csv = A.playersCsv();
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`), 'names cannot run as formulas');
  assert.ok(csv.includes(`"=""${id}"""`)); assert.ok(!csv.includes(key.replaceAll('-', '')) && !csv.includes(key));
  assert.equal(daily(14).length, 14);
  assert.ok(leaderboard().every((p) => p.wins > 0));
  assert.equal(A.dashboard(1, 'mallory').players.rows[0]!.user_id, id);
  assert.equal(A.dashboard(1, '%').players.total, 0, 'search text is not a pattern');
  for (const s of ['user', 'joined', 'seen', 'wins', 'deposited', 'flagged', 'x; DROP TABLE users']) A.dashboard(1, '', s, 1);
});

test('every Discord button has an emoji and no custom ID repeats in a panel', async () => {
  const ui = await import('../src/discord/ui.ts');
  const { NAMES } = await import('../src/discord/bot.ts');
  for (const p of [ui.lobbyPanel(), ui.walletPanel(), ui.rules(), ui.keyReply('A'), ui.adminReply('A')]) {
    const b = p.components.flatMap((r) => { assert.ok(r.components.length <= 5); return r.toJSON().components as any[]; });
    for (const x of b) assert.ok(x.emoji?.name, x.label);
    const ids = b.map((x) => x.custom_id).filter(Boolean); assert.equal(new Set(ids).size, ids.length);
  }
  const { player: row } = await import('../src/report.ts');
  const id = (db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string }).id;
  for (const c of [ui.howTo(), ui.waitingCard([{ game: 'ludo', stake: 0, n: 2 }]), ui.waitingCard([]), ui.profileCard(row(id)!), ui.leaderboardCard([row(id)!])]) for (const e of c.embeds) e.toJSON();
  assert.equal(Object.keys(NAMES).length, 10);
});
