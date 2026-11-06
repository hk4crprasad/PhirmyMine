import { editablePath } from './file-policy.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { resolve4, resolveTxt } from 'node:dns/promises';
import { rows, exec, transaction } from './db.ts';
import { capabilities } from './access.ts';
import { consoleLines } from './events.ts';
import { isIP } from 'node:net';
import { javaProfile } from './players.ts';
export type ManagementAccess = {
  owned: (req: FastifyRequest) => Promise<any>;
  user: (req: FastifyRequest) => any;
  audit: (actor: string, action: string, server?: string) => Promise<void>;
  testing?: boolean;
};
export function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode: status });
}
export function registerManagement(app: FastifyInstance, access: ManagementAccess) {
  async function readGame(req: FastifyRequest, action: string, path?: string) {
    const s = await access.owned(req);
    const response = await fetch(
      'http://127.0.0.1:3101/manage/' +
        action +
        '/' +
        s.id +
        (path ? '?' + new URLSearchParams({ path }) : ''),
      {
        headers: { Authorization: 'Bearer ' + process.env.INTERNAL_CONTROL_SECRET },
        signal: AbortSignal.timeout(12000),
        redirect: 'error',
      },
    );
    if (response.status === 429)
      reject(503, 'The file service is busy. Please try again in a moment.');
    if (response.status === 404)
      reject(409, 'Server files are still being prepared. Please try again shortly.');
    if (!response.ok) reject(400, 'This location is unavailable or protected');
    return response.json();
  }
  app.get('/v1/servers/:id/files/tree', async (req) =>
    readGame(
      req,
      'tree',
      z
        .string()
        .max(240)
        .optional()
        .parse((req.query as any).path),
    ),
  );
  app.get('/v1/servers/:id/files/document', async (req) =>
    readGame(
      req,
      'document',
      z
        .string()
        .max(240)
        .parse((req.query as any).path),
    ),
  );
  app.get('/v1/servers/:id/worlds', async (req) => readGame(req, 'worlds'));
  app.get('/v1/servers/:id/players', async (req) => {
    const s = await access.owned(req);
    return { ...(await readGame(req, 'players')), state: s.state, onlineCount: s.players };
  });
  app.post('/v1/servers/:id/players', async (req, reply) => {
    if (!access.testing && process.env.MANAGEMENT_VERIFIED !== 'true')
      reject(503, 'Player management is awaiting administrator verification');
    const s = await access.owned(req),
      u = access.user(req),
      body = z
        .object({
          list: z.enum(['whitelist', 'operators', 'banned-players', 'banned-ips', 'kick']),
          action: z.enum(['add', 'remove']),
          name: z.string().trim().min(1).max(45),
          uuid: z
            .string()
            .regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i)
            .transform((value) => value.toLowerCase())
            .optional(),
          xuid: z
            .string()
            .regex(/^\d{10,20}$/)
            .optional(),
          reason: z
            .string()
            .max(120)
            .regex(/^[^\u0000-\u001f]*$/)
            .default(''),
        })
        .strict()
        .parse(req.body);
    const rt = typeof s.runtime === 'string' ? JSON.parse(s.runtime) : s.runtime,
      native = rt?.edition === 'bedrock';
    if (native && body.list.startsWith('banned'))
      reject(400, 'Native Bedrock does not provide that ban list');
    let data: any = { ...body };
    if (body.list === 'banned-ips') {
      if (!isIP(body.name)) reject(400, 'Use a valid IPv4 or IPv6 address');
    } else if (native) {
      if (!/^[\p{L}\p{N} _.\-]{1,32}$/u.test(body.name))
        reject(400, 'Use a valid Bedrock player name');
      if (s.state === 'offline' && body.list === 'operators' && !body.xuid)
        reject(400, 'An Xbox XUID is required for offline Bedrock operator changes');
    } else {
      const settings = typeof s.settings === 'string' ? JSON.parse(s.settings) : s.settings;
      const profile =
        body.action === 'remove' && body.uuid
          ? { id: body.uuid, name: body.name }
          : await javaProfile(body.name, settings['online-mode'] !== false);
      data = { ...data, name: profile.name, uuid: profile.id };
    }
    if (s.state === 'running') {
      const key = z.string().min(16).max(80).parse(req.headers['idempotency-key']);
      const id = await transaction(async (c) => {
        const [node] = await rows(
          'SELECT maintenance,backup_active FROM nodes WHERE id=1 FOR UPDATE',
          [],
          c,
        );
        if (node.maintenance || node.backup_active) reject(503, 'Hosting is in maintenance');
        const [server] = await rows('SELECT state FROM servers WHERE id=? FOR UPDATE', [s.id], c);
        if (server.state !== 'running')
          reject(409, 'Server state changed; refresh the player list');
        const [existing] = await rows(
          'SELECT * FROM operations WHERE actor_id=? AND idempotency_key=?',
          [u.id, key],
          c,
        );
        if (existing) {
          if (
            existing.server_id !== s.id ||
            existing.kind !== 'player' ||
            JSON.stringify(
              typeof existing.payload === 'string'
                ? JSON.parse(existing.payload)
                : existing.payload,
            ) !== JSON.stringify(data)
          )
            reject(409, 'Idempotency key belongs to another action');
          return existing.id;
        }
        const id = randomUUID();
        await exec(
          'INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,payload) VALUES (?,?,?,?,?,?)',
          [id, s.id, u.id, 'player', key, JSON.stringify(data)],
          c,
        );
        return id;
      });
      await access.audit(u.id, 'player.' + body.list + '.' + body.action, s.id);
      return reply.code(202).send({ operationId: id });
    }
    if (body.list === 'kick') reject(409, 'The server must be running to kick a player');
    return reply.code(202).send(await enqueueManagement(req, access, 'player.update', data));
  });
  app.post('/v1/servers/:id/files/operate', { bodyLimit: 600 * 1024 }, async (req, reply) => {
    await access.owned(req);
    const body = z
      .discriminatedUnion('action', [
        z.object({
          action: z.literal('file.write'),
          path: z.string().max(240),
          content: z
            .string()
            .max(256 * 1024)
            .refine((v) => Buffer.byteLength(v) <= 256 * 1024 && !v.includes('\u0000')),
          expected: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
        }),
        z.object({ action: z.literal('file.delete'), path: z.string().max(240) }),
        z.object({
          action: z.literal('file.rename'),
          path: z.string().max(240),
          destination: z.string().max(240),
        }),
        z.object({ action: z.literal('folder.create'), path: z.string().max(240) }),
        z.object({ action: z.literal('folder.delete'), path: z.string().max(240) }),
      ])
      .parse(req.body);
    const paths = [body.path, ...('destination' in body ? [body.destination] : [])];
    if (paths.some((path) => !editablePath(path, body.action.startsWith('folder.'))))
      reject(400, 'Only editable game configuration paths can be changed here');
    if (body.action === 'file.write' && /\.(json|mcmeta)$/i.test(body.path)) {
      try {
        JSON.parse(body.content);
      } catch {
        reject(400, 'JSON configuration is invalid');
      }
    }
    const { action, ...data } = body;
    return reply.code(202).send(await enqueueManagement(req, access, action, data));
  });
  app.post('/v1/servers/:id/worlds/generate', async (req, reply) => {
    const s = await access.owned(req);
    const body = z
      .object({
        confirmName: z.literal(s.name),
        seed: z
          .string()
          .max(64)
          .regex(/^[^\u0000-\u001f]*$/)
          .default(''),
        type: z
          .enum(['normal', 'flat', 'large_biomes', 'amplified', 'single_biome_surface'])
          .default('normal'),
        structures: z.boolean().default(true),
        hardcore: z.boolean().default(false),
        generator: z.record(z.string(), z.unknown()).default({}),
      })
      .strict()
      .parse(req.body);
    if (JSON.stringify(body.generator).length > 8192)
      reject(400, 'Generator settings exceed 8 KiB');
    if (
      (typeof s.runtime === 'string' ? JSON.parse(s.runtime) : s.runtime)?.edition === 'bedrock' &&
      body.type !== 'normal'
    )
      reject(400, 'This native Bedrock world type is unavailable');
    return reply.code(202).send(await enqueueManagement(req, access, 'world.generate', body));
  });
  app.get('/v1/servers/:id/access', async (req) => {
    const s = await access.owned(req);
    if (s.owner_id !== access.user(req).id)
      reject(403, 'Only the server owner can manage shared access');
    return {
      capabilities: capabilities.filter((x) => !['view', 'access', 'delete'].includes(x)),
      members: await rows(
        'SELECT a.user_id,a.permissions,a.created_at,u.email,u.name FROM server_access a JOIN users u ON u.id=a.user_id WHERE a.server_id=?',
        [s.id],
      ),
    };
  });
  app.post('/v1/servers/:id/access', async (req) => {
    const s = await access.owned(req),
      u = access.user(req);
    if (s.owner_id !== u.id) reject(403, 'Only the server owner can grant access');
    const body = z
      .object({
        email: z
          .string()
          .email()
          .max(254)
          .transform((v) => v.toLowerCase()),
        permissions: z.array(z.enum(capabilities)).max(capabilities.length),
      })
      .strict()
      .parse(req.body);
    if (body.permissions.some((p) => ['access', 'delete'].includes(p)))
      reject(400, 'Ownership and access management cannot be delegated');
    const [member] = await rows(
      'SELECT id FROM users WHERE email=? AND invited_at IS NOT NULL AND suspended=FALSE',
      [body.email],
    );
    if (!member) reject(404, 'That account must sign in and receive a beta invitation first');
    if (member.id === u.id) reject(400, 'The owner already has full access');
    await exec(
      'INSERT INTO server_access(server_id,user_id,permissions,created_by) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE permissions=VALUES(permissions)',
      [s.id, member.id, JSON.stringify([...new Set(['view', ...body.permissions])]), u.id],
    );
    await access.audit(u.id, 'access.grant', s.id);
    return { ok: true };
  });
  app.delete('/v1/servers/:id/access/:userId', async (req) => {
    const s = await access.owned(req),
      u = access.user(req);
    if (s.owner_id !== u.id) reject(403, 'Only the server owner can revoke access');
    await exec('DELETE FROM server_access WHERE server_id=? AND user_id=?', [
      s.id,
      z
        .string()
        .uuid()
        .parse((req.params as any).userId),
    ]);
    await access.audit(u.id, 'access.revoke', s.id);
    return { ok: true };
  });
  app.get('/v1/servers/:id/logs', async (req, reply) => {
    const s = await access.owned(req),
      lines = await consoleLines(s.id);
    const query = z.object({ download: z.enum(['true', 'false']).optional() }).parse(req.query);
    const text = lines.map((v) => v.line).join('\n');
    if (query.download === 'true')
      return reply
        .header('Content-Type', 'text/plain; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="phirmy-latest.log"')
        .send(text);
    const patterns = [
      {
        id: 'oom',
        match: /outofmemory|out of memory|cannot allocate memory/i,
        message: 'The server exceeded available memory. Reduce content or choose a smaller pack.',
      },
      {
        id: 'dependency',
        match: /missing.*depend|requires.*version|incompatible mod|mod resolution/i,
        message: 'A mod or plugin dependency does not match this software/version.',
      },
      {
        id: 'eula',
        match: /agree to the eula|eula.*false/i,
        message: 'Minecraft did not find an accepted EULA.',
      },
      {
        id: 'port',
        match: /failed to bind|address already in use/i,
        message: 'The game could not bind its assigned port. Contact the operator.',
      },
      {
        id: 'disk',
        match: /no space left|disk quota exceeded/i,
        message: 'World storage is full. Export or remove unused data while stopped.',
      },
    ];
    return {
      lines,
      diagnostics: patterns
        .filter((v) => v.match.test(text))
        .map(({ id, message }) => ({ id, message })),
      scope: 'Latest 300 buffered lines; not a complete historical archive',
    };
  });
  app.get('/v1/servers/:id/domains', async (req) => {
    const s = await access.owned(req);
    const [domain] = await rows(
      'SELECT hostname,verified_at,verification_token FROM server_domains WHERE server_id=?',
      [s.id],
    );
    return {
      domain: domain || null,
      target: 'mc.phirmy.com',
      address: '4.240.114.186',
      javaPort: s.java_port,
      bedrockPort: s.bedrock_port,
    };
  });
  app.post('/v1/servers/:id/domains', async (req) => {
    const s = await access.owned(req),
      u = access.user(req),
      body = z
        .object({
          hostname: z
            .string()
            .trim()
            .toLowerCase()
            .max(253)
            .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
        })
        .strict()
        .parse(req.body);
    if (body.hostname === 'phirmy.com' || body.hostname.endsWith('.phirmy.com'))
      reject(400, 'Use a domain you control; Phirmy service names are reserved');
    await exec(
      'INSERT INTO server_domains(server_id,hostname,verification_token) VALUES (?,?,?) ON DUPLICATE KEY UPDATE hostname=VALUES(hostname),verification_token=VALUES(verification_token),verified_at=NULL',
      [s.id, body.hostname, randomUUID()],
    );
    await access.audit(u.id, 'domain.challenge', s.id);
    return { ok: true };
  });
  app.post('/v1/servers/:id/domains/verify', async (req) => {
    const s = await access.owned(req),
      u = access.user(req);
    const [domain] = await rows('SELECT * FROM server_domains WHERE server_id=?', [s.id]);
    if (!domain) reject(404, 'Create a domain verification challenge first');
    let addresses: string[] = [],
      txt: string[][] = [];
    try {
      [addresses, txt] = await Promise.all([
        resolve4(domain.hostname),
        resolveTxt('_phirmy.' + domain.hostname),
      ]);
    } catch {}
    if (
      !addresses.includes('4.240.114.186') ||
      !txt.some((v) => v.join('') === 'phirmy-verification=' + domain.verification_token)
    )
      reject(409, 'The A record and ownership TXT record must both match before verification');
    const existing = await rows(
      'SELECT server_id FROM server_domains WHERE verified_hostname=? AND server_id<>?',
      [domain.hostname, s.id],
    );
    if (existing.length) reject(409, 'This hostname is already verified for another server');
    await exec(
      'UPDATE server_domains SET verified_at=UTC_TIMESTAMP(3) WHERE server_id=? AND verification_token=?',
      [s.id, domain.verification_token],
    );
    await access.audit(u.id, 'domain.verify', s.id);
    return { ok: true };
  });
  app.delete('/v1/servers/:id/domains', async (req) => {
    const s = await access.owned(req);
    await exec('DELETE FROM server_domains WHERE server_id=?', [s.id]);
    return { ok: true };
  });
}

