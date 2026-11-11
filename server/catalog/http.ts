const agent = 'PhirmyHosting/1.0 (https://mine.phirmy.com; support@phirmy.com)';
export class CatalogError extends Error {
  statusCode = 422;
}
const cache = new Map<string, { until: number; value: any }>();
export const allowedHosts = new Set([
  'api.modrinth.com',
  'cdn.modrinth.com',
  'fill.papermc.io',
  'fill-data.papermc.io',
  'api.purpurmc.org',
  'piston-meta.mojang.com',
  'piston-data.mojang.com',
  'launcher.mojang.com',
  'launchermeta.mojang.com',
  'meta.fabricmc.net',
  'maven.fabricmc.net',
  'maven.minecraftforge.net',
  'files.minecraftforge.net',
  'maven.neoforged.net',
  'hangar.papermc.io',
  'hangarcdn.papermc.io',
  'api.spiget.org',
  'api.curseforge.com',
  'edge.forgecdn.net',
  'mediafilez.forgecdn.net',
  'net-secondary.web.minecraft-services.net',
  'www.minecraft.net',
]);
export function approvedUrl(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    !allowedHosts.has(url.hostname) ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443')
  )
    throw new Error('Provider download points to an unsupported host');
  return url;
}
export async function upstream(
  url: string,
  format: 'json' | 'text' = 'json',
  ttl = 300000,
): Promise<any> {
  approvedUrl(url);
  const previous = cache.get(url);
  if (previous && previous.until > Date.now()) return previous.value;
  let res: Response | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      res = await fetch(url, {
        headers: {
          'User-Agent': agent,
          Accept: format === 'json' ? 'application/json' : 'text/plain',
        },
        signal: AbortSignal.timeout(20000),
        redirect: 'error',
      });
      break;
    } catch {
      if (attempt)
        throw Object.assign(
          new Error('Catalog provider is temporarily unreachable. Try again later.'),
          { statusCode: 503 },
        );
    }
  }
  if (!res) throw new Error('No provider response');
  if (!res.ok)
    throw Object.assign(
      new Error('Catalog provider unavailable (' + res.status + '). Try again later.'),
      { statusCode: 503, providerStatus: res.status },
    );
  const bytes = await boundedBody(res, 8 * 1024 * 1024);
  const text = new TextDecoder().decode(bytes),
    value = format === 'json' ? JSON.parse(text) : text;
  if (cache.size > 250) cache.delete(cache.keys().next().value!);
  cache.set(url, { until: Date.now() + ttl, value });
  return value;
}
export async function boundedBody(res: Response, limit: number) {
  const parts: Uint8Array[] = [];
  let size = 0;
  if (!res.body) throw new Error('Empty provider response');
  const reader = res.body.getReader();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > limit) throw new Error('Provider response exceeds allowed size');
      parts.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}
export const component = (value: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,100}$/.test(value) || value.includes('..'))
    throw Object.assign(new Error('Invalid catalog identifier'), { statusCode: 400 });
  return encodeURIComponent(value);
};
export type Artifact = {
  url: string;
  path: string;
  hash?: string;
  algorithm?: 'sha1' | 'sha256' | 'sha512' | 'md5';
  size?: number;
};
