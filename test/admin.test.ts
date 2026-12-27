import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
const dir = mkdtempSync(join(tmpdir(), 'arena-'));
Object.assign(process.env, { DB_PATH: join(dir, 't.db'), LTC_NETWORK: 'testnet', STAKES_USD: '0,1', RECOVERY_HOURS: '24' });
const { db } = await import('../src/db.ts');
const { config } = await import('../src/config.ts');
const L = await import('../src/ledger.ts');
const M = await import('../src/matches.ts');
const R = await import('../src/recovery.ts');
const A = await import('../src/admin.ts');
const W = await import('../src/withdrawals.ts');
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

test('safekey: moves balance after the wait, once', () => {
  const old = player(), fresh = player(0), key = R.createSafekey(old);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM safekeys').all()).includes(key.replaceAll('-', '')));
  assert.throws(() => R.createSafekey(old), /already have/);
  assert.throws(() => R.startRecovery(old, key), /using now/);
  assert.throws(() => R.startRecovery(fresh, 'WRONG'), /not valid/);
  R.startRecovery(fresh, key.toLowerCase());
  assert.throws(() => W.requestWithdrawal(old, 'x', 5_000_000, 80_000_000), /being recovered/);
  assert.throws(() => M.enqueue(old, 'chess', 0), /being recovered/);
  R.processRecoveries(); assert.equal(L.balance(old), 5_000_000, 'still waiting');
  R.processRecoveries(later()); assert.equal(L.balance(old), 0); assert.equal(L.balance(fresh), 5_000_000);
  R.processRecoveries(later()); assert.equal(L.balance(fresh), 5_000_000);
  assert.throws(() => R.startRecovery(player(), key), /not valid/);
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

  const a = player(), b = player(), banned = player();
  M.enqueue(a, 'ludo', 1_000_000); const m = M.enqueue(b, 'ludo', 1_000_000)!;
  const text = await (await call('data?q=p')).text();
  assert.ok(text.includes(m.id) && !text.includes(m.server_seed), 'secret seed never leaves the server');
  assert.match((await (await call('do', { action: 'clear', value: 'CLEAR' })).json() as any).error, /open or held/);
  assert.equal((await call('do', { action: 'cancel', id: m.id })).status, 200);
  assert.equal((await call('do', { action: 'freeze', id: banned })).status, 200);
  const dump = Buffer.from(await (await call('backup')).arrayBuffer());
  assert.equal(dump.subarray(0, 15).toString(), 'SQLite format 3');

  config.network = 'mainnet';
  assert.match((await (await call('do', { action: 'clear', value: 'CLEAR' })).json() as any).error, /real balances/);
  config.network = 'testnet';
  assert.equal((await call('do', { action: 'clear', value: 'clear' })).status, 400);
  const before = (db.prepare('SELECT COUNT(*) c FROM users').get() as any).c;
  const { backup } = await (await call('do', { action: 'clear', value: 'CLEAR' })).json() as { backup: string };
  assert.ok(existsSync(backup));
  assert.equal((new Database(backup, { readonly: true }).prepare('SELECT COUNT(*) c FROM users').get() as any).c, before);
  assert.equal(L.getUser(a), undefined); assert.equal(L.getUser(banned)!.frozen, 1);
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
  const id = '1534544982789000000';
  L.ensureUser(id, '=HYPERLINK("x")', 'mallory');
  L.ensureUser(id, '=HYPERLINK("x")', null, false);
  assert.equal(row(id)!.username, 'mallory', 'a mention does not erase the username');
  assert.equal(row(id)!.status, 'new'); assert.equal(row(id)!.safekey, null);
  A.adjustBalance(id, '5', 'test coins'); assert.equal(row(id)!.balance, 5_000_000);
  assert.equal(row(id)!.deposited, 0, 'not counted as a deposit');
  A.adjustBalance(id, '-2', 'mistake'); assert.equal(L.balance(id), 3_000_000);
  assert.throws(() => A.adjustBalance(id, '-100', 'x'), /Not enough/);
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
  assert.ok([...leaderboard('chess'), ...leaderboard('ludo')].every((p) => p.wins > 0));
  assert.equal(A.dashboard(1, 'mallory').players.rows[0]!.user_id, id);
  assert.equal(A.dashboard(1, '%').players.total, 0, 'search text is not a pattern');
  for (const s of ['user', 'joined', 'seen', 'wins', 'deposited', 'flagged', 'x; DROP TABLE users']) A.dashboard(1, '', s, 1);
});

