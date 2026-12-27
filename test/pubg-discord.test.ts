import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';
Object.assign(process.env, { DB_PATH: ':memory:', LTC_NETWORK: 'testnet', DISCORD_TOKEN: 'x', GUILD_ID: 'g' });
const { Client, PermissionFlagsBits: P, PermissionsBitField } = await import('discord.js');
Client.prototype.login = async function () { return 'x'; };
const { startBot, NAMES, commands } = await import('../src/discord/bot.ts');
const { db, getSetting, setSetting } = await import('../src/db.ts');
const { bus } = await import('../src/bus.ts');
const L = await import('../src/ledger.ts'), T = await import('../src/tournaments.ts'), M = await import('../src/matches.ts');

const client = await startBot() as any, rooms = new Map<string, any>(); let n = 0, sorted: any[] = [];
const json = (m: any) => { m.embeds?.forEach((e: any) => e.toJSON()); m.components?.forEach((c: any) => c.toJSON()); return m; };
const make = (o: any) => {
  const r: any = { ...o, id: `c${++n}`, parentId: o.parent ?? null, posts: new Map<string, any>(), log: [] as any[] };
  const own = (l: any[] = []) => new Map(l.map((x) => [x.id, { id: x.id, type: x.type, allow: new PermissionsBitField(x.allow ?? 0n), deny: new PermissionsBitField(x.deny ?? 0n) }]));
  r.permissionOverwrites = { cache: own(o.permissionOverwrites), sets: 0, set: async (l: any[]) => { if (r.locked) throw new Error('Missing Access'); r.permissionOverwrites.cache = own(l); r.permissionOverwrites.sets++; } }; r.rawPosition = n; r.type ??= 0;
  r.setName = async (x: string) => { r.name = x; }; r.setParent = async (p: string) => { r.parentId = p; };
  r.send = async (m: any) => { json(m); const id = `m${++n}`; r.posts.set(id, m); r.log.push(m); return { id, pin: async () => {}, delete: async () => {} }; };
  r.messages = { edit: async (id: string, m: any) => { assert.ok(r.posts.has(id)); r.posts.set(id, json(m)); }, delete: async (id: string) => { r.posts.delete(id); }, fetch: async (id: any) => typeof id === 'object' ? new Map(id.before ? [] : [...r.posts].reverse().map(([k, m]) => [k, { id: k, author: { id: m.by ?? 'bot', username: m.by ?? 'bot' }, createdTimestamp: 1, pinned: false, content: m.content ?? '', embeds: [], attachments: new Map() }])) : !r.posts.has(id) ? Promise.reject(new Error('gone')) : ({ edit: async (m: any) => r.posts.set(id, json(m)) }) };
  r.threads = { create: async (o: any) => { const t = make(o); t.isThread = () => true; r.log.push(t); return t; } };
  rooms.set(r.id, r); return r;
};
client.channels = { fetch: async (id: string) => rooms.get(id) ?? null }; client.users = { send: async () => {} }; client.user = { id: 'bot' };
const guild: any = { id: 'g', name: 'Test', features: [], members: { me: { id: 'bot', permissions: { has: () => true } } }, roles: { cache: new Map(['g', 'staff', 'vip'].map((id) => [id, { id, name: id, permissions: new PermissionsBitField(), color: 0 }])), create: async () => ({ id: 'staff' }), fetch: async () => ({ id: 'staff' }) }, channels: { create: async (o: any) => make(o), fetch: async () => new Map([...rooms].filter(([, r]) => !r.isThread)), edit: async (id: string, o: any) => { const r = rooms.get(id); Object.assign(r, { name: o.name, topic: o.topic, ...('parent' in o && { parentId: o.parent }) }); await r.permissionOverwrites.set(o.permissionOverwrites); }, setPositions: async (p: any[]) => { sorted.push(p); } } };
client.guilds = { fetch: async () => guild };
const at = (key: string) => rooms.get(getSetting(`ch:${key}`)!);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function act(user: string, kind: 'button' | 'modal' | 'command', name: string, f: Record<string, any> = {}, staff = false) {
  const out: any = { said: '' }, say = async (m: any) => { out.said = typeof m === 'string' ? m : m.content ?? ''; out.msg = m; out.done = true; };
  const i: any = Object.assign(new EventEmitter(), { customId: name, commandName: name, guildId: 'g', guild, user: { id: user, displayName: user, username: user }, memberPermissions: { has: () => staff }, member: { roles: { cache: { has: () => false } } },
    fields: { getTextInputValue: (k: string) => { if (!(k in f)) throw new Error('no field ' + k); return f[k]; } }, options: { getString: (k: string) => f[k] ?? null, getInteger: (k: string) => f[k] ?? null, getAttachment: (k: string) => f[k] },
    deferred: false, replied: false, isRepliable: () => true, isChatInputCommand: () => kind === 'command', isButton: () => kind === 'button', isStringSelectMenu: () => false, isModalSubmit: () => kind === 'modal',
    reply: say, followUp: say, editReply: say, update: say, showModal: async (m: any) => { out.modal = m.toJSON(); out.done = true; }, deferUpdate: async () => { i.deferred = true; setTimeout(() => { out.done = true; }, 60); }, deferReply: async () => { i.deferred = true; } });
  client.emit('interactionCreate', i); for (let k = 0; k < 300 && !out.done; k++) await sleep(10);
  assert.ok(out.done, `${name} did not answer`); return out;
}
const until = async (what: string, f: () => unknown) => { for (let k = 0; k < 500; k++) { if (f()) return; await sleep(10); } assert.fail('never happened: ' + what); };
const card = (id: number, staff = false) => { const t = T.getTournament(id)!; return JSON.stringify(at(staff ? 'pubg-staff' : 'pubg-tournaments').posts.get(staff ? t.staff_message : t.message) ?? ''); };
const player = (usd = 10) => { const id = `9${++n}`; L.ensureUser(id, id); db.prepare('UPDATE users SET accepted_at = 1 WHERE id = ?').run(id); if (usd) L.transfer('external', id, usd * 1e6, 'deposit', id); return id; };

