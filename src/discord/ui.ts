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
import { checks, CLAIM_DAYS, friendOffer, steps, verdict, type inviteStats, type Referral } from '../referrals.ts';
import type { Withdrawal } from '../withdrawals.ts';
import { picture, skin } from './emoji.ts';

export const BRAND = 'Digi Arena';
export const LIME = 0xc6ff3d, AMBER = 0xffb52e, RED = 0xff5468, VIOLET = 0x7c5cff;
export const GAME = { chess: 'Chess', ludo: 'Ludo' } as const;
export const btn = (id: string, emoji: string, label: string, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setEmoji(skin(emoji)).setLabel(label).setStyle(style);
export const ICON = { chess: '♟️', ludo: '🎲' } as const;
export const row = (...b: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(b);
/** An embed in our style: the name and logo on top, our own emojis inside, and a picture in the corner if asked. */
class Card extends EmbedBuilder {
  override toJSON() {
    const e = super.toJSON();
    return { ...e, ...(e.title && { title: skin(e.title) }), ...(e.description && { description: skin(e.description) }), ...(e.fields && { fields: e.fields.map((f) => ({ ...f, name: skin(f.name), value: skin(f.value) })) }) };
  }
}
export function embed(color: number, title: string, text: string, corner?: string) {
  const e = new Card().setColor(color).setTitle(title).setDescription(text).setAuthor({ name: BRAND, iconURL: picture('logo') });
  const url = corner && picture(corner);
  return url ? e.setThumbnail(url) : e;
}
/** Replies with one short piece of information. */
export const note = (title: string, text: string, color = VIOLET) => ({ embeds: [embed(color, title, text)] });
/** A wide picture under a panel. 'attachments' drops the old copy when the panel is edited. */
const banner = (name: string) => ({ files: [{ attachment: new URL(`../../assets/banner-${name}.png`, import.meta.url).pathname, name: `${name}.png` }], attachments: [] });
const stakeText = (m: Match) => (m.stake ? `${formatUsd(m.stake)} each` : 'Free practice');
const winnerId = (m: Match) => (m.winner === 0 ? m.p0 : m.p1);
const when = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;

export const lobbyPanel = (game: Game) => ({
  embeds: [embed(LIME, `${ICON[game]}  Play ${GAME[game]}`, [
    '**1.**  Choose a stake. You are paired with the next player who picks the same.',
    '**2.**  A private thread opens. Get your one-time match key there.',
    '**3.**  Play in your browser. The result and payout are automatic.',
  ].join('\n')).addFields(
    game === 'chess' ? { name: '⏱️  Time', value: `${config.chessMinutes} min + ${config.chessIncrement}s per move`, inline: true }
      : { name: '⏱️  Time', value: `2 players, ${config.ludoTurnSeconds}s per turn`, inline: true },
    { name: '🏆  Winner gets', value: `The pot minus ${config.feeBps / 100}%\nDraws are refunded`, inline: true }).setImage(`attachment://${game}.png`)],
  ...banner(game),
  components: [
    row(btn(`play:${game}`, ICON[game], `Play ${GAME[game]}`, ButtonStyle.Success), btn('mykey', '🔑', 'My match key', ButtonStyle.Primary), btn(`waiting:${game}`, '👀', 'Who is waiting')),
    row(btn('profile', '📊', 'My stats'), btn(`howto:${game}`, '📖', 'How to play'), btn('leave', '🚪', 'Leave queue')),
  ],
});

/** The card in the rules channel. link turns a channel key into a mention. */
export const serverRules = (link: (key: string) => string) => ({
  embeds: [embed(AMBER, '📜  Server rules', [
    '**1.**  Be respectful. No insults, hate, threats or adult content.',
    '**2.**  No spam, advertising or invite links, also not by DM.',
    '**3.**  Play fair. No chess engines, scripts, game hacks or agreed results. One account per person.',
    '**4.**  You must be 18 or older, and playing for stakes must be legal where you live.',
    '**5.**  Only pay in your own deposit channel. Staff never ask for money, your match key or your safekey by DM.',
    '**6.**  Staff decide in disputes. Breaking the rules can freeze your account.',
  ].join('\n'), 'terms').addFields(
    { name: '🎮  Play', value: `${link('play')}\n${link('ludo-play')}\n${link('pubg-tournaments')}`, inline: true },
    { name: '💰  Money', value: link('wallet'), inline: true },
    { name: '🤝  Community', value: `${link('chat')}\n${link('media')}\n${link('help')}`, inline: true })],
});
export const commandsPanel = () => ({ embeds: [embed(VIOLET, '🎮  Bot commands', [
  '`/balance`  Your balance', '`/profile`  Your stats', '`/leaderboard`  The best players', '`/result`  Send your PUBG result screenshot', '`/invite`  Your invite code and bonus',
].join('\n') + '\n\nType them here. Only you can see the answers.')] });

export const walletPanel = () => ({
  embeds: [embed(VIOLET, '💰  Wallet', `Balances are in dollars and payments are in Litecoin. A deposit or withdrawal opens a private channel that only you and staff can see.${config.network === 'testnet' ? '\n\n🧪  **Test mode:** only testnet LTC works. Do not send real LTC.' : ''}`)
    .addFields(
      { name: '📥  Deposit', value: `From ${formatUsd(config.minDeposit)}\nYou send the transaction ID`, inline: true },
      { name: '📤  Withdraw', value: `From ${formatUsd(config.minWithdraw)}\nSent by staff`, inline: true },
      { name: '🛡️  Safekey', value: 'Gets your balance back if you lose this Discord account', inline: true }).setImage('attachment://wallet.png')],
  ...banner('wallet'),
  components: [
    row(btn('w:deposit', '📥', 'Deposit', ButtonStyle.Success), btn('w:withdraw', '📤', 'Withdraw', ButtonStyle.Primary), btn('w:balance', '💰', 'Balance'), btn('w:history', '🧾', 'History')),
    row(btn('w:safekey', '🛡️', 'Safekey'), btn('w:recover', '♻️', 'Recover a lost account'), btn('w:invite', '🎁', 'Invite friends', ButtonStyle.Success)),
  ],
});

export const howTo = (game?: Game) => ({ embeds: [embed(LIME, '📖  How to play', [
  game !== 'ludo' && `**♟️ Chess**\nNormal rules. Each side has ${config.chessMinutes} minutes, plus ${config.chessIncrement} seconds for every move. If your time runs out, you lose.`,
  game !== 'chess' && '**🎲 Ludo**\nTap the dice. Roll a 6 to bring a token out. A 6, a capture or a token reaching home gives another roll. Three sixes in a row lose the turn. Stars and coloured start squares are safe. Two of your tokens on one square make a block that cannot be captured or passed. All four tokens home wins.',
  `**⏱️ Not playing**\n${game === 'chess' ? '' : 'If you miss a turn in Ludo, the game moves for you, and the third miss in a row loses. '}If a player does not join within ${config.joinMinutes} minutes, both stakes are refunded.`,
].filter(Boolean).join('\n\n'))] });

export const waitingCard = (q: { game: Game; stake: number; n: number }[]) => ({ embeds: [embed(VIOLET, '👀  Waiting for an opponent',
  q.map((x) => `${ICON[x.game]}  **${GAME[x.game]}**  ${x.stake ? formatUsd(x.stake) : 'free practice'}: ${x.n} waiting`).join('\n') || 'Nobody right now. Pick a game and you will be first in line.')] });

export function profileCard(p: Player) {
  const f = (name: string, value: string | number) => ({ name, value: String(value), inline: true });
  const decided = p.wins + p.losses;
  return { embeds: [embed(LIME, `📊  ${p.user}`, decided ? `Wins **${Math.round((p.wins / decided) * 100)}%** of decided matches` : 'No finished matches yet.', 'stats')
    .addFields(f('🏆  Won', p.wins), f('💔  Lost', p.losses), f('🤝  Drawn', p.draws),
      f('💰  Balance', formatUsd(p.balance)), f('🎯  Total staked', formatUsd(p.staked)), f('💸  Prizes won', formatUsd(p.won)),
      f('🛡️  Safekey', p.safekey ? 'Saved' : 'Not set'), ...(p.joined_at ? [f('📅  Joined', `<t:${Math.floor(p.joined_at / 1000)}:D>`)] : []))] };
}

export const pubgBoard = (top: { user_id: string; wins: number; kills: number; prize: number }[]) => ({
  embeds: [embed(AMBER, '🏆  PUBG leaderboard', top.map((p, i) => `${['🥇', '🥈', '🥉'][i] ?? `**${i + 1}.**`}  <@${p.user_id}>  **${p.wins}** won, ${p.kills} kills, ${formatUsd(p.prize)}`).join('\n') || 'No results yet. The first spot is open.', 'trophy')
    .setFooter({ text: 'Most tournaments won, then kills. Updates by itself.' })],
  allowedMentions: { parse: [] },
});
export const leaderboardCard = (game: Game, top: Rank[]) => ({
  embeds: [embed(AMBER, `🏆  ${GAME[game]} leaderboard`, top.map((p, i) => `${['🥇', '🥈', '🥉'][i] ?? `**${i + 1}.**`}  <@${p.user_id}>  **${p.wins}** won, ${p.losses} lost`).join('\n') || 'No wins yet. The first spot is open.', 'trophy')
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
  ].join('\n'), 'terms')],
  components: [row(btn('accept', '✅', 'I agree', ButtonStyle.Success))],
});

