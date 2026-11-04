/** Read-only provider contract probe. No tenant or host mutations. */
import assert from 'node:assert/strict';
import { versions, builds, resolveRuntime } from '../server/catalog/software.ts';
import { searchContent, contentReleases, resolveContent } from '../server/catalog/content.ts';
const cases = [
  ['vanilla', '1.21.1'],
  ['paper', '1.21.1'],
  ['purpur', '1.21.1'],
  ['fabric', '1.21.1'],
  ['forge', '1.20.1'],
  ['neoforge', '1.21.1'],
  ['bedrock', null],
] as const;
for (const [software, game] of cases) {
  const available = await versions(software);
  const version = game || available[0];
  assert(available.includes(version), software + ' lacks requested version');
  const availableBuilds = await builds(software, version);
  const selected = availableBuilds.find((v: any) => v.stable !== false && !v.id.includes('alpha'));
  assert(selected, software + ' lacks build');
  const runtime = await resolveRuntime(software, version, selected.id);
  assert(runtime.files.length);
  assert([8, 16, 17, 21, 25].includes(runtime.java));
  console.log('Provider OK:', software, version, selected.id, 'Java', runtime.java);
}
const fabric = await resolveRuntime('fabric', '1.21.1', (await builds('fabric', '1.21.1'))[0].id);
const search = await searchContent(fabric, 'lithium');
assert(search.hits.some((v: any) => v.slug === 'lithium'));
const release = (await contentReleases(fabric, 'lithium'))[0];
assert(release);
const plan = await resolveContent(fabric, release.id);
assert(plan.packages.length);
assert(plan.packages.every((v) => v.files[0].hash && v.path.startsWith('mods/')));
console.log(
  'Modrinth search, compatibility and dependency plan OK:',
  plan.packages.length,
  'files',
);
