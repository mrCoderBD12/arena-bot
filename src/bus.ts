import { EventEmitter } from 'node:events';
import type { Invoice } from './invoices.ts';
import type { Match } from './matches.ts';
import type { Referral } from './referrals.ts';

export interface Events {
  'match:created': [Match];
  'match:started': [Match];
  /** Any end: settled, held or refunded. */
  'match:ended': [Match];
  /** A held match was decided by staff. */
  'match:resolved': [Match];
  'match:update': [string];
  /** The engine check found something after the match was already decided. */
  'match:flagged': [string];
  'tournament': [{ id: number; what: 'changed' | 'closed' | 'room' | 'review' | 'done' | 'cancelled' }];
  /** Any change of a deposit after it was created. */
  'invoice': [Invoice];
  'withdrawal:requested': [{ id: number; notes: string[] }];
  'withdrawal:closed': [{ id: number }];
  /** Ready for staff, paid or rejected. */
  'referral': [Referral];
  /** An invited player got the extra on their first deposit. */
  'referral:deposit': [{ user: string; amount: number }];
  'recovery': [{ id: number; oldId: string; newId: string; status: 'pending' | 'disputed' | 'done' | 'denied' }];
}
export const bus = new EventEmitter<Events>();
bus.setMaxListeners(50);
