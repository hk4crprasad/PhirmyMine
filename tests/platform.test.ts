import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { makeApp, hash } from '../server/app.ts';
import { db, exec, rows } from '../server/db.ts';
import { config } from '../server/config.ts';
import { admit } from '../server/scheduler.ts';
import { canAdmit, shouldIdleStop } from '../server/admission.ts';
if (config.db.database !== 'phirmy_test')
  throw new Error('Tests require the isolated phirmy_test database');
const app = makeApp({ testing: true });
const a = '11111111-1111-4111-8111-111111111111',
  b = '22222222-2222-4222-8222-222222222222';
const rawA = 'a'.repeat(48),
  rawB = 'b'.repeat(48),
  csrf = 'c'.repeat(48);
const headers = (raw = rawA) => ({
  cookie: config.cookie + '=' + raw,
  origin: config.dashboard,
  'x-csrf-token': csrf,
  'idempotency-key': randomUUID(),
});
before(async () => {
  for (const file of (await readdir(new URL('../database/', import.meta.url)))
    .filter((x) => x.endsWith('.sql'))
    .sort()) {
    const sql = await readFile(new URL('../database/' + file, import.meta.url), 'utf8');
    for (const part of sql
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean))
      await db.query(part);
  }
  await app.ready();
});
beforeEach(async () => {
  for (const table of [
    'server_addons',
    'catalog_plans',
    'software_checkpoints',
    'audit_events',
    'notifications',
    'queue_entries',
    'operations',
    'backups',
    'servers',
    'sessions',
    'invitations',
    'oauth_flows',
    'users',
  ])
    await exec('DELETE FROM ' + table);
  await exec(
    'UPDATE nodes SET maintenance=FALSE,backup_active=FALSE,max_slots=2,memory_pool_mb=4608 WHERE id=1',
  );
  for (const [id, raw, name] of [
    [a, rawA, 'Alice'],
    [b, rawB, 'Bob'],
  ]) {
    await exec(
      'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
      [id, id, name.toLowerCase() + '@example.invalid', name],
    );
    await exec(
      'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY))',
      [hash(raw), id, csrf],
    );
  }
});
after(async () => {
  await app.close();
  await db.end();
});
test('content cannot be enabled while a required dependency is disabled', async () => {
  const id = await server();
  for (const [project, dependencies, enabled] of [
    ['parent', ['dependency'], false],
    ['dependency', [], false],
  ] as const)
    await exec(
      'INSERT INTO server_addons(server_id,project_id,version_id,metadata,enabled) VALUES (?,?,?,?,?)',
      [
        id,
        project,
        'v1',
        JSON.stringify({ projectId: project, versionId: 'v1', name: project, dependencies }),
        enabled,
      ],
    );
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/addons/manage',
    headers: headers(),
    payload: { projectId: 'parent', action: 'enable' },
  });
  assert.equal(response.statusCode, 409);
  assert.match(response.json().error, /dependencies/);
  assert.equal((await rows('SELECT id FROM operations WHERE server_id=?', [id])).length, 0);
});
test('enabling content checks declarations from already enabled projects', async () => {
  const id = await server();
  for (const item of [
    { projectId: 'a', enabled: true, incompatible: [{ projectId: 'b' }] },
    { projectId: 'b', enabled: false, incompatible: [] },
  ])
    await exec(
      'INSERT INTO server_addons(server_id,project_id,version_id,metadata,enabled) VALUES (?,?,?,?,?)',
      [
        id,
        item.projectId,
        'v1',
        JSON.stringify({ ...item, versionId: 'v1', name: item.projectId, dependencies: [] }),
        item.enabled,
      ],
    );
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/addons/manage',
    headers: headers(),
    payload: { projectId: 'b', action: 'enable' },
  });
  assert.equal(response.statusCode, 422);
  assert.match(response.json().error, /conflicts/);
  assert.equal((await rows('SELECT id FROM operations WHERE server_id=?', [id])).length, 0);
});
test('world restores reject missing, foreign and software-incompatible backups before admission', async () => {
  const id = await server(),
    foreign = await server(b, 25566);
  const backupId = randomUUID();
  await exec(
    "INSERT INTO backups(id,server_id,engine_uuid,status,runtime) VALUES (?,?,?,'ready',?)",
    [backupId, id, randomUUID(), JSON.stringify({ software: 'vanilla', version: '1.21.1' })],
  );
  for (const [target, token, backup, expected] of [
    [id, rawA, randomUUID(), 404],
    [foreign, rawB, backupId, 404],
    [id, rawA, backupId, 409],
  ] as const) {
    const result = await app.inject({
      method: 'POST',
      url: '/v1/servers/' + target + '/restore',
      headers: headers(token),
      payload: { backupId: backup, confirmName: 'Test world' },
    });
    assert.equal(result.statusCode, expected, result.body);
  }
  assert.equal((await rows('SELECT id FROM operations')).length, 0);
  assert.equal((await rows('SELECT server_id FROM queue_entries')).length, 0);
});
async function server(owner = a, port = 25565) {
  const id = randomUUID();
  await exec(
    "INSERT INTO servers(id,owner_id,name,state,java_port,bedrock_port) VALUES (?,?,?,'offline',?,?)",
    [id, owner, 'Test world', port, 19132 + port - 25565],
  );
  return id;
}
test('tenant isolation protects detail, operations, backup, and event endpoints', async () => {
  const id = await server();
  for (const suffix of ['', '/operations', '/backups', '/events']) {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/servers/' + id + suffix,
      headers: headers(rawB),
    });
    assert.equal(res.statusCode, 404);
  }
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/start',
    headers: headers(rawB),
    payload: {},
  });
  assert.equal(response.statusCode, 404);
  assert.equal((await rows('SELECT * FROM operations')).length, 0);
});
test('state changes reject missing CSRF and untrusted origins without mutating SQL', async () => {
  const id = await server();
  let res = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/start',
    headers: { ...headers(), 'x-csrf-token': '' },
    payload: {},
  });
  assert.equal(res.statusCode, 403);
  res = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/start',
    headers: { ...headers(), origin: 'https://attacker.invalid' },
    payload: {},
  });
  assert.equal(res.statusCode, 403);
  assert.equal((await rows('SELECT * FROM operations')).length, 0);
});
test('coordinated backups block new world mutations while permitting a stop request', async () => {
  const id = await server();
  await exec('UPDATE nodes SET backup_active=TRUE WHERE id=1');
  for (const [kind, payload] of [
    ['start', {}],
    ['backup', {}],
    ['delete', { confirmName: 'Test world' }],
  ] as const) {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/servers/' + id + '/' + kind,
      headers: headers(),
      payload,
    });
    assert.equal(res.statusCode, 503, res.body);
  }
  assert.equal((await rows('SELECT * FROM operations')).length, 0);
  const res = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/stop',
    headers: headers(),
    payload: {},
  });
  assert.equal(res.statusCode, 202, res.body);
});
test('administrator resource retries require released capacity and fresh scheduler admission', async () => {
  const id = await server(),
    operation = randomUUID();
  await exec("UPDATE users SET role='admin' WHERE id=?", [a]);
  await exec(
    "INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,status) VALUES (?,?,?,'start',?,'failed')",
    [operation, id, a, operation],
  );
  await exec('UPDATE servers SET reservation=TRUE WHERE id=?', [id]);
  const retry = () =>
    app.inject({
      method: 'POST',
      url: '/v1/admin/operations/' + operation + '/retry',
      headers: headers(),
      payload: {},
    });
  assert.equal((await retry()).statusCode, 409);
  await exec('UPDATE servers SET reservation=FALSE WHERE id=?', [id]);
  assert.equal((await retry()).statusCode, 200);
  assert.equal(
    (await rows('SELECT status FROM operations WHERE id=?', [operation]))[0].status,
    'pending',
  );
  assert.equal((await rows('SELECT reservation FROM servers WHERE id=?', [id]))[0].reservation, 0);
  assert.equal(
    (await rows('SELECT operation_id FROM queue_entries WHERE server_id=?', [id]))[0].operation_id,
    operation,
  );
});
test('twenty concurrent retries produce one operation and one queue entry', async () => {
  const id = await server(),
    key = randomUUID();
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      app.inject({
        method: 'POST',
        url: '/v1/servers/' + id + '/start',
        headers: { ...headers(), 'idempotency-key': key },
        payload: {},
      }),
    ),
  );
  for (const res of results) assert.equal(res.statusCode, 202, res.body);
  assert.equal(new Set(results.map((r) => r.json().operationId)).size, 1);
  assert.equal((await rows('SELECT * FROM operations')).length, 1);
  assert.equal((await rows('SELECT * FROM queue_entries')).length, 1);
  const conflict = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/stop',
    headers: { ...headers(), 'idempotency-key': key },
    payload: {},
  });
  assert.equal(conflict.statusCode, 409);
});
test('concurrent server creation respects one active server per account', async () => {
  const res = await Promise.all(
    Array.from({ length: 8 }, () =>
      app.inject({
        method: 'POST',
        url: '/v1/servers',
        headers: headers(),
        payload: { name: 'A new world', acceptEula: true },
      }),
    ),
  );
  assert.equal(res.filter((r) => r.statusCode === 202).length, 1);
  assert.equal(res.filter((r) => r.statusCode === 409).length, 7);
  assert.equal((await rows('SELECT * FROM servers')).length, 1);
});
test('SQL admission serializes startups and never exceeds slot/memory reservations', async () => {
  const first = await server(a, 25565),
    second = await server(b, 25566);
  for (const [id, owner] of [
    [first, a],
    [second, b],
  ]) {
    const op = randomUUID();
    await exec(
      "INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key) VALUES (?,?,?,'start',?)",
      [op, id, owner, op],
    );
    await exec('INSERT INTO queue_entries(server_id,operation_id) VALUES (?,?)', [id, op]);
  }
  await Promise.all(Array.from({ length: 15 }, () => admit(8000)));
  assert.equal((await rows('SELECT id FROM servers WHERE reservation=TRUE')).length, 1);
  await exec("UPDATE operations SET status='done' WHERE status='dispatched'");
  await Promise.all(Array.from({ length: 15 }, () => admit(8000)));
  assert.equal((await rows('SELECT id FROM servers WHERE reservation=TRUE')).length, 2);
  const [total] = await rows('SELECT SUM(memory_mb) AS n FROM servers WHERE reservation=TRUE');
  assert.equal(Number(total.n), 4608);
  await exec('UPDATE nodes SET maintenance=TRUE WHERE id=1');
  await admit(8000);
  assert.equal((await rows('SELECT id FROM servers WHERE reservation=TRUE')).length, 2);
});
test('unknown/failed workloads retain capacity; host headroom and empty-query semantics fail closed', () => {
  const base = {
    maintenance: false,
    maxSlots: 2,
    poolMiB: 4608,
    reservations: 2,
    reservedMiB: 4608,
    availableMiB: 8000,
    startInProgress: false,
  };
  assert.equal(canAdmit(base), false);
  assert.equal(canAdmit({ ...base, reservations: 0, reservedMiB: 0, availableMiB: 2500 }), false);
  assert.equal(
    canAdmit({ ...base, reservations: 0, reservedMiB: 0, startInProgress: true }),
    false,
  );
  assert.equal(shouldIdleStop(900000, 0, null), false);
  assert.equal(shouldIdleStop(900000, 0, 1), false);
  assert.equal(shouldIdleStop(900000, 0, 0), true);
});
test('invitations are bound to the verified account and single use', async () => {
  const invitation = 'i'.repeat(48);
  await exec('UPDATE users SET invited_at=NULL WHERE id=?', [b]);
  await exec(
    'INSERT INTO invitations(id,token_hash,email,expires_at,created_by) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY),?)',
    [randomUUID(), hash(invitation), 'bob@example.invalid', a],
  );
  const bad = await app.inject({
    method: 'POST',
    url: '/v1/invites/redeem',
    headers: headers(),
    payload: { token: invitation },
  });
  assert.equal(bad.statusCode, 400);
  const valid = await app.inject({
    method: 'POST',
    url: '/v1/invites/redeem',
    headers: headers(rawB),
    payload: { token: invitation },
  });
  assert.equal(valid.statusCode, 200, valid.body);
  const duplicate = await app.inject({
    method: 'POST',
    url: '/v1/invites/redeem',
    headers: headers(rawB),
    payload: { token: invitation },
  });
  assert.equal(duplicate.statusCode, 400);
});
test('OAuth callback rejects forged state without contacting Google', async () => {
  const response = await app.inject({
    method: 'GET',
    url: '/v1/auth/google/callback?state=' + 's'.repeat(48) + '&code=fake-code',
    headers: { cookie: '__Host-phirmy-oauth=' + 'x'.repeat(48) },
  });
  assert.equal(response.statusCode, 302);
  assert.equal(new URL(response.headers.location as string).origin, config.dashboard);
});

