import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { makeApp, hash } from '../server/app.ts';
import { db, exec, rows } from '../server/db.ts';
import { config } from '../server/config.ts';
import { admit } from '../server/scheduler.ts';
import { canAdmit, sessionHandoff } from '../server/admission.ts';
import { GAME_MEMORY_MIB } from '../server/limits.ts';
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
    'UPDATE nodes SET maintenance=FALSE,backup_active=FALSE,max_slots=2,memory_pool_mb=? WHERE id=1',
    [2 * GAME_MEMORY_MIB],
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
test('native Bedrock rejects Java-only controls and unsupported chunk distances', async () => {
  const id = await server();
  await exec('UPDATE servers SET runtime=? WHERE id=?', [
    JSON.stringify({ software: 'bedrock', edition: 'bedrock', version: '1.26.61.1' }),
    id,
  ]);
  for (const payload of [
    { 'allow-flight': false },
    { 'spawn-protection': 0 },
    { 'view-distance': 5 },
    { 'simulation-distance': 3 },
    { 'pause-when-empty-seconds': 60 },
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
        payload: { name: 'A new world', addressSlug: 'alice-world', acceptEula: true },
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
  await admit(4095);
  assert.equal((await rows('SELECT id FROM servers WHERE reservation=TRUE')).length, 1);
  await Promise.all(Array.from({ length: 15 }, () => admit(8000)));
  assert.equal((await rows('SELECT id FROM servers WHERE reservation=TRUE')).length, 2);
  const [total] = await rows('SELECT SUM(memory_mb) AS n FROM servers WHERE reservation=TRUE');
  assert.equal(Number(total.n), 2 * GAME_MEMORY_MIB);
  await exec('UPDATE nodes SET maintenance=TRUE WHERE id=1');
  await admit(8000);
  assert.equal((await rows('SELECT id FROM servers WHERE reservation=TRUE')).length, 2);
});
test('a second account can provision while the only game slot is occupied', async () => {
  const first = await server();
  await exec('UPDATE nodes SET max_slots=1 WHERE id=1');
  await exec("UPDATE servers SET state='running',desired='running',reservation=TRUE WHERE id=?", [
    first,
  ]);
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers',
    headers: headers(rawB),
    payload: {
      name: 'Bob world',
      addressSlug: 'bob-world',
      acceptEula: true,
      software: { id: 'crossplay', version: '26.3', build: '238' },
    },
  });
  assert.equal(response.statusCode, 202);
  const second = response.json().id;
  await Promise.all([admit(8000), admit(8000)]);
  const [setup] = await rows('SELECT state,reservation FROM servers WHERE id=?', [second]);
  assert.equal(setup.state, 'provisioning');
  assert.equal(Number(setup.reservation), 0);
  const [provision] = await rows('SELECT status FROM operations WHERE server_id=?', [second]);
  assert.equal(provision.status, 'dispatched');
  assert.deepEqual(
    (await rows('SELECT id FROM servers WHERE reservation=TRUE')).map((row) => row.id),
    [first],
  );
  const listed = await app.inject({ method: 'GET', url: '/v1/servers', headers: headers(rawB) });
  assert.deepEqual(
    listed.json().servers.map((row: { id: string }) => row.id),
    [second],
  );
});
test('unknown or failed workloads retain capacity and session handoff respects the queue', () => {
  const base = {
    maintenance: false,
    maxSlots: 2,
    poolMiB: 2 * GAME_MEMORY_MIB,
    reservations: 2,
    reservedMiB: 2 * GAME_MEMORY_MIB,
    availableMiB: 8000,
    startInProgress: false,
  };
  assert.equal(canAdmit(base), false);
  assert.equal(canAdmit({ ...base, reservations: 0, reservedMiB: 0, availableMiB: 2500 }), false);
  assert.equal(
    canAdmit({ ...base, reservations: 0, reservedMiB: 0, startInProgress: true }),
    false,
  );
  assert.equal(sessionHandoff(8000000, 0, null, false), 'keep');
  assert.equal(sessionHandoff(6899999, 0, null, true), 'keep');
  assert.equal(sessionHandoff(6900000, 0, null, true), 'warn');
  assert.equal(sessionHandoff(7200000, 0, 6900000, true), 'stop');
  assert.equal(sessionHandoff(7200000, 0, 7199999, true), 'keep');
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

test('version-specific properties reject unsupported runtimes', async () => {
  const id = await server();
  await exec('UPDATE servers SET runtime=? WHERE id=?', [
    JSON.stringify({ software: 'vanilla', edition: 'java', version: '1.21.1' }),
    id,
  ]);
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/settings',
    headers: headers(),
    payload: { 'pause-when-empty-seconds': 60 },
  });
  assert.equal(response.statusCode, 400, response.body);
  assert.equal((await rows('SELECT id FROM operations')).length, 0);
});
test('Java account verification changes require ownership, acknowledgement and admission', async () => {
  const id = await server();
  await exec(
    'INSERT INTO server_access(server_id,user_id,permissions,created_by) VALUES (?,?,?,?)',
    [id, b, JSON.stringify(['view', 'options']), a],
  );
  const url = '/v1/servers/' + id + '/settings';
  const payload = { 'online-mode': false, confirmIdentityChange: true };
  const submit = (requestHeaders = headers()) =>
    app.inject({ method: 'POST', url, headers: requestHeaders, payload });
  assert.equal((await submit(headers(rawB))).statusCode, 403);
  await exec("UPDATE servers SET state='running' WHERE id=?", [id]);
  assert.equal((await submit()).statusCode, 409);
  await exec("UPDATE servers SET state='offline',runtime=? WHERE id=?", [
    JSON.stringify({ software: 'bedrock', edition: 'bedrock', version: '26.3' }),
    id,
  ]);
  assert.equal((await submit()).statusCode, 400);
  await exec('UPDATE servers SET runtime=NULL WHERE id=?', [id]);
  const key = headers();
  const accepted = await submit(key);
  assert.equal(accepted.statusCode, 202, accepted.body);
  const op = accepted.json().operationId;
  assert.equal((await submit(key)).json().operationId, op);
  const [pending] = await rows('SELECT kind,status,payload FROM operations WHERE id=?', [op]);
  assert.equal(pending.kind, 'identity');
  assert.equal(pending.status, 'pending');
  assert.deepEqual(
    typeof pending.payload === 'string' ? JSON.parse(pending.payload) : pending.payload,
    { 'online-mode': false },
  );
  await admit(8000);
  const [admitted] = await rows('SELECT reservation FROM servers WHERE id=?', [id]);
  assert.equal(Number(admitted.reservation), 1);
});

