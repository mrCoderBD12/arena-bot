import { bus } from './bus.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { withdrawalNotes } from './fraud.ts';
import { getUser, isLocked, transfer, UserError } from './ledger.ts';
import { addressScript } from './ltc/address.ts';
import { formatUsd, usdToLtc } from './money.ts';

export interface Withdrawal { id: number; user_id: string; address: string; /** Dollars. */ amount: number; /** What staff send. */ ltc: number; status: string; txid: string | null; channel: string | null; message: string | null; staff_message: string | null; at: number; closed_at: number | null }
export const getWithdrawal = (id: number) => db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id) as Withdrawal | undefined;

/** Reserves the money at once. Staff pay it from their own wallet, so this server holds no private key. */
export function requestWithdrawal(user: string, address: string, amount: number, price: number): number {
  address = address.trim();
  if (getUser(user)?.frozen) throw new UserError('Your account is frozen. Contact staff.');
  if (isLocked(user)) throw new UserError('This account is being recovered. Open Safekey in the wallet channel.');
  if (amount < config.minWithdraw) throw new UserError(`The minimum withdrawal is ${formatUsd(config.minWithdraw)}.`);
  const script = addressScript(address, config.network);
  if (!script) throw new UserError(`That is not a supported Litecoin ${config.network} address.`);
  if ((config.ltcAddress && script === addressScript(config.ltcAddress, config.network)) || db.prepare('SELECT 1 FROM users WHERE address = ?').get(address))
    throw new UserError('That is a deposit address of this arena. Use your own wallet.');
  const id = db.transaction(() => {
    const open = db.prepare(`SELECT channel FROM withdrawals WHERE user_id = ? AND status = 'requested'`).get(user) as { channel: string | null } | undefined;
    if (open) throw new UserError(`You can have one withdrawal at a time. Yours is ${open.channel ? `here: <#${open.channel}>` : 'waiting for staff'}.`);
    const id = Number(db.prepare(`INSERT INTO withdrawals(user_id, address, amount, ltc, status, at) VALUES (?, ?, ?, ?, 'requested', ?)`).run(user, address, amount, usdToLtc(amount, price), Date.now()).lastInsertRowid);
    transfer(user, 'escrow', amount, 'withdraw_hold', String(id));
    return id;
  })();
  bus.emit('withdrawal:requested', { id, notes: withdrawalNotes(user) });
  return id;
}

export const setWithdrawalChannel = (id: number, channel: string, message: string) =>
  void db.prepare('UPDATE withdrawals SET channel = ?, message = ? WHERE id = ?').run(channel, message, id);

/** Staff approve (after sending the LTC) or reject. The transaction ID is optional but useful as proof. */
export function closeWithdrawal(id: number, staff: string, approve: boolean, txid: string | null = null): Withdrawal {
  txid = txid?.trim() || null;
  if (txid && !/^[0-9a-f]{64}$/i.test(txid)) throw new UserError('A transaction ID is 64 hex characters.');
  const closed = db.transaction(() => {
    const w = getWithdrawal(id);
    if (!w || w.status !== 'requested') throw new UserError('This withdrawal was already closed.');
    db.prepare('UPDATE withdrawals SET status = ?, txid = ?, by_staff = ?, closed_at = ? WHERE id = ?').run(approve ? 'paid' : 'rejected', approve ? txid : null, staff, Date.now(), id);
    transfer('escrow', approve ? 'external' : w.user_id, w.amount, approve ? 'withdraw' : 'withdraw_return', String(id));
    return getWithdrawal(id)!;
  })();
  bus.emit('withdrawal:closed', { id });
  return closed;
}
