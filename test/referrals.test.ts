import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
Object.assign(process.env, { DB_PATH: join(mkdtempSync(join(tmpdir(), 'arena-')), 't.db'), LTC_NETWORK: 'testnet', REFERRAL_DEPOSIT_USD: '0.5', REFERRAL_MATCHES: '3' });
const { db } = await import('../src/db.ts');
const L = await import('../src/ledger.ts'), M = await import('../src/matches.ts'), R = await import('../src/referrals.ts'), A = await import('../src/admin.ts'), V = await import('../src/recovery.ts');

const DAY = 86_400_000;
let n = 0;
/** A Discord ID made that many days ago. */
const idAged = (days: number) => String((BigInt(Math.floor(Date.now() - days * DAY - 1_420_070_400_000)) << 22n) + BigInt(++n));
const player = (days = 900) => { const id = idAged(days); L.ensureUser(id, `n${n}`); db.prepare('UPDATE users SET accepted_at = ? WHERE id = ?').run(Date.now(), id); return id; };
const pay = (id: string, usd = 0.5) => L.transfer('external', id, usd * 1e6, 'deposit', `d${++n}`);
const played = (a: string, b: string, ms = 120_000, stake = 0) => {
  const id = `m${++n}`; db.prepare(`INSERT INTO matches(id, game, stake, fee_bps, p0, p1, status, winner, server_seed, seed_hash, created_at, started_at, ended_at) VALUES (?, 'chess', ?, 0, ?, ?, 'settled', 0, '', '', 1, ?, ?)`).run(id, stake, a, b, Date.now() - ms, Date.now()); return id; };
const seen = (id: string, device: string, ip: string) => db.prepare('INSERT INTO logins VALUES (?, ?, ?, ?, ?)').run('x', id, ip, device, Date.now());
const ready = (by: string, days = 900) => { const u = player(days), r = R.claimReferral(u, R.inviteCode(by)); pay(u); for (let i = 0; i < 3; i++) played(u, player()); R.processReferrals(); return R.getReferral(r.id)!; };
const texts = (r: any) => R.checks(r).map((c) => `${c.level}: ${c.text}`).join('\n');
test.afterEach(() => assert.deepEqual(L.audit(), []));

test('a code works once, only for new players, and not for yourself or in a circle', () => {
  const a = player(), b = player(), code = R.inviteCode(a);
  assert.equal(R.inviteCode(a), code); assert.match(code, /^[2-9A-HJ-NP-Z]{6}$/);
  assert.throws(() => R.claimReferral(a, code), /your own/); assert.throws(() => R.claimReferral(b, 'NOPE22'), /not valid/);
  R.claimReferral(b, ` ${code.toLowerCase()} `);
  assert.throws(() => R.claimReferral(b, R.inviteCode(player())), /already used/); assert.throws(() => R.claimReferral(a, R.inviteCode(b)), /You invited/);
  const old = player(); db.prepare('UPDATE users SET accepted_at = ? WHERE id = ?').run(Date.now() - 8 * DAY, old); assert.throws(() => R.claimReferral(old, code), /new players/);
  const no = player(); db.prepare('UPDATE users SET accepted_at = NULL WHERE id = ?').run(no); assert.throws(() => R.claimReferral(no, code), /terms/);
  db.prepare('UPDATE users SET frozen = 1 WHERE id = ?').run(a); assert.throws(() => R.claimReferral(player(), code), /not valid/);
});

test('staff see it only after a real deposit and real matches with other people', () => {
  const a = player(), u = player(), v = player(), r = R.claimReferral(u, R.inviteCode(a)); R.claimReferral(v, R.inviteCode(a));
  const status = () => { R.processReferrals(); return R.getReferral(r.id)!.status; };
  for (let i = 0; i < 4; i++) { played(u, a); played(v, u); played(u, player(), 5_000); }
  L.adjust(u, 5e6, 'gift'); assert.deepEqual(R.progress(r), { deposited: 0, matches: 0, done: false }, 'inviter, ring, quick matches and staff money do not count');
  played(u, player()); played(player(), u); played(u, player()); assert.equal(status(), 'waiting', 'no deposit yet');
  pay(u, 0.49); assert.equal(status(), 'waiting'); assert.throws(() => R.decideReferral(r.id, 's', true), /not finished/); assert.equal(L.balance(a), 0);
  pay(u, 0.01); assert.equal(status(), 'review'); assert.equal(L.balance(a), 0, 'nothing is paid without staff');
});

test('approve pays exactly once, reject pays nothing, nobody approves their own', () => {
  const a = player(), r = ready(a);
  for (const own of [a, r.user_id]) assert.throws(() => R.decideReferral(r.id, own, true), /your own referral/);
  L.transfer('external', 'house', 100_000, 'fee', 'f1'); // the house pays first, the owner the rest
  R.decideReferral(r.id, 's', true); assert.equal(L.balance(a), 250_000); assert.equal(L.balance('house'), 0);
  for (const yes of [true, false]) assert.throws(() => R.decideReferral(r.id, 's', yes), /already decided/);
  assert.equal(L.balance(a), 250_000);
  const q = ready(a); R.decideReferral(q.id, 's', false); assert.throws(() => R.decideReferral(q.id, 's', true), /already decided/); assert.equal(L.balance(a), 250_000);
  assert.deepEqual(R.inviteStats(a), { total: 2, waiting: 0, review: 0, paid: 1, earned: 250_000 });
  const f = ready(a); db.prepare('UPDATE users SET frozen = 1 WHERE id = ?').run(a); assert.throws(() => R.decideReferral(f.id, 's', true), /frozen/); assert.equal(R.getReferral(f.id)!.status, 'review');
});

