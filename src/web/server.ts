import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { bus } from '../bus.ts';
import { config } from '../config.ts';
import { IllegalMove, type Seat } from '../games/types.ts';
import { UserError } from '../ledger.ts';
import { adminRoutes } from './admin.ts';
import { act, getMatch, join, login, session, view, type Action } from '../matches.ts';

const cookies = (h = '') => Object.fromEntries(h.split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2)) as Record<string, string>;

function parseAction(d: Record<string, unknown>): Action | null {
  switch (d.t) {
    case 'roll': case 'resign': case 'draw': return { t: d.t };
    case 'token': return Number.isInteger(d.token) ? { t: 'token', token: d.token as number } : null;
    case 'move': {
      const sq = /^[a-h][1-8]$/;
      if (typeof d.from !== 'string' || typeof d.to !== 'string' || !sq.test(d.from) || !sq.test(d.to)) return null;
      return { t: 'move', from: d.from, to: d.to, promotion: typeof d.promotion === 'string' && /^[qrbn]$/.test(d.promotion) ? d.promotion : undefined };
    }
    default: return null;
  }
}

export function startWeb(port = config.port) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  const secure = config.publicUrl.startsWith('https://');
  app.use((_q, r, next) => {
    r.set({
      'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.use(express.json({ limit: '2kb' }));
  app.use(express.static(new URL('../../public', import.meta.url).pathname));

  const attempts = new Map<string, number>();
  const limited = (ip: string) => { const n = (attempts.get(ip) ?? 0) + 1; attempts.set(ip, n); return n > 10; };
  setInterval(() => attempts.clear(), 60_000).unref();

  app.post('/api/login', (req, res) => {
    const ip = req.ip ?? '';
    if (limited(ip)) return void res.status(429).json({ error: 'Too many attempts. Wait a minute.' });
    const key = req.body?.key;
    if (typeof key !== 'string') return void res.status(400).json({ error: 'Enter your match key.' });
    const c = cookies(req.headers.cookie);
    const device = /^[0-9a-f]{32}$/.test(c.did ?? '') ? c.did! : randomBytes(16).toString('hex');
    try {
      const s = login(key, ip, device);
      kick(s.matchId, s.seat);
      const opts = { httpOnly: true, sameSite: 'strict' as const, secure, path: '/' };
      res.cookie('sid', s.token, { ...opts, maxAge: config.matchDays * 86_400_000 });
      res.cookie('did', device, { ...opts, maxAge: 365 * 86_400_000 });
      res.json({ ok: true });
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      res.status(e instanceof UserError ? 401 : 500).json({ error: e instanceof UserError ? e.message : 'Something went wrong.' });
    }
  });

  adminRoutes(app, { limited, secure, cookies });

  const server = createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const rooms = new Map<string, Map<WebSocket, Seat>>();

  const send = (ws: WebSocket, data: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); };
  const state = (ws: WebSocket, id: string, seat: Seat) => getMatch(id) && send(ws, { t: 'state', online: [0, 1].map((s) => [...(rooms.get(id)?.values() ?? [])].includes(s as Seat)), ...view(id, seat) });
  const broadcast = (id: string) => { for (const [ws, seat] of rooms.get(id) ?? []) state(ws, id, seat); };
  const kick = (id: string, seat: Seat) => { for (const [ws, s] of rooms.get(id) ?? []) if (s === seat) ws.close(4001, 'signed in elsewhere'); };
  bus.on('match:update', broadcast);

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const sameOrigin = (() => { try { return new URL(req.headers.origin ?? '').host === req.headers.host; } catch { return false; } })();
    const sid = cookies(req.headers.cookie).sid;
    const s = req.url === '/ws' && sameOrigin && sid ? session(sid) : undefined;
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!s) return ws.close(4003, 'not signed in');
      const { matchId, seat } = s;
      if (!rooms.has(matchId)) rooms.set(matchId, new Map());
      rooms.get(matchId)!.set(ws, seat);
      broadcast(matchId);

      let budget = 20;
      const refill = setInterval(() => { budget = 20; ws.ping(); }, 5000);
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        clearInterval(refill);
        rooms.get(matchId)?.delete(ws);
        if (rooms.get(matchId)?.size === 0) rooms.delete(matchId);
        broadcast(matchId);
      });
      ws.on('message', (raw) => {
        if (--budget < 0) return ws.close(4008, 'too many messages');
        try {
          const d = JSON.parse(String(raw)) as Record<string, unknown>;
          if (!d || typeof d !== 'object') return;
          if (d.t === 'join') return join(matchId, seat, String(d.clientSeed));
          const a = parseAction(d);
          if (a) act(matchId, seat, a);
        } catch (e) {
          if (e instanceof IllegalMove || e instanceof UserError) { send(ws, { t: 'error', message: e.message }); state(ws, matchId, seat); }
          else if (!(e instanceof SyntaxError)) console.error(e);
        }
      });
    });
  });
  return new Promise<typeof server>((ok) => server.listen(port, () => ok(server)));
}
