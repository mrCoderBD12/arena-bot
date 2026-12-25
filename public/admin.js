const $ = (id) => document.getElementById(id);
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter((k) => k != null)); return e; };
const ltc = (n) => `${(n / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')} LTC`;
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
let d, tab = 'overview', timer;

async function api(path, body) {
  const r = await fetch('/api/admin/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json();
  if (r.status === 401) { signedOut(j.error); throw new Error(j.error); }
  if (!r.ok) throw new Error(j.error);
  return j;
}
function signedOut(msg = '') { $('panel').hidden = true; $('logout').hidden = true; $('login').hidden = false; $('loginerror').textContent = msg; }
function toast(t) { clearTimeout(timer); $('toast').textContent = t; timer = setTimeout(() => ($('toast').textContent = ''), 5000); }

function dialog({ text, yes, danger, input, pre }) {
  return new Promise((done) => {
    const x = $('dialog');
    $('dtext').textContent = text; $('dyes').textContent = yes ?? ''; $('dyes').hidden = !yes; $('dyes').className = danger ? 'danger' : 'primary';
    $('dno').textContent = yes ? 'Go back' : 'Close';
    $('dinput').hidden = !input; $('dinput').value = ''; $('dinput').placeholder = input ?? ''; $('dinput').setAttribute('aria-label', input ?? '');
    $('dpre').hidden = !pre; $('dpre').textContent = pre ?? '';
    // Enter in the text box must confirm, not press the first button.
    $('dinput').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); x.close('y'); } };
    x.returnValue = ''; x.onclose = () => done(x.returnValue === 'y' ? (input ? $('dinput').value.trim() : true) : null);
    x.showModal();
  });
}
const button = (label, fn, cls) => { const b = el('button', cls, label); b.onclick = fn; return b; };
/** A button that confirms, runs one admin action and reloads. */
const act = (label, action, id, ask) => button(label, async () => {
  const v = await dialog({ yes: label, ...ask });
  if (v === null) return;
  try { const r = await api('do', { action, id, value: v }); toast(r.backup ? `Database cleared. Backup saved on the server: ${r.backup}` : 'Done.'); } catch (e) { toast(e.message); }
  load();
}, ask.danger ? 'danger' : '');
const acts = (...b) => el('div', 'acts', ...b);
const two = (a, b) => el('span', '', a, el('small', '', b));
function table(heads, rows, empty) {
  if (!rows.length) return el('p', 'note', empty);
  return el('div', 'wrap', el('table', '', el('thead', '', el('tr', '', ...heads.map((h) => el('th', '', h)))), el('tbody', '', ...rows.map((r) => el('tr', '', ...r.map((c) => el('td', '', c)))))));
}
const result = (m) => (m.winner === null ? m.reason ?? 'in progress' : `${m.winner ? m.n1 : m.n0} won: ${m.reason}`);
const GAME = { chess: 'Chess', ludo: 'Ludo' };

