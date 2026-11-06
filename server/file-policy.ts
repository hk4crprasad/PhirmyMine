const fileRoots = new Set([
  'config',
  'defaultconfigs',
  'plugins',
  'mods',
  'datapacks',
  'world',
  'world_nether',
  'world_the_end',
  'worlds',
  'behavior_packs',
  'resource_packs',
]);
const folderRoots = new Set(['config', 'defaultconfigs', 'plugins']);
const managedRootFiles = new Set([
  'server.properties',
  'ops.json',
  'whitelist.json',
  'banned-players.json',
  'banned-ips.json',
  'allowlist.json',
  'permissions.json',
  'usercache.json',
  'eula.txt',
  'user_jvm_args.txt',
  'unix_args.txt',
  'win_args.txt',
  'fabric-server-launcher.properties',
]);
export function managedBridgePath(path: string) {
  const [root, plugin] = path.toLowerCase().split('/');
  return root === 'plugins' && !!plugin && /^(geyser|floodgate)(?:[-_.]|$)/.test(plugin);
}
export function editablePath(path: string, folder: boolean) {
  const parts = path.split('/');
  const [root] = parts;
  if (
    /[\\\u0000-\u001f]/.test(path) ||
    parts.some((part) => !part || part.startsWith('.')) ||
    managedBridgePath(path)
  )
    return false;
  if (folder) return parts.length > 1 && folderRoots.has(root);
  if (parts.length === 1 ? managedRootFiles.has(root.toLowerCase()) : !fileRoots.has(root))
    return false;
  return /\.(json|yml|yaml|toml|properties|txt|cfg|conf|mcmeta|ini|xml|md|csv|lang|snbt|json5|jsonc)$/i.test(path);
}