export async function enqueueManagement(
  req: FastifyRequest,
  access: ManagementAccess,
  action: string,
  data: any,
) {
  const s = await access.owned(req),
    u = access.user(req),
    key = z.string().min(16).max(80).parse(req.headers['idempotency-key']);
  if (!access.testing && process.env.MANAGEMENT_VERIFIED !== 'true')
    reject(503, 'New file and world controls are undergoing operator validation');
  const payload = { action, data };
  const id = await transaction(async (c) => {
    const [node] = await rows('SELECT * FROM nodes WHERE id=1 FOR UPDATE', [], c);
    const [server] = await rows('SELECT * FROM servers WHERE id=? FOR UPDATE', [s.id], c);
    const [existing] = await rows(
      'SELECT * FROM operations WHERE actor_id=? AND idempotency_key=?',
      [u.id, key],
      c,
    );
    if (existing) {
      const previous =
        typeof existing.payload === 'string' ? JSON.parse(existing.payload) : existing.payload;
      if (
        existing.server_id !== s.id ||
        existing.kind !== 'manage' ||
        JSON.stringify(previous.request) !== JSON.stringify(payload)
      )
        reject(409, 'Idempotency key belongs to another operation');
      return existing.id;
    }
    if (node.maintenance || node.backup_active) reject(503, 'Hosting is in maintenance');
    if (server.state !== 'offline' || server.reservation)
      reject(409, 'Stop the server and resolve reserved work before changing files or worlds');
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
      "SELECT COUNT(*) AS n FROM operations WHERE actor_id=? AND kind='manage' AND created_at>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 HOUR)",
      [u.id],
      c,
    );
    if (Number(rate.n) >= 20) reject(429, 'Please wait before changing more files or worlds');
    const id = randomUUID();
    const { runtimeHash } = await import('./catalog/routes.ts');
    await exec(
      'INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,payload) VALUES (?,?,?,?,?,?)',
      [
        id,
        s.id,
        u.id,
        'manage',
        key,
        JSON.stringify({ request: payload, ...payload, expectedRuntime: runtimeHash(server) }),
      ],
      c,
    );
    await exec('INSERT INTO queue_entries(server_id,operation_id) VALUES (?,?)', [s.id, id], c);
    return id;
  });
  await access.audit(u.id, 'manage.' + action, s.id);
  return { operationId: id };
}
