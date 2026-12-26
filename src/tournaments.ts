import { bus } from './bus.ts';
import { db } from './db.ts';
import { balance, getUser, isLocked, transfer, UserError } from './ledger.ts';

/**
 * PUBG tournaments. The game runs outside our website, so staff enter the result.
 * Entry fees wait in escrow until the tournament is paid out or cancelled.
 */
export type Mode = 'solo' | 'duo' | 'squad';
export interface Tournament {
  id: number; title: string; map: string; mode: Mode; starts_at: number; closes_at: number;
  fee: number; slots: number; min: number; /** JSON: dollars for 1st, 2nd, … */ prizes: string; kill_prize: number;
  /** open (joining) → closed (room, playing) → review (results entered) → done. Or cancelled. */
  status: 'open' | 'closed' | 'review' | 'done' | 'cancelled';
  room_id: string | null; room_pass: string | null; results: string | null; rev: number;
  message: string | null; staff_message: string | null; reason: string | null; created_at: number; ended_at: number | null;
}
/** In duo and squad the captain joins, pays and receives the prize for the team. */
export interface Entry { id: number; tournament_id: number; user_id: string; slot: number; name: string; pubg_id: string; team: string; status: 'in' | 'out'; place: number | null; kills: number; prize: number }
export interface Line { slot: number; kills: number; place: number }

const MINUTE = 60_000;
export const CLOSE_BEFORE = 15 * MINUTE;
const ROOM_LIMIT = 60 * MINUTE;
export const SEATS: Record<Mode, number> = { solo: 100, duo: 50, squad: 25 };

export const getTournament = (id: number) => db.prepare('SELECT * FROM tournaments WHERE id = ?').get(id) as Tournament | undefined;
export const entriesOf = (id: number) => db.prepare(`SELECT * FROM entries WHERE tournament_id = ? AND status = 'in' ORDER BY slot`).all(id) as Entry[];
export const entryOf = (id: number, user: string) => db.prepare(`SELECT * FROM entries WHERE tournament_id = ? AND user_id = ? AND status = 'in'`).get(id, user) as Entry | undefined;
export const prizesOf = (t: Tournament) => JSON.parse(t.prizes) as number[];
const must = (id: number) => { const t = getTournament(id); if (!t) throw new UserError('This tournament no longer exists.'); return t; };
const changed = (id: number, what: 'changed' | 'closed' | 'room' | 'review' | 'done' | 'cancelled') => { bus.emit('tournament', { id, what }); return getTournament(id)!; };

/** "2h", "1d 3h", "90m" → milliseconds. Avoids asking anyone for a time zone. */
export function parseDelay(text: string): number {
  const s = text.trim().toLowerCase();
  if (!/^(\d{1,4}\s*[dhm]\s*)+$/.test(s)) throw new UserError('Write when it starts from now, such as 2h, 90m or 1d 3h.');
  return [...s.matchAll(/(\d+)\s*([dhm])/g)].reduce((a, [, n, u]) => a + Number(n) * { d: 1440, h: 60, m: 1 }[u as 'd' | 'h' | 'm'] * MINUTE, 0);
}

export function createTournament(o: { title: string; map: string; mode: Mode; startsIn: number; fee: number; slots?: number; min?: number; prizes: number[]; killPrize: number }, now = Date.now()): Tournament {
  const slots = o.slots ?? SEATS[o.mode], min = o.min ?? 2;
  if (o.startsIn < 20 * MINUTE || o.startsIn > 30 * 1440 * MINUTE) throw new UserError('It must start between 20 minutes and 30 days from now.');
  if (slots < 2 || slots > SEATS[o.mode]) throw new UserError(`A ${o.mode} tournament can have 2 to ${SEATS[o.mode]} ${o.mode === 'solo' ? 'players' : 'teams'}.`);
  if (min < 2 || min > slots) throw new UserError('The minimum must be at least 2 and not more than the number of places.');
  if (o.prizes.length > 10) throw new UserError('Give at most 10 prizes.');
  if (o.prizes.length > min) throw new UserError('There are more prizes than the minimum number of players.');
  if (!o.prizes.length && !o.killPrize) throw new UserError('Give at least one prize.');
  const starts = now + o.startsIn;
  const id = db.prepare(`INSERT INTO tournaments(title, map, mode, starts_at, closes_at, fee, slots, min, prizes, kill_prize, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`)
    .run(o.title.trim().slice(0, 80) || 'PUBG tournament', o.map, o.mode, starts, starts - CLOSE_BEFORE, o.fee, slots, min, JSON.stringify(o.prizes), o.killPrize, now).lastInsertRowid;
  return changed(Number(id), 'changed');
}

