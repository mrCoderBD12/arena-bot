import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { bech32 } from '@scure/base';
const wallet = (n: number) => bech32.encode('tltc', [0, ...bech32.toWords(new Uint8Array(20).fill(n))]);
Object.assign(process.env, { DB_PATH: ':memory:', LTC_NETWORK: 'testnet', LTC_ADDRESS: wallet(1), DISCORD_TOKEN: 'x', GUILD_ID: 'g' });
const { db, setSetting } = await import('../src/db.ts');
const L = await import('../src/ledger.ts');
const I = await import('../src/invoices.ts');
const W = await import('../src/withdrawals.ts');
const { config } = await import('../src/config.ts');
const { agree, fixPrice } = await import('../src/ltc/price.ts');
const { addressScript } = await import('../src/ltc/address.ts');

/* A small blockchain behind fetch. */
const PRICE = 80_000_000, chain = new Map<string, any>();
let tip = 1000, down = false, n = 0;
globalThis.fetch = (async (url: string) => {
  if (down) throw new Error('offline');
  const path = String(url).replace(config.explorerUrl, '');
  const reply = (body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body));
  if (path === '/block-height/0') return reply('4966625a4b2851d9fdee139e56211a0d88575f59ed816ff5e6a63deb4e3e29a0');
  if (path === '/blocks/tip/height') return reply(String(tip));
  if (path.startsWith('/address/')) {
    const [, , address, , , after] = path.split('/'), script = addressScript(address!, 'testnet');
    const txs = [...chain.values()].reverse().filter((t) => t.vout.some((o: any) => o.scriptpubkey === script));
    if (path.endsWith('/mempool')) return reply(txs.filter((t) => !t.status.confirmed));
    const mined = txs.filter((t) => t.status.confirmed), from = after ? mined.findIndex((t) => t.txid === after) + 1 : 0;
    return reply([...(after ? [] : txs.filter((t) => !t.status.confirmed)), ...mined.slice(from, from + 25)]);
  }
  const tx = chain.get(path.slice(4));
  return tx ? reply(tx) : new Response('Transaction not found', { status: 404 });
}) as typeof fetch;
const pay = (outs: [string, number][], conf = 0, at = Date.now()) => {
  const txid = (++n).toString(16).padStart(64, '0');
  chain.set(txid, { txid, vin: [{}], vout: outs.map(([a, value]) => ({ scriptpubkey: addressScript(a, 'testnet'), value })), status: conf ? { confirmed: true, block_height: tip - conf + 1, block_time: Math.floor(at / 1000) } : { confirmed: false } });
  return txid;
};
/** Paid now, with ten new blocks on top. */
const mine = (outs: [string, number][]) => { tip += 10; return pay(outs, 10); };
const US = config.ltcAddress;
const player = () => { const id = `u${++n}`; L.ensureUser(id, id); db.prepare('UPDATE users SET accepted_at = 1').run(); return id; };
const invoice = (u = player(), usd = 10_000_000) => I.createInvoice(u, usd, PRICE);
fixPrice(80);

test('a matching payment is credited once, in dollars, after it confirms', async () => {
  const v = invoice(), txid = pay([[wallet(9), 5], [US, v.ltc]]);
  assert.ok(v.ltc > 12_500_000 && v.ltc < 12_510_000);
  assert.equal((await I.submitPayment(v.id, v.user_id, ` https://litecoinspace.org/tx/${txid.toUpperCase()} `)).status, 'checking');
  await I.processInvoices(); assert.equal(L.balance(v.user_id), 0);
  chain.get(txid).status = { confirmed: true, block_height: tip, block_time: Date.now() / 1000 };
  tip += 4; await I.processInvoices(); assert.equal(L.balance(v.user_id), 0, '5 confirmations');
  tip += 1; await I.processInvoices(); assert.equal(L.balance(v.user_id), 10_000_000);
  await I.processInvoices(); assert.equal(L.balance(v.user_id), 10_000_000);
  await assert.rejects(I.submitPayment(v.id, v.user_id, txid), /already submitted/);
  const again = invoice(v.user_id);
  await assert.rejects(I.submitPayment(again.id, v.user_id, txid), /already used/);
  assert.deepEqual(L.audit(), []);
});

