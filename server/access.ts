import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { rows } from './db.ts';
export const capabilities = [
  'view',
  'start',
  'stop',
  'console',
  'logs',
  'options',
  'software',
  'content',
  'players',
  'files',
  'worlds',
  'backups',
  'domains',
  'access',
  'delete',
] as const;
export type Capability = (typeof capabilities)[number];
export function requiredCapability(
  req: Pick<FastifyRequest, 'url' | 'method' | 'body'>,
): Capability {
  const path = req.url.split('?')[0].split('/').slice(4).join('/');
  if (path === 'access' || path.startsWith('access/')) return 'access';
  if (path === 'start') return 'start';
  if (['stop', 'restart'].includes(path)) return 'stop';
  if (path === 'delete') return 'delete';
  if (path === 'command') return 'console';
  if (path === 'events') return 'logs';
  if (path === 'settings' || path === 'preferences') return 'options';
  if (path === 'software' || path.startsWith('software/'))
    return req.method === 'GET' ? 'view' : 'software';
  if (path === 'modpacks/install') return 'software';
  if (path.startsWith('addons') || path.startsWith('modpacks')) return 'content';
  if (path.startsWith('files')) return 'files';
  if (path.startsWith('worlds')) return 'worlds';
  if (path.startsWith('players')) return 'players';
  if (path.startsWith('logs')) return 'logs';
  if (path.startsWith('address') || path.startsWith('domains')) return 'domains';
  if (path.startsWith('backups') || ['backup', 'restore'].includes(path)) return 'backups';
  if (path.startsWith('uploads')) return req.url.includes('kind=world') ? 'worlds' : 'content';
  return 'view';
}
export async function serverPermissions(server: any, userId: string): Promise<Capability[]> {
  if (server.owner_id === userId) return [...capabilities];
  const [entry] = await rows(
    'SELECT permissions FROM server_access WHERE server_id=? AND user_id=?',
    [server.id, userId],
  );
  return entry
    ? z
        .array(z.enum(capabilities))
        .parse(
          typeof entry.permissions === 'string' ? JSON.parse(entry.permissions) : entry.permissions,
        )
    : [];
}
export async function authorizedServer(
  req: FastifyRequest,
  userId: string,
  permission = requiredCapability(req),
) {
  const id = z
    .string()
    .uuid()
    .parse((req.params as any).id);
  const [server] = await rows(
    'SELECT s.* FROM servers s JOIN users owner ON owner.id=s.owner_id WHERE s.id=? AND s.deleted_at IS NULL AND owner.suspended=FALSE',
    [id],
  );
  if (!server) throw Object.assign(new Error('Server not found'), { statusCode: 404 });
  const permissions = await serverPermissions(server, userId);
  if (!permissions.includes('view'))
    throw Object.assign(new Error('Server not found'), { statusCode: 404 });
  if (
    !permissions.includes(permission) &&
    !(permission === 'logs' && permissions.includes('console'))
  )
    throw Object.assign(new Error('You do not have permission for this server action'), {
      statusCode: 403,
    });
  return { ...server, permissions, isOwner: server.owner_id === userId };
}
