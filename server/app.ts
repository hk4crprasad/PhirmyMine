import Fastify, { type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { Redis } from 'ioredis';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { sendEmail } from './email.ts';
import { queueEmail } from './notifications.ts';
import { Readable } from 'node:stream';
import { consoleLines, consoleState } from './events.ts';
import { settingsSchema, settingsDefaults, software } from './settings.ts';
import { advancedProperties, supportsAdvancedProperty } from './property-fields.ts';
import { z, ZodError } from 'zod';
import { config } from './config.ts';
import { authorizedServer, serverPermissions } from './access.ts';
import { addressSlug, publicAddress, registerAddresses } from './addresses.ts';
import { registerLive, acquireLive, cursorPattern } from './live.ts';
import { registerManagement } from './management.ts';
import { registerCatalog, runtimeOf } from './catalog/routes.ts';
import { defaultRuntime, resolveRuntime, softwareIds } from './catalog/software.ts';
import { db, rows, exec, transaction } from './db.ts';

export const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const same = (a: string, b: string) =>
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
type User = {
  id: string;
  email: string;
  name: string;
  role: string;
  invited_at: unknown;
  suspended: boolean;
};
declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
    session: { csrf: string } | null;
  }
}
function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode: status });
}
export function makeApp({ testing = false } = {}) {
  const app = Fastify({
    logger: !testing,
    disableRequestLogging: true,
    trustProxy: '127.0.0.1',
    bodyLimit: 16384,
  });
  app.decorateRequest('user', null);
  app.decorateRequest('session', null);
  app.register(cookie);
  app.register(cors, {
    origin: config.dashboard,
    credentials: true,
    allowedHeaders: ['content-type', 'x-csrf-token', 'idempotency-key', 'last-event-id'],
  });
  app.register(helmet, { contentSecurityPolicy: false });
  let redis: Redis | undefined;
  if (!testing) {
    redis = new Redis({
      host: '127.0.0.1',
      port: 6379,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    redis.on('error', () => app.log.warn('Rate-limit store unavailable'));
  }
  app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
    ...(redis ? { redis } : {}),
    skipOnError: false,
  });
  app.addHook('onClose', async () => {
    await redis?.quit();
  });
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'OPTIONS') return;
    if (req.url.startsWith('/health/')) return;
    const raw = req.cookies[config.cookie];
    if (raw) {
      const found = await rows(
        'SELECT u.*,s.csrf FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>UTC_TIMESTAMP(3)',
        [hash(raw)],
      );
      if (found[0] && !found[0].suspended) {
        req.user = found[0];
        req.session = { csrf: found[0].csrf };
      }
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      if (req.headers.origin !== config.dashboard) fail(403, 'Request origin is not permitted');
      if (!req.user || !req.session) fail(401, 'Sign in to continue');
      if (!same(String(req.headers['x-csrf-token'] || ''), req.session.csrf))
        fail(403, 'Refresh your session and try again');
    }
    reply.header('Cache-Control', 'no-store');
  });
  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({ error: 'This endpoint does not exist' }),
  );
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof ZodError)
      return reply.code(400).send({
        error: 'Check the submitted values',
        fields: error.issues.map((i) => i.path.join('.')),
      });
    const e = error as Error & { statusCode?: number };
    if (req.url.startsWith('/v1/auth/google/callback'))
      return reply.redirect(config.dashboard + '/?authError=signin');
    if (!e.statusCode || e.statusCode >= 500)
      app.log.error({ name: e.name, path: req.url.split('?')[0] }, 'Request failed');
    return reply.code(e.statusCode && e.statusCode < 500 ? e.statusCode : 503).send({
      error:
        e.statusCode && e.statusCode < 500
          ? e.message
          : 'The service is temporarily unavailable. Please try again.',
    });
  });
  function user(req: FastifyRequest, invited = true): User {
    if (!req.user) fail(401, 'Sign in to continue');
    if (invited && req.user.role !== 'admin' && !req.user.invited_at)
      fail(403, 'An invitation is required');
    return req.user;
  }
  function admin(req: FastifyRequest) {
    const u = user(req);
    if (u.role !== 'admin') fail(403, 'Administrator access required');
    return u;
  }
  async function owned(req: FastifyRequest) {
    const u = user(req);
    return authorizedServer(req, u.id);
  }
  async function visible(s: any) {
    const [operation] = await rows(
      "SELECT id,kind,status,phase,progress,created_at,dispatched_at,payload FROM operations WHERE server_id=? AND status IN ('pending','dispatched') ORDER BY created_at LIMIT 1",
      [s.id],
    );
    const [position] =
      operation?.status === 'pending'
        ? await rows(
            "SELECT COUNT(*) AS position FROM queue_entries q JOIN operations o ON o.id=q.operation_id JOIN queue_entries me ON me.operation_id=? WHERE (o.kind='provision')=? AND (q.created_at<me.created_at OR (q.created_at=me.created_at AND q.server_id<=me.server_id))",
            [operation.id, operation.kind === 'provision'],
          )
        : [];
    const address = await publicAddress(s.id);
    const { payload, ...publicOperation } = operation || {};
    const target = (typeof payload === 'string' ? JSON.parse(payload) : payload)?.runtime;
    return {
      id: s.id,
      address,
      permissions: s.permissions || [],
      isOwner: s.isOwner ?? true,
      name: s.name,
      state: s.state,
      desired: s.desired,
      javaAddress: address?.state === 'ready' ? address.hostname : null,
      bedrockHost: address?.state === 'ready' ? address.hostname : null,
      bedrockPort: s.bedrock_port,
      players: s.players,
      memoryBytes: Number(s.memory_bytes),
      memoryLimitMiB: s.memory_mb,
      cpuLimitPercent: s.cpu,
      diskLimitMiB: s.disk_mb,
      startedAt: s.state === 'running' ? s.started_at : null,
      error: s.last_error,
      settings: {
        ...settingsDefaults,
        ...(typeof s.settings === 'string' ? JSON.parse(s.settings) : s.settings),
      },
      software: {
        ...software,
        name: runtimeOf(s).label,
        version: runtimeOf(s).version,
        build: runtimeOf(s).build,
        java: runtimeOf(s).java,
        edition:
          runtimeOf(s).software === 'crossplay'
            ? 'Java + Bedrock crossplay'
            : runtimeOf(s).edition === 'bedrock'
              ? 'Bedrock Edition'
              : 'Java Edition',
      },
      runtime: {
        software: runtimeOf(s).software,
        version: runtimeOf(s).version,
        build: runtimeOf(s).build,
        edition: runtimeOf(s).edition,
        modernPvp: runtimeOf(s).modernPvp,
      },
      operation: operation ? publicOperation : null,
      targetSoftware: target ? { name: target.label, version: target.version } : null,
      queuePosition: Number(position?.position) || null,
    };
  }
  async function audit(actor: string, action: string, server: string | null = null) {
    await exec('INSERT INTO audit_events(actor_id,server_id,action) VALUES (?,?,?)', [
      actor,
      server,
      action,
    ]);
  }
  registerLive(app, visible);
  registerCatalog(app, { owned, user, audit, testing });
  registerAddresses(app, { owned, user, audit, testing });
  registerManagement(app, { owned, user, audit, testing });
  app.get('/health/live', async () => ({ ok: true }));
  app.get('/health/ready', async () => {
    await rows('SELECT 1');
    return { ok: true };
  });
  app.get('/v1/status', async (req, reply) => {
    if (req.headers.origin === 'https://mine.phirmy.com') {
      reply
        .header('Access-Control-Allow-Origin', 'https://mine.phirmy.com')
        .header('Vary', 'Origin');
    }
    const [node] = await rows('SELECT maintenance,max_slots,backup_active FROM nodes WHERE id=1');
    const [active] = await rows(
      'SELECT COUNT(*) AS n FROM servers WHERE reservation=TRUE AND deleted_at IS NULL',
    );
    const [queued] = await rows('SELECT COUNT(*) AS n FROM queue_entries');
    return {
      maintenance: !!(node.maintenance || node.backup_active),
      slots: node.max_slots,
      active: Number(active.n),
      queued: Number(queued.n),
      beta: true,
    };
  });
  app.get('/v1/auth/session', async (req) => ({
    user: req.user
      ? {
          id: req.user.id,
          name: req.user.name,
          email: req.user.email,
          role: req.user.role,
          invited: !!req.user.invited_at || req.user.role === 'admin',
        }
      : null,
    csrf: req.session?.csrf || null,
  }));
  app.get('/v1/auth/google', async (req, reply) => {
    if (!config.googleId || !config.googleSecret) fail(503, 'Google login is being configured');
    const state = token(),
      verifier = token(),
      nonce = token();
    await exec(
      'INSERT INTO oauth_flows(state_hash,verifier,nonce,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE))',
      [hash(state), verifier, nonce],
    );
    reply.setCookie('__Host-phirmy-oauth', state, {
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 600,
    });
    const q = new URLSearchParams({
      client_id: config.googleId,
      redirect_uri: config.callback,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return reply.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q);
  });
  app.get('/v1/auth/google/callback', async (req, reply) => {
    const q = z
      .object({ state: z.string().min(32).max(128), code: z.string().min(1).max(4096) })
      .parse(req.query);
    if (!same(q.state, req.cookies['__Host-phirmy-oauth'] || ''))
      fail(400, 'Login expired. Please sign in again.');
    const flow = await transaction(async (c) => {
      const [f] = await rows(
        'SELECT * FROM oauth_flows WHERE state_hash=? AND expires_at>UTC_TIMESTAMP(3) FOR UPDATE',
        [hash(q.state)],
        c,
      );
      if (!f) fail(400, 'Login expired. Please sign in again.');
      await exec('DELETE FROM oauth_flows WHERE state_hash=?', [hash(q.state)], c);
      return f;
    });
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: config.googleId,
        client_secret: config.googleSecret,
        code: q.code,
        code_verifier: flow.verifier,
        redirect_uri: config.callback,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    if (!response.ok) fail(400, 'Google login could not be completed. Please try again.');
    const tokens = (await response.json()) as any;
    const { payload } = await jwtVerify(tokens.id_token, jwks, {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience: config.googleId,
    });
    if (
      payload.nonce !== flow.nonce ||
      payload.email_verified !== true ||
      typeof payload.email !== 'string' ||
      !payload.sub
    )
      fail(403, 'A verified Google account is required');
    const email = payload.email.toLowerCase(),
      role = email === config.admin ? 'admin' : 'user';
    let [u] = await rows('SELECT * FROM users WHERE google_sub=?', [payload.sub]);
    if (!u) {
      await exec(
        'INSERT INTO users(id,google_sub,email,name,role,invited_at) VALUES (?,?,?,?,?,?)',
        [
          randomUUID(),
          payload.sub,
          email,
          String(payload.name || email).slice(0, 120),
          role,
          role === 'admin' ? new Date() : null,
        ],
      );
      [u] = await rows('SELECT * FROM users WHERE google_sub=?', [payload.sub]);
    }
    if (u.suspended) fail(403, 'This account is suspended');
    const session = token(),
      csrf = token();
    await exec(
      'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 7 DAY))',
      [hash(session), u.id, csrf],
    );
    reply.clearCookie('__Host-phirmy-oauth', { path: '/' });
    reply.setCookie(config.cookie, session, {
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 604800,
    });
    return reply.redirect(config.dashboard + '/');
  });
  app.post('/v1/auth/logout', async (req, reply) => {
    await exec('DELETE FROM sessions WHERE token_hash=?', [hash(req.cookies[config.cookie] || '')]);
    reply.clearCookie(config.cookie, { path: '/' });
    return { ok: true };
  });
  app.post('/v1/invites/redeem', async (req) => {
    const u = user(req, false),
      body = z.object({ token: z.string().min(20).max(128) }).parse(req.body);
    await transaction(async (c) => {
      const [invite] = await rows(
        'SELECT * FROM invitations WHERE token_hash=? AND email=? AND redeemed_at IS NULL AND expires_at>UTC_TIMESTAMP(3) FOR UPDATE',
        [hash(body.token), u.email],
        c,
      );
      if (!invite)
        fail(400, 'This invitation is invalid, expired, or belongs to a different account');
      await exec('UPDATE invitations SET redeemed_at=UTC_TIMESTAMP(3) WHERE id=?', [invite.id], c);
      await exec('UPDATE users SET invited_at=UTC_TIMESTAMP(3) WHERE id=?', [u.id], c);
    });
    await audit(u.id, 'invite.redeem');
    await queueEmail(u.id, 'welcome', {}, 'welcome:' + u.id);
    return { ok: true };
  });
  app.get('/v1/servers', async (req) => {
    const u = user(req);
    const result = await rows(
      'SELECT s.* FROM servers s JOIN users owner ON owner.id=s.owner_id LEFT JOIN server_access a ON a.server_id=s.id AND a.user_id=? WHERE (s.owner_id=? OR a.user_id IS NOT NULL) AND s.deleted_at IS NULL AND owner.suspended=FALSE ORDER BY (s.owner_id=?) DESC,s.created_at',
      [u.id, u.id, u.id],
    );
    return {
      servers: await Promise.all(
        result.map(async (s) =>
          visible({
            ...s,
            permissions: await serverPermissions(s, u.id),
            isOwner: s.owner_id === u.id,
          }),
        ),
      ),
    };
  });
  app.get('/v1/servers/:id', async (req) => visible(await owned(req)));
  app.get('/v1/addresses/availability', async (req) => {
    user(req);
    const slug = addressSlug(z.object({ slug: z.string() }).parse(req.query).slug);
    const [entry] = await rows('SELECT slug FROM server_addresses WHERE slug=?', [slug]);
    return { slug, hostname: slug + '.mc.phirmy.com', available: !entry };
  });
  app.post('/v1/servers', async (req, reply) => {
    const u = user(req),
      body = z
        .object({
          name: z
            .string()
            .trim()
            .min(3)
            .max(40)
            .regex(/^[\p{L}\p{N} _-]+$/u),
          acceptEula: z.literal(true),
          addressSlug: z.string(),
          software: z
            .object({
              id: z.enum(softwareIds),
              version: z.string().max(100),
              build: z.string().max(100),
            })
            .strict()
            .optional(),
        })
        .strict()
        .parse(req.body);
    const slug = addressSlug(body.addressSlug);
    const selection = body.software;
    if (
      selection?.id === 'crossplay' &&
      (selection.version !== defaultRuntime.version || selection.build !== defaultRuntime.build)
    )
      fail(400, 'Choose the current managed crossplay build');
    if (
      selection &&
      selection.id !== 'crossplay' &&
      !testing &&
      process.env.CATALOG_VERIFIED !== 'true'
    )
      fail(503, 'Software installation is temporarily unavailable');
    const runtime =
      selection && selection.id !== 'crossplay'
        ? await resolveRuntime(selection.id, selection.version, selection.build)
        : undefined;
    const id = await transaction(async (c) => {
      const [node] = await rows('SELECT * FROM nodes WHERE id=1 FOR UPDATE', [], c);
      if (node.maintenance || node.backup_active)
        fail(503, 'Hosting is in maintenance. Please try again later.');
      if (
        (await rows('SELECT id FROM servers WHERE owner_id=? AND deleted_at IS NULL', [u.id], c))
          .length
      )
        fail(409, 'Your account already has a server');
      if ((await rows('SELECT slug FROM server_addresses WHERE slug=?', [slug], c)).length)
        fail(409, 'That address is already taken; choose another name');
      const servers = await rows(
        "SELECT java_port,bedrock_port FROM servers s WHERE deleted_at IS NULL OR deleted_at>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 20 MINUTE) OR EXISTS (SELECT 1 FROM server_addresses a WHERE a.server_id=s.id AND a.state<>'removed')",
        [],
        c,
      );
      if (servers.length >= 12) fail(409, 'All beta server spaces are occupied');
      const slot = Array.from({ length: 12 }, (_, i) => i).find(
        (i) => !servers.some((s) => s.java_port === 25565 + i),
      );
      if (slot === undefined) fail(409, 'No server space is available');
      const serverId = randomUUID(),
        operationId = randomUUID();
      await exec(
        'INSERT INTO servers(id,owner_id,name,java_port,bedrock_port) VALUES (?,?,?,?,?)',
        [serverId, u.id, body.name, 25565 + slot, 19132 + slot],
        c,
      );
      await exec('INSERT INTO server_addresses(slug,server_id) VALUES (?,?)', [slug, serverId], c);
      await exec(
        'INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,payload) VALUES (?,?,?,?,?,?)',
        [
          operationId,
          serverId,
          u.id,
          'provision',
          'provision:' + serverId,
          JSON.stringify({ runtime }),
        ],
        c,
      );
      await exec(
        'INSERT INTO queue_entries(server_id,operation_id) VALUES (?,?)',
        [serverId, operationId],
        c,
      );
      return serverId;
    });
    await audit(u.id, 'server.create', id);
    return reply.code(202).send({ id });
  });
  for (const kind of [
    'start',
    'stop',
    'restart',
    'delete',
    'settings',
    'command',
    'backup',
    'restore',
  ]) {
    app.post('/v1/servers/:id/' + kind, async (req, reply) => {
      const s = await owned(req),
        u = user(req);
      const key = z.string().min(16).max(80).parse(req.headers['idempotency-key']);
      let payload: any = {};
      if (kind === 'restart' && !s.permissions.includes('start'))
        fail(403, 'Restart also requires start permission');
      if (kind === 'settings') payload = settingsSchema.parse(req.body);
      const changesIdentity = kind === 'settings' && Object.hasOwn(payload, 'online-mode');
      const operationKind = changesIdentity ? 'identity' : kind;
      if (changesIdentity) {
        if (!s.isOwner) fail(403, 'Only the server owner can change Java account verification');
        if (!payload.confirmIdentityChange)
          fail(400, 'Confirm the change to Java player identity before saving');
      }
      delete payload.confirmIdentityChange;
      if (kind === 'delete') payload = z.object({ confirmName: z.literal(s.name) }).parse(req.body);
      if (kind === 'command')
        payload = z
          .object({
            action: z.enum(['say', 'raw', 'whitelist-add', 'whitelist-remove', 'op', 'deop']),
            value: z
              .string()
              .min(1)
              .max(500)
              .regex(/^[^\r\n\u0000]*$/),
          })
          .parse(req.body);
      if (kind === 'restore')
        payload = z
          .object({ backupId: z.string().uuid(), confirmName: z.literal(s.name) })
          .parse(req.body);
      const id = await transaction(async (c) => {
        const [locked] = await rows('SELECT * FROM servers WHERE id=? FOR UPDATE', [s.id], c);
        const [existing] = await rows(
          'SELECT * FROM operations WHERE actor_id=? AND idempotency_key=?',
          [u.id, key],
          c,
        );
        if (existing) {
          if (
            existing.server_id !== s.id ||
            existing.kind !== operationKind ||
            JSON.stringify(
              typeof existing.payload === 'string'
                ? JSON.parse(existing.payload)
                : existing.payload,
            ) !== JSON.stringify(payload)
          )
            fail(409, 'Idempotency key was already used for a different operation');
          return existing.id;
        }
        if (kind === 'restore') {
          const [saved] = await rows(
            'SELECT runtime,status FROM backups WHERE id=? AND server_id=?',
            [payload.backupId, s.id],
            c,
          );
          if (!saved) fail(404, 'Backup not found');
          if (saved.status !== 'ready') fail(409, 'Backup is not ready to restore');
          const previous = saved.runtime
            ? typeof saved.runtime === 'string'
              ? JSON.parse(saved.runtime)
              : saved.runtime
            : { software: 'crossplay', version: '26.3' };
          if (
            previous.software !== runtimeOf(locked).software ||
            previous.version !== runtimeOf(locked).version
          )
            fail(
              409,
              'This world backup belongs to different software. Use its complete recovery checkpoint instead.',
            );
        }
        if (kind === 'start' && locked.reservation)
          fail(409, 'Reserved capacity needs operator verification');
        if (kind === 'restart' && locked.state !== 'running')
          fail(409, 'The server must be running to restart');
        if (kind === 'start' && locked.state === 'queued') fail(409, 'Server is already queued');
        if (kind === 'start' && !['offline', 'queued'].includes(locked.state))
          fail(409, 'Server must be offline before starting');
        if (kind === 'start') {
          const [failedSetup] = await rows(
            "SELECT initial.id FROM operations initial WHERE initial.server_id=? AND initial.kind='software' AND initial.status='failed' AND initial.idempotency_key LIKE 'initial-software:%' AND NOT EXISTS (SELECT 1 FROM operations recovered WHERE recovered.server_id=initial.server_id AND recovered.kind IN ('software','rollback') AND recovered.status='done' AND recovered.created_at>initial.created_at) LIMIT 1",
            [s.id],
            c,
          );
          if (failedSetup)
            fail(409, 'Install server software or restore a checkpoint before starting');
        }
        if (kind === 'settings') {
          const runtime = runtimeOf(locked);
          if (changesIdentity) {
            if (locked.owner_id !== u.id)
              fail(403, 'Only the server owner can change Java account verification');
            if (runtime.edition !== 'java') fail(400, 'This option applies to Java Edition only');
            if (locked.reservation) fail(409, 'Reserved capacity needs operator verification');
          }
          const saved =
            typeof locked.settings === 'string' ? JSON.parse(locked.settings) : locked.settings;
          const advanced = Object.keys(payload).filter((key) =>
            Object.hasOwn(advancedProperties, key),
          );
          if (
            runtime.edition === 'bedrock' &&
            (advanced.length ||
              'allow-flight' in payload ||
              'spawn-protection' in payload ||
              (payload['view-distance'] !== undefined && payload['view-distance'] !== 6) ||
              (payload['simulation-distance'] !== undefined &&
                payload['simulation-distance'] !== 4))
          )
            fail(
              400,
              'Native Bedrock uses view distance 6 and tick distance 4 on this node; Java-only settings are unavailable.',
            );
          const unsupported = advanced.find(
            (key) => !supportsAdvancedProperty(key, runtime.version, saved ?? {}),
          );
          if (unsupported) fail(400, unsupported + ' is unavailable on this Minecraft version.');
        }
        if (['settings', 'restore'].includes(kind) && locked.state !== 'offline')
          fail(409, 'Stop the server before making this change');
        if (kind === 'command' && locked.state !== 'running') fail(409, 'Server is not running');
        if (kind === 'backup' && locked.state !== 'offline')
          fail(409, 'Stop the server for a consistent backup');
        if (
          (
            await rows(
              "SELECT id FROM operations WHERE server_id=? AND status IN ('pending','dispatched') AND kind<>'start' AND (?=FALSE OR kind<>'restart')",
              [s.id, ['stop', 'delete'].includes(kind)],
              c,
            )
          ).length
        )
          fail(409, 'Another operation is in progress');
        if (kind === 'start' || kind === 'restart') {
          const [rate] = await rows(
            "SELECT COUNT(*) AS n FROM operations WHERE actor_id=? AND kind IN ('start','restart') AND created_at>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 HOUR)",
            [u.id],
            c,
          );
          if (Number(rate.n) >= 10) fail(429, 'Please wait before requesting another start');
        }
        const [backupGate] = await rows('SELECT backup_active FROM nodes WHERE id=1', [], c);
        if (backupGate.backup_active && kind !== 'stop')
          fail(503, 'A coordinated backup is in progress');
        const operationId = randomUUID();
        await exec(
          'INSERT INTO operations(id,server_id,actor_id,kind,idempotency_key,payload) VALUES (?,?,?,?,?,?)',
          [operationId, s.id, u.id, operationKind, key, JSON.stringify(payload)],
          c,
        );
        if (changesIdentity || ['start', 'backup', 'restore', 'restart'].includes(kind)) {
          const [node] = await rows(
            'SELECT maintenance,backup_active FROM nodes WHERE id=1',
            [],
            c,
          );
          if (node.maintenance || node.backup_active) fail(503, 'Hosting is in maintenance');
          if (kind === 'start')
            await exec("UPDATE servers SET desired='running',state='queued' WHERE id=?", [s.id], c);
          if (kind !== 'restart')
            await exec(
              'INSERT INTO queue_entries(server_id,operation_id) VALUES (?,?) ON DUPLICATE KEY UPDATE operation_id=VALUES(operation_id)',
              [s.id, operationId],
              c,
            );
          else await exec("UPDATE servers SET desired='running' WHERE id=?", [s.id], c);
        }
        if (kind === 'stop' || kind === 'delete') {
          await exec("UPDATE servers SET desired='offline' WHERE id=?", [s.id], c);
          await exec(
            "UPDATE operations SET status='done',finished_at=UTC_TIMESTAMP(3) WHERE server_id=? AND kind='start' AND status='pending'",
            [s.id],
            c,
          );
          await exec('DELETE FROM queue_entries WHERE server_id=?', [s.id], c);
          await exec(
            "UPDATE operations SET status='done',finished_at=UTC_TIMESTAMP(3) WHERE server_id=? AND kind='restart' AND status IN ('pending','dispatched')",
            [s.id],
            c,
          );
        }
        return operationId;
      });
      await audit(u.id, 'server.' + kind, s.id);
      return reply.code(202).send({ operationId: id });
    });
  }
  app.get('/v1/servers/:id/operations', async (req) => {
    const s = await owned(req);
    return {
      operations: await rows(
        "SELECT id,kind,status,error,created_at,CASE WHEN kind='stop' THEN COALESCE(JSON_UNQUOTE(JSON_EXTRACT(payload,'$.reason')),'requested') END AS stop_reason FROM operations WHERE server_id=? ORDER BY created_at DESC LIMIT 20",
        [s.id],
      ),
    };
  });
  app.get('/v1/servers/:id/backups', async (req) => {
    const s = await owned(req);
    return {
      backups: await rows(
        "SELECT id,status,created_at FROM backups WHERE server_id=? AND status<>'deleted' ORDER BY created_at DESC",
        [s.id],
      ),
    };
  });
  app.get('/v1/servers/:id/backups/:backupId/download', async (req, reply) => {
    const s = await owned(req);
    const id = z
      .string()
      .uuid()
      .parse((req.params as any).backupId);
    const [backup] = await rows(
      "SELECT id FROM backups WHERE id=? AND server_id=? AND status='ready'",
      [id, s.id],
    );
    if (!backup) fail(404, 'Backup not found');
    const abort = new AbortController();
    reply.raw.on('close', () => abort.abort());
    const response = await fetch('http://127.0.0.1:3101/download/' + s.id + '/' + id, {
      headers: { Authorization: 'Bearer ' + process.env.INTERNAL_CONTROL_SECRET },
      signal: abort.signal,
      redirect: 'error',
    });
    if (!response.ok || !response.body) fail(503, 'Backup download is temporarily unavailable');
    reply
      .header('Content-Type', 'application/gzip')
      .header('Content-Disposition', 'attachment; filename="phirmy-world-' + id + '.tar.gz"');
    return reply.send(Readable.fromWeb(response.body as any));
  });
  app.get('/v1/servers/:id/events', async (req, reply) => {
    const s = await owned(req),
      owner = req.user!.id;
    const release = acquireLive(owner);
    if (!release) fail(429, 'Too many live views');
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-store',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': config.dashboard,
      'Access-Control-Allow-Credentials': 'true',
      'X-Accel-Buffering': 'no',
    });
    let closed = false,
      last = String(req.headers['last-event-id'] || (req.query as any).after || '0-0');
    if (!cursorPattern.test(last)) last = '0-0';
    reply.raw.on('close', () => {
      closed = true;
      release();
    });
    try {
      for (let i = 0; i < 60 && !closed; i++) {
        const still = await rows(
          'SELECT u.suspended FROM sessions a JOIN users u ON u.id=a.user_id WHERE a.token_hash=? AND a.expires_at>UTC_TIMESTAMP(3)',
          [hash(req.cookies[config.cookie] || '')],
        );
        if (!still[0] || still[0].suspended) break;
        const current = await authorizedServer(req, owner).catch(() => null);
        if (!current) break;
        reply.raw.write('event: status\ndata: ' + JSON.stringify(await visible(current)) + '\n\n');
        reply.raw.write(
          'event: console\ndata: ' + JSON.stringify({ state: await consoleState(s.id) }) + '\n\n',
        );
        for (const entry of await consoleLines(s.id, last)) {
          last = entry.id;
          reply.raw.write(
            'id: ' + entry.id + '\nevent: log\ndata: ' + JSON.stringify(entry) + '\n\n',
          );
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, 5000);
          function done() {
            clearTimeout(timer);
            reply.raw.off('close', done);
            resolve();
          }
          reply.raw.once('close', done);
        });
      }
    } catch {
    } finally {
      release();
      reply.raw.end();
    }
  });
  app.get('/v1/admin/overview', async (req) => {
    admin(req);
    return {
      node: (await rows('SELECT * FROM nodes WHERE id=1'))[0],
      servers: await rows(
        'SELECT s.id,s.name,s.state,s.reservation,u.email FROM servers s JOIN users u ON u.id=s.owner_id WHERE s.deleted_at IS NULL',
      ),
      queue: await rows(
        'SELECT q.server_id,q.created_at,s.name FROM queue_entries q JOIN servers s ON s.id=q.server_id ORDER BY q.created_at',
      ),
      users: await rows('SELECT id,email,name,role,suspended,invited_at FROM users'),
      failedOperations: await rows(
        "SELECT o.id,o.kind,o.error,s.name FROM operations o JOIN servers s ON s.id=o.server_id WHERE o.status='failed' ORDER BY o.created_at",
      ),
      audit: await rows('SELECT action,created_at FROM audit_events ORDER BY id DESC LIMIT 30'),
    };
  });
  app.post('/v1/admin/maintenance', async (req) => {
    const u = admin(req);
    const body = z.object({ enabled: z.boolean() }).parse(req.body);
    if (!body.enabled && process.env.HOSTING_VERIFIED !== 'true')
      fail(503, 'Hosting admission awaits operator verification');
    const [node] = await rows('SELECT backup_active FROM nodes WHERE id=1');
    if (!body.enabled && node.backup_active) fail(409, 'A coordinated backup is in progress');
    await exec('UPDATE nodes SET maintenance=? WHERE id=1', [body.enabled]);
    await audit(u.id, 'maintenance.' + body.enabled);
    return { ok: true };
  });
  app.post('/v1/admin/operations/:id/retry', async (req) => {
    const u = admin(req),
      id = z
        .string()
        .uuid()
        .parse((req.params as any).id);
    const [op] = await rows("SELECT * FROM operations WHERE id=? AND status='failed'", [id]);
    if (!op) fail(404, 'Failed operation not found');
    if (op.kind === 'restore' && op.phase === 'uncertain')
      fail(409, 'Uncertain restore needs operator recovery verification');
    await transaction(async (c) => {
      const [node] = await rows('SELECT * FROM nodes WHERE id=1 FOR UPDATE', [], c);
      const [server] = await rows('SELECT * FROM servers WHERE id=? FOR UPDATE', [op.server_id], c);
      const [failed] = await rows(
        "SELECT * FROM operations WHERE id=? AND status='failed' FOR UPDATE",
        [id],
        c,
      );
      if (!failed || !server || server.deleted_at) fail(409, 'Operation is no longer retryable');
      const resource = [
        'start',
        'provision',
        'backup',
        'restore',
        'software',
        'addon',
        'config',
        'rollback',
        'manage',
      ].includes(failed.kind);
      if (resource) {
        if (node.maintenance || node.backup_active) fail(503, 'Hosting is in maintenance');
        if (server.reservation)
          fail(409, 'Reserved capacity needs operator engine verification before retry');
        if (failed.kind !== 'provision' && server.state !== 'offline')
          fail(409, 'Confirm the server is offline before retry');
        if (
          (
            await rows(
              "SELECT id FROM operations WHERE server_id=? AND id<>? AND status IN ('pending','dispatched')",
              [server.id, id],
              c,
            )
          ).length
        )
          fail(409, 'Another operation is in progress');
        await exec(
          'INSERT INTO queue_entries(server_id,operation_id) VALUES (?,?)',
          [server.id, id],
          c,
        );
        if (failed.kind === 'start')
          await exec(
            "UPDATE servers SET desired='running',state='queued' WHERE id=?",
            [server.id],
            c,
          );
      }
      await exec(
        "UPDATE operations SET status='pending',attempts=0,error=NULL WHERE id=?",
        [id],
        c,
      );
    });
    await audit(u.id, 'operation.retry', op.server_id);
    return { ok: true };
  });
  app.post('/v1/admin/suspend', async (req) => {
    const u = admin(req);
    const body = z.object({ userId: z.string().uuid(), suspended: z.boolean() }).parse(req.body);
    if (body.userId === u.id) fail(400, 'Cannot suspend your own administrator account');
    await exec("UPDATE users SET suspended=? WHERE id=? AND role<>'admin'", [
      body.suspended,
      body.userId,
    ]);
    await audit(u.id, 'user.suspend');
    return { ok: true };
  });
  app.post('/v1/admin/invites', async (req) => {
    const u = admin(req),
      body = z.object({ email: z.email().max(254) }).parse(req.body),
      raw = token(),
      id = randomUUID();
    await exec(
      'INSERT INTO invitations(id,token_hash,email,expires_at,created_by) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 7 DAY),?)',
      [id, hash(raw), body.email.toLowerCase(), u.id],
    );
    const link = config.dashboard + '/?invite=' + encodeURIComponent(raw);
    try {
      await sendEmail(body.email, 'invitation', { email: body.email, url: link });
    } catch {
      await exec('DELETE FROM invitations WHERE id=?', [id]);
      fail(503, 'Invitation email could not be sent. No active invitation was created.');
    }
    await audit(u.id, 'invite.create');
    return { ok: true };
  });
  return app;
}
