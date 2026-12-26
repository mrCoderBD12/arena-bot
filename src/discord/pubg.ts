import {
  ActionRowBuilder, AttachmentBuilder, ButtonStyle, escapeMarkdown, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle,
  type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction, type TextChannel,
} from 'discord.js';
import { log } from '../admin.ts';
import { bus } from '../bus.ts';
import { db, getSetting } from '../db.ts';
import { UserError } from '../ledger.ts';
import { formatUsd, parseUsd } from '../money.ts';
import {
  cancelTournament, createTournament, enterResults, entriesOf, entryOf, getTournament, joinTournament, leaveTournament, linesOf, parseDelay,
  payTournament, playedBy, prizeFor, prizesOf, SEATS, sendRoom, type Mode, type Tournament,
} from '../tournaments.ts';
import { skin } from './emoji.ts';
import { AMBER, btn, embed, LIME, RED, row, VIOLET } from './ui.ts';

const MODE: Record<Mode, string> = { solo: 'Solo', duo: 'Duo', squad: 'Squad' };
const MEDAL = ['🥇', '🥈', '🥉'];
const at = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>\n<t:${Math.floor(ms / 1000)}:R>`;
const field = (name: string, value: string) => ({ name, value, inline: true });
const quiet = <T extends object>(m: T) => ({ ...m, ...('content' in m && typeof m.content === 'string' && { content: skin(m.content) }), flags: MessageFlags.Ephemeral as const });
const dollars = (text: string) => { try { return parseUsd(text); } catch (e) { throw new UserError((e as Error).message); } };
const orZero = (text: string | null) => (!text?.trim() || /^\$?0+(\.0*)?$/.test(text.trim()) ? 0 : dollars(text));
const prizeText = (t: Tournament) => [...prizesOf(t).map((p, i) => `${MEDAL[i] ?? `**${i + 1}.**`} ${formatUsd(p)}`), ...(t.kill_prize ? [`🎯 ${formatUsd(t.kill_prize)} per kill`] : [])].join('\n');
const winners = (t: Tournament, limit: number) => {
  const all = entriesOf(t.id), lines = linesOf(t);
  const text = lines.slice(0, limit).map((l) => {
    const e = all.find((x) => x.slot === l.slot)!, prize = prizeFor(t, l);
    return `${MEDAL[l.place - 1] ?? `**${l.place}.**`} <@${e.user_id}> ${escapeMarkdown(e.name)} (slot ${l.slot}), ${l.kills} kills${prize ? `: **${formatUsd(prize)}**` : ''}`;
  });
  return text.join('\n') + (lines.length > limit ? `\nand ${lines.length - limit} more` : '');
};

const STATE = { open: '🟢 Open', closed: '🔒 Joining closed', review: '🕓 Checking results', done: '🏁 Finished', cancelled: '🚫 Cancelled' };
export function tournamentCard(t: Tournament) {
  const n = entriesOf(t.id).length, over = t.status === 'done' || t.status === 'cancelled';
  return {
    embeds: [embed(t.status === 'open' ? LIME : t.status === 'cancelled' ? RED : over ? VIOLET : AMBER, `🔫  ${escapeMarkdown(t.title)}`, t.status === 'cancelled' ? `**Cancelled:** ${t.reason}. Entry fees were returned.` : t.status === 'done' ? winners(t, 10)
        : t.status === 'open' ? `Joining closes <t:${Math.floor(t.closes_at / 1000)}:R>. You can leave until then.${t.mode === 'solo' ? '' : ' One player joins and pays for the whole team, and receives its prize.'}`
        : t.room_id ? 'The room is open. Press **Room details**. After the match, send your screenshot with `/result`.' : 'Wait here. You are pinged when the room is open.', t.status === 'done' ? 'trophy' : 'drop')
      .addFields(field('Status', STATE[t.status]), field('📅  Starts', at(t.starts_at)), field('🎮  Mode', `${MODE[t.mode]}, ${t.map}`),
        field('🎫  Entry fee', t.fee ? `${formatUsd(t.fee)}${t.mode === 'solo' ? '' : ' per team'}` : 'Free'), field(t.mode === 'solo' ? '👀  Players' : '👀  Teams', `${n} of ${t.slots}\nMinimum ${t.min}`), field('🏆  Prizes', prizeText(t)))
      .setFooter({ text: `Tournament ${t.id}. Not run or sponsored by PUBG.` })],
    components: over || t.status === 'review' ? [] : [t.status === 'open' && !t.room_id
      ? row(btn(`t:join:${t.id}`, '✅', 'Join', ButtonStyle.Success), btn(`t:leave:${t.id}`, '🚪', 'Leave'), btn(`t:mine:${t.id}`, '🎫', 'My slot'))
      : row(btn(`t:room:${t.id}`, '🔑', 'Room details', ButtonStyle.Success), btn(`t:mine:${t.id}`, '🎫', 'My slot'))],
    allowedMentions: { parse: [] },
  };
}

export function tournamentDesk(t: Tournament) {
  const n = entriesOf(t.id).length, total = linesOf(t).reduce((a, l) => a + prizeFor(t, l), 0);
  const next = {
    open: 'Players are joining. Create the custom room in PUBG, then press **Send room**. This also closes joining.',
    closed: t.room_id ? `Room \`${escapeMarkdown(t.room_id)}\` was sent. When the match is over, press **Enter results**.` : '**Create the custom room in PUBG and press Send room.** If that does not happen within an hour of the start, everyone is refunded.',
    review: `**Check these results before you approve.** Prizes cannot be taken back.\n\n${winners(t, 25)}`,
    done: `Prizes were paid.\n\n${winners(t, 25)}`, cancelled: `Cancelled: ${t.reason}. Entry fees were returned.`,
  }[t.status];
  const list = btn(`t:list:${t.id}`, '📋', 'Player list'), cancel = btn(`t:cancel:${t.id}`, '🚫', 'Cancel', ButtonStyle.Danger);
  const room = btn(`t:setroom:${t.id}`, '🔑', t.room_id ? 'Change room' : 'Send room', t.room_id ? ButtonStyle.Secondary : ButtonStyle.Primary);
  return {
    embeds: [embed(t.status === 'review' ? AMBER : t.status === 'done' ? LIME : t.status === 'cancelled' ? RED : VIOLET, `🔫  #${t.id} ${escapeMarkdown(t.title)}`, next)
      .addFields(field('Status', STATE[t.status]), field('📅  Starts', at(t.starts_at)), field('👀  Joined', `${n} of ${t.slots}, minimum ${t.min}`),
        field('💰  Fees collected', formatUsd(n * t.fee)), ...(t.results ? [field('💸  Prizes to pay', formatUsd(total))] : [field('🏆  Prizes', prizeText(t))]))],
    components: t.status === 'open' ? [row(room, list, cancel)]
      : t.status === 'closed' ? [row(...(t.room_id ? [btn(`t:results:${t.id}`, '🏁', 'Enter results', ButtonStyle.Success)] : []), room, list, cancel)]
      : t.status === 'review' ? [row(btn(`t:pay:${t.id}:${t.rev}`, '✅', 'Approve and pay', ButtonStyle.Success), btn(`t:results:${t.id}`, '✏️', 'Change results'), list, cancel)] : [row(list)],
    allowedMentions: { parse: [] },
  };
}