test('/setup turns the first version into three sections without losing a channel', async () => {
  const cat = make({ name: '🎮 Arena' }); setSetting('ch:arena', cat.id); setSetting('staffRole', 'staff');
  const old: Record<string, any> = {};
  for (const [k, name] of [['play', '🎮・play'], ['wallet', '💰・wallet'], ['matches', '🎲・matches'], ['results', 'my own name'], ['leaderboard', '🏆・leaderboard']] as const) { old[k] = make({ name, parent: cat.id }); setSetting(`ch:${k}`, old[k].id); }
  // Before /setup, Ludo still uses the first channels.
  const a = player(0), b = player(0); M.enqueue(a, 'ludo', 0); M.enqueue(b, 'ludo', 0);
  await until('thread in the first channel', () => old.matches.log.length);
  assert.match((await act('boss', 'command', 'tournament', { title: 'x', mode: 'solo', map: 'Livik', starts_in: '2h', fee: '0', prizes: '1' }, true)).said, /run \/setup/);
  assert.match((await act('boss', 'command', 'setup', {}, true)).said, /ready/);
  for (const k of Object.keys(NAMES)) assert.ok(at(k), k);
  for (const k in old) assert.equal(at(k), old[k], `${k} was kept`);
  assert.equal(cat.name, '♟️ Chess'); assert.equal(old.play.name, NAMES.play); assert.equal(old.results.name, 'my own name');
  assert.equal(old.wallet.parentId, at('home').id); assert.equal(old.play.parentId, cat.id); assert.equal(at('ludo-play').parentId, at('ludo').id);
  const size = rooms.size; await act('boss', 'command', 'setup', {}, true); assert.equal(rooms.size, size, 'running it again adds nothing'); assert.equal(sorted.length, 1, 'your order is kept');
  assert.match(JSON.stringify([...at('ludo-play').posts.values()]), /play:ludo/); assert.doesNotMatch(JSON.stringify([...at('ludo-play').posts.values()]), /play:chess/);
  for (const g of ['ludo', 'chess'] as const) { const [x, y] = [player(0), player(0)]; M.enqueue(x, g, 0); M.enqueue(y, g, 0); }
  await until('ludo thread', () => at('ludo-matches').log.length); await until('chess thread', () => old.matches.log.length === 2);
  assert.equal(commands.length, new Set(commands.map((c) => c.name)).size);
});