export function joinTournament(id: number, user: string, name: string, pubgId: string, team = '', now = Date.now()): Entry {
  name = name.trim().slice(0, 40); pubgId = pubgId.trim();
  const entry = db.transaction(() => {
    const t = must(id);
    if (t.status !== 'open' || now >= t.closes_at) throw new UserError('Joining is closed for this tournament.');
    if (getUser(user)?.frozen) throw new UserError('Your account is frozen. Contact staff.');
    if (isLocked(user)) throw new UserError('This account is being recovered. Open Safekey in the wallet channel.');
    if (!name) throw new UserError('Enter your PUBG name.');
    if (!/^[\w-]{4,24}$/.test(pubgId)) throw new UserError('Enter your PUBG ID as it is shown in your game profile.');
    if (entryOf(id, user)) throw new UserError('You already joined this tournament.');
    const all = entriesOf(id);
    if (all.some((e) => e.pubg_id.toLowerCase() === pubgId.toLowerCase())) throw new UserError('This PUBG ID already joined.');
    if (all.length >= t.slots) throw new UserError('This tournament is full.');
    if (balance(user) < t.fee) throw new UserError('Not enough balance for the entry fee. Deposit in the wallet channel first.');
    const used = new Set(all.map((e) => e.slot));
    let slot = 1; while (used.has(slot)) slot++;
    const e = Number(db.prepare(`INSERT INTO entries(tournament_id, user_id, slot, name, pubg_id, team, status, at) VALUES (?, ?, ?, ?, ?, ?, 'in', ?)`).run(id, user, slot, name, pubgId, team.trim().slice(0, 300), now).lastInsertRowid);
    if (t.fee) transfer(user, 'escrow', t.fee, 'entry', `e${e}`);
    return entryOf(id, user)!;
  })();
  changed(id, 'changed');
  return entry;
}

const refund = (t: Tournament, e: Entry) => { if (t.fee) transfer('escrow', e.user_id, t.fee, 'entry_refund', `e${e.id}`); };
export function leaveTournament(id: number, user: string, now = Date.now()) {
  db.transaction(() => {
    const t = must(id), e = entryOf(id, user);
    if (!e) throw new UserError('You have not joined this tournament.');
    if (t.status !== 'open' || now >= t.closes_at) throw new UserError('It is too late to leave. Entry fees are only returned if the tournament is cancelled.');
    refund(t, e);
    db.prepare(`UPDATE entries SET status = 'out' WHERE id = ?`).run(e.id);
  })();
  changed(id, 'changed');
}

/** Gives the room to everyone who joined. Can be repeated to correct it. */
export function sendRoom(id: number, room: string, pass: string): Tournament {
  if (!room.trim()) throw new UserError('Enter the room ID.');
  db.transaction(() => {
    const t = must(id);
    if (t.status !== 'open' && t.status !== 'closed') throw new UserError('This tournament is not waiting for a room.');
    const n = entriesOf(id).length;
    if (n < t.min) throw new UserError(`Only ${n} joined and the minimum is ${t.min}. Wait, or cancel it.`);
    db.prepare(`UPDATE tournaments SET status = 'closed', room_id = ?, room_pass = ? WHERE id = ?`).run(room.trim().slice(0, 40), pass.trim().slice(0, 40), id);
  })();
  return changed(id, 'room');
}

/** One line per player or team, best first: "slot kills". Everyone not listed gets nothing. */
export function readResults(t: Tournament, text: string): Line[] {
  const slots = new Set(entriesOf(t.id).map((e) => e.slot)), seen = new Set<number>();
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => {
    const m = /^#?(\d{1,3})(?:[\s,:]+(\d{1,2}))?$/.exec(l);
    if (!m) throw new UserError(`Line ${i + 1} is not clear: "${l.slice(0, 40)}". Write the slot number, then the kills, such as: 7 12`);
    const slot = Number(m[1]);
    if (!slots.has(slot)) throw new UserError(`Nobody has slot ${slot}.`);
    if (seen.has(slot)) throw new UserError(`Slot ${slot} is listed twice.`);
    seen.add(slot);
    return { slot, kills: Number(m[2] ?? 0), place: i + 1 };
  });
  if (!lines.length) throw new UserError('Enter at least the winner.');
  if (lines.length < Math.min(prizesOf(t).length, slots.size)) throw new UserError(`Enter at least the first ${Math.min(prizesOf(t).length, slots.size)}, because they all win a prize.`);
  return lines;
}
export const prizeFor = (t: Tournament, l: Line) => (prizesOf(t)[l.place - 1] ?? 0) + l.kills * t.kill_prize;

