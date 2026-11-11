/** Operator-only end-to-end probe. Uses phirmy_test and deletes its disposable world. */
import { readFile, writeFile, chmod, chown, open, mkdir } from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify, parseEnv } from 'node:util';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { GAME_MEMORY_MIB } from '../server/limits.ts';
const run = promisify(execFile);
if (process.getuid?.() !== 0) throw new Error('Runtime probe must run as root on the VPS');
const bootstrap = JSON.parse(await readFile('/etc/phirmy/bootstrap.json', 'utf8'));
process.env.DB_NAME = 'phirmy_test';
process.env.DB_USER = 'phirmy_test';
process.env.DB_PASSWORD = bootstrap.API_DB_PASSWORD;
process.env.MAIL_DISABLED = 'true';
const { db, rows, exec } = await import('../server/db.ts');
const { makeApp, hash } = await import('../server/app.ts');
const { config } = await import('../server/config.ts');
const { panel } = await import('../server/panel.ts');
const { playerCount } = await import('../server/minecraft.ts');
if (config.db.database !== 'phirmy_test') throw new Error('Probe database guard failed');
const existing = await rows(
  'SELECT * FROM servers WHERE engine_id IS NOT NULL AND deleted_at IS NULL',
);
for (const old of existing) {
  if (await panel('/servers/' + old.engine_id))
    throw new Error('An earlier runtime probe needs engine cleanup');
  await exec('UPDATE servers SET deleted_at=UTC_TIMESTAMP(3),reservation=FALSE WHERE id=?', [
    old.id,
  ]);
}
for (const table of [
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
const user = randomUUID(),
  raw = randomBytes(32).toString('hex'),
  csrf = randomBytes(32).toString('hex');
await exec(
  'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
  [user, 'runtime-probe-' + user, 'runtime-probe@example.invalid', 'Runtime probe'],
);
await exec(
  'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 HOUR))',
  [hash(raw), user, csrf],
);
await exec('UPDATE nodes SET maintenance=FALSE,max_slots=1 WHERE id=1');
const app = makeApp({ testing: true });
await app.ready();
const headers = () => ({
  cookie: config.cookie + '=' + raw,
  origin: config.dashboard,
  'x-csrf-token': csrf,
  'idempotency-key': randomUUID(),
});
const workerEnv = {
  ...parseEnv(await readFile('/etc/phirmy/worker.env', 'utf8')),
  DB_NAME: 'phirmy_test',
  DB_USER: 'phirmy_test',
  DB_PASSWORD: bootstrap.API_DB_PASSWORD,
  MAIL_DISABLED: 'true',
};
await writeFile(
  '/etc/phirmy/test-worker.env',
  Object.entries(workerEnv)
    .map(([k, v]) => k + '=' + JSON.stringify(v))
    .join('\n') + '\n',
  { mode: 0o640 },
);
const { stdout: gid } = await run('id', ['-g', 'phirmy-worker']);
await chown('/etc/phirmy/test-worker.env', 0, Number(gid.trim()));
await run('systemctl', ['stop', 'phirmy-worker']);
const log = await open('/var/lib/phirmy/runtime-probe.log', 'a', 0o600);
const worker = spawn(
  '/usr/sbin/runuser',
  [
    '-u',
    'phirmy-worker',
    '--',
    '/usr/local/bin/node',
    '--env-file=/etc/phirmy/test-worker.env',
    '--import',
    'tsx',
    'server/worker.ts',
  ],
  {
    cwd: '/opt/phirmy',
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' },
    stdio: ['ignore', log.fd, log.fd],
  },
);
let workerError: Error | undefined;
worker.on('error', (error) => {
  workerError = error;
});
let id: string | undefined;
const evidence: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  database: 'phirmy_test',
  realPlayerJoinTest: false,
};
async function waitState(expected: string, seconds = 240) {
  if (workerError) throw workerError;
  if (!id) throw new Error('Probe server was not created');
  for (let i = 0; i < seconds / 2; i++) {
    const [s] = await rows('SELECT * FROM servers WHERE id=?', [id]);
    if (s?.state === expected) return s;
    if (s?.last_error) {
      const operations = await rows('SELECT kind,status,error FROM operations WHERE server_id=?', [
        id,
      ]);
      throw new Error('Probe needs review: ' + JSON.stringify(operations));
    }
    if (i % 15 === 0) console.log('Waiting for', expected, '— observed', s?.state || 'not created');
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error('Probe timed out waiting for ' + expected);
}
async function action(kind: string, body: unknown = {}) {
  if (workerError) throw workerError;
  if (!id) throw new Error('Probe server was not created');
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers/' + id + '/' + kind,
    headers: headers(),
    payload: body as any,
  });
  if (response.statusCode !== 202) throw new Error(kind + ' rejected: ' + response.body);
  return response.json();
}
try {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/servers',
    headers: headers(),
    payload: {
      name: 'Phirmy Runtime Probe',
      addressSlug: 'probe-' + user.slice(0, 8),
      acceptEula: true,
    },
  });
  if (response.statusCode !== 202) throw new Error('Provisioning rejected: ' + response.body);
  id = response.json().id;
  evidence.serverId = id;
  console.log('Provisioning disposable crossplay world.');
  let server = await waitState('offline');
  evidence.provisioning = true;
  await action('start');
  server = await waitState('running', 360);
  evidence.startup = true;
  evidence.engineUuid = server.engine_uuid;
  const [limits] = JSON.parse((await run('docker', ['inspect', server.engine_uuid])).stdout);
  if (limits.HostConfig.Memory !== GAME_MEMORY_MIB * 1024 * 1024)
    throw new Error('Actual cgroup memory limit differs from policy');
  if (limits.HostConfig.PidsLimit !== 256) throw new Error('Actual PID limit differs from policy');
  evidence.cgroup = {
    memoryBytes: limits.HostConfig.Memory,
    cpuQuota: limits.HostConfig.CpuQuota,
    cpuPeriod: limits.HostConfig.CpuPeriod,
    pids: limits.HostConfig.PidsLimit,
  };
  const players = await playerCount(server.java_port);
  if (players === null) {
    console.log('Java status probe needs inspection; keeping the disposable world for 90 seconds.');
    await writeFile(
      '/var/lib/phirmy/runtime-probe-diagnostic.json',
      JSON.stringify({
        serverId: id,
        engineUuid: server.engine_uuid,
        javaPort: server.java_port,
        bedrockPort: server.bedrock_port,
      }),
    );
    const output = await run('docker', ['logs', '--tail', '100', server.engine_uuid]).catch(() => ({
      stdout: '',
      stderr: '',
    }));
    await writeFile(
      '/var/lib/phirmy/runtime-probe-console.log',
      output.stdout + '\n' + output.stderr,
      { mode: 0o600 },
    );
    await new Promise((resolve) => setTimeout(resolve, 90000));
    throw new Error('Java status ping did not return a player count');
  }
  evidence.javaStatusPing = { players };
  const signal = await fetch('http://10.0.0.7:' + server.bedrock_port + '/', {
    signal: AbortSignal.timeout(5000),
  });
  evidence.bedrockSignalingHttpStatus = signal.status;
  await run('docker', [
    'exec',
    server.engine_uuid,
    'bash',
    '-lc',
    'command -v bash >/dev/null; command -v timeout >/dev/null',
  ]);
  for (const [name, host, port] of [
    ['metadata', '169.254.169.254', '80'],
    ['host-database', '10.0.0.7', '3306'],
    ['host-worker', '172.30.0.1', '3101'],
  ]) {
    const result = await run('docker', [
      'exec',
      server.engine_uuid,
      'bash',
      '-lc',
      `timeout 3 bash -c 'exec 3<>/dev/tcp/${host}/${port}'`,
    ]).then(
      () => true,
      () => false,
    );
    if (result) throw new Error('Game container reached forbidden destination: ' + name);
    evidence['blocked-' + name] = true;
  }
  console.log(
    'World running; Java ping, Bedrock TCP signaling, cgroup and private-network checks passed.',
  );
  // Leave a brief externally observable window for the operator-side public-port probe.
  await writeFile(
    '/var/lib/phirmy/runtime-probe-running.json',
    JSON.stringify({ serverId: id, javaPort: server.java_port, bedrockPort: server.bedrock_port }),
  );
  await action('stop');
  server = await waitState('offline');
  evidence.gracefulStop = true;
  const testFile = '/srv/phirmy-worlds/' + server.engine_uuid + '/.quota-probe';
  const quota = await run('/usr/sbin/runuser', [
    '-u',
    'pterodactyl',
    '--',
    'fallocate',
    '-l',
    '3G',
    testFile,
  ]).then(
    () => true,
    () => false,
  );
  await run('rm', ['-f', '--', testFile]);
  if (quota) throw new Error('Per-world disk quota did not reject a 3-GiB allocation');
  evidence.diskQuota = true;
  const volume = '/srv/phirmy-worlds/' + server.engine_uuid;
  const proof = randomUUID();
  await writeFile(volume + '/recovery-proof.txt', proof);
  const backupRequest = await action('backup');
  async function waitOperation(operationId: string, seconds = 240) {
    for (let i = 0; i < seconds / 2; i++) {
      const [op] = await rows('SELECT * FROM operations WHERE id=?', [operationId]);
      if (op?.status === 'done') return;
      if (op?.status === 'failed') throw new Error('Probe operation failed: ' + op.kind);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw new Error('Probe operation timed out');
  }
  await waitOperation(backupRequest.operationId);
  const [saved] = await rows("SELECT * FROM backups WHERE server_id=? AND status='ready'", [
    server.id,
  ]);
  if (!saved) throw new Error('Manual backup was not marked ready');
  const download = await app.inject({
    method: 'GET',
    url: '/v1/servers/' + id + '/backups/' + saved.id + '/download',
    headers: headers(),
  });
  if (download.statusCode !== 200)
    throw new Error('Backup download failed: ' + download.statusCode);
  await writeFile('/var/lib/phirmy/manual-recovery-probe.tar.gz', download.rawPayload, {
    mode: 0o600,
  });
  const listing = (await run('tar', ['-tzf', '/var/lib/phirmy/manual-recovery-probe.tar.gz']))
    .stdout;
  if (!listing.includes('level.dat') || listing.includes('.pem'))
    throw new Error('Manual world export content check failed');
  await writeFile(volume + '/recovery-proof.txt', 'changed');
  const restore = await action('restore', { backupId: saved.id, confirmName: server.name });
  await waitOperation(restore.operationId);
  if ((await readFile(volume + '/recovery-proof.txt', 'utf8')) !== proof)
    throw new Error('Manual restore did not recover original bytes');
  evidence.manualBackupDownloadRestore = true;
  console.log(
    'Manual backup, authorized export, and world restore passed. Testing Azure recovery.',
  );
  const recovery = '/var/lib/phirmy/cloud-recovery-' + id;
  await mkdir(recovery, { mode: 0o700 });
  const dump = await run('mariadb-dump', ['--single-transaction', 'phirmy'], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const dumpPath = recovery + '/platform.sql';
  await writeFile(dumpPath, dump.stdout, { mode: 0o600 });
  if (/^\s*(USE|CREATE DATABASE)\b/im.test(dump.stdout))
    throw new Error('Probe dump unexpectedly selects a database');
  const env = {
    ...process.env,
    ...parseEnv(await readFile('/etc/phirmy/backup.env', 'utf8')),
    GOMAXPROCS: '1',
    GOMEMLIMIT: '256MiB',
  };
  const snapshot = await run(
    '/usr/local/bin/restic',
    ['backup', '--json', '--tag', 'phirmy-runtime-probe', volume, dumpPath],
    { env, maxBuffer: 8 * 1024 * 1024 },
  );
  const summary = snapshot.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((line) => line.message_type === 'summary');
  if (!summary?.snapshot_id) throw new Error('Azure backup returned no snapshot');
  const target = recovery + '/restored';
  await run('/usr/local/bin/restic', ['restore', summary.snapshot_id, '--target', target], {
    env,
    maxBuffer: 1024 * 1024,
  });
  const original = await readFile(volume + '/world/level.dat'),
    recovered = await readFile(target + volume + '/world/level.dat');
  if (
    createHash('sha256').update(original).digest('hex') !==
    createHash('sha256').update(recovered).digest('hex')
  )
    throw new Error('Azure restored level.dat checksum differs');
  if ((await readFile(target + volume + '/recovery-proof.txt', 'utf8')) !== proof)
    throw new Error('Azure recovery proof differs');
  await run('mariadb', ['-e', 'CREATE DATABASE IF NOT EXISTS phirmy_recovery_check']);
  const sqlDump = await readFile(target + dumpPath);
  const importer = spawn('mariadb', ['phirmy_recovery_check'], {
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  importer.stdin.end(sqlDump);
  const result = await new Promise<number | null>((resolve, reject) => {
    importer.on('error', reject);
    importer.on('close', resolve);
  });
  if (result !== 0) throw new Error('Azure-restored platform database did not import');
  const count = await run('mariadb', [
    '--batch',
    '--skip-column-names',
    '-e',
    'SELECT (SELECT COUNT(*) FROM phirmy.users)=(SELECT COUNT(*) FROM phirmy_recovery_check.users);',
  ]);
  if (count.stdout.trim() !== '1') throw new Error('Restored platform user count differs');
  evidence.azureWorldAndDatabaseRestore = {
    snapshot: summary.snapshot_id,
    worldChecksum: true,
    databaseImport: true,
  };

  await action('delete', { confirmName: server.name });
  await waitState('deleted');
  evidence.deletion = true;
  evidence.finishedAt = new Date().toISOString();
  evidence.passed = true;
  await writeFile('/var/lib/phirmy/runtime-smoke.json', JSON.stringify(evidence, null, 2));
  console.log('Runtime smoke passed:', JSON.stringify(evidence));
} finally {
  worker.kill('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 3000));
  if (worker.exitCode === null) worker.kill('SIGKILL');
  if (id) {
    const [s] = await rows('SELECT * FROM servers WHERE id=?', [id]);
    if (s?.engine_id && s.state !== 'deleted') {
      try {
        await panel('/servers/' + s.engine_identifier + '/power', 'POST', { signal: 'kill' }, true);
      } catch {}
      try {
        await panel('/servers/' + s.engine_id, 'DELETE');
      } catch {}
    }
  }
  await app.close();
  await db.end();
  await log.close();
  await run('systemctl', ['start', 'phirmy-worker']);
}
process.exit(0);