const can = (key: string, who: string, p: bigint) => { const o = at(key).permissionOverwrites.cache.get(who); return o?.allow.has(p) ? true : o?.deny.has(p) ? false : null; };
test('community channels and the permissions of every channel', async () => {
  for (const k of ['rules', 'announcements', 'chat', 'commands', 'media', 'help']) { assert.equal(at(k).parentId, at('community').id, k); assert.equal(can(k, 'g', P.ViewChannel), true); }
  for (const k of ['rules', 'announcements', 'wallet', 'play', 'ludo-play', 'results', 'pubg-tournaments']) { assert.equal(can(k, 'g', P.SendMessages), false, k); assert.equal(can(k, 'bot', P.SendMessages), true, k); }
  assert.equal(can('announcements', 'staff', P.SendMessages), true); assert.equal(can('announcements', 'staff', P.MentionEveryone), true);
  for (const k of ['chat', 'commands', 'media', 'help']) { assert.equal(can(k, 'g', P.SendMessages), true); assert.equal(can(k, 'g', P.MentionEveryone), false); assert.equal(can(k, 'g', P.AttachFiles), k !== 'chat'); assert.equal(can(k, 'staff', P.ManageMessages), true); }
  for (const k of ['staff', 'staff-chat', 'fraud-alerts', 'deposit-cards', 'withdrawals', 'pubg-staff', 'reports', 'deposits', 'payouts']) { assert.equal(can(k, 'g', P.ViewChannel), false, k); assert.equal(can(k, 'staff', P.ViewChannel), true, k); assert.equal(can(k, 'bot', P.ViewChannel), true, k); }
  assert.match(JSON.stringify([...at('rules').posts.values()]), new RegExp(`Server rules.*<#${at('play').id}>.*<#${at('chat').id}>`)); assert.equal(at('rules').log.length, 1);
  // A channel somebody opened by mistake is closed again. Rules for other roles stay, and nothing is sent when all is right.
  const f = at('fraud-alerts'); f.permissionOverwrites.cache = new Map([['g', { id: 'g', type: 0, allow: new PermissionsBitField([P.ViewChannel, P.AddReactions]), deny: new PermissionsBitField() }], ['vip', { id: 'vip', type: 0, allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() }]]);
  const own = make({ name: 'my own channel' }), sets = at('chat').permissionOverwrites.sets;
  await act('boss', 'command', 'setup', {}, true);
  assert.equal(can('fraud-alerts', 'g', P.ViewChannel), false); assert.equal(can('fraud-alerts', 'g', P.AddReactions), true); assert.equal(can('fraud-alerts', 'vip', P.ViewChannel), true);
  assert.equal(at('chat').permissionOverwrites.sets, sets); assert.equal(own.permissionOverwrites.sets, 0, 'channels the bot did not make are left alone');
  f.locked = true; f.permissionOverwrites.cache.delete('staff'); assert.match((await act('boss', 'command', 'setup', {}, true)).msg.content, /could not be set in: 🚨・fraud-alerts/); f.locked = false;
  await act('boss', 'command', 'setup', {}, true); assert.equal(can('fraud-alerts', 'staff', P.ViewChannel), true); rooms.delete(own.id);
});