test('server properties reject protected keys and resource increases before writing operations', async () => {
  const id = await server();
  for (const payload of [
    { 'online-mode': false },
    { 'management-server-secret': 'fixture' },
    { 'enable-status': false },
    { 'resource-pack': 'file:///etc/hostname' },
    { 'resource-pack-prompt': '{malformed' },
    { 'pause-when-empty-seconds': -1 },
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
      hardcore: true,
      'pause-when-empty-seconds': 60,
      'resource-pack': 'https://example.invalid/packs/world.zip',
      'resource-pack-prompt': '{"text":"Welcome"}',
      'resource-pack-sha1': 'a'.repeat(40),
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
    { path: 'plugins/Geyser-Spigot/config.yml', content: 'auth-type: offline' },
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

test('shared server grants allow only their capabilities and revocation takes effect', async () => {
  const id = await server();
  const grant = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/access',
    headers: headers(),
    payload: { email: 'bob@example.invalid', permissions: ['start'] },
  });
  assert.equal(grant.statusCode, 200, grant.body);
  const list = await app.inject({ method: 'GET', url: '/v1/servers', headers: headers(rawB) });
  assert.equal(list.json().servers[0].isOwner, false);
  assert.deepEqual(list.json().servers[0].permissions, ['view', 'start']);
  for (const path of ['/files', '/events', '/backups', '/access', '/logs'])
    assert.equal(
      (await app.inject({ method: 'GET', url: '/v1/servers/' + id + path, headers: headers(rawB) }))
        .statusCode,
      403,
      path,
    );
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/v1/servers/' + id + '/stop',
        headers: headers(rawB),
        payload: {},
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/v1/servers/' + id + '/start',
        headers: headers(rawB),
        payload: {},
      })
    ).statusCode,
    202,
  );
  assert.equal(
    (
      await app.inject({
        method: 'DELETE',
        url: '/v1/servers/' + id + '/access/' + b,
        headers: headers(),
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ method: 'GET', url: '/v1/servers/' + id, headers: headers(rawB) }))
      .statusCode,
    404,
  );
});
test('members cannot escalate access or claim reserved service names', async () => {
  const id = await server();
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/v1/servers/' + id + '/access',
        headers: headers(),
        payload: { email: 'bob@example.invalid', permissions: ['access'] },
      })
    ).statusCode,
    400,
  );
  for (const hostname of ['phirmy.com', 'app.phirmy.com', 'mc.phirmy.com'])
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/servers/' + id + '/domains',
          headers: headers(),
          payload: { hostname },
        })
      ).statusCode,
      400,
    );
  const setup = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/domains',
    headers: headers(),
    payload: { hostname: 'play.example.org' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  const [domain] = await rows(
    'SELECT verified_at,verification_token FROM server_domains WHERE server_id=?',
    [id],
  );
  assert.equal(domain.verified_at, null);
  assert.equal(typeof domain.verification_token, 'string');
});