test('removing a player keeps the ledger and the results of others, and a return is a fresh start', async () => {
  const { player: row, leaderboard } = await import('../src/report.ts'), I = await import('../src/invoices.ts'), T = await import('../src/tournaments.ts');
  const a = player(), b = player(), run = () => { M.enqueue(a, 'chess', 1_000_000); return M.enqueue(b, 'chess', 1_000_000)!; };
  const m = run(); assert.throws(() => A.removeUser(a), /open match/); assert.equal(L.balance(a), 4_000_000, 'a refusal changes nothing');
  for (const s of [0, 1] as const) { M.login(M.issueKey(m.id, s ? m.p1 : m.p0), 'rip' + s, 'rdev' + s); M.join(m.id, s, (s ? 'b' : 'a').repeat(32)); }
  M.act(m.id, m.p0 === a ? 1 : 0, { t: 'resign' }); if (M.getMatch(m.id)!.status === 'held') M.resolveHeld(m.id, 'release');
  const key = R.createSafekey(a), wins = row(b)!.losses, money = L.balance(a), before = A.dashboard(1, '').counts as any; assert.ok(money > 5_000_000);
  M.setFrozen(a, true); assert.throws(() => A.removeUser(a), /lift the ban/); M.setFrozen(a, false);
  const t = T.createTournament({ title: 'x', map: 'Livik', mode: 'solo', startsIn: 7_200_000, fee: 0, prizes: [1], killPrize: 0 }); T.joinTournament(t.id, a, 'n', 'pub1234'); assert.throws(() => A.removeUser(a), /open match, tournament/); T.cancelTournament(t.id, 'x');
  config.ltcAddress ||= 'tltc1qpyysjzgfpyysjzgfpyysjzgfpyysjzgfc0nfpw';
  const v = I.createInvoice(a, 5_000_000, 80_000_000); assert.throws(() => A.removeUser(a), /unfinished deposit/); I.cancelInvoice(v.id, a);
  assert.match(A.removeUser(a), /with \$/); assert.deepEqual(L.audit(), []); assert.deepEqual(db.pragma('foreign_key_check'), []);
  assert.equal(L.getUser(a), undefined); assert.equal(row(a), undefined); assert.equal(I.getInvoice(v.id)!.status, 'rejected');
  assert.throws(() => A.removeUser(a), /not found/); assert.throws(() => R.startRecovery(b, key), /not valid/);
  assert.equal(row(b)!.losses, wins, 'the opponent keeps the result'); assert.match(JSON.stringify(A.playerDetail(b).matches), /Removed player/);
  const d = A.dashboard(1, 'Removed'); assert.equal(d.players.total, 0); assert.equal(d.players.rows.length, 0); assert.equal((A.dashboard(1, '').counts as any).players, before.players - 1);
  assert.ok(!JSON.stringify([leaderboard('chess'), A.playersCsv()]).includes('removed-'));
  L.ensureUser(a, a); const again = row(a)!; assert.equal(again.balance + again.wins + again.deposited, 0); assert.equal(again.status, 'new'); assert.equal(again.safekey, null);
});

test('every Discord button has an emoji and no custom ID repeats in a panel', async () => {
  const ui = await import('../src/discord/ui.ts');
  const { NAMES } = await import('../src/discord/bot.ts');
  for (const p of [ui.lobbyPanel('chess'), ui.lobbyPanel('ludo'), ui.walletPanel(), ui.rules(), ui.keyReply('A'), ui.adminReply('A')]) {
    const b = p.components.flatMap((r) => { assert.ok(r.components.length <= 5); return r.toJSON().components as any[]; });
    for (const x of b) assert.ok(x.emoji?.name, x.label);
    const ids = b.map((x) => x.custom_id).filter(Boolean); assert.equal(new Set(ids).size, ids.length);
  }
  const { player: row } = await import('../src/report.ts');
  const id = (db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string }).id;
  for (const c of [ui.howTo(), ui.waitingCard([{ game: 'ludo', stake: 0, n: 2 }]), ui.waitingCard([]), ui.profileCard(row(id)!), ui.howTo('chess'), ui.leaderboardCard('ludo', [{ user_id: id, wins: 1, losses: 0 }]), ui.pubgBoard([{ user_id: id, wins: 1, kills: 2, prize: 3 }])]) for (const e of c.embeds) e.toJSON();
  assert.equal(new Set(Object.values(NAMES)).size, Object.keys(NAMES).length);
});