test('/backup saves every channel, /setup does it first, and /restore brings channels back', async () => {
  assert.match((await act('u', 'command', 'backup')).said, /Only administrators/); assert.match((await act('u', 'command', 'restore')).said, /Only administrators/);
  const own = make({ name: 'my own channel', topic: 'mine', permissionOverwrites: [{ id: 'g', type: 0, deny: P.ViewChannel }, { id: 'deleted-role', type: 0, allow: P.ViewChannel }] }), ticket = make({ name: 'deposit-1', parent: at('deposits').id });
  own.posts.set('m0', { by: 'ann', content: 'hello' }); own.posts.set('m1', { by: 'ann', content: '' });
  const r = await act('boss', 'command', 'backup', {}, true), path = r.msg.files[0].attachment, text = readFileSync(path, 'utf8'), b = JSON.parse(text);
  assert.match(r.said, /Backup saved.*Message Content Intent/s); assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(b.channels.length, [...rooms.values()].filter((x) => !x.isThread).length); const saved = b.channels.find((c: any) => c.id === own.id);
  assert.deepEqual(saved.messages.map((m: any) => m.text), ['hello', '']); assert.equal(saved.overwrites.length, 2); assert.equal(b.channels.find((c: any) => c.id === ticket.id).private, true);

  const real = globalThis.fetch, chat = at('chat'), size = rooms.size; let body = text; globalThis.fetch = (async () => new Response(body)) as any;
  try {
    const go = () => act('boss', 'command', 'restore', { file: { url: 'https://x/y.json', size: 9 } }, true);
    body = '{}'; assert.match((await go()).said, /not a channel backup/); body = text.replace('"id": "g"', '"id": "other"'); assert.match((await go()).said, /another server/); body = text;
    rooms.delete(own.id); rooms.delete(chat.id); rooms.delete(ticket.id); at('media').name = 'broken'; at('media').permissionOverwrites.cache.clear();
    const x = await go(); assert.match(x.said, /2 channels made again/); assert.equal(x.msg.files.length, 1, 'the state before a restore is saved too');
    const again = [...rooms.values()].find((c) => c.name === 'my own channel'); assert.equal(again.topic, 'mine'); assert.deepEqual([...again.permissionOverwrites.cache.keys()], ['g']); assert.ok(again.permissionOverwrites.cache.get('g').deny.has(P.ViewChannel));
    assert.notEqual(at('chat').id, chat.id); assert.equal(at('chat').parentId, at('community').id); assert.equal(can('chat', 'g', P.AttachFiles), false); assert.equal(at('media').name, NAMES.media); assert.equal(can('media', 'g', P.SendMessages), true);
    assert.equal(rooms.size, size - 1, 'a finished payment channel does not come back'); rooms.delete(again.id);
    // Without a backup, nothing is changed.
    const list = guild.channels.fetch, before = rooms.size; rooms.delete(at('help').id); guild.channels.fetch = async () => { throw new Error('offline'); };
    assert.match((await act('boss', 'command', 'setup', {}, true)).said, /nothing was changed/); assert.equal(rooms.size, before - 1); guild.channels.fetch = list;
    await act('boss', 'command', 'setup', {}, true); assert.equal(rooms.size, before);
  } finally { globalThis.fetch = real; }
});

test('possible chess cheating pings staff in fraud-alerts, and its button freezes only the winner', async () => {
  const a = player(), b = player(); M.enqueue(a, 'chess', 1e6); const m = M.enqueue(b, 'chess', 1e6)!, posts = at('fraud-alerts').log, before = posts.length;
  db.prepare('INSERT INTO flags(match_id, code, score, detail, at) VALUES (?, ?, ?, ?, ?)').run(m.id, 'ENGINE_MATCHES', 70, `<@${m.p1}> over their last 4 matches`, 1);
  db.prepare(`UPDATE matches SET status = 'held', winner = 1, reason = 'checkmate', risk = 70, ended_at = ? WHERE id = ?`).run(Date.now(), m.id);
  bus.emit('match:flagged', m.id); await until('alert', () => posts.length > before);
  const p = posts.at(-1); assert.equal(p.content, '<@&staff>'); assert.deepEqual(p.allowedMentions, { roles: ['staff'] }); assert.match(JSON.stringify(p), /Possible chess cheating.*over their last 4 matches.*On hold until you decide/);
  assert.match((await act(a, 'button', `held:freeze-winner:${m.id}`)).said, /Only staff/);
  assert.match((await act('boss', 'button', `held:freeze-winner:${m.id}`, {}, true)).said, /winner frozen/);
  assert.equal(L.getUser(m.p1)!.frozen, 1); assert.equal(L.getUser(m.p0)!.frozen, 0); assert.equal(L.balance(m.p0), 10e6); assert.deepEqual(L.audit(), []);
});

