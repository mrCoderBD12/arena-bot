import assert from 'node:assert/strict';
import test from 'node:test';
Object.assign(process.env, { DB_PATH: ':memory:', LTC_NETWORK: 'testnet', STAKES: '0,0.01,0.05', FEE_PERCENT: '5', LTC_CONFIRMATIONS: '6', MIN_DEPOSIT: '0.01' });
const { db } = await import('../src/db.ts');
const L = await import('../src/ledger.ts');
const M = await import('../src/matches.ts');
const ludo = await import('../src/games/ludo.ts');
const { parseLtc, formatLtc } = await import('../src/money.ts');
const A = await import('../src/ltc/address.ts');
const { applyTransactions } = await import('../src/ltc/watcher.ts');
const W = await import('../src/withdrawals.ts');
const { bech32 } = await import('@scure/base');
const { startWeb } = await import('../src/web/server.ts');
const { WebSocket } = await import('ws');

const STAKE = 1_000_000;
let n = 0;
function player(coins = 10_000_000) {
  const id = `user${++n}`;
  L.ensureUser(id, id);
  db.prepare('UPDATE users SET accepted_at = 1 WHERE id = ?').run(id);
  if (coins) L.transfer('external', id, coins, 'deposit', `test:${id}`);
  return id;
}
function start(game: 'chess' | 'ludo', stake = STAKE, a = player(), b = player(), devices = ['d-' + a, 'd-' + b], ips = [a, b]) {
  assert.equal(M.enqueue(a, game, stake), null);
  const m = M.enqueue(b, game, stake)!;
  [a, b].forEach((u, i) => M.login(M.issueKey(m.id, u), ips[i]!, devices[i]!));
  M.join(m.id, 0, 'a'.repeat(32)); M.join(m.id, 1, 'b'.repeat(32));
  return M.getMatch(m.id)!;
}
const mv = (id: string, seat: 0 | 1, m: string) => M.act(id, seat, { t: 'move', from: m.slice(0, 2), to: m.slice(2, 4) });
test.afterEach(() => assert.deepEqual(L.audit(), []));

test('money parsing is exact', () => {
  assert.equal(parseLtc('0.1'), 10_000_000);
  assert.equal(parseLtc('1.00000001'), 100_000_001);
  assert.equal(formatLtc(100_000_001), '1.00000001 LTC');
  for (const bad of ['0', '-1', '1e3', '0.000000001', 'abc', '']) assert.throws(() => parseLtc(bad));
});

test('transfers cannot repeat or overdraw', () => {
  const u = player(100);
  assert.throws(() => L.transfer(u, 'house', 101, 'x', '1'), /Not enough/);
  L.transfer(u, 'house', 40, 'x', '1');
  assert.throws(() => L.transfer(u, 'house', 40, 'x', '1'), /UNIQUE/);
  assert.equal(L.balance(u), 60);
});

test('chess: longer game pays winner minus fee', () => {
  const m = start('chess');
  // Seven-move mate: long enough to avoid the quick-loss flag
  ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'a7a6', 'a2a3', 'g8f6', 'h5f7'].forEach((x, i) => mv(m.id, (i % 2) as 0 | 1, x));
  const r = M.getMatch(m.id)!;
  assert.equal(r.reason, 'checkmate'); assert.equal(r.winner, 0); assert.equal(r.status, 'settled');
  assert.equal(L.balance(m.p0), 10_000_000 - STAKE + 1_900_000);
  assert.equal(L.balance(m.p1), 10_000_000 - STAKE);
});

test('chess: wrong turn, illegal move and draw', () => {
  const m = start('chess');
  assert.throws(() => mv(m.id, 1, 'e7e5'), /not your turn/);
  assert.throws(() => mv(m.id, 0, 'e2e5'), /not legal/);
  M.act(m.id, 0, { t: 'draw' });
  M.act(m.id, 0, { t: 'draw' });
  assert.equal(M.getMatch(m.id)!.status, 'active', 'a player cannot accept their own offer');
  M.act(m.id, 1, { t: 'draw' });
  assert.equal(M.getMatch(m.id)!.winner, null);
  assert.equal(L.balance(m.p0), 10_000_000);
});

