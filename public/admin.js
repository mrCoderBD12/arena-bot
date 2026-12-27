const $ = (id) => document.getElementById(id);
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter((k) => k != null && k !== false)); return e; };
const usd = (n) => { const a = Math.abs(n), f = String(a % 1e6).padStart(6, '0').replace(/0+$/, '').padEnd(2, '0'); return `${n < 0 ? '-' : ''}$${Math.floor(a / 1e6).toLocaleString('en-US')}.${f}`; };
const ltc = (n) => `${(n / 1e8).toFixed(8)} LTC`;
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown');
const ago = (ms) => {
  if (!ms) return 'never';
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : m < 43200 ? `${Math.floor(m / 1440)} d ago` : new Date(ms).toLocaleDateString([], { dateStyle: 'medium' });
};
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const GAME = { chess: 'Chess', ludo: 'Ludo' };
const KIND = { deposit: 'Deposit', stake: 'Stake', payout: 'Prize', refund: 'Refund', withdraw_hold: 'Withdrawal', withdraw_return: 'Withdrawal returned', recovery: 'Account recovery', adjust_in: 'Added by staff', adjust_out: 'Removed by staff', entry: 'Tournament entry', entry_refund: 'Entry returned', prize: 'Tournament prize', referral: 'Referral bonus', deposit_bonus: 'First deposit bonus' };
let d, tab = 'overview', timer, page = 0;
const filter = { q: '', sort: 'balance', days: '1' };

/* ---------- server ---------- */