export const stakePicker = (game: Game) => ({
  ...note(`${ICON[game]}  ${GAME[game]}`, 'Choose a stake. You play against someone who picks the same.', LIME),
  components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(`stake:${game}`).setPlaceholder('Stake per player')
      .addOptions(config.stakes.slice(0, 25).map((s) => ({ label: s ? formatUsd(s) : 'Free practice', value: String(s), emoji: skin(s ? '🪙' : '🆓'), description: s ? `Winner gets ${formatUsd(prize(s, config.feeBps))}` : 'No money involved' }))))],
});

export const matchCard = (m: Match) => ({
  content: `<@${m.p0}> <@${m.p1}>`,
  embeds: [embed(LIME, `${ICON[m.game]}  ${GAME[m.game]} match`, `<@${m.p0}> vs <@${m.p1}>`, m.game === 'ludo' ? 'dice' : 'chess')
    .addFields(
      { name: '🪙  Stake', value: stakeText(m), inline: true },
      { name: '🏆  Winner gets', value: m.stake ? formatUsd(payout(m)) : 'Bragging rights', inline: true },
      { name: '⏱️  Join before', value: when(m.created_at + config.joinMinutes * 60_000), inline: true },
      { name: '🔒  Fairness hash', value: `\`${m.seed_hash}\`` })
    .setFooter({ text: `Match ${m.id}. Never share your key.` })],
  components: [row(btn(`key:${m.id}`, '🔑', 'Get my match key', ButtonStyle.Success), btn(`help:${m.id}`, '🛟', 'Call staff'))],
});

