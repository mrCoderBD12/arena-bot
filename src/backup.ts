/** npm run backup: saves a copy of the database in backups/, also while the bot is running. */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.ts';

if (!existsSync(config.dbPath)) console.log('No database yet, nothing to back up.');
else {
  const file = join(dirname(resolve(config.dbPath)), 'backups', `arena-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  mkdirSync(dirname(file), { recursive: true });
  new Database(config.dbPath, { fileMustExist: true }).prepare('VACUUM INTO ?').run(file);
  console.log(`Backup saved: ${file}`);
}
