import { isMuted, play, setMuted } from './ludo.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const NAMES = { p: 'pawn', r: 'rook', n: 'knight', b: 'bishop', q: 'queen', k: 'king' };
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const ICONS = {
  first: 'M6 5v14M19 5l-9 7 9 7z', prev: 'M16 5l-9 7 9 7z', next: 'M8 5l9 7-9 7z', last: 'M18 5v14M5 5l9 7-9 7z',
  flip: 'M7 20V5M7 5L3 9M7 5l4 4M17 4v15M17 19l-4-4M17 19l4-4', loud: 'M4 9v6h4l5 4V5L8 9zM16 9c1.500 1.800 1.500 4.200 0 6M18.500 6.500c3 3.200 3 7.800 0 11', mute: 'M4 9v6h4l5 4V5L8 9zM16 9.500l5 5M21 9.500l-5 5',
  flag: 'M5 21V4M5 4h13l-3 4.500L18 13H5', half: 'M7 4v7M5 5.500L7 4M17 4L7 20M14 15c0-3 5-3 5 0 0 2-5 3-5 5h5',
};
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'ico'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICONS[name]); s.append(p);
  return s;
}
const white = (pc) => pc === pc.toUpperCase();
const file = (pc) => `pieces/${white(pc) ? 'w' : 'b'}${pc.toUpperCase()}.svg`;
const image = (pc) => { const i = el('img'); i.src = file(pc); i.alt = ''; i.draggable = false; return i; };
const parse = (fen) => {
  const m = new Map();
  fen.split(' ')[0].split('/').forEach((r, y) => { let x = 0; for (const c of r) if (c > '0' && c < '9') x += +c; else m.set('abcdefgh'[x++] + (8 - y), c); });
  return m;
};
/** Captured pieces of one colour, cheapest first, and how many points that side is ahead. */
export function material(fen, seat) {
  const now = {}; let lead = 0;
  for (const pc of parse(fen).values()) { now[pc] = (now[pc] ?? 0) + 1; lead += (VALUE[pc.toLowerCase()] ?? 0) * (white(pc) === (seat === 0) ? 1 : -1); }
  const gone = [...'pnbrq'].flatMap((t) => { const pc = seat === 0 ? t : t.toUpperCase(); return Array(Math.max(0, { p: 8, q: 1 }[t] ?? 2) - Math.min({ p: 8, q: 1 }[t] ?? 2, now[pc] ?? 0)).fill(pc); });
  return { gone, lead };
}

