import { managedBridgePath } from '../file-policy.ts';
import { contentSorts, contentCategories } from './filters.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolConnection } from 'mysql2/promise';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { rows, exec, transaction } from '../db.ts';
import {
  softwareOptions,
  softwareIds,
  defaultRuntime,
  versions,
  builds,
  resolveRuntime,
  type Runtime,
} from './software.ts';
import {
  searchContent,
  contentReleases,
  resolveContent,
  resolveUploadedJar,
  assertAddonAction,
  type Addon,
} from './content.ts';
import { searchPacks, packReleases, resolvePack } from './modpacks.ts';
export const parseJson = (value: any) => (typeof value === 'string' ? JSON.parse(value) : value);
export const runtimeOf = (server: any): Runtime => parseJson(server.runtime) || defaultRuntime;
export const runtimeHash = (server: any) =>
  createHash('sha256')
    .update(JSON.stringify(runtimeOf(server)))
    .digest('hex');
export async function installed(serverId: string, connection?: PoolConnection): Promise<Addon[]> {
  return (
    await rows(
      'SELECT metadata,enabled FROM server_addons WHERE server_id=?',
      [serverId],
      connection,
    )
  ).map((v) => ({ ...parseJson(v.metadata), enabled: !!v.enabled }));
}
function reject(code: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode: code });
}
export function registerCatalog(
  app: FastifyInstance,
  access: {
    owned: (r: FastifyRequest) => Promise<any>;
    user: (r: FastifyRequest) => any;
    audit: (actor: string, action: string, server?: string) => Promise<void>;
    testing?: boolean;
  },
) {
  app.get('/v1/catalog/software', async (req) => {
    access.user(req);
    return {
      software: softwareOptions,
      providers: [
        { id: 'modrinth', enabled: true },
        { id: 'hangar', enabled: false, reason: 'Secondary catalog integration is being verified' },
        {
          id: 'spiget',
          enabled: false,
          reason: 'Unverified external redirects are not installed automatically',
        },
        {
          id: 'curseforge',
          enabled: false,
          reason: 'Operator left CurseForge disabled; approved API key required',
        },
      ],
    };
  });
  app.get('/v1/catalog/:software/versions', async (req) => {
    access.user(req);
    const id = z.enum(softwareIds).parse((req.params as any).software);
    return { versions: await versions(id, (req.query as any).snapshots === 'true') };
  });
  app.get('/v1/catalog/:software/:version/builds', async (req) => {
    access.user(req);
    const p = req.params as any;
    return {
      builds: await builds(
        z.enum(softwareIds).parse(p.software),
        z.string().max(100).parse(p.version),
      ),
    };
  });
  app.get('/v1/servers/:id/software', async (req) => {
    const s = await access.owned(req);
    return {
      runtime: runtimeOf(s),
      installed: await installed(s.id),
      checkpoints: await rows(
        'SELECT operation_id,created_at,runtime FROM software_checkpoints WHERE server_id=? ORDER BY created_at DESC LIMIT 20',
        [s.id],
      ),
    };
  });
  app.get('/v1/servers/:id/addons/search', async (req) => {
    const s = await access.owned(req),
      query = z
        .object({
          q: z.string().max(100).default(''),
          offset: z.coerce.number().int().min(0).max(10000).default(0),
          sort: z.enum(contentSorts).optional(),
          category: z.enum(contentCategories).optional(),
          limit: z.coerce.number().int().min(1).max(20).optional(),
        })
        .parse(req.query);
    return searchContent(runtimeOf(s), query.q, query.offset, query);
  });
  app.get('/v1/servers/:id/addons/:project/versions', async (req) => {
    const s = await access.owned(req);
    return {
      versions: await contentReleases(
        runtimeOf(s),
        z
          .string()
          .max(100)
          .parse((req.params as any).project),
      ),
    };
  });
  app.post('/v1/servers/:id/addons/plan', async (req) => {
    const s = await access.owned(req),
      body = z
        .union([
          z.object({ versionId: z.string().max(100) }).strict(),
          z
            .object({
              sha512: z.string().regex(/^[a-f0-9]{128}$/),
              directory: z.enum(['mods', 'plugins']),
            })
            .strict(),
        ])
        .parse(req.body);
    const runtime = runtimeOf(s);
    const addons = await installed(s.id);
    const plan =
      'sha512' in body
        ? await resolveUploadedJar(runtime, body.sha512, body.directory, addons)
        : await resolveContent(runtime, body.versionId, addons);
    const id = randomUUID();
    await exec('DELETE FROM catalog_plans WHERE expires_at<UTC_TIMESTAMP(3)');
    await exec(
      'INSERT INTO catalog_plans(id,server_id,runtime_hash,payload,expires_at) VALUES (?,?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE))',
      [id, s.id, runtimeHash(s), JSON.stringify(plan)],
    );
    return {
      id,
      packages: plan.packages.map(({ files, ...item }) => item),
      warnings: plan.warnings,
      clientRequired: plan.clientRequired,
    };
  });
  async function submit(
    req: FastifyRequest,
    kind: string,
    request: any,
    data:
      | Record<string, unknown>
      | ((serverId: string, c: PoolConnection) => Promise<Record<string, unknown>>),
  ) {
    const s = await access.owned(req),
      u = access.user(req),
      key = z.string().min(16).max(80).parse(req.headers['idempotency-key']);
    if (!access.testing && process.env.CATALOG_VERIFIED !== 'true')
      reject(503, 'Software and content installs are undergoing operator validation.');
    const id = await transaction(async (c) => {
      const [node] = await rows('SELECT * FROM nodes WHERE id=1 FOR UPDATE', [], c);
      const [current] = await rows('SELECT * FROM servers WHERE id=? FOR UPDATE', [s.id], c);
      const [existing] = await rows(
        'SELECT * FROM operations WHERE actor_id=? AND idempotency_key=?',
        [u.id, key],
        c,
      );
      if (existing) {
        if (
          existing.server_id !== s.id ||
          existing.kind !== kind ||
          JSON.stringify(parseJson(existing.payload).request) !== JSON.stringify(request)
        )
          reject(409, 'Idempotency key belongs to another request');
        return existing.id;
      }
      if (node.maintenance || node.backup_active) reject(503, 'Hosting is in maintenance');
      if (current.state !== 'offline' || current.reservation)
        reject(
          409,
          'Stop the server and resolve any reserved operation before changing software or content',
        );
      if (runtimeHash(current) !== runtimeHash(s))
        reject(409, 'Software changed; refresh your selection');
      if (
        (
          await rows(
            "SELECT id FROM operations WHERE server_id=? AND status IN ('pending','dispatched')",
            [s.id],
            c,
          )
        ).length
      )
        reject(409, 'Another operation is in progress');
      const [rate] = await rows(
        "SELECT COUNT(*) AS n FROM operations WHERE actor_id=? AND kind IN ('software','addon','config','rollback') AND created_at>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 HOUR)",
        [u.id],
        c,
      );
      if (Number(rate.n) >= 20) reject(429, 'Please wait before making more content changes');
      const operation = randomUUID();
      const payload = typeof data === 'function' ? await data(s.id, c) : data;
      await exec(
        'INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,payload) VALUES (?,?,?,?,?,?)',
        [
          operation,
          s.id,
          u.id,
          kind,
          key,
          JSON.stringify({ request, ...payload, expectedRuntime: runtimeHash(s) }),
        ],
        c,
      );
      await exec(
        'INSERT INTO queue_entries(server_id,operation_id) VALUES (?,?)',
        [s.id, operation],
        c,
      );
      return operation;
    });
    await access.audit(u.id, 'server.' + kind, s.id);
    return { operationId: id };
  }
  app.get('/v1/servers/:id/modpacks/search', async (req) => {
    await access.owned(req);
    return searchPacks(
      z
        .string()
        .max(100)
        .parse((req.query as any).q || ''),
    );
  });
  app.get('/v1/servers/:id/modpacks/:project/versions', async (req) => {
    await access.owned(req);
    return {
      versions: await packReleases(
        z
          .string()
          .max(100)
          .parse((req.params as any).project),
      ),
    };
  });
  app.post('/v1/servers/:id/modpacks/plan', async (req) => {
    const s = await access.owned(req),
      body = z
        .object({ versionId: z.string().max(100) })
        .strict()
        .parse(req.body),
      plan = await resolvePack(body.versionId),
      id = randomUUID();
    await exec(
      'INSERT INTO catalog_plans(id,server_id,runtime_hash,payload,expires_at) VALUES (?,?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE))',
      [id, s.id, runtimeHash(s), JSON.stringify(plan)],
    );
    return { id, runtime: plan.runtime, pack: plan.pack, warnings: plan.warnings };
  });
  app.post('/v1/servers/:id/modpacks/install', async (req, reply) => {
    const s = await access.owned(req),
      body = z
        .object({
          planId: z.string().uuid(),
          confirmName: z.literal(s.name),
          acceptEula: z.literal(true),
        })
        .strict()
        .parse(req.body);
    const [plan] = await rows(
      'SELECT * FROM catalog_plans WHERE id=? AND server_id=? AND expires_at>UTC_TIMESTAMP(3)',
      [body.planId, s.id],
    );
    if (!plan || plan.runtime_hash !== runtimeHash(s) || !parseJson(plan.payload).pack)
      reject(409, 'Pack preview expired or software changed');
    return reply
      .code(202)
      .send(
        await submit(req, 'software', body, { ...parseJson(plan.payload), worldPolicy: 'fresh' }),
      );
  });
  app.get('/v1/servers/:id/files', async (req) => {
    const s = await access.owned(req),
      path = z
        .string()
        .max(240)
        .optional()
        .parse((req.query as any).path);
    const response = await fetch(
      'http://127.0.0.1:3101/files/' + s.id + (path ? '?' + new URLSearchParams({ path }) : ''),
      {
        headers: { Authorization: 'Bearer ' + process.env.INTERNAL_CONTROL_SECRET },
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      },
    );
    if (!response.ok) reject(400, 'Configuration file is unavailable');
    return response.json();
  });
  app.post('/v1/servers/:id/files', { bodyLimit: 600 * 1024 }, async (req, reply) => {
    await access.owned(req);
    const body = z
      .object({
        path: z
          .string()
          .max(240)
          .regex(/^(config|defaultconfigs|plugins)\//)
          .refine(
            (value) =>
              !value.includes('\\') &&
              !managedBridgePath(value) &&
              !value.split('/').some((part) => part === '..' || part === '.') &&
              /\.(json|yml|yaml|toml|properties|txt|cfg|conf)$/i.test(value),
          ),
        content: z
          .string()
          .max(256 * 1024)
          .refine(
            (value) =>
              Buffer.byteLength(value) <= 256 * 1024 &&
              !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value),
          ),
      })
      .strict()
      .parse(req.body);
    if (body.path.endsWith('.json')) {
      try {
        JSON.parse(body.content);
      } catch {
        reject(400, 'JSON configuration is invalid');
      }
    }
    return reply.code(202).send(await submit(req, 'config', body, { file: body }));
  });
  app.post('/v1/servers/:id/software', async (req, reply) => {
    const s = await access.owned(req),
      body = z
        .object({
          software: z.enum(softwareIds),
          version: z.string().max(100),
          build: z.string().max(100),
          worldPolicy: z.enum(['fresh', 'keep']),
          confirmName: z.literal(s.name),
          acceptEula: z.literal(true),
        })
        .strict()
        .parse(req.body);
    if (s.state !== 'offline' || s.reservation)
      reject(409, 'Stop the server before changing software');
    const runtime = await resolveRuntime(body.software, body.version, body.build);
    if (runtime.edition !== runtimeOf(s).edition && body.worldPolicy !== 'fresh')
      reject(
        409,
        'Changing Java/Bedrock edition requires a fresh world; your current world is checkpointed',
      );
    return reply
      .code(202)
      .send(await submit(req, 'software', body, { runtime, worldPolicy: body.worldPolicy }));
  });
  app.post('/v1/servers/:id/addons/install', async (req, reply) => {
    const s = await access.owned(req),
      body = z.object({ planId: z.string().uuid() }).strict().parse(req.body);
    const [plan] = await rows(
      'SELECT * FROM catalog_plans WHERE id=? AND server_id=? AND expires_at>UTC_TIMESTAMP(3)',
      [body.planId, s.id],
    );
    if (!plan || plan.runtime_hash !== runtimeHash(s))
      reject(
        409,
        'Installation preview expired or software changed. Review the dependencies again.',
      );
    return reply
      .code(202)
      .send(await submit(req, 'addon', body, { action: 'install', ...parseJson(plan.payload) }));
  });
  app.post('/v1/servers/:id/addons/manage', async (req, reply) => {
    const body = z
      .object({ projectId: z.string().max(100), action: z.enum(['remove', 'enable', 'disable']) })
      .strict()
      .parse(req.body);
    return reply.code(202).send(
      await submit(req, 'addon', body, async (serverId, c) => {
        const addons = await installed(serverId, c);
        const addon = addons.find((v) => v.projectId === body.projectId);
        if (!addon) reject(404, 'Installed project not found');
        assertAddonAction(body.action, addon, addons);
        return { action: body.action, addon };
      }),
    );
  });
  app.post('/v1/servers/:id/software/rollback', async (req, reply) => {
    const s = await access.owned(req),
      body = z
        .object({ checkpointId: z.string().uuid(), confirmName: z.literal(s.name) })
        .strict()
        .parse(req.body);
    const [checkpoint] = await rows(
      'SELECT * FROM software_checkpoints WHERE operation_id=? AND server_id=?',
      [body.checkpointId, s.id],
    );
    if (!checkpoint) reject(404, 'Recovery checkpoint not found');
    return reply.code(202).send(
      await submit(req, 'rollback', body, {
        snapshot: checkpoint.snapshot_id,
        runtime: parseJson(checkpoint.runtime),
        addons: parseJson(checkpoint.addons),
      }),
    );
  });
}
