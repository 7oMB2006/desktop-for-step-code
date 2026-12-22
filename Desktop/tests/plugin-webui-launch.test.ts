import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { issuePluginWebuiTicket } from '../electron/plugin-webui-launch';
import { parseWebui } from '../electron/plugin-library.mjs';

test('managed WebUI declarations require a packaged entry, fixed auth, and a local path', () => {
  const declaration = { port: 8871, guide: 'docs/webui.md', auth: 'local-ticket-v1', managedEntry: 'dist/webui.mjs' };
  assert.deepEqual(parseWebui(declaration), { ...declaration, path: '/' });
  assert.equal(parseWebui({ ...declaration, storage: 'directories-v1' }).storage, 'directories-v1');
  assert.throws(() => parseWebui({ ...declaration, storage: '../' }));
  for (const invalid of [{ path: '//another-host' }, { path: '/a/../b' }, { port: 0 }, { managedEntry: 'dist/../server.mjs' },
    { managedEntry: 'dist/server.mjs\n' }, { auth: undefined }, { hostname: 'localhost' }])
    assert.throws(() => parseWebui({ ...declaration, ...invalid }));
});

test('a loopback listener cannot stand in for an owned WebUI service', async () => {
  const instance = randomUUID(), key = randomBytes(32);
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    assert.equal(req.url, '/.well-known/dfsc-webui/issue');
    req.on('data', chunk => assert.ok(!String(chunk).includes(key.toString('base64url'))));
    req.on('end', () => res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({
      ticket: randomBytes(32).toString('base64url'), proof: randomBytes(32).toString('base64url'),
    })));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const { port } = address;
    await assert.rejects(issuePluginWebuiTicket(instance, port, key), /webui-unverified/);
    assert.equal(calls, 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
