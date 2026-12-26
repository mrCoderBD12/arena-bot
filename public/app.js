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
    if (d.game === 'ludo') { queue.push(d); pump(); } else s = d;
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
  $('meta').textContent = `${s.game === 'chess' ? 'Chess' : 'Ludo'} · ${s.stake ? `winner gets ${usd(s.payout)}` : 'free practice'}`;
  player($('foe'), 1 - s.seat); player($('me'), s.seat);
  const keepFocus = document.activeElement?.dataset?.id;
  if (s.game === 'chess') chess(); else ludo();
  if (keepFocus) document.querySelector(`[data-id="${keepFocus}"]`)?.focus();
  status(); controls(); log(); fairness(); clocks();
}

function player(box, seat) {
  const sw = el('span', 'swatch');
  sw.style.background = s.game === 'chess' ? (seat ? '#14251f' : '#fff') : COLOUR[seat];
  const note = seat === s.seat ? 'you' : !s.online[seat] && !over() ? 'offline' : '';
  const home = s.ludo ? `${s.ludo.tokens[seat].filter((p) => p === 56).length} of 4 home` : '';
  const text = el('span', 'who'); text.append(el('span', 'name', s.names[seat]), el('span', 'note', [note, home].filter(Boolean).join(', ')));
  box.replaceChildren(sw, text, el('span', 'clock'), ...(s.game === 'ludo' ? [dice[seat].el] : []));
  box.classList.toggle('ludo', s.game === 'ludo');
  box.classList.toggle('turn', !!game() && !over() && game().turn === seat);
}

function clocks() {
  if (!s) return;
  const now = Date.now() + skew;
  for (const [box, seat] of [[$('foe'), 1 - s.seat], [$('me'), s.seat]]) {
    const c = box.querySelector('.clock'); const g = game();
    if (!c) continue;
    const live = g && !over() && g.turn === seat;
    let ms = null;
    if (s.chess) ms = s.chess.clocks[seat] - (live ? now - s.chess.turnAt : 0);
    else if (live) ms = s.ludo.turnMs - (now - s.ludo.turnAt);
    c.hidden = ms === null;
    if (ms === null) continue;
    const sec = Math.max(0, Math.ceil(ms / 1000));
    c.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    box.classList.toggle('low', live && sec <= (s.chess ? 20 : 7));
  }
  if (s.status === 'waiting') {
    const left = Math.max(0, Math.ceil((s.joinBy - now) / 60000));
    const t = $('status').querySelector('small'); if (t) t.textContent = `Stakes are refunded if they do not join within ${left} min.`;
  }
}
setInterval(clocks, 200);

function status() {
  let main, sub = '';
  if (over()) {
    main = s.winner === null ? (s.status === 'refunded' ? 'Match cancelled' : 'Draw') : s.winner === s.seat ? 'You won' : 'You lost';
    // reasons are written from the winner's side
    sub = s.winner !== null && s.winner !== s.seat ? s.reason.replace('opponent', 'you') : s.reason;
    sub = sub[0].toUpperCase() + sub.slice(1) + '.';
    if (s.stake) sub += s.status === 'held' ? ' The payout is on hold while staff review this match.'
      : s.winner === null || s.status === 'refunded' ? ' Your stake was refunded.' : s.winner === s.seat ? ` ${usd(s.payout)} was added to your balance.` : '';
  } else if (s.status === 'waiting') { main = `Waiting for ${s.names[1 - s.seat]}`; sub = ' '; }
  else {
    const mine = game().turn === s.seat;
    main = mine ? 'Your turn' : `${s.names[1 - s.seat]} to play`;
    if (s.chess?.check) sub = mine ? 'You are in check.' : 'Check.';
    if (s.chess && s.chess.drawOffer === 1 - s.seat) sub = 'Your opponent offers a draw.';
    if (s.ludo) {
      const l = s.ludo.last;
      if (mine && s.ludo.phase === 'move') sub = `You rolled ${s.ludo.die}. Tap a token to move it.`;
      else if (mine) sub = l?.seat === s.seat && l.die ? `${l.note ? l.note + '. ' : ''}Tap the dice to roll again.` : s.ludo.tokens[s.seat].every((p) => p < 0) ? 'Tap the dice. You need a 6 to bring a token out.' : 'Tap the dice to roll.';
      else if (l) sub = `${l.seat === s.seat ? 'You' : s.names[l.seat]} rolled ${l.die}. ${l.note ? l.note + '.' : ''}`;
    }
  }
  $('status').replaceChildren(main, el('small', '', sub));
}

function controls() {
  const box = $('controls'); const out = [];
  const add = (label, fn, cls = '', off = false) => { const b = el('button', cls, label); b.onclick = fn; b.disabled = off; b.dataset.id = 'c' + label.split(' ')[0]; out.push(b); };
  if (s.status === 'active') {
    if (s.ludo) add(isMuted() ? 'Sound off' : 'Sound on', () => { setMuted(!isMuted()); controls(); });
    if (s.chess) add(s.chess.drawOffer === 1 - s.seat ? 'Accept draw' : s.chess.drawOffer === s.seat ? 'Draw offered' : 'Offer draw', () => send({ t: 'draw' }), s.chess.drawOffer === 1 - s.seat ? 'primary' : '', s.chess.drawOffer === s.seat);
    add('Resign', async () => { if (await ask(s.stake ? `Resign and lose your ${usd(s.stake)} stake?` : 'Resign this match?', [{ label: 'Keep playing', value: '', primary: true }, { label: 'Resign', value: 'y' }]) === 'y') send({ t: 'resign' }); });
  }
  box.replaceChildren(...out);
}

