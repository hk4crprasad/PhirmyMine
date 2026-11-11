import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { approvedUrl, component } from '../server/catalog/http.ts';
import {
  resolveContent,
  resolveUploadedJar,
  assertCompatible,
  assertAddonPaths,
  type Addon,
} from '../server/catalog/content.ts';
import { defaultRuntime } from '../server/catalog/software.ts';
import { parseBedrockPlayerList } from '../server/minecraft.ts';
test('native Bedrock counters accept fresh list responses and reject replay, missing and invalid counts', () => {
  const now = Date.now(),
    stamp = new Date(now)
      .toISOString()
      .replace('T', ' ')
      .replace(/\.(\d{3})Z$/, ':$1');
  const line = '[' + stamp + ' INFO] There are 0/6 players online:';
  assert.equal(parseBedrockPlayerList(line, now - 1000), 0);
  assert.equal(parseBedrockPlayerList(line, now + 1000), null);
  assert.equal(parseBedrockPlayerList(line.replace('0/6', '7/6'), now - 1000), null);
  assert.equal(parseBedrockPlayerList('Server started.', now - 1000), null);
});
const original = globalThis.fetch;
test('declared incompatibilities are checked in both directions against the complete enabled set', () => {
  const a = {
    projectId: 'a',
    versionId: 'a-1',
    name: 'Project A',
    incompatible: [{ versionId: 'b-1' }],
  } as Addon;
  const b = { projectId: 'b', versionId: 'b-1', name: 'Project B' } as Addon;
  assert.throws(() => assertCompatible([a, b]), /Project A/);
  assert.throws(() => assertCompatible([b, a]), /Project A/);
  assert.doesNotThrow(() => assertCompatible([a, { ...b, versionId: 'b-2' }]));
});
afterEach(() => {
  globalThis.fetch = original;
});
test('catalog rejects arbitrary hosts, credentials, protocol changes and path identifiers', () => {
  for (const url of [
    'http://cdn.modrinth.com/a',
    'https://127.0.0.1/x',
    'https://cdn.modrinth.com.evil.test/x',
    'https://user:secret@cdn.modrinth.com/a',
    'https://cdn.modrinth.com:8080/a',
  ])
    assert.throws(() => approvedUrl(url));
  for (const id of ['../x', 'x/y', 'x%2fy', 'x\\y']) assert.throws(() => component(id));
  assert.equal(approvedUrl('https://cdn.modrinth.com/data/a.jar').hostname, 'cdn.modrinth.com');
});
function mockCatalog(incompatible = false) {
  globalThis.fetch = async (url: any) => {
    const { pathname: path, searchParams } = new URL(String(url));
    const id = path.split('/').pop();
    if (path.includes('/version_file/')) {
      assert.equal(searchParams.get('algorithm'), 'sha512');
      return id === '0'.repeat(128)
        ? new Response(null, { status: 404 })
        : Response.json({ id: 'fixture-main' });
    }
    if (path.includes('/version/'))
      return Response.json({
        id,
        project_id: id === 'fixture-main' ? 'fixture-project' : 'fixture-dependency',
        game_versions: ['1.21.1'],
        loaders: ['fabric'],
        name: id,
        version_number: '1.0',
        files: [
          {
            primary: true,
            filename: id === 'fixture-main' ? 'Fixture Mod [1.21.1]+1.0.jar' : 'dependency-1.0.jar',
            hashes: { sha512: 'a'.repeat(128) },
            size: 10,
            url: 'https://cdn.modrinth.com/data/file.jar',
          },
        ],
        dependencies:
          id === 'fixture-main'
            ? [{ version_id: 'fixture-child', dependency_type: 'required' }]
            : [],
      });
    return Response.json({
      id,
      title: id,
      server_side: incompatible ? 'unsupported' : 'required',
      client_side: 'required',
    });
  };
}
test('required dependencies are pinned, ordered before their parent and report client requirements', async () => {
  mockCatalog();
  const result = await resolveContent(
    { ...defaultRuntime, software: 'fabric', version: '1.21.1' },
    'fixture-main',
  );
  assert.deepEqual(
    result.packages.map((v) => v.projectId),
    ['fixture-dependency', 'fixture-project'],
  );
  assert.deepEqual(result.packages[1].dependencies, ['fixture-dependency']);
  assert.equal(result.clientRequired, true);
  assert.equal(result.packages[0].files[0].algorithm, 'sha512');
});
test('content plans reject server-incompatible Minecraft versions before selecting a file', async () => {
  globalThis.fetch = async () => Response.json({ game_versions: ['1.20.1'], loaders: ['fabric'] });
  await assert.rejects(
    () =>
      resolveContent(
        { ...defaultRuntime, software: 'fabric', version: '1.21.1' },
        'fixture-incompatible',
      ),
    /incompatible/,
  );
});
test('local JAR matching reuses compatible provider artifacts and rejects unknown or mismatched files', async () => {
  mockCatalog();
  const runtime = { ...defaultRuntime, software: 'fabric', version: '1.21.1' } as const;
  const result = await resolveUploadedJar(runtime, 'a'.repeat(128), 'mods', []);
  assert.equal(result.packages.length, 2);
  assert.equal(result.packages[1].path, 'mods/Fixture Mod [1.21.1]+1.0.jar');
  assert.equal(result.packages[1].files[0].path, result.packages[1].path);
  assert.throws(
    () =>
      assertAddonPaths(result.packages, [
        { ...result.packages[1], projectId: 'other', enabled: false },
      ]),
    /already used/,
  );
  assert.equal(result.packages[1].files[0].hash, 'a'.repeat(128));
  await assert.rejects(resolveUploadedJar(runtime, '0'.repeat(128), 'mods', []), /No approved/);
  await assert.rejects(resolveUploadedJar(runtime, 'b'.repeat(128), 'mods', []), /server JAR/);
  await assert.rejects(resolveUploadedJar(runtime, 'a'.repeat(128), 'plugins', []), /folder/);
});