test('branded transactional emails escape user data and reject external action links', async () => {
  const { renderEmail } = await import('../server/email.ts');
  for (const kind of [
    'invitation',
    'welcome',
    'server-ready',
    'session-ending',
    'maintenance',
    'backup-failed',
  ] as const) {
    const email = renderEmail(kind, {
      name: '<script>alert(1)</script>',
      world: '<b>World</b>',
      url: 'https://appc.phirmy.com/',
    });
    assert.ok(email.html.includes('cid:phirmy-logo'));
    assert.ok(email.html.includes('#5146b5'));
    assert.ok(email.text.includes('support@phirmy.com'));
    assert.ok(!email.html.includes('<script>'));
    assert.ok(email.html.includes('&lt;script&gt;'));
  }
  assert.throws(() => renderEmail('invitation', { url: 'https://attacker.invalid/' }));
});

test('server properties reject protected keys and resource increases before writing operations', async () => {
  const id = await server();
  for (const payload of [
    { 'online-mode': false },
    { 'server-port': 1 },
    { 'max-players': 7 },
    { 'view-distance': 7 },
    { 'simulation-distance': 5 },
    { 'spawn-protection': 33 },
    { gamemode: 'invalid' },
    { motd: 'bad\nserver-port=1' },
    { motd: 'bad\u0001' },
  ]) {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/servers/' + id + '/settings',
      headers: headers(),
      payload,
    });
    assert.equal(response.statusCode, 400, response.body);
  }
  assert.equal((await rows('SELECT id FROM operations')).length, 0);
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/settings',
    headers: headers(),
    payload: {
      motd: 'Hello world',
      difficulty: 'easy',
      gamemode: 'creative',
      'max-players': 4,
      'white-list': true,
      'view-distance': 4,
      'simulation-distance': 3,
      'spawn-protection': 12,
      'allow-flight': true,
      'force-gamemode': true,
      pvp: false,
    },
  });
  assert.equal(response.statusCode, 202, response.body);
});
test('owned server presentation includes current processing operation, queue and software', async () => {
  const id = await server();
  const request = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/start',
    headers: headers(),
    payload: {},
  });
  assert.equal(request.statusCode, 202);
  const response = await app.inject({
    method: 'GET',
    url: '/v1/servers/' + id,
    headers: headers(),
  });
  const body = response.json();
  assert.equal(body.operation.kind, 'start');
  assert.equal(body.operation.status, 'pending');
  assert.equal(body.queuePosition, 1);
  assert.equal(body.software.version, '26.3');
  assert.equal(body.settings['max-players'], 6);
  assert.equal(body.engine_uuid, undefined);
  const listed = await app.inject({ method: 'GET', url: '/v1/servers', headers: headers() });
  assert.equal(listed.json().servers[0].operation.id, body.operation.id);
});