test('nobody can claim the payment of another player', async () => {
  const victim = invoice(), thief = invoice(), txid = pay([[US, victim.ltc]], 10);
  assert.notEqual(victim.ltc, thief.ltc);
  await assert.rejects(I.submitPayment(thief.id, thief.user_id, txid), /belongs to another/);
  await assert.rejects(I.submitPayment(victim.id, thief.user_id, txid), /not your deposit/);
  assert.equal((await I.submitPayment(victim.id, victim.user_id, txid)).status, 'paid');
  await assert.rejects(I.submitPayment(thief.id, thief.user_id, txid), /already used/);
});

test('fake, unrelated and old payments are refused, and the invoice stays open', async () => {
  const v = invoice(), sub = (t: string) => I.submitPayment(v.id, v.user_id, t);
  await assert.rejects(sub('hello'), /not a transaction ID/);
  await assert.rejects(sub('f'.repeat(65)), /not a transaction ID/);
  await assert.rejects(sub('f'.repeat(64)), /not found/);
  await assert.rejects(sub(pay([[wallet(9), v.ltc]], 10)), /does not pay our address/);
  await assert.rejects(sub(pay([[US, v.ltc]], 100, Date.now() - 5 * 3_600_000)), /older than your invoice/);
  down = true; await assert.rejects(sub('f'.repeat(64)), /payment is safe/); down = false;
  assert.equal(I.getInvoice(v.id)!.status, 'open');
});

test('one transaction from an exchange can pay two players', async () => {
  const a = invoice(), b = invoice(), txid = pay([[US, a.ltc], [US, b.ltc]], 10);
  assert.equal((await I.submitPayment(b.id, b.user_id, txid)).status, 'paid');
  assert.equal((await I.submitPayment(a.id, a.user_id, txid)).status, 'paid');
});

test('a wrong amount waits for staff, and only one claim can be credited', async () => {
  const a = invoice(), b = invoice(), txid = pay([[US, 6_250_000]], 10);
  const r = await I.submitPayment(a.id, a.user_id, txid);
  assert.equal(r.status, 'review'); assert.equal(r.credit, 5_000_000, 'the value that arrived');
  assert.equal((await I.submitPayment(b.id, b.user_id, txid)).status, 'review');
  assert.deepEqual(I.rivals(I.getInvoice(b.id)!), [a.user_id]);
  I.approveInvoice(a.id, 'staff', r.credit!); assert.throws(() => I.approveInvoice(b.id, 'staff', 1_000_000), /already used/);
  I.rejectInvoice(b.id, 'staff'); await I.processInvoices();
  assert.equal(L.balance(a.user_id), 5_000_000); assert.equal(L.balance(b.user_id), 0);
  assert.throws(() => I.approveInvoice(a.id, 'staff', 1_000_000), /already decided/);
});

test('staff can approve or reject by hand at any step, once', async () => {
  const a = invoice(), txid = pay([[US, a.ltc]]);
  I.approveInvoice(a.id, 'staff', 12_000_000); assert.equal(L.balance(a.user_id), 12_000_000);
  assert.throws(() => I.approveInvoice(a.id, 'staff', 12_000_000), /already decided/); assert.throws(() => I.rejectInvoice(a.id, 'staff'), /already decided/);
  await assert.rejects(I.submitPayment(a.id, a.user_id, txid), /already submitted/, 'the player cannot be paid twice');
  const thief = invoice(); await assert.rejects(I.submitPayment(thief.id, thief.user_id, txid), /belongs to another/);

  const b = invoice(), t2 = pay([[US, b.ltc]]); // approved while it confirms
  assert.equal((await I.submitPayment(b.id, b.user_id, t2)).status, 'checking'); I.approveInvoice(b.id, 'staff', b.usd);
  chain.get(t2).status = { confirmed: true, block_height: tip - 20, block_time: Date.now() / 1000 }; await I.processInvoices();
  assert.equal(L.balance(b.user_id), 10_000_000, 'not credited again when it confirms');

  const t3 = pay([[US, 7_000_000]], 10), c = invoice(); I.approveInvoice(c.id, 'staff', 5_000_000, t3);
  const e = invoice(); await assert.rejects(I.submitPayment(e.id, e.user_id, t3), /already used/); assert.throws(() => I.approveInvoice(e.id, 'staff', 1_000_000, t3), /already used/);
  I.rejectInvoice(e.id, 'staff'); I.approveInvoice(e.id, 'staff', 1_000_000); assert.equal(L.balance(e.user_id), 1_000_000, 'a wrong rejection can be fixed');
  assert.deepEqual(L.audit(), []);
});