const views = {
  overview() {
    const t = d.totals;
    const stat = (k, v) => el('div', '', el('dt', '', k), el('dd', '', String(v)));
    return [
      el('p', t.problems.length ? 'bad' : 'good', t.problems.length ? `Ledger problem: ${t.problems.join('; ')}` : 'Ledger check passed: every litoshi is accounted for.'),
      el('dl', 'stats', stat('Chess matches', t.chess), stat('Ludo matches', t.ludo), stat('Cancelled or refunded', t.refunded), stat('Flagged', t.flagged),
        stat('Deposits', ltc(t.deposits)), stat('Withdrawals paid', ltc(t.withdrawals)), stat('Staked', ltc(t.staked)), stat('Fees earned', ltc(t.fees)),
        stat('Owed to players now', ltc(t.owed)), stat('House balance now', ltc(t.house))),
      el('h2', '', 'Admin log'),
      table(['When', 'Admin', 'Action'], d.log.map((l) => [when(l.at), l.name ?? l.user_id, l.action]), 'Nothing yet.'),
    ];
  },
  review() {
    const open = d.recoveries.filter((r) => r.status === 'pending' || r.status === 'disputed');
    return [
      el('h2', '', 'Payouts on hold'),
      table(['Match', 'Result', 'Why', 'Decide'], d.held.map((m) => [
        two(`${GAME[m.game]} ${m.id}`, `${ltc(m.stake)} each`), two(`${m.n0} vs ${m.n1}`, result(m)),
        el('span', '', ...m.flags.map((f) => two(`${f.code} +${f.score}`, f.detail))),
        acts(act('Pay winner', 'release', m.id, { text: `Pay the winner of ${m.id}?` }), act('Refund both', 'refund', m.id, { text: `Return ${ltc(m.stake)} to both players?` }),
          act('Refund and freeze', 'freeze-both', m.id, { text: 'Refund both players and freeze both accounts?', danger: true })),
      ]), 'No payouts are waiting.'),
      el('h2', '', 'Account recoveries'),
      table(['Old account', 'New account', 'Status', 'Decide'], open.map((r) => [
        two(r.old_name, r.old_id), two(r.new_name, r.new_id), two(r.status === 'disputed' ? 'Needs your decision' : 'Waiting', r.status === 'pending' ? `completes ${when(r.ready_at)}` : 'the old account objected or one is frozen'),
        acts(act('Approve', 'approve', r.id, { text: `Move the whole balance of ${r.old_name} to ${r.new_name} now?` }), act('Deny', 'deny', r.id, { text: 'Deny this recovery? The old account is unlocked and its safekey is cancelled.', danger: true })),
      ]), 'No recoveries are waiting.'),
    ];
  },
  withdrawals: () => [table(['Player', 'Amount', 'Send to', 'Status', ''], d.withdrawals.map((w) => [
    two(w.name, w.user_id), ltc(w.amount), w.address, two(w.status, w.txid ?? when(w.at)),
    w.status === 'requested' ? acts(act('Mark as paid', 'paid', w.id, { text: `Send ${ltc(w.amount)} from your wallet first. Then enter the transaction ID.`, input: 'Transaction ID' }),
      act('Reject', 'reject', w.id, { text: `Reject and return ${ltc(w.amount)} to ${w.name}?`, danger: true })) : '',
  ]), 'No withdrawals yet.')],
  matches: () => [table(['Match', 'Players', 'Stake', 'Status', ''], d.matches.map((m) => [
    two(`${GAME[m.game]} ${m.id}`, when(m.created_at)), two(`${m.n0} vs ${m.n1}`, result(m)), m.stake ? ltc(m.stake) : 'free', two(m.status, m.risk ? `risk ${m.risk}` : ''),
    m.status === 'waiting' || m.status === 'active' ? act('Cancel', 'cancel', m.id, { text: 'Stop this match and refund both players?', yes: 'Cancel match', danger: true }) : '',
  ]), 'No matches found.')],
  players: () => [table(['Player', 'Balance', 'Matches', 'Status', ''], d.players.map((p) => [
    two(p.name, p.id), ltc(p.balance), String(p.matches), two(p.moved_to ? 'moved' : p.frozen ? 'frozen' : 'active', p.safekey ? 'has a safekey' : 'no safekey'),
    acts(button('History', async () => {
      try {
        const x = await api('player/' + encodeURIComponent(p.id));
        dialog({ text: `${x.name}: ${ltc(x.balance)}`, pre: x.history.map((h) => `${when(h.at)}  ${h.kind}  ${h.dst === x.id ? '+' : '-'}${ltc(h.amount)}`).join('\n') || 'No activity.' });
      } catch (e) { toast(e.message); }
    }),
    p.moved_to ? null : p.frozen ? act('Unfreeze', 'unfreeze', p.id, { text: `Unfreeze ${p.name}?` }) : act('Freeze', 'freeze', p.id, { text: `Stop ${p.name} from playing and withdrawing?`, danger: true }),
    p.safekey ? act('Reset safekey', 'reset-safekey', p.id, { text: `Cancel the safekey of ${p.name}? First make sure the real owner is asking.`, danger: true }) : null),
  ]), 'No players found.')],
  database() {
    const a = el('a', '', 'Download backup'); a.href = '/api/admin/backup';
    const clear = act('Clear database', 'clear', '', { text: 'This removes all players, balances, matches and history. Type CLEAR to confirm.', input: 'CLEAR', danger: true });
    clear.disabled = d.clearBlockers.length > 0;
    return [
      el('h2', '', 'Backup'), el('p', 'note', 'A full copy, safe to take while games are running. Keep it private.'), a,
      el('h2', '', 'Clear database'),
      el('p', 'note', 'Removes players, balances, safekeys, matches and history. A backup is saved on the server first. Channel settings, frozen players and the admin log are kept.'),
      d.clearBlockers.length ? el('p', 'bad', `Not possible yet: ${d.clearBlockers.join(', ')}.`) : null, clear,
    ].filter(Boolean);
  },
};
const TABS = { overview: 'Overview', review: 'Review', withdrawals: 'Withdrawals', matches: 'Matches', players: 'Players', database: 'Database' };

function render() {
  const n = { review: d.held.length + d.recoveries.filter((r) => r.status === 'pending' || r.status === 'disputed').length, withdrawals: d.withdrawals.filter((w) => w.status === 'requested').length };
  $('tabs').replaceChildren(...Object.entries(TABS).map(([k, label]) => {
    const b = button(label, () => { tab = k; render(); });
    if (n[k]) b.append(el('b', '', String(n[k])));
    if (k === tab) b.setAttribute('aria-current', 'page');
    return b;
  }));
  $('net').textContent = d.network === 'mainnet' ? 'Real LTC' : 'Test mode';
  $('q').hidden = tab !== 'matches' && tab !== 'players'; $('days').hidden = tab !== 'overview';
  $('tools').hidden = $('q').hidden && $('days').hidden;
  $('view').replaceChildren(...views[tab]());
}
let seq = 0;
async function load() {
  const mine = ++seq;
  try {
    const x = await api(`data?days=${$('days').value}&q=${encodeURIComponent($('q').value)}`);
    if (mine !== seq) return;
    d = x; $('login').hidden = true; $('panel').hidden = false; $('logout').hidden = false; render();
  } catch (e) { if (!$('panel').hidden) toast(e.message); }
}
let typing;
$('q').oninput = () => { clearTimeout(typing); typing = setTimeout(load, 250); };
$('days').onchange = load;
$('logout').onclick = async () => { await api('logout', {}).catch(() => {}); signedOut(); };
// Refresh quietly, but never under someone who is confirming an action.
setInterval(() => { if (!$('panel').hidden && !$('dialog').open && !document.hidden) load(); }, 15_000);

const key = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
if (key) await api('login', { key }).catch((e) => signedOut(e.message));
if (!key || $('login').hidden) load();
