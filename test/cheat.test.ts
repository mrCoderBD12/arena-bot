import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
Object.assign(process.env, { DB_PATH: ':memory:', LTC_NETWORK: 'testnet', STAKES_USD: '0,1', CHESS_ENGINE: process.env.CHESS_ENGINE ?? '' });
const { Chess } = createRequire(import.meta.url)('chess.js') as typeof import('chess.js');
const { db, setSetting } = await import('../src/db.ts');
const { bus } = await import('../src/bus.ts');
const L = await import('../src/ledger.ts'), M = await import('../src/matches.ts'), C = await import('../src/cheat.ts');
const { Engine, findEngine } = await import('../src/engine.ts');
const ui = await import('../src/discord/ui.ts');

/** A real game between two people. The made-up engine below decides who looks like a machine. */
const GAME = 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 d3 b5 Bb3 Be7 O-O O-O h3 Bb7 c3 d5 exd5 Nxd5 Re1 Qd6 d4 exd4 Nxd4 Nxd4 Qxd4 c5 Qg4 c4 Bc2 Rad8 Nd2 Nf6 Qe2 Rfe8 Qf1 Qc7 Ne4 Nxe4 Bxe4 Bxe4 Rxe4 Bd6 Rxe8+ Rxe8 Be3 Bh2+ Kh1 Bg3 Rd1 Bd6 Qe2 Bc5 Qf3 Bxe3 fxe3 f6 Kg1 Qa5 Qd5+ Kh8 Qf7 Rg8 a3 Qa4 Rd2 a5 Rd5 Qb3 Rh5 h6 Qg6 Qd1+ Kh2 Qd6+ Kh1 Qd1+ Kh2 Qd6+ Kg1 Qd1+ Kf2 Qd2+ Kf3 Qd1+ Kg3 Qd6+ Kh4 Qd7 g4 Qe7 e4 f5+ g5 Qxe4+ Kg3 f4+'.split(' ');
const best = new Map<string, string>(), fens: string[] = [];
{ const c = new Chess(); for (const san of GAME) { fens.push(c.fen()); const m = c.move(san); best.set(fens.at(-1)!, m.from + m.to + (m.promotion ?? '')); } fens.push(c.fen()); }
let suspects: number[] = [], share = 1, k = 0, pause: Promise<void> | null = null, dead = false;
/** Agrees with a suspect, and thinks everyone else loses a little with every move, as people do. */
const fake = { analyse: async (fen: string) => {
  if (dead) throw new Error('stopped');
  await pause;
  const seat = fen.split(' ')[1] === 'w' ? 0 : 1, agree = suspects.includes(seat) && (++k % 100) / 100 < share;
  const other = suspects.includes(1 - seat);
  return { best: agree ? best.get(fen) ?? 'a1a1' : 'a1a1', cp: other ? 0 : suspects.length ? 40 : 30, second: 0 };
} };
C.startChecks(fake); setSetting('chessChecksFrom', '1');
let n = 0; const late: string[] = []; bus.on('match:flagged', (id) => late.push(id));
const player = () => { const id = `c${++n}`; L.ensureUser(id, id); db.prepare('UPDATE users SET accepted_at = 1 WHERE id = ?').run(id); L.transfer('external', id, 50e6, 'deposit', id); return id; };
const settle = async () => { for (let i = 0; i < 400; i++) { await new Promise((r) => setTimeout(r, 5)); if (!db.prepare(`SELECT 1 FROM matches WHERE game = 'chess' AND checked = 0 AND ended_at IS NOT NULL`).get()) return; void C.work(); } assert.fail('checks never finished'); };
/** Plays the game. The side to move at the end resigns, unless told otherwise. */
async function play(a: string, b: string, o: { stake?: number; loser?: 0 | 1; live?: boolean; plies?: number } = {}) {
  M.enqueue(a, 'chess', o.stake ?? 1e6); const m = M.enqueue(b, 'chess', o.stake ?? 1e6)!;
  for (const s of [0, 1] as const) { M.login(M.issueKey(m.id, s ? m.p1 : m.p0), `ip${m.id}${s}`, `d${m.id}${s}`); M.join(m.id, s, (s ? 'b' : 'a').repeat(32)); }
  for (const [i] of GAME.slice(0, o.plies ?? GAME.length).entries()) { const u = best.get(fens[i]!)!; M.act(m.id, (i % 2) as 0 | 1, { t: 'move', from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); if (o.live !== false) for (let j = 0; j < 4; j++) await new Promise((r) => setImmediate(r)); }
  M.act(m.id, o.loser ?? 1, { t: 'resign' });
  return M.getMatch(m.id)!;
}
const codes = (id: string) => M.flagsOf(id).map((f) => f.code);
test.afterEach(() => assert.deepEqual(L.audit(), []));

test('ordinary players are never flagged, whatever the result', async () => {
  suspects = []; const a = player(), b = player();
  for (let i = 0; i < 4; i++) { const m = await play(a, b, { stake: i ? 0 : 1e6 }); assert.equal(m.status, 'settled'); }
  await settle(); assert.equal((db.prepare(`SELECT COUNT(*) n FROM flags WHERE code LIKE 'ENGINE%'`).get() as any).n, 0); assert.deepEqual(late, []);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM chess_totals').get() as any).n, 8);
});

test('a winner who plays like the engine is held at once, and only that player is frozen', async () => {
  suspects = [0]; const m = await play(player(), player());
  assert.equal(m.status, 'held'); assert.deepEqual(codes(m.id), ['ENGINE_MOVES']); assert.match(M.flagsOf(m.id)[0]!.detail, new RegExp(`^<@${m.p0}> in this match: \\d+ of \\d+ moves \\(100%\\)`));
  const card = ui.fraudCard(m), text = JSON.stringify(card); assert.match(text, /Possible chess cheating/); assert.match(text, /not proof/); assert.match(text, /held:freeze-winner:/); assert.doesNotMatch(text, /held:freeze:/);
  await settle(); assert.deepEqual(codes(m.id), ['ENGINE_MOVES'], 'the full check does not repeat it'); assert.deepEqual(late, []);
  M.resolveHeld(m.id, 'freeze-winner'); assert.equal(L.getUser(m.p0)!.frozen, 1); assert.equal(L.getUser(m.p1)!.frozen, 0); assert.equal(L.balance(m.p1), 50e6);
});

test('a suspicious loser is reported, but the honest winner is paid', async () => {
  suspects = [1]; const m = await play(player(), player());
  assert.equal(m.status, 'settled'); assert.deepEqual(codes(m.id), ['ENGINE_MOVES']); assert.ok(L.balance(m.p0) > 50e6); assert.ok(m.risk > 0);
  await settle(); assert.match(JSON.stringify(ui.fraudCard(M.getMatch(m.id)!)), /Already paid/);
});

test('a slow engine still reports afterwards, once', async () => {
  suspects = [0]; let go!: () => void; pause = new Promise((r) => { go = r; });
  const m = await play(player(), player(), { live: false }); assert.equal(m.status, 'settled', 'nobody waits for the engine');
  late.length = 0; pause = null; go(); await settle(); assert.deepEqual(late, [m.id]); assert.deepEqual(codes(m.id), ['ENGINE_MOVES']);
  await C.work(); assert.equal(late.length, 1);
});

test('one short perfect game is not enough, several are, and a clean game is not held for them', async () => {
  suspects = [0]; share = 1; const got: string[][] = []; const cheat = player();
  const low = (s: any) => C.sure(s) || C.sureLong(s);
  assert.ok(!low({ n: 21, hits: 21, loss: 0 })); assert.ok(C.sureLong({ n: 60, hits: 42, loss: 20 }) && !low({ n: 32, hits: 22, loss: 13.6 })); assert.ok(!low({ n: 60, hits: 24, loss: 180 }));
  // The seat is random, so the engine follows the player.
  for (let i = 0; i < 6; i++) {
    const other = player(); M.enqueue(cheat, 'chess', 0); const m = M.enqueue(other, 'chess', 0)!; const seat = M.seatOf(m, cheat)!; suspects = i === 5 ? [] : [seat];
    for (const s of [0, 1] as const) { M.login(M.issueKey(m.id, s ? m.p1 : m.p0), `q${m.id}${s}`, `w${m.id}${s}`); M.join(m.id, s, (s ? 'b' : 'a').repeat(32)); }
    for (let j = 0; j < 52; j++) { const u = best.get(fens[j]!)!; M.act(m.id, (j % 2) as 0 | 1, { t: 'move', from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); }
    M.act(m.id, (1 - seat) as 0 | 1, { t: 'resign' }); await settle(); got.push(codes(m.id));
  }
  assert.deepEqual(got[0], []); assert.ok(got.slice(1, 5).some((x) => x.includes('ENGINE_MATCHES')), JSON.stringify(got)); assert.deepEqual(got[5], []);
});

test('games go on when the engine fails, and a player can still be removed', async () => {
  suspects = [0]; dead = true; const log = console.error; console.error = () => {};
  const m = await play(player(), player()); assert.equal(m.status, 'settled'); console.error = log; dead = false; await settle(); assert.deepEqual(codes(m.id), ['ENGINE_MOVES']);
  db.prepare('UPDATE matches SET ended_at = 1 WHERE id = ?').run(m.id); M.purgeMatches(); assert.equal((db.prepare('SELECT COUNT(*) n FROM chess_checks WHERE match_id = ?').get(m.id) as any).n, 0); assert.equal((db.prepare('SELECT COUNT(*) n FROM chess_totals WHERE match_id = ?').get(m.id) as any).n, 2);
  const A = await import('../src/admin.ts'); assert.match(A.removeUser(m.p0), /removed/); assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('only chess is checked, never Ludo', async () => {
  const before = db.prepare('SELECT COUNT(*) n FROM chess_checks').get() as any, a = player(), b = player(); M.enqueue(a, 'ludo', 1e6); const m = M.enqueue(b, 'ludo', 1e6)!;
  for (const s of [0, 1] as const) { M.login(M.issueKey(m.id, s ? m.p1 : m.p0), `li${s}`, `ld${s}`); M.join(m.id, s, (s ? 'b' : 'a').repeat(32)); }
  for (let i = 0; i < 40; i++) { const v = (M.view(m.id, 0) as any).ludo; M.act(m.id, v.turn, v.phase === 'roll' ? { t: 'roll' } : { t: 'token', token: (M.view(m.id, v.turn) as any).ludo.legal[0] }); }
  M.act(m.id, 0, { t: 'resign' }); await C.work(); assert.equal(M.getMatch(m.id)!.status, 'settled'); assert.deepEqual(codes(m.id), []);
  assert.deepEqual(db.prepare('SELECT COUNT(*) n FROM chess_checks').get(), before); assert.equal((db.prepare('SELECT COUNT(*) n FROM chess_totals WHERE match_id = ?').get(m.id) as any).n, 0);
});

test('Stockfish itself', { skip: !findEngine('') && 'not installed' }, async () => {
  const e = new Engine(findEngine('')!);
  const [mate, lost, start] = await Promise.all(['6k1/5ppp/8/8/8/8/8/R6K w - - 0 1', 'k7/8/1K6/8/8/8/8/7R b - - 0 1', new Chess().fen()].map((f) => e.analyse(f, 20_000)));
  assert.equal(mate!.best, 'a1a8'); assert.ok(mate!.cp > 9_000); assert.ok(lost!.cp < -9_000); assert.ok(Math.abs(start!.cp) < 100 && start!.second! <= start!.cp + 20);
  e.stop(); assert.equal((await e.analyse('6k1/5ppp/8/8/8/8/8/R6K w - - 0 1', 5_000)).best, 'a1a8', 'starts again by itself'); e.stop();
  await assert.rejects(new Engine('/nowhere/engine').analyse(new Chess().fen(), 10), /stopped/);
});

test('the engine closes when nobody plays chess, and starts again', { skip: !findEngine('') && 'Stockfish is not installed' }, async () => {
  const e = new Engine(findEngine('')!, {}, 150), fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const first = await e.analyse(fen, 2000); assert.ok(e.running); await e.analyse(fen, 2000);
  for (let i = 0; i < 100 && e.running; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(e.running, false); assert.deepEqual(await e.analyse(fen, 2000), first); e.stop();
});