test('expiry: paid in time still counts, late uses the new price', async () => {
  const intime = invoice(), late = invoice(), t1 = pay([[US, intime.ltc]], 10), t2 = pay([[US, late.ltc]], 10);
  chain.get(t1).status.block_time = Math.floor((Date.now() - 1_800_000) / 1000);
  db.prepare('UPDATE invoices SET created_at = created_at - 3600000, expires_at = ? WHERE id IN (?, ?)').run(Date.now() - 600_000, intime.id, late.id);
  await I.processInvoices(); assert.equal(I.getInvoice(late.id)!.status, 'expired');
  fixPrice(40);
  assert.equal((await I.submitPayment(intime.id, intime.user_id, t1)).status, 'paid'); assert.equal(L.balance(intime.user_id), 10_000_000);
  const r = await I.submitPayment(late.id, late.user_id, t2);
  assert.equal(r.status, 'review'); assert.equal(r.reason, 'late'); assert.equal(r.credit, 5_000_000);
  fixPrice(80);
});

test('a payment that disappears is not credited', async () => {
  const v = invoice(), txid = pay([[US, v.ltc]]);
  await I.submitPayment(v.id, v.user_id, txid); chain.delete(txid);
  await I.processInvoices(); down = true; await assert.rejects(I.processInvoices(Date.now() + 9e6)); down = false;
  assert.equal(I.getInvoice(v.id)!.status, 'checking', 'an outage is not a missing payment');
  await I.processInvoices(Date.now() + 9e6); assert.equal(I.getInvoice(v.id)!.status, 'rejected'); assert.equal(L.balance(v.user_id), 0);
});

test('payments are found without a transaction ID, once, and only if newer than the invoice', async () => {
  db.prepare(`UPDATE invoices SET status = 'rejected' WHERE status IN ('open','expired','cancelled')`).run();
  const make = (u = player()) => I.createInvoice(u, 10_000_000, PRICE, tip);
  const v = make(), old = make(), other = make();
  const before = pay([[US, old.ltc]], 1); // mined in the block that was newest when the invoice was made
  pay([[US, other.ltc + 1]], 0); // wrong amount
  const good = pay([[wallet(9), v.ltc], [US, v.ltc]]);
  for (let i = 0; i < 60; i++) { pay([[US, 1000 + i]], 1); chain.get([...chain.keys()].at(-1)!).status.block_height = tip + 1; } // more than two pages of newer payments
  await I.scanAddress();
  assert.equal(I.getInvoice(v.id)!.status, 'checking'); assert.equal(I.getInvoice(v.id)!.vout, 1);
  assert.equal(I.getInvoice(old.id)!.status, 'open', 'older payment ignored'); assert.equal(I.getInvoice(other.id)!.status, 'open');
  await assert.rejects(I.submitPayment(old.id, old.user_id, before), /older than your invoice/);
  chain.get(good).status = { confirmed: true, block_height: tip + 1, block_time: 1 }; tip += 6;
  await I.scanAddress(); await I.processInvoices(); await I.scanAddress(); await I.processInvoices();
  assert.equal(L.balance(v.user_id), 10_000_000);
  const deep = make(); pay([[US, deep.ltc]], 1); chain.get([...chain.keys()].at(-1)!).status.block_height = tip + 1;
  for (let i = 0; i < 60; i++) { pay([[US, 5000 + i]], 1); chain.get([...chain.keys()].at(-1)!).status.block_height = tip + 1; }
  tip += 8; await I.scanAddress(); assert.equal(I.getInvoice(deep.id)!.status, 'paid', 'found on a later page');

  const gone = make(); I.cancelInvoice(gone.id, gone.user_id); pay([[US, gone.ltc]]); await I.scanAddress();
  const g = I.getInvoice(gone.id)!; assert.equal(g.status, 'review'); assert.equal(g.reason, 'cancelled'); assert.equal(L.balance(gone.user_id), 0);
  down = true; const e = make(); await assert.rejects(I.scanAddress()); down = false; assert.equal(I.getInvoice(e.id)!.status, 'open');
  assert.deepEqual(L.audit(), []);
});