async function api(path, body) {
  const r = await fetch('/api/admin/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json();
  if (r.status === 401) signedOut(j.error);
  if (!r.ok) throw new Error(j.error);
  return j;
}
function signedOut(msg = '') { $('dialog').close(); $('drawer').close(); $('panel').hidden = true; $('login').hidden = false; $('loginerror').textContent = msg; }
function toast(t) {
  // An open dialog covers the page, so the message has to be inside it.
  ($('drawer').open ? $('drawer') : document.body).append($('toast'));
  clearTimeout(timer); $('toast').textContent = t; timer = setTimeout(() => ($('toast').textContent = ''), 5000);
}

/* ---------- pieces ---------- */

const button = (label, fn, cls) => { const b = el('button', cls, label); b.type = 'button'; b.onclick = fn; return b; };
const two = (a, b) => el('span', 'two', el('span', '', a), el('small', '', b));
const num = (t) => el('span', 'num', t);
const tag = (t, cls = '') => el('span', `tag ${cls}`, t);
const acts = (...b) => el('div', 'acts', ...b);
const card = (...kids) => el('div', 'card', ...kids);
const flush = (...kids) => el('div', 'card flush', ...kids);
const copy = (text, label = text) => { const b = button(label, async () => { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { getSelection().selectAllChildren(b); toast('Selected. Copy it from the menu.'); } }, 'copy'); b.setAttribute('aria-label', `Copy ${text}`); return b; };
const STATUS = { active: 'good', settled: 'good', paid: 'good', frozen: 'bad', rejected: 'bad', held: 'warn', locked: 'warn', requested: 'warn', waiting: 'warn', review: 'warn', checking: 'warn', done: 'good' };
const status = (s) => tag(s[0].toUpperCase() + s.slice(1), STATUS[s]);
const list = (rows) => el('dl', 'list', ...rows.map(([k, v]) => el('div', '', el('dt', '', k), el('dd', '', v))));
const tile = (k, v, note) => el('div', 'tile', el('dt', '', k), el('dd', '', String(v)), note && el('small', '', note));

/** heads: label, or [label, class]. An empty label marks the buttons column. */
function table(heads, rows, empty, stack = true) {
  if (!rows.length) return el('p', 'soft empty', empty);
  const h = heads.map((x) => (Array.isArray(x) ? x : [x, '']));
  return el('div', 'wrap', el('table', stack ? 'stack' : '', el('thead', '', el('tr', '', ...h.map(([t, c]) => el('th', c, t)))),
    el('tbody', '', ...rows.map((r) => el('tr', '', ...r.map((c, i) => { const td = el('td', `${h[i][1]} ${h[i][0] ? '' : c ? 'actions' : 'blank'}`.trim(), c); td.dataset.label = h[i][0]; return td; }))))));
}

/** Resolves to null when cancelled, otherwise to the field values in order. */
function dialog({ text, yes, danger, fields = [], secret }) {
  return new Promise((done) => {
    const x = $('dialog'), inputs = fields.map(({ label, ...a }) => { const i = Object.assign(el('input'), { autocomplete: 'off', required: true, ...a }); return [i, el('label', '', label, i)]; });
    $('dtext').textContent = text;
    $('dfields').replaceChildren(...inputs.map((i) => i[1]), ...(secret ? [el('div', 'secret', secret), acts(copy(secret, 'Copy safekey'))] : []));
    $('dyes').textContent = yes ?? ''; $('dyes').hidden = !yes; $('dyes').className = danger ? 'danger' : 'primary'; $('dno').textContent = yes ? 'Go back' : 'Close';
    x.returnValue = ''; x.onclose = () => { $('dfields').replaceChildren(); done(x.returnValue === 'y' ? inputs.map((i) => i[0].value.trim()) : null); };
    x.showModal();
  });
}
/** A button that confirms, runs one admin action and reloads what is on screen. */
const act = (label, action, id, ask, cls = ask.danger ? 'danger' : '') => button(label, async () => {
  const v = await dialog({ yes: label, ...ask });
  if (!v) return;
  try {
    const r = await api('do', { action, id, value: v[0], reason: v[1] });
    if (r.safekey) await dialog({ text: 'New safekey. It is shown only this once. Send it to the player privately.', secret: r.safekey });
    else toast(r.backup ? `Database cleared. Backup on the server: ${r.backup}` : 'Done.');
  } catch (e) { toast(e.message); }
  await load();
  if (action === 'remove-user' && !d.players.rows.some((x) => x.user_id === id)) $('drawer').close();
  if ($('drawer').open) openPlayer($('drawer').dataset.id);
}, cls);

/** Add or take money. The current balance is in the question, so nobody has to look it up. */
const money = (p) => {
  const ask = (text, label) => ({ text: `${text}\nBalance now: ${usd(p.balance)}`, fields: [{ label, placeholder: '5', inputMode: 'decimal' }, { label: 'Reason, saved in the admin log', maxLength: 200 }] });
  const take = act('Take money', 'take-money', p.user_id, { ...ask(`Take money from ${p.user}?`, 'Dollars to take'), danger: true });
  take.disabled = !p.balance;
  return [act('Add money', 'add-money', p.user_id, ask(`Add money to ${p.user}?${d.network === 'mainnet' ? '\nThis is real money you will owe. Cover it from your wallet.' : ''}`, 'Dollars to add')), take];
};

/* ---------- pages ---------- */

const result = (m) => (m.winner === null ? m.reason ?? 'In progress' : `${m.winner ? m.n1 : m.n0} won: ${m.reason}`);
const openRecoveries = () => d.recoveries.filter((r) => r.status === 'pending' || r.status === 'disputed');
const badDeposits = () => d.invoices.filter((v) => v.status === 'review');
const newReferrals = () => d.referrals.filter((r) => r.status === 'review');
const unpaid = () => d.withdrawals.filter((w) => w.status === 'requested');
const go = (t) => { tab = t; page = 0; filter.q = ''; render(); load(); scrollTo(0, 0); };

function chart() {
  const top = Math.max(...d.daily.map((x) => x.chess + x.ludo)), max = Math.max(2, Math.ceil(top / 2) * 2);
  const date = (x) => new Date(x.day).toLocaleDateString([], { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const bar = (n, cls) => { if (!n) return null; const i = el('i', cls); i.style.height = `${(n / max) * 100}%`; return i; };
  return card(
    el('div', 'row', el('h2', '', 'Matches per day, last 14 days'), el('div', 'legend', el('span', '', el('i', 'i-chess'), 'Chess'), el('span', '', el('i', 'i-ludo'), 'Ludo'))),
    top ? el('div', 'chart', el('div', 'axis', el('span', '', String(max)), el('span', '', String(max / 2)), el('span', '', '0')),
      el('div', 'plot', ...d.daily.map((x) => {
        const label = `${date(x)}\nChess ${x.chess}\nLudo ${x.ludo}`;
        const c = el('div', 'day', bar(x.ludo, 'i-ludo'), bar(x.chess, 'i-chess'), el('span', '', label));
        c.tabIndex = 0; c.setAttribute('role', 'img'); c.setAttribute('aria-label', label.replaceAll('\n', ', ')); return c;
      })), el('div', 'days', ...d.daily.map((x) => el('span', '', date(x))))) : el('p', 'soft', 'No matches yet. Finished matches will show up here.'));
}

const views = {
  overview() {
    const t = d.totals, c = d.counts, review = d.held.length + openRecoveries().length, pay = unpaid();
    const alert = (text, to, label) => el('div', 'alert', el('strong', '', text), button(label, () => go(to), 'primary'));
    return [
      t.problems.length ? el('div', 'alert wrong', el('strong', '', `Ledger problem: ${t.problems.join('; ')}`)) : null,
      review ? alert(`${plural(review, 'case')} waiting for your decision`, 'review', 'Review now') : null,
      pay.length ? alert(`${plural(pay.length, 'withdrawal')} to pay, ${usd(pay.reduce((a, w) => a + w.amount, 0))}`, 'withdrawals', 'Open withdrawals') : null,
      badDeposits().length ? alert(`${plural(badDeposits().length, 'deposit')} to check`, 'deposits', 'Open deposits') : null,
      newReferrals().length ? alert(`${plural(newReferrals().length, 'referral')} to check`, 'referrals', 'Open referrals') : null,
      d.depositAddress ? null : el('div', 'alert', el('strong', '', 'Deposits are off. In the terminal, run: npm run address -- YOUR_LITECOIN_ADDRESS')),
      el('dl', 'tiles', tile('Owed to players', usd(t.owed), 'Keep more than this in LTC, because its price moves'), tile('House balance', usd(t.house), `${usd(t.fees)} earned in this period`),
        tile('Players', c.players, `${c.seen} seen in this period`), tile('Playing now', plural(c.live, 'match', 'matches'), `${c.queued} waiting for an opponent`)),
      el('div', 'cols', chart(), card(el('h2', '', 'In this period'), list([
        ['Chess matches', String(t.chess)], ['Ludo matches', String(t.ludo)], ['Cancelled or refunded', String(t.refunded)], ['Flagged', String(t.flagged)],
        ['Staked', usd(t.staked)], ['Deposits', usd(t.deposits)], ['Withdrawals paid', usd(t.withdrawals)], ['PUBG entry fees', usd(t.entries)], ['PUBG prizes', usd(t.prizes)], ['Referral bonuses', usd(t.referrals)], ['First deposit bonuses', usd(t.depositBonus)], ['Added by staff', usd(t.adjusted)]]))),
      flush(el('h2', '', 'Admin log'), table(['When', 'Admin', 'Action'], d.log.slice(0, 12).map((l) => [when(l.at), l.name ?? l.user_id, l.action]), 'Nothing yet.')),
      t.problems.length ? null : el('p', 'good', 'Ledger check passed: every cent is accounted for.'),
    ];
  },
  players() {
    const p = d.players, last = Math.min(p.total, (p.page + 1) * p.size);
    const turn = (label, by, off) => { const b = button(label, () => { page += by; load(); }); b.disabled = off; return b; };
    return [flush(
      table(['User', 'User ID', 'Safekey', ['Balance', 'right'], ['Won / lost / drawn', 'right'], 'Last seen', 'Status', ''], p.rows.map((x) => [
        two(x.user, x.username ? '@' + x.username : ''), copy(x.user_id), x.safekey ? el('span', 'mono', x.safekey.replaceAll('*', '•')) : el('span', 'soft', 'Not set'),
        el('strong', 'num', usd(x.balance)), num(`${x.wins} / ${x.losses} / ${x.draws}`), ago(x.last_seen), status(x.status), acts(...(x.status === 'moved' ? [] : money(x)), button('Open', () => openPlayer(x.user_id))),
      ]), filter.q ? 'No player matches that search.' : 'No players yet. They appear after they first press a button in Discord.'),
      p.total > p.size ? el('div', 'pager', turn('Previous', -1, p.page === 0), el('span', '', `${p.page * p.size + 1} to ${last} of ${p.total}`), turn('Next', 1, last >= p.total)) : null)];
  },
  review: () => [
    flush(el('h2', '', 'Payouts on hold'), table(['Match', 'Result', 'Why', ''], d.held.map((m) => [
      two(`${GAME[m.game]} ${m.id}`, `${usd(m.stake)} each`), two(`${m.n0} vs ${m.n1}`, result(m)), el('span', '', ...m.flags.map((f) => two(f.detail.replaceAll(`<@${m.p0}>`, m.n0).replaceAll(`<@${m.p1}>`, m.n1), `${f.code}, risk +${f.score}`))),
      acts(act('Pay winner', 'release', m.id, { text: `Pay ${m.winner ? m.n1 : m.n0}?` }), act('Refund both', 'refund', m.id, { text: `Return ${usd(m.stake)} to both players?` }),
        m.flags.some((f) => f.code.startsWith('ENGINE')) ? act('Refund, freeze winner', 'freeze-winner', m.id, { text: `Refund both players and freeze ${m.winner ? m.n1 : m.n0}?\nThe other player keeps playing.`, danger: true })
          : act('Refund and freeze', 'freeze-both', m.id, { text: 'Refund both players and freeze both accounts?', danger: true })),
    ]), 'Nothing to review. Suspicious matches are held here before anyone is paid.')),
    flush(el('h2', '', 'Account recoveries'), table(['Old account', 'New account', 'Status', ''], openRecoveries().map((r) => [
      two(r.old_name, r.old_id), two(r.new_name, r.new_id), r.status === 'disputed' ? two(tag('Needs a decision', 'warn'), 'The old account objected, or one is frozen') : two(tag('Waiting'), `Completes ${when(r.ready_at)}`),
      acts(act('Approve', 'approve', r.id, { text: `Move the whole balance of ${r.old_name} to ${r.new_name} now?` }), act('Deny', 'deny', r.id, { text: 'Deny this recovery? The old account is unlocked and its safekey is cancelled.', danger: true })),
    ]), 'No recoveries are waiting.')),
  ],
  deposits: () => [
    d.depositAddress ? card(el('h2', '', 'Deposit address'), copy(d.depositAddress)) : null,
    flush(table(['Player', ['Amount', 'right'], 'Payment', 'Status', ''], d.invoices.map((v) => [
      two(v.name, `#${v.id}, ${when(v.created_at)}`), el('strong', 'num', two(usd(v.credit ?? v.usd), ltc(v.received ?? v.ltc))),
      v.txid ? el('span', 'mono addr', v.txid) : el('span', 'soft', 'Not submitted'),
      v.status === 'review' ? two(status(v.status), v.reason === 'late' ? 'Paid too late' : `Wrong amount, asked ${ltc(v.ltc)}`) : v.reason === 'partial' ? two(status(v.status), `Paid ${v.received < v.ltc ? 'less' : 'more'}, asked ${ltc(v.ltc)}`) : status(v.status),
      ['open', 'checking', 'review', 'expired'].includes(v.status) ? acts(act('Approve', 'approve-deposit', v.id, {
        text: `Add money to ${v.name} now?\nCheck your own wallet first. Anyone can copy a transaction ID from the blockchain.`,
        fields: [{ label: 'Dollars to add', value: ((v.credit ?? v.usd) / 1e6).toFixed(2) }, { label: 'Transaction ID (optional)', value: v.txid ?? '', maxLength: 64, required: false }] }, 'primary'),
      act('Reject', 'reject-deposit', v.id, { text: `Reject this deposit from ${v.name}?`, danger: true })) : '',
    ]), 'No deposits yet.'))],
  withdrawals: () => [flush(table(['Player', ['Amount', 'right'], 'Send to', 'Status', ''], d.withdrawals.map((w) => [
    two(w.name, when(w.at)), el('strong', 'num', two(usd(w.amount), ltc(w.ltc))), el('span', 'mono addr', w.address), w.txid ? two(status(w.status), el('span', 'mono', w.txid.slice(0, 16) + '…')) : status(w.status),
    w.status === 'requested' ? acts(act('Approve', 'paid', w.id, { text: `First send ${ltc(w.ltc)} from your wallet to\n${w.address}`, fields: [{ label: 'Transaction ID (optional)', placeholder: '64 characters', maxLength: 64, required: false }] }, 'primary'),
      act('Reject', 'reject', w.id, { text: `Reject and return ${usd(w.amount)} to ${w.name}?`, danger: true })) : '',
  ]), 'No withdrawals yet.'))],
  referrals: () => [flush(table(['Inviter', 'Invited player', 'Checks', ['Bonus', 'right'], 'Status', ''], d.referrals.map((r) => [
    button(r.by_name, () => openPlayer(r.referrer_id)), el('span', 'two', button(r.name, () => openPlayer(r.user_id)), el('small', '', when(r.at))),
    r.status === 'review' ? el('span', '', tag(r.verdict.text, r.verdict.level), ...r.checks.map((c) => el('small', `check ${c.level === 'good' ? 'soft' : c.level}`, c.text)))
      : r.status === 'waiting' ? el('span', 'soft', `Deposited ${usd(r.progress.deposited)} of ${usd(d.referralRules.deposit)}, played ${r.progress.matches} of ${d.referralRules.matches}`) : '',
    num(usd(r.bonus)), status(r.status),
    r.status === 'review' ? acts(act('Approve', 'pay-referral', r.id, { text: `Pay ${usd(r.bonus)} to ${r.by_name} for inviting ${r.name}?${d.referralRules.friend ? ` ${r.name} gets ${d.referralRules.friend}.` : ''}\n${r.verdict.text}.` }, 'primary'),
      act('Reject', 'reject-referral', r.id, { text: `Reject this referral? ${r.by_name} gets no bonus for ${r.name}${d.referralRules.friend ? `, and ${r.name} gets no first deposit bonus` : ''}.`, danger: true })) : '',
  ]), 'No referrals yet. Players get their code from Invite friends in the wallet channel.'))],
  matches: () => [flush(table(['Match', 'Players', ['Stake', 'right'], 'Status', ''], d.matches.map((m) => [
    two(`${GAME[m.game]} ${m.id}`, when(m.created_at)), two(`${m.n0} vs ${m.n1}`, result(m)), num(m.stake ? usd(m.stake) : 'Free'), m.risk ? two(status(m.status), `Risk ${m.risk}`) : status(m.status),
    m.status === 'waiting' || m.status === 'active' ? acts(act('Cancel match', 'cancel', m.id, { text: 'Stop this match and refund both players?', danger: true })) : '',
  ]), filter.q ? 'No match fits that search.' : 'No matches yet.'))],
  pubg: () => [flush(table(['Tournament', 'Starts', ['Joined', 'right'], ['Entry', 'right'], ['Prizes', 'right'], 'Status', ''], d.tournaments.map((t) => [
    two(t.title, `#${t.id}, ${t.mode}, ${t.map}`), when(t.starts_at), two(num(`${t.joined} of ${t.slots}`), `minimum ${t.min}`), num(t.fee ? usd(t.fee) : 'Free'),
    t.status === 'done' ? num(usd(t.paid ?? 0)) : two(num(JSON.parse(t.prizes).map(usd).join(', ') || 'Kills only'), t.kill_prize ? `${usd(t.kill_prize)} per kill` : ''),
    t.reason ? two(status(t.status), t.reason) : status(t.status),
    ['open', 'closed', 'review'].includes(t.status) ? acts(act('Cancel', 'cancel-tournament', t.id, { text: `Cancel ${t.title} and return every entry fee?`, danger: true })) : '',
  ]), 'No tournaments yet. Create one in Discord with /tournament.'))],
  database() {
    const link = (href, label) => { const a = el('a', 'button', label); a.href = href; a.download = ''; return a; };
    const clear = act('Clear database', 'clear', '', { text: 'This removes all players, balances, matches and history.', danger: true, fields: [{ label: 'Type CLEAR to confirm', pattern: 'CLEAR' }] });
    clear.disabled = d.clearBlockers.length > 0;
    return [
      card(el('h2', '', 'Export players'), el('p', 'soft', 'User, user ID, safekey ending, balance, totals, record, status and notes, for Excel or Google Sheets.'), acts(link('/api/admin/players.csv', 'Download CSV'))),
      card(el('h2', '', 'Backup'), el('p', 'soft', 'A full copy of the database, safe to take while games are running. Keep it private.'), acts(link('/api/admin/backup', 'Download backup'))),
      card(el('h2', '', 'Clear database'), el('p', 'soft', 'Removes players, balances, safekeys, matches and history. A backup is saved on the server first. Channels, frozen players and the admin log are kept.'),
        d.clearBlockers.length ? el('p', 'bad', `Not possible yet: ${d.clearBlockers.join(', ')}.`) : null, acts(clear)),
    ];
  },
};

async function openPlayer(id) {
  let p;
  try { p = await api('player/' + encodeURIComponent(id)); } catch (e) { return toast(e.message); }
  const box = $('drawer'), top = box.open && box.dataset.id === id ? box.scrollTop : 0;
  box.dataset.id = id;
  const note = Object.assign(el('textarea'), { value: p.note, maxLength: 500, placeholder: 'Only staff see this.' });
  note.setAttribute('aria-label', 'Staff note');
  const section = (title, ...kids) => el('section', '', el('h2', '', title), ...kids);
  const live = !p.moved_to;
  $('drawerbody').replaceChildren(...[
    el('div', 'row', el('div', 'two', el('h1', '', p.user), el('span', 'soft', p.username ? '@' + p.username : 'No username yet')), el('div', 'acts', status(p.status), button('Close', () => box.close()))),
    el('dl', 'tiles', tile('Balance', usd(p.balance)), tile('Deposited', usd(p.deposited)), tile('Withdrawn', usd(p.withdrawn)), tile('Won / lost / drawn', `${p.wins} / ${p.losses} / ${p.draws}`), tile('Staked', usd(p.staked)), tile('Prizes', usd(p.won))),
    live && acts(
      ...money(p),
      act(p.safekey ? 'Issue new safekey' : 'Create safekey', 'new-safekey', id, { text: `Create a new safekey for ${p.user}?${p.safekey ? ' The old one stops working.' : ''}\nFirst make sure the real owner is asking.` }),
      p.safekey && act('Cancel safekey', 'reset-safekey', id, { text: `Cancel the safekey of ${p.user}? They can create a new one in Discord.`, danger: true }),
      p.status === 'frozen' ? act('Unfreeze', 'unfreeze', id, { text: `Unfreeze ${p.user}?` }) : act('Freeze', 'freeze', id, { text: `Stop ${p.user} from playing and withdrawing?`, danger: true }),
      act('Remove user', 'remove-user', id, { text: `Remove ${p.user} for good?\n${p.balance ? `Their balance of ${usd(p.balance)} is deleted too.${d.network === 'mainnet' ? ' If it came from a real deposit, pay it out first.' : ''}\n` : ''}Their name, safekey and note are deleted. Finished matches stay as "Removed player". They can join again as a new player. To ban someone, use Freeze.`, danger: true, fields: [{ label: 'Type REMOVE to confirm', pattern: 'REMOVE' }] })),
    section('Account', list([
      ['User ID', copy(p.user_id)], ['Safekey', p.safekey ? `${p.safekey.replaceAll('*', '•')}, set ${when(p.safekey_at)}` : 'Not set'],
      ['Joined', when(p.joined_at)], ['Last seen', ago(p.last_seen)], ['Flagged matches', String(p.flagged)], ...(p.moved_to ? [['Moved to', copy(p.moved_to)]] : [])])),
    p.linked.length ? section('Linked accounts', el('p', 'soft', 'Logged in from the same browser or IP address. This may be one person, or people sharing a network.'),
      acts(...p.linked.map((l) => button(`${l.name}, same ${l.device ? 'browser' : 'IP'}`, () => openPlayer(l.id))))) : null,
    p.invitedBy || p.invited.length ? section('Referrals', p.invitedBy && acts(button(`Invited by ${p.invitedBy.name}, ${p.invitedBy.status}`, () => openPlayer(p.invitedBy.id))),
      !!p.invited.length && acts(...p.invited.map((x) => button(`Invited ${x.name}, ${x.status}`, () => openPlayer(x.id))))) : null,
    section('Staff note', note, acts(button('Save note', async () => { try { await api('do', { action: 'note', id, value: note.value }); toast('Note saved.'); } catch (e) { toast(e.message); } }))),
    section('Matches', table(['Match', 'Result', 'Status'], p.matches.map((m) => [two(GAME[m.game], when(m.created_at)), two(`${m.n0} vs ${m.n1}`, result(m)), status(m.status)]), 'No matches yet.', false)),
    section('Balance history', table(['When', 'What', ['Amount', 'right']], p.history.map((h) => [when(h.at), KIND[h.kind] ?? h.kind, el('span', h.dst === id ? 'num good' : 'num', `${h.dst === id ? '+' : '-'}${usd(h.amount)}`)]), 'No activity yet.', false)),
  ].filter(Boolean));
  if (!box.open) box.showModal();
  box.scrollTop = top;
}
$('drawer').onclick = (e) => { if (e.target === $('drawer')) $('drawer').close(); };

/* ---------- frame ---------- */

const TABS = { overview: 'Overview', players: 'Players', matches: 'Matches', pubg: 'PUBG', review: 'Review', deposits: 'Deposits', withdrawals: 'Withdrawals', referrals: 'Referrals', database: 'Database' };
let typing;
function tools() {
  const pick = (key, label, options) => {
    const s = el('select', '', ...Object.entries(options).map(([v, t]) => Object.assign(el('option', '', t), { value: v })));
    s.value = filter[key]; s.setAttribute('aria-label', label); s.onchange = () => { filter[key] = s.value; page = 0; load(); }; return s;
  };
  const search = () => {
    const q = Object.assign(el('input'), { type: 'search', id: 'q', value: filter.q, placeholder: tab === 'players' ? 'Name or user ID' : 'Player or match ID' });
    q.setAttribute('aria-label', 'Search'); q.oninput = () => { filter.q = q.value; page = 0; clearTimeout(typing); typing = setTimeout(load, 250); }; return q;
  };
  if (tab === 'overview') return [pick('days', 'Period', { 1: 'Last 24 hours', 7: 'Last 7 days', 30: 'Last 30 days' })];
  if (tab === 'players') return [search(), pick('sort', 'Sort by', { balance: 'Highest balance', user: 'Name', seen: 'Last seen', joined: 'Newest', wins: 'Most wins', deposited: 'Most deposited', flagged: 'Most flagged' })];
  return tab === 'matches' ? [search()] : [];
}
let drawn;
function render() {
  const n = { review: d.held.length + openRecoveries().length, deposits: badDeposits().length, withdrawals: unpaid().length, referrals: newReferrals().length };
  $('tabs').replaceChildren(...Object.entries(TABS).map(([k, label]) => { const b = button(label, () => go(k)); if (n[k]) b.append(el('b', '', String(n[k]))); if (k === tab) b.setAttribute('aria-current', 'page'); return b; }));
  $('net').textContent = d.network === 'mainnet' ? 'Real LTC' : 'Test mode';
  $('title').textContent = TABS[tab];
  if (drawn !== tab) { $('tools').replaceChildren(...tools()); drawn = tab; } // keep the cursor in the search box on refresh
  $('view').replaceChildren(...views[tab]().filter(Boolean));
}
let seq = 0;
async function load() {
  const mine = ++seq;
  try {
    const x = await api('data?' + new URLSearchParams({ days: filter.days, q: filter.q, sort: filter.sort, page }));
    if (mine !== seq) return;
    d = x; $('login').hidden = true; $('panel').hidden = false; render();
  } catch (e) { if (!$('panel').hidden) toast(e.message); }
}
$('logout').onclick = async () => { await api('logout', {}).catch(() => {}); signedOut(); };
// Refresh quietly, but not under someone who is confirming something or reading a tooltip.
setInterval(() => { if (!$('panel').hidden && !$('dialog').open && !$('drawer').open && !document.hidden && !document.activeElement?.closest('#view')) load(); }, 15_000);

const key = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
if (key) await api('login', { key }).catch((e) => signedOut(e.message));
if (!key || $('login').hidden) load();