test('chess: clock runs out', () => {
  const m = start('chess');
  M.tick(Date.now() + 6 * 60_000);
  const r = M.getMatch(m.id)!;
  assert.equal(r.winner, 1); assert.match(r.reason!, /ran out of time/);
});

test('ludo: rules', () => {
  const s = ludo.newLudo(0, 0);
  s.phase = 'move'; s.die = 5;
  assert.deepEqual(ludo.legalTokens(s), []);
  s.die = 6; assert.deepEqual(ludo.legalTokens(s), [0, 1, 2, 3]);
  ludo.ludoMove(s, 0, 0, 0);
  assert.equal(s.tokens[0][0], 0); assert.equal(s.turn, 0, 'six rolls again');
  // capture: blue at ring cell 3 is progress 29
  s.tokens[1][0] = 29; s.phase = 'move'; s.die = 3;
  ludo.ludoMove(s, 0, 0, 0);
  assert.equal(s.tokens[1][0], -1); assert.equal(s.turn, 0, 'capture rolls again');
  // safe square 8: blue progress 34
  s.tokens[1][0] = 34; s.phase = 'move'; s.die = 5;
  ludo.ludoMove(s, 0, 0, 0);
  assert.equal(s.tokens[1][0], 34); assert.equal(s.turn, 1);
  // exact roll home and win
  const w = ludo.newLudo(0, 1);
  w.tokens[1] = [56, 56, 56, 53]; w.phase = 'move'; w.die = 4;
  assert.deepEqual(ludo.legalTokens(w), []);
  w.die = 3; assert.equal(ludo.ludoMove(w, 1, 3, 0).outcome!.winner, 1);
});

test('ludo: dice are fair and repeatable', () => {
  const seeds = { server: 's', client0: 'a', client1: 'b' }, c = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 60_000; i++) c[ludo.die(seeds, i) - 1]!++;
  const chi = c.reduce((x, k) => x + (k - 10_000) ** 2 / 10_000, 0);
  assert.ok(chi < 20.5, `chi-square ${chi}`);
  assert.equal(ludo.die(seeds, 7), ludo.die(seeds, 7));
});

test('ludo: 40 full random games finish and the books balance', () => {
  for (let g = 0; g < 40; g++) {
    const m = start('ludo');
    let guard = 0;
    for (;;) {
      const r = M.getMatch(m.id)!;
      if (r.status !== 'active') { assert.equal(r.status, 'settled'); break; }
      assert.ok(++guard < 5000);
      const s = JSON.parse(r.state!);
      const legal = ludo.legalTokens(s);
      M.act(m.id, s.turn, s.phase === 'roll' ? { t: 'roll' } : { t: 'token', token: legal[Math.floor(Math.random() * legal.length)]! });
    }
  }
});

test('ludo: absent player is auto-played, then loses', () => {
  const m = start('ludo');
  let t = Date.now(), k = 0;
  while (M.getMatch(m.id)!.status === 'active' && k++ < 50) {
    const s = JSON.parse(M.getMatch(m.id)!.state!); s.turnAt = 0;
    db.prepare('UPDATE matches SET state = ? WHERE id = ?').run(JSON.stringify(s), m.id);
    M.tick(t);
  }
  assert.match(M.getMatch(m.id)!.reason!, /missed three turns/);
});

test('no-show is refunded', () => {
  const a = player(), b = player();
  M.enqueue(a, 'chess', STAKE); const m = M.enqueue(b, 'chess', STAKE)!;
  assert.equal(L.balance(a), 10_000_000 - STAKE);
  M.tick(Date.now() + 11 * 60_000);
  assert.equal(M.getMatch(m.id)!.status, 'refunded');
  assert.equal(L.balance(a), 10_000_000);
});