test('our emojis are uploaded once and replace every ordinary one', async () => {
  const ui = await import('../src/discord/ui.ts'), { loadEmojis, skin } = await import('../src/discord/emoji.ts'), { readFileSync, readdirSync } = await import('node:fs'), { MessagePayload } = await import('discord.js');
  const plain = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u21A9\u231A-\u23FF\u20E3]/u, left = (x: unknown) => plain.exec(JSON.stringify(x))?.[0];
  assert.equal(skin('✅ a'), '✅ a', 'ordinary ones until the upload is done');
  const store = new Map<string, any>([['1', { id: '1534544982789180000', name: 'digi_yes' }], ['2', { id: '2', name: 'other' }]]), made: string[] = []; let k = 1534544982789190000n;
  const client: any = { application: { emojis: { fetch: async () => store, create: async ({ attachment, name }: any) => {
    const png = readFileSync(attachment); assert.ok(png.length < 256 * 1024); assert.equal(png.readUInt32BE(16), 128); assert.match(name, /^digi_\w+$/); made.push(name); const e = { id: String(++k), name }; store.set(e.id, e); return e; } } } };
  await loadEmojis(client); const files = readdirSync(new URL('../assets/emojis', import.meta.url)).length; assert.equal(made.length, files - 1); assert.ok(!made.includes('digi_yes'));
  await loadEmojis(client); assert.equal(made.length, files - 1, 'a second start uploads nothing');
  assert.equal(skin('✅ 🛡️ ✖️ 1️⃣').split('<:digi_').length, 5); assert.doesNotMatch(skin('✅ 🛡️ ✖️ 1️⃣'), /[\uFE0F\u20E3]/);
  for (const f of ['ui', 'pubg', 'bot']) for (const [e] of readFileSync(new URL(`../src/discord/${f}.ts`, import.meta.url), 'utf8').replace(/NAMES: Record[\s\S]*?const keyOf/, '').replace(/^const NAMES|topic.*$/gm, '').matchAll(new RegExp(plain.source + '\\uFE0F?', 'gu'))) if (e.length > 1 || e > '\u2600') assert.ok(!left(skin(e)), `${f} uses ${e}, which has no drawing`);
  const id = (db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string }).id, { player: row, report } = await import('../src/report.ts');
  const cards: any[] = [ui.lobbyPanel('chess'), ui.lobbyPanel('ludo'), ui.walletPanel(), ui.rules(), ui.howTo(), ui.stakePicker('ludo'), ui.profileCard(row(id)!), ui.safekeyMenu(true), ui.safekeyMenu(false), ui.safekeyDm('K'), ui.keyReply('K'), ui.adminReply('K'), ui.leaderboardCard('chess', Array.from({ length: 10 }, () => ({ user_id: '1534544982789000000', wins: 1, losses: 0 }))), ui.reportCard('x', report(0, 1))];
  for (const c of cards) {
    const j = JSON.parse(JSON.stringify({ content: c.content, embeds: c.embeds, components: c.components })); assert.equal(left(j), undefined, JSON.stringify(j).slice(0, 200));
    for (const b of (j.components ?? []).flatMap((r: any) => r.components).filter((b: any) => b.type === 2)) assert.match(b.emoji.id ?? '', /^\d{17,20}$/, b.label);
    for (const e of j.embeds ?? []) { assert.ok(e.title.length <= 256); assert.equal(e.author.name, 'Digi Arena'); assert.match(e.author.icon_url, /emojis\/\d+\.png/); assert.ok((e.fields ?? []).length <= 25); for (const f of e.fields ?? []) assert.ok(f.name.length <= 256 && f.value.length <= 1024); }
  }
  // What discord.js really sends for a panel: one new picture, and none of the old ones.
  const sent = await MessagePayload.create({ client: { options: {} } } as any, ui.walletPanel() as any).resolveBody().resolveFiles(), body = sent.body as any;
  assert.equal(sent.files!.length, 1); assert.equal(body.attachments.length, 1); assert.equal(body.embeds[0].image.url, `attachment://${sent.files![0]!.name}`);
});
