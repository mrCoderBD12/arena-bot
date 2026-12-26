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
    if (d.t === 'error') return toast(d.message);
    retry = 0; s = d; skew = d.now - Date.now();
    if (s.status === 'waiting' && !s.ready[s.seat]) send({ t: 'join', clientSeed: hex(crypto.getRandomValues(new Uint8Array(16))) });
    render();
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
  sw.style.background = s.game === 'chess' ? (seat ? '#14251f' : '#fff') : (seat ? 'var(--blue)' : 'var(--red)');
  const note = seat === s.seat ? 'you' : !s.online[seat] && !over() ? 'offline' : '';
  box.replaceChildren(sw, el('span', 'name', s.names[seat]), el('span', 'note', note), el('span', 'clock'));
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
      if (mine && s.ludo.phase === 'move') sub = `You rolled ${s.ludo.die}. Pick a token.`;
      else if (l) sub = `${l.seat === s.seat ? 'You' : s.names[l.seat]} rolled ${l.die}. ${l.note ? l.note + '.' : ''}`;
      else if (mine) sub = 'Roll a 6 to bring a token out.';
    }
  }
  $('status').replaceChildren(main, el('small', '', sub));
}

function controls() {
  const box = $('controls'); const out = [];
  const add = (label, fn, cls = '', off = false) => { const b = el('button', cls, label); b.onclick = fn; b.disabled = off; b.dataset.id = 'c' + label.split(' ')[0]; out.push(b); };
  if (s.status === 'active') {
    if (s.ludo) {
      const face = s.ludo.die ?? s.ludo.last?.die;
      if (face) out.push(die(face, s.ludo.last?.seat ?? 0));
      add('Roll dice', () => send({ t: 'roll' }), 'primary', !(s.ludo.turn === s.seat && s.ludo.phase === 'roll'));
    }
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

const RED = '#d9503f', BLUE = '#3f7fd0';
const line = (r, c, dr, dc, n) => Array.from({ length: n }, (_, i) => [r + dr * i, c + dc * i]);
const RING = [
  ...line(6, 1, 0, 1, 5), ...line(5, 6, -1, 0, 6), [0, 7], ...line(0, 8, 1, 0, 6), ...line(6, 9, 0, 1, 6), [7, 14],
  ...line(8, 14, 0, -1, 6), ...line(9, 8, 1, 0, 6), [14, 7], ...line(14, 6, -1, 0, 6), ...line(8, 5, 0, -1, 6), [7, 0], [6, 0],
];
const LANE = [line(7, 1, 0, 1, 6), line(7, 13, 0, -1, 6)];
const YARD = [[[2, 2], [2, 4], [4, 2], [4, 4]], [[11, 11], [11, 13], [13, 11], [13, 13]]].map((y) => y.map(([r, c]) => [r - .5, c - .5]));
const place = (seat, i, p) => (p < 0 ? YARD[seat][i] : p > 50 ? LANE[seat][p - 51] : RING[(p + seat * 26) % 52]);

function star(r, c) {
  const pts = Array.from({ length: 10 }, (_, i) => { const a = Math.PI * i / 5 - Math.PI / 2, d = i % 2 ? .15 : .36; return `${c + .5 + d * Math.cos(a)},${r + .5 + d * Math.sin(a)}`; });
  return svg('polygon', { points: pts.join(' '), fill: 'none', stroke: '#857c61', 'stroke-width': .05 });
}
function ludo() {
  const l = s.ludo ?? { tokens: [[-1, -1, -1, -1], [-1, -1, -1, -1]], legal: [] };
  const root = svg('svg', { viewBox: '0 0 15 15', role: 'group', 'aria-label': 'Ludo board' });
  const rect = (r, c, w, h, fill, extra = {}) => root.append(svg('rect', { x: c, y: r, width: w, height: h, fill, ...extra }));
  rect(0, 0, 15, 15, '#f7f3e6');
  for (const [r, c, col] of [[0, 0, RED], [9, 9, BLUE], [0, 9, '#ddd6bf'], [9, 0, '#ddd6bf']]) {
    rect(r, c, 6, 6, col);
    if (col === RED || col === BLUE) rect(r + 1, c + 1, 4, 4, '#f7f3e6', { rx: .5 });
  }
  const edge = { stroke: '#c9c2ab', 'stroke-width': .04 };
  RING.forEach(([r, c], i) => rect(r, c, 1, 1, i === 0 ? RED : i === 26 ? BLUE : '#fffdf6', edge));
  [RED, BLUE].forEach((col, k) => LANE[k].slice(0, 5).forEach(([r, c]) => rect(r, c, 1, 1, col, edge)));
  for (const i of [8, 13, 21, 34, 39, 47]) root.append(star(...RING[i]));
  rect(6, 6, 3, 3, '#ddd6bf');
  root.append(svg('polygon', { points: '6,6 7.5,7.5 6,9', fill: RED }), svg('polygon', { points: '9,6 7.5,7.5 9,9', fill: BLUE }));
  YARD.flat().forEach(([r, c]) => root.append(svg('circle', { cx: c + .5, cy: r + .5, r: .55, fill: '#e6dfc8' })));

  const stacks = new Map(), all = [];
  l.tokens.forEach((ts, seat) => ts.forEach((p, i) => {
    const pos = place(seat, i, p), k = pos.join();
    stacks.set(k, [...(stacks.get(k) ?? []), all.length]); all.push({ seat, i, p, pos, k });
  }));
  const movable = (t) => t.seat === s.seat && l.legal.includes(t.i);
  // Draw movable tokens last so they are never covered.
  for (const t of all.map((t, n) => ({ ...t, n })).sort((a, b) => movable(a) - movable(b))) {
    const st = stacks.get(t.k), n = st.indexOf(t.n), size = st.length > 1 ? .27 : .36;
    const dx = st.length > 1 ? (n % 2 ? .21 : -.21) : 0, dy = st.length > 2 ? (n > 1 ? .21 : -.21) : 0;
    const x = t.pos[1] + .5 + dx, y = t.pos[0] + .5 + dy, can = movable(t);
    const g = svg('g', { class: 'tok' + (can ? ' can' : '') });
    if (can) {
      g.append(svg('circle', { class: 'halo', cx: x, cy: y, r: size + .13, fill: '#f3c04a' }), svg('circle', { cx: x, cy: y, r: .5, fill: 'transparent' }));
      g.setAttribute('role', 'button'); g.setAttribute('tabindex', 0); g.dataset.id = 't' + t.i;
      g.setAttribute('aria-label', `Move token ${t.i + 1}, ${t.p < 0 ? 'in the yard' : `${56 - t.p} steps from home`}`);
      const go = () => send({ t: 'token', token: t.i });
      g.onclick = go; g.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
    }
    g.append(svg('circle', { cx: x, cy: y, r: size, fill: t.seat ? BLUE : RED, stroke: '#14251f', 'stroke-width': .06 }), svg('circle', { cx: x, cy: y, r: size * .5, fill: '#fff', opacity: .85 }));
    root.append(g);
  }
  $('board').replaceChildren(root);
}
function die(n, seat) {
  const d = svg('svg', { class: 'die', viewBox: '0 0 10 10', role: 'img', 'aria-label': `Dice: ${n}` }, svg('rect', { x: .3, y: .3, width: 9.4, height: 9.4, rx: 2, fill: '#fffdf4' }));
  const on = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] }[n];
  for (const k of on) d.append(svg('circle', { cx: 2.5 + (k % 3) * 2.5, cy: 2.5 + Math.floor(k / 3) * 2.5, r: .9, fill: seat ? BLUE : RED }));
  return d;
}

/* ---------- start ---------- */

const key = decodeURIComponent(location.hash.slice(1));
if (key) { history.replaceState(null, '', location.pathname); $('key').value = key; signIn(key); } else connect();
