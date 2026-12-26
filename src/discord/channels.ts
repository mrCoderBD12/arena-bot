import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ChannelType, OverwriteType, PermissionsBitField, type Guild, type GuildChannelCreateOptions, type GuildChannelEditOptions, type TextChannel } from 'discord.js';
import { config } from '../config.ts';
import { db, setSetting } from '../db.ts';
import { UserError } from '../ledger.ts';

/* ---------- permissions ---------- */

export interface Rule { id: string; type: OverwriteType; allow?: bigint[]; deny?: bigint[] }
type Saved = { id: string; type: OverwriteType; allow: string; deny: string };
const bits = (list: bigint[] = []) => list.reduce((a, b) => a | b, 0n);
const read = (c: unknown): Saved[] => [...((c as TextChannel).permissionOverwrites?.cache.values() ?? [])]
  .map((o) => ({ id: o.id, type: o.type, allow: String(o.allow.bitfield), deny: String(o.deny.bitfield) }));

/** Puts our rules on a channel that already exists. Rules for other roles and people stay. True if something changed. */
export async function applyRules(c: TextChannel, rules: Rule[]): Promise<boolean> {
  const now = read(c), next = new Map(now.map((o) => [o.id, o]));
  for (const r of rules) {
    const old = next.get(r.id), allow = bits(r.allow), deny = bits(r.deny);
    next.set(r.id, { id: r.id, type: r.type, allow: String((BigInt(old?.allow ?? 0) & ~deny) | allow), deny: String((BigInt(old?.deny ?? 0) & ~allow) | deny) });
  }
  const list = [...next.values()];
  if (JSON.stringify(list) === JSON.stringify(now)) return false;
  await c.permissionOverwrites.set(list.map(toRule)); // all in one request, so the bot never locks itself out halfway
  return true;
}
const toRule = (o: Saved) => ({ id: o.id, type: o.type, allow: new PermissionsBitField(BigInt(o.allow)), deny: new PermissionsBitField(BigInt(o.deny)) });

/* ---------- backup ---------- */

interface SavedChannel {
  id: string; key: string | null; name: string; type: ChannelType; parent: string | null; position: number;
  topic: string | null; nsfw: boolean; slowmode: number; bitrate?: number; userLimit?: number; overwrites: Saved[];
  /** A payment channel of one player. Never made again by a restore. */
  private: boolean;
  messages: { author: string; authorId: string; at: string; pinned: boolean; text: string; embeds: unknown[]; files: string[] }[]; messagesError?: string;
}
interface Backup { kind: 'digi-arena-channels'; version: 1; at: string; guild: { id: string; name: string }; roles: { id: string; name: string; permissions: string; color: number }[]; channels: SavedChannel[] }
const PER_CHANNEL = 200;
const keys = () => new Map((db.prepare(`SELECT key, value FROM settings WHERE key LIKE 'ch:%'`).all() as { key: string; value: string }[]).map((s) => [s.value, s.key.slice(3)]));

async function messagesOf(c: TextChannel) {
  const all: SavedChannel['messages'] = [];
  for (let before: string | undefined; all.length < PER_CHANNEL;) {
    const page = [...(await c.messages.fetch({ limit: 100, before, cache: false })).values()];
    all.push(...page.map((m) => ({ author: m.author.username, authorId: m.author.id, at: new Date(m.createdTimestamp).toISOString(), pinned: m.pinned, text: m.content, embeds: m.embeds.map((e) => e.toJSON()), files: [...m.attachments.values()].map((a) => a.name) })));
    if (page.length < 100) break;
    before = page.at(-1)!.id;
  }
  return all.reverse();
}

