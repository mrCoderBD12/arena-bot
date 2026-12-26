// Draws the emojis and banners: node assets/draw.cjs archivo.woff2 (needs Playwright). The bot uses the finished PNG files, so a server never runs this.
const { chromium } = require('playwright'), fs = require('fs'), path = require('path');
const L = '#c6ff3d', V = '#7c5cff', N = '#0a0f1e', W = '#f4f6ff', R = '#ff5468', A = '#ffb52e', S = '#c3cbe0', B = '#d98a4e';
const p = (d, f = L, x = '') => `<path d="${d}" fill="${f}" ${x}/>`;
const c = (x, y, r, f = L, e = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" ${e}/>`;
const r = (x, y, w, h, q = 4, f = L, e = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${q}" fill="${f}" ${e}/>`;
const dot = (x, y, q = 4.5, f = N) => c(x, y, q, f, 'stroke="none"');
const line = (d, col = N, w = 5) => `<path d="${d}" fill="none" stroke="${col}" stroke-width="${w}"/>`;
/** A coloured line with the navy outline that all shapes have. */
const bar = (d, col = L, w = 9) => line(d, N, w + 7) + line(d, col, w);
const num = (t, f = V) => r(6, 6, 52, 52, 14, f) + `<text x="32" y="47" text-anchor="middle" font-family="Archivo Black, Arial Black, DejaVu Sans" font-weight="900" font-size="42" fill="${W}" stroke="none">${t}</text>`;
const medal = (f, t) => p('M14 4h14l8 22H24z', V) + p('M50 4H36l-8 22h12z', V) + c(32, 41, 19, f) + `<text x="32" y="51" text-anchor="middle" font-family="DejaVu Sans" font-weight="900" font-size="27" fill="${N}" stroke="none">${t}</text>`;
const paper = (inside, f = W) => p('M12 5h28l12 12v42H12z', f) + p('M40 5v12h12z', V) + inside;
const cup = (f) => bar('M17 13H7c0 14 5 18 13 19M47 13h10c0 14-5 18-13 19', f, 5) + p('M16 6h32v18c0 11-7 18-16 18s-16-7-16-18z', f) + p('M28 41h8v8h-8z', f) + r(17, 48, 30, 11, 4, V);
const coin = (x, y, q, f = A) => c(x, y, q, f) + `<text x="${x}" y="${y + q * .5}" text-anchor="middle" font-family="DejaVu Sans" font-weight="900" font-size="${q * 1.4}" fill="${N}" stroke="none">$</text>`;
const arrow = (up, f) => p(up ? 'M32 4l17 19H39v17H25V23H15z' : 'M32 42L15 23h10V4h14v19h10z', f);
const tray = (f) => p('M5 34h12v11h30V34h12v25H5z', f);
const clock = (f = W) => c(32, 34, 25, f) + line('M32 20v15l10 6', N, 6);
const mark = (s) => // the logo without its words, in its own 600 by 600 space
  `<g stroke="none" transform="${s}"><path d="M300 67l153 88v176l-153 88-153-88V155z" fill="${L}"/><path d="M300 93l130 75v150l-130 75-130-75V168z" fill="${N}"/><path d="M300 106l119 68v138l-119 69-119-69V174z" fill="${V}"/>`
  + `<path d="M242 166h116c22 0 33 12 37 32l10 58c4 20-6 33-21 33-12 0-18-7-23-17l-10-20h-6c-3 26-14 44-32 50v15h22q10 0 10 10v12h-90v-12q0-10 10-10h22v-15c-18-6-29-24-32-50h-6l-10 20c-5 10-11 17-23 17-15 0-25-13-21-33l10-58c4-20 15-32 37-32z" fill="${L}"/>`
  + `<path d="M242 187h16v14h14v16h-14v15h-16v-15h-15v-16h15zM350 184l11 11-11 11-11-11zM350 213l11 11-11 11-11-11zM336 198l11 11-11 11-11-11zM365 198l11 11-11 11-11-11z" fill="${N}"/></g>`;

const E = {
  logo: mark('translate(-23.5 -11.5) scale(.185) translate(0 -8)'),
  yes: c(32, 32, 27) + line('M19 33l9 9 17-19', N, 8),
  close: c(32, 32, 27, R) + line('M22 22l20 20M42 22L22 42', W, 8),
  no: c(32, 32, 27, R) + r(17, 27, 30, 10, 3, W, 'stroke="none"'),
  shield: p('M32 4l24 8v18c0 15-10 25-24 30C18 55 8 45 8 30V12z', V) + p('M32 14l14 5v12c0 9-6 15-14 19z', L, 'stroke="none"'),
  trophy: cup(L),
  key: c(20, 22, 16) + dot(20, 22, 6) + p('M29 27l6-6 24 24v12H48v-7h-7v-7h-6z') + c(20, 22, 13, L, 'stroke="none"') + dot(20, 22, 6),
  deposit: tray(V) + arrow(false, L),
  withdraw: tray(V) + arrow(true, A),
  dice: r(7, 7, 50, 50, 12, W) + dot(20, 20, 5.5, V) + dot(44, 20, 5.5, V) + dot(32, 32, 5.5, V) + dot(20, 44, 5.5, V) + dot(44, 44, 5.5, V),
  wallet: p('M9 16L44 6v12H9z', L) + r(5, 15, 52, 42, 8, V) + r(38, 28, 22, 16, 6, L) + dot(47, 36, 3.5),
  drop: p('M6 25C6 12 17 4 32 4s26 8 26 21c-4-3-9-3-13 0-4-3-9-3-13 0-4-3-9-3-13 0-4-3-9-3-13 0z', L) + line('M8 26l14 14M56 26L42 40M32 26v14', N, 4) + r(18, 38, 28, 22, 4, V) + line('M18 48h28', N, 4),
  chess: p('M32 5a12 12 0 0 1 7 21.500h5v7h-5c0 7 3 11 8 15H17c5-4 8-8 8-15h-5v-7h5A12 12 0 0 1 32 5z', L) + r(12, 47, 40, 12, 5, V),
  warn: p('M32 5l28 51H4z', A, 'stroke-width="5"') + line('M32 23v15', N, 7) + dot(32, 47, 4),
  trash: r(24, 4, 16, 10, 3, S) + p('M12 18h40l-4 41H16z', S) + r(7, 11, 50, 10, 4, W) + line('M25 29l1 20M39 29l-1 20', N, 4),
  timer: r(25, 3, 14, 9, 3, L) + c(32, 37, 23, W) + line('M32 37V23', N, 6) + line('M32 37l9 5', V, 6),
  first: medal(A, 1), second: medal(S, 2), third: medal(B, 3),
  help: c(32, 32, 27, W) + p('M16 10l10 14-6 6-13-7a27 27 0 0 1 9-13zM48 10L38 24l6 6 13-7a27 27 0 0 0-9-13zM16 54l10-14-6-6-13 7a27 27 0 0 0 9 13zM48 54L38 40l6-6 13 7a27 27 0 0 1-9 13z', R, 'stroke="none"') + c(32, 32, 27, 'none') + c(32, 32, 11, N),
  play: p('M18 14h28c8 0 11 5 12 12l3 18c1 8-8 11-13 5l-6-7H22l-6 7c-5 6-14 3-13-5l3-18c1-7 4-12 12-12z', L) + line('M20 21v12M14 27h12', N, 5) + dot(40, 31, 3.5) + dot(47, 24, 3.5),
  alarm: p('M14 46V30a18 18 0 0 1 36 0v16z', R) + r(7, 45, 50, 13, 4, V) + line('M24 32a9 9 0 0 1 8-9', W, 5),
  wait: p('M15 8h34c0 14-6 18-12 24 6 6 12 10 12 24H15c0-14 6-18 12-24C21 26 15 22 15 8z', W) + p('M22 17h20c-2 5-6 9-10 12-4-3-8-7-10-12zM21 53c1-8 6-11 11-14 5 3 10 6 11 14z', V, 'stroke="none"') + r(10, 3, 44, 9, 4, L) + r(10, 52, 44, 9, 4, L),
  ticket: p('M4 16h56v10a6 6 0 0 0 0 12v10H4V38a6 6 0 0 0 0-12z', L) + line('M41 20v6M41 30v6M41 40v5', N, 4) + p('M22 23l3 6 6 1-5 4 1 7-5-3-6 3 1-7-4-4 6-1z', V, 'stroke="none"'),
  eyes: `<ellipse cx="19" cy="32" rx="14" ry="21" fill="${W}"/><ellipse cx="45" cy="32" rx="14" ry="21" fill="${W}"/>` + c(23, 36, 7.5, V, 'stroke="none"') + c(49, 36, 7.5, V, 'stroke="none"') + dot(24, 37, 3.5) + dot(50, 37, 3.5),
  stats: r(6, 32, 15, 26, 4, V) + r(24.500, 18, 15, 40, 4, W) + r(43, 6, 15, 52, 4, L),
  report: r(5, 6, 54, 52, 9, W) + line('M14 45l12-13 9 8 14-19', V, 7) + p('M39 15h15v15z', V, 'stroke="none"'),
  book: p('M4 12c10-4 20-3 28 3 8-6 18-7 28-3v41c-10-3-20-2-28 4-8-6-18-7-28-4z', W) + p('M32 15c8-6 18-7 28-3v41c-10-3-20-2-28 4z', L) + line('M12 23c5-1 9 0 13 2M12 34c5-1 9 0 13 2', V, 4),
  leave: r(8, 4, 34, 56, 5, V) + p('M8 7l20 7v46L8 57z', W) + dot(22, 36, 3) + p('M61 32L48 20v7H35v10h13v7z', L),
  test: p('M22 5h20v7h-3v14l17 27c2 4 0 7-4 7H12c-4 0-6-3-4-7l17-27V12h-3z', W) + p('M22 40h20l10 14H12z', L, 'stroke="none"') + dot(27, 48, 3, V) + dot(38, 46, 3.500, V),
  draw: c(32, 32, 27, V) + line('M19 25h26M19 39h26', W, 8),
  kill: c(32, 32, 26, W) + c(32, 32, 17, R, 'stroke="none"') + c(32, 32, 9, W, 'stroke="none"') + bar('M32 3v12M32 49v12M3 32h12M49 32h12', L, 5) + dot(32, 32, 3.5),
  pay: coin(24, 27, 21) + p('M46 31l16 16-16 14v-8H28V40h18z', L),
  search: bar('M40 40l17 17', V, 9) + c(26, 26, 21, L) + c(26, 26, 12, W),
  list: r(9, 9, 46, 51, 6, V) + r(16, 17, 32, 36, 2, W, 'stroke="none"') + r(21, 3, 22, 13, 4, L) + line('M22 27h20M22 36h20M22 45h12', N, 4),
  receipt: p('M12 4h40v55l-7-5-6 5-7-5-7 5-6-5-7 5z', W) + line('M21 17h22M21 27h22', V, 5) + line('M21 38h12', N, 5),
  recover: bar('M52 28A21 21 0 0 0 14 20M12 36a21 21 0 0 0 38 8', L, 7) + p('M5 8l19 14-19 7zM59 56L40 42l19-7z', V),
  lost: p('M32 58C10 42 4 32 4 21 4 6 24 2 32 16 40 2 60 6 60 21c0 11-6 21-28 37z', R) + line('M34 15l-8 11 12 7-8 12', N, 5),
  date: r(6, 10, 52, 49, 8, W) + p('M6 26v-8a8 8 0 0 1 8-8h36a8 8 0 0 1 8 8v8z', V) + bar('M20 6v9M44 6v9', L, 4) + dot(20, 37, 4) + dot(32, 37, 4) + dot(44, 37, 4, V) + dot(20, 49, 4) + dot(32, 49, 4),
  terms: paper(line('M20 26h24M20 36h24', N, 5) + line('M20 47h13', V, 5)),
  coin: coin(32, 32, 27),
  free: p('M27 14h30v44H7V14z', V) + r(3, 13, 58, 15, 4, L) + p('M27 13h10v46H27z', L) + p('M32 13C20 14 13 10 17 5s13 0 15 8c2-8 11-13 15-8s-3 9-15 8z', L),
  refund: p('M26 5L4 24l22 19V31h10c14 0 14 17 0 17H20v11h17c29 0 29-41-1-41H26z', A),
  freeze: bar('M32 5v54M9 18.500l46 27M55 18.500L9 45.500', '#7fd6ff', 6) + line('M25 10l7 7 7-7M25 54l7-7 7 7', '#7fd6ff', 5),
  swap: p('M40 4l20 15-20 15V25H6V13h34z', L) + p('M24 30L4 45l20 15v-9h34V39H24z', V),
  screen: r(4, 7, 56, 38, 6, V) + r(11, 14, 42, 24, 2, N, 'stroke="none"') + line('M17 20l6 6-6 6M29 32h10', L, 5) + p('M25 45h14l4 13H21z', W),
  one: num(1), two: num(2), three: num(3),
  copy: r(20, 4, 38, 42, 7, V) + r(6, 17, 38, 43, 7, W) + line('M15 30h20M15 39h20M15 48h12', N, 4),
  open: c(32, 32, 24, L) + line('M20 29a13 13 0 0 1 9-10', W, 5),
  lock: line('M19 32V20a13 13 0 0 1 26 0v12', N, 15) + line('M19 32V20a13 13 0 0 1 26 0v12', S, 7) + r(9, 28, 46, 32, 7, V) + dot(32, 41, 5, W) + line('M32 42v9', W, 5),
  clock: clock(),
  edit: p('M44 5l15 15-36 36-19 4 4-19z', L) + p('M44 5l15 15-8 8-15-15z', V) + p('M4 60l3-12 9 9z', N, 'stroke="none"'),
  photo: p('M22 8h20l5 9h13v41H4V17h13z', V) + c(32, 37, 15, W) + c(32, 37, 7, L),
  finish: bar('M12 5v55', S, 5) + p('M14 7h45v32H14z', W) + p('M14 7h11v11H14zM36 7h12v11H36zM25 18h11v10H25zM48 18h11v10H48zM14 28h11v11H14zM36 28h12v11H36z', N, 'stroke="none"'),
};
const svg = (body, box = 64) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box} ${box}"><g stroke="${N}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round">${body}</g></svg>`;
const inner = (n, x, y, s, rot = 0, o = 1) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})" opacity="${o}">${E[n].replaceAll(V, W)}</g>`;
const banner = (title, sub, art) => `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="360" viewBox="0 0 1200 360"><rect width="1200" height="360" fill="${N}"/>
  <path d="M760 0h440v360H550z" fill="${V}"/><path d="M728 0h22L540 360h-22z" fill="${L}"/>
  <g stroke="${N}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round">${art}</g>
  <g transform="translate(56 50)">${mark('scale(.17) translate(-147 -67)')}</g><text x="122" y="92" font-family="Archivo" font-weight="800" font-size="26" letter-spacing="3" fill="${W}">DIGI ARENA</text>
  <text x="54" y="222" font-family="Archivo" font-weight="900" font-size="100" fill="${W}">${title}</text><text x="58" y="282" font-family="Archivo" font-weight="600" font-size="32" fill="${L}">${sub}</text></svg>`;