export const keyReply = (key: string) => ({
  content: skin(`🔑  Your one-time match key:\n\`\`\`\n${key}\n\`\`\`It works once. Asking again gives you a new key and cancels this one.`),
  components: [row(new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji(skin('🎮')).setLabel('Open the game').setURL(`${config.publicUrl}/#${key}`))],
});

export function resultCard(m: Match) {
  const line = m.status === 'refunded' && m.winner === null ? '🚫  Match cancelled'
    : m.winner === null ? '🤝  Draw' : `🏆  <@${winnerId(m)}> won`;
  const money = m.stake === 0 ? 'Free practice'
    : m.status === 'held' ? 'On hold for review'
    : m.status === 'refunded' || m.winner === null ? 'Stakes refunded'
    : `${formatUsd(payout(m))} paid`;
  return { embeds: [embed(m.status === 'held' ? AMBER : m.winner === null ? VIOLET : LIME, `${ICON[m.game]}  ${GAME[m.game]} result`, `${line}: ${m.reason}`, m.winner === null ? undefined : 'trophy')
    .addFields(
      { name: '🎮  Players', value: `<@${m.p0}> vs <@${m.p1}>`, inline: true },
      { name: '💸  Payout', value: money, inline: true },
      ...(m.started_at ? [{ name: '⏱️  Length', value: `${Math.max(1, Math.round((m.ended_at! - m.started_at) / 60_000))} min`, inline: true }] : []))
    .setFooter({ text: `Match ${m.id}` }).setTimestamp(m.ended_at)], allowedMentions: { parse: [] } };
}