test('new file/world/player routes enforce membership and reject unsafe writes before queueing', async () => {
  const id = await server();
  for (const path of [
    '/files/tree',
    '/files/document?path=bukkit.yml',
    '/worlds',
    '/players',
    '/logs',
    '/domains',
    '/access',
  ])
    assert.equal(
      (await app.inject({ method: 'GET', url: '/v1/servers/' + id + path, headers: headers(rawB) }))
        .statusCode,
      404,
      path,
    );
  for (const path of [
    '../etc/shadow',
    'server.properties',
    '.phirmy/launch.sh',
    'plugins/plugin.jar',
    'config/../startup.sh',
    'user_jvm_args.txt',
    'plugins/floodgate/config.yml',
    'libraries/launcher.yaml',
  ])
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/servers/' + id + '/files/operate',
          headers: headers(),
          payload: { action: 'file.write', path, content: 'test' },
        })
      ).statusCode,
      400,
      path,
    );
  assert.equal((await rows('SELECT id FROM operations')).length, 0);
  const op = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/files/operate',
    headers: headers(),
    payload: {
      action: 'file.write',
      path: 'custom/example.json',
      content: 'unfinished JSON is allowed',
      expected: 'a'.repeat(64),
    },
  });
  assert.equal(op.statusCode, 202, op.body);
  const [operation] = await rows('SELECT kind,status FROM operations');
  assert.equal(operation.kind, 'manage');
  assert.equal(operation.status, 'pending');
  assert.equal((await rows('SELECT server_id FROM queue_entries')).length, 1);
});
test('world actions preserve ownership, offline admission and idempotency', async () => {
  const id = await server();
  const url = '/v1/servers/' + id + '/worlds/action';
  const payload = { action: 'reset', path: 'world_nether', confirmName: 'Test world' };
  assert.equal(
    (await app.inject({ method: 'POST', url, headers: headers(rawB), payload })).statusCode,
    404,
  );
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url,
        headers: headers(),
        payload: { ...payload, confirmName: 'wrong' },
      })
    ).statusCode,
    400,
  );
  await exec("UPDATE servers SET state='running',reservation=TRUE WHERE id=?", [id]);
  assert.equal(
    (await app.inject({ method: 'POST', url, headers: headers(), payload })).statusCode,
    409,
  );
  await exec("UPDATE servers SET state='offline',reservation=FALSE WHERE id=?", [id]);
  const repeated = headers();
  const first = await app.inject({ method: 'POST', url, headers: repeated, payload });
  assert.equal(first.statusCode, 202, first.body);
  const again = await app.inject({ method: 'POST', url, headers: repeated, payload });
  assert.equal(again.json().operationId, first.json().operationId);
  const [op] = await rows('SELECT payload FROM operations WHERE id=?', [first.json().operationId]);
  assert.equal(
    (typeof op.payload === 'string' ? JSON.parse(op.payload) : op.payload).action,
    'world.reset',
  );
  assert.equal(
    (await rows('SELECT operation_id FROM queue_entries WHERE server_id=?', [id])).length,
    1,
  );
});
test('world options keep long seeds as strings and queue typed gamerules', async () => {
  const id = await server();
  const url = '/v1/servers/' + id + '/worlds/options';
  const payload = {
    path: 'world',
    revision: 'a'.repeat(64),
    seed: '-3252910481865571338',
    rules: { 'minecraft:keep_inventory': 'true' },
  };
  for (const seed of ['9223372036854775808', 'seed\nserver-port=1234'])
    assert.equal(
      (await app.inject({ method: 'POST', url, headers: headers(), payload: { ...payload, seed } }))
        .statusCode,
      400,
    );
  const response = await app.inject({ method: 'POST', url, headers: headers(), payload });
  assert.equal(response.statusCode, 202, response.body);
  const [op] = await rows('SELECT payload FROM operations WHERE id=?', [
    response.json().operationId,
  ]);
  assert.equal(
    (typeof op.payload === 'string' ? JSON.parse(op.payload) : op.payload).data.seed,
    payload.seed,
  );
});
test('world uploads and export downloads cannot be claimed by another account', async () => {
  const id = await server();
  const uploadId = randomUUID();
  await exec(
    "INSERT INTO server_uploads(id,server_id,user_id,kind,filename,state,sha256,expires_at) VALUES (?,?,?,'world','world.zip','ready',?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY))",
    [uploadId, id, b, 'a'.repeat(64)],
  );
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/worlds/import',
    headers: headers(),
    payload: { uploadId, confirmName: 'Test world' },
  });
  assert.equal(response.statusCode, 404);
  const unknownExport = await app.inject({
    method: 'GET',
    url: '/v1/servers/' + id + '/worlds/exports/' + randomUUID(),
    headers: headers(rawB),
  });
  assert.equal(unknownExport.statusCode, 404);
  const upload = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/worlds/upload',
    headers: { ...headers(rawB), 'content-type': 'application/zip' },
    payload: Buffer.alloc(32),
  });
  assert.equal(upload.statusCode, 404);
});
test('a completed world import can be replayed but its upload cannot be reused', async () => {
  const id = await server();
  const uploadId = randomUUID();
  await exec(
    "INSERT INTO server_uploads(id,server_id,user_id,kind,filename,state,sha256,expires_at) VALUES (?,?,?,'world','world.zip','ready',?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY))",
    [uploadId, id, a, 'a'.repeat(64)],
  );
  const request = {
    method: 'POST' as const,
    url: '/v1/servers/' + id + '/worlds/import',
    headers: headers(),
    payload: { uploadId, confirmName: 'Test world' },
  };
  const first = await app.inject(request);
  assert.equal(first.statusCode, 202, first.body);
  await exec("UPDATE server_uploads SET state='used' WHERE id=?", [uploadId]);
  const replay = await app.inject(request);
  assert.equal(replay.statusCode, 202, replay.body);
  assert.equal(replay.json().operationId, first.json().operationId);
  assert.equal((await app.inject({ ...request, headers: headers() })).statusCode, 404);
});
test('world imports persist the selected destination and reject changing it on replay', async () => {
  const id = await server();
  const uploadId = randomUUID();
  await exec(
    "INSERT INTO server_uploads(id,server_id,user_id,kind,filename,state,sha256,expires_at) VALUES (?,?,?,'world','world.zip','ready',?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY))",
    [uploadId, id, a, 'a'.repeat(64)],
  );
  const request = {
    method: 'POST' as const,
    url: '/v1/servers/' + id + '/worlds/import',
    headers: headers(),
  };
  const payload = { uploadId, confirmName: 'Test world' };
  const invalid = await app.inject({
    ...request,
    payload: { ...payload, target: { kind: 'dimension', id: 'mod:../other' } },
  });
  assert.equal(invalid.statusCode, 400, invalid.body);
  const target = { kind: 'dimension', id: 'minecraft:the_nether' };
  const first = await app.inject({ ...request, payload: { ...payload, target } });
  assert.equal(first.statusCode, 202, first.body);
  const [operation] = await rows('SELECT payload FROM operations WHERE id=?', [
    first.json().operationId,
  ]);
  const recorded =
    typeof operation.payload === 'string' ? JSON.parse(operation.payload) : operation.payload;
  assert.deepEqual(recorded.data.target, target);
  const changed = await app.inject({
    ...request,
    payload: { ...payload, target: { kind: 'dimension', id: 'minecraft:the_end' } },
  });
  assert.equal(changed.statusCode, 409, changed.body);
});
test('Files cannot bypass tracked add-on dependencies and catalog removal is idempotent', async () => {
  const id = await server();
  const base = '/v1/servers/' + id;
  const addon = {
    projectId: 'tracked',
    versionId: 'v1',
    path: 'plugins/old-id.jar',
    dependencies: [],
  };
  const dependent = {
    ...addon,
    projectId: 'dependent',
    path: 'plugins/dependent.jar',
    dependencies: ['tracked'],
  };
  for (const item of [addon, dependent])
    await exec(
      'INSERT INTO server_addons(server_id,project_id,version_id,metadata,enabled) VALUES (?,?,?,?,TRUE)',
      [id, item.projectId, item.versionId, JSON.stringify(item)],
    );
  const removeHeaders = headers();
  const remove = () =>
    app.inject({
      method: 'POST',
      url: base + '/addons/manage',
      headers: removeHeaders,
      payload: { projectId: addon.projectId, action: 'remove' },
    });
  assert.match((await remove()).json().error, /requires this dependency/);
  for (const path of [addon.path, addon.path + '.disabled']) {
    const raw = await app.inject({
      method: 'POST',
      url: base + '/files/operate',
      headers: headers(),
      payload: { action: 'file.delete', path },
    });
    assert.equal(raw.statusCode, 409, raw.body);
  }
  await exec('DELETE FROM server_addons WHERE server_id=? AND project_id=?', [
    id,
    dependent.projectId,
  ]);
  const queued = await remove();
  assert.equal(queued.statusCode, 202, queued.body);
  await exec('DELETE FROM server_addons WHERE server_id=? AND project_id=?', [id, addon.projectId]);
  assert.deepEqual((await remove()).json(), queued.json());
  assert.equal((await rows('SELECT id FROM operations')).length, 1);
});
test('asset uploads require file access and a valid destination before entering the queue', async () => {
  const id = await server();
  const url = '/v1/servers/' + id + '/files/operate';
  const payload = { action: 'file.upload', path: 'config/icon.png', base64: 'iVBORw0KGgo=' };
  assert.equal(
    (await app.inject({ method: 'POST', url, headers: headers(rawB), payload })).statusCode,
    404,
  );
  for (const invalid of [
    { path: 'mods/example.jar' },
    { path: 'plugins/Geyser-Spigot/icon.png' },
    { path: 'config/../image.png' },
    { path: 'config/archive.zip' },
    { base64: 'invalid$' },
  ]) {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: headers(),
      payload: { ...payload, ...invalid },
    });
    assert.equal(response.statusCode, 400, response.body);
  }
  const response = await app.inject({ method: 'POST', url, headers: headers(), payload });
  assert.equal(response.statusCode, 202, response.body);
  const [operation] = await rows('SELECT id,kind,status FROM operations');
  assert.equal(operation.id, response.json().operationId);
  assert.equal(operation.kind, 'manage');
  assert.equal(operation.status, 'pending');
  assert.equal((await rows('SELECT server_id FROM queue_entries')).length, 1);
});
test('restart requests stop first and cannot bypass fresh start admission', async () => {
  const id = await server();
  await exec("UPDATE servers SET state='running',desired='running',reservation=TRUE WHERE id=?", [
    id,
  ]);
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/restart',
    headers: headers(),
    payload: {},
  });
  assert.equal(response.statusCode, 202, response.body);
  const [op] = await rows('SELECT kind,status FROM operations');
  assert.equal(op.kind, 'restart');
  assert.equal(op.status, 'pending');
  assert.equal(
    (await rows('SELECT server_id FROM queue_entries')).length,
    0,
    'Restart must wait for confirmed shutdown before queueing its start',
  );
  const stop = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/stop',
    headers: headers(),
    payload: {},
  });
  assert.equal(stop.statusCode, 202);
  assert.equal(
    (
      await rows(
        "SELECT id FROM operations WHERE kind='restart' AND status IN ('pending','dispatched')",
      )
    ).length,
    0,
  );
});

