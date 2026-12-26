import {
  AttachmentBuilder, ChannelType, Client, Events, GatewayIntentBits, MessageFlags, OAuth2Scopes, PermissionFlagsBits as P, PermissionsBitField,
  SlashCommandBuilder, type ButtonInteraction, type ChatInputCommandInteraction, type Guild, type GuildMember,
  type Interaction, type ModalSubmitInteraction, type RepliableInteraction, type StringSelectMenuInteraction, type TextChannel,
} from 'discord.js';
import QRCode from 'qrcode';
import { bus } from '../bus.ts';
import { config } from '../config.ts';
import { db, getSetting, setSetting } from '../db.ts';
import { balance, ensureUser, getUser, history, isLocked, UserError } from '../ledger.ts';
import { depositAddress } from '../ltc/address.ts';
import { enqueue, getMatch, issueKey, leaveQueue, openMatchOf, queueCounts, resolveHeld, setFrozen, type Game, type Match } from '../matches.ts';
import { formatLtc, parseLtc } from '../money.ts';
import { leaderboard, player, report } from '../report.ts';
import { closeWithdrawal, getWithdrawal, requestWithdrawal } from '../withdrawals.ts';
import { issueAdminKey } from '../admin.ts';
import { createSafekey, disputeRecovery, hasSafekey, replaceSafekey, startRecovery } from '../recovery.ts';
import * as ui from './ui.ts';

const DAY = 86_400_000;

