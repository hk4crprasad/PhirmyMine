import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressSlug, addressRecords, syncAddress } from '../server/addresses.ts';
test('address labels are normalized, bounded and cannot target reserved hostnames', () => {
  assert.equal(addressSlug('My-World'), 'my-world');
  for (const slug of [
    'app',
    'api',
    'panel',
    'a',
    '-test',
    'test-',
    '../root',
    'foo.bar',
    'foo_mc',
    'x'.repeat(33),
  ])
    assert.throws(() => addressSlug(slug));
  const records = addressRecords('my-world', 25569);
  assert.equal(records[0].name, 'my-world.mc.phirmy.com');
  assert.equal(records[0].proxied, false);
  assert.deepEqual(records[1].data, {
    priority: 0,
    weight: 5,
    port: 25569,
    target: 'mc.phirmy.com',
  });
  assert.throws(() => addressRecords('my-world', 22));
});
test('DNS synchronization reconciles unknown creates and deletes only owned exact records', async () => {
  const store: any[] = [];
  let creates = 0;
  const calls: any[] = [];
  const entry = {
    slug: 'disposable',
    server_id: '11111111-1111-4111-8111-111111111111',
    java_port: 25568,
    desired: 'present',
  };
  const request = async (path: string, method = 'GET', body?: any) => {
    calls.push([path, method]);
    if (method === 'GET') {
      const url = new URL('https://example.invalid' + path);
      return store.filter(
        (v) => v.name === url.searchParams.get('name') && v.type === url.searchParams.get('type'),
      );
    }
    if (method === 'POST') {
      creates++;
      const value = { ...body, id: String(creates).padStart(32, '0') };
      store.push(value);
      if (creates === 1) throw new Error('Unknown network result');
      return value;
    }
    if (method === 'DELETE') {
      const index = store.findIndex((v) => path.endsWith(v.id));
      assert.ok(index >= 0);
      store.splice(index, 1);
      return {};
    }
    throw new Error('Unexpected request');
  };
  await assert.rejects(syncAddress(entry, 'a'.repeat(32), request));
  await syncAddress(entry, 'a'.repeat(32), request);
  assert.equal(creates, 2);
  assert.equal(store.length, 2);
  await syncAddress(entry, 'a'.repeat(32), request);
  assert.equal(creates, 2);
  store[0].comment = 'operator-owned';
  await assert.rejects(
    syncAddress({ ...entry, desired: 'absent' }, 'a'.repeat(32), request),
    /protected/,
  );
  assert.equal(store.length, 2);
  store[0].comment = store[1].comment;
  await syncAddress({ ...entry, desired: 'absent' }, 'a'.repeat(32), request);
  assert.equal(store.length, 0);
  assert.ok(calls.every(([path]) => path.startsWith('/zones/' + 'a'.repeat(32) + '/dns_records')));
});
