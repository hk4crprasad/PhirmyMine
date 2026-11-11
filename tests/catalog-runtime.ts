/** Explicit operator probe: creates only its own disposable account/world on the live worker. */
import { randomUUID, randomBytes } from 'node:crypto';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify, parseEnv } from 'node:util';
import { db, rows, exec } from '../server/db.ts';
import { makeApp, hash } from '../server/app.ts';
import { config } from '../server/config.ts';
import { builds, versions } from '../server/catalog/software.ts';
import { GAME_MEMORY_MIB, JAVA_HEAP_MIB } from '../server/limits.ts';
const run = promisify(execFile);
if (
  process.getuid?.() !== 0 ||
  process.env.PHIRMY_RUN_DISPOSABLE_PROBE !== 'true' ||
  config.db.database !== 'phirmy'
)
  throw new Error('Explicit root probe on phirmy is required');
const other = await rows(
  "SELECT id FROM servers WHERE deleted_at IS NULL AND state IN ('running','starting','stopping')",
);
if (other.length)
  throw new Error('A tenant is using the node; run the probe when the slot is free');
const owner = randomUUID(),
  raw = randomBytes(32).toString('hex'),
  csrf = randomBytes(32).toString('hex'),
  name = 'Phirmy Catalog Probe';
const app = makeApp({ testing: true });
await app.ready();
let id: string | undefined;
let failure: unknown;
const evidence: any = { startedAt: new Date().toISOString(), realPlayerJoin: false, profiles: [] };
const requestedProfiles = (
  process.env.PHIRMY_PROBE_PROFILES || 'vanilla,paper,purpur,fabric,forge,neoforge,bedrock,modpack'
).split(',');
if (
  requestedProfiles.some(
    (v) =>
      !['vanilla', 'paper', 'purpur', 'fabric', 'forge', 'neoforge', 'bedrock', 'modpack'].includes(
        v,
      ),
  )
)
  throw new Error('Unknown probe profile');
