/** The Ludo board, dice and animations. It only draws: the server decides every roll and move. */
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); e.append(...kids); return e; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/** Seat 0 is red, seat 1 yellow. Green and blue corners stay empty in a two-player match. */
export const COLOUR = ['#e2382d', '#f5b80f'];
const DEEP = ['#9c1b13', '#a87400'], GREEN = '#1f9d4d', BLUE = '#2f7be0';

/* Squares as [row, column], drawn with red's corner at the top left, then turned for each player. */
const line = (r, c, dr, dc, n) => Array.from({ length: n }, (_, i) => [r + dr * i, c + dc * i]);
const RING = [
  ...line(6, 1, 0, 1, 5), ...line(5, 6, -1, 0, 6), [0, 7], ...line(0, 8, 1, 0, 6), ...line(6, 9, 0, 1, 6), [7, 14],
  ...line(8, 14, 0, -1, 6), ...line(9, 8, 1, 0, 6), [14, 7], ...line(14, 6, -1, 0, 6), ...line(8, 5, 0, -1, 6), [7, 0], [6, 0],
];
const LANE = [line(7, 1, 0, 1, 5), line(7, 13, 0, -1, 5)];
const YARD = [[1.5, 1.5], [10.5, 10.5]].map(([r, c]) => [[r, c], [r, c + 2], [r + 2, c], [r + 2, c + 2]]);
const END = [[7, 6.25], [7, 7.75]];
/** Your own corner is always at the bottom left. */
const turn = (me, [r, c]) => (me === 0 ? [14 - c, r] : [c, 14 - r]);
const place = (me, seat, i, p) => turn(me, p < 0 ? YARD[seat][i] : p === 56 ? END[seat] : p > 50 ? LANE[seat][p - 51] : RING[(p + seat * 26) % 52]);

/* ---------- board ---------- */

function star([r, c], fill) {
  const pts = Array.from({ length: 10 }, (_, i) => { const a = Math.PI * i / 5 - Math.PI / 2, d = i % 2 ? .16 : .38; return `${c + .5 + d * Math.cos(a)},${r + .52 + d * Math.sin(a)}`; });
  return svg('polygon', { points: pts.join(' '), fill, stroke: '#6b7280', 'stroke-width': .05, 'stroke-linejoin': 'round' });
}
function board(me) {
  const g = svg('g'), edge = { stroke: '#8b93a1', 'stroke-width': .035 };
  const cell = (rc, fill) => { const [r, c] = turn(me, rc); g.append(svg('rect', { x: c, y: r, width: 1, height: 1, fill, ...edge })); };
  g.append(svg('rect', { width: 15, height: 15, fill: '#fff' }));
  // Clockwise from red's corner: red, green, yellow, blue.
  for (const [r, c, col, seat] of [[0, 0, COLOUR[0], 0], [0, 9, GREEN], [9, 9, COLOUR[1], 1], [9, 0, BLUE]]) {
    const [y, x] = turn(me, [r + 2.5, c + 2.5]).map((v) => v - 2.5);
    g.append(svg('rect', { x, y, width: 6, height: 6, fill: col }), svg('rect', { x: x + .85, y: y + .85, width: 4.3, height: 4.3, rx: .7, fill: '#fff' }));
    for (const [a, b] of [[1.5, 1.5], [1.5, 3.5], [3.5, 1.5], [3.5, 3.5]])
      g.append(svg('circle', { cx: x + b + .5, cy: y + a + .5, r: .62, fill: col, opacity: seat === undefined ? .45 : 1 }), svg('circle', { cx: x + b + .5, cy: y + a + .5, r: .46, fill: '#fff', opacity: .55 }));
  }
  RING.forEach((rc, i) => cell(rc, { 0: COLOUR[0], 13: GREEN, 26: COLOUR[1], 39: BLUE }[i] ?? '#fff'));
  LANE[0].forEach((rc) => cell(rc, COLOUR[0])); LANE[1].forEach((rc) => cell(rc, COLOUR[1]));
  line(1, 7, 1, 0, 5).forEach((rc) => cell(rc, GREEN)); line(13, 7, -1, 0, 5).forEach((rc) => cell(rc, BLUE));
  for (const i of [8, 21, 34, 47]) g.append(star(turn(me, RING[i]), '#e5e7eb'));
  for (const i of [0, 13, 26, 39]) g.append(star(turn(me, RING[i]), 'rgba(255,255,255,.55)'));
  // Middle triangles, one per colour.
  const corner = [[6, 6], [6, 9], [9, 9], [9, 6]].map(([r, c]) => { const [y, x] = turn(me, [r - .5, c - .5]); return `${x + .5},${y + .5}`; });
  [GREEN, COLOUR[1], BLUE, COLOUR[0]].forEach((col, i) => g.append(svg('polygon', { points: `${corner[i]} ${corner[(i + 1) % 4]} 7.5,7.5`, fill: col, stroke: '#fff', 'stroke-width': .05 })));
  return g;
}

