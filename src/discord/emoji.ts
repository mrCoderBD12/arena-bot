import { readdirSync } from 'node:fs';
import type { Client } from 'discord.js';

/**
 * Our own emojis (assets/emojis). The code writes ordinary emojis, and skin() swaps them for ours
 * once they are uploaded. If an upload fails, people simply see the ordinary ones.
 * Discord allows no custom emojis in channel names, thread names, footers and forms.
 */
const NAMES: Record<string, string> = {
  '✅': 'yes', '✖': 'close', '🚫': 'no', '⛔': 'no', '🛡': 'shield', '🏆': 'trophy', '🔑': 'key', '📥': 'deposit', '📤': 'withdraw', '🎲': 'dice', '💰': 'wallet',
  '🔫': 'drop', '♟': 'chess', '⚠': 'warn', '🗑': 'trash', '⏱': 'timer', '🥇': 'first', '🥈': 'second', '🥉': 'third', '🛟': 'help', '🎮': 'play', '🚨': 'alarm',
  '⏳': 'wait', '⌛': 'wait', '🎫': 'ticket', '👀': 'eyes', '📊': 'stats', '📈': 'report', '📖': 'book', '🚪': 'leave', '🧪': 'test', '🤝': 'draw', '🎯': 'kill',
  '💸': 'pay', '🔎': 'search', '📋': 'list', '🧾': 'receipt', '♻': 'recover', '💔': 'lost', '📅': 'date', '📜': 'terms', '🪙': 'coin', '🆓': 'free', '🎁': 'free', '↩': 'refund',
  '🧊': 'freeze', '🔄': 'swap', '🖥': 'screen', '1️⃣': 'one', '2️⃣': 'two', '3️⃣': 'three', '🔢': 'copy', '🟢': 'open', '🔒': 'lock', '🕓': 'clock', '✏': 'edit', '📸': 'photo', '🏁': 'finish',
};
const FIND = new RegExp(`(${Object.keys(NAMES).join('|')})\\uFE0F?`, 'gu');
const DIR = new URL('../../assets/emojis/', import.meta.url), PREFIX = 'digi_';
const ids = new Map<string, string>();

export const skin = (text: string) => text.replace(FIND, (all, e: string) => { const id = ids.get(NAMES[e]!); return id ? `<:${PREFIX}${NAMES[e]}:${id}>` : all; });
/** The picture itself, for the corner of an embed. */
export const picture = (name: string) => { const id = ids.get(name); return id ? `https://cdn.discordapp.com/emojis/${id}.png?size=128` : undefined; };

/** Uploads what is missing to the bot itself, so no server needs emoji slots or extra permissions. */
export async function loadEmojis(client: Client<true>) {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4));
  const have = await client.application.emojis.fetch();
  for (const e of have.values()) if (e.name?.startsWith(PREFIX)) ids.set(e.name.slice(PREFIX.length), e.id);
  const missing = files.filter((f) => !ids.has(f));
  if (missing.length) console.log(`Uploading ${missing.length} emojis. This happens once and can take a minute.`);
  for (const name of missing) {
    const e = await client.application.emojis.create({ attachment: new URL(`${name}.png`, DIR).pathname, name: PREFIX + name });
    ids.set(name, e.id);
  }
}