test('server addresses enforce scoped access, uniqueness and retired name protection', async () => {
  const id = await server();
  let response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/address',
    headers: headers(rawB),
    payload: { slug: 'bob-world' },
  });
  assert.equal(response.statusCode, 404);
  response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/address',
    headers: headers(),
    payload: { slug: 'Alice-World' },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().address.hostname, 'alice-world.mc.phirmy.com');
  const bId = await server(b, 25566);
  response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + bId + '/address',
    headers: headers(rawB),
    payload: { slug: 'alice-world' },
  });
  assert.equal(response.statusCode, 409);
  response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/address',
    headers: headers(),
    payload: { slug: 'new-world' },
  });
  assert.equal(response.statusCode, 200);
  response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + bId + '/address',
    headers: headers(rawB),
    payload: { slug: 'alice-world' },
  });
  assert.equal(response.statusCode, 409);
  for (const slug of ['api', 'panel', '../x']) {
    response = await app.inject({
      method: 'POST',
      url: '/v1/servers/' + id + '/address',
      headers: headers(),
      payload: { slug },
    });
    assert.equal(response.statusCode, 400);
  }
});

test('recently deleted or unresolved DNS allocations cannot be assigned to another owner', async () => {
  const id = await server();
  await exec("UPDATE servers SET deleted_at=UTC_TIMESTAMP(3),state='deleted' WHERE id=?", [id]);
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers',
    headers: headers(rawB),
    payload: { name: 'New world', addressSlug: 'bob-world', acceptEula: true },
  });
  assert.equal(response.statusCode, 202);
  const [old] = await rows('SELECT java_port FROM servers WHERE id=?', [id]),
    [next] = await rows('SELECT java_port FROM servers WHERE id=?', [response.json().id]);
  assert.notEqual(next.java_port, old.java_port);
});

