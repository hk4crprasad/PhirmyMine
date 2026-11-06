/** Operator-only SSE regression against the isolated database and loopback HTTP. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { makeApp, hash } from '../server/app.ts';
import { db, exec } from '../server/db.ts';
import { config } from '../server/config.ts';
import { appendConsole, consoleLines } from '../server/events.ts';
if (config.db.database !== 'phirmy_test') throw new Error('Console probe requires phirmy_test');
const owner = randomUUID(),
  server = randomUUID(),
  raw = randomBytes(32).toString('hex');
const app = makeApp({ testing: true });
let cancel: AbortController | undefined;
try {
  await exec(
    'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
    [owner, 'console-probe-' + owner, 'console-probe@example.invalid', 'Console probe'],
  );
  await exec(
    'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE))',
    [hash(raw), owner, randomUUID()],
  );
  // A virtual server only: no Panel record, game process or resource reservation is created.
  await exec(
    "INSERT INTO servers(id,owner_id,name,state,java_port,bedrock_port) VALUES (?,?,?,'starting',25576,19143)",
    [server, owner, 'Console stream probe'],
  );
  const operation = randomUUID();
  await exec(
    "INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,status) VALUES (?,?,?,'start',?,'dispatched')",
    [operation, server, owner, operation],
  );
  await appendConsole(server, '[Probe] Previous output');
  const [previous] = await consoleLines(server);
  assert(previous?.id);
  await appendConsole(server, '[Probe] New startup output');
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const preflight = await app.inject({
    method: 'OPTIONS',
    url: '/v1/servers/' + server + '/events',
    headers: {
      origin: config.dashboard,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'last-event-id',
    },
  });
  assert.equal(preflight.statusCode, 204);
  assert.match(String(preflight.headers['access-control-allow-headers']), /last-event-id/);
  cancel = new AbortController();
  const timeout = setTimeout(() => cancel?.abort(), 7000);
  const response = await fetch(address + '/v1/servers/' + server + '/events', {
    headers: {
      cookie: config.cookie + '=' + raw,
      origin: config.dashboard,
      'Last-Event-ID': previous.id,
    },
    signal: cancel.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /text\/event-stream/);
  const reader = response.body!.getReader(),
    decoder = new TextDecoder();
  let text = '';
  while (!text.includes('[Probe] New startup output')) {
    const part = await reader.read();
    if (part.done) break;
    text += decoder.decode(part.value, { stream: true });
  }
  assert(text.includes('event: status'));
  assert(text.includes('event: console'));
  assert(text.includes('"kind":"start"'));
  assert(text.includes('id: '));
  assert(text.includes('[Probe] New startup output'));
  assert(
    !text.includes('[Probe] Previous output'),
    'Reconnect replay duplicated an acknowledged line',
  );
  cancel.abort();
  clearTimeout(timeout);
  console.log(
    'Console SSE passed: authenticated ownership, real Redis replay, resume cursor, processing metadata and connection status.',
  );
} finally {
  cancel?.abort();
  await app.close();
  await exec('DELETE FROM operations WHERE server_id=?', [server]);
  await exec('DELETE FROM servers WHERE id=?', [server]);
  await exec('DELETE FROM sessions WHERE user_id=?', [owner]);
  await exec('DELETE FROM users WHERE id=?', [owner]);
  await db.end();
}
process.exit(0);
