import { readFile, statfs } from 'node:fs/promises';
import { rows, exec, transaction } from './db.ts';
import { canAdmit } from './admission.ts';
export async function admit(availableOverride?: number) {
  const mem = (await readFile('/proc/meminfo', 'utf8')).match(/^MemAvailable:\s+(\d+)/m);
  if (availableOverride === undefined) {
    const [disk, worlds] = await Promise.all([statfs('/'), statfs('/srv/phirmy-worlds')]);
    if (disk.bavail * disk.bsize < 4 * 1024 ** 3 || worlds.bavail * worlds.bsize < 256 * 1024 ** 2)
      return;
  }
  const available = availableOverride ?? (mem ? Number(mem[1]) / 1024 : 0);
  await transaction(async (c) => {
    const [node] = await rows('SELECT * FROM nodes WHERE id=1 FOR UPDATE', [], c);
    if (node.maintenance || node.backup_active) return;
    // Provision only reserves Panel allocations and copies trusted local files.
    // Game starts and downloadable software installs still use the workload pool.
    if (available >= 512) {
      const [setup] = await rows(
        "SELECT o.id,o.server_id FROM queue_entries q JOIN operations o ON o.id=q.operation_id JOIN servers s ON s.id=q.server_id JOIN users u ON u.id=s.owner_id WHERE q.created_at<=UTC_TIMESTAMP(3) AND o.kind='provision' AND o.status='pending' AND s.deleted_at IS NULL AND u.suspended=FALSE AND NOT EXISTS (SELECT 1 FROM operations WHERE kind='provision' AND status='dispatched') ORDER BY q.created_at,q.server_id LIMIT 1 FOR UPDATE",
        [],
        c,
      );
      if (setup) {
        await exec(
          "UPDATE operations SET status='dispatched',dispatched_at=UTC_TIMESTAMP(3) WHERE id=?",
          [setup.id],
          c,
        );
        await exec(
          "UPDATE servers SET state='provisioning',last_error=NULL WHERE id=?",
          [setup.server_id],
          c,
        );
        await exec('DELETE FROM queue_entries WHERE server_id=?', [setup.server_id], c);
      }
    }
    const [reserved] = await rows(
      'SELECT COUNT(*) AS count,COALESCE(SUM(memory_mb),0) AS memory FROM servers WHERE reservation=TRUE AND deleted_at IS NULL',
      [],
      c,
    );
    const inProgress =
      (
        await rows(
          "SELECT id FROM operations WHERE status='dispatched' AND kind IN ('start','restore','software','addon','config','rollback','manage','identity') LIMIT 1",
          [],
          c,
        )
      ).length > 0;
    const [next] = await rows(
      "SELECT o.id,q.server_id,s.memory_mb FROM queue_entries q JOIN operations o ON o.id=q.operation_id JOIN servers s ON s.id=q.server_id JOIN users u ON u.id=s.owner_id WHERE q.created_at<=UTC_TIMESTAMP(3) AND u.suspended=FALSE AND o.status='pending' AND o.kind<>'provision' AND s.deleted_at IS NULL ORDER BY q.created_at,q.server_id LIMIT 1 FOR UPDATE",
      [],
      c,
    );
    if (!next) return;
    if (
      !canAdmit(
        {
          maintenance: !!(node.maintenance || node.backup_active),
          maxSlots: node.max_slots,
          poolMiB: node.memory_pool_mb,
          reservations: Number(reserved.count),
          reservedMiB: Number(reserved.memory),
          availableMiB: available,
          startInProgress: inProgress,
        },
        Number(next.memory_mb),
      )
    )
      return;
    await exec(
      "UPDATE operations SET status='dispatched',dispatched_at=UTC_TIMESTAMP(3) WHERE id=?",
      [next.id],
      c,
    );
    await exec(
      'UPDATE servers SET reservation=TRUE,last_error=NULL WHERE id=?',
      [next.server_id],
      c,
    );
    await exec('DELETE FROM queue_entries WHERE server_id=?', [next.server_id], c);
  });
}