const box = (id: string, label: string, o: { hint?: string; max?: number; long?: boolean; optional?: boolean; value?: string }) => {
  const f = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(o.long ? TextInputStyle.Paragraph : TextInputStyle.Short).setMaxLength(o.max ?? 40).setRequired(!o.optional);
  if (o.hint) f.setPlaceholder(o.hint);
  if (o.value) f.setValue(o.value);
  return new ActionRowBuilder<TextInputBuilder>().addComponents(f);
};
const form = (id: string, title: string, ...rows: ActionRowBuilder<TextInputBuilder>[]) => new ModalBuilder().setCustomId(id).setTitle(title).addComponents(...rows);
const joinModal = (t: Tournament) => form(`tjoin:${t.id}`, t.fee ? `Join for ${formatUsd(t.fee)}` : 'Join for free',
  box('name', 'Your PUBG name', { hint: 'Exactly as in the game' }), box('pubgid', 'Your PUBG ID', { hint: 'The number in your game profile', max: 24 }),
  ...(t.mode === 'solo' ? [] : [box('team', 'Teammates: PUBG name and ID', { hint: 'One teammate per line', long: true, max: 300 })]));

export interface PubgTools {
  channel(name: string): Promise<TextChannel | null>;
  isStaff(i: ButtonInteraction | ChatInputCommandInteraction | ModalSubmitInteraction): boolean;
  safely<A extends unknown[]>(fn: (...a: A) => Promise<unknown>): (...a: A) => void;
}