test('paying less or more adds exactly what was paid, but only when it is clear who paid', async () => {
  const { getPending } = await import('../src/ltc/explorer.ts');
  const clear = () => db.prepare(`UPDATE invoices SET status = 'rejected' WHERE status IN ('open','expired','cancelled','review')`).run();
  const make = async (usd = 10_000_000) => I.createInvoice(player(), usd, PRICE, tip, await getPending(US)), at = (id: number) => I.getInvoice(id)!;
  const confirm = async (t: string) => { chain.get(t).status = { confirmed: true, block_height: tip + 1, block_time: Date.now() / 1000 }; tip += 6; await I.scanAddress(); await I.processInvoices(); };
  clear(); const a = await make(), t = pay([[US, 7_500_000]]); await I.scanAddress();
  assert.equal(at(a.id).status, 'checking'); assert.equal(at(a.id).reason, 'partial'); assert.equal(L.balance(a.user_id), 0, 'waits for confirmations');
  await confirm(t); await confirm(t); assert.equal(L.balance(a.user_id), 6_000_000, 'the paid value, once');
  clear(); const early = pay([[US, 6_050_000]]), after = await make(); await confirm(early); assert.equal(at(after.id).status, 'open', 'already on its way before the deposit');
  await assert.rejects(I.submitPayment(after.id, after.user_id, early), /older than/);
  // $0.49 is ignored, also when pasted. $0.50 counts.
  clear(); const b = await make(), low = pay([[US, 612_500]]); await confirm(low); assert.equal(at(b.id).status, 'open');
  await assert.rejects(I.submitPayment(b.id, b.user_id, low), /worth \$0\.49.*under \$0\.50 are not added/);
  await confirm(pay([[US, 625_000]])); assert.equal(L.balance(b.user_id), 500_000);
  // Two players could have sent it: nothing by itself, and a pasted ID goes to staff.
  clear(); const v = await make(), thief = await make(1_000_000_000), t2 = pay([[US, 6_000_000]]); await confirm(t2);
  assert.equal(at(v.id).status, 'open'); assert.equal(at(thief.id).status, 'open');
  assert.equal((await I.submitPayment(thief.id, thief.user_id, t2)).status, 'review'); assert.equal((await I.submitPayment(v.id, v.user_id, t2)).status, 'review');
  // The other player's deposit just ended, but the payment can still be theirs.
  clear(); const left = await make(); I.cancelInvoice(left.id, left.user_id); const c = await make(), t3 = pay([[US, 6_100_000]]); await confirm(t3); assert.equal(at(c.id).status, 'open');
  // Far over the cap, older than the deposit, or change from our own wallet: never by itself.
  clear(); const old = pay([[US, 6_200_000]], 1), big = await make(1_000_000_000); await I.scanAddress(); assert.equal(at(big.id).status, 'open', 'older');
  await assert.rejects(I.submitPayment(big.id, big.user_id, old), /older than/);
  const change = pay([[US, 6_300_000]]); chain.get(change).vin = [{ prevout: { scriptpubkey: addressScript(US, 'testnet') } }];
  const over = pay([[US, 70_000_000]]); await confirm(change); await confirm(over); assert.equal(at(big.id).status, 'open');
  assert.equal((await I.submitPayment(big.id, big.user_id, over)).status, 'review');
  clear(); const more = await make(), t4 = pay([[US, 20_000_000]]); await confirm(t4); assert.equal(at(more.id).reason, 'partial'); assert.equal(L.balance(more.user_id), 16_000_000, 'overpaid: all of it');
  clear(); const near = await make(100_000_000); await confirm(pay([[US, 135_000_000]])); assert.equal(L.balance(near.user_id), 108_000_000, 'large, but close to what was asked');
  clear(); const wide = await make(100_000_000); await confirm(pay([[US, 150_000_000]])); assert.equal(at(wide.id).status, 'open', 'large and far off');
  clear(); const both = await make();
  // An exact payment wins over a smaller one that arrives at the same time.
  const small = pay([[US, 6_400_000]]), exact = pay([[US, both.ltc]]); await confirm(exact); assert.equal(L.balance(both.user_id), 10_000_000); assert.ok(small);
  const ui = await import('../src/discord/ui.ts');
  assert.match(JSON.stringify(ui.invoiceCard(at(a.id)).embeds), /\$6\.00 was added.*instead of/); ui.reviewCard(at(a.id)).embeds[0]!.toJSON(); assert.match(JSON.stringify(ui.invoiceCard(await make()).embeds), /Under \$0\.50/);
  clear(); assert.deepEqual(L.audit(), []);
});