test('a tournament from /tournament to the prizes', async () => {
  const [a, b, c, out] = [player(), player(), player(), player()] as [string, string, string, string];
  const o = { title: 'Friday *Cup*', mode: 'duo', map: 'Erangel', starts_in: '2h', fee: '2', prizes: '5, 1', kill_prize: '0.10', slots: 10 };
  assert.match((await act(a, 'command', 'tournament', o)).said, /Only staff/); assert.match((await act('boss', 'command', 'tournament', { ...o, prizes: '5, x' }, true)).said, /amount/i);
  assert.match((await act('boss', 'command', 'tournament', o, true)).said, /you pay \*\*\$2\.00\*\*/);
  const id = (db.prepare('SELECT MAX(id) id FROM tournaments').get() as any).id as number;
  await until('cards', () => card(id).includes(`t:join:${id}`) && card(id, true).includes(`t:setroom:${id}`)); assert.ok(!/t:(setroom|list|cancel|pay)/.test(card(id)), 'players see no staff buttons');
  assert.equal((await act(a, 'button', `t:join:${id}`)).modal.components.length, 3);
  for (const u of [a, b, c]) assert.match((await act(u, 'modal', `tjoin:${id}`, { name: 'P' + u, pubgid: '5' + u + '00', team: 'mate 1\nmate 2' })).said, /slot is/);
  assert.match((await act(a, 'button', `t:join:${id}`)).said, /already joined/);
  await until('count', () => card(id).includes('3 of 10'));
  assert.match((await act(c, 'button', `t:leave:${id}`)).said, /\$2\.00 is back/); assert.equal(L.balance(c), 10e6);
  for (const x of ['setroom', 'results', 'list', 'cancel', 'cancelyes', 'pay']) assert.match((await act(a, 'button', `t:${x}:${id}:1`)).said, /Only staff/, x);
  assert.match((await act(a, 'modal', `troom:${id}`, { room: '1', pass: '' })).said, /Only staff/); assert.match((await act(a, 'modal', `tres:${id}`, { lines: '1' })).said, /Only staff/);
  assert.match((await act(a, 'button', `t:room:${id}`)).said, /not open yet/);
  await act('boss', 'modal', `troom:${id}`, { room: '778899', pass: 'pw1' }, true);
  await until('ping', () => at('pubg-tournaments').log.some((m: any) => m.allowedMentions?.users?.length === 2));
  assert.match((await act(a, 'button', `t:room:${id}`)).said, /778899[\s\S]*pw1[\s\S]*slot 1/); assert.match((await act(out, 'button', `t:room:${id}`)).said, /Only players who joined/);
  assert.ok(!JSON.stringify(at('pubg-tournaments').log).includes('778899') && !card(id).includes('778899'), 'the room is never public');
  const png = { url: 'https://cdn.example/x.png', contentType: 'image/png', size: 1000 };
  assert.match((await act(out, 'command', 'result', { screenshot: png })).said, /not in a tournament/); assert.match((await act(a, 'command', 'result', { screenshot: { ...png, contentType: 'text/html' } })).said, /PNG or JPG/);
  for (let k = 0; k < 3; k++) assert.match((await act(a, 'command', 'result', { screenshot: png })).said, /sent to staff/); assert.match((await act(a, 'command', 'result', { screenshot: png })).said, /already sent 3/);
  assert.match(at('pubg-staff').log.at(-1).content, /slot 1/);
  assert.match((await act('boss', 'modal', `tres:${id}`, { lines: '2 4\n9 1' }, true)).said, /Nobody has slot 9/);
  await act('boss', 'modal', `tres:${id}`, { lines: '2 4\n1 1' }, true); await until('results card', () => card(id, true).includes(`t:pay:${id}:1`));
  await act('boss', 'modal', `tres:${id}`, { lines: '1 4\n2 1' }, true); await until('new results card', () => card(id, true).includes(`t:pay:${id}:2`));
  assert.match((await act('boss', 'button', `t:results:${id}`, {}, true)).modal.components[0].components[0].value, /^1 4\n2 1$/);
  assert.match(String((await act('boss', 'button', `t:list:${id}`, {}, true)).msg.files[0].attachment), /mate 1 \/ mate 2 \| 1 \| 4 \| \$5\.40/);
  await act('boss', 'button', `t:pay:${id}:1`, {}, true); assert.equal(L.balance(a), 8e6, 'an old card cannot pay');
  await act('boss', 'button', `t:pay:${id}:2`, {}, true); await act('boss', 'button', `t:pay:${id}:2`, {}, true);
  assert.equal(L.balance(a), 13_400_000); assert.equal(L.balance(b), 9_100_000); assert.deepEqual(L.audit(), []);
  await until('result post', () => at('pubg-results').log.length === 1); assert.match(JSON.stringify(at('pubg-results').log[0]), /\$5\.40/);
  assert.match(JSON.stringify((await act(a, 'command', 'leaderboard', { game: 'pubg' })).msg), new RegExp(a));
});

