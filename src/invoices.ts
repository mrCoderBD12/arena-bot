import { randomInt } from 'node:crypto';
import { bus } from './bus.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { currentOwner, getUser, isLocked, transfer, UserError } from './ledger.ts';
import { addressScript } from './ltc/address.ts';
import { getAddressTxs, getTip, getTx, type Tx } from './ltc/explorer.ts';
import { getPrice } from './ltc/price.ts';
import { CENT, formatUsd, ltcToUsd, usdToLtc } from './money.ts';

/**
 * Everyone pays the same address, and anyone can read payments to it on the blockchain. So each
 * invoice asks for its own exact amount, never used by another invoice: a payment can only be
 * claimed by the invoice it was made for. Anything else waits for staff.
 */
export interface Invoice {
  id: number; user_id: string; usd: number; ltc: number; price: number; address: string;
  /** open → checking → paid. A wrong amount or late payment goes to review first. */
  status: 'open' | 'checking' | 'review' | 'paid' | 'rejected' | 'expired' | 'cancelled';
  txid: string | null; vout: number | null; received: number | null; credit: number | null; reason: string | null;
  channel: string | null; message: string | null; staff_message: string | null; by_staff: string | null;
  created_at: number; expires_at: number; closed_at: number | null; missing_since: number | null; start_height: number | null; pending: string | null; extended: number;
}
const HOUR = 3_600_000, EXTRA = 10 * 60_000;
export const getInvoice = (id: number) => db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as Invoice | undefined;
const changed = (id: number) => { const i = getInvoice(id)!; bus.emit('invoice', i); return i; };

/** height: the newest block now. pending: payments on their way now. Those and everything older never count. */
export function createInvoice(user: string, usd: number, price: number, height: number | null = null, pending: string[] | null = null): Invoice {
  const script = config.ltcAddress && addressScript(config.ltcAddress, config.network);
  if (!script) throw new UserError('Deposits are not set up yet.');
  if (getUser(user)?.frozen) throw new UserError('Your account is frozen. Contact staff.');
  if (isLocked(user)) throw new UserError('This account is being recovered. Open Safekey in the wallet channel.');
  if (usd < config.minDeposit) throw new UserError(`The minimum deposit is ${formatUsd(config.minDeposit)}.`);
  const now = Date.now();
  return db.transaction(() => {
    const mine = db.prepare(`SELECT * FROM invoices WHERE user_id = ? AND (created_at > ? OR status IN ('open','checking','review'))`).all(user, now - 24 * HOUR) as Invoice[];
    const open = mine.find((i) => (i.status === 'open' && i.expires_at > now) || i.status === 'checking' || i.status === 'review');
    if (open) throw new UserError(`You can have one deposit at a time. Yours is ${open.channel ? `here: <#${open.channel}>` : 'still open'}. ${open.status === 'open' ? 'Pay or cancel it first.' : 'Wait until it is finished.'}`);
    if (mine.length >= 10) throw new UserError('Too many deposits today. Contact staff.');
    const base = usdToLtc(usd, price);
    for (let tries = 0; tries < 200; tries++) {
      const ltc = base + randomInt(1, 10_000 * (1 + Math.floor(tries / 20))); // about one cent
      if (db.prepare('SELECT 1 FROM invoices WHERE ltc = ?').get(ltc)) continue;
      const id = db.prepare(`INSERT INTO invoices(user_id, usd, ltc, price, address, status, created_at, expires_at, start_height, pending) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`)
        .run(user, usd, ltc, price, config.ltcAddress, now, now + config.invoiceMinutes * 60_000, height, pending && JSON.stringify(pending)).lastInsertRowid;
      return getInvoice(Number(id))!;
    }
    throw new UserError('Too many deposits of this amount. Try a slightly different amount.');
  })();
}
export const setInvoiceChannel = (id: number, channel: string, message: string) =>
  void db.prepare('UPDATE invoices SET channel = ?, message = ? WHERE id = ?').run(channel, message, id);

export function cancelInvoice(id: number, user: string): Invoice {
  if (!db.prepare(`UPDATE invoices SET status = 'cancelled', closed_at = ? WHERE id = ? AND user_id = ? AND status IN ('open','expired')`).run(Date.now(), id, user).changes)
    throw new UserError('This deposit can no longer be cancelled.');
  return changed(id);
}

/** Its channel is gone, and with it the button for the transaction ID. So the bot looks for late money itself, for staff. */
export function channelClosed(id: number) {
  const v = getInvoice(id)!;
  if (v.status === 'expired') cancelInvoice(id, v.user_id);
}

/** Accepts a transaction ID, or an explorer link that contains one. */
export function readTxid(text: string): string {
  const found = text.trim().match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i);
  if (!found) throw new UserError('That is not a transaction ID. It has 64 letters and numbers. Your wallet shows it in the payment details, sometimes as "TXID" or "hash".');
  return found[0].toLowerCase();
}
const taken = (txid: string, vout: number) => !!db.prepare('SELECT 1 FROM used_outputs WHERE txid = ? AND vout IN (?, -1)').get(txid, vout)
  || !!db.prepare(`SELECT 1 FROM invoices WHERE txid = ? AND vout = ? AND status IN ('checking','paid')`).get(txid, vout);