test('a deposit still confirming follows a recovered account', async () => {
  const v = invoice(), fresh = player(), txid = pay([[US, v.ltc]]);
  await I.submitPayment(v.id, v.user_id, txid);
  db.prepare('UPDATE users SET moved_to = ?, frozen = 1 WHERE id = ?').run(fresh, v.user_id);
  chain.get(txid).status = { confirmed: true, block_height: tip - 9, block_time: Date.now() / 1000 };
  await I.processInvoices(); assert.equal(L.balance(fresh), 10_000_000); assert.equal(L.balance(v.user_id), 0);
});

test('limits, and a price is only trusted when sources agree', () => {
  const u = player(); invoice(u); assert.throws(() => invoice(u), /one deposit at a time/);
  assert.throws(() => invoice(player(), 490_000), /minimum deposit is \$0\.50/); invoice(player(), 500_000);
  assert.throws(() => W.requestWithdrawal(player(), wallet(7), 1_990_000, PRICE), /minimum withdrawal is \$2\.00/);
  assert.throws(() => W.requestWithdrawal(u, US, 5_000_000, PRICE), /deposit address/);
  assert.equal(agree([80, 81], 2), 80); assert.equal(agree([80, 90], 2), null); assert.equal(agree([80], 2), null);
  assert.equal(agree([80, 9000, 81], 2), 81); assert.equal(agree([NaN, 0, 80], 1), 80);
});

