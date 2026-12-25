import { EventEmitter } from 'node:events';
import type { Match } from './matches.ts';

export interface Events {
  'match:created': [Match];
  'match:started': [Match];
  /** Any end: settled, held or refunded. */
  'match:ended': [Match];
  /** A held match was decided by staff. */
  'match:resolved': [Match];
  'match:update': [string];
  'deposit:pending': [{ userId: string; amount: number; txid: string }];
  'deposit:credited': [{ userId: string; amount: number; txid: string }];
  'withdrawal:requested': [{ id: number; notes: string[] }];
  'withdrawal:closed': [{ userId: string; amount: number; txid: string | null }];
  'recovery': [{ id: number; oldId: string; newId: string; status: 'pending' | 'disputed' | 'done' | 'denied' }];
}
export const bus = new EventEmitter<Events>();
bus.setMaxListeners(50);
