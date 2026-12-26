import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, StringSelectMenuBuilder,
  TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { config } from '../config.ts';
import { flagsOf, payout, prize, type Game, type Match } from '../matches.ts';
import { rivals, type Invoice } from '../invoices.ts';
import { txUrl } from '../ltc/explorer.ts';
import { formatLtc, formatUsd, ltcAmount } from '../money.ts';
import type { Player, Rank, report } from '../report.ts';
import type { Withdrawal } from '../withdrawals.ts';

const GREEN = 0x1f8a5b, AMBER = 0xd9902f, RED = 0xc8443a, SLATE = 0x3d4b5c;
export const GAME = { chess: 'Chess', ludo: 'Ludo' } as const;
export const btn = (id: string, emoji: string, label: string, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setEmoji(emoji).setLabel(label).setStyle(style);
export const ICON = { chess: '♟️', ludo: '🎲' } as const;
export const row = (...b: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(b);
const embed = (color: number, title: string, text: string) => new EmbedBuilder().setColor(color).setTitle(title).setDescription(text);
const stakeText = (m: Match) => (m.stake ? `${formatUsd(m.stake)} each` : 'Free practice');
const winnerId = (m: Match) => (m.winner === 0 ? m.p0 : m.p1);
const when = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;

export const lobbyPanel = (game: Game) => ({
  embeds: [embed(GREEN, `${ICON[game]}  Play ${GAME[game]}`, [
    '**1.**  Choose a stake. You are paired with the next player who picks the same.',
    '**2.**  A private thread opens. Get your one-time match key there.',
    '**3.**  Play in your browser. The result and payout are automatic.',
  ].join('\n')).addFields(
    game === 'chess' ? { name: '⏱️  Time', value: `${config.chessMinutes} min + ${config.chessIncrement}s per move`, inline: true }
      : { name: '⏱️  Time', value: `2 players, ${config.ludoTurnSeconds}s per turn`, inline: true },
    { name: '🏆  Winner gets', value: `The pot minus ${config.feeBps / 100}%\nDraws are refunded`, inline: true })],
  components: [
    row(btn(`play:${game}`, ICON[game], `Play ${GAME[game]}`, ButtonStyle.Success), btn('mykey', '🔑', 'My match key', ButtonStyle.Primary), btn(`waiting:${game}`, '👀', 'Who is waiting')),
    row(btn('profile', '📊', 'My stats'), btn(`howto:${game}`, '📖', 'How to play'), btn('leave', '🚪', 'Leave queue')),
  ],
});

export const walletPanel = () => ({
  embeds: [embed(SLATE, '💰  Wallet', `Balances are in dollars and payments are in Litecoin. A deposit or withdrawal opens a private channel that only you and staff can see.${config.network === 'testnet' ? '\n\n🧪  **Test mode:** only testnet LTC works. Do not send real LTC.' : ''}`)
    .addFields(
      { name: '📥  Deposit', value: `From ${formatUsd(config.minDeposit)}\nChecked on the blockchain`, inline: true },
      { name: '📤  Withdraw', value: `From ${formatUsd(config.minWithdraw)}\nSent by staff`, inline: true },
      { name: '🛡️  Safekey', value: 'Gets your balance back if you lose this Discord account', inline: true })],
  components: [
    row(btn('w:deposit', '📥', 'Deposit', ButtonStyle.Success), btn('w:withdraw', '📤', 'Withdraw', ButtonStyle.Primary), btn('w:balance', '💰', 'Balance'), btn('w:history', '🧾', 'History')),
    row(btn('w:safekey', '🛡️', 'Safekey'), btn('w:recover', '♻️', 'Recover a lost account')),
  ],
});

export const howTo = (game?: Game) => ({ embeds: [embed(GREEN, '📖  How to play', [
  game !== 'ludo' && `**♟️ Chess**\nNormal rules. Each side has ${config.chessMinutes} minutes, plus ${config.chessIncrement} seconds for every move. If your time runs out, you lose.`,
  game !== 'chess' && '**🎲 Ludo**\nTap the dice. Roll a 6 to bring a token out. A 6, a capture or a token reaching home gives another roll. Three sixes in a row lose the turn. Stars and coloured start squares are safe. Two of your tokens on one square make a block that cannot be captured or passed. All four tokens home wins.',
  `**⏱️ Not playing**\n${game === 'chess' ? '' : 'If you miss a turn in Ludo, the game moves for you, and the third miss in a row loses. '}If a player does not join within ${config.joinMinutes} minutes, both stakes are refunded.`,
].filter(Boolean).join('\n\n'))] });

export const waitingCard = (q: { game: Game; stake: number; n: number }[]) => ({ embeds: [embed(SLATE, '👀  Waiting for an opponent',
  q.map((x) => `${ICON[x.game]}  **${GAME[x.game]}**  ${x.stake ? formatUsd(x.stake) : 'free practice'}: ${x.n} waiting`).join('\n') || 'Nobody right now. Pick a game and you will be first in line.')] });

export function profileCard(p: Player) {
  const f = (name: string, value: string | number) => ({ name, value: String(value), inline: true });
  const decided = p.wins + p.losses;
  return { embeds: [embed(GREEN, `📊  ${p.user}`, decided ? `Wins **${Math.round((p.wins / decided) * 100)}%** of decided matches` : 'No finished matches yet.')
    .addFields(f('🏆  Won', p.wins), f('💔  Lost', p.losses), f('🤝  Drawn', p.draws),
      f('💰  Balance', formatUsd(p.balance)), f('🎯  Total staked', formatUsd(p.staked)), f('💸  Prizes won', formatUsd(p.won)),
      f('🛡️  Safekey', p.safekey ? 'Saved' : 'Not set'), ...(p.joined_at ? [f('📅  Joined', `<t:${Math.floor(p.joined_at / 1000)}:D>`)] : []))] };
}

export const pubgBoard = (top: { user_id: string; wins: number; kills: number; prize: number }[]) => ({
  embeds: [embed(0xd4a72c, '🏆  PUBG leaderboard', top.map((p, i) => `${['🥇', '🥈', '🥉'][i] ?? `**${i + 1}.**`}  <@${p.user_id}>  **${p.wins}** won, ${p.kills} kills, ${formatUsd(p.prize)}`).join('\n') || 'No results yet. The first spot is open.')
    .setFooter({ text: 'Most tournaments won, then kills. Updates by itself.' })],
  allowedMentions: { parse: [] },
});
export const leaderboardCard = (game: Game, top: Rank[]) => ({
  embeds: [embed(0xd4a72c, `🏆  ${GAME[game]} leaderboard`, top.map((p, i) => `${['🥇', '🥈', '🥉'][i] ?? `**${i + 1}.**`}  <@${p.user_id}>  **${p.wins}** won, ${p.losses} lost`).join('\n') || 'No wins yet. The first spot is open.')
    .setFooter({ text: 'Most wins. Updates by itself.' })],
  allowedMentions: { parse: [] },
});

export const rules = () => ({
  embeds: [embed(AMBER, '📜  Terms of service', [
    '• You are 18 or older, and playing for stakes is legal where you live.',
    '• One account per person. No chess engines, scripts, game hacks or outside help.',
    '• Suspicious matches are held until staff review them.',
    '• If you leave a match, your clock keeps running.',
    '• When you agree, you get a safekey by DM. It recovers your balance if you lose this Discord account.',
  ].join('\n'))],
  components: [row(btn('accept', '✅', 'I agree', ButtonStyle.Success))],
});

export const stakePicker = (game: Game) => ({
  content: `${ICON[game]}  **${GAME[game]}**: choose a stake.`,
  components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(`stake:${game}`).setPlaceholder('Stake per player')
      .addOptions(config.stakes.slice(0, 25).map((s) => ({ label: s ? formatUsd(s) : 'Free practice', value: String(s), emoji: s ? '🪙' : '🆓', description: s ? `Winner gets ${formatUsd(prize(s, config.feeBps))}` : 'No money involved' }))))],
});

