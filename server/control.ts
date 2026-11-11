import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { rows } from './db.ts';
import { configurationHelper } from './catalog/files.ts';
import { panel } from './panel.ts';
import { managementRead, type ReadAction } from './management-helper.ts';
import { liveFileControl } from './live-files.ts';
import { worldTransfer } from './world-transfers.ts';
let downloads = 0;
let managementReads = 0;
export const control = createServer(async (req, res) => {
  const expected = 'Bearer ' + (process.env.INTERNAL_CONTROL_SECRET || '');
  const actual = String(req.headers.authorization || '');
  if (
    expected.length < 30 ||
    actual.length !== expected.length ||
    !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
  ) {
    res.writeHead(403).end();
    return;
  }
  if (await liveFileControl(req, res)) return;
  if (await worldTransfer(req, res)) return;
  const management =
    /^\/manage\/(tree|document|players|worlds|world)\/([0-9a-f-]{36})(?:\?(.*))?$/.exec(
      req.url || '',
    );
  if (req.method === 'GET' && management) {
    if (managementReads >= 1) {
      res.writeHead(429).end();
      return;
    }
    managementReads++;
    try {
      const [server] = await rows(
        'SELECT engine_uuid FROM servers WHERE id=? AND deleted_at IS NULL',
        [management[2]],
      );
      if (!server?.engine_uuid) {
        res.writeHead(404).end();
        return;
      }
      const result = await managementRead(
        management[1] as ReadAction,
        server.engine_uuid,
        new URLSearchParams(management[3] || '').get('path') || undefined,
      );
      if (result.status) {
        res.writeHead(result.status).end();
        return;
      }
      res
        .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(result));
    } catch {
      res.writeHead(400).end(JSON.stringify({ error: 'Game files are unavailable or protected' }));
    } finally {
      managementReads--;
    }
    return;
  }
  const files = /^\/files\/([0-9a-f-]{36})(?:\?(.*))?$/.exec(req.url || '');
  if (req.method === 'GET' && files) {
    try {
      const [server] = await rows(
        'SELECT engine_uuid FROM servers WHERE id=? AND deleted_at IS NULL',
        [files[1]],
      );
      if (!server?.engine_uuid) {
        res.writeHead(404).end();
        return;
      }
      const path = new URLSearchParams(files[2] || '').get('path');
      const result = await configurationHelper(
        path ? 'read' : 'list',
        server.engine_uuid,
        path || undefined,
      );
      res
        .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(result));
    } catch {
      res.writeHead(400).end(JSON.stringify({ error: 'Configuration file unavailable' }));
    }
    return;
  }
  const match = /^\/download\/([0-9a-f-]{36})\/([0-9a-f-]{36})$/.exec(req.url || '');
  if (req.method !== 'GET' || !match) {
    res.writeHead(404).end();
    return;
  }
  if (downloads >= 2) {
    res.writeHead(429).end();
    return;
  }
  downloads++;
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const [backup] = await rows(
      "SELECT b.engine_uuid,s.engine_identifier FROM backups b JOIN servers s ON s.id=b.server_id WHERE b.id=? AND b.server_id=? AND b.status='ready' AND s.deleted_at IS NULL",
      [match[2], match[1]],
    );
    if (!backup) {
      res.writeHead(404).end();
      return;
    }
    const signed = await panel(
      '/servers/' + backup.engine_identifier + '/backups/' + backup.engine_uuid + '/download',
      'GET',
      undefined,
      true,
    );
    const url = new URL(signed.attributes.url);
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'node1.phirmy.com' ||
      (url.port && url.port !== '443')
    )
      throw new Error('Unexpected backup source');
    const response = await fetch(url, { signal: abort.signal, redirect: 'error' });
    if (!response.ok || !response.body) throw new Error('Backup download unavailable');
    res.writeHead(200, { 'Content-Type': 'application/gzip' });
    await pipeline(Readable.fromWeb(response.body as any), res);
  } catch {
    if (!res.headersSent) res.writeHead(503);
    res.end();
  } finally {
    downloads--;
  }
});
