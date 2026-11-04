/** Generate private deployment configuration once; preserve recovery secrets on reruns. */
import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { randomBytes } from 'node:crypto';
const dir = new URL('../.private/', import.meta.url);
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);
const file = new URL('generated.json', dir);
const input = parseEnv(readFileSync(new URL('deployment.env', dir), 'utf8'));
const required = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'ADMIN_EMAIL',
  'TLS_EMAIL',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'SMTP_FROM',
  'SMTP_SECURITY',
  'AZURE_STORAGE_CONNECTION_STRING',
  'AZURE_CONTAINER',
];
for (const key of required) if (!input[key]) throw new Error('Missing environment value: ' + key);
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.ADMIN_EMAIL))
  throw new Error('ADMIN_EMAIL must be a plain email address');
const cfg = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
Object.assign(cfg, input);
for (const key of [
  'PANEL_DB_PASSWORD',
  'API_DB_PASSWORD',
  'WORKER_DB_PASSWORD',
  'RESTIC_PASSWORD',
  'PANEL_ADMIN_PASSWORD',
])
  cfg[key] ||= randomBytes(32).toString('hex');
cfg.PANEL_APP_KEY ||= 'base64:' + randomBytes(32).toString('base64');
writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
chmodSync(file, 0o600);
console.log('Private configuration ready; generated recovery secrets preserved.');