/** True if the payment was made before the invoice. */
const tooOld = (inv: Pick<Invoice, 'start_height' | 'created_at' | 'pending'>, tx: Tx) => !!inv.pending?.includes(tx.txid) || tx.status.confirmed && (inv.start_height && tx.status.block_height
  ? tx.status.block_height <= inv.start_height
  : (tx.status.block_time ?? 0) * 1000 < inv.created_at - 2 * HOUR); // block clocks can be off, so leave some room

/**
 * True if a payment of a different amount than asked can be credited without staff. The amount no longer shows who
 * paid, so it must not be possible that it came from another player with an unpaid deposit, or from our own wallet.
 * Large amounts need staff, unless they are within 10% of what was asked, which a stranger's payment would hardly be.
 */
function sureOf(inv: Invoice, tx: Tx, value: number): boolean {
  const script = addressScript(inv.address, config.network);
  const paidAt = Math.min(Date.now(), tx.status.block_time ? tx.status.block_time * 1000 : Infinity);
  return inv.status === 'open' && inv.start_height !== null && inv.pending !== null
    && ltcToUsd(value, inv.price) >= config.minDeposit && (ltcToUsd(value, inv.price) <= config.autoPartial || Math.abs(value - inv.ltc) <= inv.ltc / 10)
    && !tx.vin.some((i) => i.is_coinbase || i.prevout?.scriptpubkey === script) // change from a withdrawal
    && !db.prepare(`SELECT 1 FROM invoices WHERE user_id != ? AND (status = 'open' OR (status IN ('expired','cancelled','review') AND created_at > ?))`).get(inv.user_id, paidAt - 3 * HOUR);
}

/** Ties a payment to an invoice, or says why not. */
function claim(id: number, user: string, tx: Tx, livePrice: number | null): Invoice {
  return db.transaction(() => {
    const inv = getInvoice(id)!;
    if (inv.user_id !== user || !['open', 'expired', 'cancelled'].includes(inv.status)) throw new UserError('This deposit was already submitted or closed.');
    const script = addressScript(inv.address, config.network);
    const ours = tx.vout.map((o, vout) => ({ ...o, vout })).filter((o) => o.scriptpubkey === script && Number.isSafeInteger(o.value) && o.value > 0);
    if (!ours.length) throw new UserError('This transaction does not pay our address. Check that you copied the right one.');
    const mined = tx.status.confirmed && tx.status.block_time ? tx.status.block_time * 1000 : null;
    if (tooOld(inv, tx)) throw new UserError('This payment is older than your invoice, so it cannot be used here.');
    const free = ours.filter((o) => !taken(tx.txid, o.vout));
    if (!free.length) throw new UserError('This transaction was already used for a deposit.');

    const exact = free.find((o) => o.value === inv.ltc);
    const late = inv.status === 'cancelled' || (mined ?? Date.now()) > inv.expires_at;
    // An amount that another invoice asked for belongs to that invoice.
    const out = exact ?? free.filter((o) => !db.prepare('SELECT 1 FROM invoices WHERE ltc = ?').get(o.value)).sort((a, b) => b.value - a.value)[0];
    if (!out) throw new UserError('This payment belongs to another deposit.');
    if (late && livePrice === null) throw new Error('late payment needs the live price');
    const credit = exact && !late ? inv.usd : ltcToUsd(out.value, late ? livePrice! : inv.price);
    if (!exact && credit < config.minDeposit) throw new UserError(`This payment is worth ${formatUsd(credit)}. Payments under ${formatUsd(config.minDeposit)} are not added.`);
    if (credit < CENT) throw new UserError('This payment is too small to count.');
    const partial = !exact && !late && sureOf(inv, tx, out.value);
    db.prepare(`UPDATE invoices SET status = ?, txid = ?, vout = ?, received = ?, credit = ?, reason = ?, closed_at = NULL, missing_since = NULL WHERE id = ?`)
      .run((exact && !late) || partial ? 'checking' : 'review', tx.txid, out.vout, out.value, credit, partial ? 'partial' : !exact ? 'amount' : inv.status === 'cancelled' ? 'cancelled' : late ? 'late' : null, id);
    return getInvoice(id)!;
  })();
}