export function fraudCard(m: Match) {
  const held = m.status === 'held', flags = flagsOf(m.id), cheat = flags.some((f) => f.code.startsWith('ENGINE'));
  return {
    embeds: [embed(held || cheat ? RED : AMBER, cheat ? '🚨  Possible chess cheating' : held ? '🚨  Payout on hold' : '⚠️  Match flagged', flags.map((f) => `**${f.code}** (+${f.score}) ${f.detail}`).join('\n')
      + (cheat ? '\n\nThis is strong evidence, not proof. Look at the moves and the player\'s other matches before you decide.' : ''), cheat ? 'chess' : undefined)
      .addFields(
        { name: '🎮  Match', value: `${GAME[m.game]} \`${m.id}\`${m.thread_id ? ` <#${m.thread_id}>` : ''}`, inline: true },
        { name: '🪙  Stake', value: stakeText(m), inline: true },
        { name: '⚠️  Risk', value: String(m.risk), inline: true },
        { name: '🏁  Result', value: m.winner === null ? `Draw: ${m.reason}` : `<@${winnerId(m)}> won: ${m.reason}` },
        ...(cheat && m.stake ? [{ name: '💸  Payout', value: held ? 'On hold until you decide' : m.winner === null || m.status === 'refunded' ? 'Stakes were returned' : 'Already paid. To stop withdrawals, use `/freeze`.' }] : []))],
    components: held ? [row(
      btn(`held:release:${m.id}`, '💸', 'Pay winner', ButtonStyle.Success), btn(`held:refund:${m.id}`, '↩️', 'Refund both'),
      cheat ? btn(`held:freeze-winner:${m.id}`, '🧊', 'Refund, freeze winner', ButtonStyle.Danger) : btn(`held:freeze:${m.id}`, '🧊', 'Refund and freeze both', ButtonStyle.Danger))] : [],
    allowedMentions: { parse: [] },
  };
}

/* ---------- referrals ---------- */

export const inviteCard = (code: string, s: ReturnType<typeof inviteStats>, claim: boolean) => ({
  embeds: [embed(LIME, '🎁  Invite friends', `Get **${formatUsd(config.referralBonus)}** for every real friend you bring.${friendOffer && ` Your friend gets **${friendOffer}**.`}\n\nYour invite code:\n\`\`\`\n${code}\n\`\`\`\n${[
    `Send your friend the server link and your code: ${config.serverInvite}`,
    `They press **Invite friends** in the wallet channel, then **Enter invite code**, within ${CLAIM_DAYS} days of joining and before their first deposit.`,
    steps && `They ${steps}. Matches against you do not count.`,
    'Staff check that it is a real person, then the bonus is added to your balance.',
  ].filter(Boolean).map((t, i) => `**${i + 1}.**  ${t}`).join('\n')}\n\n⚠️  Second accounts get no bonus and can be frozen.`).addFields(
    ...(s.waiting ? [{ name: '⏳  Not finished', value: String(s.waiting), inline: true }] : []), { name: '🔎  With staff', value: String(s.review), inline: true },
    { name: '✅  Approved', value: `${s.paid}, ${formatUsd(s.earned)} earned`, inline: true })],
  components: [row(btn('w:copyinvite', '📋', 'Text to share', ButtonStyle.Primary), ...(claim ? [btn('w:claim', '🎫', 'Enter invite code')] : []))],
});
export const inviteText = (code: string) => `Play Chess, Ludo and PUBG on ${BRAND}: ${config.serverInvite}\nMy invite code: ${code}\nEnter it in the wallet channel before you deposit: Invite friends, then Enter invite code.${config.friendBps ? ` You get ${friendOffer.replace('their', 'your')}.` : ''} 18+ only.`;
export const claimButton = () => row(btn('w:claim', '🎫', 'I have an invite code'));
export const claimModal = () => new ModalBuilder().setCustomId('claim').setTitle('Enter invite code').addComponents(input('code', 'Invite code from your friend', 'ABC234', 12));

const MARK = { good: '✅', warn: '⚠️', bad: '🚨' } as const;
export function referralCard(r: Referral) {
  const open = r.status === 'review', found = checks(r), v = verdict(found);
  return {
    embeds: [embed(r.status === 'paid' ? LIME : r.status === 'rejected' ? VIOLET : v.level === 'bad' ? RED : v.level === 'warn' ? AMBER : LIME, `🎁  Referral #${r.id}`,
      `<@${r.referrer_id}> invited <@${r.user_id}>\nBonus for the inviter: **${formatUsd(r.bonus)}**${friendOffer && `\nFor the new player, if you approve: **${friendOffer}**`}`)
      .addFields({ name: open ? `${MARK[v.level]}  ${v.text}` : '🔎  Checks', value: found.map((c) => `${MARK[c.level]} ${c.text}`).join('\n').slice(0, 1024) },
        ...(open ? [{ name: '🛡️  Before you approve', value: 'Not sure? Talk to the invited player, or ask them to join a voice channel. These checks can miss a second phone with its own internet.' }] : []))],
    content: open ? '' : skin(`${r.status === 'paid' ? '✅ Approved' : '⛔ Rejected'}${r.by_staff ? ` by <@${r.by_staff}>` : ''}`),
    components: open ? [row(btn(`ref:approve:${r.id}`, '✅', `Approve, pay ${formatUsd(r.bonus)}`, ButtonStyle.Success), btn(`ref:reject:${r.id}`, '⛔', 'Reject', ButtonStyle.Danger))] : [],
    allowedMentions: { parse: [] },
  };
}

/** Shown only in the staff channel. The bot also checks who presses them. */
const decide = (kind: 'inv' | 'wd', id: number) => row(btn(`${kind}:approve:${id}`, '✅', 'Approve', ButtonStyle.Success), btn(`${kind}:reject:${id}`, '⛔', 'Reject', ButtonStyle.Danger));

export const withdrawalCard = (w: Withdrawal, notes: string[]) => ({
  embeds: [embed(notes.length ? AMBER : VIOLET, `📤  Withdrawal #${w.id}`, `<@${w.user_id}> wants **${formatUsd(w.amount)}**\nSend exactly **${formatLtc(w.ltc)}** to:\n\`\`\`\n${w.address}\n\`\`\``)
    .addFields({ name: '🔎  Checks', value: notes.join('\n') || 'Nothing unusual' })],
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
  content: skin(`🛡️  Your safekey:\n\`\`\`\n${key}\n\`\`\`**Save it outside Discord now. It is shown only once.** If you lose this Discord account, use it from a new one to move your balance. Anyone who has it can try to take your balance, and staff will never ask for it.`),
});
export const safekeyDm = (key: string) => ({
  content: skin(`🛡️  **Your ${BRAND} safekey**\n\`\`\`\n${key}\n\`\`\`It moves your balance to a new Discord account if you lose this one.\n**1.** Save it outside Discord, such as on paper or in a password manager. If you lose this account, you cannot read this message anymore.\n**2.** Then press the button below, so nobody finds it here.\nNever share it. Staff will never ask for it.`),
  components: [row(btn('keysaved', '✅', 'I saved it, remove it here', ButtonStyle.Success))],
});
export const safekeyMenu = (locked: boolean) => (locked
  ? { ...note('🚨  Account recovery', '**Someone is recovering this account with its safekey.** Withdrawals and matches are paused. If this was not you, press the button and staff will decide.', RED), components: [row(btn('w:dispute', '🚨', 'This was not me', ButtonStyle.Danger))] }
  : { ...note('🛡️  Safekey', 'You already have a safekey. We cannot show it again. If you still have it, you can swap it for a new one. If you lost it, ask staff to reset it.'), components: [row(btn('w:replacekey', '🔄', 'Replace safekey'))] });
export const adminReply = (key: string) => ({
  ...note('🖥️  Admin panel', 'Your link works once, within 10 minutes. Do not share it.'),
  components: [row(new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji(skin('🖥️')).setLabel('Open admin panel').setURL(`${config.publicUrl}/admin.html#${key}`))],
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
  return { embeds: [embed(r.problems.length ? RED : VIOLET, `📈  ${title}`, r.problems.length ? `**Ledger check failed:**\n${r.problems.join('\n')}` : 'Ledger check passed: every cent is accounted for.')
    .addFields(
      f('♟️  Chess matches', r.chess), f('🎲  Ludo matches', r.ludo), f('↩️  Cancelled or refunded', r.refunded),
      f('📥  Deposits', formatUsd(r.deposits)), f('📤  Withdrawals paid', formatUsd(r.withdrawals)), f('🪙  Total staked', formatUsd(r.staked)),
      f('💸  Match fees', formatUsd(r.fees)), f('🔫  PUBG tournaments', r.tournaments), f('🎫  PUBG entry fees', formatUsd(r.entries)), f('🏆  PUBG prizes', formatUsd(r.prizes)), ...(r.depositBonus ? [f('🎁  First deposit bonuses', formatUsd(r.depositBonus))] : []), ...(r.referrals ? [f('🎁  Referral bonuses', formatUsd(r.referrals))] : []), ...(r.adjusted ? [f('🛡️  Added by staff', formatUsd(r.adjusted))] : []), f('🚨  Flagged matches', r.flagged), f('⏳  Waiting for review', r.held),
      f('💰  Owed to players', formatUsd(r.owed)), f('📊  House balance', formatUsd(r.house)),
      { name: '🏆  Top winners', value: r.top.map((t, i) => `${i + 1}. <@${t.id}>: ${t.wins}`).join('\n') || 'None' })] };
}

/* ---------- private payment channels ---------- */

const closeRow = (kind: 'inv' | 'wdr', id: number) => row(btn(`${kind}:close:${id}`, '🗑️', 'Close channel'));
const link = (label: string, url: string) => new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji(skin('🔎')).setLabel(label).setURL(url);
const TEST = () => (config.network === 'testnet' ? '\n🧪 **Test mode:** send testnet LTC only.' : '');

const less = (v: Invoice) => (v.reason === 'partial' ? ` You sent ${formatLtc(v.received!)} instead of ${formatLtc(v.ltc)}, so the value you paid counts.` : '');
export function invoiceCard(v: Invoice) {
  const paid = { name: '🔎  Payment', value: `\`${v.txid}\`` };
  const title = `#${v.id}, ${formatUsd(v.usd)}`;
  const submit = btn(`inv:submit:${v.id}`, '✅', 'Submit transaction ID', ButtonStyle.Success);
  switch (v.status) {
    case 'open': return {
      embeds: [embed(AMBER, `📥  Deposit ${title}`, `Send **exactly** this amount. The last digits show us that the payment is yours.${TEST()}`)
        .addFields(
          { name: '1️⃣  Amount', value: `\`\`\`\n${ltcAmount(v.ltc)}\n\`\`\`LTC, in one payment. If your wallet or exchange takes a fee, add it on top. If a different amount arrives, the value you paid is added. Under ${formatUsd(config.minDeposit)}, nothing is added.` },
          { name: '2️⃣  Litecoin address', value: `\`\`\`\n${v.address}\n\`\`\`` },
          { name: '3️⃣  Transaction ID', value: `After you paid, press **Submit transaction ID** and paste it. Your wallet shows it as "TXID" or "hash". **Nothing is added without it.** Each transaction works once.${v.extended ? '\n**The last ID did not match, so you got 10 more minutes.**' : ''}` },
          { name: '⏱️  Pay before', value: when(v.expires_at), inline: true }, { name: '🪙  Rate', value: `1 LTC = ${formatUsd(Math.round(v.price / 10_000) * 10_000)}`, inline: true })
        .setImage('attachment://pay.png')],
      components: [row(btn(`inv:amount:${v.id}`, '🔢', 'Copy amount', ButtonStyle.Primary), btn(`inv:address:${v.id}`, '📋', 'Copy address', ButtonStyle.Primary), submit, btn(`inv:cancel:${v.id}`, '✖️', 'Cancel'), btn(`inv:help:${v.id}`, '🛟', 'Call staff'))],
    };
    case 'checking': return { embeds: [embed(AMBER, `⏳  Deposit ${title}`, `Your transaction is verified.${less(v)} ${formatUsd(v.credit!)} is added by itself after ${config.confirmations} confirmations, usually within ${Math.ceil(config.confirmations * 2.5 / 5) * 5 + 5} minutes. You can leave this channel.`).addFields(paid)], components: [row(link('View payment', txUrl(v.txid!)))] };
    case 'review': return { embeds: [embed(AMBER, `🛡️  Deposit ${title}`, `${v.reason !== 'amount' ? 'This payment came after the invoice ended.' : `You sent ${formatLtc(v.received!)}, but this invoice asked for ${formatLtc(v.ltc)}.`} Staff will check it. Please post a screenshot from your wallet that shows the payment.`).addFields(paid)], components: [row(link('View payment', txUrl(v.txid!)))] };
    case 'paid': return { embeds: [embed(LIME, `✅  Deposit ${title}`, `**${formatUsd(v.credit!)} was added to your balance.**${less(v) && `\n${less(v).trim()}`}${v.reason === 'manual' ? '\nApproved by staff.' : ''}`).addFields(v.txid ? [paid] : [])], components: [row(...(v.txid ? [link('View payment', txUrl(v.txid))] : []), btn(`inv:close:${v.id}`, '🗑️', 'Close channel'))] };
    case 'rejected': return { embeds: [embed(RED, `✖️  Deposit ${title}`, v.reason === 'gone' ? 'This payment disappeared from the network before it was confirmed, so nothing was added.' : 'Staff did not accept this payment.')], components: [closeRow('inv', v.id)] };
    case 'expired': return { embeds: [embed(VIOLET, `⌛  Deposit ${title}`, '**Time is up. Do not pay this invoice now.** Close it and make a new deposit.\nIf you already paid, press **Submit transaction ID**. Staff check payments that came too late.')], components: [row(submit, btn(`inv:help:${v.id}`, '🛟', 'Call staff'), btn(`inv:close:${v.id}`, '🗑️', 'Close channel'))] };
    case 'cancelled': return { embeds: [embed(VIOLET, `✖️  Deposit ${title}`, 'Cancelled.')], components: [closeRow('inv', v.id)] };
  }
}

const STATE = { open: 'Waiting for payment', checking: 'Confirming on the blockchain', review: 'Needs a decision', paid: 'Approved', rejected: 'Rejected', expired: 'Time is up', cancelled: 'Cancelled' };
/** For staff: one card per deposit, updated as it goes on. */
export function reviewCard(v: Invoice) {
  const others = v.txid ? rivals(v) : [], done = ['paid', 'rejected', 'cancelled'].includes(v.status);
  return {
    embeds: [embed(v.status === 'paid' ? LIME : done ? VIOLET : others.length ? RED : AMBER, `📥  Deposit #${v.id}: ${STATE[v.status]}`, [
      `<@${v.user_id}>${v.channel ? ` in <#${v.channel}>` : ''}`,
      ...(v.by_staff ? [`Decided by <@${v.by_staff}>`] : []),
      ...(v.reason === 'partial' ? [`Paid ${v.received! < v.ltc ? 'less' : 'more'} than asked. The paid value counts.`] : []),
      ...(v.status !== 'review' ? [] : [v.reason === 'cancelled' ? '**Paid after the player cancelled.** The value uses the price when it was found.' : v.reason === 'late' ? '**Paid too late.** The value uses the price when it was found.' : '**Wrong amount.** Anyone can copy a payment from the blockchain, so ask for proof from the wallet first.']),
      ...(!done && !v.txid ? ['No transaction ID yet. Check your wallet before you approve.'] : []),
      ...(others.length ? [`⚠️ Also claimed by ${others.map((o) => `<@${o}>`).join(', ')}`] : []),
    ].join('\n')).addFields(
      { name: '📥  Asked for', value: `${formatUsd(v.usd)}\n${formatLtc(v.ltc)}`, inline: true },
      ...(v.credit ? [{ name: v.status === 'paid' ? '✅  Added' : '💰  Received', value: `${formatUsd(v.credit)}${v.received ? `\n${formatLtc(v.received)}` : ''}`, inline: true }] : []),
      ...(v.txid ? [{ name: '🔎  Payment', value: `\`${v.txid}\`` }] : []))],
    components: [...(done ? [] : [decide('inv', v.id)]), ...(v.txid ? [row(link('View payment', txUrl(v.txid)))] : [])],
    allowedMentions: { parse: [] },
  };
}

export function withdrawalStatus(w: Withdrawal) {
  const to = { name: '📤  To', value: `\`\`\`\n${w.address}\n\`\`\`` };
  const title = `#${w.id}, ${formatUsd(w.amount)}`;
  if (w.status === 'requested') return { embeds: [embed(AMBER, `📤  Withdrawal ${title}`, `Staff will send **${formatLtc(w.ltc)}**. This channel updates when it is paid.\nCheck the address now. If it is wrong, write here before staff pay.`).addFields(to)], components: [] };
  if (w.status === 'paid') return { embeds: [embed(LIME, `✅  Withdrawal ${title}`, `**${formatLtc(w.ltc)} was sent.**`).addFields(to, ...(w.txid ? [{ name: '🔎  Payment', value: `\`${w.txid}\`` }] : []))], components: [row(...(w.txid ? [link('View payment', txUrl(w.txid))] : []), btn(`wdr:close:${w.id}`, '🗑️', 'Close channel'))] };
  return { embeds: [embed(RED, `✖️  Withdrawal ${title}`, `Staff rejected this. ${formatUsd(w.amount)} is back in your balance.`)], components: [closeRow('wdr', w.id)] };
}