test('online player changes respect coordinated backup and maintenance gates', async () => {
  const id = await server();
  await exec("UPDATE servers SET state='running' WHERE id=?", [id]);
  await exec('UPDATE nodes SET backup_active=TRUE WHERE id=1');
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/players',
    headers: headers(),
    payload: { list: 'banned-ips', action: 'add', name: '203.0.113.12' },
  });
  assert.equal(response.statusCode, 503);
  assert.equal((await rows('SELECT id FROM operations')).length, 0);
});

test('creation reserves the chosen address without silently changing a taken name', async () => {
  const one = await app.inject({
    method: 'POST',
    url: '/v1/servers',
    headers: headers(),
    payload: { name: 'Friendly World', addressSlug: 'Alice-World', acceptEula: true },
  });
  assert.equal(one.statusCode, 202);
  const first = (
    await app.inject({ method: 'GET', url: '/v1/servers/' + one.json().id, headers: headers() })
  ).json();
  assert.equal(first.address.hostname, 'alice-world.mc.phirmy.com');
  assert.equal(first.javaAddress, null);
  assert.equal(first.bedrockHost, null);
  const two = await app.inject({
    method: 'POST',
    url: '/v1/servers',
    headers: headers(rawB),
    payload: { name: 'Friendly World', addressSlug: 'alice-world', acceptEula: true },
  });
  assert.equal(two.statusCode, 409);
  assert.match(two.json().error, /already taken/);
  assert.equal((await rows('SELECT id FROM servers')).length, 1);
  assert.equal((await rows('SELECT id FROM operations')).length, 1);
  assert.equal((await rows('SELECT * FROM queue_entries')).length, 1);
});