evidence.requestedProfiles = requestedProfiles;
const headers = () => ({
  cookie: config.cookie + '=' + raw,
  origin: config.dashboard,
  'x-csrf-token': csrf,
  'idempotency-key': randomUUID(),
});
async function request(path: string, body?: any, method = body ? 'POST' : 'GET') {
  const response = await app.inject({
    method: method as any,
    url: path,
    headers: headers(),
    payload: body,
  });
  if (response.statusCode >= 400)
    throw new Error(path + ' rejected ' + response.statusCode + ': ' + response.body);
  return response.json();
}
const sleep = () => new Promise((resolve) => setTimeout(resolve, 2000));
async function operation(kind: string, body: any = {}) {
  return (await request('/v1/servers/' + id + '/' + kind, body)).operationId as string;
}
async function waitOperation(operationId: string, seconds = 900) {
  let last = '';
  for (let n = 0; n < seconds / 2; n++) {
    const [op] = await rows('SELECT status,progress,error FROM operations WHERE id=?', [
      operationId,
    ]);
    if (op?.status === 'done') return;
    if (op?.status === 'failed') throw new Error('Probe operation failed: ' + op.error);
    const message = op?.progress || op?.status;
    if (message !== last) {
      console.log('Progress:', message);
      last = message;
    }
    await sleep();
  }
  throw new Error('Probe operation deadline exceeded');
}
async function current() {
  return (await rows('SELECT * FROM servers WHERE id=? AND owner_id=?', [id!, owner]))[0];
}
async function stop() {
  const s = await current();
  if (['running', 'starting', 'queued', 'stopping'].includes(s.state))
    await waitOperation(await operation('stop'));
}
try {
  await exec(
    'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
    [
      owner,
      'phirmy-runtime-probe-' + owner,
      'catalog-' + owner + '@example.invalid',
      'Disposable catalog probe',
    ],
  );
  await exec(
    'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 2 HOUR))',
    [hash(raw), owner, csrf],
  );
  id = (
    await request('/v1/servers', {
      name,
      addressSlug: 'probe-' + owner.slice(0, 8),
      acceptEula: true,
    })
  ).id;
  for (let i = 0; i < 120; i++) {
    const s = await current();
    if (s.state === 'offline') break;
    if (s.last_error) throw new Error(s.last_error);
    await sleep();
  }
  if ((await current()).state !== 'offline') throw new Error('Provisioning timed out');
  for (const [software, requestedVersion] of [
    ['vanilla', '1.21.1'],
    ['paper', '1.21.1'],
    ['purpur', '1.21.1'],
    ['fabric', '1.21.1'],
    ['forge', '1.20.1'],
    ['neoforge', '1.21.1'],
    ['bedrock', ''],
  ] as const) {
    if (!requestedProfiles.includes(software)) continue;
    const version = requestedVersion || (await versions(software))[0],
      options = await builds(software, version),
      build = options.find((v: any) => v.stable !== false && !v.id.includes('alpha'))!.id;
    console.log('Testing software:', software, version, build);
    await waitOperation(
      await operation('software', {
        software,
        version,
        build,
        worldPolicy: 'fresh',
        confirmName: name,
        acceptEula: true,
      }),
    );
    let addon: any;
    if (software === 'paper' || software === 'fabric') {
      const project = software === 'paper' ? 'luckperms' : 'lithium';
      const available = await request('/v1/servers/' + id + '/addons/' + project + '/versions');
      const selected =
        available.versions.find((v: any) => v.type === 'release') || available.versions[0];
      if (!selected) throw new Error('No compatible test project release');
      const plan = await request('/v1/servers/' + id + '/addons/plan', { versionId: selected.id });
      await waitOperation(await operation('addons/install', { planId: plan.id }));
      addon = plan.packages.find((v: any) => !v.dependencies.length) || plan.packages[0];
    }
    await waitOperation(
      await operation('start'),
      software === 'forge' || software === 'neoforge' ? 1200 : 600,
    );
    const s = await current();
    if (s.state !== 'running') throw new Error('Server never became ready');
    const [container] = JSON.parse((await run('docker', ['inspect', s.engine_uuid])).stdout);
    if (
      container.HostConfig.Memory !== GAME_MEMORY_MIB * 1024 * 1024 ||
      container.HostConfig.PidsLimit !== 256
    )
      throw new Error('Runtime limits changed');
    if (software !== 'bedrock') {
      const processes = await run('docker', ['top', s.engine_uuid, '-eo', 'pid,args']);
      if (!processes.stdout.includes(`-Xmx${JAVA_HEAP_MIB}M `))
        throw new Error('Java heap differs from policy');
    }
    const result: any = {
      software,
      version,
      build,
      ready: true,
      memoryLimitMiB: container.HostConfig.Memory / 1024 / 1024,
      javaHeapMiB: software === 'bedrock' ? null : JAVA_HEAP_MIB,
      javaImage: container.Config.Image,
      players: s.players,
    };
    if (addon) {
      const data = await request('/v1/servers/' + id + '/software');
      if (!data.installed.some((v: any) => v.projectId === addon.projectId))
        throw new Error('Installed content metadata missing');
      result.catalogInstall = addon.name;
    }
    await stop();
    if (software === 'paper' && addon) {
      const list = await request('/v1/servers/' + id + '/files'),
        target = list.files.find((v: any) => v.path.endsWith('config.yml'));
      if (!target) throw new Error('Plugin configuration was not generated');
      const file = await request(
        '/v1/servers/' + id + '/files?' + new URLSearchParams({ path: target.path }),
      );
      await waitOperation(
        await operation('files', {
          path: target.path,
          content: file.content + '\n# Phirmy recovery probe\n',
        }),
      );
      const reread = await request(
        '/v1/servers/' + id + '/files?' + new URLSearchParams({ path: target.path }),
      );
      if (!reread.content.includes('Phirmy recovery probe'))
        throw new Error('Configuration save failed');
      await waitOperation(
        await operation('addons/manage', { projectId: addon.projectId, action: 'disable' }),
      );
      await stat('/srv/phirmy-worlds/' + s.engine_uuid + '/' + addon.path + '.disabled');
      await waitOperation(
        await operation('addons/manage', { projectId: addon.projectId, action: 'enable' }),
      );
      await stat('/srv/phirmy-worlds/' + s.engine_uuid + '/' + addon.path);
      result.configurationSave = true;
      result.disableEnable = true;
    }
    evidence.profiles.push(result);
    await writeFile(
      '/var/lib/phirmy/catalog-smoke-progress.json',
      JSON.stringify(evidence, null, 2),
      { mode: 0o600 },
    );
  }
  if (requestedProfiles.includes('modpack')) {
    console.log('Testing Modrinth modpack: Adrenaline 1.21.1, pinned release 5SA4P3Eo');
    const plan = await request('/v1/servers/' + id + '/modpacks/plan', { versionId: '5SA4P3Eo' });
    await waitOperation(
      await operation('modpacks/install', { planId: plan.id, confirmName: name, acceptEula: true }),
    );
    await waitOperation(await operation('start'), 900);
    if ((await current()).state !== 'running') throw new Error('Modpack never became ready');
    const data = await request('/v1/servers/' + id + '/software');
    if (data.installed.length !== plan.pack.serverFiles || !data.runtime.pack?.clientUrl)
      throw new Error('Modpack install records or client link missing');
    await stop();
    const configOperation = await operation('files', {
      path: 'config/phirmy-recovery-probe.properties',
      content: 'probe=true\n',
    });
    await waitOperation(configOperation);
    await waitOperation(
      await operation('software/rollback', { checkpointId: configOperation, confirmName: name }),
    );
    const restoredPack = await request('/v1/servers/' + id + '/software');
    const restoredFiles = await request('/v1/servers/' + id + '/files');
    if (
      restoredPack.installed.length !== data.installed.length ||
      restoredPack.runtime.pack?.version !== plan.pack.version ||
      restoredFiles.files.some((v: any) => v.path === 'config/phirmy-recovery-probe.properties')
    )
      throw new Error('Complete pack checkpoint did not restore files and content records');
    evidence.packContentsRestored = true;
    evidence.checkpointRestore = true;
    evidence.profiles.push({
      software: 'modpack',
      name: plan.pack.name,
      version: plan.pack.version,
      serverFiles: data.installed.length,
      ready: true,
    });
    await writeFile(
      '/var/lib/phirmy/catalog-smoke-progress.json',
      JSON.stringify(evidence, null, 2),
      { mode: 0o600 },
    );
  }
  const checkpoints = (await request('/v1/servers/' + id + '/software')).checkpoints;
  const selected =
    checkpoints.find(
      (v: any) =>
        (typeof v.runtime === 'string' ? JSON.parse(v.runtime) : v.runtime).software === 'neoforge',
    ) || checkpoints[0];
  if (selected && !evidence.checkpointRestore) {
    await waitOperation(
      await operation('software/rollback', {
        checkpointId: selected.operation_id,
        confirmName: name,
      }),
    );
    const restored = (await request('/v1/servers/' + id + '/software')).runtime;
    const expected =
      typeof selected.runtime === 'string' ? JSON.parse(selected.runtime) : selected.runtime;
    if (restored.software !== expected.software || restored.version !== expected.version)
      throw new Error('Checkpoint runtime metadata was not restored');
    evidence.checkpointRestore = true;
  }
  await waitOperation(await operation('delete', { confirmName: name }));
  evidence.deleted = true;
  evidence.passed = true;
} catch (error) {
  failure = error;
  evidence.error = error instanceof Error ? error.message : 'Probe failed';
} finally {
  if (id) {
    const s = await current();
    if (s && s.state !== 'deleted' && s.engine_id) {
      for (const op of await rows(
        "SELECT id FROM operations WHERE server_id=? AND kind IN ('software','addon','config','rollback')",
        [id],
      ))
        await run('systemctl', ['stop', 'phirmy-artifact-' + op.id]).catch(() => {});
      const worker = parseEnv(await readFile('/etc/phirmy/worker.env', 'utf8'));
      const { config: engineConfig } = await import('../server/config.ts');
      engineConfig.applicationKey = worker.PTERO_APPLICATION_KEY || '';
      engineConfig.clientKey = worker.PTERO_CLIENT_KEY || '';
      const { panel, resources, power } = await import('../server/panel.ts');
      await power(s.engine_identifier, 'kill').catch(() => {});
      for (let n = 0; n < 15; n++) {
        const actual = await resources(s.engine_identifier).catch(() => null);
        if (!actual || actual.attributes.current_state === 'offline') break;
        await sleep();
      }
      await panel('/servers/' + s.engine_id, 'DELETE').catch(() => {});
    }
    await exec(
      "UPDATE servers SET deleted_at=UTC_TIMESTAMP(3),reservation=FALSE,desired='offline' WHERE id=? AND owner_id=?",
      [id, owner],
    );
    for (const table of [
      'server_addons',
      'catalog_plans',
      'software_checkpoints',
      'queue_entries',
      'notifications',
      'audit_events',
      'backups',
      'operations',
    ]) {
      if (table === 'notifications')
        await exec('DELETE FROM notifications WHERE user_id=?', [owner]);
      else if (table === 'audit_events')
        await exec('DELETE FROM audit_events WHERE actor_id=?', [owner]);
      else await exec('DELETE FROM ' + table + ' WHERE server_id=?', [id]);
    }
    await exec('DELETE FROM servers WHERE id=? AND owner_id=?', [id, owner]);
  }
  await exec('DELETE FROM sessions WHERE user_id=?', [owner]);
  await exec('DELETE FROM users WHERE id=? AND google_sub=?', [
    owner,
    'phirmy-runtime-probe-' + owner,
  ]);
  evidence.finishedAt = new Date().toISOString();
  await writeFile('/var/lib/phirmy/catalog-smoke.json', JSON.stringify(evidence, null, 2), {
    mode: 0o600,
  });
  await app.close();
  await db.end();
}
if (failure) {
  console.error(evidence.error);
  process.exit(1);
}
console.log('Catalog runtime probe passed:', JSON.stringify(evidence));
process.exit(0);