export function enterResults(id: number, text: string): Tournament {
  const t = must(id);
  if ((t.status !== 'closed' && t.status !== 'review') || !t.room_id) throw new UserError('Send the room details first. Results come after the match.');
  db.prepare(`UPDATE tournaments SET status = 'review', results = ?, rev = rev + 1 WHERE id = ?`).run(JSON.stringify(readResults(t, text)), id);
  return changed(id, 'review');
}
export const linesOf = (t: Tournament) => JSON.parse(t.results ?? '[]') as Line[];

/** Pays the prizes. rev makes sure staff approve exactly the results they were shown. */
export function payTournament(id: number, rev: number): Tournament {
  db.transaction(() => {
    const t = must(id);
    if (t.status !== 'review') throw new UserError('This tournament has no results to approve.');
    if (t.rev !== rev) throw new UserError('The results were changed. Check the newest ones.');
    const all = entriesOf(id), wins = linesOf(t).map((l) => ({ ...l, e: all.find((e) => e.slot === l.slot)!, prize: prizeFor(t, l) }));
    if (t.fee) transfer('escrow', 'house', t.fee * all.length, 'entry_fee', `t${id}`);
    const total = wins.reduce((a, w) => a + w.prize, 0), short = total - balance('house');
    if (short > 0) transfer('external', 'house', short, 'sponsor', `t${id}`); // the owner covers the rest
    for (const w of wins) {
      db.prepare('UPDATE entries SET place = ?, kills = ?, prize = ? WHERE id = ?').run(w.place, w.kills, w.prize, w.e.id);
      if (w.prize) transfer('house', w.e.user_id, w.prize, 'prize', `e${w.e.id}`);
    }
    db.prepare(`UPDATE tournaments SET status = 'done', ended_at = ? WHERE id = ?`).run(Date.now(), id);
  })();
  return changed(id, 'done');
}

export function cancelTournament(id: number, reason: string): Tournament {
  db.transaction(() => {
    const t = must(id);
    if (t.status === 'done' || t.status === 'cancelled') throw new UserError('This tournament is already over.');
    for (const e of entriesOf(id)) refund(t, e);
    db.prepare(`UPDATE tournaments SET status = 'cancelled', reason = ?, ended_at = ? WHERE id = ?`).run(reason, Date.now(), id);
  })();
  return changed(id, 'cancelled');
}

/** Closes joining on time, and refunds when too few joined or staff never opened a room. */
export function processTournaments(now = Date.now()) {
  for (const t of db.prepare(`SELECT * FROM tournaments WHERE status IN ('open','closed')`).all() as Tournament[]) {
    try {
      if (t.status === 'open' && now >= t.closes_at) {
        if (entriesOf(t.id).length < t.min) cancelTournament(t.id, 'not enough players joined');
        else { db.prepare(`UPDATE tournaments SET status = 'closed' WHERE id = ?`).run(t.id); changed(t.id, 'closed'); }
      } else if (t.status === 'closed' && !t.room_id && now >= t.starts_at + ROOM_LIMIT) cancelTournament(t.id, 'the room was not opened in time');
    } catch (e) { console.error(`tournament ${t.id}`, e); }
  }
}

export const pubgTop = (limit = 10) => db.prepare(`SELECT e.user_id, SUM(e.place = 1) wins, SUM(e.kills) kills, SUM(e.prize) prize FROM entries e JOIN tournaments t ON t.id = e.tournament_id JOIN users u ON u.id = e.user_id
  WHERE t.status = 'done' AND e.place IS NOT NULL AND u.frozen = 0 GROUP BY e.user_id ORDER BY wins DESC, kills DESC LIMIT ?`).all(limit) as { user_id: string; wins: number; kills: number; prize: number }[];
/** The tournament a screenshot belongs to: the newest one this player is in that has started. */
export const playedBy = (user: string, now = Date.now()) => db.prepare(`SELECT t.* FROM tournaments t JOIN entries e ON e.tournament_id = t.id WHERE e.user_id = ? AND e.status = 'in' AND t.room_id IS NOT NULL
  AND (t.status IN ('closed','review') OR (t.status = 'done' AND t.ended_at > ?)) ORDER BY t.starts_at DESC LIMIT 1`).get(user, now - 86_400_000) as Tournament | undefined;