test('Discord: deposit and withdraw open private channels and follow the payment', async () => {
  const { Client, PermissionFlagsBits: P } = await import('discord.js');
  Client.prototype.login = async function () { return 'x'; };
  const { startBot } = await import('../src/discord/bot.ts');
  const client = await startBot() as any;
  const rooms = new Map<string, any>();
  const make = (o: any) => {
    const room: any = { ...o, id: `c${++n}`, parentId: o.parent, sent: [] as any[], edits: [] as any[], delete: async () => rooms.delete(room.id) };
    room.send = async (m: any) => { m.embeds?.forEach((e: any) => e.toJSON()); m.components?.forEach((c: any) => c.toJSON()); room.sent.push(m); return { id: `m${++n}`, pin: async () => {}, edit: async (x: any) => room.edits.push(x) }; };
    room.gone = [] as string[];
    room.messages = { delete: async (id: string) => { room.gone.push(id); }, edit: async (_id: string, m: any) => { m.embeds.forEach((e: any) => e.toJSON()); m.components.forEach((c: any) => c.toJSON()); room.edits.push(m); } };
    rooms.set(room.id, room); return room;
  };
  client.channels = { fetch: async (id: string) => rooms.get(id) ?? null };
  const dms: any[] = []; client.users = { send: async (_: string, m: any) => { if (m.components) dms.push(m); } };
  const guild = { id: 'g', members: { me: { id: 'bot' } }, channels: { create: async (o: any) => make(o), cache: { filter: (f: any) => ({ size: [...rooms.values()].filter(f).length }) } } };
  client.guilds = { fetch: async () => guild }; client.user = { id: 'bot' };
  setSetting('staffRole', 'staff'); const cards = () => rooms.get((db.prepare(`SELECT value v FROM settings WHERE key = 'ch:deposit-cards'`).get() as any)?.v); const desk = make({ name: 'withdrawals' }); setSetting('ch:withdrawals', desk.id);
  const press = async (user: string, kind: 'button' | 'modal', customId: string, fields: Record<string, string> = {}, channelId = '', staff = false) => {
    const out: any = { replies: [] as string[] }, say = async (m: any) => { out.replies.push(typeof m === 'string' ? m : m.content); out.done = true; };
    const i: any = Object.assign(new EventEmitter(), { customId, guildId: 'g', guild, channelId, channel: rooms.get(channelId), user: { id: user, displayName: user, username: user },
      memberPermissions: { has: () => staff }, member: { roles: { cache: { has: () => false } } }, fields: { getTextInputValue: (k: string) => fields[k] }, deferred: false, replied: false,
      isRepliable: () => true, isChatInputCommand: () => false, isButton: () => kind === 'button', isStringSelectMenu: () => false, isModalSubmit: () => kind === 'modal', isFromMessage: () => true,
      reply: say, followUp: say, editReply: say, update: say, showModal: async (m: any) => { out.modal = m.toJSON(); out.done = true; }, deferUpdate: async () => { out.done = true; }, deferReply: async () => { i.deferred = true; } });
    client.emit('interactionCreate', i); for (let k = 0; k < 300 && !out.done; k++) await new Promise((r) => setTimeout(r, 10)); // the answer comes last
    await new Promise((r) => setTimeout(r, 40));
    return out;
  };
  const u = player();
  assert.equal((await press(u, 'button', 'w:deposit')).modal.custom_id, 'deposit');
  const opened = await press(u, 'modal', 'deposit', { amount: '$10' });
  const v = db.prepare('SELECT * FROM invoices WHERE user_id = ?').get(u) as any, room = rooms.get(v.channel);
  assert.match(opened.replies[0], new RegExp(`<#${v.channel}>`));
  assert.equal(rooms.get(room.parentId).name, '📥 Deposits');
  assert.ok(!/approve|reject/.test(JSON.stringify(room.sent[0].components)), 'the player does not see staff buttons');
  assert.equal(cards().name, '📥・deposit-requests'); assert.ok(cards().permissionOverwrites[0].deny.includes(P.ViewChannel)); assert.equal(desk.sent.length, 0, 'not in withdrawals');
  assert.match(JSON.stringify(cards().sent.at(-1).components), new RegExp(`inv:approve:${v.id}.*inv:reject:${v.id}`));
  const rule = (id: string) => room.permissionOverwrites.find((o: any) => o.id === id);
  assert.ok(rule('g').deny.includes(P.ViewChannel) && rule(u).allow.includes(P.ViewChannel) && rule('staff').allow.includes(P.ViewChannel)); assert.equal(room.permissionOverwrites.length, 4);
  assert.ok(JSON.stringify(room.sent[0].embeds[0].toJSON()).includes(US));
  assert.match((await press(u, 'button', `inv:amount:${v.id}`)).replies[0], /^0\.\d{8}$/);
  assert.match((await press('stranger', 'button', `inv:submit:${v.id}`)).replies[0], /Only the player/);
  assert.equal((await press(u, 'button', `inv:submit:${v.id}`)).modal.custom_id, `txid:${v.id}`);
  assert.match((await press(u, 'button', `inv:close:${v.id}`, {}, room.id)).replies[0], /cannot be closed/);
  const done = await press(u, 'modal', `txid:${v.id}`, { txid: mine([[US, v.ltc]]) });
  assert.match(done.replies[0], /\$10\.00 was added/);
  assert.match(room.sent.at(-1), /added to your account.*\$10\.00/); assert.match(room.edits.at(-1).embeds[0].data.description, /\$10\.00 was added/);
  await press(u, 'button', `inv:close:${v.id}`, {}, room.id); assert.ok(!rooms.has(room.id));

  await press(u, 'modal', 'withdraw', { amount: '5', address: wallet(7) });
  const w = db.prepare('SELECT * FROM withdrawals WHERE user_id = ?').get(u) as any, out = rooms.get(w.channel);
  assert.ok(!/approve|reject/.test(JSON.stringify(out.sent[0].components)));
  assert.equal(rooms.get(out.parentId).name, '📤 Withdrawals'); assert.equal(w.ltc, 6_250_000);
  assert.match(desk.sent.at(-1).embeds[0].data.description, /\$5\.00.*0\.06250000 LTC/s);
  assert.match((await press(u, 'button', `wd:approve:${w.id}`)).replies[0], /Only staff/);
  assert.equal((await press('boss', 'button', `wd:approve:${w.id}`, {}, desk.id, true)).modal.custom_id, `wdok:${w.id}`);
  await press('boss', 'modal', `wdok:${w.id}`, { txid: '' }, '', true);
  assert.match(desk.edits.at(-1).content, /Approved by/);
  assert.match(out.sent.at(-1), /was sent/); assert.equal(L.balance(u), 5_000_000);

  // One ticket of each kind: a second is refused, and a new one replaces the finished channel.
  await press(u, 'modal', 'withdraw', { amount: '5', address: wallet(7) }); assert.ok(!rooms.has(out.id));
  const w2 = db.prepare(`SELECT * FROM withdrawals WHERE user_id = ? AND status = 'requested'`).get(u) as any; assert.equal(L.balance(u), 0);
  assert.match((await press(u, 'modal', 'withdraw', { amount: '5', address: wallet(7) })).replies[0], new RegExp(`one withdrawal at a time.*<#${w2.channel}>`));
  W.closeWithdrawal(w2.id, 'boss', false); assert.equal(L.balance(u), 5_000_000);
  // This player accepted the terms before safekeys were sent, so the first deposit brought one.
  assert.equal(dms.length, 1); assert.match(dms[0].content, /Digi Arena safekey/);
  // Found by itself: the player only pays.
  await press(u, 'modal', 'deposit', { amount: '3' });
  const auto = db.prepare(`SELECT * FROM invoices WHERE user_id = ? AND status = 'open'`).get(u) as any; assert.equal(auto.start_height, tip);
  const t = pay([[US, auto.ltc]]); await I.scanAddress(); await new Promise((r) => setTimeout(r, 40));
  assert.match(rooms.get(auto.channel).sent.at(-1), /Payment found/);
  assert.match((await press(u, 'modal', 'deposit', { amount: '3' })).replies[0], /one deposit at a time.*Wait until/);
  chain.get(t).status = { confirmed: true, block_height: tip + 1, block_time: 1 }; tip += 6; await I.processInvoices(); await new Promise((r) => setTimeout(r, 40));
  assert.match(rooms.get(auto.channel).sent.at(-1), /\$3\.00\*\* was added/); L.adjust(u, -3_000_000, 'test');

  // A wrong amount goes to staff, who can credit it from Discord.
  await press(u, 'modal', 'deposit', { amount: '10' });
  const x = db.prepare(`SELECT * FROM invoices WHERE user_id = ? AND status = 'open'`).get(u) as any;
  await press(u, 'modal', `txid:${x.id}`, { txid: mine([[US, 2_500_000]]) });
  assert.match(cards().sent.at(-1).embeds[0].data.title, /Needs a decision/);
  for (const b of ['approve', 'reject']) assert.match((await press(u, 'button', `inv:${b}:${x.id}`)).replies[0], /Only staff/);
  assert.match((await press(u, 'modal', `invok:${x.id}`, { amount: '999', txid: '' })).replies[0], /Only staff/);
  assert.equal(cards().gone.length, 1, 'the quiet card is replaced by one that notifies');
  const m = (await press('boss', 'button', `inv:approve:${x.id}`, {}, '', true)).modal; assert.equal(m.components[0].components[0].value, '2.00');
  await press('boss', 'modal', `invok:${x.id}`, { amount: '2', txid: '' }, '', true); assert.equal(L.balance(u), 7_000_000);
  assert.match(cards().edits.at(-1).embeds[0].data.title, /Approved/);
  // Staff reject one the player asked for help with.
  await press(u, 'modal', 'deposit', { amount: '10' });
  const y = db.prepare(`SELECT * FROM invoices WHERE user_id = ? AND status = 'open'`).get(u) as any;
  await press(u, 'button', `inv:help:${y.id}`); assert.match(cards().sent.at(-1).content, /asked for help/);
  await press('boss', 'button', `inv:reject:${y.id}`, {}, '', true); assert.match(rooms.get(y.channel).edits.at(-1).embeds[0].data.description, /did not accept/);
  assert.equal(L.balance(u), 7_000_000); assert.deepEqual(L.audit(), []);
});
