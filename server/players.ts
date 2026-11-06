import { createHash } from 'node:crypto';
import { boundedBody } from './catalog/http.ts';
const cache = new Map<string, { id: string; name: string; until: number }>();
export async function javaProfile(name: string, online = true) {
  if (!/^[A-Za-z0-9_]{1,16}$/.test(name))
    throw Object.assign(
      new Error('Use a Java username with 1–16 letters, numbers or underscores'),
      { statusCode: 400 },
    );
  if (!online) {
    const bytes = createHash('md5')
      .update('OfflinePlayer:' + name)
      .digest();
    bytes[6] = (bytes[6] & 15) | 48;
    bytes[8] = (bytes[8] & 63) | 128;
    const h = bytes.toString('hex');
    return {
      id: [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-'),
      name,
    };
  }
  const saved = cache.get(name.toLowerCase());
  if (saved && saved.until > Date.now()) return { id: saved.id, name: saved.name };
  const response = await fetch(
    'https://api.minecraftservices.com/minecraft/profile/lookup/name/' + encodeURIComponent(name),
    {
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
      headers: { 'User-Agent': 'PhirmyHosting/1.0 (support@phirmy.com)' },
    },
  );
  if (response.status === 404 || response.status === 204)
    throw Object.assign(new Error('Minecraft account not found'), { statusCode: 404 });
  if (!response.ok)
    throw Object.assign(new Error('Minecraft profile lookup is temporarily unavailable'), {
      statusCode: 503,
    });
  const data = JSON.parse(new TextDecoder().decode(await boundedBody(response, 16384)));
  if (!/^[a-fA-F0-9]{32}$/.test(data.id) || !/^[A-Za-z0-9_]{1,16}$/.test(data.name))
    throw new Error('Invalid Minecraft profile response');
  const id = [
    data.id.slice(0, 8),
    data.id.slice(8, 12),
    data.id.slice(12, 16),
    data.id.slice(16, 20),
    data.id.slice(20),
  ]
    .join('-')
    .toLowerCase();
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  cache.set(name.toLowerCase(), { id, name: data.name, until: Date.now() + 3600000 });
  return { id, name: data.name };
}
export function playerCommand(data: any, native: boolean) {
  if (
    typeof data.reason !== 'string' ||
    data.reason.length > 120 ||
    /[\u0000-\u001f]/.test(data.reason)
  )
    throw new Error('Invalid player command reason');
  const prefixes: Record<string, string> = {
    whitelist: data.action === 'add' ? 'whitelist add ' : 'whitelist remove ',
    operators: data.action === 'add' ? 'op ' : 'deop ',
    'banned-players': data.action === 'add' ? 'ban ' : 'pardon ',
    'banned-ips': data.action === 'add' ? 'ban-ip ' : 'pardon-ip ',
    kick: 'kick ',
  };
  if (native) {
    prefixes.whitelist = data.action === 'add' ? 'allowlist add ' : 'allowlist remove ';
    if (data.list.startsWith('banned'))
      throw new Error('Native Bedrock does not provide this ban list');
  }
  if (!prefixes[data.list] || /[\r\n\0]/.test(data.name)) throw new Error('Invalid player command');
  return (
    prefixes[data.list] +
    (native ? JSON.stringify(data.name) : data.name) +
    (data.reason &&
    ['banned-players', 'banned-ips', 'kick'].includes(data.list) &&
    data.action === 'add'
      ? ' ' + data.reason
      : '')
  );
}
