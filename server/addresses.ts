import type { FastifyInstance } from 'fastify';
import { Resolver } from 'node:dns/promises';
const resolver = new Resolver({ timeout: 2500, tries: 1 });
import { z } from 'zod';
import { exec, rows, transaction } from './db.ts';
import { reject, type ManagementAccess } from './management.ts';

export const suffix = 'mc.phirmy.com';
const reserved = new Set([
  'admin',
  'api',
  'app',
  'apic',
  'appc',
  'panel',
  'node1',
  'www',
  'mail',
  'support',
  'status',
  'test',
  'localhost',
  'minecraft',
  'phirmy',
]);
export function addressSlug(value: unknown) {
  const slug = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/)
    .parse(value);
  if (reserved.has(slug)) reject(400, 'That address is reserved; choose another name');
  return slug;
}
export const addressHostname = (slug: string) => addressSlug(slug) + '.' + suffix;
export function addressRecords(slug: string, port: number) {
  const hostname = addressHostname(slug);
  if (!Number.isInteger(port) || port < 25565 || port > 25576)
    throw new Error('Invalid assigned game port');
  return [
    { type: 'A', name: hostname, content: '4.240.114.186', ttl: 300, proxied: false },
    {
      type: 'SRV',
      name: '_minecraft._tcp.' + hostname,
      ttl: 300,
      data: { priority: 0, weight: 5, port, target: suffix },
    },
  ];
}
export async function publicAddress(serverId: string) {
  const [entry] = await rows(
    "SELECT slug,state,error,verified_at FROM server_addresses WHERE server_id=? AND desired='present' ORDER BY created_at DESC LIMIT 1",
    [serverId],
  );
  return entry ? { ...entry, hostname: addressHostname(entry.slug) } : null;
}
export function registerAddresses(app: FastifyInstance, access: ManagementAccess) {
  app.get('/v1/servers/:id/address', async (req) => {
    const s = await access.owned(req),
      address = await publicAddress(s.id);
    return {
      address,
      javaPort: s.java_port,
      bedrockPort: s.bedrock_port,
      records: address ? addressRecords(address.slug, s.java_port) : [],
      automatic: process.env.DNS_AUTOMATION === 'true',
    };
  });
  app.post('/v1/servers/:id/address', async (req) => {
    const s = await access.owned(req),
      slug = addressSlug(z.object({ slug: z.string() }).strict().parse(req.body).slug);
    await transaction(async (c) => {
      await rows('SELECT id FROM nodes WHERE id=1 FOR UPDATE', [], c);
      const [old] = await rows('SELECT * FROM server_addresses WHERE slug=? FOR UPDATE', [slug], c);
      if (old && (old.server_id !== s.id || old.desired !== 'present'))
        reject(409, 'That address is already taken; choose another name');
      if (old) return;
      const [rate] = await rows(
        'SELECT COUNT(*) AS n FROM server_addresses WHERE server_id=? AND created_at>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 DAY)',
        [s.id],
        c,
      );
      if (Number(rate.n) >= 5) reject(429, 'You can change your address five times a day');
      await exec(
        "UPDATE server_addresses SET desired='absent',state='pending',next_attempt_at=UTC_TIMESTAMP(3),updated_at=UTC_TIMESTAMP(3) WHERE server_id=? AND desired='present'",
        [s.id],
        c,
      );
      await exec('INSERT INTO server_addresses(slug,server_id) VALUES (?,?)', [slug, s.id], c);
    });
    await access.audit(access.user(req).id, 'address.change', s.id);
    return { address: await publicAddress(s.id) };
  });
  app.post('/v1/servers/:id/address/verify', async (req) => {
    const s = await access.owned(req),
      a = await publicAddress(s.id);
    if (!a) reject(409, 'Choose an address first');
    if (!(await verifyAddress(a.slug, s.java_port)))
      reject(409, 'DNS is not ready yet. Check both records and try again in a few minutes.');
    await exec(
      "UPDATE server_addresses SET state='ready',verified_at=UTC_TIMESTAMP(3),error=NULL,next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE) WHERE slug=? AND desired='present'",
      [a.slug],
    );
    return { address: await publicAddress(s.id) };
  });
}
async function dnsResult<T>(job: Promise<T>, absent: T): Promise<T> {
  try {
    return await job;
  } catch (e: any) {
    if (['ENOTFOUND', 'ENODATA'].includes(e.code)) return absent;
    throw new Error('DNS lookup is unavailable');
  }
}
export async function verifyAddress(slug: string, port: number) {
  const host = addressHostname(slug);
  const [ip, srv] = await Promise.all([
    dnsResult(resolver.resolve4(host), []),
    dnsResult(resolver.resolveSrv('_minecraft._tcp.' + host), []),
  ]);
  return (
    ip.length === 1 &&
    ip[0] === '4.240.114.186' &&
    srv.length === 1 &&
    srv[0].name.replace(/\.$/, '').toLowerCase() === suffix &&
    srv[0].port === port
  );
}
type CloudRequest = (path: string, method?: string, body?: unknown) => Promise<any>;
let zoneId: string | undefined;
export async function cloudRequest(path: string, method = 'GET', body?: unknown) {
  const response = await fetch('https://api.cloudflare.com/client/v4' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_TOKEN,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  const raw = await response.text();
  if (raw.length > 1024 * 1024) throw new Error('DNS provider returned an invalid response');
  let result;
  try {
    result = JSON.parse(raw);
  } catch {
    throw new Error('DNS provider is unavailable');
  }
  if (!response.ok || !result.success)
    throw new Error('DNS provider rejected the request; administrator review needed');
  return result.result;
}
// Exact names and types are derived here; callers cannot mutate unrelated zone records.
export async function syncAddress(entry: any, zone: string, request: CloudRequest = cloudRequest) {
  if (!/^[a-f0-9]{32}$/.test(zone)) throw new Error('Invalid DNS zone');
  const comment = 'phirmy-mine:' + entry.server_id + ':' + entry.slug;
  for (const wanted of addressRecords(entry.slug, Number(entry.java_port))) {
    const path = '/zones/' + zone + '/dns_records';
    const found = await request(
      path + '?' + new URLSearchParams({ type: wanted.type, name: wanted.name, per_page: '100' }),
    );
    if (!Array.isArray(found) || found.length > 1)
      throw new Error('Conflicting DNS records need administrator review');
    const old = found[0];
    if (old && old.comment !== comment)
      throw new Error('An existing DNS record is protected; administrator review needed');
    if (entry.desired === 'absent') {
      if (old)
        await request(
          path +
            '/' +
            z
              .string()
              .regex(/^[a-f0-9]{32}$/)
              .parse(old.id),
          'DELETE',
        );
    } else {
      const body = { ...wanted, comment };
      if (!old) await request(path, 'POST', body);
      else if (
        wanted.type === 'A'
          ? old.content !== wanted.content || old.proxied !== false || old.ttl !== 300
          : Number(old.data?.port) !== entry.java_port ||
            old.data?.target !== suffix ||
            old.ttl !== 300
      )
        await request(
          path +
            '/' +
            z
              .string()
              .regex(/^[a-f0-9]{32}$/)
              .parse(old.id),
          'PUT',
          body,
        );
    }
  }
}
export async function reconcileAddresses() {
  await exec(
    "UPDATE server_addresses a JOIN servers s ON s.id=a.server_id SET a.desired='absent',a.state='pending',a.next_attempt_at=UTC_TIMESTAMP(3),a.updated_at=UTC_TIMESTAMP(3) WHERE s.deleted_at IS NOT NULL AND a.desired='present'",
  );
  const entries = await rows(
    "SELECT a.*,s.java_port FROM server_addresses a JOIN servers s ON s.id=a.server_id WHERE a.state<>'removed' AND a.next_attempt_at<=UTC_TIMESTAMP(3) ORDER BY a.next_attempt_at LIMIT 2",
  );
  for (const entry of entries) {
    try {
      if (process.env.CLOUDFLARE_API_TOKEN) {
        if (!zoneId) {
          const zones = await cloudRequest('/zones?name=phirmy.com&status=active');
          if (zones.length !== 1 || zones[0].name !== 'phirmy.com')
            throw new Error('DNS zone is unavailable');
          zoneId = zones[0].id;
        }
        await syncAddress(entry, zoneId!);
      }
      if (entry.desired === 'absent') {
        const srv = await dnsResult(
          resolver.resolveSrv('_minecraft._tcp.' + addressHostname(entry.slug)),
          [],
        );
        if (srv.length)
          throw new Error(
            'Retired address still has an SRV record; remove it before reusing its port',
          );
        await exec(
          "UPDATE server_addresses SET state='removed',error=NULL,updated_at=UTC_TIMESTAMP(3) WHERE slug=? AND desired='absent'",
          [entry.slug],
        );
      } else if (await verifyAddress(entry.slug, entry.java_port)) {
        await exec(
          "UPDATE server_addresses SET state='ready',verified_at=UTC_TIMESTAMP(3),error=NULL,attempts=0,next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE) WHERE slug=? AND desired='present'",
          [entry.slug],
        );
      } else
        throw new Error(
          process.env.CLOUDFLARE_API_TOKEN
            ? 'DNS propagation is pending'
            : 'Add the displayed DNS records, then check the address',
        );
    } catch (e: any) {
      await exec(
        "UPDATE server_addresses SET state='pending',error=?,attempts=attempts+1,next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 2 MINUTE) WHERE slug=? AND desired=?",
        [e.message.slice(0, 180), entry.slug, entry.desired],
      );
    }
  }
}
