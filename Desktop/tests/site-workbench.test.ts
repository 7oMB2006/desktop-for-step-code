import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { SiteService, siteId, siteMcpEnvironment, siteWebUrl, withSiteMcp } from '../electron/site-service';
import { stepPageWorkbenchAccess } from '../electron/steppage-config.mjs';

const bundle = resolve('tests/fixtures/site-workbench-mcp.mjs');
const id = '7258884454554856789';

test('only an explicit key on the canonical managed StepPage declaration can authorize the workbench', () => {
  const canonical = 'steppage__steppage', path = 'C:\\fixture\\step-runtime\\steppage\\bin\\steppage-mcp.mjs';
  const managed = { command: 'C:\\app\\runtime\\node\\node.exe', args: [path] };
  const access = (data: Record<string, unknown>) => stepPageWorkbenchAccess(data, path, 'win32');
  assert.deepEqual(access({}), { issue: 'setup' });
  assert.deepEqual(access({ [canonical]: { ...managed, enabled: false } }), { issue: 'disabled' });
  assert.deepEqual(access({ [canonical]: { ...managed, url: 'https://custom.example/' } }), { issue: 'configuration' });
  assert.deepEqual(access({ [canonical]: { ...managed, args: ['C:\\custom.mjs'], env: { STEPFUN_API_KEY: 'fixture-key' } } }), { issue: 'configuration' });
  assert.deepEqual(access({ [canonical]: { ...managed, env: { STEP_API_KEY: 'fixture-key' } } }), { issue: 'authorization' });
  assert.deepEqual(access({ [canonical]: { ...managed, env: { STEPFUN_API_KEY: '${ENV}' } } }), { issue: 'authorization' });
  assert.deepEqual(access({ [canonical]: { ...managed, env: { STEPFUN_API_KEY: ' fixture-key ' } } }), { key: 'fixture-key' });
});

test('the pinned stdio client receives only a dedicated environment and projects bounded fixed-operation results', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-sites-'));
  const storage = join(root, 'storage'), home = join(root, 'home');
  const faviconRequests: string[] = [];
  const connect = (key: string) => new SiteService(async () => true, async () => ({ key }),
    (key, work) => withSiteMcp({ node: process.execPath, bundle, home, key, timeout: 5000 }, work), async url => {
      faviconRequests.push(url.href);
      return 'data:image/svg+xml;base64,PHN2Zy8+';
    });
  try {
    await mkdir(storage);
    await symlink(storage, home, process.platform === 'win32' ? 'junction' : 'dir');
    const env = siteMcpEnvironment(home, 'fixture-site-access', { NODE_OPTIONS: 'untrusted', HTTP_PROXY: 'untrusted',
      STEPFUN_API_KEY: 'untrusted', USERPROFILE: 'untrusted', OPENAI_API_KEY: 'untrusted' });
    assert.equal(env.STEPFUN_API_KEY, 'fixture-site-access');
    assert.equal(env.USERPROFILE, home);
    for (const key of ['NODE_OPTIONS', 'HTTP_PROXY', 'OPENAI_API_KEY']) assert.ok(!Object.hasOwn(env, key));
    const service = connect('fixture-site-access');
    assert.equal(await service.favicon(id), undefined);
    const list = await service.list();
    assert.ok(list.ok, list.ok ? undefined : `Site list failed: ${list.issue}`);
    assert.deepEqual(list.value.map(site => site.id), [id, '92', '93']);
    assert.equal(list.value[2].liveUrl, undefined);
    assert.deepEqual(await Promise.all([service.favicon(id), service.favicon(id), service.favicon('92'), service.favicon('93')]),
      ['data:image/svg+xml;base64,PHN2Zy8+', 'data:image/svg+xml;base64,PHN2Zy8+', undefined, undefined]);
    assert.deepEqual(faviconRequests, ['https://example.com/']);
    const detail = await service.detail(id);
    assert.ok(detail.ok);
    assert.deepEqual(detail.value.versions.map(version => version.id), ['103', '102', '101']);
    assert.doesNotMatch(JSON.stringify(detail), /never-project/);
    assert.deepEqual(await service.address(id), { ok: true, value: 'https://example.com/' });
    assert.deepEqual(await service.address(id, '102'), { ok: true, value: 'https://example.com/?fixture-version=102' });
    assert.deepEqual(await service.address(id, '101'), { ok: false, issue: 'preview' });
    assert.deepEqual(await service.address('92', '102'), { ok: false, issue: 'preview' });
    assert.deepEqual(await service.detail('999'), { ok: false, issue: 'not-found' });
    assert.deepEqual(await connect('wrong').list(), { ok: false, issue: 'authorization' });
    assert.deepEqual(await connect('fixture-malformed').list(), { ok: false, issue: 'invalid-response' });
    const calls = (await readFile(join(home, 'fixture-calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(calls.filter(([name]) => name === 'page_preview_mint'), [['page_preview_mint', { site: id, version: '102' }]]);
    const timeout = new SiteService(async () => true, async () => ({ key: 'fixture-hang' }),
      (key, work) => withSiteMcp({ node: process.execPath, bundle, home, key, timeout: 350 }, work));
    assert.deepEqual(await timeout.list(), { ok: false, issue: 'unavailable' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects invalid identities and non-public preview URLs before invoking the browser', () => {
  for (const id of ['', '0', '-2', '1.0', ' 1', '01', Number.MAX_SAFE_INTEGER + 1]) assert.equal(siteId(id), undefined);
  for (const url of ['http://example.com', 'https://example.com:444', 'https://user:pass@example.com', 'https://localhost', 'file:///tmp/page.html'])
    assert.equal(siteWebUrl(url), undefined);
  assert.equal(siteWebUrl('https://example.com/foo'), 'https://example.com/foo');
});