/** A pin whose tip stands on the origin. */
function pin(seat) {
  return svg('g', {},
    svg('ellipse', { cx: 0, cy: .02, rx: .3, ry: .11, fill: '#000', opacity: .28 }),
    svg('path', { d: 'M0 .04C-.13-.2-.4-.42-.4-.74a.4.4 0 0 1 .8 0C.4-.42.13-.2 0 .04z', fill: COLOUR[seat], stroke: DEEP[seat], 'stroke-width': .06, 'stroke-linejoin': 'round' }),
    svg('circle', { cx: 0, cy: -.74, r: .24, fill: '#fff' }), svg('circle', { cx: 0, cy: -.74, r: .13, fill: COLOUR[seat] }));
}
const at = (g, x, y, k = 1) => g.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
const spot = ([r, c]) => [c + .5, r + .78];

let base, baseFor;
/** Draws tokens where they are. pick is called with a token number when a movable one is tapped. */
export function drawLudo(box, me, tokens, legal, pick) {
  if (baseFor !== me) { base = board(me); baseFor = me; }
  const root = svg('svg', { viewBox: '0 0 15 15', role: 'group', 'aria-label': 'Ludo board' }, base);
  const all = tokens.flatMap((ts, seat) => ts.map((p, i) => ({ seat, i, p, pos: place(me, seat, i, p), can: seat === me && legal.includes(i) })));
  const groups = Map.groupBy ? Map.groupBy(all, (t) => t.pos.join()) : all.reduce((m, t) => m.set(t.pos.join(), [...(m.get(t.pos.join()) ?? []), t]), new Map());
  for (const g of groups.values()) g.forEach((t, n) => {
    const many = g.length > 1, side = many ? (n - (g.length - 1) / 2) * Math.min(.36, .9 / g.length) : 0;
    const [x, y] = spot(t.pos); t.x = x + side; t.y = y + (many && n % 2 ? .1 : 0); t.k = many ? .74 : 1;
  });
  // Lower ones in front, and movable ones on top so they are never covered.
  for (const t of all.sort((a, b) => a.can - b.can || a.y - b.y)) {
    const g = pin(t.seat); g.id = `tok-${t.seat}-${t.i}`; g.setAttribute('class', `tok${t.can ? ' can' : ''}`); at(g, t.x, t.y, t.k);
    if (t.can) {
      g.prepend(svg('circle', { class: 'halo', cx: 0, cy: -.28, r: .62 }));
      g.append(svg('circle', { cx: 0, cy: -.4, r: .72, fill: 'transparent' })); // easy to hit with a thumb
      g.setAttribute('role', 'button'); g.setAttribute('tabindex', 0); g.dataset.id = 't' + t.i;
      g.setAttribute('aria-label', `Move token ${t.i + 1}, ${t.p < 0 ? 'in the yard' : `${56 - t.p} steps from home`}`);
      g.onclick = () => pick(t.i); g.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(t.i); } };
    }
    root.append(g);
  }
  box.replaceChildren(root);
}

