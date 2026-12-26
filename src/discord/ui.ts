import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, StringSelectMenuBuilder,
  TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { config } from '../config.ts';
import { flagsOf, payout, type Game, type Match } from '../matches.ts';
import { formatLtc } from '../money.ts';
import type { Player, report } from '../report.ts';
import type { Withdrawal } from '../withdrawals.ts';

const GREEN = 0x1f8a5b, AMBER = 0xd9902f, RED = 0xc8443a, SLATE = 0x3d4b5c;
export const GAME = { chess: 'Chess', ludo: 'Ludo' } as const;
const btn = (id: string, emoji: string, label: string, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setEmoji(emoji).setLabel(label).setStyle(style);
export const ICON = { chess: '♟️', ludo: '🎲' } as const;
export const row = (...b: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(b);
const embed = (color: number, title: string, text: string) => new EmbedBuilder().setColor(color).setTitle(title).setDescription(text);
const stakeText = (m: Match) => (m.stake ? `${formatLtc(m.stake)} each` : 'Free practice');
const winnerId = (m: Match) => (m.winner === 0 ? m.p0 : m.p1);
const when = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;

export const lobbyPanel = () => ({
  embeds: [embed(GREEN, '🎮  Play a match', [
    '**1.**  Pick a game and a stake. You are paired with the next player who picks the same.',
    '**2.**  A private thread opens. Get your one-time match key there.',
    '**3.**  Play in your browser. The result and payout are automatic.',
  ].join('\n')).addFields(
    { name: '♟️  Chess', value: `${config.chessMinutes} min + ${config.chessIncrement}s per move`, inline: true },
    { name: '🎲  Ludo', value: `2 players, ${config.ludoTurnSeconds}s per turn`, inline: true },
    { name: '🏆  Winner gets', value: `The pot minus ${config.feeBps / 100}%\nDraws are refunded`, inline: true })],
  components: [
    row(btn('play:chess', ICON.chess, 'Play Chess', ButtonStyle.Success), btn('play:ludo', ICON.ludo, 'Play Ludo', ButtonStyle.Success), btn('waiting', '👀', 'Who is waiting')),
    row(btn('mykey', '🔑', 'My match key', ButtonStyle.Primary), btn('profile', '📊', 'My stats'), btn('howto', '📖', 'How to play'), btn('leave', '🚪', 'Leave queue')),
  ],
});

export const walletPanel = () => ({
  embeds: [embed(SLATE, '💰  Wallet', `Only you can see the replies.${config.network === 'testnet' ? '\n\n🧪  **Test mode:** only testnet LTC works. Do not send real LTC.' : ''}`)
    .addFields(
      { name: '📥  Deposit', value: `From ${formatLtc(config.minDeposit)}\nReady after ${config.confirmations} confirmations`, inline: true },
      { name: '📤  Withdraw', value: `From ${formatLtc(config.minWithdraw)}\nSent by staff`, inline: true },
      { name: '🛡️  Safekey', value: 'Gets your balance back if you lose this Discord account', inline: true })],
  components: [
    row(btn('w:deposit', '📥', 'Deposit', ButtonStyle.Success), btn('w:withdraw', '📤', 'Withdraw', ButtonStyle.Primary), btn('w:balance', '💰', 'Balance'), btn('w:history', '🧾', 'History')),
    row(btn('w:safekey', '🛡️', 'Safekey'), btn('w:recover', '♻️', 'Recover a lost account')),
  ],
});

export const howTo = () => ({ embeds: [embed(GREEN, '📖  How to play', [
  `**♟️ Chess**\nNormal rules. Each side has ${config.chessMinutes} minutes, plus ${config.chessIncrement} seconds for every move. If your time runs out, you lose.`,
  '**🎲 Ludo**\nRoll a 6 to bring a token out. A 6, a capture or a token reaching home gives another roll. Three sixes in a row lose the turn. Stars and start squares are safe. All four tokens home wins.',
  `**⏱️ Missing a turn**\nIn Ludo the game moves for you, and the third miss in a row loses. If a player does not join within ${config.joinMinutes} minutes, both stakes are refunded.`,
].join('\n\n'))] });

export const waitingCard = (q: { game: Game; stake: number; n: number }[]) => ({ embeds: [embed(SLATE, '👀  Waiting for an opponent',
  q.map((x) => `${ICON[x.game]}  **${GAME[x.game]}**  ${x.stake ? formatLtc(x.stake) : 'free practice'}: ${x.n} waiting`).join('\n') || 'Nobody right now. Pick a game and you will be first in line.')] });

export function profileCard(p: Player) {
  const f = (name: string, value: string | number) => ({ name, value: String(value), inline: true });
  const decided = p.wins + p.losses;
  return { embeds: [embed(GREEN, `📊  ${p.user}`, decided ? `Wins **${Math.round((p.wins / decided) * 100)}%** of decided matches` : 'No finished matches yet.')
    .addFields(f('🏆  Won', p.wins), f('💔  Lost', p.losses), f('🤝  Drawn', p.draws),
      f('💰  Balance', formatLtc(p.balance)), f('🎯  Total staked', formatLtc(p.staked)), f('💸  Prizes won', formatLtc(p.won)),
      f('🛡️  Safekey', p.safekey ? 'Saved' : 'Not set'), ...(p.joined_at ? [f('📅  Joined', `<t:${Math.floor(p.joined_at / 1000)}:D>`)] : []))] };
}

export const leaderboardCard = (top: Player[]) => ({
  embeds: [embed(0xd4a72c, '🏆  Leaderboard', top.map((p, i) => `${['🥇', '🥈', '🥉'][i] ?? `**${i + 1}.**`}  <@${p.user_id}>  **${p.wins}** won, ${p.losses} lost`).join('\n') || 'No wins yet. The first spot is open.')
    .setFooter({ text: 'Most wins, all games. Updates by itself.' })],
  allowedMentions: { parse: [] },
});

export const rules = () => ({
  embeds: [embed(AMBER, '📜  Before you start', [
    '• You are 18 or older, and playing for stakes is legal where you live.',
    '• One account per person. No chess engines, scripts or outside help.',
    '• Suspicious matches are held until staff review them.',
    '• If you leave a match, your clock keeps running.',
  ].join('\n'))],
  components: [row(btn('accept', '✅', 'I agree', ButtonStyle.Success))],
});

export const stakePicker = (game: Game) => ({
  content: `${ICON[game]}  **${GAME[game]}**: choose a stake.`,
  components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(`stake:${game}`).setPlaceholder('Stake per player')
      .addOptions(config.stakes.slice(0, 25).map((s) => ({ label: s ? formatLtc(s) : 'Free practice', value: String(s), emoji: s ? '🪙' : '🆓', description: s ? `Winner gets ${formatLtc(s * 2 - Math.floor((s * 2 * config.feeBps) / 10_000))}` : 'No money involved' }))))],
});