/** The chess screen: board, move list, review buttons and result card. */
export function makeChess({ board, log, nav, send, redraw }) {
  let s = null, seen = '', ply = 0, flipped = false, picked = null, pending = false, heard = -1, drag = null, promo = null, closed = '', endTimer;
  const squares = el('div', 'squares'), layer = el('div', 'pieces'), root = el('div', 'chess'), pieces = new Map(), cells = new Map();
  root.append(squares, layer);
  for (const c of 'PNBRQKpnbrqk') new Image().src = file(c); // so a promotion never flashes

  const bottom = () => (flipped ? 1 - s.seat : s.seat);
  const spot = (sq) => { const x = sq.charCodeAt(0) - 97, y = 8 - sq[1]; return bottom() ? [7 - x, 7 - y] : [x, y]; };
  const put = (e, sq) => { const [x, y] = spot(sq); e.style.transform = `translate(${x * 100}%, ${y * 100}%)`; };
  const plies = () => s.chess?.plies ?? [];
  const live = () => ply === plies().length;
  const fenAt = (n) => (n ? plies()[n - 1][2] : START);
  const over = () => s.winner !== null || !!s.reason;
  const legal = () => (live() && !pending && !over() ? s.chess?.legal ?? [] : []);
  const targets = () => legal().filter((m) => m.from === picked).map((m) => m.to);

  function build() {
    cells.clear(); squares.replaceChildren();
    for (let i = 0; i < 64; i++) {
      const k = bottom() ? 63 - i : i, r = k >> 3, f = k & 7, sq = 'abcdefgh'[f] + (8 - r), b = el('button', 'sq' + ((r + f) % 2 ? ' dark' : ''));
      b.dataset.id = sq;
      if (i % 8 === 0) b.append(el('span', 'co', 8 - r));
      if (i >= 56) b.append(el('span', 'co file', 'abcdefgh'[f]));
      b.onclick = (e) => { if (e.detail === 0) tap(sq); }; // keyboard; the mouse and touch are handled below
      squares.append(b); cells.set(sq, b);
    }
    for (const [sq, p] of pieces) put(p.el, sq);
  }

  /** Moves the pieces that changed place, so every step slides like on a real board. */
  function place(fen, hint) {
    const next = parse(fen), old = new Map(), fresh = new Map();
    for (const [sq, p] of pieces) if (next.get(sq) !== p.pc) { old.set(sq, p); pieces.delete(sq); }
    for (const [sq, pc] of next) if (!pieces.has(sq)) fresh.set(sq, pc);
    const go = (from, to) => { const p = old.get(from), pc = fresh.get(to); old.delete(from); fresh.delete(to); if (p.pc !== pc) { p.pc = pc; p.el.firstChild.src = file(pc); } pieces.set(to, p); put(p.el, to); };
    if (hint && old.has(hint[0]) && fresh.has(hint[1]) && white(old.get(hint[0]).pc) === white(fresh.get(hint[1]))) go(hint[0], hint[1]);
    for (const [to, pc] of [...fresh]) {
      const far = (q) => Math.abs(q.charCodeAt(0) - to.charCodeAt(0)) + Math.abs(q[1] - to[1]);
      const from = [...old].filter(([, p]) => p.pc === pc).map(([q]) => q).sort((a, b) => far(a) - far(b))[0];
      if (from) go(from, to);
    }
    for (const p of old.values()) p.el.remove();
    for (const [sq, pc] of fresh) { const e = el('div', 'pc'); e.append(image(pc)); put(e, sq); layer.append(e); pieces.set(sq, { pc, el: e }); }
  }

  function paint() {
    const last = pending || (ply ? plies()[ply - 1] : null), san = ply ? s.chess.san[ply - 1] : '', to = new Set(targets());
    const can = new Set(legal().map((m) => m.from)), checked = !pending && /[+#]/.test(san) ? (ply % 2 ? 'k' : 'K') : '';
    for (const [sq, b] of cells) {
      const pc = pieces.get(sq)?.pc;
      b.classList.toggle('last', !!last && (last[0] === sq || last[1] === sq)); b.classList.toggle('sel', sq === picked);
      b.classList.toggle('to', to.has(sq)); b.classList.toggle('full', to.has(sq) && !!pc);
      b.classList.toggle('check', !!checked && pc === checked); b.classList.toggle('can', can.has(sq));
      b.setAttribute('aria-label', `${sq}${pc ? `, ${white(pc) ? 'white' : 'black'} ${NAMES[pc.toLowerCase()]}` : ''}${to.has(sq) ? ', can move here' : ''}`);
    }
  }

  /* ---------- moving ---------- */

  async function move(from, to) {
    let promotion;
    if (legal().some((m) => m.from === from && m.to === to && m.promotion)) { promotion = await choose(to); if (!promotion || !legal().some((m) => m.from === from && m.to === to)) { picked = null; settle(from); return paint(); } }
    const p = pieces.get(from), taken = pieces.get(to);
    if (!p) return;
    // Show it at once. If the server refuses, its answer puts everything back.
    taken?.el.remove(); pieces.delete(from); pieces.set(to, p); put(p.el, to);
    if (promotion) { p.pc = s.seat === 0 ? promotion.toUpperCase() : promotion; p.el.firstChild.src = file(p.pc); }
    pending = [from, to]; picked = null; heard = plies().length + 1; play(taken ? 'take' : 'move');
    send({ t: 'move', from, to, promotion }); paint();
  }
  const settle = (sq) => { const p = pieces.get(sq); if (p) put(p.el, sq); };

  /** Promotion menu on the board, over the square the pawn reaches. */
  function choose(sq) {
    promo?.(null);
    return new Promise((done) => {
      const [x, y] = spot(sq), box = el('div', 'promo'), veil = el('div', 'veil');
      const end = (v) => { veil.remove(); promo = null; done(v); };
      // The tap that opened the menu still sends a click. Only react to a press that began on the menu, or to the keyboard.
      let armed = false; veil.onpointerdown = () => { armed = true; };
      promo = end;
      for (const t of ['q', 'n', 'r', 'b']) { const b = el('button'); b.append(image(s.seat === 0 ? t.toUpperCase() : t)); b.setAttribute('aria-label', NAMES[t]); b.onclick = (e) => { e.stopPropagation(); if (armed || e.detail === 0) end(t); }; box.append(b); }
      box.style.left = `${x * 12.5}%`; box.style[y ? 'bottom' : 'top'] = '0'; box.classList.toggle('up', y > 0);
      veil.onclick = () => armed && end(null); veil.append(box); root.append(veil); box.firstChild.focus();
    });
  }
  function tap(sq) {
    if (!live()) return go(plies().length);
    if (picked && targets().includes(sq)) return move(picked, sq);
    picked = picked !== sq && legal().some((m) => m.from === sq) ? sq : null;
    paint();
  }

  const at = (e) => {
    const r = squares.getBoundingClientRect(), x = Math.floor((e.clientX - r.left) / r.width * 8), y = Math.floor((e.clientY - r.top) / r.height * 8);
    return x < 0 || y < 0 || x > 7 || y > 7 ? null : squares.children[y * 8 + x].dataset.id;
  };
  const drop = () => { if (!drag) return; drag.p.el.classList.remove('drag'); cells.get(drag.over)?.classList.remove('over'); drag = null; };
  squares.addEventListener('pointerdown', (e) => {
    if (e.button || drag) return;
    const sq = at(e);
    if (!sq) return;
    if (!live() || (picked && targets().includes(sq)) || !legal().some((m) => m.from === sq)) return tap(sq);
    drag = { sq, p: pieces.get(sq), x: e.clientX, y: e.clientY, again: picked === sq, moved: false, over: null };
    picked = sq; squares.setPointerCapture(e.pointerId); paint();
  });
  squares.addEventListener('pointermove', (e) => {
    if (!drag || (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5)) return;
    const r = squares.getBoundingClientRect(), w = r.width / 8, over = at(e);
    drag.moved = true; drag.p.el.classList.add('drag');
    drag.p.el.style.transform = `translate(${e.clientX - r.left - w / 2}px, ${e.clientY - r.top - w / 2}px)`;
    if (over !== drag.over) { cells.get(drag.over)?.classList.remove('over'); cells.get(over)?.classList.add('over'); drag.over = over; }
  });
  squares.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const { sq, moved, again } = drag, to = at(e);
    if (moved && to && targets().includes(to)) { const p = drag.p; p.el.classList.add('snap'); put(p.el, to); drop(); requestAnimationFrame(() => p.el.classList.remove('snap')); return move(sq, to); }
    drop(); settle(sq);
    if (!moved && again) picked = null;
    paint();
  });
  squares.addEventListener('pointercancel', () => { if (!drag) return; const { sq } = drag; drop(); settle(sq); });

  /* ---------- review ---------- */

  function go(n) {
    n = Math.max(0, Math.min(plies().length, n));
    if (n === ply || pending) return;
    const step = n - ply, m = step === 1 ? plies()[n - 1] : step === -1 ? plies()[ply - 1] : null;
    ply = n; picked = null; promo?.(null);
    place(fenAt(n), m && (step > 0 ? m : [m[1], m[0]]));
    if (step === 1) sound();
    redraw();
  }
  const sound = () => { const san = s.chess.san[ply - 1] ?? ''; play(/[+#]/.test(san) ? 'check' : san.includes('x') ? 'take' : 'move'); };
  document.addEventListener('keydown', (e) => {
    if (s?.game !== 'chess' || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || e.target.matches?.('input')) return;
    const to = { ArrowLeft: ply - 1, ArrowRight: ply + 1, Home: 0, End: plies().length }[e.key];
    if (to !== undefined) { e.preventDefault(); go(to); }
    if (e.key === 'Escape') { if (promo) promo(null); else { closeEnd(); picked = null; paint(); } }
  });

  function list() {
    const san = s.chess?.san ?? [];
    const cell = (i) => { if (i >= san.length) return el('span'); const b = el('button', i + 1 === ply ? 'on' : '', san[i]); b.onclick = () => go(i + 1); if (i + 1 === ply) b.setAttribute('aria-current', 'true'); return b; };
    log.replaceChildren(...Array.from({ length: Math.ceil(san.length / 2) }, (_, i) => { const li = el('li'); li.append(el('span', '', `${i + 1}.`), cell(i * 2), cell(i * 2 + 1)); return li; }));
    if (over() && san.length) log.append(el('li', 'score', s.winner === null ? (s.status === 'refunded' ? 'Cancelled' : '½-½') : s.winner ? '0-1' : '1-0'));
    if (!san.length) log.append(el('li', 'score', 'No moves yet'));
    const on = log.querySelector('.on');
    if (on) { const a = on.getBoundingClientRect(), b = log.getBoundingClientRect(); log.scrollTop += a.top - b.top - b.height / 2; log.scrollLeft += a.left - b.left - b.width / 2; }
  }
  function buttons() {
    const add = (name, label, fn, off) => { const b = el('button'); b.append(icon(name)); b.title = label; b.setAttribute('aria-label', label); b.disabled = !!off; b.dataset.id = 'n' + name.replace('mute', 'loud'); b.onclick = fn; return b; };
    const n = plies().length;
    nav.replaceChildren(add('first', 'First move', () => go(0), !ply), add('prev', 'Previous move', () => go(ply - 1), !ply), add('next', 'Next move', () => go(ply + 1), ply >= n), add('last', 'Last move', () => go(n), ply >= n),
      add('flip', 'Turn the board', () => { flipped = !flipped; build(); redraw(); }), add(isMuted() ? 'mute' : 'loud', isMuted() ? 'Turn sound on' : 'Turn sound off', () => { setMuted(!isMuted()); redraw(); }));
  }

  /* ---------- result ---------- */

  const closeEnd = () => { const e = root.querySelector('.end'); if (e) { closed = s.id; e.remove(); } };
  function end(text) {
    root.querySelector('.end')?.remove();
    if (!over() || closed === s.id) return;
    const won = s.winner === s.seat, card = el('div', `end ${won ? 'won' : s.winner === null ? 'even' : 'lost'}`), sides = el('div', 'sides'), acts = el('div', 'acts');
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', text.main);
    for (const seat of [s.seat, 1 - s.seat]) { const d = el('div', seat === s.winner ? 'winner' : ''); d.append(avatar(s.names[seat], seat), el('span', '', s.names[seat])); sides.append(d); }
    sides.insertBefore(el('b', '', s.winner === null ? (s.status === 'refunded' ? '–' : '½-½') : won ? '1-0' : '0-1'), sides.lastChild);
    const head = el('div', 'head'); head.append(el('strong', '', text.main), el('span', '', text.why));
    const review = el('button', 'primary', 'Review game'), shut = el('button', '', 'Close');
    review.onclick = () => { closeEnd(); go(0); }; shut.onclick = closeEnd;
    acts.append(...(plies().length ? [review] : []), shut);
    card.append(head, sides, ...(text.money ? [el('p', '', text.money)] : []), acts); root.append(card);
  }

  return {
    bottom, go,
    fen: () => fenAt(ply),
    reviewing: () => !live(),
    /** Called for every server update. */
    update(next) {
      const first = s?.id !== next.id, before = first ? 0 : plies().length;
      s = next;
      if (board.firstChild !== root) board.replaceChildren(root);
      if (first) { pieces.clear(); layer.replaceChildren(); flipped = false; closed = ''; heard = plies().length; ply = 0; pending = false; build(); }
      const n = plies().length, state = `${n}|${s.status}|${s.chess?.drawOffer}`;
      if (n !== before || first || pending) {
        if (drag) drop();
        promo?.(null); picked = null; pending = false;
        const m = n - before === 1 ? plies()[n - 1] : null;
        ply = n; place(fenAt(n), m); for (const [sq, p] of pieces) put(p.el, sq);
        if (m && heard < n) sound();
        heard = Math.max(heard, n);
      }
      if (over() && seen && !/^\d+\|(settled|held|refunded)/.test(seen)) play('end');
      seen = state;
    },
    draw(text) {
      paint(); list(); buttons(); clearTimeout(endTimer);
      if (root.querySelector('.end') || !over()) end(text); else endTimer = setTimeout(() => end(text), 700);
    },
  };
}
export function avatar(name, seat) { const a = el('span', `avatar ${seat ? 'black' : 'white'}`, [...(name.trim() || '?')][0].toUpperCase()); a.setAttribute('aria-hidden', 'true'); return a; }
export function captured(fen, seat) {
  const { gone, lead } = material(fen, seat), box = el('span', 'taken');
  gone.forEach((pc, i) => { const im = image(pc); if (i && gone[i - 1] !== pc) im.className = 'gap'; box.append(im); });
  if (lead > 0) box.append(el('span', 'lead', `+${lead}`));
  return box;
}
