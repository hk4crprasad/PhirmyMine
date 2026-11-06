import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { createHash } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { config } from './config.ts';
import { rows } from './db.ts';
import { authorizedServer } from './access.ts';
import { consoleLines, consoleState } from './events.ts';

// Shared by WebSocket and legacy SSE; release immediately on network close.
export function liveCapacity(perUser = 6, total = 64) {
  const counts = new Map<string, number>();
  let active = 0;
  return (user: string) => {
    if (active >= total || (counts.get(user) || 0) >= perUser) return null;
    active++;
    counts.set(user, (counts.get(user) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active--;
      const n = (counts.get(user) || 1) - 1;
      if (n) counts.set(user, n);
      else counts.delete(user);
    };
  };
}
export const acquireLive = liveCapacity();
export const cursorPattern = /^\d{1,15}-\d{1,10}$/;
export function registerLive(app: FastifyInstance, snapshot: (server: any) => Promise<any>) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const attempts = new Map<string, { at: number; n: number }>();
  let pending = 0,
    closing = false;
  async function access(req: IncomingMessage, id: string) {
    const cookie = app.parseCookie(req.headers.cookie || '')[config.cookie];
    if (!cookie || cookie.length > 256)
      throw Object.assign(new Error('Unauthorized'), { statusCode: 401 });
    const sessionHash = createHash('sha256').update(cookie).digest('hex');
    const [user] = await rows(
      'SELECT u.id,u.role,u.invited_at,u.suspended FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>UTC_TIMESTAMP(3)',
      [sessionHash],
    );
    if (!user || user.suspended || (user.role !== 'admin' && !user.invited_at))
      throw Object.assign(new Error('Unauthorized'), { statusCode: 401 });
    const request = {
      params: { id },
      url: '/v1/servers/' + id + '/events',
      method: 'GET',
      body: undefined,
    } as unknown as FastifyRequest;
    return { user: user.id, server: await authorizedServer(request, user.id, 'logs') };
  }
  const upgrade = async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => {});
    const reject = (status: number) => {
      if (!socket.destroyed)
        socket.end(
          'HTTP/1.1 ' + status + ' Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
        );
    };
    let url: URL;
    try {
      url = new URL(req.url || '/', config.api);
    } catch {
      return reject(400);
    }
    const match =
      /^\/v1\/servers\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/live$/.exec(
        url.pathname,
      );
    if (!match || req.method !== 'GET') return reject(404);
    if (closing) return reject(503);
    if (req.headers.origin !== config.dashboard) return reject(403);
    const after = url.searchParams.get('after') || '0-0';
    if (!cursorPattern.test(after) || [...url.searchParams.keys()].some((k) => k !== 'after'))
      return reject(400);
    const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || 'unknown'),
      now = Date.now();
    for (const [key, value] of attempts) if (now - value.at > 60000) attempts.delete(key);
    const rate = attempts.get(ip) || { at: now, n: 0 };
    if (pending >= 8 || rate.n >= 60 || (!attempts.has(ip) && attempts.size >= 1000))
      return reject(429);
    rate.n++;
    attempts.set(ip, rate);
    pending++;
    const timeout = setTimeout(() => socket.destroy(), 5000);
    let release: (() => void) | null = null;
    try {
      const current = await access(req, match[1]);
      if (socket.destroyed || closing) return;
      release = acquireLive(current.user);
      if (!release) return reject(429);
      socket.once('close', release);
      wss.handleUpgrade(req, socket, head, (ws) => {
        const free = release!;
        let last = after,
          ended = false,
          alive = true,
          timer: ReturnType<typeof setTimeout> | undefined,
          lastState = 0;
        ws.on('error', () => {});
        ws.once('close', () => {
          ended = true;
          free();
          clearTimeout(timer);
          clearInterval(heartbeat);
        });
        ws.on('pong', () => {
          alive = true;
        });
        // Commands use the existing authenticated, idempotent HTTP operation path.
        ws.on('message', () => ws.close(1008, 'This connection is read only'));
        const heartbeat = setInterval(() => {
          if (!alive) return ws.terminate();
          alive = false;
          ws.ping();
        }, 20000);
        heartbeat.unref();
        const send = (type: string, data: any) =>
          new Promise<void>((resolve, reject) => {
            if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 256 * 1024)
              return reject(new Error('Connection backpressure'));
            ws.send(JSON.stringify({ type, data }), (error) => (error ? reject(error) : resolve()));
          });
        const pump = async () => {
          if (ended || closing) return ws.close(1012, 'Service restarting');
          try {
            // Recheck session and current grant before every batch, including revocation.
            const fresh = await access(req, match[1]);
            if (Date.now() - lastState >= 5000) {
              await send('status', await snapshot(fresh.server));
              await send('console', { state: await consoleState(match[1]) });
              lastState = Date.now();
            }
            for (const entry of await consoleLines(match[1], last)) {
              await send('log', entry);
              last = entry.id;
            }
          } catch (e: any) {
            ws.close(
              [401, 403, 404].includes(e.statusCode) ? 4003 : 1011,
              [401, 403, 404].includes(e.statusCode)
                ? 'Session or access expired'
                : 'Live output temporarily unavailable',
            );
            return;
          }
          if (!ended) timer = setTimeout(pump, 1000);
        };
        void pump();
      });
    } catch (e: any) {
      release?.();
      reject([401, 403, 404].includes(e.statusCode) ? 401 : 503);
    } finally {
      pending--;
      clearTimeout(timeout);
    }
  };
  app.server.on('upgrade', upgrade);
  app.addHook('preClose', async () => {
    closing = true;
    app.server.off('upgrade', upgrade);
    for (const socket of wss.clients) {
      socket.close(1012, 'Service restarting');
      const timer = setTimeout(() => socket.terminate(), 1000);
      timer.unref();
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });
}