/** Credits a checked payment once it has enough confirmations. Safe to repeat. */
function settle(inv: Invoice, tx: Tx, tip: number): boolean {
  const out = tx.vout[inv.vout!];
  if (!out || out.value !== inv.received || out.scriptpubkey !== addressScript(inv.address, config.network)) throw new Error('payment does not match');
  const conf = tx.status.confirmed && tx.status.block_height ? tip - tx.status.block_height + 1 : 0;
  const need = tx.vin.some((i) => i.is_coinbase) ? Math.max(100, config.confirmations) : config.confirmations;
  if (conf < need) return false;
  const done = db.transaction(() => {
    if (!db.prepare(`UPDATE invoices SET status = 'paid', closed_at = ? WHERE id = ? AND status = 'checking'`).run(Date.now(), inv.id).changes) return false;
    db.prepare('INSERT INTO used_outputs(txid, vout) VALUES (?, ?)').run(inv.txid, inv.vout); // unique: a second credit fails here
    transfer('external', currentOwner(inv.user_id), inv.credit!, 'deposit', `${inv.txid}:${inv.vout}`);
    return true;
  })();
  if (done) changed(inv.id);
  return done;
}

const busy = new Set<number>();
/** A transaction ID that does not match gives ten more minutes, once: the LTC price of the invoice stays fixed meanwhile. */
function mismatch(id: number, why: string): UserError {
  const more = db.prepare(`UPDATE invoices SET extended = 1, expires_at = expires_at + ? WHERE id = ? AND status = 'open' AND extended = 0`).run(EXTRA, id).changes > 0;
  const inv = more ? changed(id) : getInvoice(id)!, until = `<t:${Math.floor(inv.expires_at / 1000)}:R>`;
  return new UserError(`${why}\n${more ? `**You get 10 more minutes.** Check the transaction ID and submit it again. Time ends ${until}.` : inv.status === 'open' ? `Check the transaction ID and submit it again. Time ends ${until}.` : 'Check the transaction ID and submit it again, or call staff.'}`);
}

/** The player pastes the transaction ID. Checks it on the blockchain, then credits, waits for confirmations, or asks staff. */
export async function submitPayment(id: number, user: string, text: string): Promise<Invoice> {
  const txid = readTxid(text), inv = getInvoice(id);
  if (!inv || inv.user_id !== user) throw new UserError('This is not your deposit.');
  if (inv.status !== 'open' && inv.status !== 'expired') throw new UserError('This deposit was already submitted or closed.');
  if (busy.has(id)) throw new UserError('Still checking. Wait a moment.');
  busy.add(id);
  try {
    let tx: Tx | null, tip: number;
    try { [tx, tip] = await Promise.all([getTx(txid), getTip()]); } catch (e) {
      console.error('Deposit check:', (e as Error).message);
      throw new UserError('The blockchain cannot be checked right now. Your payment is safe. Submit it again in a few minutes.');
    }
    if (!tx) throw mismatch(id, `This transaction was not found on Litecoin ${config.network}. If you just paid, wait a minute first.`);
    const price = Date.now() > inv.expires_at - 60_000 ? await getPrice() : null;
    let claimed: Invoice;
    try { claimed = claim(id, user, tx, price); } catch (e) { throw e instanceof UserError && ['open', 'expired'].includes(getInvoice(id)!.status) ? mismatch(id, e.message) : e; }
    if (claimed.status === 'review' || !settle(claimed, tx, tip)) changed(id);
    return getInvoice(id)!;
  } finally { busy.delete(id); }
}

