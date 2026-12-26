import { avatar, captured, icon, makeChess } from './chess.js';
import { COLOUR, drawLudo, isMuted, makeDie, moveTokens, play, setMuted } from './ludo.js';

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const usd = (n) => { const a = Math.abs(n), f = String(a % 1e6).padStart(6, '0').replace(/0+$/, '').padEnd(2, '0'); return `${n < 0 ? '-' : ''}$${Math.floor(a / 1e6).toLocaleString('en-US')}.${f}`; };

let ws, s, skew = 0, picked = null, retry = 0, toastTimer;

/* ---------- sign in ---------- */

function show(id) { for (const x of ['login', 'match']) $(x).hidden = x !== id; }
async function signIn(key) {
  $('loginerror').textContent = '';
  try {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    connect();
  } catch (e) { show('login'); $('loginerror').textContent = e.message || 'Could not reach the server.'; }
}
$('keyform').addEventListener('submit', (e) => { e.preventDefault(); signIn($('key').value); });

function connect() {
  ws?.close();
  const sock = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  sock.onmessage = (e) => {
    const d = JSON.parse(e.data);
    if (d.t === 'error') { rolling = false; if (s?.game === 'ludo') { dice[s.seat].el.classList.remove('shake'); render(); } return toast(d.message); }
    retry = 0; skew = d.now - Date.now();
    if (d.game === 'ludo') { queue.push(d); pump(); } else { s = d; chess.update(d); }
    if (d.status === 'waiting' && !d.ready[d.seat]) send({ t: 'join', clientSeed: hex(crypto.getRandomValues(new Uint8Array(16))) });
    if (d.game !== 'ludo') render();
  };
  sock.onclose = (e) => {
    if (sock !== ws) return;
    if (e.code === 4003) return show('login');
    if (e.code === 4001) { show('login'); $('loginerror').textContent = 'You signed in from another window.'; return; }
    toast('Connection lost. Reconnecting…', true);
    setTimeout(connect, Math.min(500 * 2 ** retry++, 8000));
  };
  sock.onopen = () => toast('');
}
const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
function toast(text, stay) { clearTimeout(toastTimer); $('toast').textContent = text; if (text && !stay) toastTimer = setTimeout(() => ($('toast').textContent = ''), 3500); }

function ask(text, options) {
  return new Promise((done) => {
    const d = $('dialog');
    $('dialogtext').textContent = text;
    $('dialogbuttons').replaceChildren(...options.map(({ label, value, icon, primary }) => {
      const b = el('button', primary ? 'primary' : '');
      if (icon) { b.append(icon); b.setAttribute('aria-label', label); } else b.textContent = label;
      b.onclick = () => d.close(value);
      return b;
    }));
    d.returnValue = '';
    d.onclose = () => done(d.returnValue);
    d.showModal();
  });
}

/* ---------- shared rendering ---------- */

const over = () => s.winner !== null || !!s.reason;
const game = () => s.chess || s.ludo;

function render() {
  show('match');
  const isChess = s.game === 'chess';
  document.body.classList.toggle('is-chess', isChess); $('nav').hidden = !isChess;
  $('meta').textContent = `${s.game === 'chess' ? 'Chess' : 'Ludo'} · ${s.stake ? `winner gets ${usd(s.payout)}` : 'free practice'}`;
  for (const [box, seat] of seats()) player(box, seat);
  const keepFocus = document.activeElement?.dataset?.id;
  if (!isChess) ludo();
  const text = status();
  controls(); fairness();
  if (isChess) chess.draw(text); else $('log').replaceChildren();
  clocks();
  if (keepFocus && document.activeElement?.dataset?.id !== keepFocus) document.querySelector(`[data-id="${keepFocus}"]`)?.focus();
}
/** Which player sits at the top and at the bottom. The chess board can be turned. */
const seats = () => { const low = s.game === 'chess' ? chess.bottom() : s.seat; return [[$('foe'), 1 - low], [$('me'), low]]; };

function player(box, seat) {
  const sw = el('span', 'swatch');
  sw.style.background = COLOUR[seat] ?? '';
  const note = seat === s.seat ? 'you' : !s.online[seat] && !over() ? 'offline' : '';
  const home = s.ludo ? `${s.ludo.tokens[seat].filter((p) => p === 56).length} of 4 home` : '';
  const text = el('span', 'who'); text.append(el('span', 'name', s.names[seat]), el('span', 'note', [note, home].filter(Boolean).join(', ')));
  if (s.game === 'chess') text.append(captured(chess.fen(), seat));
  box.replaceChildren(s.game === 'chess' ? avatar(s.names[seat], seat) : sw, text, el('span', 'clock'), ...(s.game === 'ludo' ? [dice[seat].el] : []));
  box.classList.toggle('ludo', s.game === 'ludo'); box.classList.toggle('black', s.game === 'chess' && seat === 1);
  box.classList.toggle('turn', !!game() && !over() && game().turn === seat);
}

