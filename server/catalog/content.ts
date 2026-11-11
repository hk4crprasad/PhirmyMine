import type { ContentSort, ContentCategory } from './filters.ts';
import { CatalogError } from './http.ts';
import { upstream, component, approvedUrl, type Artifact } from './http.ts';
import { contentLoader, supportsPlugins, type Runtime } from './software.ts';
import { managedBridgePath } from '../file-policy.ts';
export type Addon = {
  projectId: string;
  versionId: string;
  name: string;
  version: string;
  provider: 'modrinth';
  path: string;
  files: Artifact[];
  dependencies: string[];
  clientRequired: boolean;
  enabled?: boolean;
  incompatible?: { projectId?: string; versionId?: string }[];
};
export function assertCompatible(addons: Addon[]) {
  for (const addon of addons)
    if (
      addon.incompatible?.some((dep) =>
        addons.some(
          (v) =>
            v.projectId !== addon.projectId &&
            (dep.projectId === v.projectId || dep.versionId === v.versionId),
        ),
      )
    )
      throw new CatalogError('The selected dependency set conflicts with ' + addon.name);
}
export function assertAddonPaths(packages: Addon[], installed: Addon[]) {
  const claimed = new Map<string, Addon>();
  for (const addon of packages) {
    const key = addon.path.toLowerCase();
    const previous =
      claimed.get(key) ||
      installed.find((old) => old.projectId !== addon.projectId && old.path.toLowerCase() === key);
    if (previous && previous.projectId !== addon.projectId)
      throw new CatalogError(
        `The filename ${addon.path.split('/').pop()} is already used by ${previous.name}.`,
      );
    claimed.set(key, addon);
  }
}
export function assertAddonAction(
  action: 'remove' | 'enable' | 'disable',
  addon: Addon,
  addons: Addon[],
) {
  if (action === 'enable') {
    if (addon.dependencies.some((id) => !addons.some((v) => v.projectId === id && v.enabled)))
      throw Object.assign(
        new Error('Enable the required dependencies before enabling this project.'),
        { statusCode: 409 },
      );
    assertCompatible(addons.filter((v) => v.enabled || v.projectId === addon.projectId));
  } else if (
    addons.some(
      (v) =>
        v.enabled && v.projectId !== addon.projectId && v.dependencies.includes(addon.projectId),
    )
  ) {
    throw Object.assign(
      new Error(
        'Another installed project requires this dependency. Remove or disable that project first.',
      ),
      { statusCode: 409 },
    );
  }
}
const api = 'https://api.modrinth.com/v2';
function loaders(runtime: Runtime) {
  return supportsPlugins(runtime)
    ? ['paper', 'spigot', 'bukkit', 'purpur']
    : [contentLoader(runtime)];
}
export async function searchContent(
  runtime: Runtime,
  query: string,
  offset = 0,
  filters: { sort?: ContentSort; category?: ContentCategory; limit?: number } = {},
) {
  if (['vanilla', 'bedrock'].includes(runtime.software))
    return {
      hits: [],
      total_hits: 0,
      explanation:
        runtime.software === 'bedrock'
          ? 'Bedrock uses behaviour/resource packs, not Java mods.'
          : 'Choose Paper/Purpur for plugins or a mod loader for mods.',
    };
  const facets = [
    loaders(runtime).map((l) => 'categories:' + l),
    ['versions:' + runtime.version],
    ['server_side:required', 'server_side:optional'],
  ];
  if (filters.category) facets.push(['categories:' + filters.category]);
  const params = new URLSearchParams({
    query,
    facets: JSON.stringify(facets),
    limit: String(filters.limit ?? 20),
    offset: String(offset),
    index: filters.sort ?? 'relevance',
  });
  const result = await upstream(api + '/search?' + params.toString(), 'json', 60000);
  return {
    hits: result.hits.map((v: any) => ({
      id: v.project_id,
      slug: v.slug,
      title: v.title,
      description: v.description,
      author: v.author,
      downloads: v.downloads,
      icon: v.icon_url,
      projectType: v.project_type,
    })),
    total_hits: result.total_hits,
  };
}
export async function contentVersions(runtime: Runtime, project: string) {
  const query = new URLSearchParams({
    loaders: JSON.stringify(loaders(runtime)),
    game_versions: JSON.stringify([runtime.version]),
  });
  return upstream(api + '/project/' + component(project) + '/version?' + query);
}
export async function contentReleases(runtime: Runtime, project: string) {
  return (await contentVersions(runtime, project)).map((v: any) => ({
    id: v.id,
    name: v.name,
    version: v.version_number,
    type: v.version_type,
    published: v.date_published,
  }));
}
export async function resolveUploadedJar(
  runtime: Runtime,
  sha512: string,
  directory: 'mods' | 'plugins',
  installed: Addon[],
) {
  if (['vanilla', 'bedrock'].includes(runtime.software))
    throw new CatalogError('This software does not load Java mods or plugins');
  if (directory !== (supportsPlugins(runtime) ? 'plugins' : 'mods'))
    throw new CatalogError('Choose the mods or plugins folder supported by your server software');
  let version;
  try {
    version = await upstream(api + '/version_file/' + sha512 + '?algorithm=sha512');
  } catch (error) {
    if ((error as { providerStatus?: number }).providerStatus === 404)
      throw new CatalogError('No approved Modrinth release matches this JAR. Try the catalog.');
    throw error;
  }
  const plan = await resolveContent(runtime, version.id, installed);
  const addon = plan.packages.find((item) => item.projectId === plan.root);
  if (addon?.files[0].algorithm !== 'sha512' || addon.files[0].hash !== sha512)
    throw new CatalogError(
      'Choose the server JAR offered by the Modrinth catalog for this release',
    );
  return plan;
}
export async function resolveContent(runtime: Runtime, versionId: string, installed: Addon[] = []) {
  if (['vanilla', 'bedrock'].includes(runtime.software))
    throw new CatalogError('This software does not load Java mods or plugins');
  const output = new Map<string, Addon>(),
    visiting = new Set<string>(),
    warnings: string[] = [];
  async function visit(id: string, depth = 0): Promise<string> {
    if (depth > 12 || output.size >= 40)
      throw new CatalogError('Dependency graph exceeds this hosting plan');
    const version = await upstream(api + '/version/' + component(id));
    if (
      !version.game_versions.includes(runtime.version) ||
      !version.loaders.some((l: string) => loaders(runtime).includes(l))
    )
      throw new CatalogError('Selected content is incompatible with the server version or loader');
    const project = await upstream(api + '/project/' + component(version.project_id));
    if (project.server_side === 'unsupported')
      throw new CatalogError('Client-only content cannot be installed on a dedicated server');
    if (output.has(project.id)) {
      if (output.get(project.id)!.versionId !== id)
        throw new CatalogError('Dependencies require conflicting versions of ' + project.title);
      return project.id;
    }
    if (visiting.has(project.id)) throw new CatalogError('Circular dependency needs manual review');
    visiting.add(project.id);
    const selected =
      version.files.find((f: any) => f.primary && f.filename.endsWith('.jar')) ||
      version.files.find((f: any) => f.filename.endsWith('.jar'));
    if (!selected)
      throw new CatalogError(
        'This release has no server JAR. Modpacks use their own installation flow.',
      );
    approvedUrl(selected.url);
    if (new URL(selected.url).hostname !== 'cdn.modrinth.com')
      throw new CatalogError('Unexpected Modrinth file host');
    const dependencies: string[] = [];
    for (const dep of version.dependencies || []) {
      if (
        dep.dependency_type === 'incompatible' &&
        installed.some((v) => dep.project_id === v.projectId || dep.version_id === v.versionId)
      )
        throw new CatalogError('An installed project conflicts with ' + project.title);
      if (dep.dependency_type === 'optional') {
        warnings.push(
          'Optional dependency for ' +
            project.title +
            ': ' +
            (dep.project_id || dep.version_id || dep.file_name),
        );
        continue;
      }
      if (dep.dependency_type !== 'required') continue;
      let depVersion = dep.version_id;
      if (!depVersion && dep.project_id) {
        const existing = installed.find((v) => v.projectId === dep.project_id);
        const candidates = await contentVersions(runtime, dep.project_id);
        depVersion =
          candidates.find((v: any) => v.id === existing?.versionId)?.id ||
          candidates.find((v: any) => v.version_type === 'release')?.id ||
          candidates[0]?.id;
      }
      if (!depVersion)
        throw new CatalogError('A required dependency is not downloadable from Modrinth');
      dependencies.push(await visit(depVersion, depth + 1));
    }
    const directory = supportsPlugins(runtime) ? 'plugins' : 'mods';
    const filename: string = selected.filename;
    const path = directory + '/' + filename;
    if (
      filename.startsWith('.') ||
      /[\p{C}\u2028\u2029\\/:*?"<>|]/u.test(filename) ||
      Buffer.byteLength(filename) > 220 ||
      managedBridgePath(path)
    )
      throw new CatalogError(
        'This provider filename is unsafe or reserved for the managed crossplay bridge',
      );
    const hash = selected.hashes.sha512 || selected.hashes.sha1,
      algorithm = selected.hashes.sha512 ? 'sha512' : 'sha1';
    if (!hash) throw new CatalogError('Provider file has no checksum');
    const addon: Addon = {
      provider: 'modrinth',
      projectId: project.id,
      versionId: version.id,
      name: project.title,
      version: version.version_number,
      path,
      dependencies,
      incompatible: (version.dependencies || [])
        .filter((v: any) => v.dependency_type === 'incompatible')
        .map((v: any) => ({
          projectId: v.project_id || undefined,
          versionId: v.version_id || undefined,
        })),
      clientRequired: project.client_side === 'required',
      files: [
        {
          url: selected.url,
          path,
          hash,
          algorithm,
          size: selected.size,
        },
      ],
    };
    output.set(project.id, addon);
    visiting.delete(project.id);
    return project.id;
  }
  const root = await visit(versionId);
  for (const addon of output.values()) {
    const previous = installed.find((v) => v.projectId === addon.projectId);
    if (previous && previous.versionId !== addon.versionId && addon.projectId !== root)
      throw new CatalogError(
        'Dependency ' + addon.name + ' is already installed at a conflicting version',
      );
  }
  const packages = [...output.values()];
  assertAddonPaths(packages, installed);
  const combined = [
    ...installed.filter((v) => v.enabled !== false && !output.has(v.projectId)),
    ...packages,
  ];
  assertCompatible(combined);
  if (packages.reduce((n, v) => n + (v.files[0].size || 0), 0) > 256 * 1024 * 1024)
    throw new CatalogError('Install exceeds the 256 MiB per-operation download limit');
  return { root, packages, warnings, clientRequired: packages.some((v) => v.clientRequired) };
}