/** Saves every channel of the server: name, section, order, topic, permissions and newest messages. */
export async function backupChannels(guild: Guild) {
  const known = keys(), channels: SavedChannel[] = [];
  for (const c of (await guild.channels.fetch()).values()) {
    if (!c) continue;
    const t = c as TextChannel, parent = c.parentId, key = known.get(c.id) ?? null;
    const saved: SavedChannel = {
      id: c.id, key, name: c.name, type: c.type, parent, position: c.rawPosition, topic: t.topic ?? null, nsfw: !!t.nsfw, slowmode: t.rateLimitPerUser ?? 0,
      ...('bitrate' in c && { bitrate: c.bitrate, userLimit: c.userLimit }), overwrites: read(c), private: !key && ['deposits', 'payouts'].includes(known.get(parent ?? '') ?? ''), messages: [],
    };
    if (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement)
      try { saved.messages = await messagesOf(t); } catch (e) { saved.messagesError = (e as Error).message; }
    channels.push(saved);
  }
  if (!channels.length) throw new Error('no channels found');
  const data: Backup = {
    kind: 'digi-arena-channels', version: 1, at: new Date().toISOString(), guild: { id: guild.id, name: guild.name },
    roles: [...guild.roles.cache.values()].map((r) => ({ id: r.id, name: r.name, permissions: String(r.permissions.bitfield), color: r.color })), channels,
  };
  const dir = config.dbPath === ':memory:' ? mkdtempSync(join(tmpdir(), 'channels-')) : join(dirname(resolve(config.dbPath)), 'backups');
  mkdirSync(dir, { recursive: true });
  const name = `channels-${data.at.replace(/[:.]/g, '-')}.json`, file = join(dir, name), body = JSON.stringify(data, null, 1);
  writeFileSync(file, body, { mode: 0o600 });
  chmodSync(file, 0o600);
  const messages = channels.reduce((a, c) => a + c.messages.length, 0);
  // Without this switch Discord sends the messages of people as empty text.
  const hidden = channels.some((c) => c.messages.some((m) => m.authorId !== guild.members.me!.id && !m.text && !m.embeds.length && !m.files.length));
  return { file, name, bytes: Buffer.byteLength(body), channels: channels.length, messages, hidden, failed: channels.filter((c) => c.messagesError).map((c) => c.name) };
}

/* ---------- restore ---------- */

export function readBackup(text: string, guildId: string): Backup {
  let b: Backup;
  try { b = JSON.parse(text); } catch { throw new UserError('This is not a channel backup.'); }
  if (b?.kind !== 'digi-arena-channels' || b.version !== 1 || !Array.isArray(b.channels)) throw new UserError('This is not a channel backup.');
  if (b.guild?.id !== guildId) throw new UserError('This backup belongs to another server.');
  return b;
}

/** Makes missing channels again and puts names, topics, order and permissions back. Deletes nothing and posts no messages. */
export async function restoreChannels(guild: Guild, b: Backup) {
  const live = await guild.channels.fetch(), ids = new Map<string, string>(), failed: string[] = [];
  let made = 0, fixed = 0;
  const list = b.channels.filter((c) => !c.private).sort((x, y) => Number(y.type === ChannelType.GuildCategory) - Number(x.type === ChannelType.GuildCategory) || x.position - y.position);
  for (const c of list) {
    const old = live.get(c.id), category = c.type === ChannelType.GuildCategory;
    const parent = c.parent ? ids.get(c.parent) ?? null : null;
    const text = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia].includes(c.type);
    const options = {
      name: c.name, permissionOverwrites: c.overwrites.filter((o) => o.type === OverwriteType.Member || guild.roles.cache.has(o.id)).map(toRule), // a deleted role has no rule to restore
      ...(!category && { parent }), ...(text && { topic: c.topic ?? '', nsfw: c.nsfw, rateLimitPerUser: c.slowmode }), ...(c.bitrate && { bitrate: c.bitrate, userLimit: c.userLimit }),
    };
    try {
      if (old) { await guild.channels.edit(old.id, options as GuildChannelEditOptions); ids.set(c.id, old.id); fixed++; }
      else {
        const type = c.type === ChannelType.GuildAnnouncement && !guild.features.includes('COMMUNITY') ? ChannelType.GuildText : c.type;
        const n = await guild.channels.create({ ...options, type } as GuildChannelCreateOptions);
        ids.set(c.id, n.id); made++;
        if (c.key) setSetting(`ch:${c.key}`, n.id);
      }
    } catch (e) { failed.push(c.name); console.error(`Could not restore ${c.name}:`, (e as Error).message); }
  }
  await guild.channels.setPositions(list.filter((c) => ids.has(c.id)).map((c) => ({ channel: ids.get(c.id)!, position: c.position }))).catch((e) => console.error('Could not restore the order:', e.message));
  return { made, fixed, failed };
}
