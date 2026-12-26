import assert from 'node:assert/strict';
import test from 'node:test';
Object.assign(process.env, { DB_PATH: ':memory:', LTC_NETWORK: 'testnet' });
const L = await import('../src/ledger.ts');
const T = await import('../src/tournaments.ts');
const R = await import('../src/recovery.ts');
const { clearBlockers } = await import('../src/admin.ts');
const H = 3_600_000, USD = 1_000_000;
let n = 0;
const player = (usd = 10) => { const id = `t${++n}`; L.ensureUser(id, id); if (usd) L.transfer('external', id, usd * USD, 'deposit', id); return id; };
const make = (o: object = {}) => T.createTournament({ title: 'Cup', map: 'Erangel', mode: 'solo', startsIn: 2 * H, fee: 1 * USD, slots: 5, min: 2, prizes: [2 * USD, 1 * USD], killPrize: 100_000, ...o } as any);
const join = (id: number, u = player()) => { T.joinTournament(id, u, 'N-' + u, 'pubg' + u); return u; };
const ok = () => assert.deepEqual(L.audit(), []);

test('fees are held, prizes and kills are paid once, the rest is the house share', () => {
  const t = make(), [a, b, c] = [join(t.id), join(t.id), join(t.id)] as [string, string, string];
  assert.equal(L.balance(a), 9 * USD); assert.equal(L.balance('escrow'), 3 * USD); ok();
  assert.throws(() => T.enterResults(t.id, '1'), /Send the room/);
  T.sendRoom(t.id, '12345', 'pw');
  assert.throws(() => T.payTournament(t.id, 0), /no results/);
  T.enterResults(t.id, '2 3\n1'); const r = T.enterResults(t.id, '#3 5\n1, 2\n'); // corrected before approval
  assert.throws(() => T.payTournament(t.id, r.rev - 1), /were changed/);
  T.payTournament(t.id, r.rev); assert.throws(() => T.payTournament(t.id, r.rev), /no results/);
  assert.equal(L.balance(c), 9 * USD + 2_500_000); assert.equal(L.balance(a), 9 * USD + 1_200_000); assert.equal(L.balance(b), 9 * USD);
  assert.equal(L.balance('escrow'), 0); assert.equal(L.balance('house'), 0, '3.00 in, 3.70 out: the owner covered 0.70'); ok();
  assert.throws(() => T.cancelTournament(t.id, 'x'), /already over/);
  assert.deepEqual(T.pubgTop().map((x) => [x.user_id, x.wins, x.kills]), [[c, 1, 5], [a, 0, 2]]);
});

test('joining: money, limits, one PUBG ID each, leaving frees the slot', () => {
  const t = make({ slots: 3 }), poor = player(0), a = join(t.id), b = join(t.id);
  assert.throws(() => join(t.id, poor), /Not enough balance/); assert.throws(() => join(t.id, a), /already joined/);
  assert.throws(() => T.joinTournament(t.id, player(), 'x', ('pubg' + a).toUpperCase()), /PUBG ID already/);
  assert.throws(() => T.joinTournament(t.id, player(), 'x', '<@1>'), /PUBG ID as/);
  T.leaveTournament(t.id, a); assert.equal(L.balance(a), 10 * USD); assert.throws(() => T.leaveTournament(t.id, a), /not joined/);
  join(t.id, a); assert.equal(T.entryOf(t.id, a)!.slot, 1, 'the free slot is reused'); join(t.id);
  assert.throws(() => join(t.id), /full/);
  assert.throws(() => T.joinTournament(t.id, player(), 'x', 'late1', '', t.closes_at), /closed/); assert.throws(() => T.leaveTournament(t.id, b, t.closes_at), /too late/);
  assert.ok(clearBlockers().some((x) => /unfinished tournaments/.test(x)));
  T.cancelTournament(t.id, 'x'); assert.equal(L.balance(b), 10 * USD); ok();
});

test('time: too few players or no room means everyone is refunded', () => {
  const few = make(), a = join(few.id), noroom = make(), b = join(noroom.id), c = join(noroom.id), fine = make(); join(fine.id); join(fine.id);
  T.sendRoom(fine.id, '1', '');
  T.processTournaments(few.closes_at + 60_000);
  assert.equal(T.getTournament(few.id)!.status, 'cancelled'); assert.equal(L.balance(a), 10 * USD); assert.equal(T.getTournament(noroom.id)!.status, 'closed');
  T.processTournaments(few.starts_at + H + 60_000);
  assert.equal(T.getTournament(noroom.id)!.reason, 'the room was not opened in time'); assert.equal(L.balance(b) + L.balance(c), 20 * USD);
  assert.equal(T.getTournament(fine.id)!.status, 'closed'); ok();
});

test('free entry with a sponsored prize, bad input, and account recovery waits', () => {
  const t = make({ fee: 0, prizes: [5 * USD], killPrize: 0 }), a = join(t.id, player(0)); join(t.id, player(0));
  const key = R.createSafekey(a), fresh = player(0); R.startRecovery(fresh, key); R.processRecoveries(Date.now() + 100 * H);
  assert.equal(L.getUser(a)!.moved_to, null, 'waits for the tournament');
  T.sendRoom(t.id, '1', '');
  for (const [text, why] of [['', /at least the winner/], ['9 1', /Nobody has slot 9/], ['1 1\n1 2', /twice/], ['winner', /not clear/], ['1 -5', /not clear/], ['1 100', /not clear/]] as const) assert.throws(() => T.enterResults(t.id, text), why);
  T.payTournament(t.id, T.enterResults(t.id, '1').rev); assert.equal(L.balance(a), 5 * USD); ok();
  R.processRecoveries(Date.now() + 100 * H); assert.equal(L.balance(fresh), 5 * USD);
  for (const [o, why] of [[{ startsIn: 60_000 }, /between/], [{ slots: 101 }, /2 to 100/], [{ mode: 'squad', slots: 26 }, /2 to 25/], [{ min: 1 }, /minimum/], [{ prizes: [1, 1, 1] }, /more prizes/], [{ prizes: [], killPrize: 0 }, /at least one prize/]] as const) assert.throws(() => make(o), why);
  assert.equal(T.parseDelay('1d 3h'), 27 * H); assert.equal(T.parseDelay('90m'), 1.5 * H);
  for (const bad of ['', '2', 'tomorrow', '-2h', '2h x']) assert.throws(() => T.parseDelay(bad), /Write when/);
});
