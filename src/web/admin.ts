import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express, Request, Response } from 'express';
import { adjustBalance, adminLogin, adminLogout, adminOf, backupTo, clearDatabase, dashboard, log, playerDetail, playersCsv, removeUser, setNote } from '../admin.ts';
import { getUser, UserError } from '../ledger.ts';
import { cancelMatch, resolveHeld, setFrozen } from '../matches.ts';
import { decideRecovery, issueSafekey, resetSafekey } from '../recovery.ts';
import { decideReferral } from '../referrals.ts';
import { approveInvoice, rejectInvoice } from '../invoices.ts';
import { formatUsd, parseUsd } from '../money.ts';
import { cancelTournament } from '../tournaments.ts';
import { closeWithdrawal } from '../withdrawals.ts';

interface Tools { limited(ip: string): boolean; secure: boolean; cookies(h?: string): Record<string, string> }

export function adminRoutes(app: Express, { limited, secure, cookies }: Tools) {
  const opts = { httpOnly: true, sameSite: 'strict' as const, secure, path: '/api/admin' };
  const run = (res: Response, fn: () => unknown) => {
    try { res.json(fn() ?? { ok: true }); } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      res.status(e instanceof UserError ? 400 : 500).json({ error: e instanceof UserError ? e.message : 'Something went wrong.' });
    }
  };
  const sameOrigin = (req: Request) => { try { return new URL(req.headers.origin ?? '').host === req.headers.host; } catch { return false; } };

  app.use('/api/admin', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && !sameOrigin(req)) return void res.status(403).json({ error: 'Wrong origin.' });
    if (req.path === '/login') return next();
    const id = adminOf(cookies(req.headers.cookie).asid ?? '');
    if (!id) return void res.status(401).json({ error: 'Run /admin in Discord to get a sign-in link.' });
    res.locals.admin = id;
    next();
  });

  app.post('/api/admin/login', (req, res) => {
    if (limited(req.ip ?? '')) return void res.status(429).json({ error: 'Too many attempts. Wait a minute.' });
    run(res, () => { res.cookie('asid', adminLogin(String(req.body?.key ?? '')), { ...opts, maxAge: 2 * 3_600_000 }); });
  });
  app.post('/api/admin/logout', (req, res) => run(res, () => { adminLogout(cookies(req.headers.cookie).asid!); res.clearCookie('asid', opts); }));

  app.get('/api/admin/data', (req, res) => run(res, () => dashboard(Math.min(365, Math.max(1, Number(req.query.days) || 1)), String(req.query.q ?? '').trim().slice(0, 100),
    String(req.query.sort ?? ''), Math.min(100_000, Math.max(0, Math.floor(Number(req.query.page) || 0))))));
  app.get('/api/admin/players.csv', (_req, res) => {
    log(res.locals.admin, 'exported the player list');
    res.attachment(`arena-players-${new Date().toISOString().slice(0, 10)}.csv`).type('text/csv').send(playersCsv());
  });
  app.get('/api/admin/player/:id', (req, res) => run(res, () => playerDetail(req.params.id)));

  app.get('/api/admin/backup', (_req, res) => {
    const file = join(tmpdir(), `arena-${randomBytes(8).toString('hex')}.db`);
    try { backupTo(file); } catch (e) { console.error(e); return void res.status(500).json({ error: 'Backup failed.' }); }
    log(res.locals.admin, 'downloaded a backup');
    res.download(file, `arena-backup-${new Date().toISOString().slice(0, 10)}.db`, () => rm(file, { force: true }, () => {}));
  });

  /** Every change goes through here, so every change is logged. */
  app.post('/api/admin/do', (req, res) => run(res, () => {
    const { action, id: rawId, value, reason } = (req.body ?? {}) as Record<string, unknown>;
    const id = String(rawId ?? ''), admin = res.locals.admin as string;
    const player = () => { if (!getUser(id)) throw new UserError('Player not found.'); return id; };
    switch (action) {
      case 'release': case 'refund': case 'freeze-winner': case 'freeze-both': resolveHeld(id, action === 'freeze-both' ? 'freeze' : action); break;
      case 'cancel': cancelMatch(id); break;
      case 'cancel-tournament': cancelTournament(Number(id), 'cancelled by staff'); break;
      case 'paid': closeWithdrawal(Number(id), admin, true, String(value ?? '')); break;
      case 'reject': closeWithdrawal(Number(id), admin, false); break;
      case 'approve-deposit': {
        let usd: number;
        try { usd = parseUsd(String(value ?? '')); } catch (e) { throw new UserError((e as Error).message); }
        approveInvoice(Number(id), admin, usd, String(reason ?? ''));
        log(admin, `approved deposit #${id}: ${formatUsd(usd)}`);
        return undefined;
      }
      case 'pay-referral': case 'reject-referral': decideReferral(Number(id), admin, action === 'pay-referral'); break;
      case 'reject-deposit': rejectInvoice(Number(id), admin); break;
      case 'freeze': case 'unfreeze': setFrozen(player(), action === 'freeze'); break;
      case 'reset-safekey': if (!resetSafekey(player())) throw new UserError('This player has no safekey.'); break;
      case 'new-safekey': {
        const key = issueSafekey(player());
        log(admin, `new-safekey ${id}`);
        return { ok: true, safekey: key }; // shown once, never logged or stored
      }
      case 'note': setNote(player(), String(value ?? '')); break;
      case 'add-money': case 'take-money': {
        const usd = String(value ?? '').trim();
        if (/^[+-]/.test(usd)) throw new UserError('Enter the amount without a plus or minus.');
        log(admin, `balance of ${id}: ${adjustBalance(player(), (action === 'add-money' ? '' : '-') + usd, String(reason ?? ''))}`);
        return undefined;
      }
      case 'remove-user':
        if (value !== 'REMOVE') throw new UserError('Type REMOVE to confirm.');
        log(admin, removeUser(player()));
        return undefined;
      case 'approve': case 'deny': decideRecovery(Number(id), action === 'approve'); break;
      case 'clear': {
        if (value !== 'CLEAR') throw new UserError('Type CLEAR to confirm.');
        return { ok: true, backup: clearDatabase(admin) }; // logs itself
      }
      default: throw new UserError('Unknown action.');
    }
    log(admin, `${action} ${id}`);
    return undefined;
  }));
}