/** Everything Discord does for PUBG tournaments. */
export function pubg({ channel, isStaff, safely }: PubgTools) {
  const staff = (i: Parameters<PubgTools['isStaff']>[0]) => { if (!isStaff(i)) throw new UserError('Only staff can do this.'); };
  const find = (id: number) => { const t = getTournament(id); if (!t) throw new UserError('This tournament no longer exists.'); return t; };
  const shots = new Map<string, number>();

  async function create(i: ChatInputCommandInteraction) {
    staff(i);
    if (!await channel('pubg-tournaments') || !await channel('pubg-staff')) throw new UserError('The PUBG channels are missing. An administrator has to run /setup.');
    const text = (k: string) => i.options.getString(k), mode = i.options.getString('mode', true) as Mode;
    const slots = i.options.getInteger('slots') ?? SEATS[mode], prizes = (text('prizes') ?? '').split(/[,\s]+/).filter(Boolean).map(dollars);
    const t = createTournament({
      title: text('title')!, map: text('map')!, mode, startsIn: parseDelay(text('starts_in')!), fee: orZero(text('fee')), slots,
      min: i.options.getInteger('minimum') ?? Math.min(slots, Math.max(2, prizes.length)), prizes, killPrize: orZero(text('kill_prize')),
    });
    log(i.user.id, `created tournament #${t.id}: ${t.title}`);
    const cost = prizes.reduce((a, p) => a + p, 0) - t.fee * t.min;
    return i.reply(quiet({ content: `Tournament #${t.id} is open in <#${(await channel('pubg-tournaments'))!.id}>. Run it from <#${(await channel('pubg-staff'))!.id}>.${cost > 0 ? `\n⚠️ If only ${t.min} join, the fees do not cover the prizes and you pay **${formatUsd(cost)}** yourself${t.kill_prize ? ', plus kills' : ''}.` : t.kill_prize ? '\n⚠️ Kill prizes come on top of the fixed prizes, so check that the fees cover them.' : ''}` }));
  }

  /** Players send their screenshot here. It goes to staff only. */
  async function result(i: ChatInputCommandInteraction) {
    const file = i.options.getAttachment('screenshot', true), t = playedBy(i.user.id);
    if (!t) throw new UserError('You are not in a tournament that was just played.');
    if (!/^image\/(png|jpeg|webp)$/.test(file.contentType ?? '') || file.size > 8_000_000) throw new UserError('Send a PNG or JPG picture up to 8 MB.');
    const key = `${t.id}:${i.user.id}`, n = shots.get(key) ?? 0;
    if (n >= 3) throw new UserError('You already sent 3 screenshots for this tournament.');
    const desk = await channel('pubg-staff');
    if (!desk) throw new UserError('The staff channel is missing. Tell staff.');
    shots.set(key, n + 1);
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const e = entryOf(t.id, i.user.id)!;
    try {
      await desk.send({ content: skin(`📸 Tournament #${t.id}, **slot ${e.slot}**: <@${i.user.id}> ${escapeMarkdown(e.name)} (\`${e.pubg_id}\`)`), files: [new AttachmentBuilder(file.url, { name: `slot-${e.slot}.${file.contentType!.slice(6)}` })], allowedMentions: { parse: [] } });
    } catch (err) { shots.set(key, n); throw err; }
    return i.editReply('Your screenshot was sent to staff.');
  }

  async function button(i: ButtonInteraction) {
    const [, what, a, rev] = i.customId.split(':'), t = find(Number(a)), me = i.user.id, e = entryOf(t.id, me);
    switch (what) {
      case 'join':
        if (e) throw new UserError(`You already joined. Your slot is ${e.slot}.`);
        if (t.status !== 'open') throw new UserError('Joining is closed for this tournament.');
        return i.showModal(joinModal(t));
      case 'leave': leaveTournament(t.id, me); return i.reply(quiet({ content: `You left.${t.fee ? ` ${formatUsd(t.fee)} is back in your balance.` : ''}` }));
      case 'mine': return i.reply(quiet({ content: e ? `🎫 Your slot is **${e.slot}**, as ${escapeMarkdown(e.name)} (\`${e.pubg_id}\`).` : 'You have not joined this tournament.', allowedMentions: { parse: [] } }));
      case 'room':
        if (!e) throw new UserError('Only players who joined can see the room.');
        if (!t.room_id) throw new UserError('The room is not open yet. You will be pinged here.');
        return i.reply(quiet({ content: `🔑 Room ID:\n\`\`\`\n${t.room_id.replaceAll('`', '')}\n\`\`\`Password:\n\`\`\`\n${t.room_pass?.replaceAll('`', '') || 'none'}\n\`\`\`Sit in **slot ${e.slot}**. Do not share this with anyone${t.mode === 'solo' ? '' : ' outside your team'}.` }));
    }
    staff(i);
    switch (what) {
      case 'setroom': return i.showModal(form(`troom:${t.id}`, 'Send the room to all players', box('room', 'Room ID', { value: t.room_id ?? '' }), box('pass', 'Password', { optional: true, value: t.room_pass ?? '' })));
      case 'results': return i.showModal(form(`tres:${t.id}`, 'Results, best first', box('lines', 'One line each: slot number, then kills', { long: true, max: 1500, hint: '7 12\n3 5\n21 9', value: linesOf(t).map((l) => `${l.slot} ${l.kills}`).join('\n') })));
      case 'list': {
        const res = new Map(linesOf(t).map((l) => [l.slot, l]));
        const csv = [['slot', 'name', 'pubg_id', 'discord_id', 'team', 'place', 'kills', 'prize'], ...entriesOf(t.id).map((x) => { const l = res.get(x.slot); return [x.slot, x.name, x.pubg_id, x.user_id, x.team.replace(/\s*\n\s*/g, ' / '), l?.place ?? '', l?.kills ?? '', l ? formatUsd(prizeFor(t, l)) : '']; })].map((r) => r.join(' | ')).join('\n');
        return i.reply(quiet({ files: [new AttachmentBuilder(Buffer.from(csv), { name: `tournament-${t.id}.txt` })] }));
      }
      case 'cancel': return i.reply(quiet({ content: `Cancel **${escapeMarkdown(t.title)}** and return every entry fee?`, components: [row(btn(`t:cancelyes:${t.id}`, '🚫', 'Yes, cancel it', ButtonStyle.Danger))] }));
      case 'cancelyes': cancelTournament(t.id, 'cancelled by staff'); log(me, `cancelled tournament #${t.id}`); return i.update({ content: 'Cancelled. Entry fees were returned.', components: [] });
      case 'pay': await i.deferUpdate(); payTournament(t.id, Number(rev)); return log(me, `paid the prizes of tournament #${t.id}`);
    }
  }

  async function modal(i: ModalSubmitInteraction) {
    const [kind, a] = i.customId.split(':'), id = Number(a), get = (k: string) => i.fields.getTextInputValue(k);
    if (kind === 'tjoin') {
      const t = find(id), e = joinTournament(id, i.user.id, get('name'), get('pubgid'), t.mode === 'solo' ? '' : get('team'));
      return i.reply(quiet({ content: `✅ You are in. Your slot is **${e.slot}**.${t.fee ? ` ${formatUsd(t.fee)} was taken from your balance.` : ''}\nYou are pinged in this channel when the room opens, about 15 minutes before the start.` }));
    }
    staff(i);
    if (kind === 'troom') { sendRoom(id, get('room'), get('pass')); log(i.user.id, `sent the room of tournament #${id}`); return i.reply(quiet({ content: 'The room was sent to everyone who joined.' })); }
    enterResults(id, get('lines')); log(i.user.id, `entered results of tournament #${id}`);
    return i.reply(quiet({ content: 'Results saved. Check them on the card, then press **Approve and pay**.' }));
  }

  /** Mentions everyone who joined, in as many messages as Discord needs. */
  async function ping(t: Tournament, text: string) {
    const c = await channel('pubg-tournaments'), ids = entriesOf(t.id).map((e) => e.user_id);
    for (let k = 0; k < ids.length; k += 70) {
      const users = ids.slice(k, k + 70);
      const m = await c?.send({ content: skin(`${text}\n${users.map((u) => `<@${u}>`).join(' ')}`), allowedMentions: { users } });
      if (m) setTimeout(() => void m.delete().catch(() => {}), 3 * 3_600_000).unref();
    }
  }
  /** Shows the newest state in both channels. fresh: post the staff card again, because edits do not notify anyone. */
  async function draw(id: number, fresh = false) {
    const [pub, desk] = [await channel('pubg-tournaments'), await channel('pubg-staff')];
    const put = async (c: TextChannel | null, column: 'message' | 'staff_message', card: object, again: boolean) => {
      const old = getTournament(id)![column];
      if (!c) return;
      if (old && !again) return void await c.messages.edit(old, card);
      if (old) await c.messages.delete(old).catch(() => {});
      const m = await c.send(card);
      db.prepare(`UPDATE tournaments SET ${column} = ? WHERE id = ?`).run(m.id, id);
    };
    const role = getSetting('staffRole'), t = getTournament(id)!;
    await put(pub, 'message', tournamentCard(t), false).catch((e) => console.error('Tournament card:', e.message));
    await put(desk, 'staff_message', { ...tournamentDesk(t), ...(fresh && role ? { content: `<@&${role}>`, allowedMentions: { roles: [role] } } : {}) }, fresh);
  }

  // One update at a time, and many joins in a row become a single edit.
  let line = Promise.resolve();
  const waiting = new Set<number>();
  bus.on('tournament', ({ id, what }) => {
    if (what === 'changed') { if (waiting.has(id)) return; waiting.add(id); }
    line = line.then(async () => {
      if (what === 'changed') { await new Promise((r) => setTimeout(r, getTournament(id)?.message ? 1500 : 0)); waiting.delete(id); }
      const t = getTournament(id);
      if (!t) return;
      await draw(id, what === 'closed' || what === 'review');
      if (what === 'room') await ping(t, `🔑 **${escapeMarkdown(t.title)}**: the room is open. Press **Room details** on the card above.`);
      if (what === 'cancelled') await ping(t, `🚫 **${escapeMarkdown(t.title)}** was cancelled: ${t.reason}.${t.fee ? ' Your entry fee was returned.' : ''}`);
      if (what === 'done') await (await channel('pubg-results'))?.send({ ...tournamentCard(t), allowedMentions: { users: linesOf(t).filter((l) => prizeFor(t, l)).map((l) => entriesOf(id).find((e) => e.slot === l.slot)!.user_id).slice(0, 100) } });
    }).catch((e) => console.error('Discord update failed:', e.message));
  });

  /** After a restart: catch up on anything that changed meanwhile, and clear cards that ended over a day ago. */
  const refresh = safely(async () => {
    for (const t of db.prepare(`SELECT id FROM tournaments WHERE status IN ('open','closed','review')`).all() as { id: number }[]) await draw(t.id);
  });
  const sweep = safely(async () => {
    const c = await channel('pubg-tournaments');
    for (const t of db.prepare(`SELECT id, message FROM tournaments WHERE message IS NOT NULL AND ended_at < ?`).all(Date.now() - 86_400_000) as { id: number; message: string }[]) {
      await c?.messages.delete(t.message).catch(() => {});
      db.prepare('UPDATE tournaments SET message = NULL WHERE id = ?').run(t.id);
    }
  });
  return { create, result, button, modal, refresh, sweep };
}