/** Everything /setup needs: make the channels and the staff role, and post in them. */
const NEEDED = [P.ManageChannels, P.ManageRoles, P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles,
  P.ManageMessages, P.PinMessages, P.ManageThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
export const inviteUrl = (clientId: string) =>
  `https://discord.com/oauth2/authorize?client_id=${clientId}&permissions=${new PermissionsBitField(NEEDED).bitfield}&scope=${[OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands].join('+')}`;
export const commands = [
  new SlashCommandBuilder().setName('setup').setDescription('Create the arena channels').setDefaultMemberPermissions(P.Administrator),
  new SlashCommandBuilder().setName('admin').setDescription('Get a private link to the admin panel').setDefaultMemberPermissions(P.Administrator),
  new SlashCommandBuilder().setName('balance').setDescription('Show your balance'),
  new SlashCommandBuilder().setName('profile').setDescription('Show your stats and balance'),
  new SlashCommandBuilder().setName('leaderboard').setDescription('Show the players with the most wins'),
  new SlashCommandBuilder().setName('report').setDescription('Staff: activity and money report')
    .addIntegerOption((o) => o.setName('days').setDescription('How many days back').setMinValue(1).setMaxValue(365)),
  new SlashCommandBuilder().setName('freeze').setDescription('Staff: stop a player from playing and withdrawing')
    .addUserOption((o) => o.setName('player').setDescription('Player').setRequired(true)),
  new SlashCommandBuilder().setName('unfreeze').setDescription('Staff: unfreeze a player')
    .addUserOption((o) => o.setName('player').setDescription('Player').setRequired(true)),
].map((c) => c.toJSON());

/** Channel names people see. The key is what the database remembers. */
export const NAMES: Record<string, string> = {
  arena: '🎮 Arena', play: '🎮・play', wallet: '💰・wallet', matches: '🎲・matches', results: '📢・results', leaderboard: '🏆・leaderboard',
  staff: '🛡️ Arena Staff', 'fraud-alerts': '🚨・fraud-alerts', withdrawals: '📤・withdrawals', reports: '📈・reports',
};
const OLD_NAMES: Record<string, string> = { arena: 'Arena', staff: 'Arena Staff' };

export async function startBot() {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  const channel = async (name: string) => {
    const id = getSetting(`ch:${name}`);
    return id ? ((await client.channels.fetch(id).catch(() => null)) as TextChannel | null) : null;
  };
  const dm = (id: string, text: string) => client.users.send(id, text).catch(() => { /* DMs closed */ });
  const isStaff = (i: Interaction) => {
    const role = getSetting('staffRole');
    return !!i.memberPermissions?.has(P.Administrator) || (!!role && (i.member as GuildMember).roles.cache.has(role));
  };
  const needStaff = (i: Interaction) => { if (!isStaff(i)) throw new UserError('Only staff can do this.'); };
  const quiet = <T extends object>(m: T) => ({ ...m, flags: MessageFlags.Ephemeral as const });
  const say = (i: RepliableInteraction, content: string) => i.reply(quiet({ content }));

  /** Creates whatever is missing, so it is safe to run again. */
  async function setup(guild: Guild) {
    const me = guild.members.me!;
    let role = getSetting('staffRole') ? await guild.roles.fetch(getSetting('staffRole')!).catch(() => null) : null;
    if (!role) { role = await guild.roles.create({ name: 'Arena Staff', mentionable: false }); setSetting('staffRole', role.id); }
    const botCan = { id: me.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ManageThreads, P.CreatePrivateThreads, P.SendMessagesInThreads] };
    const readOnly = [{ id: guild.id, deny: [P.SendMessages, P.CreatePublicThreads, P.CreatePrivateThreads], allow: [P.ViewChannel, P.SendMessagesInThreads] }, botCan];
    const staffOnly = [{ id: guild.id, deny: [P.ViewChannel] }, { id: role.id, allow: [P.ViewChannel, P.SendMessages] }, botCan];
    const staffThreads = [...readOnly, { id: role.id, allow: [P.ManageThreads] }];

    /** Gives channels from the first version their new name, but leaves names you chose yourself. */
    const rename = async (c: { name: string; setName(n: string): Promise<unknown> }, key: string) => {
      if (c.name === (OLD_NAMES[key] ?? key)) await c.setName(NAMES[key]!).catch((e) => console.error(`Could not rename ${key}:`, e.message));
    };
    const category = async (key: string) => {
      const old = await channel(key);
      if (old) { await rename(old, key); return old.id; }
      const c = await guild.channels.create({ name: NAMES[key]!, type: ChannelType.GuildCategory });
      setSetting(`ch:${key}`, c.id);
      return c.id;
    };
    const text = async (key: string, parent: string, topic: string, permissionOverwrites: typeof staffOnly | typeof readOnly, panel?: object) => {
      const old = await channel(key);
      if (old) await rename(old, key);
      const c = old ?? await guild.channels.create({ name: NAMES[key]!, type: ChannelType.GuildText, parent, topic, permissionOverwrites });
      setSetting(`ch:${key}`, c.id);
      if (!panel) return;
      const posted = old && getSetting(`msg:${key}`) ? await old.messages.fetch(getSetting(`msg:${key}`)!).catch(() => null) : null;
      if (posted) return void await posted.edit(panel); // running /setup again refreshes the buttons
      const msg = await c.send(panel);
      setSetting(`msg:${key}`, msg.id);
      await msg.pin().catch(() => {});
    };
    const arena = await category('arena');
    await text('play', arena, 'Find an opponent', readOnly, ui.lobbyPanel());
    await text('wallet', arena, 'Deposit and withdraw LTC', readOnly, ui.walletPanel());
    await text('matches', arena, 'Your private match threads appear here', staffThreads);
    await text('results', arena, 'Automatic match reports', readOnly);
    await text('leaderboard', arena, 'Players with the most wins', readOnly, ui.leaderboardCard(leaderboard()));
    const staff = await category('staff');
    await text('fraud-alerts', staff, 'Flagged matches and held payouts', staffOnly);
    await text('withdrawals', staff, 'Withdrawals to pay', staffOnly);
    await text('reports', staff, 'Daily reports', staffOnly);
  }

  async function command(i: ChatInputCommandInteraction) {
    if (i.commandName === 'setup') {
      if (!i.memberPermissions?.has(P.Administrator)) throw new UserError('Only administrators can do this.');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await setup(i.guild!);
      return i.editReply(`Channels are ready. Give the <@&${getSetting('staffRole')}> role to the people who review matches and pay withdrawals.`);
    }
    if (i.commandName === 'admin') {
      if (!i.memberPermissions?.has(P.Administrator)) throw new UserError('Only administrators can do this.');
      return i.reply(quiet(ui.adminReply(issueAdminKey(i.user.id))));
    }
    if (i.commandName === 'profile') return i.reply(quiet(ui.profileCard(player(i.user.id)!)));
    if (i.commandName === 'leaderboard') return i.reply(quiet(ui.leaderboardCard(leaderboard())));
    if (i.commandName === 'balance') return say(i, `Your balance is **${formatLtc(balance(i.user.id))}**.`);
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
      return i.update({ content: 'Thanks. Press the button you wanted again.', embeds: [], components: [] });
    }
    if (['play', 'w'].includes(action!) && !getUser(me)!.accepted_at) return i.reply(quiet(ui.rules()));
    switch (action) {
      case 'play': return i.reply(quiet(ui.stakePicker(a as Game)));
      case 'waiting': return i.reply(quiet(ui.waitingCard(queueCounts())));
      case 'profile': return i.reply(quiet(ui.profileCard(player(me)!)));
      case 'howto': return i.reply(quiet(ui.howTo()));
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
      case 'held': {
        needStaff(i);
        const m = resolveHeld(b, a as 'release' | 'refund' | 'freeze');
        const label = { release: 'Winner paid', refund: 'Both refunded', freeze: 'Both refunded and frozen' }[a];
        return i.update({ ...ui.fraudCard(m), content: `${label} by <@${me}>`, components: [], allowedMentions: { parse: [] } });
      }
      case 'wd': {
        needStaff(i);
        if (a === 'paid') return i.showModal(ui.paidModal(b));
        const w = closeWithdrawal(Number(b), me, null);
        return i.update({ content: `Rejected by <@${me}>. ${formatLtc(w.amount)} was returned.`, components: [], allowedMentions: { parse: [] } });
      }
    }
  }

  async function wallet(i: ButtonInteraction, what: string) {
    const me = i.user.id;
    if (what === 'balance') return say(i, `Your balance is **${formatLtc(balance(me))}**.`);
    if (what === 'safekey') return i.reply(quiet(isLocked(me) || hasSafekey(me) ? ui.safekeyMenu(isLocked(me)) : ui.safekeyReply(createSafekey(me))));
    if (what === 'replacekey') return i.showModal(ui.replaceKeyModal());
    if (what === 'recover') return i.showModal(ui.recoverModal());
    if (what === 'dispute') { disputeRecovery(me); return say(i, 'Recovery stopped. Your account stays paused until staff decide.'); }
    if (what === 'withdraw') return i.showModal(ui.withdrawModal());
    if (what === 'history') {
      const names: Record<string, string> = { deposit: 'Deposit', stake: 'Stake', payout: 'Win', refund: 'Refund', withdraw_hold: 'Withdrawal', withdraw_return: 'Withdrawal returned', recovery: 'Account recovery', adjust_in: 'Added by staff', adjust_out: 'Removed by staff' };
      return say(i, history(me).map((h) => `<t:${Math.floor(h.at / 1000)}:d> ${names[h.kind] ?? h.kind}: **${h.dst === me ? '+' : '-'}${formatLtc(h.amount)}**`).join('\n') || 'No activity yet.');
    }
    if (!config.ltcXpub) throw new UserError('Deposits are not set up yet.');
    const address = depositAddress(me);
    const png = await QRCode.toBuffer(`litecoin:${address}`, { width: 320, margin: 2 });
    return i.reply(quiet({
      content: `Send **${config.network === 'testnet' ? 'testnet ' : ''}LTC only** to your personal address:\n\`\`\`\n${address}\n\`\`\`Minimum ${formatLtc(config.minDeposit)}. Smaller payments are not credited. Credited after ${config.confirmations} confirmations.`,
      files: [new AttachmentBuilder(png, { name: 'deposit.png' })],
    }));
  }

  async function select(i: StringSelectMenuInteraction) {
    const game = i.customId.split(':')[1] as Game;
    const stake = Number(i.values[0]);
    const m = enqueue(i.user.id, game, stake);
    return i.update({ content: m ? 'Opponent found. Your private thread is opening in the matches channel.' : `Looking for a ${ui.GAME[game]} opponent (${stake ? formatLtc(stake) : 'free'}). You will be pinged. The search ends after 10 minutes.`, components: [] });
  }

  async function modal(i: ModalSubmitInteraction) {
    if (i.customId === 'withdraw') {
      let amount: number;
      try { amount = parseLtc(i.fields.getTextInputValue('amount')); } catch (e) { throw new UserError((e as Error).message); }
      const id = requestWithdrawal(i.user.id, i.fields.getTextInputValue('address'), amount);
      return say(i, `Withdrawal #${id} for ${formatLtc(amount)} was sent to staff. You will get a DM when it is paid.`);
    }
    if (i.customId === 'replacekey') return i.reply(quiet(ui.safekeyReply(replaceSafekey(i.user.id, i.fields.getTextInputValue('key')))));
    if (i.customId === 'recover') {
      const r = startRecovery(i.user.id, i.fields.getTextInputValue('key'));
      return say(i, `Safekey accepted. Your balance moves to this account <t:${Math.floor(r.ready_at / 1000)}:R>, once any open match or withdrawal is finished.`);
    }
    needStaff(i);
    const w = closeWithdrawal(Number(i.customId.split(':')[1]), i.user.id, i.fields.getTextInputValue('txid').trim());
    if (i.isFromMessage()) await i.update({ content: `Paid by <@${i.user.id}>: \`${w.txid}\``, components: [], allowedMentions: { parse: [] } });
  }

  client.on(Events.InteractionCreate, async (i) => {
    if (!i.isRepliable()) return;
    try {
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
  const inThread = async (m: Match, msg: object) => {
    const t = m.thread_id ? await client.channels.fetch(m.thread_id).catch(() => null) : null;
    if (t?.isThread()) { await t.send(msg); return t; }
    return null;
  };

  bus.on('match:created', safely(async (m) => {
    const parent = await channel('matches');
    if (!parent) throw new Error('run /setup first');
    const t = await parent.threads.create({ name: `${ui.ICON[m.game]} ${ui.GAME[m.game]} ${m.id}`, type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 60 });
    db.prepare('UPDATE matches SET thread_id = ? WHERE id = ?').run(t.id, m.id);
    await t.send(ui.matchCard(m)); // the mention adds both players
  }));
  bus.on('match:started', safely((m) => inThread(m, { content: 'Both players joined. The match has started.' })));
  bus.on('match:ended', safely(async (e) => {
    const m = getMatch(e.id)!;
    if (m.risk > 0) await (await channel('fraud-alerts'))?.send(ui.fraudCard(m));
    if (m.started_at) await (await channel('results'))?.send(ui.resultCard(m));
    const t = await inThread(m, ui.resultCard(m));
    if (t && m.status !== 'held') setTimeout(() => void t.edit({ locked: true, archived: true }).catch(() => {}), 5 * 60_000);
  }));
  bus.on('match:resolved', safely(async (m) => {
    await (await channel('results'))?.send(ui.resultCard(m));
    const t = await inThread(m, ui.resultCard(m));
    if (t) setTimeout(() => void t.edit({ locked: true, archived: true }).catch(() => {}), 5 * 60_000);
  }));
  bus.on('deposit:pending', (d) => void dm(d.userId, `We see your deposit of ${formatLtc(d.amount)}. It will be credited after ${config.confirmations} confirmations.`));
  bus.on('deposit:credited', (d) => void dm(d.userId, `Your deposit of ${formatLtc(d.amount)} was credited. Balance: ${formatLtc(balance(d.userId))}.`));
  bus.on('withdrawal:requested', safely(async ({ id, notes }) => (await channel('withdrawals'))?.send(ui.withdrawalCard(getWithdrawal(id)!, notes))));

  bus.on('withdrawal:closed', (w) => void dm(w.userId, w.txid
    ? `Your withdrawal of ${formatLtc(w.amount)} was sent. Transaction: ${w.txid}`
    : `Your withdrawal of ${formatLtc(w.amount)} was rejected and returned to your balance.`));
  bus.on('recovery', safely(async (r) => {
    const text = {
      pending: `<@${r.newId}> is recovering <@${r.oldId}> with its safekey.`,
      disputed: `Recovery of <@${r.oldId}> by <@${r.newId}> needs a decision in the admin panel (/admin).`,
      done: `<@${r.oldId}> was recovered to <@${r.newId}>.`,
      denied: `Recovery of <@${r.oldId}> by <@${r.newId}> was denied.`,
    }[r.status];
    if (r.status === 'pending') await dm(r.oldId, 'Someone used the safekey of your arena account to move it to another Discord account. If this was not you, open the wallet channel, press **Safekey**, then **This was not me**.');
    if (r.status === 'done') await dm(r.newId, `Your account was recovered. Balance: ${formatLtc(balance(r.newId))}. Create a new safekey in the wallet channel.`);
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

  /** Edits the leaderboard message, only when something changed. */
  let shown = '';
  const refreshBoard = safely(async () => {
    const id = getSetting('msg:leaderboard'), card = ui.leaderboardCard(leaderboard()), now = JSON.stringify(card);
    if (!id || now === shown) return;
    await (await (await channel('leaderboard'))?.messages.fetch(id))?.edit(card);
    shown = now;
  });

  client.once(Events.ClientReady, async (c) => {
    try {
      const guild = await c.guilds.fetch(config.guildId);
      await guild.commands.set(commands);
      console.log(`Discord bot online as ${c.user.tag} in ${guild.name}`);
      daily();
      setInterval(daily, 60_000);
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