test('new software, content, recovery and configuration routes enforce ownership', async () => {
  const id = await server();
  for (const path of ['/software', '/addons/search', '/files']) {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/servers/' + id + path,
      headers: headers(rawB),
    });
    assert.equal(res.statusCode, 404, res.body);
  }
  for (const path of [
    '/software',
    '/addons/plan',
    '/addons/install',
    '/modpacks/plan',
    '/modpacks/install',
    '/files',
    '/software/rollback',
  ]) {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/servers/' + id + path,
      headers: headers(rawB),
      payload: {},
    });
    assert.equal(res.statusCode, 404, res.body);
  }
});
test('configuration paths and invalid JSON cannot enqueue protected file writes', async () => {
  const id = await server();
  for (const payload of [
    { path: 'plugins/../../server.properties', content: 'online-mode=false' },
    { path: 'plugins/Bad/start.sh', content: 'exit 0' },
    { path: 'config/test.json', content: '{' },
    { path: 'config/test.txt', content: 'bad\u0000' },
  ]) {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/servers/' + id + '/files',
      headers: headers(),
      payload,
    });
    assert.equal(res.statusCode, 400, res.body);
  }
  assert.equal((await rows('SELECT id FROM operations')).length, 0);
  const saved = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/files',
    headers: headers(),
    payload: { path: 'config/test.json', content: '{}' },
  });
  assert.equal(saved.statusCode, 202, saved.body);
  const [op] = await rows('SELECT kind,status FROM operations WHERE id=?', [
    saved.json().operationId,
  ]);
  assert.equal(op.kind, 'config');
  assert.equal(op.status, 'pending');
});
