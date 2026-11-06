type Group = 'Gameplay' | 'Players & moderation' | 'Resource pack' | 'Performance';
type FieldBase = { label: string; group: Group; since?: string };
type AdvancedProperty = FieldBase &
  (
    | { kind: 'boolean'; default: boolean }
    | { kind: 'integer'; default: number; min: number; max: number }
    | { kind: 'text'; default: string; limit: number; format?: 'https' | 'sha1' | 'uuid' | 'json' }
    | { kind: 'choice'; default: string; options: readonly string[] }
  );

const gameplay = 'Gameplay';
const moderation = 'Players & moderation';
const resource = 'Resource pack';
const performance = 'Performance';

export const advancedProperties: Record<string, AdvancedProperty> = {
  hardcore: { label: 'Hardcore mode', group: gameplay, kind: 'boolean', default: false },
  'generate-structures': {
    label: 'Generate structures in new chunks',
    group: gameplay,
    kind: 'boolean',
    default: true,
  },
  'function-permission-level': {
    label: 'Datapack function permission level',
    group: gameplay,
    kind: 'integer',
    min: 1,
    max: 4,
    default: 2,
  },
  'accepts-transfers': {
    label: 'Allow transfers from other servers',
    group: gameplay,
    kind: 'boolean',
    default: false,
    since: '1.20.5',
  },
  'enable-code-of-conduct': {
    label: 'Show code of conduct on login',
    group: moderation,
    kind: 'boolean',
    default: false,
    since: '1.21.9',
  },
  'broadcast-console-to-ops': {
    label: 'Show console command output to operators',
    group: moderation,
    kind: 'boolean',
    default: true,
  },
  'enforce-whitelist': {
    label: 'Disconnect players removed from the whitelist',
    group: moderation,
    kind: 'boolean',
    default: false,
  },
  'hide-online-players': {
    label: 'Hide names in server-list player samples',
    group: moderation,
    kind: 'boolean',
    default: false,
    since: '1.18',
  },
  'log-ips': {
    label: 'Show player IP addresses in logs',
    group: moderation,
    kind: 'boolean',
    default: true,
    since: '1.20.2',
  },
  'op-permission-level': {
    label: 'Default operator permission level',
    group: moderation,
    kind: 'integer',
    min: 0,
    max: 4,
    default: 4,
  },
  'chat-spam-threshold-seconds': {
    label: 'Chat spam threshold (seconds)',
    group: moderation,
    kind: 'integer',
    min: 0,
    max: 60,
    default: 10,
    since: '26.2',
  },
  'command-spam-threshold-seconds': {
    label: 'Command spam threshold (seconds)',
    group: moderation,
    kind: 'integer',
    min: 0,
    max: 60,
    default: 10,
    since: '26.2',
  },
  'player-idle-timeout': {
    label: 'Kick idle players after (minutes, 0 disables)',
    group: moderation,
    kind: 'integer',
    min: 0,
    max: 120,
    default: 0,
  },
  'bug-report-link': {
    label: 'Bug report URL',
    group: moderation,
    kind: 'text',
    limit: 512,
    default: '',
    format: 'https',
    since: '1.21',
  },
  'resource-pack': {
    label: 'Resource pack ZIP URL',
    group: resource,
    kind: 'text',
    limit: 512,
    default: '',
    format: 'https',
  },
  'require-resource-pack': {
    label: 'Require the resource pack to join',
    group: resource,
    kind: 'boolean',
    default: false,
    since: '1.17',
  },
  'resource-pack-prompt': {
    label: 'Resource pack prompt (JSON text component)',
    group: resource,
    kind: 'text',
    limit: 512,
    default: '',
    format: 'json',
    since: '1.17',
  },
  'resource-pack-id': {
    label: 'Resource pack UUID',
    group: resource,
    kind: 'text',
    limit: 36,
    default: '',
    format: 'uuid',
    since: '1.20.3',
  },
  'resource-pack-sha1': {
    label: 'Resource pack SHA-1',
    group: resource,
    kind: 'text',
    limit: 40,
    default: '',
    format: 'sha1',
  },
  'entity-broadcast-range-percentage': {
    label: 'Entity visibility range (%)',
    group: performance,
    kind: 'integer',
    min: 10,
    max: 100,
    default: 100,
    since: '1.16',
  },
  'network-compression-threshold': {
    label: 'Network compression threshold (bytes)',
    group: performance,
    kind: 'integer',
    min: 0,
    max: 1024,
    default: 256,
  },
  'pause-when-empty-seconds': {
    label: 'Pause when empty (seconds, 0 disables)',
    group: performance,
    kind: 'integer',
    min: 0,
    max: 600,
    default: 60,
    since: '1.21.2',
  },
  'rate-limit': {
    label: 'Packet limit (0 disables)',
    group: performance,
    kind: 'integer',
    min: 0,
    max: 1000,
    default: 0,
    since: '1.16',
  },
  'region-file-compression': {
    label: 'Region file compression',
    group: performance,
    kind: 'choice',
    default: 'deflate',
    options: ['deflate', 'lz4'],
    since: '1.20.5',
  },
  'sync-chunk-writes': {
    label: 'Write chunks synchronously',
    group: performance,
    kind: 'boolean',
    default: true,
    since: '1.16',
  },
};

export const managedProperties: Record<string, string> = {
  'broadcast-rcon-to-ops': 'RCON is managed by Phirmy',
  'enable-jmx-monitoring': 'Monitoring is managed by Phirmy',
  'enable-query': 'Game networking is managed by Phirmy',
  'enable-rcon': 'RCON is managed by Phirmy',
  'enable-status': 'Required for the hosting status checks',
  'enforce-secure-profile': 'Authentication is managed by Phirmy',
  'generator-settings': 'Set from Worlds when generating a world',
  'initial-disabled-packs': 'Managed by the selected software and world',
  'initial-enabled-packs': 'Managed by the selected software and world',
  'level-name': 'Managed world folder',
  'level-seed': 'Set from Worlds when generating a world',
  'level-type': 'Set from Worlds when generating a world',
  'management-server-allowed-origins': 'Internal management only',
  'management-server-enabled': 'Internal management only',
  'management-server-host': 'Internal management only',
  'management-server-port': 'Internal management only',
  'management-server-secret': 'Private management credential',
  'management-server-tls-enabled': 'Internal management only',
  'management-server-tls-keystore': 'Internal management only',
  'management-server-tls-keystore-password': 'Private management credential',
  'max-chained-neighbor-updates': 'Resource safeguard',
  'max-tick-time': 'Watchdog safeguard',
  'max-world-size': 'Hosting plan world boundary',
  'prevent-proxy-connections': 'Authentication and crossplay policy',
  'query.port': 'Assigned by Phirmy',
  'rcon.password': 'Private RCON credential',
  'rcon.port': 'Assigned by Phirmy',
  'server-ip': 'Assigned by Phirmy',
  'server-port': 'Assigned by Phirmy',
  'status-heartbeat-interval': 'Internal status reporting',
  'text-filtering-config': 'External filtering credentials and configuration',
  'text-filtering-version': 'External filtering is managed by Phirmy',
  'use-native-transport': 'Managed server runtime',
};

export function supportsAdvancedProperty(
  key: string,
  version: string,
  settings: Record<string, unknown>,
) {
  const field = advancedProperties[key];
  if (!field?.since) return Boolean(field);
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) return Object.hasOwn(settings, key);
  const target = version.split('.').map(Number);
  const minimum = field.since.split('.').map(Number);
  for (let index = 0; index < 3; index++) {
    const difference = (target[index] ?? 0) - (minimum[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}
