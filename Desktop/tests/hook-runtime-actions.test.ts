import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import type { LookupAddress } from 'node:dns';
import { getEventListeners, once } from 'node:events';
import { open, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { promisify } from 'node:util';
import test, { type TestContext } from 'node:test';
import { copyHookExecutable, hookPost, inspectHookExecutable, type HookResource } from '../electron/hook-runtime-actions';
import { mkdtemp, removeTestProfile } from '../scripts/test-profile.mjs';

const profile = (url: string): Extract<HookResource, { kind: 'http.postProfile' }> => ({
  kind: 'http.postProfile', id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', revision: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
  projectRef: 'a'.repeat(64), name: 'Test endpoint', url, fields: [],
});
const domain = profile('https://hooks.example.test/approved');
const exec = promisify(execFile);
const localAddress = [{ address: '127.0.0.1', family: 4 }];
function delayedLookup() {
  let resolve!: (addresses: LookupAddress[]) => void, reject!: (error: Error) => void;
  const result = new Promise<LookupAddress[]>((accept, fail) => { resolve = accept; reject = fail; });
  return { lookup: () => result, resolve, reject };
}

async function loopback(t: TestContext) {
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.end(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return { profile: profile(`http://127.0.0.1:${address.port}/approved`), requests: () => requests };
}

test('recipe enrollment and staging refuse native quarantine without removing it', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dfsc-hook-recipe-tag-')));
  t.after(() => removeTestProfile(root));
  const source = join(root, 'source.exe');
  await writeFile(source, 'Tag inspection fixture, not an executable.', { mode: 0o700 });
  const approved = await inspectHookExecutable(source);
  const stream = `${source}:Zone.Identifier`, attribute = 'com.apple.quarantine';
  const tag = process.platform === 'win32' ? '[ZoneTransfer]\r\nZoneId=3\r\n' : '0081;00000000;Desktop Hook Test;';
  if (process.platform === 'win32') await writeFile(stream, tag);
  else await exec('/usr/bin/xattr', ['-w', attribute, tag, source]);
  await assert.rejects(inspectHookExecutable(source), /hooks:quarantined-executable/u);
  const file = await open(join(root, 'snapshot.exe'), 'wx', 0o700);
  try {
    await assert.rejects(copyHookExecutable(approved, file, AbortSignal.timeout(3000)), /hooks:quarantined-executable/u);
    assert.equal((await file.stat()).size, 0);
  } finally { await file.close(); }
  assert.equal(process.platform === 'win32' ? await readFile(stream, 'utf8')
    : (await exec('/usr/bin/xattr', ['-p', attribute, source])).stdout.trimEnd(), tag);
});

test('a pre-aborted Hook HTTP action does not start DNS resolution', async () => {
  const reason = new Error('already cancelled');
  const signal = AbortSignal.abort(reason);
  await assert.rejects(hookPost(domain, {}, signal, () => true, async () => assert.fail('lookup ran')), { message: reason.message });
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('the Hook HTTP deadline interrupts a hanging lookup and releases its abort listener', { timeout: 2000 }, async t => {
  const endpoint = await loopback(t);
  const deadline = AbortSignal.timeout(25);
  const signal = AbortSignal.any([new AbortController().signal, deadline]);
  let lookups = 0;
  const { lookup } = delayedLookup();
  await assert.rejects(hookPost(endpoint.profile, {}, signal, () => true, (host, options) => {
    assert.equal(host, '127.0.0.1');
    assert.deepEqual(options, { all: true });
    lookups++;
    return lookup();
  }), { name: 'TimeoutError' });
  assert.equal(lookups, 1);
  assert.equal(endpoint.requests(), 0);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('a late DNS result after cancel cannot resume authorization or send a POST', async t => {
  const endpoint = await loopback(t);
  const controller = new AbortController();
  const lookup = delayedLookup();
  let checks = 0;
  const failure = assert.rejects(hookPost(endpoint.profile, {}, controller.signal, () => { checks++; return true; }, lookup.lookup),
    { name: 'AbortError' });
  controller.abort();
  await failure;
  const before = checks;
  lookup.resolve(localAddress);
  await setImmediate();
  assert.equal(checks, before);
  assert.equal(endpoint.requests(), 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('Hook HTTP rechecks authorization after a successful DNS resolution', async t => {
  const endpoint = await loopback(t);
  const lookup = delayedLookup();
  const { signal } = new AbortController();
  let current = true;
  const failure = assert.rejects(hookPost(endpoint.profile, {}, signal, () => current, lookup.lookup), /hooks:cancelled/u);
  current = false;
  lookup.resolve(localAddress);
  await failure;
  assert.equal(endpoint.requests(), 0);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('cancelled lookups hold the domain DNS slots until they settle but leave literal endpoints available', async t => {
  const endpoint = await loopback(t);
  const abandoned = [delayedLookup(), delayedLookup()];
  const controller = new AbortController();
  const failures = abandoned.map(({ lookup }) =>
    assert.rejects(hookPost(domain, {}, controller.signal, () => true, lookup), { name: 'AbortError' }));
  controller.abort();
  await Promise.all(failures);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const active = new AbortController();
  await assert.rejects(hookPost(domain, {}, active.signal, () => true, async () => assert.fail('raw DNS overflow')), /hooks:dns-busy/u);
  await hookPost(endpoint.profile, {}, AbortSignal.timeout(2000), () => true);
  assert.equal(endpoint.requests(), 1);
  abandoned[0].reject(new Error('late DNS error'));
  abandoned[1].resolve([]);
  await setImmediate();
  await assert.rejects(hookPost(domain, {}, active.signal, () => true, async () => []), /hooks:invalid-endpoint/u);
  assert.equal(getEventListeners(active.signal, 'abort').length, 0);
});
