import {
  AttachmentBuilder, ButtonStyle, ChannelType, Client, Events, GatewayIntentBits, MessageFlags, OAuth2Scopes, PermissionFlagsBits as P, PermissionsBitField,
  OverwriteType, SlashCommandBuilder, type ButtonInteraction, type ChatInputCommandInteraction, type Guild, type GuildMember,
  type Interaction, type ModalSubmitInteraction, type RepliableInteraction, type StringSelectMenuInteraction, type TextChannel,
} from 'discord.js';
import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { bus } from '../bus.ts';
import { config } from '../config.ts';
import { db, getSetting, setSetting, sha256 } from '../db.ts';
import { balance, currentOwner, ensureUser, getUser, history, isLocked, UserError } from '../ledger.ts';
import { approveInvoice, cancelInvoice, channelClosed, createInvoice, getInvoice, rejectInvoice, setInvoiceChannel, submitPayment, type Invoice } from '../invoices.ts';
import { getPending, getTip } from '../ltc/explorer.ts';
import { getPrice } from '../ltc/price.ts';
import { enqueue, flagsOf, getMatch, issueKey, leaveQueue, openMatchOf, queueCounts, resolveHeld, setFrozen, type Game, type Match } from '../matches.ts';
import { formatLtc, formatUsd, ltcAmount, parseUsd } from '../money.ts';
import { leaderboard, player, report } from '../report.ts';
import { closeWithdrawal, getWithdrawal, requestWithdrawal, setWithdrawalChannel } from '../withdrawals.ts';
import { issueAdminKey, log } from '../admin.ts';
import { createSafekey, disputeRecovery, hasSafekey, replaceSafekey, startRecovery } from '../recovery.ts';
import { canClaim, claimReferral, decideReferral, friendOffer, getReferral, inviteCode, inviteStats, processReferrals, steps, type Referral } from '../referrals.ts';
import { pubgTop } from '../tournaments.ts';
import { applyRules, backupChannels, readBackup, restoreChannels, type Rule } from './channels.ts';
import { loadEmojis, skin } from './emoji.ts';
import { pubg } from './pubg.ts';
import * as ui from './ui.ts';

const DAY = 86_400_000;

