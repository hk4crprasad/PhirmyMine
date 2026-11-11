import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { exec, rows, transaction } from './db.ts';
import { installed } from './catalog/routes.ts';
import { reject, type ManagementAccess } from './management.ts';

const uploadLimit = 64 * 1024 * 1024;
const filePath = z.string().min(1).max(240);
const mutation = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('file.write'),
    path: filePath,
    content: z.string().max(256 * 1024),
    expected: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  }),
  z.object({ action: z.literal('file.delete'), path: filePath }),
  z.object({ action: z.literal('file.rename'), path: filePath, destination: filePath }),
  z.object({ action: z.literal('folder.create'), path: filePath }),
  z.object({ action: z.literal('folder.delete'), path: filePath }),
]);
type Mutation = z.infer<typeof mutation>;
type Upload = { action: 'file.upload'; path: string; length: number; replace: boolean };
let activeWrites = 0;

export function registerLiveFiles(app: FastifyInstance, access: ManagementAccess) {
  async function change(req: FastifyRequest, data: Mutation | Upload) {
    const server = await access.owned(req);
    const user = access.user(req);
    if (!server.isOwner && !server.permissions.includes('content'))
      reject(403, 'Shared file changes require Files and Content access');
    if (activeWrites >= 2) reject(429, 'File service is busy. Try again shortly.');
    activeWrites++;
    try {
      const result = await transaction(async (connection) => {
        const [current] = await rows(
          'SELECT engine_uuid FROM servers WHERE id=? AND deleted_at IS NULL FOR UPDATE',
          [server.id],
          connection,
        );
        if (!current?.engine_uuid) reject(409, 'Server files are still being prepared');
        const [node] = await rows(
          'SELECT maintenance,backup_active FROM nodes WHERE id=1',
          [],
          connection,
        );
        if (node.maintenance || node.backup_active) reject(409, 'Hosting is in maintenance');
        const [operation] = await rows(
          "SELECT id FROM operations WHERE server_id=? AND status IN ('pending','dispatched') AND kind<>'player' LIMIT 1",
          [server.id],
          connection,
        );
        if (operation)
          reject(409, 'Another operation is changing server files. Try again when it finishes.');
        const upload = data.action === 'file.upload';
        const params = upload
          ? '?' + new URLSearchParams({ path: data.path, replace: String(data.replace) })
          : '';
        const body = upload ? (data.length ? req.body : undefined) : JSON.stringify(data);
        const response = await fetch('http://127.0.0.1:3101/live-files/' + server.id + params, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + process.env.INTERNAL_CONTROL_SECRET,
            'Content-Type': upload ? 'application/octet-stream' : 'application/json',
            ...(upload ? { 'Content-Length': String(data.length) } : {}),
          },
          body,
          duplex: 'half',
          redirect: 'error',
          signal: AbortSignal.timeout(120000),
        } as RequestInit);
        const result = (await response.json()) as { error?: string; revision?: string };
        if (!response.ok) reject(response.status, result.error || 'File operation failed');
        if (data.action !== 'file.write' && data.action !== 'folder.create') {
          for (const addon of await installed(server.id, connection)) {
            if (
              data.path === addon.path + (addon.enabled ? '' : '.disabled') ||
              (data.action === 'folder.delete' && addon.path.startsWith(data.path + '/'))
            )
              await exec(
                'DELETE FROM server_addons WHERE server_id=? AND project_id=?',
                [server.id, addon.projectId],
                connection,
              );
          }
        }
        return result;
      });
      await access.audit(user.id, data.action, server.id);
      return result;
    } finally {
      activeWrites--;
    }
  }

  app.post('/v1/servers/:id/files/live', { bodyLimit: 600 * 1024 }, (req) =>
    change(req, mutation.parse(req.body)),
  );
  app.register(async (scope) => {
    scope.addContentTypeParser('application/octet-stream', (_req, stream, done) =>
      done(null, stream),
    );
    scope.post('/v1/servers/:id/files/upload', { bodyLimit: uploadLimit }, async (req) => {
      const length = Number(req.headers['content-length']);
      if (!Number.isSafeInteger(length) || length < 0 || length > uploadLimit)
        reject(413, 'Upload files up to 64 MiB');
      if (req.headers['content-type'] !== 'application/octet-stream')
        reject(415, 'Choose a file to upload');
      const query = z
        .object({ path: filePath, replace: z.enum(['true', 'false']).optional() })
        .parse(req.query);
      return change(req, {
        action: 'file.upload',
        path: query.path,
        length,
        replace: query.replace === 'true',
      });
    });
  });
}

export async function liveFileControl(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url || '/', 'http://localhost');
  const match = /^\/live-files\/([a-f0-9-]{36})$/.exec(url.pathname);
  if (req.method !== 'POST' || !match) return false;
  const respond = (status: number, result: object) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  try {
    const [server] = await rows(
      'SELECT engine_uuid FROM servers WHERE id=? AND deleted_at IS NULL',
      [match[1]],
    );
    if (!server?.engine_uuid) {
      respond(409, { error: 'Server files are still being prepared' });
      return true;
    }
    const upload = req.headers['content-type'] === 'application/octet-stream';
    const child = spawn(
      'sudo',
      [
        '-n',
        '/usr/local/sbin/phirmy-management',
        upload ? 'live-upload' : 'live-write',
        server.engine_uuid,
      ],
      { stdio: ['pipe', 'pipe', 'ignore'] },
    );
    if (upload)
      child.stdin.write(
        JSON.stringify({
          path: url.searchParams.get('path'),
          replace: url.searchParams.get('replace') === 'true',
          length: Number(req.headers['content-length']),
        }) + '\n',
      );
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (data) => {
      output += data;
    });
    const finished = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    const closed = () => child.stdin.destroy();
    res.once('close', closed);
    try {
      const [code, transfer] = await Promise.allSettled([
        finished,
        pipeline(Readable.from(req.iterator({ destroyOnReturn: false })), child.stdin),
      ]);
      if (code.status !== 'fulfilled' || code.value !== 0 || !output)
        throw new Error('Helper failed');
      const { status, ...result } = JSON.parse(output);
      if (!status && transfer.status === 'rejected') throw transfer.reason;
      respond(status || 200, result);
    } finally {
      res.off('close', closed);
      req.resume();
    }
  } catch {
    if (!res.headersSent && !res.destroyed) respond(400, { error: 'File could not be changed' });
  }
  return true;
}
