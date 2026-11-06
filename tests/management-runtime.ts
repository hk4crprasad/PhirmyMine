/** Explicit operator probe; touches only its own disposable world and DNS labels. */
import { randomUUID, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { db, rows, exec } from '../server/db.ts';
import { makeApp, hash } from '../server/app.ts';
import { config } from '../server/config.ts';
import { resources } from '../server/panel.ts';
if (
  process.getuid?.() !== 0 ||
  process.env.PHIRMY_RUN_DISPOSABLE_PROBE !== 'true' ||
  config.db.database !== 'phirmy'
)
  throw new Error('Explicit root production probe required');
if (
  (
    await rows(
      "SELECT id FROM servers WHERE deleted_at IS NULL AND (reservation=TRUE OR state<>'offline')",
    )
  ).length
)
  throw new Error('Wait for a free node; tenant workloads are preserved');
const owner = randomUUID(),
  raw = randomBytes(32).toString('hex'),
  csrf = randomBytes(32).toString('hex'),
  name = 'Phirmy Management Probe';
const secondOwner = randomUUID(),
  secondRaw = randomBytes(32).toString('hex');
const app = makeApp({ testing: true });
await app.ready();
let id: string | undefined, failure: unknown;
let secondId: string | undefined;
const report: any = {
  startedAt: new Date().toISOString(),
  release: JSON.parse(await readFile('/etc/phirmy/release.json', 'utf8')).release,
  clientJoin: false,
};
const sleep = () => new Promise((r) => setTimeout(r, 2000));
async function request(path: string, body?: any, method = body ? 'POST' : 'GET', identity = raw) {
  const response = await app.inject({
    method: method as any,
    url: path,
    headers: {
      cookie: config.cookie + '=' + identity,
      origin: config.dashboard,
      'x-csrf-token': csrf,
      'idempotency-key': randomUUID(),
    },
    payload: body,
  });
  if (response.statusCode >= 400)
    throw new Error(path + ' ' + response.statusCode + ' ' + response.body);
  return response.json();
}
async function wait(check: () => Promise<boolean>, label: string, seconds = 600) {
  for (let i = 0; i < seconds / 2; i++) {
    if (await check()) return;
    await sleep();
  }
  throw new Error(label + ' timed out');
}
async function current() {
  return (await rows('SELECT * FROM servers WHERE id=? AND owner_id=?', [id!, owner]))[0];
}
async function operation(path: string, body: any = {}, target = id, identity = raw) {
  const op = (await request('/v1/servers/' + target + '/' + path, body, 'POST', identity))
    .operationId;
  await wait(async () => {
    const [v] = await rows('SELECT status,error,progress FROM operations WHERE id=?', [op]);
    if (v.status === 'failed') throw new Error(v.error);
    return v.status === 'done';
  }, path);
  console.log('Verified operation:', path);
  await writeFile(
    '/var/lib/phirmy/management-runtime-progress.json',
    JSON.stringify({ ...report, lastOperation: path }, null, 2),
    { mode: 0o600 },
  );
  return op;
}
try {
  await exec(
    'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
    [
      owner,
      'management-probe-' + owner,
      'management-' + owner + '@example.invalid',
      'Disposable management probe',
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
  report.serverId = id;
  await wait(async () => (await current()).state === 'offline', 'provision');
  console.log('Disposable world provisioned');
  const prefix = 'probe-' + owner.slice(0, 8);
  await request('/v1/servers/' + id + '/address', { slug: prefix });
  await wait(
    async () => {
      const [a] = await rows(
        "SELECT state FROM server_addresses WHERE server_id=? AND desired='present'",
        [id!],
      );
      return a?.state === 'ready';
    },
    'automatic DNS',
    600,
  );
  report.dnsCreate = true;
  report.hostname = prefix + '.mc.phirmy.com';
  console.log('Automatic A and SRV verified');
  await request('/v1/servers/' + id + '/address/verify', {});
  await operation('files/operate', {
    action: 'file.write',
    path: 'config/phirmy-probe.json',
    content: '{"probe":true}\n',
  });
  const doc = await request('/v1/servers/' + id + '/files/document?path=config/phirmy-probe.json');
  if (JSON.parse(doc.content).probe !== true) throw new Error('File write/read mismatch');
  report.fileReadWrite = true;
  await operation('files/operate', {
    action: 'file.rename',
    path: 'config/phirmy-probe.json',
    destination: 'config/phirmy-renamed.json',
  });
  await operation('players', { list: 'whitelist', action: 'add', name: 'Notch' });
  const lists = await request('/v1/servers/' + id + '/players');
  if (!lists.lists['whitelist.json']?.some((v: any) => v.name === 'Notch'))
    throw new Error('Whitelist was not persisted');
  report.offlinePlayers = true;
  await operation('worlds/generate', {
    confirmName: name,
    seed: '12345',
    type: 'flat',
    structures: false,
    hardcore: false,
    generator: {},
  });
  const s = await current();
  const props = await readFile(
    '/srv/phirmy-worlds/' + s.engine_uuid + '/server.properties',
    'utf8',
  );
  if (!props.includes('level-seed=12345') || !props.includes('minecraft:flat'))
    throw new Error('Generation properties missing');
  report.generation = true;
  await operation('settings', {
    motd: '§dPhirmy pause probe',
    'pause-when-empty-seconds': 10,
    'broadcast-console-to-ops': false,
  });
  const updatedProperties = await readFile(
    '/srv/phirmy-worlds/' + s.engine_uuid + '/server.properties',
    'utf8',
  );
  if (
    !updatedProperties.includes('pause-when-empty-seconds=10') ||
    !updatedProperties.includes('broadcast-console-to-ops=false')
  )
    throw new Error('Advanced settings were not applied');
  report.advancedSettings = true;
  const identity = await operation('settings', {
    'online-mode': false,
    confirmIdentityChange: true,
  });
  if (
    !(await rows('SELECT operation_id FROM software_checkpoints WHERE operation_id=?', [identity]))
      .length
  )
    throw new Error('Java identity change did not create a checkpoint');
  await operation('start');
  await wait(async () => (await current()).state === 'running', 'startup');
  report.start = true;
  const runningProperties = await readFile(
    '/srv/phirmy-worlds/' + s.engine_uuid + '/server.properties',
    'utf8',
  );
  if (
    !/^online-mode=false$/m.test(runningProperties) ||
    !/^enforce-secure-profile=false$/m.test(runningProperties)
  )
    throw new Error('Java offline identity was lost during startup');
  report.offlineJavaSettings = true;
  await operation('players', {
    list: 'whitelist',
    action: 'remove',
    name: 'Notch',
    uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5',
  });
  report.onlinePlayers = true;
  await operation('restart');
  await wait(async () => {
    const state = await current();
    return (
      state.state === 'running' &&
      !(
        await rows(
          "SELECT id FROM operations WHERE server_id=? AND status IN ('pending','dispatched')",
          [id!],
        )
      ).length
    );
  }, 'restart admission');
  report.restart = true;
  await exec(
    'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
    [
      secondOwner,
      'management-probe-' + secondOwner,
      secondOwner + '@example.invalid',
      'Second management probe',
    ],
  );
  await exec(
    'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 2 HOUR))',
    [hash(secondRaw), secondOwner, csrf],
  );
  const secondName = 'Phirmy Second Probe';
  secondId = (
    await request(
      '/v1/servers',
      {
        name: secondName,
        addressSlug: 'probe-' + secondOwner.slice(0, 8),
        acceptEula: true,
        software: { id: 'vanilla', version: '1.21.1', build: '1.21.1' },
      },
      'POST',
      secondRaw,
    )
  ).id;
  await wait(
    async () => {
      const [second] = await rows(
        'SELECT state,reservation,engine_identifier FROM servers WHERE id=?',
        [secondId!],
      );
      if (second.state !== 'offline') return false;
      const [install] = await rows(
        "SELECT status FROM operations WHERE server_id=? AND kind='software'",
        [secondId!],
      );
      if (
        !install ||
        install.status !== 'pending' ||
        second.reservation ||
        (await current()).state !== 'running'
      )
        throw new Error('Basic setup and software installation did not respect the occupied slot');
      const data = await resources(second.engine_identifier);
      return data?.attributes.current_state === 'offline';
    },
    'second account setup with occupied game slot',
    120,
  );
  const listed = await request('/v1/servers', undefined, 'GET', secondRaw);
  if (
    listed.servers.length !== 1 ||
    listed.servers[0].id !== secondId ||
    listed.servers[0].targetSoftware?.version !== '1.21.1'
  )
    throw new Error('Second account dashboard did not show its own queued software');
  await wait(
    async () => {
      const state = await current();
      const log = await readFile(
        '/srv/phirmy-worlds/' + state.engine_uuid + '/logs/latest.log',
        'utf8',
      );
      return state.state === 'running' && state.reservation && /empty[^\n]*pausing/i.test(log);
    },
    'empty Java world paused with its reservation',
    60,
  );
  report.emptyJavaPaused = true;
  console.log('Verified Java idle pause with the workload reservation held');
  report.secondAccountSetupWhileBusy = true;
  console.log('Second account provisioned with the game slot occupied');
  await operation('stop');
  await wait(async () => {
    const [install] = await rows(
      "SELECT status,error FROM operations WHERE server_id=? AND kind='software'",
      [secondId!],
    );
    if (install?.status === 'failed') throw new Error(install.error);
    return install?.status === 'done';
  }, 'selected initial software');
  const installed = await request('/v1/servers/' + secondId, undefined, 'GET', secondRaw);
  if (installed.runtime.software !== 'vanilla' || installed.runtime.version !== '1.21.1')
    throw new Error('Installed software did not match the selection');
  await operation('start', {}, secondId, secondRaw);
  await wait(
    async () =>
      (await rows('SELECT state FROM servers WHERE id=?', [secondId!]))[0].state === 'running',
    'selected Vanilla startup',
  );
  await operation('stop', {}, secondId, secondRaw);
  await operation('delete', { confirmName: secondName }, secondId, secondRaw);
  report.selectedSoftwareLifecycle = true;
  const worlds = await request('/v1/servers/' + id + '/worlds');
  if (!worlds.worlds.length) throw new Error('Generated world missing');
  report.worlds = true;
  const logs = await request('/v1/servers/' + id + '/logs');
  if (!logs.lines?.length) throw new Error('No live startup logs');
  report.logs = true;
  const changed = await operation('files/operate', {
    action: 'file.write',
    path: 'config/phirmy-rollback.json',
    content: '{"temporary":true}\n',
  });
  await operation('software/rollback', { checkpointId: changed, confirmName: name });
  const tree = await request('/v1/servers/' + id + '/files/tree?path=config');
  if (tree.entries.some((v: any) => v.name === 'phirmy-rollback.json'))
    throw new Error('Checkpoint did not restore original files');
  report.checkpointRestore = true;
  await request('/v1/servers/' + id + '/address', { slug: prefix + '-new' });
  await wait(
    async () => {
      const entries = await rows('SELECT slug,state FROM server_addresses WHERE server_id=?', [
        id!,
      ]);
      return (
        entries.find((v) => v.slug === prefix)?.state === 'removed' &&
        entries.find((v) => v.slug === prefix + '-new')?.state === 'ready'
      );
    },
    'DNS rename',
    600,
  );
  report.dnsRename = true;
  await operation('delete', { confirmName: name });
  await wait(async () => (await current()).state === 'deleted', 'delete');
  await wait(
    async () =>
      !(
        await rows(
          "SELECT slug FROM server_addresses WHERE server_id IN (?,?) AND state<>'removed'",
          [id!, secondId!],
        )
      ).length,
    'both DNS removals',
    900,
  );
  report.dnsDelete = true;
  report.deleted = true;
  report.passed = true;
} catch (e) {
  failure = e;
  report.error = e instanceof Error ? e.message : 'Probe failed';
} finally {
  if (id && !report.deleted) {
    try {
      const s = await current();
      if (['running', 'starting', 'queued', 'stopping'].includes(s.state)) await operation('stop');
    } catch {}
  }
  if (secondId && !report.selectedSoftwareLifecycle) {
    try {
      const [s] = await rows('SELECT state,name FROM servers WHERE id=? AND owner_id=?', [
        secondId,
        secondOwner,
      ]);
      if (['running', 'starting', 'queued', 'stopping'].includes(s.state))
        await operation('stop', {}, secondId, secondRaw);
      if (s.state !== 'deleted')
        await operation('delete', { confirmName: s.name }, secondId, secondRaw);
    } catch {}
  }
  await exec('DELETE FROM sessions WHERE user_id=?', [secondOwner]);
  await exec('DELETE FROM notifications WHERE user_id=?', [secondOwner]);
  await exec('UPDATE users SET suspended=TRUE WHERE id=?', [secondOwner]);
  await exec('DELETE FROM sessions WHERE user_id=?', [owner]);
  await exec('DELETE FROM notifications WHERE user_id=?', [owner]);
  await exec('UPDATE users SET suspended=TRUE WHERE id=?', [owner]);
  report.finishedAt = new Date().toISOString();
  await writeFile('/var/lib/phirmy/management-runtime.json', JSON.stringify(report, null, 2), {
    mode: 0o600,
  });
  await app.close();
  await db.end();
}
if (failure) {
  console.error(report.error);
  process.exit(1);
}
console.log('Management/DNS runtime probe passed:', JSON.stringify(report));
process.exit(0);