test('creation rejects omitted, invalid and reserved addresses before changing SQL', async () => {
  for (const addressSlug of [
    undefined,
    '',
    'mc.phirmy.com',
    'a',
    'support',
    '../root',
    '-name',
    'name-',
    'a'.repeat(33),
  ]) {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/servers',
      headers: headers(),
      payload: {
        name: 'My world',
        acceptEula: true,
        ...(addressSlug === undefined ? {} : { addressSlug }),
      },
    });
    assert.equal(response.statusCode, 400);
  }
  for (const table of ['servers', 'server_addresses', 'operations', 'queue_entries'])
    assert.equal((await rows('SELECT * FROM ' + table)).length, 0);
});

test('concurrent owners cannot reserve the same creation address', async () => {
  const results = await Promise.all(
    [rawA, rawB].map((raw) =>
      app.inject({
        method: 'POST',
        url: '/v1/servers',
        headers: headers(raw),
        payload: { name: 'My world', addressSlug: 'our-world', acceptEula: true },
      }),
    ),
  );
  assert.deepEqual(results.map((response) => response.statusCode).sort(), [202, 409]);
  assert.equal((await rows('SELECT id FROM servers')).length, 1);
  assert.equal((await rows('SELECT slug FROM server_addresses')).length, 1);
  assert.equal((await rows('SELECT id FROM operations')).length, 1);
});