test('referral: code, staff card, approve, reject', async () => {
  const R = await import('../src/referrals.ts'), dms: string[] = []; client.users.send = async (id: string, m: any) => { dms.push(`${id} ${m.content ?? m}`); };
  const by = player(0), join = async () => {
    const u = `8${++n}`; await act(u, 'button', 'w:deposit'); const ok = await act(u, 'button', 'accept'); await sleep(20); assert.ok(ok);
    assert.equal((await act(u, 'button', 'w:claim')).modal.custom_id, 'claim'); const r = await act(u, 'modal', 'claim', { code: R.inviteCode(by) }); assert.match(r.said, /invited you.*deposit \$0\.50 or more and finish 3 matches/s);
    db.prepare(`INSERT INTO transfers(src, dst, amount, kind, ref, at) VALUES ('external', ?, 500000, 'deposit', ?, 1)`).run(u, u); db.prepare('UPDATE accounts SET balance = 500000 WHERE id = ?').run(u); db.prepare(`UPDATE accounts SET balance = balance - 500000 WHERE id = 'external'`).run();
    for (let k = 0; k < 3; k++) db.prepare(`INSERT INTO matches(id, game, stake, fee_bps, p0, p1, status, winner, server_seed, seed_hash, created_at, started_at, ended_at) VALUES (?, 'ludo', 0, 0, ?, ?, 'settled', 0, '', '', 1, 1, 90000)`).run(`r${++n}`, u, player(0));
    R.processReferrals(); await until('staff card', () => R.referralOf(u)!.staff_message); return R.referralOf(u)!;
  };
  const card = JSON.stringify((await act(by, 'command', 'invite')).msg); assert.ok(card.includes(R.inviteCode(by))); assert.match((await act(by, 'button', 'w:copyinvite')).said, new RegExp(R.inviteCode(by)));
  const r = await join(), posted = () => at('referrals').posts.get(r.staff_message); assert.match(JSON.stringify(posted()), /ref:approve/); assert.equal(can('referrals', 'g', P.ViewChannel), false);
  assert.match((await act(by, 'button', `ref:approve:${r.id}`)).said, /Only staff/); assert.match((await act(by, 'button', `ref:approve:${r.id}`, {}, true)).said, /your own referral/); assert.equal(L.balance(by), 0);
  await act('boss', 'button', `ref:approve:${r.id}`, {}, true); await until('card updated', () => /Approved/.test(posted().content)); assert.equal(posted().components.length, 0); assert.equal(L.balance(by), 250_000); await until('dm', () => dms.some((d) => d.startsWith(by) && d.includes('$0.25')));
  assert.match((await act('boss', 'button', `ref:approve:${r.id}`, {}, true)).said, /already decided|Approved/); assert.equal(L.balance(by), 250_000);
  const q = await join(); await act('boss', 'button', `ref:reject:${q.id}`, {}, true); await until('rejected dm', () => dms.some((d) => d.includes('not approved'))); assert.equal(L.balance(by), 250_000); assert.deepEqual(L.audit(), []);
});

test('a full 100 player tournament fits in Discord messages', async () => {
  const t = T.createTournament({ title: 'Big', map: 'Livik', mode: 'solo', startsIn: 7_200_000, fee: 0, prizes: [1e6], killPrize: 1e4 });
  for (let k = 0; k < 100; k++) { const u = `1${String(n).padStart(4, '0')}${String(k).padStart(14, '0')}`; L.ensureUser(u, u); T.joinTournament(t.id, u, '*'.repeat(40), `id${k}xx`); }
  T.sendRoom(t.id, '1', '1'); T.payTournament(t.id, T.enterResults(t.id, Array.from({ length: 100 }, (_, k) => `${k + 1} 10`).join('\n')).rev);
  await until('posted', () => at('pubg-results').log.length === 2);
  for (const c of ['pubg-tournaments', 'pubg-staff', 'pubg-results']) for (const m of at(c).log) { assert.ok((m.content ?? '').length <= 2000); assert.ok((m.allowedMentions?.users ?? []).length <= 100); }
  const x = T.createTournament({ title: 'Off', map: 'Livik', mode: 'solo', startsIn: 7_200_000, fee: 0, prizes: [1e6], killPrize: 0 }); await until('card', () => card(x.id).includes('t:join'));
  const ask = await act('boss', 'button', `t:cancel:${x.id}`, {}, true); assert.match(JSON.stringify(ask.msg.components), /cancelyes/);
  await act('boss', 'button', `t:cancelyes:${x.id}`, {}, true); await until('cancelled', () => card(x.id).includes('Cancelled')); assert.ok(!card(x.id).includes('t:join'));
  bus.removeAllListeners();
});