export const matchCard = (m: Match) => ({
  content: `<@${m.p0}> <@${m.p1}>`,
  embeds: [embed(GREEN, `${ICON[m.game]}  ${GAME[m.game]} match`, `<@${m.p0}> vs <@${m.p1}>`)
    .addFields(
      { name: 'Stake', value: stakeText(m), inline: true },
      { name: 'Winner gets', value: m.stake ? formatUsd(payout(m)) : 'Bragging rights', inline: true },
      { name: 'Join before', value: when(m.created_at + config.joinMinutes * 60_000), inline: true },
      { name: 'Fairness hash', value: `\`${m.seed_hash}\`` })
    .setFooter({ text: `Match ${m.id}. Never share your key.` })],
  components: [row(btn(`key:${m.id}`, '🔑', 'Get my match key', ButtonStyle.Success), btn(`help:${m.id}`, '🛟', 'Call staff'))],
});

export const keyReply = (key: string) => ({
  content: `🔑  Your one-time match key:\n\`\`\`\n${key}\n\`\`\`It works once. Asking again gives you a new key and cancels this one.`,
  components: [row(new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🎮').setLabel('Open the game').setURL(`${config.publicUrl}/#${key}`))],
});

export function resultCard(m: Match) {
  const line = m.status === 'refunded' && m.winner === null ? '🚫  Match cancelled'
    : m.winner === null ? '🤝  Draw' : `🏆  <@${winnerId(m)}> won`;
  const money = m.stake === 0 ? 'Free practice'
    : m.status === 'held' ? 'On hold for review'
    : m.status === 'refunded' || m.winner === null ? 'Stakes refunded'
    : `${formatUsd(payout(m))} paid`;
  return { embeds: [embed(m.status === 'held' ? AMBER : m.winner === null ? SLATE : GREEN, `${ICON[m.game]}  ${GAME[m.game]} result`, `${line}: ${m.reason}`)
    .addFields(
      { name: 'Players', value: `<@${m.p0}> vs <@${m.p1}>`, inline: true },
      { name: 'Payout', value: money, inline: true },
      ...(m.started_at ? [{ name: 'Length', value: `${Math.max(1, Math.round((m.ended_at! - m.started_at) / 60_000))} min`, inline: true }] : []))
    .setFooter({ text: `Match ${m.id}` }).setTimestamp(m.ended_at)], allowedMentions: { parse: [] } };
}

export function fraudCard(m: Match) {
  const held = m.status === 'held';
  return {
    embeds: [embed(held ? RED : AMBER, held ? '🚨  Payout on hold' : '⚠️  Match flagged', flagsOf(m.id).map((f) => `**${f.code}** (+${f.score}) ${f.detail}`).join('\n'))
      .addFields(
        { name: 'Match', value: `${GAME[m.game]} \`${m.id}\`${m.thread_id ? ` <#${m.thread_id}>` : ''}`, inline: true },
        { name: 'Stake', value: stakeText(m), inline: true },
        { name: 'Risk', value: String(m.risk), inline: true },
        { name: 'Result', value: m.winner === null ? 'Draw' : `<@${winnerId(m)}> won: ${m.reason}` })],
    components: held ? [row(
      btn(`held:release:${m.id}`, '💸', 'Pay winner', ButtonStyle.Success), btn(`held:refund:${m.id}`, '↩️', 'Refund both'),
      btn(`held:freeze:${m.id}`, '🧊', 'Refund and freeze both', ButtonStyle.Danger))] : [],
  };
}

/** Shown only in the staff channel. The bot also checks who presses them. */
const decide = (kind: 'inv' | 'wd', id: number) => row(btn(`${kind}:approve:${id}`, '✅', 'Approve', ButtonStyle.Success), btn(`${kind}:reject:${id}`, '⛔', 'Reject', ButtonStyle.Danger));

export const withdrawalCard = (w: Withdrawal, notes: string[]) => ({
  embeds: [embed(notes.length ? AMBER : SLATE, `📤  Withdrawal #${w.id}`, `<@${w.user_id}> wants **${formatUsd(w.amount)}**\nSend exactly **${formatLtc(w.ltc)}** to:\n\`\`\`\n${w.address}\n\`\`\``)
    .addFields({ name: 'Checks', value: notes.join('\n') || 'Nothing unusual' })],
  components: [decide('wd', w.id)],
});

const input = (id: string, label: string, placeholder: string, max: number) =>
  new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(placeholder).setMaxLength(max).setStyle(TextInputStyle.Short).setRequired(true));
export const withdrawModal = () => new ModalBuilder().setCustomId('withdraw').setTitle('Withdraw')
  .addComponents(input('amount', 'Amount in dollars', '10', 12), input('address', 'Your Litecoin address', config.network === 'mainnet' ? 'ltc1...' : 'tltc1...', 100));
export const depositModal = () => new ModalBuilder().setCustomId('deposit').setTitle('Deposit')
  .addComponents(input('amount', 'Amount in dollars', '10', 12));
export const txidModal = (id: number) => new ModalBuilder().setCustomId(`txid:${id}`).setTitle('Submit your payment')
  .addComponents(input('txid', 'Transaction ID (TXID)', '64 letters and numbers, from your wallet', 200));
export const recoverModal = () => new ModalBuilder().setCustomId('recover').setTitle('Recover a lost account')
  .addComponents(input('key', 'Safekey of your old account', 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX', 40));
export const replaceKeyModal = () => new ModalBuilder().setCustomId('replacekey').setTitle('Replace your safekey')
  .addComponents(input('key', 'Your current safekey', 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX', 40));
export const safekeyReply = (key: string) => ({
  content: `🛡️  Your safekey:\n\`\`\`\n${key}\n\`\`\`**Save it outside Discord now. It is shown only once.** If you lose this Discord account, use it from a new one to move your balance. Anyone who has it can try to take your balance, and staff will never ask for it.`,
});
export const safekeyDm = (key: string) => ({
  content: `🛡️  **Your arena safekey**\n\`\`\`\n${key}\n\`\`\`It moves your balance to a new Discord account if you lose this one.\n**1.** Save it outside Discord, such as on paper or in a password manager. If you lose this account, you cannot read this message anymore.\n**2.** Then press the button below, so nobody finds it here.\nNever share it. Staff will never ask for it.`,
  components: [row(btn('keysaved', '✅', 'I saved it, remove it here', ButtonStyle.Success))],
});
export const safekeyMenu = (locked: boolean) => (locked
  ? { content: '**Someone is recovering this account with its safekey.** Withdrawals and matches are paused. If this was not you, press the button and staff will decide.', components: [row(btn('w:dispute', '🚨', 'This was not me', ButtonStyle.Danger))] }
  : { content: 'You already have a safekey. We cannot show it again. If you still have it, you can swap it for a new one. If you lost it, ask staff to reset it.', components: [row(btn('w:replacekey', '🔄', 'Replace safekey'))] });
export const adminReply = (key: string) => ({
  content: 'Your admin panel link. It works once, within 10 minutes. Do not share it.',
  components: [row(new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🖥️').setLabel('Open admin panel').setURL(`${config.publicUrl}/admin.html#${key}`))],
});
const optional = (id: string, label: string, placeholder: string) =>
  new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(placeholder).setMaxLength(200).setStyle(TextInputStyle.Short).setRequired(false));
export const approveWithdrawalModal = (id: number) => new ModalBuilder().setCustomId(`wdok:${id}`).setTitle(`Approve withdrawal #${id}`)
  .addComponents(optional('txid', 'Transaction ID (optional)', 'Send the LTC first, then approve'));
export const approveDepositModal = (v: Invoice) => new ModalBuilder().setCustomId(`invok:${v.id}`).setTitle(`Approve deposit #${v.id}`)
  .addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('amount').setLabel('Dollars to add to the player').setValue(((v.credit ?? v.usd) / 1_000_000).toFixed(2)).setMaxLength(12).setStyle(TextInputStyle.Short).setRequired(true)),
    optional('txid', 'Transaction ID (optional)', 'Stops the payment from being used again'));

export function reportCard(title: string, r: ReturnType<typeof report>) {
  const f = (name: string, value: string | number) => ({ name, value: String(value), inline: true });
  return { embeds: [embed(r.problems.length ? RED : SLATE, `📈  ${title}`, r.problems.length ? `**Ledger check failed:**\n${r.problems.join('\n')}` : 'Ledger check passed: every cent is accounted for.')
    .addFields(
      f('Chess matches', r.chess), f('Ludo matches', r.ludo), f('Cancelled or refunded', r.refunded),
      f('Deposits', formatUsd(r.deposits)), f('Withdrawals paid', formatUsd(r.withdrawals)), f('Total staked', formatUsd(r.staked)),
      f('Match fees', formatUsd(r.fees)), f('PUBG tournaments', r.tournaments), f('PUBG entry fees', formatUsd(r.entries)), f('PUBG prizes', formatUsd(r.prizes)), ...(r.adjusted ? [f('Added by staff', formatUsd(r.adjusted))] : []), f('Flagged matches', r.flagged), f('Waiting for review', r.held),
      f('Owed to players', formatUsd(r.owed)), f('House balance', formatUsd(r.house)),
      { name: 'Top winners', value: r.top.map((t, i) => `${i + 1}. <@${t.id}>: ${t.wins}`).join('\n') || 'None' })] };
}

/* ---------- private payment channels ---------- */

const closeRow = (kind: 'inv' | 'wdr', id: number) => row(btn(`${kind}:close:${id}`, '🗑️', 'Close channel'));
const link = (label: string, url: string) => new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🔎').setLabel(label).setURL(url);
const TEST = () => (config.network === 'testnet' ? '\n🧪 **Test mode:** send testnet LTC only.' : '');

const less = (v: Invoice) => (v.reason === 'partial' ? ` You sent ${formatLtc(v.received!)} instead of ${formatLtc(v.ltc)}, so the value you paid counts.` : '');
export function invoiceCard(v: Invoice) {
  const paid = { name: 'Payment', value: `\`${v.txid}\`` };
  const title = `#${v.id}, ${formatUsd(v.usd)}`;
  const submit = btn(`inv:submit:${v.id}`, '🔎', 'Not detected?');
  switch (v.status) {
    case 'open': return {
      embeds: [embed(AMBER, `📥  Deposit ${title}`, `Send **exactly** this amount. The last digits show us that the payment is yours.${TEST()}`)
        .addFields(
          { name: '1️⃣  Amount', value: `\`\`\`\n${ltcAmount(v.ltc)}\n\`\`\`LTC, in one payment. If your wallet or exchange takes a fee, add it on top. If a different amount arrives, the value you paid is added. Under ${formatUsd(config.minDeposit)}, nothing is added.` },
          { name: '2️⃣  Litecoin address', value: `\`\`\`\n${v.address}\n\`\`\`` },
          { name: '3️⃣  Wait here', value: 'Your payment is found by itself, usually within a minute. If not, press **Not detected?** and paste the transaction ID.' },
          { name: 'Pay before', value: when(v.expires_at), inline: true }, { name: 'Rate', value: `1 LTC = ${formatUsd(Math.round(v.price / 10_000) * 10_000)}`, inline: true })
        .setImage('attachment://pay.png')],
      components: [row(btn(`inv:amount:${v.id}`, '🔢', 'Copy amount', ButtonStyle.Primary), btn(`inv:address:${v.id}`, '📋', 'Copy address', ButtonStyle.Primary), submit, btn(`inv:cancel:${v.id}`, '✖️', 'Cancel'), btn(`inv:help:${v.id}`, '🛟', 'Call staff'))],
    };
    case 'checking': return { embeds: [embed(AMBER, `⏳  Deposit ${title}`, `Payment found.${less(v)} ${formatUsd(v.credit!)} is added by itself after ${config.confirmations} confirmations, usually within ${Math.ceil(config.confirmations * 2.5 / 5) * 5 + 5} minutes. You can leave this channel.`).addFields(paid)], components: [row(link('View payment', txUrl(v.txid!)))] };
    case 'review': return { embeds: [embed(AMBER, `🛡️  Deposit ${title}`, `${v.reason !== 'amount' ? 'This payment came after the invoice ended.' : `You sent ${formatLtc(v.received!)}, but this invoice asked for ${formatLtc(v.ltc)}.`} Staff will check it. Please post a screenshot from your wallet that shows the payment.`).addFields(paid)], components: [row(link('View payment', txUrl(v.txid!)))] };
    case 'paid': return { embeds: [embed(GREEN, `✅  Deposit ${title}`, `**${formatUsd(v.credit!)} was added to your balance.**${less(v) && `\n${less(v).trim()}`}${v.reason === 'manual' ? '\nApproved by staff.' : ''}`).addFields(v.txid ? [paid] : [])], components: [row(...(v.txid ? [link('View payment', txUrl(v.txid))] : []), btn(`inv:close:${v.id}`, '🗑️', 'Close channel'))] };
    case 'rejected': return { embeds: [embed(RED, `✖️  Deposit ${title}`, v.reason === 'gone' ? 'This payment disappeared from the network before it was confirmed, so nothing was added.' : 'Staff did not accept this payment.')], components: [closeRow('inv', v.id)] };
    case 'expired': return { embeds: [embed(SLATE, `⌛  Deposit ${title}`, '**Time is up. Do not pay this invoice now.** Close it and make a new deposit.\nIf you already paid, wait a moment. Late payments are found too, and staff check them.')], components: [row(submit, btn(`inv:help:${v.id}`, '🛟', 'Call staff'), btn(`inv:close:${v.id}`, '🗑️', 'Close channel'))] };
    case 'cancelled': return { embeds: [embed(SLATE, `✖️  Deposit ${title}`, 'Cancelled.')], components: [closeRow('inv', v.id)] };
  }
}

const STATE = { open: 'Waiting for payment', checking: 'Confirming on the blockchain', review: 'Needs a decision', paid: 'Approved', rejected: 'Rejected', expired: 'Time is up', cancelled: 'Cancelled' };
/** For staff: one card per deposit, updated as it goes on. */
export function reviewCard(v: Invoice) {
  const others = v.txid ? rivals(v) : [], done = ['paid', 'rejected', 'cancelled'].includes(v.status);
  return {
    embeds: [embed(v.status === 'paid' ? GREEN : done ? SLATE : others.length ? RED : AMBER, `📥  Deposit #${v.id}: ${STATE[v.status]}`, [
      `<@${v.user_id}>${v.channel ? ` in <#${v.channel}>` : ''}`,
      ...(v.by_staff ? [`Decided by <@${v.by_staff}>`] : []),
      ...(v.reason === 'partial' ? [`Paid ${v.received! < v.ltc ? 'less' : 'more'} than asked. The paid value counts.`] : []),
      ...(v.status !== 'review' ? [] : [v.reason === 'cancelled' ? '**Paid after the player cancelled.** The value uses the price when it was found.' : v.reason === 'late' ? '**Paid too late.** The value uses the price when it was found.' : '**Wrong amount.** Anyone can copy a payment from the blockchain, so ask for proof from the wallet first.']),
      ...(!done && !v.txid ? ['No transaction ID yet. Check your wallet before you approve.'] : []),
      ...(others.length ? [`⚠️ Also claimed by ${others.map((o) => `<@${o}>`).join(', ')}`] : []),
    ].join('\n')).addFields(
      { name: 'Asked for', value: `${formatUsd(v.usd)}\n${formatLtc(v.ltc)}`, inline: true },
      ...(v.credit ? [{ name: v.status === 'paid' ? 'Added' : 'Received', value: `${formatUsd(v.credit)}${v.received ? `\n${formatLtc(v.received)}` : ''}`, inline: true }] : []),
      ...(v.txid ? [{ name: 'Payment', value: `\`${v.txid}\`` }] : []))],
    components: [...(done ? [] : [decide('inv', v.id)]), ...(v.txid ? [row(link('View payment', txUrl(v.txid)))] : [])],
    allowedMentions: { parse: [] },
  };
}

export function withdrawalStatus(w: Withdrawal) {
  const to = { name: 'To', value: `\`\`\`\n${w.address}\n\`\`\`` };
  const title = `#${w.id}, ${formatUsd(w.amount)}`;
  if (w.status === 'requested') return { embeds: [embed(AMBER, `📤  Withdrawal ${title}`, `Staff will send **${formatLtc(w.ltc)}**. This channel updates when it is paid.\nCheck the address now. If it is wrong, write here before staff pay.`).addFields(to)], components: [] };
  if (w.status === 'paid') return { embeds: [embed(GREEN, `✅  Withdrawal ${title}`, `**${formatLtc(w.ltc)} was sent.**`).addFields(to, ...(w.txid ? [{ name: 'Payment', value: `\`${w.txid}\`` }] : []))], components: [row(...(w.txid ? [link('View payment', txUrl(w.txid))] : []), btn(`wdr:close:${w.id}`, '🗑️', 'Close channel'))] };
  return { embeds: [embed(RED, `✖️  Withdrawal ${title}`, `Staff rejected this. ${formatUsd(w.amount)} is back in your balance.`)], components: [closeRow('wdr', w.id)] };
}