function log() {
  const box = $('log'); const m = s.chess?.san ?? [];
  if (box.dataset.n === String(m.length)) return;
  box.dataset.n = m.length;
  box.replaceChildren(...Array.from({ length: Math.ceil(m.length / 2) }, (_, i) => {
    const li = el('li'); li.append(el('span', '', `${i + 1}.`), el('span', '', m[i * 2]), el('span', '', m[i * 2 + 1] ?? '')); return li;
  }));
  box.scrollTop = box.scrollHeight;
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

const PIECES = {
  p: ['M22.5 9a5.5 5.5 0 0 0-3.6 9.7c-3 1.7-4.6 4.6-4.6 7.8h4.2c-.4 4-2.6 6.500-6 8.500V39h20v-4c-3.400-2-5.600-4.500-6-8.500h4.200c0-3.200-1.600-6.100-4.600-7.800A5.500 5.500 0 0 0 22.500 9z'],
  r: ['M11 8h5v4h4V8h5v4h4V8h5v9l-4 3v11l3 3v5H12v-5l3-3V20l-4-3z', 'M15 20h15M15 31h15'],
  b: ['M22.500 5a3 3 0 0 0-1.800 5.400C16 14 12.500 18.500 12.500 23.500c0 3 1.500 5.500 4 7L15 34h-4v5h23v-5h-4l-1.500-3.500c2.500-1.500 4-4 4-7 0-5-3.500-9.500-8.200-13.100A3 3 0 0 0 22.500 5z', 'M22.500 16v9M18.500 20h8M16.500 30.500h12'],
  n: ['M20 7l2 4c8 1 13 8 13 19v9H13v-4c0-6 8-8 8-14l-5 3-3 4-4-2-1-4 6-9 2-5z', 'M17 16.500h.8M27 15c3 3 4.500 8 4.500 15'],
  q: ['M8 12l6 9 2-12 6.500 11L29 9l2 12 6-9-3 19v8H11v-8z', 'M11.500 31h22M12 35h21'],
  k: ['M21 4h3v3h3v3h-3v4c5-3 12-1 12 6 0 5-3 8-4 11v8H13v-8c-1-3-4-6-4-11 0-7 7-9 12-6v-4h-3V7h3z', 'M13 31h19M13 35h19M22.500 15v12'],
};
function piece(type, white) {
  const [shape, lines] = PIECES[type];
  const g = svg('svg', { viewBox: '0 0 45 45', 'aria-hidden': 'true' }, svg('path', { d: shape, fill: white ? '#fffdf4' : '#22302a', stroke: white ? '#22302a' : '#0b1410', 'stroke-width': 1.7, 'stroke-linejoin': 'round' }));
  if (lines) g.append(svg('path', { d: lines, fill: 'none', stroke: white ? '#22302a' : '#e9e4d0', 'stroke-width': 1.6, 'stroke-linecap': 'round' }));
  return g;
}
const NAMES = { p: 'pawn', r: 'rook', n: 'knight', b: 'bishop', q: 'queen', k: 'king' };

function chess() {
  const c = s.chess ?? { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w', legal: [], last: null, turn: 0 };
  const grid = c.fen.split(' ')[0].split('/').map((r) => r.replace(/\d/g, (d) => ' '.repeat(d)));
  if (!c.legal.some((m) => m.from === picked)) picked = null;
  const targets = new Set(c.legal.filter((m) => m.from === picked).map((m) => m.to));
  const box = el('div', 'chess');
  for (let i = 0; i < 64; i++) {
    const k = s.seat ? 63 - i : i, r = k >> 3, f = k & 7, sq = 'abcdefgh'[f] + (8 - r), p = grid[r][f];
    const b = el('button', 'sq' + ((r + f) % 2 ? ' dark' : ''));
    b.dataset.id = sq;
    const white = p !== ' ' && p === p.toUpperCase();
    b.setAttribute('aria-label', p === ' ' ? sq : `${sq}, ${white ? 'white' : 'black'} ${NAMES[p.toLowerCase()]}`);
    if (p !== ' ') b.append(piece(p.toLowerCase(), white));
    if (c.last?.includes(sq)) b.classList.add('last');
    if (sq === picked) b.classList.add('sel');
    if (c.check && p.toLowerCase() === 'k' && white === (c.turn === 0)) b.classList.add('check');
    if (targets.has(sq)) b.classList.add('to', ...(p === ' ' ? [] : ['full']));
    if (i % 8 === 0) b.append(el('span', 'co', 8 - r));
    if (i >= 56) b.append(el('span', 'co file', 'abcdefgh'[f]));
    b.onclick = () => tap(sq, targets);
    box.append(b);
  }
  $('board').replaceChildren(box);
}
async function tap(sq, targets) {
  const legal = s.chess?.legal ?? [];
  if (picked && targets.has(sq)) {
    const from = picked; picked = null;
    let promotion;
    if (legal.some((m) => m.from === from && m.to === sq && m.promotion)) {
      promotion = await ask('Promote to', ['q', 'r', 'b', 'n'].map((t) => ({ label: NAMES[t], value: t, icon: piece(t, s.seat === 0) })));
      if (!promotion) return render();
    }
    return send({ t: 'move', from, to: sq, promotion });
  }
  picked = legal.some((m) => m.from === sq) && picked !== sq ? sq : null;
  render();
}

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
