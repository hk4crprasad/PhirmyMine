import type { FastifyInstance } from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { rows, exec, transaction } from './db.ts';
import { enqueueManagement, reject, type ManagementAccess } from './management.ts';

const uploadLimit = 64 * 1024 * 1024;
const internalHeaders = () => ({ Authorization: 'Bearer ' + process.env.INTERNAL_CONTROL_SECRET });
let transfers = 0;

export function registerWorldTransfers(app: FastifyInstance, access: ManagementAccess) {
  app.register(async (scope) => {
    scope.addContentTypeParser('application/zip', (_req, stream, done) => done(null, stream));
    scope.post(
      '/v1/servers/:id/worlds/upload',
      {
        bodyLimit: uploadLimit,
        config: { rateLimit: { max: 6, timeWindow: '1 hour' } },
      },
      async (req, reply) => {
        const s = await access.owned(req);
        const u = access.user(req);
        if (req.headers['content-type'] !== 'application/zip')
          reject(415, 'Choose a ZIP world archive');
        const length = Number(req.headers['content-length']);
        if (!Number.isSafeInteger(length) || length < 22 || length > uploadLimit)
          reject(413, 'Choose a world ZIP up to 64 MiB');
        const uploadId = randomUUID();
        await transaction(async (c) => {
          await rows('SELECT id FROM servers WHERE id=? FOR UPDATE', [s.id], c);
          const [count] = await rows(
            "SELECT COUNT(*) AS n FROM server_uploads WHERE server_id=? AND state IN ('receiving','ready') AND expires_at>UTC_TIMESTAMP(3)",
            [s.id],
            c,
          );
          if (Number(count.n) >= 2)
            reject(409, 'Import an existing upload before uploading another world');
          await exec(
            "INSERT INTO server_uploads(id,server_id,user_id,kind,filename,expires_at) VALUES (?,?,?,'world','world.zip',DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY))",
            [uploadId, s.id, u.id],
            c,
          );
        });
        try {
          const response = await fetch(
            'http://127.0.0.1:3101/world-upload/' + s.id + '/' + uploadId,
            {
              method: 'POST',
              headers: {
                ...internalHeaders(),
                'Content-Type': 'application/zip',
                'Content-Length': String(length),
              },
              body: req.body as any,
              duplex: 'half',
              redirect: 'error',
              signal: AbortSignal.timeout(180000),
            } as any,
          );
          if (!response.ok)
            reject(
              response.status === 429 ? 503 : 400,
              'World ZIP could not be received. Check its size and try again.',
            );
          const result = z
            .object({
              bytes: z.number().int().min(22).max(uploadLimit),
              sha256: z.string().regex(/^[a-f0-9]{64}$/),
            })
            .parse(await response.json());
          if (result.bytes !== length) reject(400, 'World upload was interrupted');
          await exec("UPDATE server_uploads SET state='ready',bytes=?,sha256=? WHERE id=?", [
            result.bytes,
            result.sha256,
            uploadId,
          ]);
          return reply.code(201).send({ uploadId, bytes: result.bytes });
        } catch (error) {
          await exec("UPDATE server_uploads SET state='failed' WHERE id=?", [uploadId]);
          throw error;
        }
      },
    );
  });
  app.post('/v1/servers/:id/worlds/import', async (req, reply) => {
    const s = await access.owned(req);
    const body = z
      .object({
        uploadId: z.string().uuid(),
        confirmName: z.literal(s.name),
        target: z
          .discriminatedUnion('kind', [
            z.object({ kind: z.literal('existing'), path: z.string().min(1).max(180) }).strict(),
            z
              .object({
                kind: z.literal('new'),
                name: z
                  .string()
                  .trim()
                  .regex(/^[A-Za-z0-9][A-Za-z0-9_ -]{0,63}$/),
              })
              .strict(),
            z
              .object({
                kind: z.literal('dimension'),
                id: z
                  .string()
                  .max(92)
                  .regex(
                    /^[a-z0-9_-][a-z0-9_.-]*:(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*$/,
                  ),
              })
              .strict(),
          ])
          .optional(),
      })
      .strict()
      .parse(req.body);
    const [upload] = await rows(
      "SELECT sha256 FROM server_uploads WHERE id=? AND server_id=? AND user_id=? AND kind='world' AND (state='used' OR (state='ready' AND expires_at>UTC_TIMESTAMP(3)))",
      [body.uploadId, s.id, access.user(req).id],
    );
    if (!upload) reject(404, 'World upload expired or is unavailable');
    const runtime = typeof s.runtime === 'string' ? JSON.parse(s.runtime) : s.runtime;
    if (runtime?.edition === 'bedrock' && body.target?.kind === 'dimension')
      reject(400, 'Bedrock dimensions must be imported as a complete save');
    return reply
      .code(202)
      .send(
        await enqueueManagement(req, access, 'world.import', { ...body, sha256: upload.sha256 }),
      );
  });
  app.get('/v1/servers/:id/worlds/exports/:operationId', async (req, reply) => {
    const s = await access.owned(req);
    const id = z
      .string()
      .uuid()
      .parse((req.params as any).operationId);
    const [operation] = await rows(
      "SELECT id FROM operations WHERE id=? AND server_id=? AND kind='manage' AND status='done' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.action'))='world.export' AND finished_at>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 DAY)",
      [id, s.id],
    );
    if (!operation) reject(404, 'World export expired or is unavailable');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 300000);
    reply.raw.on('close', () => {
      controller.abort();
      clearTimeout(timer);
    });
    const response = await fetch('http://127.0.0.1:3101/world-download/' + s.id + '/' + id, {
      headers: internalHeaders(),
      signal: controller.signal,
      redirect: 'error',
    });
    if (!response.ok || !response.body) {
      clearTimeout(timer);
      reject(404, 'World export expired or is unavailable');
    }
    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', 'attachment; filename="phirmy-world-' + id + '.zip"')
      .send(Readable.fromWeb(response.body as any));
  });
}