export const matchCard = (m: Match) => ({
  content: `<@${m.p0}> <@${m.p1}>`,
  embeds: [embed(GREEN, `${ICON[m.game]}  ${GAME[m.game]} match`, `<@${m.p0}> vs <@${m.p1}>`)
    .addFields(
      { name: 'Stake', value: stakeText(m), inline: true },
      { name: 'Winner gets', value: m.stake ? formatLtc(payout(m)) : 'Bragging rights', inline: true },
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
    : `${formatLtc(payout(m))} paid`;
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

export const withdrawalCard = (w: Withdrawal, notes: string[]) => ({
  embeds: [embed(notes.length ? AMBER : SLATE, `📤  Withdrawal #${w.id}`, `<@${w.user_id}> wants **${formatLtc(w.amount)}**\n\`\`\`\n${w.address}\n\`\`\``)
    .addFields({ name: 'Checks', value: notes.join('\n') || 'Nothing unusual' })],
  components: [row(btn(`wd:paid:${w.id}`, '✅', 'Mark as paid', ButtonStyle.Success), btn(`wd:reject:${w.id}`, '✖️', 'Reject and return', ButtonStyle.Danger))],
});

const input = (id: string, label: string, placeholder: string, max: number) =>
  new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(placeholder).setMaxLength(max).setStyle(TextInputStyle.Short).setRequired(true));
export const withdrawModal = () => new ModalBuilder().setCustomId('withdraw').setTitle('Withdraw LTC')
  .addComponents(input('amount', 'Amount in LTC', '0.05', 20), input('address', 'Your Litecoin address', config.network === 'mainnet' ? 'ltc1...' : 'tltc1...', 100));
export const recoverModal = () => new ModalBuilder().setCustomId('recover').setTitle('Recover a lost account')
  .addComponents(input('key', 'Safekey of your old account', 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX', 40));
export const replaceKeyModal = () => new ModalBuilder().setCustomId('replacekey').setTitle('Replace your safekey')
  .addComponents(input('key', 'Your current safekey', 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX', 40));
export const safekeyReply = (key: string) => ({
  content: `🛡️  Your safekey:\n\`\`\`\n${key}\n\`\`\`**Save it outside Discord now. It is shown only once.** If you lose this Discord account, use it from a new one to move your balance. Anyone who has it can try to take your balance, and staff will never ask for it.`,
});
export const safekeyMenu = (locked: boolean) => (locked
  ? { content: '**Someone is recovering this account with its safekey.** Withdrawals and matches are paused. If this was not you, press the button and staff will decide.', components: [row(btn('w:dispute', '🚨', 'This was not me', ButtonStyle.Danger))] }
  : { content: 'You already have a safekey. We cannot show it again. If you still have it, you can swap it for a new one. If you lost it, ask staff to reset it.', components: [row(btn('w:replacekey', '🔄', 'Replace safekey'))] });
export const adminReply = (key: string) => ({
  content: 'Your admin panel link. It works once, within 10 minutes. Do not share it.',
  components: [row(new ButtonBuilder().setStyle(ButtonStyle.Link).setEmoji('🖥️').setLabel('Open admin panel').setURL(`${config.publicUrl}/admin.html#${key}`))],
});
export const paidModal = (id: string) => new ModalBuilder().setCustomId(`paid:${id}`).setTitle(`Withdrawal #${id}`)
  .addComponents(input('txid', 'Transaction ID you sent', '64 hex characters', 64));

export function reportCard(title: string, r: ReturnType<typeof report>) {
  const f = (name: string, value: string | number) => ({ name, value: String(value), inline: true });
  return { embeds: [embed(r.problems.length ? RED : SLATE, `📈  ${title}`, r.problems.length ? `**Ledger check failed:**\n${r.problems.join('\n')}` : 'Ledger check passed: every litoshi is accounted for.')
    .addFields(
      f('Chess matches', r.chess), f('Ludo matches', r.ludo), f('Cancelled or refunded', r.refunded),
      f('Deposits', formatLtc(r.deposits)), f('Withdrawals paid', formatLtc(r.withdrawals)), f('Total staked', formatLtc(r.staked)),
      f('Fees earned', formatLtc(r.fees)), ...(r.adjusted ? [f('Added by staff', formatLtc(r.adjusted))] : []), f('Flagged matches', r.flagged), f('Waiting for review', r.held),
      f('Owed to players', formatLtc(r.owed)), f('House balance', formatLtc(r.house)),
      { name: 'Top winners', value: r.top.map((t, i) => `${i + 1}. <@${t.id}>: ${t.wins}`).join('\n') || 'None' })] };
}