const DECIDABLE = ['open', 'checking', 'review', 'expired', 'rejected'];
/** Staff add the money at once, without waiting for the blockchain, after seeing the payment themselves. */
export function approveInvoice(id: number, staff: string, usd: number, txidText = ''): Invoice {
  const txid = txidText.trim() ? readTxid(txidText) : null;
  db.transaction(() => {
    const inv = getInvoice(id);
    if (!inv || !DECIDABLE.includes(inv.status)) throw new UserError('This deposit was already decided.');
    const known = txid ?? inv.txid;
    // Without the blockchain the output number is unknown, so any earlier use of this transaction counts, except by this deposit.
    if (known && db.prepare(`SELECT 1 FROM used_outputs WHERE txid = @t AND (@v IS NULL OR vout = @v) UNION SELECT 1 FROM invoices WHERE txid = @t AND id != @id AND status IN ('checking','paid') AND (@v IS NULL OR vout IS NULL OR vout = @v)`)
      .get({ t: known, v: known === inv.txid ? inv.vout : null, id })) throw new UserError('This transaction was already used for another deposit.');
    const vout = known === inv.txid ? inv.vout : null;
    db.prepare(`UPDATE invoices SET status = 'paid', credit = ?, txid = ?, vout = ?, reason = 'manual', by_staff = ?, closed_at = ? WHERE id = ?`).run(usd, known, vout, staff, Date.now(), id);
    if (known) db.prepare('INSERT INTO used_outputs(txid, vout) VALUES (?, ?)').run(known, vout ?? -1); // -1: the whole transaction
    transfer('external', currentOwner(inv.user_id), usd, 'deposit', `manual:${id}`);
  })();
  return changed(id);
}
export function rejectInvoice(id: number, staff: string): Invoice {
  if (!db.prepare(`UPDATE invoices SET status = 'rejected', reason = 'staff', by_staff = ?, closed_at = ? WHERE id = ? AND status IN ('open','checking','review','expired')`).run(staff, Date.now(), id).changes)
    throw new UserError('This deposit was already decided.');
  return changed(id);
}

/** Other invoices waiting on the same payment: someone is claiming money that is not theirs. */
export const rivals = (inv: Invoice) => (db.prepare(`SELECT user_id FROM invoices WHERE txid = ? AND vout = ? AND id != ? AND user_id != ?`)
  .all(inv.txid, inv.vout, inv.id, inv.user_id) as { user_id: string }[]).map((r) => r.user_id);

/**
 * Players submit their transaction ID themselves. Only a cancelled deposit has no place for that any more,
 * so a payment to one is looked for during three days and given to staff. This never adds money by itself.
 */
export async function scanCancelled() {
  const watch = db.prepare(`SELECT * FROM invoices WHERE status = 'cancelled' AND created_at > ?`).all(Date.now() - 72 * HOUR) as Invoice[];
  for (const address of new Set(watch.map((i) => i.address))) {
    const mine = new Map(watch.filter((i) => i.address === address).map((i) => [i.ltc, i])), script = addressScript(address, config.network);
    for (const tx of await getAddressTxs(address, (t) => [...mine.values()].every((i) => tooOld(i, t))))
      for (const [vout, out] of tx.vout.entries()) {
        const inv = out.scriptpubkey === script ? mine.get(out.value) : undefined;
        if (!inv || tooOld(inv, tx) || taken(tx.txid, vout)) continue;
        try {
          claim(inv.id, inv.user_id, tx, await getPrice());
          mine.delete(out.value);
          changed(inv.id);
        } catch (e) { console.error(`Deposit #${inv.id}:`, (e as Error).message); }
      }
  }
}

/** Follows submitted payments until they confirm, and closes invoices nobody paid. */
export async function processInvoices(now = Date.now()) {
  for (const i of db.prepare(`UPDATE invoices SET status = 'expired', closed_at = ? WHERE status = 'open' AND expires_at < ? RETURNING id`).all(now, now) as { id: number }[]) changed(i.id);
  const waiting = db.prepare(`SELECT * FROM invoices WHERE status = 'checking'`).all() as Invoice[];
  if (!waiting.length) return;
  const tip = await getTip();
  for (const inv of waiting) {
    try {
      const tx = await getTx(inv.txid!);
      if (tx) {
        if (inv.missing_since) db.prepare('UPDATE invoices SET missing_since = NULL WHERE id = ?').run(inv.id);
        settle(inv, tx, tip);
      } else if (!inv.missing_since) db.prepare('UPDATE invoices SET missing_since = ? WHERE id = ?').run(now, inv.id);
      else if (now - inv.missing_since > 2 * HOUR) {
        db.prepare(`UPDATE invoices SET status = 'rejected', reason = 'gone', closed_at = ? WHERE id = ?`).run(now, inv.id);
        changed(inv.id);
      }
    } catch (e) { console.error(`Deposit #${inv.id}:`, (e as Error).message); }
  }
}
export async function startInvoices() {
  for (;;) {
    for (const step of [scanCancelled, processInvoices])
      try { await step(); } catch (e) { console.error('Deposit check:', (e as Error).message); }
    await new Promise((r) => setTimeout(r, 20_000));
  }
}