test('match keys: one use, own match only, replaced by a new one', () => {
  const a = player(), b = player(), c = player();
  M.enqueue(a, 'chess', 0); const m = M.enqueue(b, 'chess', 0)!;
  assert.throws(() => M.issueKey(m.id, c), /not a player/);
  const old = M.issueKey(m.id, a), key = M.issueKey(m.id, a);
  assert.throws(() => M.login(old, 'ip', 'd'), /wrong, already used/);
  assert.equal(M.login(key.toLowerCase(), 'ip', 'd').seat, M.seatOf(m, a));
  assert.throws(() => M.login(key, 'ip', 'd'), /wrong, already used/);
  assert.throws(() => M.enqueue(a, 'ludo', 0), /current match/);
});

test('fraud: same browser holds the payout and staff decide once', () => {
  for (const [how, status] of [['release', 'settled'], ['refund', 'refunded'], ['freeze', 'refunded']] as const) {
    const m = start('chess', STAKE, player(), player(), ['same' + how, 'same' + how]);
    M.act(m.id, 1, { t: 'resign' });
    assert.equal(M.getMatch(m.id)!.status, 'held');
    assert.equal(L.balance(m.p0), 10_000_000 - STAKE, 'not paid yet');
    M.resolveHeld(m.id, how);
    assert.equal(M.getMatch(m.id)!.status, status);
    assert.throws(() => M.resolveHeld(m.id, how), /already decided/);
    if (how === 'freeze') assert.throws(() => M.enqueue(m.p0, 'chess', 0), /frozen/);
  }
});

test('fraud: win trading between two accounts is held', () => {
  const a = player(), b = player();
  let last = '';
  for (let i = 0; i < 5; i++) {
    const m = start('chess', STAKE, a, b);
    M.act(m.id, M.seatOf(m, b)!, { t: 'resign' });
    last = M.getMatch(m.id)!.status;
  }
  assert.equal(last, 'held');
});

test('LTC: addresses match the BIP84 test vector', () => {
  const zpub = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';
  const words = (a: string) => bech32.decode(a as `${string}1${string}`).words;
  const got = A.deriveAddress(A.parseXpub(zpub, 'mainnet'), 0, 'mainnet');
  assert.ok(got.startsWith('ltc1q'));
  assert.deepEqual(words(got), words('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'));
  assert.ok(A.isValidAddress(got, 'mainnet')); assert.ok(!A.isValidAddress(got, 'testnet'));
  assert.ok(!A.isValidAddress(got.slice(0, -1) + (got.endsWith('q') ? 'p' : 'q'), 'mainnet'));
  assert.ok(!A.isValidAddress('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', 'mainnet'));
  assert.throws(() => A.parseXpub('xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi', 'mainnet'), /PRIVATE/);
});

test('LTC: deposit is credited once, only when confirmed', () => {
  const u = player(0), addr = 'tltc1qmine';
  const tx = (txid: string, value: number, height?: number) => ({ txid, vin: [{}], vout: [{ scriptpubkey_address: 'other', value: 999 }, { scriptpubkey_address: addr, value }], status: { confirmed: !!height, block_height: height } });
  applyTransactions(u, addr, [tx('t1', 5_000_000)], 100); assert.equal(L.balance(u), 0);
  applyTransactions(u, addr, [tx('t1', 5_000_000, 100)], 104); assert.equal(L.balance(u), 0, '5 confirmations');
  applyTransactions(u, addr, [tx('t1', 5_000_000, 100)], 105); assert.equal(L.balance(u), 5_000_000);
  applyTransactions(u, addr, [tx('t1', 5_000_000, 100)], 200); assert.equal(L.balance(u), 5_000_000);
  applyTransactions(u, addr, [tx('t2', 100, 100)], 200); assert.equal(L.balance(u), 5_000_000, 'below minimum');
  applyTransactions(u, addr, [tx('t3', 5_000_000)], 200); applyTransactions(u, addr, [], 201);
  assert.equal((db.prepare(`SELECT COUNT(*) c FROM deposits WHERE txid = 't3'`).get() as { c: number }).c, 0, 'dropped payment');
});