/** Everything /setup needs: make the channels and the staff role, and post in them. */
const NEEDED = [P.ManageChannels, P.ManageRoles, P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles,
  P.ManageMessages, P.PinMessages, P.ManageThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
export const inviteUrl = (clientId: string) =>
  `https://discord.com/oauth2/authorize?client_id=${clientId}&permissions=${new PermissionsBitField(NEEDED).bitfield}&scope=${[OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands].join('+')}`;
export const commands = [
  new SlashCommandBuilder().setName('setup').setDescription('Back up all channels, then create what is missing and set permissions').setDefaultMemberPermissions(P.Administrator),
  new SlashCommandBuilder().setName('backup').setDescription('Save every channel of this server in a file').setDefaultMemberPermissions(P.Administrator),
  new SlashCommandBuilder().setName('restore').setDescription('Bring channels and permissions back from a backup file').setDefaultMemberPermissions(P.Administrator)
    .addAttachmentOption((o) => o.setName('file').setDescription('The file from /backup or /setup').setRequired(true)),
  new SlashCommandBuilder().setName('admin').setDescription('Get a private link to the admin panel').setDefaultMemberPermissions(P.Administrator),
  new SlashCommandBuilder().setName('balance').setDescription('Show your balance'),
  new SlashCommandBuilder().setName('profile').setDescription('Show your stats and balance'),
  new SlashCommandBuilder().setName('invite').setDescription('Show your invite code and referral bonus'),
  new SlashCommandBuilder().setName('leaderboard').setDescription('Show the best players')
    .addStringOption((o) => o.setName('game').setDescription('Game').setRequired(true).addChoices({ name: 'Chess', value: 'chess' }, { name: 'Ludo', value: 'ludo' }, { name: 'PUBG', value: 'pubg' })),
  new SlashCommandBuilder().setName('result').setDescription('Send staff the screenshot of your PUBG tournament result')
    .addAttachmentOption((o) => o.setName('screenshot').setDescription('The result screen').setRequired(true)),
  new SlashCommandBuilder().setName('tournament').setDescription('Staff: open a PUBG tournament')
    .addStringOption((o) => o.setName('title').setDescription('Name of the tournament').setMaxLength(80).setRequired(true))
    .addStringOption((o) => o.setName('mode').setDescription('Team size').setRequired(true).addChoices({ name: 'Solo', value: 'solo' }, { name: 'Duo', value: 'duo' }, { name: 'Squad', value: 'squad' }))
    .addStringOption((o) => o.setName('map').setDescription('Map').setRequired(true).addChoices(...['Erangel', 'Miramar', 'Sanhok', 'Vikendi', 'Livik', 'Other'].map((m) => ({ name: m, value: m }))))
    .addStringOption((o) => o.setName('starts_in').setDescription('Time from now, such as 2h, 90m or 1d 3h').setRequired(true))
    .addStringOption((o) => o.setName('fee').setDescription('Entry fee in dollars, per player or team. 0 is free').setRequired(true))
    .addStringOption((o) => o.setName('prizes').setDescription('Dollars for 1st, 2nd, 3rd and so on, such as 20, 10, 5'))
    .addStringOption((o) => o.setName('kill_prize').setDescription('Dollars for every kill'))
    .addIntegerOption((o) => o.setName('slots').setDescription('Most players or teams').setMinValue(2).setMaxValue(100))
    .addIntegerOption((o) => o.setName('minimum').setDescription('With fewer than this, everyone is refunded').setMinValue(2).setMaxValue(100)),
  new SlashCommandBuilder().setName('report').setDescription('Staff: activity and money report')
    .addIntegerOption((o) => o.setName('days').setDescription('How many days back').setMinValue(1).setMaxValue(365)),
  new SlashCommandBuilder().setName('freeze').setDescription('Staff: stop a player from playing and withdrawing')
    .addUserOption((o) => o.setName('player').setDescription('Player').setRequired(true)),
  new SlashCommandBuilder().setName('unfreeze').setDescription('Staff: unfreeze a player')
    .addUserOption((o) => o.setName('player').setDescription('Player').setRequired(true)),
].map((c) => c.toJSON());

/** Channel names people see. The key is what the database remembers. */
export const NAMES: Record<string, string> = {
  community: '📌 Digi Arena', rules: '📜・rules', announcements: '📣・announcements', chat: '💬・chat', commands: '🤖・commands', media: '📸・media', help: '🛟・help',
  home: '💰 Digi Arena Wallet', wallet: '💰・wallet',
  // The chess keys have no prefix, because these were the only game channels at first.
  arena: '♟️ Chess', play: '♟️・play-chess', matches: '⚔️・chess-matches', results: '📢・chess-results', leaderboard: '🏆・chess-leaderboard',
  ludo: '🎲 Ludo', 'ludo-play': '🎲・play-ludo', 'ludo-matches': '⚔️・ludo-matches', 'ludo-results': '📢・ludo-results', 'ludo-leaderboard': '🏆・ludo-leaderboard',
  pubg: '🔫 PUBG', 'pubg-tournaments': '🔫・tournaments', 'pubg-results': '📢・pubg-results', 'pubg-leaderboard': '🏆・pubg-leaderboard',
  deposits: '📥 Deposits', payouts: '📤 Withdrawals',
  staff: '🛡️ Digi Arena Staff', 'staff-chat': '💬・staff-chat', 'fraud-alerts': '🚨・fraud-alerts', 'deposit-cards': '📥・deposit-requests', withdrawals: '📤・withdrawals', referrals: '🎁・referrals', 'pubg-staff': '🔫・pubg-staff', reports: '📈・reports',
};
/** Names given by earlier versions. */
const OLD_NAMES: Record<string, string[]> = {
  home: ['💰 Arena Wallet'], arena: ['Arena', '🎮 Arena'], staff: ['Arena Staff', '🛡️ Arena Staff'], play: ['play', '🎮・play'], matches: ['matches', '🎲・matches'], results: ['results', '📢・results'], leaderboard: ['leaderboard', '🏆・leaderboard'],
};
const keyOf = (game: Game, key: string) => (game === 'chess' ? key : `ludo-${key}`);

export async function startBot() {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  const channel = async (name: string) => {
    const id = getSetting(`ch:${name}`);
    return id ? ((await client.channels.fetch(id).catch(() => null)) as TextChannel | null) : null;
  };
  const dm = (id: string, text: string) => client.users.send(id, skin(text)).catch(() => { /* DMs closed */ });
  const isStaff = (i: Interaction) => {
    const role = getSetting('staffRole');
    return !!i.memberPermissions?.has(P.Administrator) || (!!role && (i.member as GuildMember).roles.cache.has(role));
  };
  const needStaff = (i: Interaction) => { if (!isStaff(i)) throw new UserError('Only staff can do this.'); };
  const quiet = <T extends object>(m: T) => ({ ...m, ...('content' in m && typeof m.content === 'string' && { content: skin(m.content) }), flags: MessageFlags.Ephemeral as const });
  const say = (i: RepliableInteraction, content: string) => i.reply(quiet({ content }));

  const makeCategory = async (guild: Guild, key: string, permissionOverwrites?: Rule[]) => {
    const c = await guild.channels.create({ name: NAMES[key]!, type: ChannelType.GuildCategory, ...(permissionOverwrites && { permissionOverwrites }) });
    setSetting(`ch:${key}`, c.id);
    return c.id;
  };
  /** One private channel per payment: only the player, staff and the bot can see it. */
  async function openRoom(guild: Guild, key: 'deposits' | 'payouts', name: string, user: string): Promise<TextChannel> {
    const role = getSetting('staffRole');
    if (!role) throw new UserError('The bot is not set up yet. An administrator has to run /setup.');
    const parent = (await channel(key))?.id ?? await makeCategory(guild, key);
    if (guild.channels.cache.filter((c) => c.parentId === parent).size >= 50) throw new UserError('All payment channels are in use. Try again later.');
    const talk = [P.ViewChannel, P.SendMessages, P.AttachFiles];
    return guild.channels.create({
      name, type: ChannelType.GuildText, parent,
      permissionOverwrites: [{ id: guild.id, deny: [P.ViewChannel] }, { id: user, allow: talk }, { id: role, allow: talk }, { id: guild.members.me!.id, allow: [...talk, P.EmbedLinks, P.ManageChannels] }],
    });
  }
  /** A new ticket replaces the finished one, so each player sees one deposit and one withdrawal channel at most. */
  async function closeFinished(table: 'invoices' | 'withdrawals', user: string) {
    for (const r of db.prepare(`SELECT id, channel FROM ${table} WHERE user_id = ? AND channel IS NOT NULL AND status NOT IN ('open','checking','review','requested')`).all(user) as { id: number; channel: string }[]) {
      try { await (await client.channels.fetch(r.channel))?.delete(); } catch { /* already gone */ }
      db.prepare(`UPDATE ${table} SET channel = NULL WHERE id = ?`).run(r.id); if (table === 'invoices') channelClosed(r.id);
    }
  }
  const dollars = (i: ModalSubmitInteraction) => { try { return parseUsd(i.fields.getTextInputValue('amount')); } catch (e) { throw new UserError((e as Error).message); } };

  /** Creates whatever is missing and sets the permissions of the bot's own channels, so it is safe to run again. */
  async function setup(guild: Guild) {
    const me = guild.members.me!, problems: string[] = [];
    let role = getSetting('staffRole') ? await guild.roles.fetch(getSetting('staffRole')!).catch(() => null) : null;
    if (!role) { role = await guild.roles.create({ name: 'Arena Staff', mentionable: false }); setSetting('staffRole', role.id); }
    const all = (allow: bigint[], deny: bigint[] = []): Rule => ({ id: guild.id, type: OverwriteType.Role, allow, deny }), staffCan = (...allow: bigint[]): Rule => ({ id: role.id, type: OverwriteType.Role, allow });
    const botCan: Rule = { id: me.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ManageThreads, P.CreatePrivateThreads, P.SendMessagesInThreads] };
    const readOnly = [all([P.ViewChannel, P.SendMessagesInThreads], [P.SendMessages, P.CreatePublicThreads, P.CreatePrivateThreads]), botCan];
    const staffOnly = [all([], [P.ViewChannel]), staffCan(P.ViewChannel, P.SendMessages, P.AttachFiles, P.EmbedLinks), botCan];
    const staffThreads = [...readOnly, staffCan(P.ManageThreads)];
    // Discord lets a bot set only permissions it has itself. It misses @everyone only if the server already took that from everybody.
    const mention = me.permissions.has(P.MentionEveryone) ? [P.MentionEveryone] : [];
    const news = [...readOnly, staffCan(P.SendMessages, P.AttachFiles, P.EmbedLinks, P.ManageMessages, ...mention)];
    const noThreads = [P.CreatePublicThreads, P.CreatePrivateThreads, ...mention], moderate = staffCan(P.SendMessages, P.AttachFiles, P.EmbedLinks, P.ManageMessages);
    const talk = [all([P.ViewChannel, P.SendMessages], [P.AttachFiles, P.EmbedLinks, ...noThreads]), moderate, botCan];
    const files = [all([P.ViewChannel, P.SendMessages, P.AttachFiles, P.EmbedLinks], noThreads), moderate, botCan];
    const permit = (c: TextChannel, rules: Rule[], key: string) => applyRules(c, rules).catch((e) => { problems.push(c.name ?? key); console.error(`Could not set the permissions of ${key}:`, e.message); });

    /** Gives channels from the first version their new name, but leaves names you chose yourself. */
    const rename = async (c: { name: string; setName(n: string): Promise<unknown> }, key: string) => {
      if ((OLD_NAMES[key] ?? [key]).includes(c.name)) await c.setName(NAMES[key]!).catch((e) => console.error(`Could not rename ${key}:`, e.message));
    };
    const category = async (key: string, rules?: Rule[]) => {
      const old = await channel(key);
      if (old) { await rename(old, key); if (rules) await permit(old, rules, key); return old.id; }
      return makeCategory(guild, key, rules);
    };
    const text = async (key: string, parent: string, topic: string, permissionOverwrites: Rule[], panel?: object, slowmode = 0) => {
      const old = await channel(key);
      if (old) { await rename(old, key); await permit(old, permissionOverwrites, key); }
      const c = old ?? await guild.channels.create({ name: NAMES[key]!, type: ChannelType.GuildText, parent, topic, permissionOverwrites, ...(slowmode && { rateLimitPerUser: slowmode }) });
      setSetting(`ch:${key}`, c.id);
      if (!panel) return;
      const posted = old && getSetting(`msg:${key}`) ? await old.messages.fetch(getSetting(`msg:${key}`)!).catch(() => null) : null;
      if (posted) return void await posted.edit(panel); // running /setup again refreshes the buttons
      const msg = await c.send(panel);
      setSetting(`msg:${key}`, msg.id);
      await msg.pin().catch(() => {});
    };
    const isNew = !await channel('community') || !await channel('home') || !await channel('ludo') || !await channel('pubg');
    const lounge = await category('community');
    await text('rules', lounge, 'Read this first', readOnly); // its card names the other channels, so it is posted last
    await text('announcements', lounge, 'News from staff', news);
    await text('chat', lounge, 'Talk with other players. Pictures go in the media channel', talk, undefined, 3);
    await text('commands', lounge, 'Type / to see the bot commands. Only you see the answers', files, ui.commandsPanel());
    await text('media', lounge, 'Screenshots, clips and pictures', files, undefined, 10);
    await text('help', lounge, 'Questions for staff. Never post your match key or safekey', files, undefined, 5);
    const home = await category('home'), arena = await category('arena');
    const wallet = await channel('wallet');
    if (wallet && wallet.parentId === arena) await wallet.setParent(home, { lockPermissions: false }); // it used to be next to the chess channels
    await text('wallet', home, 'Deposit and withdraw, for all games', readOnly, ui.walletPanel());
    for (const game of ['chess', 'ludo'] as const) {
      const parent = game === 'chess' ? arena : await category('ludo'), name = ui.GAME[game];
      await text(keyOf(game, 'play'), parent, `Find a ${name} opponent`, readOnly, ui.lobbyPanel(game));
      await text(keyOf(game, 'matches'), parent, 'Your private match threads appear here', staffThreads);
      await text(keyOf(game, 'results'), parent, `${name} results`, readOnly);
      await text(keyOf(game, 'leaderboard'), parent, `Best ${name} players`, readOnly, ui.leaderboardCard(game, leaderboard(game)));
    }
    const pubgRoom = await category('pubg');
    await text('pubg-tournaments', pubgRoom, 'Join a tournament', readOnly);
    await text('pubg-results', pubgRoom, 'Tournament winners', readOnly);
    await text('pubg-leaderboard', pubgRoom, 'Best PUBG players', readOnly, ui.pubgBoard(pubgTop()));
    await category('deposits', staffOnly);
    await category('payouts', staffOnly);
    const staff = await category('staff', staffOnly);
    await text('staff-chat', staff, 'Only staff can read this', staffOnly);
    await text('fraud-alerts', staff, 'Flagged matches and held payouts', staffOnly);
    await permit(await depositDesk(), staffOnly, 'deposit-cards');
    await text('withdrawals', staff, 'Withdrawals to pay', staffOnly);
    await permit(await referralDesk(), staffOnly, 'referrals');
    await text('pubg-staff', staff, 'Run tournaments, check screenshots, pay prizes', staffOnly);
    await text('reports', staff, 'Daily reports', staffOnly);
    await text('rules', lounge, 'Read this first', readOnly, ui.serverRules((k) => `<#${getSetting(`ch:${k}`)}>`));
    // Put the sections in a sensible order once. Later runs leave your own order alone.
    if (isNew) await guild.channels.setPositions(['community', 'home', 'arena', 'ludo', 'pubg', 'deposits', 'payouts', 'staff'].map((k, position) => ({ channel: getSetting(`ch:${k}`)!, position }))).catch((e) => console.error('Could not sort the sections:', e.message));
    tours.refresh();
    return problems;
  }

  /** The backup file for an administrator, and in words what is in it. */
  const backupReply = (b: Awaited<ReturnType<typeof backupChannels>>) => ({
    text: [`🧾 **Backup saved:** ${b.channels} channels with their permissions, and ${b.messages} messages.`,
      b.bytes > 9_000_000 ? `The file is too big for Discord. It is on your server: \`${b.file}\`` : 'Download the file and keep it private, because it contains private channels too.',
      b.hidden && 'Discord hid the text of messages that people wrote. To save it too, turn on **Message Content Intent** in the Developer Portal (Bot page), then use `/backup`.',
      b.failed.length && `Messages could not be read in: ${b.failed.slice(0, 20).join(', ')}.`].filter(Boolean).join('\n'),
    files: b.bytes > 9_000_000 ? [] : [new AttachmentBuilder(b.file, { name: b.name })],
  });
  let building = false;
  async function serverCommand(i: ChatInputCommandInteraction) {
    if (!i.memberPermissions?.has(P.Administrator)) throw new UserError('Only administrators can do this.');
    if (building) throw new UserError('Still working on the last /setup, /backup or /restore. Wait until it is finished.');
    building = true;
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const guild = i.guild!;
      let source: ReturnType<typeof readBackup> | null = null;
      if (i.commandName === 'restore') {
        const f = i.options.getAttachment('file', true);
        if (f.size > 25_000_000) throw new UserError('This file is too big.');
        source = readBackup(await (await fetch(f.url, { signal: AbortSignal.timeout(60_000) })).text(), guild.id);
      }
      // Nothing is changed before this worked.
      const saved = await backupChannels(guild).catch((e) => { console.error('Channel backup failed:', e); throw new UserError('The channels could not be backed up, so nothing was changed. Look in the bot log.'); });
      const { text, files } = backupReply(saved);
      log(i.user.id, `saved ${saved.name}`);
      let done = '';
      if (source) {
        const r = await restoreChannels(guild, source);
        log(i.user.id, `restored channels from ${source.at}`);
        done = `✅ **Restored:** ${r.made} channels made again, ${r.fixed} put back as they were.${r.failed.length ? ` These did not work: ${r.failed.slice(0, 20).join(', ')}.` : ''} Old messages are only in the file. Now run \`/setup\` to post missing panels.\n\nHow it was before this restore:\n`;
      } else if (i.commandName === 'setup') {
        const problems = await setup(guild);
        done = `✅ Channels and permissions are ready. Give the <@&${getSetting('staffRole')}> role to your staff.${problems.length ? `\n⚠️ Permissions could not be set in: ${problems.slice(0, 20).join(', ')}. Give the bot access to these channels, then run /setup again.` : ''}\n\nHow it was before:\n`;
      }
      return await i.editReply({ content: skin(done + text), files });
    } finally { building = false; }
  }

  async function command(i: ChatInputCommandInteraction) {
    if (['setup', 'backup', 'restore'].includes(i.commandName)) return serverCommand(i);
    if (i.commandName === 'admin') {
      if (!i.memberPermissions?.has(P.Administrator)) throw new UserError('Only administrators can do this.');
      return i.reply(quiet(ui.adminReply(issueAdminKey(i.user.id))));
    }
    if (i.commandName === 'profile') return i.reply(quiet(ui.profileCard(player(i.user.id)!)));
    if (i.commandName === 'leaderboard') {
      const game = i.options.getString('game', true);
      return i.reply(quiet(game === 'pubg' ? ui.pubgBoard(pubgTop()) : ui.leaderboardCard(game as Game, leaderboard(game as Game))));
    }
    if (i.commandName === 'invite') return i.reply(quiet(getUser(i.user.id)!.accepted_at ? ui.inviteCard(inviteCode(i.user.id), inviteStats(i.user.id), canClaim(i.user.id)) : ui.rules()));
    if (i.commandName === 'result') return tours.result(i);
    if (i.commandName === 'tournament') return tours.create(i);
    if (i.commandName === 'balance') return i.reply(quiet(ui.note('💰  Your balance', `# ${formatUsd(balance(i.user.id))}`)));
    needStaff(i);
    if (i.commandName === 'report') {
      const days = i.options.getInteger('days') ?? 1;
      return i.reply(quiet(ui.reportCard(`Last ${days} day${days > 1 ? 's' : ''}`, report(Date.now() - days * DAY, Date.now()))));
    }
    const target = i.options.getUser('player', true);
    ensureUser(target.id, target.displayName, target.username, false);
    setFrozen(target.id, i.commandName === 'freeze');
    return say(i, `<@${target.id}> is now ${i.commandName === 'freeze' ? 'frozen' : 'active'}.`);
  }

  async function button(i: ButtonInteraction) {
    const [action, a = '', b = ''] = i.customId.split(':');
    const me = i.user.id;
    if (action === 'accept') {
      db.prepare('UPDATE users SET accepted_at = COALESCE(accepted_at, ?) WHERE id = ?').run(Date.now(), me);
      await i.update({ ...ui.note('✅  Thanks', 'Press the button you wanted again.', ui.LIME), components: canClaim(me) ? [ui.claimButton()] : [] });
      return giveSafekey(i);
    }
    if ((['play', 'w'].includes(action!) || i.customId.startsWith('t:join:')) && !getUser(me)!.accepted_at) return i.reply(quiet(ui.rules()));
    switch (action) {
      case 'play': return i.reply(quiet(ui.stakePicker(a as Game)));
      case 'waiting': return i.reply(quiet(ui.waitingCard(queueCounts().filter((q) => !a || q.game === a))));
      case 'profile': return i.reply(quiet(ui.profileCard(player(me)!)));
      case 'howto': return i.reply(quiet(ui.howTo((a || undefined) as Game | undefined)));
      case 'leave': return say(i, leaveQueue(me) ? 'You left the queue.' : 'You are not in a queue.');
      case 'key': return i.reply(quiet(ui.keyReply(issueKey(a, me))));
      case 'mykey': {
        const m = openMatchOf(me);
        if (!m) throw new UserError('You have no open match.');
        return i.reply(quiet(ui.keyReply(issueKey(m.id, me))));
      }
      case 'help': {
        const m = getMatch(a);
        if (!m || (m.p0 !== me && m.p1 !== me)) throw new UserError('You are not a player in this match.');
        await (await channel('fraud-alerts'))?.send({ content: `<@&${getSetting('staffRole')}> <@${me}> asked for help in <#${m.thread_id}>`, allowedMentions: { roles: [getSetting('staffRole')!] } });
        return say(i, 'Staff have been called to this thread.');
      }
      case 'w': return wallet(i, a);
      case 't': return tours.button(i);
      case 'held': {
        needStaff(i);
        const m = resolveHeld(b, a as 'release' | 'refund' | 'freeze' | 'freeze-winner');
        const label = { release: 'Winner paid', refund: 'Both refunded', freeze: 'Both refunded and frozen', 'freeze-winner': 'Both refunded, winner frozen' }[a];
        return i.update({ ...ui.fraudCard(m), content: `${label} by <@${me}>`, components: [], allowedMentions: { parse: [] } });
      }
      case 'ref': {
        needStaff(i);
        const r = getReferral(Number(b));
        if (!r) throw new UserError('This referral no longer exists.');
        await i.deferUpdate();
        if (r.status !== 'review') { await i.editReply(ui.referralCard(r)).catch(() => {}); throw new UserError('This referral was already decided.'); }
        decideReferral(r.id, me, a === 'approve');
        return log(me, `${a === 'approve' ? 'approved' : 'rejected'} referral #${r.id}`);
      }
      case 'inv': return invoiceButton(i, a, Number(b));
      case 'wdr': {
        const w = getWithdrawal(Number(b));
        if (!w || w.channel !== i.channelId || w.status === 'requested' || (w.user_id !== me && !isStaff(i))) throw new UserError('This channel cannot be closed yet.');
        await i.deferUpdate();
        return i.channel?.delete();
      }
      case 'wd': {
        needStaff(i);
        if (getWithdrawal(Number(b))?.status !== 'requested') throw new UserError('This withdrawal was already closed.');
        if (a === 'approve' || a === 'paid') return i.showModal(ui.approveWithdrawalModal(Number(b)));
        await i.deferUpdate();
        closeWithdrawal(Number(b), me, false);
        return log(me, `rejected withdrawal #${b}`);
      }
    }
  }

  /** Sends a safekey by DM to a player who has none. An existing key is never replaced. */
  async function giveSafekey(i: ButtonInteraction | ModalSubmitInteraction) {
    const me = i.user.id;
    if (hasSafekey(me) || isLocked(me) || getUser(me)?.moved_to) return;
    const key = createSafekey(me);
    const sent = await client.users.send(me, ui.safekeyDm(key)).then(() => true, () => false);
    await i.followUp(quiet(sent ? { content: '🛡️ Your safekey was sent to you by DM. Save it outside Discord.' } : ui.safekeyReply(key))); // DMs closed: show it here
  }

  async function wallet(i: ButtonInteraction, what: string) {
    const me = i.user.id;
    if (what === 'balance') return i.reply(quiet(ui.note('💰  Your balance', `# ${formatUsd(balance(me))}`)));
    if (what === 'invite') return i.reply(quiet(ui.inviteCard(inviteCode(me), inviteStats(me), canClaim(me))));
    if (what === 'copyinvite') return say(i, ui.inviteText(inviteCode(me)));
    if (what === 'claim') return i.showModal(ui.claimModal());
    if (what === 'safekey') return i.reply(quiet(isLocked(me) || hasSafekey(me) ? ui.safekeyMenu(isLocked(me)) : ui.safekeyReply(createSafekey(me))));
    if (what === 'replacekey') return i.showModal(ui.replaceKeyModal());
    if (what === 'recover') return i.showModal(ui.recoverModal());
    if (what === 'dispute') { disputeRecovery(me); return say(i, 'Recovery stopped. Your account stays paused until staff decide.'); }
    if (what === 'withdraw') return i.showModal(ui.withdrawModal());
    if (what === 'history') {
      const names: Record<string, string> = { deposit: 'Deposit', stake: 'Stake', payout: 'Win', refund: 'Refund', withdraw_hold: 'Withdrawal', withdraw_return: 'Withdrawal returned', recovery: 'Account recovery', adjust_in: 'Added by staff', adjust_out: 'Removed by staff', entry: 'Tournament entry', entry_refund: 'Entry returned', prize: 'Tournament prize', referral: 'Referral bonus', deposit_bonus: 'First deposit bonus' };
      return i.reply(quiet(ui.note('🧾  History', history(me).map((h) => `<t:${Math.floor(h.at / 1000)}:d> ${names[h.kind] ?? h.kind}: **${h.dst === me ? '+' : '-'}${formatUsd(h.amount)}**`).join('\n') || 'No activity yet.')));
    }
    if (!config.ltcAddress) throw new UserError('Deposits are not set up yet.');
    return i.showModal(ui.depositModal());
  }

  /** The staff channel for deposit cards. Made on first use, so an update does not need /setup. */
  let desk: Promise<TextChannel> | null = null;
  const depositDesk = () => (desk ??= findDesk().finally(() => { desk = null; }));
  async function findDesk(): Promise<TextChannel> {
    const found = await channel('deposit-cards');
    if (found) return found;
    const role = getSetting('staffRole'), guild = await client.guilds.fetch(config.guildId);
    if (!role) throw new Error('run /setup first');
    const c = await guild.channels.create({
      name: NAMES['deposit-cards']!, type: ChannelType.GuildText, parent: (await channel('staff'))?.id ?? null, topic: 'Every deposit, with Approve and Reject',
      permissionOverwrites: [{ id: guild.id, deny: [P.ViewChannel] }, { id: role, allow: [P.ViewChannel, P.SendMessages] }, { id: client.user!.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles] }],
    });
    // Cards used to be in the withdrawals channel. Unfinished ones are posted again in the new one.
    const before = await channel('withdrawals');
    for (const { m } of db.prepare(`SELECT staff_message m FROM invoices WHERE staff_message IS NOT NULL AND status IN ('open','checking','review','expired')`).all() as { m: string }[]) await before?.messages.delete(m).catch(() => {});
    db.prepare('UPDATE invoices SET staff_message = NULL').run();
    setSetting('ch:deposit-cards', c.id);
    return c;
  }
  /** The staff channel for referrals, also made on first use. */
  let refDesk: Promise<TextChannel> | null = null;
  const referralDesk = () => (refDesk ??= (async () => {
    const found = await channel('referrals');
    if (found) return found;
    const role = getSetting('staffRole'), guild = await client.guilds.fetch(config.guildId);
    if (!role) throw new Error('run /setup first');
    const c = await guild.channels.create({
      name: NAMES.referrals!, type: ChannelType.GuildText, parent: (await channel('staff'))?.id ?? null, topic: 'Check invited players, then pay the bonus',
      permissionOverwrites: [{ id: guild.id, deny: [P.ViewChannel] }, { id: role, allow: [P.ViewChannel, P.SendMessages] }, { id: client.user!.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles] }],
    });
    setSetting('ch:referrals', c.id);
    return c;
  })().finally(() => { refDesk = null; }));
  async function referralToStaff(r: Referral) {
    const msg = await (await referralDesk()).send(ui.referralCard(r));
    db.prepare('UPDATE referrals SET staff_message = ? WHERE id = ?').run(msg.id, r.id);
    // It may have been decided in the admin panel while the card was being posted.
    const now = getReferral(r.id);
    if (now && now.status !== 'review') await (await referralDesk()).messages.edit(msg.id, ui.referralCard(now));
  }
  const called = new Map<number, number>();
  /** Keeps one card per deposit in the staff channel. When staff must act, a new one replaces it, because edits do not notify anyone. */
  async function staffCard(v: Invoice, ping = false) {
    const c = await depositDesk();
    const card = ui.reviewCard(v), role = getSetting('staffRole');
    const old = getInvoice(v.id)!.staff_message;
    const act = ping || v.status === 'review';
    if (old && !act) return void await c.messages.edit(old, card).catch(() => {});
    if (!act && v.status !== 'open' && v.status !== 'checking') return;
    if (old) await c.messages.delete(old).catch(() => {});
    const msg = await c.send(ping ? { ...card, content: `<@&${role}> <@${v.user_id}> asked for help`, allowedMentions: { roles: [role!] } } : card);
    db.prepare('UPDATE invoices SET staff_message = ? WHERE id = ?').run(msg.id, v.id);
  }

  async function invoiceButton(i: ButtonInteraction, what: string, id: number) {
    const v = getInvoice(id);
    if (!v) throw new UserError('This deposit no longer exists.');
    if (['approve', 'credit', 'reject'].includes(what)) {
      needStaff(i);
      if (v.status === 'paid' || v.status === 'cancelled') throw new UserError('This deposit was already decided.');
      if (what !== 'reject') return i.showModal(ui.approveDepositModal(v));
      await i.deferUpdate();
      rejectInvoice(id, i.user.id);
      return log(i.user.id, `rejected deposit #${id}`);
    }
    if (what === 'close') {
      if (v.channel !== i.channelId || ['open', 'checking', 'review'].includes(v.status) || (v.user_id !== i.user.id && !isStaff(i))) throw new UserError('This channel cannot be closed yet.');
      await i.deferUpdate();
      channelClosed(id);
      return i.channel?.delete();
    }
    if (v.user_id !== i.user.id) throw new UserError('Only the player who made this deposit can do that.');
    if (what === 'help') {
      if (Date.now() - (called.get(id) ?? 0) < 10 * 60_000) throw new UserError('Staff were already called. They will answer here.');
      called.set(id, Date.now());
      await staffCard(v, true);
      return say(i, 'Staff have been called. Post a screenshot of your payment here.');
    }
    if (what === 'submit') return i.showModal(ui.txidModal(id));
    if (what === 'amount') return say(i, ltcAmount(v.ltc)); // alone in a message, so a phone copies just this
    if (what === 'address') return say(i, v.address);
    if (what === 'cancel') return i.reply(quiet({ content: 'Cancel this deposit? Do not cancel if you already sent the payment.', components: [ui.row(ui.btn(`inv:cancelyes:${id}`, '✖️', 'Yes, cancel', ButtonStyle.Danger))] }));
    if (what === 'cancelyes') {
      cancelInvoice(id, i.user.id);
      await i.update({ content: 'Cancelled.', components: [] });
      if (v.channel === i.channelId) return i.channel?.delete();
    }
  }

  async function select(i: StringSelectMenuInteraction) {
    const game = i.customId.split(':')[1] as Game;
    const stake = Number(i.values[0]);
    const m = enqueue(i.user.id, game, stake);
    return i.update({ ...ui.note(m ? '🎮  Opponent found' : '⏳  Looking for an opponent', m ? 'Your private thread is opening now. You will be pinged.' : `Looking for a ${ui.GAME[game]} opponent (${stake ? formatUsd(stake) : 'free'}). You will be pinged. The search ends after 10 minutes.`, ui.LIME), components: [] });
  }

  async function modal(i: ModalSubmitInteraction) {
    if (i.customId === 'withdraw') {
      const amount = dollars(i);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const id = requestWithdrawal(i.user.id, i.fields.getTextInputValue('address'), amount, await getPrice());
      await closeFinished('withdrawals', i.user.id);
      // The money is already reserved and staff know, so a missing channel must not look like a failure.
      const room = await openRoom(i.guild!, 'payouts', `📤・withdraw-${id}`, i.user.id).catch((e) => { console.error('Withdrawal channel:', e.message); return null; });
      if (!room) return i.editReply(`Withdrawal #${id} for ${formatUsd(amount)} was sent to staff. You will get a DM when it is paid.`);
      const msg = await room.send({ content: `<@${i.user.id}>`, ...ui.withdrawalStatus(getWithdrawal(id)!) });
      setWithdrawalChannel(id, room.id, msg.id);
      if (getWithdrawal(id)!.status !== 'requested') await msg.edit(ui.withdrawalStatus(getWithdrawal(id)!));
      return i.editReply(`Your withdrawal is here: <#${room.id}>`);
    }
    if (i.customId === 'deposit') {
      const amount = dollars(i);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const [price, tip, pending] = await Promise.all([getPrice(), getTip().catch(() => null), config.ltcAddress ? getPending(config.ltcAddress).catch(() => null) : null]);
      const v = createInvoice(i.user.id, amount, price, tip, pending);
      try {
        await closeFinished('invoices', i.user.id);
        const room = await openRoom(i.guild!, 'deposits', `📥・deposit-${v.id}`, i.user.id);
        const png = await QRCode.toBuffer(`litecoin:${v.address}?amount=${ltcAmount(v.ltc)}`, { width: 320, margin: 2 });
        const msg = await room.send({ content: `<@${i.user.id}>`, ...ui.invoiceCard(v), files: [new AttachmentBuilder(png, { name: 'pay.png' })] });
        setInvoiceChannel(v.id, room.id, msg.id);
        await msg.pin().catch(() => {});
        await staffCard(getInvoice(v.id)!).catch((e) => console.error('Staff card:', e.message));
        await i.editReply(`Your payment details are here: <#${room.id}>`);
        return await giveSafekey(i).catch((e) => console.error('Safekey:', e.message)); // the deposit itself is fine
      } catch (e) { cancelInvoice(v.id, i.user.id); throw e; }
    }
    if (i.customId.startsWith('txid:')) {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const v = await submitPayment(Number(i.customId.split(':')[1]), i.user.id, i.fields.getTextInputValue('txid'));
      return i.editReply(v.status === 'paid' ? `✅ ${formatUsd(v.credit!)} was added. Your balance is **${formatUsd(balance(i.user.id))}**.`
        : v.status === 'checking' ? `⏳ Your transaction is real and matches. It is added after ${config.confirmations} confirmations.` : '🛡️ Your payment was found, but staff have to check it.');
    }
    if (i.customId === 'claim') {
      const r = claimReferral(i.user.id, i.fields.getTextInputValue('code'));
      await i.reply(quiet({ content: `✅ Saved. <@${r.referrer_id}> invited you. ${steps ? `When you ${steps}, staff` : 'Staff'} check it, and then they get their bonus.${friendOffer && ` After that you get **${friendOffer.replace('their', 'your')}**. If you deposit before staff decide, it is added when they approve.`}`, allowedMentions: { parse: [] } }));
      return processReferrals(); // to staff at once, if nothing else is needed
    }
    if (i.customId === 'replacekey') return i.reply(quiet(ui.safekeyReply(replaceSafekey(i.user.id, i.fields.getTextInputValue('key')))));
    if (i.customId === 'recover') {
      const r = startRecovery(i.user.id, i.fields.getTextInputValue('key'));
      return say(i, `Safekey accepted. Your balance moves to this account <t:${Math.floor(r.ready_at / 1000)}:R>, once any open match, tournament or withdrawal is finished.`);
    }
    if (/^t(join|room|res):/.test(i.customId)) return tours.modal(i);
    needStaff(i);
    const id = Number(i.customId.split(':')[1]), txid = i.fields.getTextInputValue('txid');
    if (i.customId.startsWith('invok:')) {
      const usd = dollars(i);
      approveInvoice(id, i.user.id, usd, txid);
      log(i.user.id, `approved deposit #${id}: ${formatUsd(usd)}`);
      return say(i, `✅ Deposit #${id} approved. ${formatUsd(usd)} was added.`);
    }
    closeWithdrawal(id, i.user.id, true, txid);
    log(i.user.id, `approved withdrawal #${id}`);
    return say(i, `✅ Withdrawal #${id} approved.`);
  }

  client.on(Events.InteractionCreate, async (i) => {
    if (!i.isRepliable()) return;
    try {
      if (i.isButton() && i.customId === 'keysaved') return void (await i.update({ content: skin('🛡️ Removed. Keep your safekey somewhere safe outside Discord.'), components: [] })); // pressed in a DM
      if (i.guildId !== config.guildId) return void (await say(i, 'This bot only works in its own server.'));
      ensureUser(i.user.id, i.user.displayName, i.user.username);
      if (i.isChatInputCommand()) await command(i);
      else if (i.isButton()) await button(i);
      else if (i.isStringSelectMenu()) await select(i);
      else if (i.isModalSubmit()) await modal(i);
    } catch (e) {
      if (!(e instanceof UserError)) console.error('Interaction failed:', e);
      const content = e instanceof UserError ? e.message : 'Something went wrong. Please try again.';
      await (i.deferred || i.replied ? i.followUp(quiet({ content })) : say(i, content)).catch(() => {});
    }
  });

  /* ---------- game events to channels ---------- */

  const safely = <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) => (...a: A) => void fn(...a).catch((e) => console.error('Discord update failed:', e.message));
  const tours = pubg({ channel, isStaff, safely });
  /** Until /setup makes the Ludo channels, Ludo keeps using the first ones. */
  const gameChannel = async (game: Game, key: string) => (await channel(keyOf(game, key))) ?? channel(key);
  const inThread = async (m: Match, msg: object) => {
    const t = m.thread_id ? await client.channels.fetch(m.thread_id).catch(() => null) : null;
    if (t?.isThread()) { await t.send(msg); return t; }
    return null;
  };

  bus.on('match:created', safely(async (m) => {
    const parent = await gameChannel(m.game, 'matches');
    if (!parent) throw new Error('run /setup first');
    const t = await parent.threads.create({ name: `${ui.ICON[m.game]} ${ui.GAME[m.game]} ${m.id}`, type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 60 });
    db.prepare('UPDATE matches SET thread_id = ? WHERE id = ?').run(t.id, m.id);
    await t.send(ui.matchCard(m)); // the mention adds both players
  }));
  bus.on('match:started', safely((m) => inThread(m, { content: 'Both players joined. The match has started.' })));
  /** Possible chess cheating pings staff. All other alerts just appear, as before. */
  const alertStaff = async (m: Match) => {
    const role = getSetting('staffRole'), card = ui.fraudCard(m), ping = role && flagsOf(m.id).some((f) => f.code.startsWith('ENGINE'));
    await (await channel('fraud-alerts'))?.send(ping ? { ...card, content: `<@&${role}>`, allowedMentions: { roles: [role] } } : card);
  };
  bus.on('match:flagged', safely((id) => alertStaff(getMatch(id)!)));
  bus.on('match:ended', safely(async (e) => {
    const m = getMatch(e.id)!;
    if (m.risk > 0) await alertStaff(m);
    if (m.started_at) await (await gameChannel(m.game, 'results'))?.send(ui.resultCard(m));
    const t = await inThread(m, ui.resultCard(m));
    if (t && m.status !== 'held') setTimeout(() => void t.edit({ locked: true, archived: true }).catch(() => {}), 5 * 60_000).unref();
  }));
  bus.on('match:resolved', safely(async (m) => {
    await (await gameChannel(m.game, 'results'))?.send(ui.resultCard(m));
    const t = await inThread(m, ui.resultCard(m));
    if (t) setTimeout(() => void t.edit({ locked: true, archived: true }).catch(() => {}), 5 * 60_000).unref();
  }));
  /** Updates the card in a payment channel and, if something is worth a ping, says so below it. */
  const updateRoom = async (room: string | null, message: string | null, card: { embeds: object[]; components: object[] }, ping?: string, keep = false) => {
    const c = room ? (await client.channels.fetch(room).catch(() => null)) as TextChannel | null : null;
    if (!c || !message) return false;
    await c.messages.edit(message, { ...card, ...(keep ? {} : { attachments: [] }) } as object); // the QR code stays while the invoice is open
    if (ping) await c.send(ping);
    return true;
  };
  bus.on('invoice', safely(async (v) => {
    await staffCard(v);
    if (v.status === 'cancelled') return;
    const owner = currentOwner(v.user_id);
    const text = v.status === 'paid' ? `✅ <@${owner}> **${formatUsd(v.credit!)}** was added to your account. Your balance is **${formatUsd(balance(owner))}**.`
      : v.status === 'rejected' ? `<@${v.user_id}> This deposit was not accepted.` : v.status === 'expired' ? `<@${v.user_id}> The time to pay is over.`
      : v.status === 'checking' ? `⏳ <@${v.user_id}> Transaction verified. **${formatUsd(v.credit!)}** is added after ${config.confirmations} confirmations.`
      : v.status === 'review' ? `🛡️ <@${v.user_id}> Payment found, but staff have to check it.` : undefined;
    const shown = await updateRoom(v.channel, v.message, ui.invoiceCard(v), text, v.status === 'open');
    if (v.status === 'paid' && (!shown || owner !== v.user_id)) await dm(owner, `Your deposit of ${formatUsd(v.credit!)} was added. Balance: ${formatUsd(balance(owner))}.`);
  }));
  bus.on('referral:deposit', safely(({ user, amount }) => dm(user, `🎁 You got **${formatUsd(amount)}** extra for your first deposit. Balance: ${formatUsd(balance(user))}.`)));
  bus.on('referral', safely(async (r) => {
    if (r.status === 'review') return referralToStaff(r);
    if (r.staff_message) await (await referralDesk()).messages.edit(r.staff_message, ui.referralCard(r)).catch(() => {});
    const to = currentOwner(r.referrer_id), name = getUser(r.user_id)!.name;
    await dm(to, r.status === 'paid' ? `🎁 Staff approved your referral of **${name}**. **${formatUsd(r.bonus)}** was added. Balance: ${formatUsd(balance(to))}.` : `Your referral of **${name}** was not approved, so there is no bonus for it. If you think this is wrong, ask in the help channel.`);
  }));
  bus.on('withdrawal:requested', safely(async ({ id, notes }) => {
    const msg = await (await channel('withdrawals'))?.send(ui.withdrawalCard(getWithdrawal(id)!, notes));
    if (msg) db.prepare('UPDATE withdrawals SET staff_message = ? WHERE id = ?').run(msg.id, id);
  }));

  bus.on('withdrawal:closed', safely(async ({ id }) => {
    const w = getWithdrawal(id)!;
    const by = (db.prepare('SELECT by_staff FROM withdrawals WHERE id = ?').get(id) as { by_staff: string }).by_staff;
    if (w.staff_message) await (await channel('withdrawals'))?.messages.edit(w.staff_message, { ...ui.withdrawalCard(w, []), content: skin(`${w.status === 'paid' ? '✅ Approved' : '⛔ Rejected'} by <@${by}>${w.txid ? `: \`${w.txid}\`` : ''}`), components: [], allowedMentions: { parse: [] } }).catch(() => {});
    const text = w.status === 'paid' ? `Your withdrawal of ${formatUsd(w.amount)} was sent: ${formatLtc(w.ltc)}.${w.txid ? ` Transaction: ${w.txid}` : ''}` : `Your withdrawal of ${formatUsd(w.amount)} was rejected and returned to your balance.`;
    if (!await updateRoom(w.channel, w.message, ui.withdrawalStatus(w), `<@${w.user_id}> ${text}`)) await dm(w.user_id, text);
  }));
  /** Brings payments opened by an earlier version up to date: current buttons for the player, a card for staff. */
  /** Posted panels follow the code: after an update they are edited once, without /setup. */
  const refreshPanels = safely(async () => {
    for (const [key, panel] of [['wallet', ui.walletPanel()], ['play', ui.lobbyPanel('chess')], ['ludo-play', ui.lobbyPanel('ludo')]] as const) {
      const id = getSetting(`msg:${key}`), now = sha256(JSON.stringify(panel) + panel.files.map((f) => sha256(readFileSync(f.attachment, 'base64'))));
      if (!id || getSetting(`panel:${key}`) === now) continue;
      try { await (await (await channel(key))?.messages.fetch(id))?.edit(panel as object); setSetting(`panel:${key}`, now); } catch (e) { console.error(`Could not update ${key}:`, (e as Error).message); }
    }
  });
  const refreshOpen = safely(async () => {
    if (!getSetting('staffRole')) return; // /setup was not run yet
    await depositDesk();
    const edit = async (room: string | null, message: string | null, { embeds, components }: { embeds: object[]; components: object[] }) => {
      const c = room && message ? (await client.channels.fetch(room).catch(() => null)) as TextChannel | null : null;
      await c?.messages.edit(message!, { embeds, components } as object).catch(() => {});
    };
    for (const v of db.prepare(`SELECT * FROM invoices WHERE channel IS NOT NULL AND status IN ('open','checking','review')`).all() as Invoice[]) {
      await edit(v.channel, v.message, ui.invoiceCard(v));
      if (!v.staff_message) await staffCard(v);
    }
    for (const r of db.prepare(`SELECT * FROM referrals WHERE status = 'review' AND staff_message IS NULL`).all() as Referral[]) await referralToStaff(r);
    for (const { id } of db.prepare(`SELECT id FROM withdrawals WHERE channel IS NOT NULL AND status = 'requested'`).all() as { id: number }[]) {
      const w = getWithdrawal(id)!;
      await edit(w.channel, w.message, ui.withdrawalStatus(w));
    }
  });
  /** Finished payment channels are removed after a day. The record stays in the database. */
  const sweep = safely(async () => {
    const old = Date.now() - DAY;
    for (const table of ['invoices', 'withdrawals'])
      for (const r of db.prepare(`SELECT id, channel FROM ${table} WHERE channel IS NOT NULL AND closed_at < ? AND status NOT IN ('open','checking','review','requested') LIMIT 20`).all(old) as { id: number; channel: string }[]) {
        try { await (await client.channels.fetch(r.channel))?.delete(); } catch (e) { if ((e as { code?: number }).code !== 10003) { console.error('Could not remove a payment channel:', (e as Error).message); continue; } } // 10003: already gone
        db.prepare(`UPDATE ${table} SET channel = NULL WHERE id = ?`).run(r.id); if (table === 'invoices') channelClosed(r.id);
      }
  });
  /** Match threads are deleted some days after the match. Held matches keep theirs until staff decide. */
  const sweepThreads = safely(async () => {
    for (const m of db.prepare(`SELECT id, thread_id FROM matches WHERE thread_id IS NOT NULL AND status IN ('settled','refunded') AND ended_at < ? LIMIT 25`).all(Date.now() - config.matchDays * DAY) as { id: string; thread_id: string }[]) {
      try { await (await client.channels.fetch(m.thread_id))?.delete(); } catch (e) { if ((e as { code?: number }).code !== 10003) { console.error('Could not delete a match thread:', (e as Error).message); continue; } } // 10003: already gone
      db.prepare('UPDATE matches SET thread_id = NULL WHERE id = ?').run(m.id);
    }
  });
  bus.on('recovery', safely(async (r) => {
    const text = {
      pending: `<@${r.newId}> is recovering <@${r.oldId}> with its safekey.`,
      disputed: `Recovery of <@${r.oldId}> by <@${r.newId}> needs a decision in the admin panel (/admin).`,
      done: `<@${r.oldId}> was recovered to <@${r.newId}>.`,
      denied: `Recovery of <@${r.oldId}> by <@${r.newId}> was denied.`,
    }[r.status];
    if (r.status === 'pending') await dm(r.oldId, 'Someone used the safekey of your Digi Arena account to move it to another Discord account. If this was not you, open the wallet channel, press **Safekey**, then **This was not me**.');
    if (r.status === 'done') await dm(r.newId, `Your account was recovered. Balance: ${formatUsd(balance(r.newId))}. Create a new safekey in the wallet channel.`);
    if (r.status === 'denied') await dm(r.newId, 'Staff denied your account recovery.');
    await (await channel('fraud-alerts'))?.send({ content: text, allowedMentions: { parse: [] } });
  }));

  /* ---------- daily report ---------- */

  const daily = safely(async () => {
    const today = Math.floor(Date.now() / DAY) * DAY;
    if (Number(getSetting('lastReport') ?? 0) >= today) return;
    const c = await channel('reports');
    if (!c) return;
    await c.send(ui.reportCard(`Daily report for ${new Date(today - DAY).toISOString().slice(0, 10)}`, report(today - DAY, today)));
    setSetting('lastReport', String(today));
  });

  /** Edits the leaderboard messages, only when something changed. */
  const shown = new Map<string, string>();
  const refreshBoard = safely(async () => {
    for (const [key, card] of [['leaderboard', ui.leaderboardCard('chess', leaderboard('chess'))], ['ludo-leaderboard', ui.leaderboardCard('ludo', leaderboard('ludo'))], ['pubg-leaderboard', ui.pubgBoard(pubgTop())]] as const) {
      const id = getSetting(`msg:${key}`), now = JSON.stringify(card);
      if (!id || now === shown.get(key)) continue;
      try { await (await (await channel(key))?.messages.fetch(id))?.edit(card); shown.set(key, now); } catch (e) { console.error(`Could not update ${key}:`, (e as Error).message); }
    }
  });

  client.once(Events.ClientReady, async (c) => {
    try {
      const guild = await c.guilds.fetch(config.guildId);
      await guild.commands.set(commands);
      console.log(`Discord bot online as ${c.user.tag} in ${guild.name}`);
      // Cards posted before this is done have ordinary emojis. A slow upload must not hold up everything else.
      await Promise.race([loadEmojis(c).catch((e) => console.error('Emojis were not uploaded, so ordinary ones are used:', e.message)), new Promise((r) => setTimeout(r, 120_000).unref())]);
      refreshPanels();
      daily();
      setInterval(daily, 60_000);
      refreshOpen();
      sweep();
      setInterval(sweep, 10 * 60_000);
      sweepThreads();
      setInterval(sweepThreads, 10 * 60_000);
      tours.refresh();
      tours.sweep();
      setInterval(tours.sweep, 10 * 60_000);
      refreshBoard();
      setInterval(refreshBoard, 2 * 60_000);
    } catch (e) {
      // The commonest setup mistake, so say exactly what to do rather than only what failed.
      console.error(`\nCould not open the server in GUILD_ID (${config.guildId}): ${(e as Error).message}`);
      const servers = [...c.guilds.cache.values()];
      if (servers.length) {
        console.error(`\n${c.user.tag} is in ${servers.length === 1 ? 'this server' : 'these servers'}. Put the right ID in GUILD_ID:`);
        for (const g of servers) console.error(`  ${g.id}  ${g.name}`);
        console.error('\nIf the server you want is missing, invite the bot to it:');
      } else console.error(`\n${c.user.tag} is not in any server yet. Invite it, then start again:`);
      console.error(`  ${inviteUrl(c.user.id)}\n`);
      process.exit(1);
    }
  });
  client.on(Events.Error, (e) => console.error('Discord error:', e.message));
  await client.login(config.discordToken);
  return client;
}
