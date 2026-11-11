const managedFolders = new Set([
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
const runtimeRoots = new Set([
  'cache',
  'libraries',
  'versions',
  'logs',
  'crash-reports',
  'server.jar',
  'bedrock_server',
]);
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
  'run.sh',
  'run.bat',
]);
const executable = /\.(?:jar(?:\.disabled)?|class|exe|dll|dylib|so(?:\.\d+)*|sh|bat|cmd|ps1)$/i;
export const isJarPath = (path: string) => /\.jar(?:\.disabled)?$/i.test(path);
export function managedBridgePath(path: string) {
  const [root, plugin] = path.toLowerCase().split('/');
  return root === 'plugins' && !!plugin && /^(geyser|floodgate)(?:[-_.]|$)/.test(plugin);
}
export function editablePath(path: string, folder: boolean) {
  return validFilePath(path) && (folder || !executable.test(path));
}
export function removableFilePath(path: string) {
  return validFilePath(path) && (path.includes('/') || !executable.test(path));
}
export function removableFolderPath(path: string) {
  return editablePath(path, true) && !managedFolders.has(path.toLowerCase());
}
function validFilePath(path: string) {
  const parts = path.split('/');
  const root = parts[0].toLowerCase();
  return (
    path.length <= 240 &&
    !/[\\\u0000-\u001f]/.test(path) &&
    !parts.some(
      (part) => !part || part.startsWith('.') || /\.(pem|key|p12|pfx|jks|keystore)$/i.test(part),
    ) &&
    !runtimeRoots.has(root) &&
    !managedRootFiles.has(root) &&
    !managedBridgePath(path)
  );
}
export const assetUploadLimit = 384 * 1024;
export function assetUploadPath(path: string) {
  if (!validFilePath(path)) return false;
  return (
    /\.(png|jpe?g|gif|webp|ogg)$/i.test(path) ||
    (['datapacks', 'world/datapacks'].includes(path.slice(0, path.lastIndexOf('/'))) &&
      /\.zip$/i.test(path))
  );
}
