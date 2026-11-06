/** Root-only disposable edge probe: virtual SQL server, no engine/container. */
import { randomUUID, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { db, exec, rows } from '../server/db.ts';
import { hash } from '../server/app.ts';
import { config } from '../server/config.ts';
import { appendConsole } from '../server/events.ts';
import { Redis } from 'ioredis';
if (
  process.getuid?.() !== 0 ||
  process.env.PHIRMY_RUN_CONSOLE_EDGE_PROBE !== 'true' ||
  config.db.database !== 'phirmy'
)
  throw new Error('Explicit root console edge probe required');
const user = randomUUID(),
  id = randomUUID(),
  token = randomBytes(32).toString('hex');
let socket: WebSocket | undefined;
const proof: any = { startedAt: new Date().toISOString(), virtualOnly: true };
try {
  const active = await rows('SELECT java_port FROM servers WHERE deleted_at IS NULL');
  if (active.length >= 12) throw new Error('No stored-server test space');
  const port = Array.from({ length: 12 }, (_, i) => 25565 + i).find(
    (p) => !active.some((s) => s.java_port === p),
  );
  if (!port) throw new Error('No virtual test port');
  await exec(
    'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
    [
      user,
      'console-edge-' + user,
      'console-edge-' + user + '@example.invalid',
      'Disposable edge console probe',
    ],
  );
  await exec(
    'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE))',
    [hash(token), user, randomUUID()],
  );
  await exec(
    "INSERT INTO servers(id,owner_id,name,state,java_port,bedrock_port) VALUES (?,?,?,'offline',?,?)",
    [id, user, 'Virtual edge console', port, 19132 + port - 25565],
  );
  await appendConsole(id, '[Console check] Recent history through the public WebSocket');
  // Activation restarts the API; wait for its listener before the edge handshake.
  let ready = false;
  for (let i = 0; i < 10; i++) {
    try {
      const response = await fetch('https://apic.phirmy.com/health/ready', {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(4000),
      });
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (!ready) throw new Error('Public API readiness timed out');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Public console delivery timed out')), 15000);
    socket = new WebSocket('wss://apic.phirmy.com/v1/servers/' + id + '/live', {
      origin: config.dashboard,
      headers: { Cookie: config.cookie + '=' + token, 'User-Agent': 'Mozilla/5.0' },
      handshakeTimeout: 10000,
    });
    socket.on('upgrade', (response) => {
      proof.upgradeStatus = response.statusCode;
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on('message', (raw) => {
      try {
        const frame = JSON.parse(raw.toString());
        if (frame.type === 'log' && frame.data.line.includes('Recent history') && !proof.history) {
          proof.history = true;
          void appendConsole(id, '[Console check] Fresh output').catch(reject);
        }
        if (frame.type === 'log' && frame.data.line === '[Console check] Fresh output') {
          clearTimeout(timer);
          resolve();
        }
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
  });
  assert.equal(proof.upgradeStatus, 101);
  proof.live = true;
  proof.passed = true;
  console.log(
    'Public authenticated WebSocket passed: HTTP 101, scoped recent history and fresh Redis output through Cloudflare/Nginx.',
  );
} finally {
  socket?.terminate();
  await exec('DELETE FROM servers WHERE id=?', [id]);
  await exec('DELETE FROM users WHERE id=?', [user]);
  const redis = new Redis({ host: '127.0.0.1' });
  await redis.del('phirmy:console:' + id, 'phirmy:console-state:' + id);
  await redis.quit();
  proof.finishedAt = new Date().toISOString();
  await writeFile('/var/lib/phirmy/live-console-edge.json', JSON.stringify(proof, null, 2), {
    mode: 0o600,
  });
  await db.end();
}
process.exit(0);