function glide(g, from, to, ms, lift, k = 1) {
  return new Promise((done) => {
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, Math.max(0, now - t0) / ms), e = t * (2 - t);
      at(g, from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e - lift * 4 * t * (1 - t), k);
      if (t < 1) requestAnimationFrame(step); else done();
    };
    requestAnimationFrame(step);
  });
}
/** Walks the token that moved square by square, then sends captured ones back to their yard. */
export async function moveTokens(me, before, after) {
  const changes = after.flatMap((ts, seat) => ts.flatMap((p, i) => (p === before[seat][i] ? [] : [{ seat, i, from: before[seat][i], to: p }])));
  for (const c of changes.sort((a, b) => (a.to < 0) - (b.to < 0))) {
    const g = document.getElementById(`tok-${c.seat}-${c.i}`);
    if (!g || calm.matches) continue;
    g.parentNode.append(g); g.setAttribute('class', 'tok');
    const pos = (p) => spot(place(me, c.seat, c.i, p));
    if (c.to < 0) { play('hit'); await glide(g, pos(c.from), pos(-1), 420, 1.2); continue; }
    for (let p = c.from; p < c.to; p++) { await glide(g, pos(p), pos(p + 1), c.from < 0 ? 260 : 150, .35); play('step'); }
    if (c.to === 56) play('home');
  }
}

/* ---------- dice ---------- */

const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
// How to turn the cube so that a face looks at you.
const FACE = { 1: [0, 0], 2: [0, -90], 3: [-90, 0], 4: [90, 0], 5: [0, 90], 6: [0, 180] };
export function makeDie(seat) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'dice'; b.dataset.id = 'die' + seat;
  const cube = document.createElement('span'); cube.className = 'cube';
  for (let n = 1; n <= 6; n++) {
    const f = document.createElement('span'); f.className = `face f${n}`;
    f.append(svg('svg', { viewBox: '0 0 10 10', 'aria-hidden': 'true' }, ...PIPS[n].map((k) => svg('circle', { cx: 2.4 + (k % 3) * 2.6, cy: 2.4 + Math.floor(k / 3) * 2.6, r: n === 1 ? 1.35 : 1, fill: n === 1 ? '#d5281e' : '#1f2937' }))));
    cube.append(f);
  }
  b.append(cube);
  let spins = 0;
  const show = (n) => { const [x, y] = FACE[n]; cube.style.transform = `rotateX(${x + spins * 360}deg) rotateY(${y + spins * 720}deg)`; b.dataset.n = n; };
  show(6);
  return {
    el: b,
    set(n) { if (n && b.dataset.n !== String(n)) { cube.style.transition = 'none'; show(n); void cube.offsetWidth; cube.style.transition = ''; } },
    async roll(n) { b.classList.remove('shake'); b.classList.add('rolling'); play('dice'); spins++; void cube.offsetWidth; show(n); if (!calm.matches) await wait(760); b.classList.remove('rolling'); },
  };
}

/* ---------- sound ---------- */

let audio, muted = false;
try { muted = localStorage.getItem('muted') === '1'; } catch { /* storage is off */ }
export const isMuted = () => muted;
export const setMuted = (m) => { muted = m; try { localStorage.setItem('muted', m ? '1' : '0'); } catch { /* storage is off */ } };
export function play(kind) {
  if (muted || document.hidden || !navigator.userActivation?.hasBeenActive) return;
  audio ??= new AudioContext();
  const note = (freq, start, len, vol, type = 'triangle') => {
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + start;
    o.type = type; o.frequency.value = freq; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + len);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + len);
  };
  if (kind === 'dice') for (let i = 0; i < 6; i++) note(170 + Math.random() * 160, i * .1, .05, .09, 'square');
  // Wood on wood: a short burst of filtered noise.
  const knock = (start, freq, vol, len = .07) => {
    const n = Math.floor(audio.sampleRate * len), buf = audio.createBuffer(1, n, audio.sampleRate), d = buf.getChannelData(0), t = audio.currentTime + start;
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 4;
    const src = audio.createBufferSource(), f = audio.createBiquadFilter(), g = audio.createGain();
    src.buffer = buf; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.2; g.gain.value = vol;
    src.connect(f).connect(g).connect(audio.destination); src.start(t);
  };
  if (kind === 'move') knock(0, 900, 1.1);
  if (kind === 'take') { knock(0, 1500, 1.2); knock(.045, 700, 1.3); }
  if (kind === 'check') { knock(0, 1100, 1.1); note(880, .03, .16, .08); }
  if (kind === 'end') [392, 523, 659].forEach((f, i) => note(f, i * .12, .3, .1));
  if (kind === 'step') note(520, 0, .07, .12);
  if (kind === 'hit') { note(300, 0, .16, .16); note(150, .1, .28, .16); }
  if (kind === 'home') [523, 659, 784].forEach((f, i) => note(f, i * .1, .22, .13));
}
