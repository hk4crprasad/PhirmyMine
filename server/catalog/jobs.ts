import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { rows, exec, transaction } from '../db.ts';
import { panel, resources } from '../panel.ts';
import { JAVA_STARTUP } from '../limits.ts';
import { appendConsole } from '../events.ts';
import { runtimeOf, runtimeHash, parseJson, installed } from './routes.ts';
import type { Runtime } from './software.ts';
import { assertAddonAction, assertAddonPaths, type Addon } from './content.ts';
const run = promisify(execFile);
async function submit(server: string, operation: string, plan: any) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      'sudo',
      ['-n', '/usr/local/sbin/phirmy-artifacts', 'submit', server, operation],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );
    let error = '';
    child.stderr.on('data', (data) => {
      error = (error + data.toString()).slice(-500);
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error('Protected artifact submission failed')),
    );
    child.stdin.end(JSON.stringify(plan));
  });
}
export async function configureEngine(server: any, runtime: Runtime, forceWrapper = false) {
  const images = JSON.parse(await readFile('/etc/phirmy/runtime-images.json', 'utf8'));
  const image = images[String(runtime.java)];
  if (!image || !/^ghcr\.io\/pterodactyl\/yolks@sha256:[a-f0-9]{64}$/.test(image))
    throw new Error('Required pinned Java runtime is not installed');
  const egg =
    runtime.edition === 'bedrock'
      ? Number(process.env.PTERO_BEDROCK_EGG_ID)
      : Number(process.env.PTERO_EGG_ID);
  if (!egg) throw new Error('Required software template is not installed');
  await panel('/servers/' + server.engine_id + '/startup', 'PATCH', {
    startup:
      runtime.software === 'crossplay' && !forceWrapper ? JAVA_STARTUP : 'bash .phirmy/launch.sh',
    environment: {},
    egg,
    image,
    skip_scripts: true,
  });
}
export async function processCatalogJob(
  op: any,
  s: any,
  payload: any,
): Promise<'pending' | 'done' | 'failed'> {
  const observed = await resources(s.engine_identifier);
  if (observed?.attributes.current_state !== 'offline')
    throw new Error('Server must be confirmed offline for artifact changes');
  let status = JSON.parse(
    (
      await run(
        'sudo',
        ['-n', '/usr/local/sbin/phirmy-artifacts', 'status', s.engine_uuid, op.id],
        { timeout: 5000 },
      )
    ).stdout,
  );
  if (status.state === 'missing') {
    if (payload.expectedRuntime !== runtimeHash(s))
      throw new Error('Software changed after request was queued');
    let plan: any;
    if (op.kind === 'manage')
      plan = { task: 'management', action: payload.action, data: payload.data, files: [] };
    else if (op.kind === 'identity') plan = { task: 'addons', files: [] };
    else if (op.kind === 'software')
      plan = {
        task: 'software',
        runtime: payload.runtime,
        worldPolicy: payload.worldPolicy,
        files: payload.files || payload.runtime.files,
      };
    else if (op.kind === 'config') plan = { task: 'config', file: payload.file };
    else if (op.kind === 'rollback') plan = { task: 'rollback', snapshot: payload.snapshot };
    else if (payload.action === 'install') {
      const current = await installed(s.id);
      const packages: Addon[] = payload.packages;
      assertAddonPaths(packages, current);
      for (const item of packages) {
        const conflict = current.find((v) => v.projectId === item.projectId);
        if (conflict && conflict.versionId !== item.versionId && item.projectId !== payload.root)
          throw new Error('A dependency changed while installation was queued');
      }
      plan = {
        task: 'addons',
        files: packages.flatMap((item) => item.files),
        replace: packages.flatMap((item) =>
          current.some((old) => old.projectId === item.projectId && old.path === item.path)
            ? [item.path]
            : [],
        ),
        remove: packages.flatMap((item) => {
          const old = current.find((v) => v.projectId === item.projectId);
          if (!old) return [];
          return old.path !== item.path
            ? [old.path, old.path + '.disabled']
            : [old.path + '.disabled'];
        }),
      };
    } else {
      const addons = await installed(s.id);
      const current = addons.find((v) => v.projectId === payload.addon.projectId);
      if (
        !current ||
        current.versionId !== payload.addon.versionId ||
        current.path !== payload.addon.path
      )
        throw new Error('Installed content changed while request was queued');
      assertAddonAction(payload.action, current, addons);
      const path = current.path;
      if (payload.action === 'remove')
        plan = { task: 'addons', files: [], remove: [path, path + '.disabled'] };
      else
        plan = {
          task: 'addons',
          files: [],
          rename:
            payload.action === 'disable' && current.enabled
              ? [[path, path + '.disabled']]
              : payload.action === 'enable' && !current.enabled
                ? [[path + '.disabled', path]]
                : [],
        };
    }
    await submit(s.engine_uuid, op.id, plan);
    return 'pending';
  }
  await exec('UPDATE operations SET progress=? WHERE id=?', [
    String(status.phase || 'Preparing').slice(0, 200),
    op.id,
  ]);
  if (status.phase && status.phase !== op.progress)
    await appendConsole(s.id, '[Phirmy] ' + String(status.phase).slice(0, 200));
  if (status.retainedSnapshots?.length) {
    const marks = status.retainedSnapshots.map(() => '?').join(',');
    await exec(
      'DELETE FROM software_checkpoints WHERE server_id=? AND snapshot_id NOT IN (' + marks + ')',
      [s.id, ...status.retainedSnapshots],
    );
  }
  if (status.snapshot) {
    await exec(
      'INSERT IGNORE INTO software_checkpoints(operation_id,server_id,runtime,snapshot_id,addons) VALUES (?,?,?,?,?)',
      [
        op.id,
        s.id,
        JSON.stringify(runtimeOf(s)),
        status.snapshot,
        JSON.stringify(await installed(s.id)),
      ],
    );
  }
  if (['pending', 'running'].includes(status.state)) return 'pending';
  if (status.state === 'failed') {
    // The protected unit has exited and the engine is confirmed offline; capacity can be released.
    await exec(
      "UPDATE operations SET status='failed',error=?,finished_at=UTC_TIMESTAMP(3) WHERE id=?",
      [status.error || 'Install failed; use its recovery checkpoint', op.id],
    );
    let message = status.snapshot
      ? 'Content change failed. A recovery checkpoint is available.'
      : 'Content change failed before a recovery checkpoint was saved. Review the operation before retrying.';
    if (op.kind === 'manage' && payload.action === 'world.import') {
      const reason = status.publicError ? ' ' + String(status.publicError) : '';
      const recovery = status.snapshot
        ? ' A recovery checkpoint is available.'
        : ' A recovery checkpoint could not be saved.';
      message = 'World import failed.' + reason + recovery;
    }
    await exec('UPDATE servers SET reservation=FALSE,last_error=? WHERE id=?', [
      message.slice(0, 200),
      s.id,
    ]);
    return 'failed';
  }
  if (status.state !== 'done') throw new Error('Unknown artifact job result');
  if (op.kind === 'identity') return 'done';
  if (op.kind === 'software' || op.kind === 'rollback')
    await configureEngine(s, status.runtime || payload.runtime);
  if (op.kind === 'manage' && payload.action === 'world.upgrade') {
    await configureEngine(s, runtimeOf(s), true);
  }
  await transaction(async (c) => {
    if (op.kind === 'software' || op.kind === 'rollback') {
      await exec(
        'UPDATE servers SET runtime=? WHERE id=?',
        [JSON.stringify(status.runtime || payload.runtime), s.id],
        c,
      );
      await exec('DELETE FROM server_addons WHERE server_id=?', [s.id], c);
      if (op.kind === 'software' && payload.packages)
        for (const item of payload.packages)
          await exec(
            'INSERT INTO server_addons(server_id,project_id,version_id,metadata,enabled) VALUES (?,?,?,?,TRUE)',
            [s.id, item.projectId, item.versionId, JSON.stringify(item)],
            c,
          );
      if (op.kind === 'rollback')
        for (const item of payload.addons || [])
          await exec(
            'INSERT INTO server_addons(server_id,project_id,version_id,metadata,enabled) VALUES (?,?,?,?,?)',
            [s.id, item.projectId, item.versionId, JSON.stringify(item), item.enabled !== false],
            c,
          );
    } else if (op.kind === 'config' || op.kind === 'manage') {
      // The protected job atomically wrote the selected configuration file.
      if (
        op.kind === 'manage' &&
        ['world.options', 'world.generate'].includes(payload.action) &&
        status.settingsPatch
      ) {
        const patch: Record<string, unknown> = {};
        for (const key of ['difficulty', 'gamemode', 'hardcore', 'generate-structures'])
          if (key in status.settingsPatch) patch[key] = status.settingsPatch[key];
        await exec(
          'UPDATE servers SET settings=JSON_MERGE_PATCH(settings,?) WHERE id=?',
          [JSON.stringify(patch), s.id],
          c,
        );
      }
      if (op.kind === 'manage' && payload.action === 'world.import')
        await exec(
          "UPDATE server_uploads SET state='used' WHERE id=? AND server_id=?",
          [payload.data.uploadId, s.id],
          c,
        );
    } else if (payload.action === 'install') {
      for (const item of payload.packages)
        await exec(
          'INSERT INTO server_addons(server_id,project_id,version_id,metadata,enabled) VALUES (?,?,?,?,TRUE) ON DUPLICATE KEY UPDATE version_id=VALUES(version_id),metadata=VALUES(metadata),enabled=TRUE',
          [s.id, item.projectId, item.versionId, JSON.stringify(item)],
          c,
        );
    } else if (payload.action === 'remove')
      await exec(
        'DELETE FROM server_addons WHERE server_id=? AND project_id=?',
        [s.id, payload.addon.projectId],
        c,
      );
    else
      await exec(
        'UPDATE server_addons SET enabled=? WHERE server_id=? AND project_id=?',
        [payload.action === 'enable', s.id, payload.addon.projectId],
        c,
      );
    await exec(
      "UPDATE servers SET reservation=FALSE,last_error=NULL,state='offline',desired='offline' WHERE id=?",
      [s.id],
      c,
    );
  });
  return 'done';
}
