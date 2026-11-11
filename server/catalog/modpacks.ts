import { CatalogError } from './http.ts';
import { unzipSync, strFromU8 } from 'fflate';
import { createHash } from 'node:crypto';
import { upstream, component, approvedUrl, boundedBody, type Artifact } from './http.ts';
import { resolveRuntime } from './software.ts';
import { JAVA_HEAP_MIB } from '../limits.ts';
export async function searchPacks(query: string) {
  const result = await upstream(
    'https://api.modrinth.com/v2/search?' +
      new URLSearchParams({ query, facets: '[["project_type:modpack"]]', limit: '20' }),
    'json',
    60000,
  );
  return {
    hits: result.hits.map((v: any) => ({
      id: v.project_id,
      title: v.title,
      description: v.description,
      author: v.author,
      downloads: v.downloads,
    })),
    total_hits: result.total_hits,
  };
}
export async function packReleases(project: string) {
  return (
    await upstream('https://api.modrinth.com/v2/project/' + component(project) + '/version')
  ).map((v: any) => ({
    id: v.id,
    name: v.name,
    version: v.version_number,
    gameVersions: v.game_versions,
    loaders: v.loaders,
  }));
}
export async function resolvePack(versionId: string) {
  const release = await upstream('https://api.modrinth.com/v2/version/' + component(versionId));
  const project = await upstream(
    'https://api.modrinth.com/v2/project/' + component(release.project_id),
  );
  if (project.project_type !== 'modpack')
    throw new CatalogError('Selected project is not a modpack');
  const file =
    release.files.find((v: any) => v.primary && v.filename.endsWith('.mrpack')) ||
    release.files.find((v: any) => v.filename.endsWith('.mrpack'));
  if (!file || file.size > 16 * 1024 * 1024)
    throw new CatalogError('Modpack archive is unavailable or exceeds 16 MiB');
  const download = approvedUrl(file.url);
  if (download.hostname !== 'cdn.modrinth.com') throw new CatalogError('Unexpected modpack host');
  const response = await fetch(download, {
    signal: AbortSignal.timeout(30000),
    redirect: 'error',
    headers: { 'User-Agent': 'PhirmyHosting/1.0 (support@phirmy.com)' },
  });
  if (!response.ok) throw new CatalogError('Modpack download failed');
  const bytes = await boundedBody(response, 16 * 1024 * 1024);
  if (createHash('sha512').update(bytes).digest('hex') !== file.hashes.sha512)
    throw new CatalogError('Modpack checksum mismatch');
  const indexFile = unzipSync(bytes, {
    filter: (entry) =>
      entry.name === 'modrinth.index.json' && entry.originalSize <= 4 * 1024 * 1024,
  })['modrinth.index.json'];
  if (!indexFile) throw new CatalogError('Modpack index is missing or too large');
  const index = JSON.parse(strFromU8(indexFile));
  if (index.game !== 'minecraft' || index.formatVersion !== 1)
    throw new CatalogError('Unsupported modpack format');
  const dependencies = index.dependencies || {},
    version = dependencies.minecraft;
  const loader = dependencies['fabric-loader']
    ? 'fabric'
    : dependencies['neoforge']
      ? 'neoforge'
      : dependencies['forge']
        ? 'forge'
        : null;
  if (!loader)
    throw new CatalogError(
      'This pack needs an unsupported loader; Fabric, Forge and NeoForge are supported',
    );
  const build =
    loader === 'fabric'
      ? dependencies['fabric-loader']
      : loader === 'neoforge'
        ? dependencies.neoforge
        : version + '-' + dependencies.forge;
  const runtime = await resolveRuntime(loader, version, build);
  const files: Artifact[] = [];
  let skipped = 0,
    total = 0;
  for (const entry of index.files || []) {
    if (entry.env?.server === 'unsupported' || entry.env?.server === 'optional') {
      skipped++;
      continue;
    }
    if (!/^mods\/[A-Za-z0-9 _+().-]{1,180}\.jar$/.test(entry.path) || entry.path.includes('..'))
      throw new CatalogError(
        'Pack contains a server file that needs manual review: ' + String(entry.path).slice(0, 80),
      );
    const url = entry.downloads.find((v: string) => {
      try {
        return approvedUrl(v).hostname === 'cdn.modrinth.com';
      } catch {
        return false;
      }
    });
    if (!url)
      throw new CatalogError(
        'Pack requires an external download that is not available from Modrinth',
      );
    if (!/^[a-f0-9]{128}$/.test(entry.hashes?.sha512 || ''))
      throw new CatalogError('Pack file has no valid SHA-512 hash');
    total += entry.fileSize;
    files.push({
      url,
      path: entry.path,
      hash: entry.hashes.sha512,
      algorithm: 'sha512',
      size: entry.fileSize,
    });
  }
  if (files.length > 90 || total > 512 * 1024 * 1024)
    throw new CatalogError('This pack exceeds this node’s 90-file / 512 MiB install budget');
  const hashes = files.map((v) => v.hash!);
  const matchedResponse = await fetch('https://api.modrinth.com/v2/version_files', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'PhirmyHosting/1.0 (support@phirmy.com)',
    },
    body: JSON.stringify({ hashes, algorithm: 'sha512' }),
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
  });
  if (!matchedResponse.ok) throw new CatalogError('Could not verify the modpack file catalog');
  const matched = JSON.parse(
    new TextDecoder().decode(await boundedBody(matchedResponse, 8 * 1024 * 1024)),
  );
  const packages = files.map((file) => {
    const version = matched[file.hash!];
    return {
      provider: 'modrinth',
      projectId: version?.project_id || 'pack-' + file.hash!.slice(0, 16),
      versionId: version?.id || file.hash!.slice(0, 32),
      name: version?.name || file.path.split('/').pop(),
      version: version?.version_number || 'Pack supplied',
      path: file.path,
      files: [file],
      dependencies: (version?.dependencies || [])
        .filter((v: any) => v.dependency_type === 'required' && v.project_id)
        .map((v: any) => v.project_id),
      clientRequired: true,
    };
  });
  if (new Set(packages.map((v) => v.projectId)).size !== packages.length)
    throw new CatalogError(
      'This pack contains multiple files for one project and needs manual review',
    );
  return {
    runtime: {
      ...runtime,
      pack: {
        name: project.title,
        version: release.version_number,
        clientUrl: 'https://modrinth.com/modpack/' + project.slug + '/version/' + release.id,
      },
    },
    packages,
    files: [
      ...runtime.files,
      ...files,
      {
        url: file.url,
        path: '.phirmy/pack.mrpack',
        hash: file.hashes.sha512,
        algorithm: 'sha512',
        size: file.size,
      } as Artifact,
    ],
    pack: {
      projectId: project.id,
      versionId: release.id,
      name: project.title,
      version: release.version_number,
      serverFiles: files.length,
      skippedClientFiles: skipped,
      clientUrl: 'https://modrinth.com/modpack/' + project.slug + '/version/' + release.id,
    },
    warnings: [
      'A matching client modpack is normally required.',
      `This server has a ${JAVA_HEAP_MIB} MiB Java heap. Large packs may fail to start.`,
    ],
  };
}