// This listener is bound to loopback and checked by control.ts before reaching here.
export async function worldTransfer(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const match = /^\/world-(upload|download)\/([0-9a-f-]{36})\/([0-9a-f-]{36})$/.exec(req.url || '');
  if (
    !match ||
    !(
      (match[1] === 'upload' && req.method === 'POST') ||
      (match[1] === 'download' && req.method === 'GET')
    )
  )
    return false;
  if (transfers >= 1) {
    res.writeHead(429).end();
    return true;
  }
  transfers++;
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const [s] = await rows('SELECT engine_uuid FROM servers WHERE id=? AND deleted_at IS NULL', [
      match[2],
    ]);
    if (!s?.engine_uuid) {
      res.writeHead(404).end();
      return true;
    }
    if (match[1] === 'upload') {
      const [upload] = await rows(
        "SELECT id FROM server_uploads WHERE id=? AND server_id=? AND state='receiving' AND expires_at>UTC_TIMESTAMP(3)",
        [match[3], match[2]],
      );
      if (!upload) {
        res.writeHead(404).end();
        return true;
      }
    }
    child = spawn(
      'sudo',
      [
        '-n',
        '/usr/local/sbin/phirmy-management',
        'world-' + match[1] + ':' + match[3],
        s.engine_uuid,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const active = child;
    child.stderr!.resume();
    const timeout = setTimeout(() => active.kill('SIGKILL'), 180000);
    const finished = new Promise<number | null>((resolve, reject) => {
      active.once('error', reject);
      active.once('close', (code) => {
        clearTimeout(timeout);
        resolve(code);
      });
    });
    finished.catch(() => {});
    res.on('close', () => {
      if (!active.killed) active.kill('SIGTERM');
    });
    if (match[1] === 'upload') {
      let result = '';
      child.stdout!.on('data', (data) => {
        result += data;
        if (result.length > 4096) active.kill('SIGKILL');
      });
      await pipeline(req, child.stdin!);
      if ((await finished) !== 0) throw new Error('World upload failed');
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(result);
    } else {
      child.stdin!.end();
      const output = child.stdout![Symbol.asyncIterator]();
      const first = await output.next();
      if (first.done) {
        await finished;
        throw new Error('World export unavailable');
      }
      res.writeHead(200, { 'Content-Type': 'application/zip' });
      await pipeline(
        Readable.from(
          (async function* () {
            yield first.value;
            for await (const chunk of { [Symbol.asyncIterator]: () => output }) yield chunk;
            if ((await finished) !== 0) throw new Error('World export interrupted');
          })(),
        ),
        res,
      );
    }
  } catch {
    child?.kill('SIGTERM');
    if (!res.headersSent && !res.writableEnded) res.writeHead(400).end();
    else if (!res.writableEnded) res.destroy();
  } finally {
    transfers--;
  }
  return true;
}
