import { CatalogError } from './http.ts';
import { component, upstream, type Artifact } from './http.ts';
export const softwareIds = [
  'crossplay',
  'vanilla',
  'paper',
  'purpur',
  'fabric',
  'forge',
  'neoforge',
  'bedrock',
] as const;
export type SoftwareId = (typeof softwareIds)[number];
export type Runtime = {
  software: SoftwareId;
  version: string;
  build: string;
  java: number;
  edition: 'java' | 'bedrock';
  files: Artifact[];
  label: string;
  installedAt?: string;
  modernPvp?: boolean;
};
export const defaultRuntime: Runtime = {
  software: 'crossplay',
  version: '26.3',
  build: '238',
  java: 25,
  edition: 'java',
  files: [],
  label: 'Paper + Geyser / Floodgate',
};
export const softwareOptions = [
  {
    id: 'crossplay',
    name: 'Java + Bedrock crossplay',
    kind: 'plugins',
    description: 'Managed Paper with Geyser and Floodgate.',
  },
  { id: 'vanilla', name: 'Vanilla', kind: 'none', description: 'Official Mojang Java server.' },
  {
    id: 'paper',
    name: 'Paper',
    kind: 'plugins',
    description: 'Optimised Java server with Bukkit/Paper plugins.',
  },
  {
    id: 'purpur',
    name: 'Purpur',
    kind: 'plugins',
    description: 'Paper-compatible server with extra gameplay settings.',
  },
  {
    id: 'fabric',
    name: 'Fabric',
    kind: 'mods',
    description: 'Lightweight mod loader; clients may need matching mods.',
  },
  {
    id: 'forge',
    name: 'Forge',
    kind: 'mods',
    description: 'Forge mods; the installer runs inside your limited server container.',
  },
  {
    id: 'neoforge',
    name: 'NeoForge',
    kind: 'mods',
    description: 'NeoForge mods; large packs may exceed the memory limit.',
  },
  {
    id: 'bedrock',
    name: 'Bedrock Dedicated Server',
    kind: 'bedrock',
    description: 'Official native Bedrock server. Java worlds and Java mods do not work here.',
  },
];
async function manifest() {
  return upstream('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
}
async function game(version: string) {
  const data = await manifest();
  const found = data.versions.find((v: any) => v.id === version);
  if (!found) throw new CatalogError('Minecraft version is not in the official manifest');
  const details = await upstream(found.url);
  return details;
}
async function maven(kind: 'forge' | 'neoforge') {
  const xml = await upstream(
    kind === 'forge'
      ? 'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml'
      : 'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml',
    'text',
  );
  return [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
    .map((m: RegExpMatchArray) => m[1])
    .filter((v: string) => /^[0-9][0-9A-Za-z.+-]{0,70}$/.test(v));
}
function neoGame(version: string) {
  if (version.startsWith('20.1.')) return '1.20.1';
  const p = version.split('.');
  return Number(p[0]) >= 26
    ? p[0] + '.' + Number(p[1]) + (Number(p[2]) ? '.' + Number(p[2]) : '')
    : '1.' + p[0] + '.' + Number(p[1]);
}
export async function versions(software: SoftwareId, snapshots = false): Promise<string[]> {
  if (software === 'crossplay') return ['26.3'];
  if (software === 'paper')
    return Object.values(
      (await upstream('https://fill.papermc.io/v3/projects/paper')).versions,
    ).flat() as string[];
  if (software === 'purpur')
    return (await upstream('https://api.purpurmc.org/v2/purpur')).versions.slice().reverse();
  if (software === 'fabric')
    return (await upstream('https://meta.fabricmc.net/v2/versions/game'))
      .filter((v: any) => snapshots || v.stable)
      .map((v: any) => v.version);
  if (software === 'forge' || software === 'neoforge')
    return [
      ...new Set(
        (await maven(software)).map((v: string) =>
          software === 'forge' ? v.split('-')[0] : neoGame(v),
        ),
      ),
    ].reverse() as string[];
  if (software === 'bedrock') {
    const data = await upstream(
      'https://net-secondary.web.minecraft-services.net/api/v1.0/download/links',
    );
    const link = data.result.links.find((v: any) => v.downloadType === 'serverBedrockLinux');
    return [new URL(link.downloadUrl).pathname.match(/bedrock-server-([0-9.]+)\.zip$/)![1]];
  }
  return (await manifest()).versions
    .filter((v: any) => snapshots || v.type === 'release')
    .map((v: any) => v.id);
}
export async function builds(software: SoftwareId, version: string) {
  component(version);
  if (software === 'crossplay') return [{ id: '238', label: 'Managed crossplay build 238' }];
  if (software === 'paper')
    return (
      await upstream(
        'https://fill.papermc.io/v3/projects/paper/versions/' + component(version) + '/builds',
      )
    ).map((v: any) => ({
      id: String(v.id),
      label: 'Build ' + v.id + ' · ' + v.channel,
      stable: v.channel === 'STABLE',
    }));
  if (software === 'purpur') {
    const d = await upstream('https://api.purpurmc.org/v2/purpur/' + component(version));
    return d.builds.all
      .slice()
      .reverse()
      .map((id: string) => ({ id, label: 'Build ' + id }));
  }
  if (software === 'fabric')
    return (
      await upstream('https://meta.fabricmc.net/v2/versions/loader/' + component(version))
    ).map((v: any) => ({
      id: v.loader.version,
      label: 'Loader ' + v.loader.version,
      stable: v.loader.stable,
    }));
  if (software === 'forge' || software === 'neoforge')
    return (await maven(software))
      .filter((v: string) =>
        software === 'forge' ? v.startsWith(version + '-') : neoGame(v) === version,
      )
      .reverse()
      .map((id: string) => ({ id, label: id }));
  return [{ id: version, label: version }];
}
export async function resolveRuntime(
  software: SoftwareId,
  version: string,
  build: string,
): Promise<Runtime> {
  component(version);
  component(build);
  if (!(await versions(software, true)).includes(version))
    throw new CatalogError('Version is unavailable from this provider');
  if (!(await builds(software, version)).some((v: any) => v.id === build))
    throw new CatalogError('Build is unavailable for this Minecraft version');
  const runtime: Runtime = {
    software,
    version,
    build,
    java: 25,
    edition: software === 'bedrock' ? 'bedrock' : 'java',
    label: softwareOptions.find((v) => v.id === software)!.name,
    files: [],
  };
  if (software === 'crossplay') return { ...defaultRuntime };
  if (software === 'bedrock') {
    const data = await upstream(
      'https://net-secondary.web.minecraft-services.net/api/v1.0/download/links',
    );
    runtime.java = 21;
    runtime.files = [
      {
        url: data.result.links.find((v: any) => v.downloadType === 'serverBedrockLinux')
          .downloadUrl,
        path: '.phirmy/bedrock.zip',
      },
    ];
    return runtime;
  }
  const mc = await game(version);
  const chronology = (await manifest()).versions;
  runtime.modernPvp =
    chronology.findIndex((v: any) => v.id === version) <=
    chronology.findIndex((v: any) => v.id === '1.21.9');
  runtime.java = mc.javaVersion?.majorVersion || 8;
  if (software === 'vanilla') {
    if (!mc.downloads?.server)
      throw new CatalogError('Mojang does not publish a dedicated server for this release');
    runtime.files = [
      {
        url: mc.downloads.server.url,
        path: 'server.jar',
        hash: mc.downloads.server.sha1,
        algorithm: 'sha1',
        size: mc.downloads.server.size,
      },
    ];
  }
  if (software === 'paper') {
    const details = await upstream(
      'https://fill.papermc.io/v3/projects/paper/versions/' + component(version),
    );
    runtime.java = details.version?.java?.version?.minimum || runtime.java;
    if (![8, 16, 17, 21, 25].includes(runtime.java))
      throw new CatalogError('This build requires a Java runtime that is not enabled on this node');
    const b = (
      await upstream(
        'https://fill.papermc.io/v3/projects/paper/versions/' + component(version) + '/builds',
      )
    ).find((v: any) => String(v.id) === build);
    const file = b.downloads['server:default'];
    runtime.files = [
      {
        url: file.url,
        path: 'server.jar',
        hash: file.checksums.sha256,
        algorithm: 'sha256',
        size: file.size,
      },
    ];
  }
  if (software === 'purpur') {
    const b = await upstream(
      'https://api.purpurmc.org/v2/purpur/' + component(version) + '/' + component(build),
    );
    if (b.result !== 'SUCCESS') throw new CatalogError('Purpur build did not succeed');
    runtime.files = [
      {
        url:
          'https://api.purpurmc.org/v2/purpur/' +
          component(version) +
          '/' +
          component(build) +
          '/download',
        path: 'server.jar',
        hash: b.md5,
        algorithm: 'md5',
      },
    ];
  }
  if (software === 'fabric') {
    const installer = (await upstream('https://meta.fabricmc.net/v2/versions/installer')).find(
      (v: any) => v.stable,
    );
    runtime.files = [
      {
        url:
          'https://meta.fabricmc.net/v2/versions/loader/' +
          component(version) +
          '/' +
          component(build) +
          '/' +
          component(installer.version) +
          '/server/jar',
        path: 'server.jar',
      },
    ];
  }
  if (software === 'forge' || software === 'neoforge') {
    const base =
      software === 'forge'
        ? 'https://maven.minecraftforge.net/net/minecraftforge/forge/'
        : 'https://maven.neoforged.net/releases/net/neoforged/neoforge/';
    const jar = software + '-' + build + '-installer.jar',
      url = base + component(build) + '/' + jar;
    const hash = String(await upstream(url + '.sha1', 'text'))
      .trim()
      .split(/\s/)[0];
    if (!/^[a-fA-F0-9]{40}$/.test(hash)) throw new CatalogError('Invalid installer checksum');
    runtime.files = [{ url, path: '.phirmy/installer.jar', hash, algorithm: 'sha1' }];
  }
  return runtime;
}
export function supportsPlugins(runtime: Runtime) {
  return ['crossplay', 'paper', 'purpur'].includes(runtime.software);
}
export function contentLoader(runtime: Runtime) {
  return supportsPlugins(runtime) ? 'paper' : runtime.software;
}