function clocks() {
  if (!s) return;
  const now = Date.now() + skew;
  for (const [box, seat] of seats()) {
    const c = box.querySelector('.clock'); const g = game();
    if (!c) continue;
    const live = g && !over() && g.turn === seat;
    let ms = null;
    if (s.chess) ms = s.chess.clocks[seat] - (live ? now - s.chess.turnAt : 0);
    else if (live) ms = s.ludo.turnMs - (now - s.ludo.turnAt);
    c.hidden = ms === null;
    if (ms === null) continue;
    const sec = Math.max(0, Math.ceil(ms / 1000));
    const left = Math.max(0, ms);
    c.textContent = s.chess && left < 10_000 ? `0:0${(Math.floor(left / 100) / 10).toFixed(1)}` : `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    box.classList.toggle('low', live && sec <= (s.chess ? 20 : 7));
  }
  if (s.status === 'waiting') {
    const left = Math.max(0, Math.ceil((s.joinBy - now) / 60000));
    const t = $('status').querySelector('small'); if (t) t.textContent = `Stakes are refunded if they do not join within ${left} min.`;
  }
}
setInterval(clocks, 100);

function status() {
  let main, sub = '', why = '', money = '';
  if (over()) {
    main = s.winner === null ? (s.status === 'refunded' ? 'Match cancelled' : 'Draw') : s.winner === s.seat ? 'You won' : 'You lost';
    // reasons are written from the winner's side
    sub = s.winner !== null && s.winner !== s.seat ? s.reason.replace('opponent', 'you') : s.reason;
    sub = why = sub[0].toUpperCase() + sub.slice(1) + '.';
    if (s.stake) money = s.status === 'held' ? ' The payout is on hold while staff review this match.'
      : s.winner === null || s.status === 'refunded' ? ' Your stake was refunded.' : s.winner === s.seat ? ` ${usd(s.payout)} was added to your balance.` : '';
    sub += money;
  } else if (s.status === 'waiting') { main = `Waiting for ${s.names[1 - s.seat]}`; sub = ' '; }
  else {
    const mine = game().turn === s.seat;
    main = mine ? 'Your turn' : `${s.names[1 - s.seat]} to play`;
    if (s.chess) sub = s.chess.check ? (mine ? 'You are in check.' : 'Check.') : `You play ${s.seat ? 'black' : 'white'}.`;
    if (s.chess?.drawOffer === s.seat) sub = 'You offered a draw.';
    if (s.chess && s.chess.drawOffer === 1 - s.seat) sub = 'Draw offered. Move to decline it.';
    if (s.ludo) {
      const l = s.ludo.last;
      if (mine && s.ludo.phase === 'move') sub = `You rolled ${s.ludo.die}. Tap a token to move it.`;
      else if (mine) sub = l?.seat === s.seat && l.die ? `${l.note ? l.note + '. ' : ''}Tap the dice to roll again.` : s.ludo.tokens[s.seat].every((p) => p < 0) ? 'Tap the dice. You need a 6 to bring a token out.' : 'Tap the dice to roll.';
      else if (l) sub = `${l.seat === s.seat ? 'You' : s.names[l.seat]} rolled ${l.die}. ${l.note ? l.note + '.' : ''}`;
    }
  }
  if (s.game === 'chess' && !over() && chess.reviewing()) sub = 'You are looking at an earlier move. Tap the board to go back.';
  $('status').replaceChildren(main, el('small', '', sub));
  return { main, why, money: money.trim() };
}

function controls() {
  const box = $('controls'); const out = [];
  const add = (label, fn, cls = '', off = false) => { const b = el('button', cls, label); if (s.chess) b.prepend(icon(label === 'Resign' ? 'flag' : 'half')); b.onclick = fn; b.disabled = off; b.dataset.id = 'c' + (label === 'Resign' ? label : 'main'); out.push(b); };
  if (s.status === 'active') {
    if (s.ludo) add(isMuted() ? 'Sound off' : 'Sound on', () => { setMuted(!isMuted()); controls(); });
    if (s.chess) add(s.chess.drawOffer === 1 - s.seat ? 'Accept draw' : s.chess.drawOffer === s.seat ? 'Draw offered' : 'Offer draw', () => send({ t: 'draw' }), s.chess.drawOffer === 1 - s.seat ? 'primary' : '', s.chess.drawOffer === s.seat);
    add('Resign', async () => { if (await ask(s.stake ? `Resign and lose your ${usd(s.stake)} stake?` : 'Resign this match?', [{ label: 'Keep playing', value: '', primary: true }, { label: 'Resign', value: 'y' }]) === 'y') send({ t: 'resign' }); });
  }
  box.replaceChildren(...out);
}

async function fairness() {
  $('fair').hidden = s.game !== 'ludo';
  if (s.game !== 'ludo') return;
  const p = (label, v) => { const x = el('p', '', label + ' '); x.append(el('code', '', v)); return x; };
  const parts = [el('p', '', 'The server committed to its dice seed before you joined. Your browsers then added their own random seeds, so nobody can choose the rolls.'), p('Seed hash:', s.seedHash)];
  if (s.seeds?.client0 && s.seeds.client1) {
    parts.push(p('Server seed:', s.seeds.server), p('Player seeds:', `${s.seeds.client0} / ${s.seeds.client1}`));
    if (crypto.subtle) {
      const h = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s.seeds.server))));
      parts.push(el('p', '', h === s.seedHash ? 'Checked in your browser: the server seed matches the hash.' : 'WARNING: the server seed does not match the hash.'));
    }
  } else parts.push(el('p', '', 'The server seed is shown here when the match ends.'));
  $('fairbody').replaceChildren(...parts);
}

/* ---------- chess ---------- */

const chess = makeChess({ board: $('board'), log: $('log'), nav: $('nav'), send, redraw: () => render() });

/* ---------- ludo ---------- */

const dice = [makeDie(0), makeDie(1)];
const queue = [];
let animating = false, autoFor = -1, rolling = false;
for (const d of dice) d.el.onclick = roll;
function roll() {
  if (!canRoll()) return;
  rolling = true; dice[s.seat].el.classList.add('shake'); send({ t: 'roll' }); diceState();
  setTimeout(() => { if (rolling) { rolling = false; dice[s.seat].el.classList.remove('shake'); diceState(); } }, 4000); // the answer got lost
}
const canRoll = () => !!s?.ludo && !over() && !animating && !rolling && s.status === 'active' && s.ludo.turn === s.seat && s.ludo.phase === 'roll';
function diceState() {
  dice.forEach((d, seat) => {
    const mine = seat === s.seat;
    d.el.disabled = !mine || !canRoll();
    d.el.classList.toggle('ready', mine && canRoll());
    d.el.classList.toggle('idle', !!s.ludo && s.ludo.turn !== seat && !d.el.classList.contains('rolling'));
    d.el.setAttribute('aria-label', mine && canRoll() ? 'Roll the dice' : `${mine ? 'Your' : `${s.names[seat]}'s`} dice: ${d.el.dataset.n}`);
  });
}
function ludo() {
  const l = s.ludo ?? { tokens: [[-1, -1, -1, -1], [-1, -1, -1, -1]], legal: [] };
  drawLudo($('board'), s.seat, l.tokens, animating ? [] : l.legal, (token) => { if (!animating) send({ t: 'token', token }); });
  if (l.last) dice[l.last.seat].set(l.last.die);
  diceState();
}

/** Shows each server update as it would happen on a table: the dice first, then the token. */
async function pump() {
  if (animating) return;
  animating = true;
  while (queue.length) {
    const next = queue.shift(), a = s?.id === next.id ? s.ludo : null, b = next.ludo;
    const steps = a && b ? b.rolls - a.rolls : 9;
    s = next;
    // Skip the show after a reconnect, in a hidden tab, or when far behind.
    if (steps > 1 || document.hidden || queue.length > 5) { render(); continue; }
    if (steps === 1) {
      rolling = false;
      say(`${who(b.last.seat)} rolled…`);
      await dice[b.last.seat].roll(b.last.die);
      if (b.last.note) { say(`${who(b.last.seat)} rolled ${b.last.die}`, b.last.note + '.'); await new Promise((ok) => setTimeout(ok, 900)); }
    } else await moveTokens(s.seat, a.tokens, b.tokens);
    if (over() && s.winner === s.seat) play('home');
    render();
  }
  animating = false;
  render();
  autoMove();
}
const who = (seat) => (seat === s.seat ? 'You' : s.names[seat]);
const say = (main, sub = '') => $('status').replaceChildren(main, el('small', '', sub || '\u00a0'));
/** With only one real choice there is nothing to decide, so the token moves by itself. */
function autoMove() {
  const l = s.ludo;
  if (!l?.legal.length || over() || autoFor === l.rolls || new Set(l.legal.map((i) => l.tokens[s.seat][i])).size > 1) return;
  autoFor = l.rolls;
  setTimeout(() => { if (s.ludo?.rolls === l.rolls && s.ludo.phase === 'move') send({ t: 'token', token: l.legal[0] }); }, 250);
}
document.addEventListener('keydown', (e) => { if (e.key === ' ' && e.target === document.body && canRoll()) { e.preventDefault(); roll(); } });

/* ---------- start ---------- */

const key = decodeURIComponent(location.hash.slice(1));
if (key) { history.replaceState(null, '', location.pathname); $('key').value = key; signIn(key); } else connect();