test('address availability requires an invitation, validates labels and protects retired names', async () => {
  const url = '/v1/addresses/availability?slug=alice-world';
  assert.equal((await app.inject({ method: 'GET', url })).statusCode, 401);
  await exec('UPDATE users SET invited_at=NULL WHERE id=?', [b]);
  assert.equal((await app.inject({ method: 'GET', url, headers: headers(rawB) })).statusCode, 403);
  const free = await app.inject({ method: 'GET', url, headers: headers() });
  assert.equal(free.statusCode, 200);
  assert.deepEqual(free.json(), {
    slug: 'alice-world',
    hostname: 'alice-world.mc.phirmy.com',
    available: true,
  });
  const id = await server(b);
  await exec(
    "INSERT INTO server_addresses(slug,server_id,desired,state) VALUES (?,?,'absent','removed')",
    ['alice-world', id],
  );
  const taken = await app.inject({ method: 'GET', url, headers: headers() });
  assert.equal(taken.json().available, false);
  const creation = await app.inject({
    method: 'POST',
    url: '/v1/servers',
    headers: headers(),
    payload: { name: 'My World', addressSlug: 'alice-world', acceptEula: true },
  });
  assert.equal(creation.statusCode, 409);
  assert.equal((await rows('SELECT id FROM servers WHERE owner_id=?', [a])).length, 0);
  for (const slug of ['admin', 'mc.phirmy.com', 'x'])
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/addresses/availability?slug=' + slug,
          headers: headers(),
        })
      ).statusCode,
      400,
    );
});

test('connection details use only a ready tenant address, including when none is assigned', async () => {
  const id = await server();
  const get = async () =>
    (await app.inject({ method: 'GET', url: '/v1/servers/' + id, headers: headers() })).json();
  assert.equal((await get()).javaAddress, null);
  assert.equal((await get()).bedrockHost, null);
  await exec("INSERT INTO server_addresses(slug,server_id,state) VALUES (?,?,'pending')", [
    'alice-world',
    id,
  ]);
  assert.equal((await get()).javaAddress, null);
  assert.equal((await get()).bedrockHost, null);
  await exec("UPDATE server_addresses SET state='ready' WHERE server_id=?", [id]);
  const ready = await get();
  assert.equal(ready.javaAddress, 'alice-world.mc.phirmy.com');
  assert.equal(ready.bedrockHost, ready.javaAddress);
});

test('player-list removal accepts Minecraft Floodgate UUIDs and rejects malformed identifiers', async () => {
  const id = await server();
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/players',
    headers: headers(),
    payload: {
      list: 'operators',
      action: 'remove',
      name: '.BedrockPlayer',
      uuid: '00000000-0000-0000-0009-01fdb541d871',
    },
  });
  assert.equal(response.statusCode, 202, response.body);
  const [op] = await rows('SELECT payload FROM operations WHERE id=?', [
    response.json().operationId,
  ]);
  const payload = typeof op.payload === 'string' ? JSON.parse(op.payload) : op.payload;
  assert.equal(payload.data.uuid, '00000000-0000-0000-0009-01fdb541d871');
  const invalid = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/players',
    headers: headers(),
    payload: {
      list: 'operators',
      action: 'remove',
      name: '.BedrockPlayer',
      uuid: '../not-a-profile',
    },
  });
  assert.equal(invalid.statusCode, 400);
});
