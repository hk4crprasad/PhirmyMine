/** Explicit operator read-only file-service probe; only its own tiny virtual fixture. */
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { db, exec, rows } from '../server/db.ts';
import { config } from '../server/config.ts';
import { hash } from '../server/app.ts';
if (
  process.getuid?.() !== 0 ||
  process.env.PHIRMY_RUN_FILES_READ_PROBE !== 'true' ||
  config.db.database !== 'phirmy'
)
  throw new Error('Explicit root read-only files probe required');
const owner = randomUUID(),
  stranger = randomUUID(),
  id = randomUUID(),
  root = '/srv/phirmy-worlds/' + id;
const outside = '/var/lib/phirmy/files-read-outside-' + id + '.txt';
const tokens = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
let createdRoot = false,
  createdOutside = false;
const report: any = {
  release: JSON.parse(await readFile('/etc/phirmy/release.json', 'utf8')).release,
  startedAt: new Date().toISOString(),
  virtualOnly: true,
};
async function get(path: string, other = false) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetch('http://127.0.0.1:3100/v1/servers/' + id + path, {
      headers: { Origin: config.dashboard, Cookie: config.cookie + '=' + tokens[other ? 1 : 0] },
      signal: AbortSignal.timeout(15000),
    });
    if ([429, 503].includes(r.status) && attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      continue;
    }
    return { status: r.status, data: (await r.json()) as any };
  }
  throw new Error('Files service remained busy');
}
try {
  const active = await rows('SELECT java_port FROM servers WHERE deleted_at IS NULL');
  if (active.length >= 12) throw new Error('No virtual fixture space');
  const port = Array.from({ length: 12 }, (_, i) => 25565 + i).find(
    (p) => !active.some((s) => s.java_port === p),
  );
  if (!port) throw new Error('No virtual port');
  await mkdir(root, { mode: 0o700 });
  createdRoot = true;
  await mkdir(root + '/.phirmy');
  await mkdir(root + '/.cache');
  await mkdir(root + '/plugins');
  await writeFile(root + '/.phirmy/runtime.json', '{"edition":"java"}');
  await writeFile(
    root + '/server.properties',
    'motd=Files probe\nmanagement-server-secret=fixture\n',
  );
  await writeFile(root + '/extra.yaml', 'custom: true\n');
  await writeFile(root + '/user_jvm_args.txt', 'protected fixture');
  await mkdir(root + '/plugins/Geyser-Spigot');
  await writeFile(root + '/plugins/Geyser-Spigot/config.yml', 'protected: true');
  await writeFile(root + '/plugins/config.yml', 'enabled: true\n');
  await writeFile(root + '/plugins/OldId12.jar.disabled', Buffer.from([0, 1, 2]));
  await writeFile(root + '/plugins/README', 'A text file without an extension\n');
  await writeFile(root + '/plugins/.private.json', '{"private":true}');
  await writeFile(root + '/plugins/key.pem', 'private fixture');
  await writeFile(outside, 'outside fixture', { flag: 'wx' });
  createdOutside = true;
  await symlink(outside, root + '/plugins/link.yml');
  for (const [index, user] of [owner, stranger].entries()) {
    await exec(
      'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
      [
        user,
        'files-read-' + user,
        'files-read-' + index + '-' + user + '@example.invalid',
        'Disposable files reader',
      ],
    );
    await exec(
      'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE))',
      [hash(tokens[index]), user, randomUUID()],
    );
  }
  await exec(
    "INSERT INTO servers(id,owner_id,name,state,java_port,bedrock_port,engine_uuid) VALUES (?,?,?,'offline',?,?,?)",
    [id, owner, 'Virtual files reader', port, 19132 + port - 25565, id],
  );
  await exec(
    'INSERT INTO server_addons(server_id,project_id,version_id,metadata,enabled) VALUES (?,?,?,?,FALSE)',
    [
      id,
      'OldId12',
      'test',
      JSON.stringify({ projectId: 'OldId12', name: 'Fixture Plugin', path: 'plugins/OldId12.jar' }),
    ],
  );
  let result = await get('/files/tree');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.entries.map((v: any) => v.name).sort(), [
    'extra.yaml',
    'plugins',
    'server.properties',
  ]);
  report.rootListing = true;
  result = await get('/files/tree?path=plugins');
  assert.equal(result.status, 200);
  assert.deepEqual(
    result.data.entries.map((v: any) => v.name),
    ['config.yml', 'OldId12.jar.disabled', 'README'],
  );
  assert.deepEqual(result.data.entries[1].addon, {
    projectId: 'OldId12',
    name: 'Fixture Plugin',
    enabled: false,
  });
  assert.equal(result.data.entries[1].editable, false);
  assert.equal(result.data.entries[2].editable, true);
  report.addonMetadata = true;
  report.hiddenFiltered = true;
  result = await get('/files/document?path=plugins%2Fconfig.yml');
  assert.equal(result.status, 200);
  assert.equal(result.data.content, 'enabled: true\n');
  assert.equal(result.data.revision, createHash('sha256').update('enabled: true\n').digest('hex'));
  result = await get('/files/document?path=extra.yaml');
  assert.equal(result.status, 200);
  assert.equal(result.data.content, 'custom: true\n');
  report.documentRead = true;
  result = await get('/files/tree', true);
  assert.equal(result.status, 404);
  report.ownership = true;
  for (const path of ['.phirmy', '../etc', 'plugins/.private.json']) {
    result = await get('/files/tree?' + new URLSearchParams({ path }));
    assert.equal(result.status, 400);
  }
  for (const path of [
    'plugins/link.yml',
    'plugins/Geyser-Spigot/config.yml',
    'user_jvm_args.txt',
  ]) {
    result = await get('/files/document?' + new URLSearchParams({ path }));
    assert.equal(result.status, 400);
    assert(!JSON.stringify(result.data).includes('fixture'));
  }
  result = await get('/files/document?path=server.properties');
  assert.equal(result.status, 200);
  assert.equal(result.data.control, 'options');
  assert(!Object.hasOwn(result.data, 'content'));
  report.protectedPaths = true;
  report.helperSha256 = createHash('sha256')
    .update(await readFile('/usr/local/sbin/phirmy-management'))
    .digest('hex');
  report.passed = true;
  console.log(
    'Real API/worker/root file reads passed: root listing, hidden metadata/key filtering, nested config read, ownership and symlink/path rejection. No game process was created.',
  );
} finally {
  await exec('DELETE FROM servers WHERE id=?', [id]);
  await exec('DELETE FROM users WHERE id IN (?,?)', [owner, stranger]);
  if (createdRoot) await rm(root, { recursive: true, force: true });
  if (createdOutside) await rm(outside, { force: true });
  report.finishedAt = new Date().toISOString();
  await writeFile('/var/lib/phirmy/files-read-verified.json', JSON.stringify(report, null, 2), {
    mode: 0o600,
  });
  await db.end();
}
process.exit(0);