test('match pages and threads are deleted after 7 days, results and held matches stay', async () => {
  const DAY = 86_400_000, play = (stake: number, days: number) => {
    const [x, y] = [player(), player()]; M.enqueue(x, 'chess', stake); const m = M.enqueue(y, 'chess', stake)!;
    const t = make({ name: 'thread' }); t.delete = async () => { rooms.delete(t.id); };
    const token = M.login(M.issueKey(m.id, m.p0), 'ip' + x, 'd' + x).token; M.login(M.issueKey(m.id, m.p1), 'ip' + y, 'd' + y);
    M.join(m.id, 0, 'a'.repeat(32)); M.join(m.id, 1, 'b'.repeat(32));
    M.act(m.id, 0, { t: 'move', from: 'e2', to: 'e4' }); M.act(m.id, 1, { t: 'resign' });
    db.prepare(`UPDATE matches SET ended_at = ?, thread_id = ?, status = CASE WHEN ? = 99 THEN 'held' ELSE status END WHERE id = ?`).run(Date.now() - days * DAY, t.id, days, m.id);
    return { id: m.id, t: t.id, token };
  };
  const old = play(0, 7.1), fresh = play(0, 6.9), held = play(0, 99), left = (id: string) => (db.prepare('SELECT COUNT(*) n FROM moves WHERE match_id = ?').get(id) as any).n;
  assert.deepEqual((M.view(fresh.id, 0) as any).chess.plies, [['e2', 'e4', 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR']]);
  assert.ok(M.session(old.token)); assert.equal(M.purgeMatches(), 1); assert.equal(M.purgeMatches(), 0);
  assert.equal(M.session(old.token), undefined); assert.equal(left(old.id), 0); assert.equal(M.getMatch(old.id)!.winner, 0, 'the result stays');
  for (const m of [fresh, held]) { assert.ok(M.session(m.token)); assert.equal(left(m.id), 1); assert.ok(M.getMatch(m.id)!.state); }
  assert.deepEqual(L.audit(), []);
  const real = globalThis.setInterval; (globalThis as any).setInterval = () => ({ unref() {} });
  try { client.emit('clientReady', { user: { tag: 'bot' }, guilds: { fetch: async () => ({ name: 'g', commands: { set: async () => {} } }) } }); await until('thread deleted', () => !rooms.has(old.t)); await sleep(50); } finally { globalThis.setInterval = real; }
  assert.equal(M.getMatch(old.id)!.thread_id, null); assert.ok(rooms.has(fresh.t) && rooms.has(held.t));
});

test('agreeing to the terms sends a safekey by DM, once', async () => {
  const R = await import('../src/recovery.ts'), dms: [string, any][] = []; let open = true;
  client.users.send = async (id: string, m: any) => { if (!open) throw new Error('closed'); json(m); dms.push([id, m]); };
  const a = `7${++n}`, b = `7${++n}`, key = (t: string) => /([A-Z0-9]{4}-){5}[A-Z0-9]{4}/.exec(t)?.[0];
  assert.match(JSON.stringify((await act(a, 'button', 'w:deposit')).msg.embeds), /Terms of service.*safekey by DM/);
  await act(a, 'button', 'accept'); await until('dm', () => dms.length); await sleep(20); assert.equal(dms[0]![0], a);
  const k = key(dms[0]![1].content)!; assert.ok(k && R.hasSafekey(a));
  await act(a, 'button', 'accept'); await sleep(50); assert.equal(dms.length, 1, 'never a second key');
  open = false; await act(b, 'button', 'w:deposit'); const shown = await act(b, 'button', 'accept'); await sleep(50); assert.ok(key(shown.said), 'DMs closed: shown privately'); assert.ok(shown.msg.flags);
  open = true; assert.equal(R.startRecovery(b, k).old_id, a, 'the key from the DM works');
  const c = player(); assert.match((await act(c, 'button', 'keysaved')).said, /Removed/);
});
