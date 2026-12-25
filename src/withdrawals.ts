import { bus } from './bus.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { withdrawalNotes } from './fraud.ts';
import { getUser, isLocked, transfer, UserError } from './ledger.ts';
import { isValidAddress } from './ltc/address.ts';
import { formatLtc } from './money.ts';

export interface Withdrawal { id: number; user_id: string; address: string; amount: number; status: string; txid: string | null }
export const getWithdrawal = (id: number) => db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id) as Withdrawal | undefined;

/** Reserves the money at once. Staff pay it from their own wallet, so this server holds no private key. */
export function requestWithdrawal(user: string, address: string, amount: number): number {
  address = address.trim();
  if (getUser(user)?.frozen) throw new UserError('Your account is frozen. Contact staff.');
  if (isLocked(user)) throw new UserError('This account is being recovered. Open Safekey in the wallet channel.');
  if (amount < config.minWithdraw) throw new UserError(`The minimum withdrawal is ${formatLtc(config.minWithdraw)}.`);
  if (!isValidAddress(address, config.network)) throw new UserError(`That is not a supported Litecoin ${config.network} address.`);
  if (db.prepare('SELECT 1 FROM users WHERE address = ?').get(address)) throw new UserError('That is a deposit address of this arena. Use your own wallet.');
  const id = db.transaction(() => {
    const id = Number(db.prepare(`INSERT INTO withdrawals(user_id, address, amount, status, at) VALUES (?, ?, ?, 'requested', ?)`).run(user, address, amount, Date.now()).lastInsertRowid);
    transfer(user, 'escrow', amount, 'withdraw_hold', String(id));
    return id;
  })();
  bus.emit('withdrawal:requested', { id, notes: withdrawalNotes(user) });
  return id;
}

export function closeWithdrawal(id: number, staff: string, txid: string | null): Withdrawal {
  if (txid !== null && !/^[0-9a-f]{64}$/i.test(txid)) throw new UserError('A transaction ID is 64 hex characters.');
  const closed = db.transaction(() => {
    const w = getWithdrawal(id);
    if (!w || w.status !== 'requested') throw new UserError('This withdrawal was already closed.');
    db.prepare('UPDATE withdrawals SET status = ?, txid = ?, by_staff = ? WHERE id = ?').run(txid ? 'paid' : 'rejected', txid, staff, id);
    transfer('escrow', txid ? 'external' : w.user_id, w.amount, txid ? 'withdraw' : 'withdraw_return', String(id));
    return getWithdrawal(id)!;
  })();
  bus.emit('withdrawal:closed', { userId: closed.user_id, amount: closed.amount, txid: closed.txid });
  return closed;
}