const BANNERS = {
  chess: banner('CHESS', 'Outplay your opponent', inner('chess', 820, 40, 4.6, -8) + inner('timer', 1080, 210, 1.7, 12)),
  ludo: banner('LUDO', 'Roll a six. Race home.', (inner('dice', 760, 80, 3.6, -14) + inner('dice', 1015, 60, 2.4, 16)).replaceAll(`r="5.5" fill="${W}"`, `r="5.5" fill="${N}"`)),
  wallet: banner('WALLET', 'Deposit and withdraw', inner('wallet', 790, 60, 3.9, -7) + inner('coin', 1060, 70, 1.8, 10) + inner('coin', 1040, 220, 1.3, -10)),
};
(async () => {
  const out = __dirname, b = await chromium.launch(), g = await b.newPage({ viewport: { width: 128, height: 128 } });
  const font = process.argv[2] ? `<style>@font-face{font-family:Archivo;font-weight:100 900;font-stretch:62% 125%;src:url(data:font/woff2;base64,${fs.readFileSync(process.argv[2]).toString('base64')})}</style>` : '';
  const shot = async (html, w, h, file, clear) => { await g.setViewportSize({ width: w, height: h }); await g.setContent(`${font}<style>*{margin:0}svg{display:block;font-stretch:120%}</style>${html}`); await g.evaluate(() => document.fonts.ready); await g.screenshot({ path: path.join(out, file), omitBackground: clear }); };
  fs.mkdirSync(path.join(out, 'emojis'), { recursive: true });
  for (const [n, body] of Object.entries(E)) await shot(svg(body).replace('<svg ', '<svg width="128" height="128" '), 128, 128, `emojis/${n}.png`, true);
  for (const [n, s] of Object.entries(BANNERS)) await shot(s, 1200, 360, `banner-${n}.png`, false);
  fs.writeFileSync(path.join(out, '../public/icon.svg'), svg(E.logo));
  await b.close();
})();
