/** Operator API verification using a temporary identity; never submits a free creation label. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { config } from '../server/config.ts';
import { db, exec, rows } from '../server/db.ts';
import { hash } from '../server/app.ts';

if (
  process.getuid?.() !== 0 ||
  process.env.PHIRMY_RUN_ADDRESS_ONBOARDING_PROBE !== 'true' ||
  config.db.database !== 'phirmy'
)
  throw new Error('Explicit root address-onboarding probe required');
const owner = randomUUID(),
  raw = randomBytes(32).toString('hex'),
  csrf = randomBytes(32).toString('hex');
const report: any = {
  release: JSON.parse(await readFile('/etc/phirmy/release.json', 'utf8')).release,
  startedAt: new Date().toISOString(),
  noGameRequested: true,
};
async function request(path: string, body?: unknown, authenticated = true) {
  const response = await fetch('http://127.0.0.1:3100' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Origin: config.dashboard,
      ...(authenticated ? { Cookie: config.cookie + '=' + raw, 'X-CSRF-Token': csrf } : {}),
      ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
  });
  return { status: response.status, data: (await response.json()) as any };
}
try {
  for (let attempt = 0; ; attempt++) {
    try {
      if ((await request('/health/ready', undefined, false)).status === 200) break;
    } catch {
      /* API activation may still be completing. */
    }
    if (attempt === 20) throw new Error('API readiness timed out');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await exec(
    'INSERT INTO users(id,google_sub,email,name,invited_at) VALUES (?,?,?,?,UTC_TIMESTAMP(3))',
    [
      owner,
      'address-onboarding-' + owner,
      'address-onboarding-' + owner + '@example.invalid',
      'Disposable address check',
    ],
  );
  await exec(
    'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE))',
    [hash(raw), owner, csrf],
  );
  const free = 'probe-' + owner.slice(0, 8);
  assert.equal((await rows('SELECT slug FROM server_addresses WHERE slug=?', [free])).length, 0);
  assert.equal(
    (await request('/v1/addresses/availability?slug=' + free, undefined, false)).status,
    401,
  );
  let result = await request('/v1/addresses/availability?slug=' + free);
  assert.equal(result.status, 200);
  assert.equal(result.data.available, true);
  report.availability = true;
  for (const label of [undefined, 'mc.phirmy.com', 'support', '../invalid']) {
    const body = {
      name: 'Disposable address check',
      acceptEula: true,
      ...(label ? { addressSlug: label } : {}),
    };
    assert.equal((await request('/v1/servers', body)).status, 400);
  }
  report.requiredAndValidated = true;
  const [taken] = await rows(
    "SELECT slug FROM server_addresses WHERE desired='present' ORDER BY created_at LIMIT 1",
  );
  assert(taken, 'An existing address is required for the no-workload collision check');
  result = await request('/v1/addresses/availability?slug=' + taken.slug);
  assert.equal(result.status, 200);
  assert.equal(result.data.available, false);
  assert.equal(
    (
      await request('/v1/servers', {
        name: 'Disposable address check',
        addressSlug: taken.slug,
        acceptEula: true,
      })
    ).status,
    409,
  );
  report.takenRejected = true;
  assert.equal((await rows('SELECT id FROM servers WHERE owner_id=?', [owner])).length, 0);
  assert.equal((await rows('SELECT id FROM operations WHERE actor_id=?', [owner])).length, 0);
  report.noPartialCreation = true;
  report.passed = true;
  console.log(
    'Installed onboarding API passed: authenticated availability, required/valid address, collision rejection and no partial server/workload.',
  );
} finally {
  await exec('DELETE FROM sessions WHERE user_id=?', [owner]);
  if ((await rows('SELECT id FROM servers WHERE owner_id=?', [owner])).length === 0) {
    await exec('DELETE FROM users WHERE id=?', [owner]);
    report.cleaned = true;
  } else {
    await exec('UPDATE users SET suspended=TRUE WHERE id=?', [owner]);
    report.passed = false;
    report.cleaned = false;
  }
  report.finishedAt = new Date().toISOString();
  await writeFile(
    '/var/lib/phirmy/address-onboarding-verified.json',
    JSON.stringify(report, null, 2),
    { mode: 0o600 },
  );
  await db.end();
}
process.exit(0);
