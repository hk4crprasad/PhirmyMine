import { reconcileAddresses } from './addresses.ts';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { config } from './config.ts';
import { JAVA_STARTUP } from './limits.ts';
import { db, rows, exec, transaction } from './db.ts';
import { panel, resources, power, command } from './panel.ts';
import { sessionHandoff } from './admission.ts';
import { advancedProperties } from './property-fields.ts';
import { playerCount, legacyPlayerCount } from './minecraft.ts';
import { runtimeHash, runtimeOf } from './catalog/routes.ts';
import { processCatalogJob } from './catalog/jobs.ts';
import { playerCommand } from './players.ts';
import { admit } from './scheduler.ts';
import { watchConsole, appendConsole, consoleLines, queryBedrockPlayers } from './events.ts';
import { control } from './control.ts';
import { queueEmail, deliverNotifications } from './notifications.ts';
const execute = promisify(execFile);
let stopping = false;
for (const event of ['SIGINT', 'SIGTERM'])
  process.on(event, () => {
    stopping = true;
  });
const leader = await db.getConnection();
const [lock] = await rows("SELECT GET_LOCK('phirmy:lifecycle',0) AS acquired", [], leader);
if (!lock.acquired) throw new Error('Another lifecycle worker holds leadership');
async function ownsLock() {
  const [row] = await rows(
    "SELECT IS_USED_LOCK('phirmy:lifecycle') = CONNECTION_ID() AS held",
    [],
    leader,
  );
  if (!row.held) throw new Error('Worker lost leadership');
}
async function finish(id: string) {
  const [op] = await rows(
    'SELECT o.kind,o.server_id,s.owner_id,s.name,s.state,s.desired FROM operations o JOIN servers s ON s.id=o.server_id WHERE o.id=?',
    [id],
  );
  if (op?.kind === 'start' && op.state === 'running' && op.desired === 'running')
    await queueEmail(op.owner_id, 'server-ready', { world: op.name }, 'ready:' + id);
  await exec(
    "UPDATE operations SET status='done',error=NULL,finished_at=UTC_TIMESTAMP(3) WHERE id=?",
    [id],
  );
}
function settingsPatch(actual: Record<string, unknown>) {
  return {
    ...Object.fromEntries(Object.keys(advancedProperties).map((key) => [key, null])),
    ...actual,
  };
}
async function prepare(s: any) {
  const settings = typeof s.settings === 'string' ? JSON.parse(s.settings) : s.settings;
  const mode =
    runtimeOf(s).edition === 'java' && settings?.['online-mode'] === false ? 'offline' : 'online';
  const prepared = await execute(
    'sudo',
    ['-n', '/usr/local/sbin/phirmy-world', 'prepare', s.engine_uuid, s.bedrock_port + ':' + mode],
    { timeout: 30000, maxBuffer: 32768 },
  );
  const actual = JSON.parse(prepared.stdout);
  await exec('UPDATE servers SET settings=JSON_MERGE_PATCH(settings,?) WHERE id=?', [
    JSON.stringify(settingsPatch(actual)),
    s.id,
  ]);
}
const hydrated = new Set<string>();
async function reconcile() {
  const all = await rows(
    'SELECT * FROM servers WHERE deleted_at IS NULL AND engine_identifier IS NOT NULL',
  );
  for (const s of all) {
    const data = await resources(s.engine_identifier);
    if (!data) {
      if (s.reservation) throw new Error('Reserved engine server disappeared');
      continue;
    }
    if (!hydrated.has(s.id) && !['requested', 'provisioning'].includes(s.state)) {
      const actual = await execute(
        'sudo',
        ['-n', '/usr/local/sbin/phirmy-world', 'properties', s.engine_uuid, '0'],
        { timeout: 5000, maxBuffer: 32768 },
      );
      const parsed = JSON.parse(actual.stdout);
      await exec('UPDATE servers SET settings=JSON_MERGE_PATCH(settings,?) WHERE id=?', [
        JSON.stringify(settingsPatch(parsed)),
        s.id,
      ]);
      s.settings = {
        ...(typeof s.settings === 'string' ? JSON.parse(s.settings) : s.settings),
        ...parsed,
      };
      if (data.attributes.current_state === 'offline' && !(await consoleLines(s.id)).length) {
        try {
          const history = await execute(
            'sudo',
            ['-n', '/usr/local/sbin/phirmy-world', 'logs', s.engine_uuid, '0'],
            { timeout: 5000, maxBuffer: 512 * 1024 },
          );
          for (const line of JSON.parse(history.stdout)) await appendConsole(s.id, String(line));
        } catch {
          /* A missing old log must not prevent lifecycle reconciliation. */
        }
      }
      hydrated.add(s.id);
    }
    const state = data.attributes.current_state;
    await watchConsole(s.id, s.engine_identifier, state);
    if (state === 'running') {
      if (!s.reservation) {
        await exec('UPDATE nodes SET maintenance=TRUE WHERE id=1');
        throw new Error('Unreserved running server detected');
      }
      const [owner] = await rows('SELECT suspended FROM users WHERE id=?', [s.owner_id]);
      if (owner?.suspended) await requestStop(s, 'suspended');
      const players =
        runtimeOf(s).edition === 'bedrock'
          ? await queryBedrockPlayers(s.id, s.engine_identifier)
          : ((await playerCount(s.java_port)) ?? (await legacyPlayerCount(s.java_port)));
      if (s.state !== 'running' && players === null) {
        await exec(
          "UPDATE servers SET state='starting',memory_bytes=?,last_observed_at=UTC_TIMESTAMP(3) WHERE id=?",
          [data.attributes.resources.memory_bytes, s.id],
        );
        continue;
      }
      const empty = players === 0 ? s.empty_since || new Date() : null;
      await exec(
        "UPDATE servers SET state='running',players=?,empty_since=?,started_at=COALESCE(started_at,UTC_TIMESTAMP(3)),memory_bytes=?,last_observed_at=UTC_TIMESTAMP(3) WHERE id=?",
        [players, empty, data.attributes.resources.memory_bytes, s.id],
      );
      if (s.state !== 'running' && runtimeOf(s).edition !== 'bedrock') {
        await command(s.engine_identifier, 'worldborder set 2000');
      }
      const waiting =
        (
          await rows(
            "SELECT q.server_id FROM queue_entries q JOIN operations o ON o.id=q.operation_id WHERE o.kind<>'provision' LIMIT 1",
          )
        ).length > 0;
      const handoff = sessionHandoff(
        Date.now(),
        s.started_at ? new Date(s.started_at).getTime() : null,
        s.stop_notice_at ? new Date(s.stop_notice_at).getTime() : null,
        waiting,
      );
      if (handoff === 'warn') {
        await command(
          s.engine_identifier,
          'say [Phirmy] Your session ends in 5 minutes so another world can start.',
        );
        await exec('UPDATE servers SET stop_notice_at=UTC_TIMESTAMP(3) WHERE id=?', [s.id]);
        await queueEmail(
          s.owner_id,
          'session-ending',
          { world: s.name },
          'ending:' + s.id + ':' + new Date(s.started_at).toISOString(),
        );
      } else if (handoff === 'stop') {
        await requestStop(s, 'fairness');
      } else if (!waiting && s.stop_notice_at) {
        await exec('UPDATE servers SET stop_notice_at=NULL WHERE id=?', [s.id]);
      }
    } else if (state === 'offline') {
      const engine = await panel('/servers/' + s.engine_id);
      if (engine?.attributes?.status === 'installing') continue;
      // Pending starts and provision/restore jobs own their reservation until their operation resolves.
      const busy =
        (
          await rows(
            "SELECT id FROM operations WHERE server_id=? AND (status IN ('dispatched','failed') OR (kind='restart' AND status='pending'))",
            [s.id],
          )
        ).length > 0;
      await exec('UPDATE servers SET last_observed_at=UTC_TIMESTAMP(3) WHERE id=?', [s.id]);
      if (!busy && s.state === 'running' && s.desired === 'running') {
        const result = await execute('sudo', [
          '-n',
          '/usr/local/sbin/phirmy-world',
          'inspect',
          s.engine_uuid,
          '0',
        ]);
        const observed = JSON.parse(result.stdout);
        if (observed.exitCode === 0 && !observed.oomKilled) {
          await exec("UPDATE servers SET desired='offline' WHERE id=?", [s.id]);
        } else {
          const within =
            s.crash_window_started &&
            Date.now() - new Date(s.crash_window_started).getTime() < 3600000;
          const crashes = within ? Number(s.crash_count) : 0;
          if (crashes < 3) {
            await transaction(async (c) => {
              await rows('SELECT id FROM servers WHERE id=? FOR UPDATE', [s.id], c);
              const id = randomUUID();
              await exec(
                "INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key) VALUES (?,?,?,'start',?)",
                [id, s.id, s.owner_id, id],
                c,
              );
              await exec(
                'INSERT INTO queue_entries(server_id,operation_id,created_at) VALUES (?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 60 SECOND))',
                [s.id, id],
                c,
              );
              await exec(
                "UPDATE servers SET state='queued',reservation=FALSE,crash_count=?,crash_window_started=?,started_at=NULL,empty_since=NULL WHERE id=?",
                [crashes + 1, within ? s.crash_window_started : new Date(), s.id],
                c,
              );
            });
            continue;
          }
          await exec(
            "UPDATE servers SET desired='offline',last_error='Stopped after three crash retries in an hour' WHERE id=?",
            [s.id],
          );
        }
      }
      if (!busy)
        await exec(
          "UPDATE servers SET state=IF(state='queued','queued','offline'),reservation=FALSE,players=NULL,memory_bytes=0,empty_since=NULL,started_at=NULL,stop_notice_at=NULL,last_observed_at=UTC_TIMESTAMP(3) WHERE id=?",
          [s.id],
        );
    } else if (state === 'starting' || state === 'stopping') {
      if (!s.reservation) throw new Error('Unreserved engine transition detected');
      await exec('UPDATE servers SET state=?,last_observed_at=UTC_TIMESTAMP(3) WHERE id=?', [
        state,
        s.id,
      ]);
    }
  }
  // Unknown Panel servers must be reviewed before more capacity is admitted.
  const inventory = await panel('/servers?per_page=100');
  const known = new Set(all.map((s) => Number(s.engine_id)));
  for (const item of inventory?.data || []) {
    if (!known.has(Number(item.attributes.id))) {
      const [s] = await rows('SELECT id FROM servers WHERE engine_id=? AND deleted_at IS NULL', [
        item.attributes.id,
      ]);
      if (!s) {
        const [pending] = await rows(
          'SELECT * FROM servers WHERE id=? AND reservation=TRUE AND deleted_at IS NULL',
          [item.attributes.external_id || ''],
        );
        if (pending) {
          await exec(
            'UPDATE servers SET engine_id=?,engine_uuid=?,engine_identifier=? WHERE id=?',
            [item.attributes.id, item.attributes.uuid, item.attributes.identifier, pending.id],
          );
        } else {
          await exec('UPDATE nodes SET maintenance=TRUE WHERE id=1');
          throw new Error('Untracked hosting engine server detected');
        }
      }
    }
  }
}
async function requestStop(s: any, reason: string) {
  await transaction(async (c) => {
    await rows('SELECT id FROM servers WHERE id=? FOR UPDATE', [s.id], c);
    if (
      (
        await rows(
          "SELECT id FROM operations WHERE server_id=? AND kind='stop' AND status IN ('pending','dispatched')",
          [s.id],
          c,
        )
      ).length
    )
      return;
    const id = randomUUID();
    await exec(
      'INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,payload) VALUES (?,?,?,?,?,?)',
      [id, s.id, s.owner_id, 'stop', id, JSON.stringify({ reason })],
      c,
    );
    await exec("UPDATE servers SET desired='offline' WHERE id=?", [s.id], c);
  });
}
async function processOperation(op: any) {
  const [s] = await rows('SELECT * FROM servers WHERE id=?', [op.server_id]);
  const payload = typeof op.payload === 'string' ? JSON.parse(op.payload) : op.payload;
  if (op.kind === 'player') {
    const current = await resources(s.engine_identifier);
    if (current?.attributes.current_state !== 'running')
      throw new Error('Player commands require a running server');
    await command(s.engine_identifier, playerCommand(payload, runtimeOf(s).edition === 'bedrock'));
    await finish(op.id);
    return;
  }
  if (op.kind === 'restart') {
    const current = await resources(s.engine_identifier);
    if (!current) throw new Error('Engine state is unknown');
    if (current.attributes.current_state !== 'offline') {
      await power(
        s.engine_identifier,
        Date.now() - new Date(op.dispatched_at).getTime() > 90000 ? 'kill' : 'stop',
      );
      await exec("UPDATE servers SET state='stopping' WHERE id=?", [s.id]);
      return;
    }
    await transaction(async (c) => {
      await rows('SELECT id FROM nodes WHERE id=1 FOR UPDATE', [], c);
      const [actual] = await rows('SELECT * FROM servers WHERE id=? FOR UPDATE', [s.id], c);
      const [parent] = await rows(
        'SELECT status FROM operations WHERE id=? FOR UPDATE',
        [op.id],
        c,
      );
      if (parent.status !== 'dispatched') return;
      if (actual.desired === 'running') {
        const id = randomUUID();
        await exec(
          "INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,payload) VALUES (?,?,?,'start',?,?)",
          [
            id,
            s.id,
            op.actor_id,
            op.id + ':restart-start',
            JSON.stringify({ restartParent: op.id }),
          ],
          c,
        );
        await exec('INSERT INTO queue_entries(server_id,operation_id) VALUES (?,?)', [s.id, id], c);
        await exec(
          "UPDATE servers SET reservation=FALSE,state='queued',players=NULL,memory_bytes=0,started_at=NULL,empty_since=NULL WHERE id=?",
          [s.id],
          c,
        );
      } else
        await exec("UPDATE servers SET reservation=FALSE,state='offline' WHERE id=?", [s.id], c);
      await exec(
        "UPDATE operations SET status='done',finished_at=UTC_TIMESTAMP(3) WHERE id=?",
        [op.id],
        c,
      );
    });
    return;
  }
  if (['software', 'addon', 'config', 'rollback', 'manage'].includes(op.kind)) {
    const result = await processCatalogJob(op, s, payload);
    if (result === 'done') {
      hydrated.delete(s.id);
      await prepare({ ...s, runtime: payload.runtime || s.runtime });
      await finish(op.id);
    }
    return;
  }
  if (op.kind === 'provision') {
    let engine = await panel('/servers/external/' + s.id);
    if (!engine) {
      const allocations = await panel(
        '/nodes/' + process.env.PTERO_NODE_ID + '/allocations?per_page=100',
      );
      const find = (port: number) =>
        allocations.data.find(
          (a: any) =>
            a.attributes.port === port && a.attributes.ip === '10.0.0.7' && !a.attributes.assigned,
        )?.attributes.id;
      const java = find(s.java_port),
        bedrock = find(s.bedrock_port);
      if (!java || !bedrock) throw new Error('Required game allocations unavailable');
      engine = await panel('/servers', 'POST', {
        external_id: s.id,
        name: s.name,
        user: config.owner,
        egg: config.egg,
        docker_image:
          'ghcr.io/pterodactyl/yolks@sha256:b49e026e9a1a7ea6be242d1dc8053c591e798f78e7c801bd23880e577cc81e89',
        startup: JAVA_STARTUP,
        environment: {},
        skip_scripts: true,
        start_on_completion: false,
        oom_disabled: false,
        limits: { memory: s.memory_mb, swap: 0, disk: 2048, io: 500, cpu: 100 },
        feature_limits: { databases: 0, allocations: 1, backups: 2 },
        allocation: { default: java, additional: [bedrock] },
      });
    }
    const a = engine.attributes;
    await exec(
      "UPDATE servers SET engine_id=?,engine_uuid=?,engine_identifier=?,state='provisioning' WHERE id=?",
      [a.id, a.uuid, a.identifier, s.id],
    );
    if (a.status === 'installing') return;
    if (a.status) throw new Error('Panel did not finish preparing the server');
    await prepare({ ...s, engine_uuid: a.uuid });
    await transaction(async (c) => {
      await rows('SELECT id FROM servers WHERE id=? FOR UPDATE', [s.id], c);
      if (payload.runtime) {
        const install = randomUUID();
        await exec(
          "INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,payload) VALUES (?,?,?,'software',?,?)",
          [
            install,
            s.id,
            op.actor_id,
            'initial-software:' + op.id,
            JSON.stringify({
              runtime: payload.runtime,
              worldPolicy: 'fresh',
              expectedRuntime: runtimeHash(s),
            }),
          ],
          c,
        );
        await exec(
          'INSERT INTO queue_entries(server_id,operation_id) VALUES (?,?)',
          [s.id, install],
          c,
        );
      }
      await exec(
        "UPDATE servers SET state='offline',reservation=FALSE,last_error=NULL WHERE id=?",
        [s.id],
        c,
      );
      await exec(
        "UPDATE operations SET status='done',error=NULL,finished_at=UTC_TIMESTAMP(3) WHERE id=?",
        [op.id],
        c,
      );
    });
    return;
  }
  if (op.kind === 'start') {
    if (s.desired !== 'running') {
      const data = await resources(s.engine_identifier);
      if (data?.attributes.current_state === 'offline') {
        await exec('UPDATE servers SET reservation=FALSE WHERE id=?', [s.id]);
        await finish(op.id);
        return;
      }
    }
    const data = await resources(s.engine_identifier);
    if (!data) throw new Error('Engine server missing');
    if (data.attributes.current_state === 'running') {
      if (s.state !== 'running') {
        if (
          Date.now() - new Date(op.dispatched_at).getTime() >
          (['fabric', 'forge', 'neoforge'].includes(runtimeOf(s).software) ? 900000 : 300000)
        )
          throw new Error('Java readiness deadline exceeded');
        return;
      }
      const preferences = typeof s.settings === 'string' ? JSON.parse(s.settings) : s.settings;
      if (typeof preferences.pvp === 'boolean' && runtimeOf(s).modernPvp !== false)
        await command(
          s.engine_identifier,
          'gamerule ' +
            (runtimeOf(s).edition === 'bedrock' ? 'pvp' : 'minecraft:pvp') +
            ' ' +
            String(preferences.pvp),
        );
      await finish(op.id);
      return;
    }
    if (data.attributes.current_state === 'starting') {
      if (
        Date.now() - new Date(op.dispatched_at).getTime() >
        (['fabric', 'forge', 'neoforge'].includes(runtimeOf(s).software) ? 900000 : 300000)
      )
        throw new Error('Server startup deadline exceeded');
      return;
    }
    if (op.phase === 'start_sent') {
      if (op.attempts >= 3) throw new Error('Server failed three startup attempts');
      if (Date.now() - new Date(op.dispatched_at).getTime() < 60000) return;
    }
    await prepare(s);
    await power(s.engine_identifier, 'start');
    await exec(
      "UPDATE operations SET phase='start_sent',attempts=attempts+1,dispatched_at=UTC_TIMESTAMP(3) WHERE id=?",
      [op.id],
    );
    await exec("UPDATE servers SET state='starting' WHERE id=?", [s.id]);
    return;
  }
  if (op.kind === 'stop' || op.kind === 'delete') {
    if (s.engine_identifier) {
      const current = await resources(s.engine_identifier);
      if (current && current.attributes.current_state !== 'offline') {
        if (Date.now() - new Date(op.dispatched_at).getTime() > 90000)
          await power(s.engine_identifier, 'kill');
        else if (current.attributes.current_state !== 'stopping')
          await power(s.engine_identifier, 'stop');
        await exec("UPDATE servers SET state='stopping' WHERE id=?", [s.id]);
        return;
      }
    }
    if (op.kind === 'delete' && s.engine_id) {
      await panel('/servers/' + s.engine_id, 'DELETE');
      if (await panel('/servers/' + s.engine_id)) return;
      const volume = await execute('sudo', [
        '-n',
        '/usr/local/sbin/phirmy-world',
        'inspect',
        s.engine_uuid,
        '0',
      ]);
      if (!JSON.parse(volume.stdout).absent) return;
    }
    if (op.kind === 'delete')
      await exec(
        "UPDATE servers SET state='deleted',reservation=FALSE,desired='offline',deleted_at=UTC_TIMESTAMP(3) WHERE id=?",
        [s.id],
      );
    else
      await exec(
        "UPDATE servers SET state='offline',reservation=FALSE,desired='offline',players=NULL,memory_bytes=0,started_at=NULL,empty_since=NULL,stop_notice_at=NULL WHERE id=?",
        [s.id],
      );
    await finish(op.id);
    return;
  }
  if (op.kind === 'settings' || op.kind === 'identity') {
    if (op.kind === 'identity') {
      const result = await processCatalogJob(op, s, { expectedRuntime: runtimeHash(s) });
      if (result !== 'done') return;
    }
    const current = await resources(s.engine_identifier);
    if (current?.attributes.current_state !== 'offline')
      throw new Error('Server must remain stopped for settings');
    await execute(
      'sudo',
      ['-n', '/usr/local/sbin/phirmy-world', 'settings', s.engine_uuid, JSON.stringify(payload)],
      { timeout: 15000 },
    );
    await transaction(async (c) => {
      await exec(
        'UPDATE servers SET settings=JSON_MERGE_PATCH(settings,?),reservation=IF(?,FALSE,reservation),last_error=NULL WHERE id=?',
        [JSON.stringify(payload), op.kind === 'identity', s.id],
        c,
      );
      await exec(
        "UPDATE operations SET status='done',error=NULL,finished_at=UTC_TIMESTAMP(3) WHERE id=?",
        [op.id],
        c,
      );
    });
    return;
  }
  if (op.kind === 'command') {
    const action = payload.action,
      value = String(payload.value);
    if (!['say', 'raw'].includes(action) && !/^[A-Za-z0-9_. -]{1,32}$/.test(value))
      throw new Error('Invalid player name');
    const prefix: Record<string, string> = {
      say: 'say ',
      'whitelist-add': 'whitelist add ',
      'whitelist-remove': 'whitelist remove ',
      op: 'op ',
      deop: 'deop ',
    };
    if ((action !== 'raw' && !prefix[action]) || /[\r\n\u0000]/.test(value))
      throw new Error('Invalid command');
    if (runtimeOf(s).edition === 'bedrock') {
      prefix['whitelist-add'] = 'allowlist add ';
      prefix['whitelist-remove'] = 'allowlist remove ';
    }
    await command(
      s.engine_identifier,
      (action === 'raw' ? '' : prefix[action]) +
        (runtimeOf(s).edition === 'bedrock' && !['say', 'raw'].includes(action)
          ? JSON.stringify(value)
          : value),
    );
    await finish(op.id);
    return;
  }
  if (op.kind === 'backup') {
    let [backup] = await rows('SELECT * FROM backups WHERE id=?', [op.id]);
    if (!backup) {
      const existing = await panel(
        '/servers/' + s.engine_identifier + '/backups',
        'GET',
        undefined,
        true,
      );
      const matched = existing.data.find((b: any) => b.attributes.name === 'Phirmy ' + op.id);
      const data =
        matched ||
        (await panel(
          '/servers/' + s.engine_identifier + '/backups',
          'POST',
          {
            name: 'Phirmy ' + op.id,
            ignored: 'plugins\nlibraries\nversions\n.cache\n.phirmy\nserver.jar\n*.pem',
            is_locked: false,
          },
          true,
        ));
      await exec('INSERT INTO backups(id,server_id,engine_uuid,runtime) VALUES (?,?,?,?)', [
        op.id,
        s.id,
        data.attributes.uuid,
        JSON.stringify(runtimeOf(s)),
      ]);
      return;
    }
    const data = await panel(
      '/servers/' + s.engine_identifier + '/backups/' + backup.engine_uuid,
      'GET',
      undefined,
      true,
    );
    if (data?.attributes?.is_successful) {
      await exec("UPDATE backups SET status='ready' WHERE id=?", [op.id]);
      for (const old of await rows(
        "SELECT * FROM backups WHERE server_id=? AND id<>? AND status='ready'",
        [s.id, op.id],
      )) {
        await panel(
          '/servers/' + s.engine_identifier + '/backups/' + old.engine_uuid,
          'DELETE',
          undefined,
          true,
        );
        await exec("UPDATE backups SET status='deleted' WHERE id=?", [old.id]);
      }
      await exec('UPDATE servers SET reservation=FALSE WHERE id=?', [s.id]);
      await finish(op.id);
    } else if (data?.attributes?.completed_at) {
      throw new Error('Backup did not complete successfully');
    }
    return;
  }
  if (op.kind === 'restore') {
    const [backup] = await rows(
      "SELECT * FROM backups WHERE id=? AND server_id=? AND status='ready'",
      [payload.backupId, s.id],
    );
    if (!backup) throw new Error('Backup unavailable');
    const engine = await panel('/servers/' + s.engine_id);
    if (engine?.attributes?.status === 'restoring_backup') return;
    if (op.phase === 'uncertain') throw new Error('Restore outcome needs administrator review');
    if (op.phase === 'new') {
      await exec("UPDATE operations SET phase='uncertain' WHERE id=?", [op.id]);
      await panel(
        '/servers/' + s.engine_identifier + '/backups/' + backup.engine_uuid + '/restore',
        'POST',
        { truncate: true },
        true,
      );
      await exec("UPDATE operations SET phase='accepted' WHERE id=?", [op.id]);
      return;
    }
    await prepare(s);
    await exec('UPDATE servers SET reservation=FALSE WHERE id=?', [s.id]);
    await finish(op.id);
    return;
  }
  throw new Error('Unknown lifecycle operation');
}
await new Promise<void>((resolve) => {
  control.listen(3101, '127.0.0.1', resolve);
});
console.log('Lifecycle worker started; admission is controlled by maintenance and capacity gates.');
while (!stopping) {
  await ownsLock();
  try {
    if (!config.applicationKey || !config.clientKey || !config.egg)
      throw new Error('Engine configuration incomplete');
    await reconcile();
    // Dispatch controls that do not start a workload. Start/provision are only dispatched by admit().
    await exec(
      "UPDATE operations SET status='dispatched',dispatched_at=UTC_TIMESTAMP(3) WHERE status='pending' AND kind NOT IN ('start','provision','backup','restore','software','addon','config','rollback','manage','identity')",
    );
    for (const op of await rows(
      "SELECT * FROM operations WHERE status='dispatched' ORDER BY created_at LIMIT 20",
    )) {
      await ownsLock();
      try {
        await processOperation(op);
      } catch {
        await exec(
          "UPDATE operations SET attempts=attempts+1,error='Engine action could not be confirmed; reconciliation required',status=IF(attempts>=3,'failed','dispatched') WHERE id=?",
          [op.id],
        );
        await exec(
          "UPDATE servers SET last_error='An operation needs administrator review' WHERE id=?",
          [op.server_id],
        );
        if (op.kind === 'backup' && op.attempts >= 2) {
          const [failed] = await rows('SELECT owner_id,name FROM servers WHERE id=?', [
            op.server_id,
          ]);
          if (failed)
            await queueEmail(
              failed.owner_id,
              'backup-failed',
              { world: failed.name },
              'backup-failed:' + op.id,
            );
        }
        // Keep reservations on uncertain failure; never admit a replacement blindly.
      }
    }
    await admit();
    await deliverNotifications();
    await reconcileAddresses();
  } catch (error) {
    console.error(
      'Admission paused:',
      error instanceof Error ? error.message : 'dependency unavailable',
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 10000));
}
control.close();
await leader.query("SELECT RELEASE_LOCK('phirmy:lifecycle')");
leader.release();
await db.end();
process.exit(0);
