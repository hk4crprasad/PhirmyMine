/** Isolated SQL/Redis/WebSocket regression; no game container or tenant data. */
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import WebSocket from 'ws';
import { Redis } from 'ioredis';
import { makeApp, hash } from '../server/app.ts';
import { config } from '../server/config.ts';
import { db, exec } from '../server/db.ts';
import { appendConsole, consoleLines } from '../server/events.ts';
import { liveCapacity } from '../server/live.ts';
if (config.db.database !== 'phirmy_test') throw new Error('Isolated database required');
const take = liveCapacity(2, 3),
  free = take('a')!;
assert(take('a'));
assert.equal(take('a'), null);
assert(take('b'));
assert.equal(take('c'), null);
free();
free();
assert(take('c'));
const app = makeApp({ testing: true }),
  owner = randomUUID(),
  reader = randomUUID(),
  foreign = randomUUID(),
  server = randomUUID();
const users = [owner, reader, foreign].map((id) => ({
  id,
  token: randomBytes(32).toString('hex'),
  csrf: randomUUID(),
}));
const sockets: WebSocket[] = [];
let base = '';
async function wait(check: () => boolean, label: string, ms = 7000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(label + ' timed out');
}
function socket(user = users[0], after = '0-0', origin = config.dashboard) {
  const ws = new WebSocket(base + '/v1/servers/' + server + '/live?after=' + after, {
    origin,
    headers: { Cookie: config.cookie + '=' + user.token },
  });
  sockets.push(ws);
  return ws;
}
async function accepted(user = users[0], after = '0-0') {
  const ws = socket(user, after),
    messages: any[] = [];
  ws.on('message', (b) => messages.push(JSON.parse(b.toString())));
  await once(ws, 'open');
  return { ws, messages };
}
async function rejected(user: any, code: number, origin = config.dashboard, after = '0-0') {
  const ws = socket(user, after, origin);
  const response = await new Promise<number>((resolve, reject) => {
    ws.on('unexpected-response', (_, res) => {
      resolve(res.statusCode!);
      res.destroy();
    });
    ws.on('error', () => {});
    ws.on('open', () => reject(new Error('Unauthorized upgrade accepted')));
    setTimeout(() => reject(new Error('Rejection timed out')), 6000).unref();
  });
  assert.equal(response, code);
  ws.terminate();
}
try {
  for (const [i, u] of users.entries()) {
    await exec(
      'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
      [u.id, 'live-probe-' + u.id, 'live-' + i + '@example.invalid', 'Live regression'],
    );
    await exec(
      'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE))',
      [hash(u.token), u.id, u.csrf],
    );
  }
  await exec(
    "INSERT INTO servers(id,owner_id,name,state,java_port,bedrock_port) VALUES (?,?,?,'starting',25576,19143)",
    [server, owner, 'Virtual console probe'],
  );
  await exec(
    'INSERT INTO server_access(server_id,user_id,permissions,created_by) VALUES (?,?,?,?)',
    [server, reader, JSON.stringify(['view', 'logs']), owner],
  );
  await appendConsole(server, '[INFO] Previous output');
  const [old] = await consoleLines(server);
  await appendConsole(server, '[INFO] Startup history');
  base = (await app.listen({ host: '127.0.0.1', port: 0 })).replace('http:', 'ws:');
  await rejected(users[0], 403, 'https://other.invalid');
  await rejected(users[2], 401);
  await rejected({ ...users[0], token: 'invalid' }, 401);
  await rejected(users[0], 400, config.dashboard, 'invalid');
  // Malformed upgrades must release capacity even before the ws callback runs.
  for (let i = 0; i < 7; i++) {
    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(
        base.replace('ws:', 'http:') + '/v1/servers/' + server + '/live',
        {
          headers: {
            Origin: config.dashboard,
            Cookie: config.cookie + '=' + users[0].token,
            Upgrade: 'websocket',
            Connection: 'Upgrade',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': 'invalid',
          },
        },
        (res) => {
          assert.equal(res.statusCode, 400);
          res.resume();
          res.once('end', resolve);
        },
      );
      req.on('error', reject);
      req.end();
    });
  }
  const first = await accepted(users[0], old.id);
  await wait(() => first.messages.some((v) => v.type === 'log'), 'replayed history');
  assert(first.messages.some((v) => v.type === 'status'));
  assert(!first.messages.some((v) => v.data?.line === '[INFO] Previous output'));
  await appendConsole(server, '[INFO] Live new output');
  await wait(
    () => first.messages.some((v) => v.data?.line === '[INFO] Live new output'),
    'live delivery',
  );
  const shared = await accepted(users[1]);
  await wait(() => shared.messages.some((v) => v.type === 'log'), 'read-only shared console');
  const denial = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + server + '/command',
    headers: {
      cookie: config.cookie + '=' + users[1].token,
      origin: config.dashboard,
      'x-csrf-token': users[1].csrf,
      'idempotency-key': randomUUID(),
    },
    payload: { action: 'say', value: 'not allowed' },
  });
  assert.equal(denial.statusCode, 403);
  const closed = once(shared.ws, 'close');
  await exec('DELETE FROM server_access WHERE server_id=? AND user_id=?', [server, reader]);
  assert.equal((await closed)[0], 4003);
  for (let i = 0; i < 5; i++) await accepted();
  await rejected(users[0], 429);
  first.ws.close();
  await once(first.ws, 'close');
  const replacement = await accepted();
  let ping = false;
  replacement.ws.on('ping', () => {
    ping = true;
  });
  await wait(() => ping, 'heartbeat ping', 25000);
  assert.equal(replacement.ws.readyState, WebSocket.OPEN);
  const closeCommand = once(replacement.ws, 'close');
  replacement.ws.send(JSON.stringify({ command: 'stop' }));
  assert.equal((await closeCommand)[0], 1008);
  const expired = await accepted();
  const expire = once(expired.ws, 'close');
  await exec('DELETE FROM sessions WHERE token_hash=?', [hash(users[0].token)]);
  assert.equal((await expire)[0], 4003);
  console.log(
    'WebSocket console passed: real SQL/Redis history + cursor resume, live delivery, origin/session/ownership, read-only grant, revocation, six views, immediate capacity release, heartbeat, command rejection and session expiry.',
  );
} finally {
  for (const ws of sockets) ws.terminate();
  await app.close();
  await exec('DELETE FROM servers WHERE id=?', [server]);
  for (const u of users) {
    await exec('DELETE FROM users WHERE id=?', [u.id]);
  }
  const redis = new Redis({ host: '127.0.0.1' });
  await redis.del('phirmy:console:' + server, 'phirmy:console-state:' + server);
  await redis.quit();
  await db.end();
}
process.exit(0);