test('withdrawals reserve money and close once', () => {
  const u = player(), to = A.deriveAddress(A.parseXpub('zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs', 'testnet'), 1, 'testnet');
  assert.throws(() => W.requestWithdrawal(u, 'nonsense', 5_000_000), /not a supported/);
  assert.throws(() => W.requestWithdrawal(u, to, 50_000_000), /Not enough/);
  const id = W.requestWithdrawal(u, to, 5_000_000);
  assert.equal(L.balance(u), 5_000_000);
  W.closeWithdrawal(id, 'staff', null); assert.equal(L.balance(u), 10_000_000);
  assert.throws(() => W.closeWithdrawal(id, 'staff', null), /already closed/);
  W.closeWithdrawal(W.requestWithdrawal(u, to, 5_000_000), 'staff', 'f'.repeat(64)); assert.equal(L.balance(u), 5_000_000);
});

test('web: login needed, origin checked, seed hidden during play', async () => {
  const server = await startWeb(0);
  const port = (server.address() as { port: number }).port, base = `http://localhost:${port}`;
  const code = (headers: Record<string, string>) => new Promise<number>((ok) => new WebSocket(`ws://localhost:${port}/ws`, { headers }).on('close', ok).on('error', () => {}));
  assert.equal(await code({ origin: base }), 4003);
  const a = player(), b = player();
  M.enqueue(a, 'ludo', STAKE); const m = M.enqueue(b, 'ludo', STAKE)!;
  const post = (key: string) => fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
  assert.equal((await post('AAAA-AAAA-AAAA')).status, 401);
  const r = await post(M.issueKey(m.id, a));
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  assert.equal(await code({ origin: 'http://evil.example', cookie }), 4003);
  M.join(m.id, 0, 'a'.repeat(32)); M.join(m.id, 1, 'b'.repeat(32));
  const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { origin: base, cookie } });
  const first = await new Promise<string>((ok) => ws.on('message', (d) => ok(String(d))));
  assert.ok(!first.includes(m.server_seed)); assert.equal(JSON.parse(first).seeds, null);
  ws.close();
  let last = 0; for (let i = 0; i < 10; i++) last = (await post('BBBB')).status;
  assert.equal(last, 429);
  server.closeAllConnections(); server.close();
});

test('discord: commands and every card build', async () => {
  const { commands } = await import('../src/discord/bot.ts');
  const ui = await import('../src/discord/ui.ts');
  const { report } = await import('../src/report.ts');
  assert.equal(commands.length, 6);
  const cards: any[] = [ui.lobbyPanel(), ui.walletPanel(), ui.rules(), ui.safekeyMenu(true), ui.safekeyMenu(false), ui.adminReply("A"), ui.stakePicker('chess'), ui.keyReply('AAAA-BBBB-CCCC'), ui.reportCard('x', report(0, Date.now() + 1)),
    ui.withdrawalCard({ id: 1, user_id: '1', address: 'x', amount: 5, status: 'requested', txid: null }, [])];
  for (const m of db.prepare('SELECT * FROM matches').all() as any[]) { cards.push(ui.matchCard(m)); if (m.ended_at) cards.push(ui.resultCard(m)); if (m.risk) cards.push(ui.fraudCard(m)); }
  for (const c of cards) for (const x of [...(c.embeds ?? []), ...(c.components ?? [])]) x.toJSON();
  ui.withdrawModal().toJSON(); ui.recoverModal().toJSON(); ui.replaceKeyModal().toJSON(); ui.paidModal('1').toJSON();
});