test('the invited player gets 5% of the first deposit, once, and only when approved', async () => {
  const { bus } = await import('../src/bus.ts'), said: number[] = []; bus.on('referral:deposit', (x) => said.push(x.amount));
  assert.deepEqual([0.5, 0.1, 10, 12.34].map((x) => R.friendBonus(x * 1e6)), [30_000, 10_000, 500_000, 620_000]);
  const add = (u: string, usd: number) => { pay(u, usd); bus.emit('invoice', { status: 'paid' } as any); }, got = (u: string) => (db.prepare(`SELECT COALESCE(SUM(amount), 0) s FROM transfers WHERE kind = 'deposit_bonus' AND dst = ?`).get(u) as any).s;
  const invite = () => { const u = player(), r = R.claimReferral(u, R.inviteCode(player())); db.prepare(`UPDATE referrals SET status = 'review' WHERE id = ?`).run(r.id); return { u, id: r.id }; };
  const a = invite(); R.decideReferral(a.id, 's', true); assert.equal(got(a.u), 0); L.adjust(a.u, 9e6, 'g' + a.id); R.processReferrals(); assert.equal(got(a.u), 0, 'staff money is no deposit');
  add(a.u, 10); assert.equal(got(a.u), 500_000); add(a.u, 100); R.processReferrals(); assert.equal(got(a.u), 500_000, 'only the first');
  const b = invite(); add(b.u, 20); assert.equal(got(b.u), 0, 'waits for staff'); add(b.u, 500); R.decideReferral(b.id, 's', true); assert.equal(got(b.u), 1e6);
  const c = invite(); add(c.u, 20); R.decideReferral(c.id, 's', false); R.processReferrals(); assert.equal(got(c.u), 0, 'rejected');
  const d = player(); pay(d, 20); db.prepare('UPDATE transfers SET at = at - 1000 WHERE dst = ?').run(d); const e = R.claimReferral(d, R.inviteCode(player())); db.prepare(`UPDATE referrals SET status = 'review' WHERE id = ?`).run(e.id); R.decideReferral(e.id, 's', true); add(d, 50); assert.equal(got(d), 0, 'deposited before the code');
  const f = invite(); R.decideReferral(f.id, 's', true); db.prepare('UPDATE users SET frozen = 1 WHERE id = ?').run(f.u); add(f.u, 10); assert.equal(got(f.u), 0); db.prepare('UPDATE users SET frozen = 0 WHERE id = ?').run(f.u); R.processReferrals(); assert.equal(got(f.u), 500_000, 'after unfreezing');
  const plain = player(); add(plain, 10); assert.equal(got(plain), 0, 'not invited'); assert.deepEqual(said, [500_000, 1e6, 500_000]);
  const { withdrawalNotes } = await import('../src/fraud.ts'); assert.match(withdrawalNotes(a.u).join(), /\$0\.50 in referral and first deposit bonuses/);
});

test('the checks find second accounts and do not accuse real friends', () => {
  const a = player(); seen(a, 'pc', 'home');
  const real = ready(a); seen(real.user_id, 'phone', 'far'); assert.equal(R.verdict(R.checks(real)).level, 'good', texts(real));
  const alt = ready(a); seen(alt.user_id, 'pc', 'home'); assert.match(texts(alt), /bad: Same browser as the inviter/); assert.equal(R.verdict(R.checks(alt)).level, 'bad');
  const family = ready(a); seen(family.user_id, 'tablet', 'home'); assert.match(texts(family), /warn: Same internet address/); assert.equal(R.verdict(R.checks(family)).level, 'warn');
  const twin = ready(a, 3); seen(twin.user_id, 'phone', 'else'); assert.match(texts(twin), new RegExp(`Same browser as <@${real.user_id}>`)); assert.match(texts(twin), /bad: Discord account is only 3 days/);
  for (const id of [a, alt.user_id]) db.prepare(`INSERT INTO withdrawals(user_id, address, amount, status, at) VALUES (?, 'same', 1, 'rejected', 1)`).run(id); assert.match(texts(alt), /same Litecoin address as the inviter/);
  assert.match(texts(ready(a)), /browser and internet address are unknown[^]*brought 5 players/);
  played(real.user_id, a, 90_000, 1e6); assert.match(texts(real), /1 staked match against the inviter/);
});

test('recovery, removing a player and clearing the database', () => {
  const old = player(), fresh = player(), r = ready(old), code = R.inviteCode(old);
  V.startRecovery(fresh, V.createSafekey(old)); assert.throws(() => R.decideReferral(r.id, 's', true), /being recovered/);
  V.processRecoveries(Date.now() + 2 * DAY); assert.throws(() => R.claimReferral(fresh, R.inviteCode(player())), /earlier player/);
  R.decideReferral(r.id, 's', true); assert.equal(L.balance(fresh), 250_000, 'the bonus follows the owner');
  assert.equal(R.claimReferral(player(), code).referrer_id, fresh, 'and so does the code');
  const x = ready(player()), y = ready(player()); A.removeUser(x.user_id); A.removeUser(y.referrer_id);
  for (const q of [x, y]) { assert.equal(R.getReferral(q.id)!.status, 'rejected'); assert.throws(() => R.decideReferral(q.id, 's', true), /already decided/); }
  const d = A.dashboard(1, ''); assert.ok(d.referrals.length && !JSON.stringify(d.referrals).includes('<@')); assert.ok(A.playerDetail(fresh).invited.length);
  A.clearDatabase('s'); assert.equal((db.prepare('SELECT COUNT(*) n FROM referrals').get() as any).n, 0);
  assert.ok(ready(player()).id > y.id, 'an old staff card can never decide a new referral');
});
