import { Redis } from 'ioredis';
import WebSocket from 'ws';
import { panel } from './panel.ts';
import { config } from './config.ts';
import { parseBedrockPlayerList } from './minecraft.ts';

const redis = new Redis({
  host: '127.0.0.1',
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  lazyConnect: true,
});
redis.on('error', () => {});
let connecting: Promise<void> | null = null;
async function ready() {
  if (redis.status === 'ready') return;
  if (redis.status === 'wait' || redis.status === 'end') {
    connecting ||= redis.connect().finally(() => {
      connecting = null;
    });
    await connecting;
  }
  if (String(redis.status) !== 'ready') throw new Error('Console buffer reconnecting');
}
type ConsoleConnection = 'connecting' | 'connected' | 'reconnecting';
type Watched = { socket: WebSocket; authenticated: boolean; observed: string };
const sockets = new Map<string, Watched>();
const lastObserved = new Map<string, string>();
const bedrockQueries = new Map<string, number>();
const bedrockCounts = new Map<string, { count: number; at: number }>();
export async function queryBedrockPlayers(id: string, identifier: string): Promise<number | null> {
  if (!sockets.get(id)?.authenticated) return null;
  bedrockQueries.set(id, Date.now() - 1000);
  try {
    await panel('/servers/' + identifier + '/command', 'POST', { command: 'list' }, true);
  } catch {
    bedrockCounts.delete(id);
    bedrockQueries.delete(id);
    return null;
  }
  const result = bedrockCounts.get(id);
  return result && Date.now() - result.at < 30000 ? result.count : null;
}
async function connectionState(id: string, state: ConsoleConnection) {
  try {
    await ready();
    await redis.set('phirmy:console-state:' + id, state, 'EX', 60);
  } catch {}
}
export async function appendConsole(id: string, line: string) {
  const clean = line
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .slice(0, 4000);
  if (!clean) return;
  try {
    await ready();
    await redis
      .multi()
      .xadd('phirmy:console:' + id, 'MAXLEN', '=', 300, '*', 'line', clean)
      .expire('phirmy:console:' + id, 21600)
      .exec();
  } catch {}
}
export async function watchConsole(serverId: string, identifier: string, observed: string) {
  if (observed !== 'running') {
    bedrockQueries.delete(serverId);
    bedrockCounts.delete(serverId);
  }
  if (lastObserved.get(serverId) !== observed) {
    lastObserved.set(serverId, observed);
    await appendConsole(serverId, '[Phirmy] Server process: ' + observed + '.');
  }
  const existing = sockets.get(serverId);
  if (existing) {
    await connectionState(serverId, existing.authenticated ? 'connected' : 'connecting');
    // A persistent offline connection must request a fresh backlog when a container starts.
    if (existing.authenticated && existing.observed === 'offline' && observed !== 'offline')
      existing.socket.send(JSON.stringify({ event: 'send logs', args: [] }));
    existing.observed = observed;
    return;
  }
  await connectionState(serverId, 'connecting');
  try {
    const response = await panel('/servers/' + identifier + '/websocket', 'GET', undefined, true);
    const url = new URL(response.data.socket);
    if (
      url.protocol !== 'wss:' ||
      url.hostname !== 'node1.phirmy.com' ||
      (url.port && url.port !== '443')
    )
      throw new Error('Unexpected console endpoint');
    // Wings requires its Panel origin, including for a server-side WebSocket client.
    const socket = new WebSocket(url, {
      origin: config.panel,
      handshakeTimeout: 5000,
      maxPayload: 65536,
    });
    const watched: Watched = { socket, authenticated: false, observed };
    sockets.set(serverId, watched);
    socket.on('open', () =>
      socket.send(JSON.stringify({ event: 'auth', args: [response.data.token] })),
    );
    let count = 0;
    const counter = setInterval(() => {
      count = 0;
    }, 1000);
    socket.on('message', (data) => {
      try {
        const event = JSON.parse(data.toString());
        if (event.event === 'auth success') {
          watched.authenticated = true;
          void connectionState(serverId, 'connected');
          socket.send(JSON.stringify({ event: 'send logs', args: [] }));
        }
        if (
          ['console output', 'install output', 'daemon message'].includes(event.event) &&
          count++ < 300
        ) {
          for (const line of String(event.args?.[0] || '')
            .split(/\r?\n/)
            .slice(-100)) {
            const requestedAt = bedrockQueries.get(serverId);
            const count =
              requestedAt === undefined ? null : parseBedrockPlayerList(line, requestedAt);
            if (count !== null) {
              bedrockCounts.set(serverId, { count, at: Date.now() });
              bedrockQueries.delete(serverId);
            }
            if (requestedAt !== undefined && (count !== null || line.trim() === 'list')) continue;
            void appendConsole(serverId, line);
          }
        }
        if (['token expiring', 'token expired', 'jwt error'].includes(event.event)) socket.close();
      } catch {}
    });
    socket.on('error', () => socket.close());
    socket.on('close', () => {
      bedrockQueries.delete(serverId);
      bedrockCounts.delete(serverId);
      clearInterval(counter);
      if (sockets.get(serverId) === watched) {
        sockets.delete(serverId);
        void connectionState(serverId, 'reconnecting');
      }
    });
  } catch {
    await connectionState(serverId, 'reconnecting');
    // Console transport is separate from lifecycle control; a log outage must not halt reconciliation.
  }
}
export async function consoleState(serverId: string): Promise<ConsoleConnection> {
  try {
    await ready();
    return (
      ((await redis.get('phirmy:console-state:' + serverId)) as ConsoleConnection) || 'connecting'
    );
  } catch {
    return 'reconnecting';
  }
}
export async function consoleLines(serverId: string, after = '0-0') {
  try {
    await ready();
    return (await redis.xrange('phirmy:console:' + serverId, '(' + after, '+', 'COUNT', 300)).map(
      ([id, fields]) => ({ id, line: fields[1] || '' }),
    );
  } catch {
    return [];
  }
}
