import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, link, lstat, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, writeFile, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { CapabilityService } from '../electron/capability-service';
import { LocalPluginWatch } from '../electron/local-plugin-watch';
import { isolatedEnvironment } from '../electron/runtime';
import { removeLinkEntry } from './fixtures/artifact-cleanup';
import { usesPublicProtocol } from './fixtures/public-evaluation';
import type { CapabilityMutation } from '../src/capabilities';

const runtime = resolve(process.env.DESKTOP_TEST_RUNTIME ?? 'runtime');
const iconPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCj0AAAAASUVORK5CYII=', 'base64');
async function fixture(t: test.TestContext) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'desktop-capabilities-')));
  const root = join(folder, 'desktop');
  await mkdir(join(root, 'agent'), { recursive: true });
  const createService = () => new CapabilityService({
    root, runtime, node: join(runtime, 'node', process.platform === 'win32' ? 'node.exe' : 'node'),
    environment: () => isolatedEnvironment(root),
  });
  const service = createService();
  t.after(async () => {
    await service.stop();
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { folder, root, service, createService };
}
async function marketplace(folder: string, options: { id?: string; link?: boolean } = {}) {
  const source = join(folder, 'fixture-market');
  await mkdir(join(source, '.step-plugin'), { recursive: true });
  await mkdir(join(source, 'example', 'skills', 'review'), { recursive: true });
  await writeFile(join(source, '.step-plugin', 'marketplace.json'), JSON.stringify({
    name: 'fixture-community', plugins: [{ name: 'example', source: './example', description: 'Fixture tools' }],
  }));
  await writeFile(join(source, 'example', 'step.plugin.json'), JSON.stringify({
    id: options.id ?? 'example', name: 'Example plugin', version: '1.0.0',
    mcpServers: { tools: { command: 'fixture-never-run', env: { PRIVATE_KEY: 'fixture-private-value' } } },
    skills: ['skills'],
  }));
  await writeFile(join(source, 'example', 'skills', 'review', 'SKILL.md'),
    '---\nname: review\ndescription: Fixture review\n---\n\nNever execute this fixture.\n');
  await writeFile(join(source, 'example', 'skills', 'review', 'notes.md'), 'Plugin supporting note.');
  return source;
}

test('explicit initialization materializes the built-in market; catalog reads never initialize storage', async t => {
  const { root, service } = await fixture(t);
  const before = await readdir(root);
  const empty = await service.catalog();
  assert.deepEqual(empty.marketplaces, []);
  assert.deepEqual(await readdir(root), before);
  await assert.rejects(readFile(join(root, 'config.toml')), { code: 'ENOENT' });
  await service.initialize();
  await assert.rejects(readFile(join(root, 'config.toml')), { code: 'ENOENT' });
  const first = await service.catalog();
  assert.ok(first.marketplaces.some(source => source.kind === 'builtin'));
  assert.deepEqual(first.plugins, []);
  assert.ok(first.available.some(plugin => plugin.name === 'playwright'));
  assert.deepEqual(first.skills, []);
  assert.deepEqual(first.mcp, []);
  const second = await service.catalog();
  assert.deepEqual(second, first);
  assert.ok((await readFile(join(root, 'marketplaces', first.marketplaces[0].name, '.step-plugin/marketplace.json'), 'utf8')).length);
});

test('only a unique runtime-preinstalled StepPage copy is identified for setup without an install receipt', async t => {
  const { root, service } = await fixture(t);
  await service.initialize();
  const entry = async () => (await service.catalog()).available.find(plugin => plugin.name === 'steppage')!;
  const original = await entry();
  const source = join(root, 'marketplaces', original.marketplace, 'steppage');
  const manifest = await readFile(join(source, 'step.plugin.json'));
  const plugin = join(root, 'plugins', 'steppage');
  await cp(source, plugin, { recursive: true });
  assert.equal((await entry()).runtimePreinstalled, undefined, 'Matching files alone do not prove preinstallation');
  await writeFile(join(root, 'plugins', '.stepcode-preinstalled'), '["steppage"]');
  const preinstalled = await entry();
  assert.equal(preinstalled.runtimePreinstalled, true);
  assert.equal(preinstalled.installed, false, 'Runtime preinstallation is not a Desktop install receipt');
  assert.equal(preinstalled.blocked, true);
  assert.equal(preinstalled.installedId, undefined);
  assert.equal((await service.catalog()).available.find(item => item.name === 'playwright')?.runtimePreinstalled, undefined);
  await assert.rejects(service.mutate({ action: 'plugin-install', name: preinstalled.name, marketplace: preinstalled.marketplace }));

  if (await usesPublicProtocol(runtime)) {
    const skill = join(plugin, 'skills', 'steppage-site', 'SKILL.md');
    const bytes = await readFile(skill);
    await writeFile(skill, 'Changed skill');
    assert.equal((await entry()).runtimePreinstalled, undefined, 'The manifest and markers cannot vouch for a changed skill');
    await writeFile(skill, bytes);
    const marker = join(plugin, '.stepcode-builtin.json');
    const metadata = await readFile(marker);
    await writeFile(marker, '{}');
    assert.equal((await entry()).runtimePreinstalled, undefined, 'The refresh marker is part of the reviewed bytes');
    await writeFile(marker, metadata);
    assert.equal((await entry()).runtimePreinstalled, true);

    const config = join(root, 'config.toml');
    const disabled = '[plugins.steppage]\nenabled = false\n';
    assert.ok((await service.catalog()).skills.some(item => item.name === 'steppage-site'));
    await writeFile(config, disabled);
    assert.ok(!(await service.catalog()).skills.some(item => item.name === 'steppage-site'));
    assert.equal(await readFile(config, 'utf8'), disabled);
    await rm(config);
  }

  await writeFile(join(plugin, 'step.plugin.json'), JSON.stringify({ ...JSON.parse(manifest.toString('utf8')), description: 'Modified copy' }));
  assert.equal((await entry()).runtimePreinstalled, undefined, 'A changed copy is still a conflict');
  assert.equal((await entry()).blocked, true);

  await writeFile(join(plugin, 'step.plugin.json'), manifest);
  const duplicate = join(root, 'plugins', 'other-steppage');
  await mkdir(duplicate);
  await writeFile(join(duplicate, 'step.plugin.json'), manifest);
  assert.equal((await entry()).runtimePreinstalled, undefined, 'A duplicate ID is still a conflict');
  assert.equal((await entry()).blocked, true);
});

test('marketplace install, plugin resources, and uninstall follow upstream folder identity', async t => {
  const { folder, service, root } = await fixture(t);
  const source = await marketplace(folder, { id: 'manifest-id' });
  await service.mutate({ action: 'marketplace-add', source });
  let catalog = await service.catalog();
  const entry = catalog.available.find(plugin => plugin.name === 'example')!;
  assert.equal(entry.installed, false);
  await service.mutate({ action: 'plugin-install', name: entry.name, marketplace: entry.marketplace });
  catalog = await service.catalog();
  assert.equal(catalog.plugins[0].id, 'manifest-id');
  assert.equal(catalog.available.find(plugin => plugin.name === 'example')?.installed, true);
  assert.ok(catalog.mcp.some(server => server.name === 'manifest-id__tools' && server.source === 'plugin'));
  assert.ok(catalog.skills.some(skill => skill.name === 'review' && skill.source === 'plugin'
    && skill.pluginName === 'Example plugin' && !skill.toggleable && !skill.deletable));
  const pluginSkill = catalog.skills.find(skill => skill.name === 'review')!;
  assert.deepEqual((await service.draftSkills()).find(command => command.name === 'skill:review'),
    { name: 'skill:review', description: pluginSkill.description, source: 'skill' });
  const detail = await service.skillDetail(pluginSkill.id);
  assert.equal(detail.editable, false);
  assert.equal(detail.manageFiles, false);
  assert.match(detail.document?.text ?? '', /Never execute this fixture/);
  assert.deepEqual(detail.files.map(file => file.path), ['notes.md']);
  assert.equal((await service.skillFile(pluginSkill.id, detail.files[0].id)).text, 'Plugin supporting note.');
  await assert.rejects(service.mutate({ action: 'skill-mode', id: pluginSkill.id, mode: 'off' }), /read-only/);
  await assert.rejects(service.mutate({ action: 'skill-file-save', id: pluginSkill.id, path: 'notes.md', text: 'never' }), /read-only/);
  assert.doesNotMatch(JSON.stringify(catalog), /fixture-private-value/);
  await assert.rejects(service.mutate({ action: 'plugin-install', name: entry.name, marketplace: entry.marketplace }));
  await service.mutate({ action: 'plugin-remove', id: 'manifest-id' });
  assert.equal((await service.catalog()).plugins.length, 0);
  await assert.rejects(readFile(join(root, 'plugins', 'example', 'step.plugin.json')));
});

for (const target of ['plugin', 'marketplace'] as const) {
  test(`Windows ${target} directory in use reports a filesystem failure and permits retry after release`,
    { skip: process.platform !== 'win32' }, async t => {
      const { folder, service, root } = await fixture(t);
      const source = await marketplace(folder);
      await service.mutate({ action: 'marketplace-add', source });
      const catalog = await service.catalog();
      const market = catalog.marketplaces.find(item => item.kind === 'local')!;
      const entry = catalog.available.find(item => item.name === 'example')!;
      await service.mutate({ action: 'plugin-install', name: entry.name, marketplace: entry.marketplace });
      const directory = join(root, target === 'plugin' ? 'plugins' : 'marketplaces',
        target === 'plugin' ? entry.name : market.name);
      const holder = spawn(process.execPath, ['-e', 'process.stdout.write("ready\\n");process.stdin.resume()'],
        { cwd: directory, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const ended = once(holder, 'exit');
      const release = async () => { holder.stdin.end(); await ended; };
      try {
        await Promise.race([once(holder.stdout, 'data'), once(holder, 'error').then(([error]) => Promise.reject(error))]);
        const input: CapabilityMutation = target === 'plugin' ? { action: 'plugin-remove', id: 'example' }
          : { action: 'marketplace-remove', name: market.name };
        await assert.rejects(service.mutate(input),
          /capability:(?:operation-denied|file-in-use|directory-not-empty)/);
        await release();
        await service.mutate(input);
        if (target === 'plugin') assert.equal((await service.catalog()).plugins.length, 0);
        else assert.equal((await service.catalog()).marketplaces.some(item => item.name === market.name), false);
      } finally {
        if (holder.exitCode === null) await release();
      }
    });
}

test('DFSC Beta PNG icons survive installation while invalid paths and files fall back', async t => {
  const { folder, service, root } = await fixture(t);
  const source = await marketplace(folder);
  const manifestPath = join(source, 'example', 'step.plugin.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  await writeFile(manifestPath, JSON.stringify({ ...manifest, icon: 'logo.png' }));
  await writeFile(join(source, 'example', 'logo.png'), iconPng);
  await service.mutate({ action: 'marketplace-add', source });
  const entry = (await service.catalog()).available.find(plugin => plugin.name === 'example')!;
  assert.deepEqual(entry.icon, { kind: 'png', dataUrl: `data:image/png;base64,${iconPng.toString('base64')}` });
  await service.mutate({ action: 'plugin-install', name: entry.name, marketplace: entry.marketplace });
  const directory = join(root, 'plugins', 'example');
  assert.deepEqual((await service.catalog()).plugins[0].icon, entry.icon);
  for (const icon of ['../logo.png', 'https://example.invalid/logo.png', 'C:\\private\\logo.png', 'logo.svg', 'missing.png']) {
    await writeFile(join(directory, 'step.plugin.json'), JSON.stringify({ ...manifest, icon }));
    assert.equal((await service.catalog()).plugins[0].icon, undefined, icon);
  }
  await writeFile(join(directory, 'step.plugin.json'), JSON.stringify({ ...manifest, icon: 'logo.png' }));
  for (const bytes of [Buffer.from('<svg/>'), Buffer.alloc(128 * 1024 + 1), (() => {
    const bytes = Buffer.from(iconPng); bytes.writeUInt32BE(513, 16); return bytes;
  })()]) {
    await writeFile(join(directory, 'logo.png'), bytes);
    assert.equal((await service.catalog()).plugins[0].icon, undefined);
  }
  const external = join(folder, 'external-images');
  const linked = join(directory, 'linked');
  let created = false;
  try {
    await mkdir(external);
    await writeFile(join(external, 'logo.png'), iconPng);
    await symlink(external, linked, process.platform === 'win32' ? 'junction' : 'dir');
    created = true;
    await writeFile(join(directory, 'step.plugin.json'), JSON.stringify({ ...manifest, icon: 'linked/logo.png' }));
    assert.equal((await service.catalog()).plugins[0].icon, undefined);
  } finally {
    // A dangling junction stalls the fixture's recursive rm on Windows.
    if (created) await removeLinkEntry(linked);
  }
});

test('built-in plugin placeholders use Step branding, not a third-party matching id', async t => {
  const { service, root } = await fixture(t);
  await service.initialize();
  const entry = (await service.catalog()).available.find(plugin => plugin.name === 'playwright')!;
  assert.deepEqual(entry.icon, { kind: 'step' });
  assert.ok(entry.package?.ref);
  await service.mutate({ action: 'plugin-install', name: entry.name, marketplace: entry.marketplace, ref: entry.package.ref });
  assert.deepEqual((await service.catalog()).plugins[0].icon, { kind: 'step' });
  const path = join(root, 'plugins', 'playwright', 'step.plugin.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...manifest, description: 'A different plugin using the same id' }));
  assert.equal((await service.catalog()).plugins[0].icon, undefined);
});

test('plugin MCP disable uses an override and enable removes only that override', async t => {
  const { folder, root, service } = await fixture(t);
  await service.mutate({ action: 'marketplace-add', source: await marketplace(folder) });
  const entry = (await service.catalog()).available.find(plugin => plugin.name === 'example')!;
  await service.mutate({ action: 'plugin-install', name: entry.name, marketplace: entry.marketplace });
  await service.mutate({ action: 'mcp-toggle', name: 'example__tools', enabled: false });
  assert.equal((await service.catalog()).mcp.find(server => server.name === 'example__tools')?.enabled, false);
  const disabled = await readFile(join(root, 'config.toml'), 'utf8');
  assert.match(disabled, /enabled = false/);
  await service.mutate({ action: 'mcp-toggle', name: 'example__tools', enabled: true });
  assert.equal((await service.catalog()).mcp.find(server => server.name === 'example__tools')?.enabled, true);
  assert.doesNotMatch(await readFile(join(root, 'config.toml'), 'utf8'), /example__tools/);
});

test('standalone MCP names and namespaced plugin consumers keep independent enable intent', async t => {
  const { folder, root, service } = await fixture(t);
  await service.mutate({ action: 'marketplace-add', source: await marketplace(folder) });
  await service.mutate({ action: 'plugin-install', name: 'example', marketplace: 'fixture-community' });
  await writeFile(join(root, 'config.toml'), `
[mcp_servers.example_tools]
command = "standalone-never-run"
enabled = false
`);
  let catalog = await service.catalog();
  assert.equal(catalog.mcp.find(server => server.name === 'example_tools')?.source, 'user');
  assert.equal(catalog.mcp.find(server => server.name === 'example_tools')?.pluginId, undefined);
  assert.equal(catalog.mcp.find(server => server.name === 'example_tools')?.enabled, false);
  assert.equal(catalog.mcp.find(server => server.name === 'example__tools')?.enabled, true,
    'Disabling a similarly named standalone service must not silently disable a distinct plugin consumer');
  await service.mutate({ action: 'plugin-toggle', id: 'example', enabled: false });
  catalog = await service.catalog();
  assert.equal(catalog.mcp.find(server => server.name === 'example__tools')?.enabled, false);
  assert.equal(catalog.mcp.find(server => server.name === 'example_tools')?.enabled, false);
  await service.mutate({ action: 'mcp-toggle', name: 'example_tools', enabled: true });
  catalog = await service.catalog();
  assert.equal(catalog.mcp.find(server => server.name === 'example__tools')?.enabled, false);
  assert.equal(catalog.mcp.find(server => server.name === 'example_tools')?.enabled, true);
});

test('resource-only plugins have no MCP consumers or service enable intent', async t => {
  const { folder, service } = await fixture(t);
  const source = await marketplace(folder);
  const path = join(source, 'example', 'step.plugin.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...manifest, mcpServers: {} }));
  await service.mutate({ action: 'marketplace-add', source });
  await service.mutate({ action: 'plugin-install', name: 'example', marketplace: 'fixture-community' });
  const catalog = await service.catalog();
  assert.deepEqual(catalog.plugins[0].mcpServers, []);
  assert.deepEqual(catalog.mcp, []);
  await assert.rejects(service.mutate({ action: 'plugin-toggle', id: 'example', enabled: true }), /not-found/);
});

test('plugin service switch toggles all exact-owned servers atomically and preserves private overrides', async t => {
  const { folder, root, service } = await fixture(t);
  const source = await marketplace(folder);
  const manifestPath = join(source, 'example', 'step.plugin.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.repository = { url: 'git+https://github.com/example/research.git' };
  manifest.mcpServers.second = { command: 'fixture-never-run' };
  await writeFile(manifestPath, JSON.stringify(manifest));
  await service.mutate({ action: 'marketplace-add', source });
  await service.mutate({ action: 'plugin-install', name: 'example', marketplace: 'fixture-community' });
  await writeFile(join(root, 'config.toml'), `
[mcp_servers.example__tools]
command = "private-command"
tool_timeout_sec = 82
[mcp_servers.example__tools.env]
PRIVATE_KEY = "preserve-private-value"
[mcp_servers.example__extra__tools]
command = "unrelated-command"
enabled = true
`);
  const initial = await service.catalog();
  assert.equal(initial.plugins[0].repository, 'https://github.com/example/research');
  assert.equal(initial.available.find(plugin => plugin.name === 'example')?.installedId, 'example');
  assert.equal(initial.mcp.find(server => server.name === 'example__tools')?.pluginId, 'example');
  await service.mutate({ action: 'plugin-toggle', id: 'example', enabled: false });
  const disabled = await service.catalog();
  assert.equal(disabled.mcp.filter(server => server.pluginId === 'example' && !server.enabled).length, 2);
  assert.equal(disabled.mcp.find(server => server.name === 'example__extra__tools')?.enabled, true);
  await service.mutate({ action: 'plugin-toggle', id: 'example', enabled: true });
  assert.equal((await service.catalog()).mcp.filter(server => server.pluginId === 'example' && server.enabled).length, 2);
  const saved = await readFile(join(root, 'config.toml'), 'utf8');
  assert.match(saved, /preserve-private-value/); assert.match(saved, /tool_timeout_sec = 82/);
  assert.doesNotMatch(JSON.stringify(await service.catalog()), /preserve-private-value/);
});

test('project links accept only credential-free HTTPS GitHub repositories', async () => {
  const { pluginRepository } = await import(pathToFileURL(resolve('electron/capability-settings.mjs')).href);
  assert.equal(pluginRepository('git+https://github.com/example/repo.git'), 'https://github.com/example/repo');
  for (const value of ['https://user:secret@github.com/a/b', 'javascript:alert(1)', 'https://github.com/a/b?key=secret',
    'https://github.com/a/b#secret', 'https://evil.example/a/b', 'https://github.com/a/b/issues'])
    assert.equal(pluginRepository(value), undefined);
});

test('MCP toggle preserves credentials, allowlists, headers, and timeouts', async t => {
  const { root, service } = await fixture(t);
  await writeFile(join(root, 'config.toml'), `
[mcp_servers.custom]
url = "https://example.invalid/mcp"
enabled_tools = []
tool_timeout_sec = 42
[mcp_servers.custom.http_headers]
Authorization = "fixture-secret-header"
`);
  await service.mutate({ action: 'mcp-toggle', name: 'custom', enabled: false });
  await service.mutate({ action: 'mcp-toggle', name: 'custom', enabled: true });
  const saved = await readFile(join(root, 'config.toml'), 'utf8');
  assert.match(saved, /fixture-secret-header/);
  assert.match(saved, /enabled_tools = \[\]/);
  assert.match(saved, /tool_timeout_sec = 42/);
  assert.doesNotMatch(JSON.stringify(await service.catalog()), /fixture-secret-header/);
});

test('skills can be created, switched using upstream settings rules, and deleted', async t => {
  const { root, service } = await fixture(t);
  await service.mutate({ action: 'skill-create', name: 'local-review', description: 'Use for "reviews": safely',
    instructions: 'Review the task.' });
  const skill = (await service.catalog()).skills.find(item => item.name === 'local-review')!;
  assert.deepEqual(await service.draftSkills(), [{ name: 'skill:local-review', description: skill.description, source: 'skill' }]);
  assert.ok(skill.enabled && skill.toggleable && skill.deletable);
  assert.match(skill.id, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(skill.id, /SKILL.md/);
  await service.mutate({ action: 'skill-toggle', id: skill.id, enabled: false });
  assert.deepEqual(await service.draftSkills(), []);
  assert.equal((await service.catalog()).skills.find(item => item.id === skill.id)?.enabled, false);
  await service.mutate({ action: 'skill-toggle', id: skill.id, enabled: true });
  assert.equal((await service.catalog()).skills.find(item => item.id === skill.id)?.enabled, true);
  await service.mutate({ action: 'skill-remove', id: skill.id });
  assert.equal((await service.catalog()).skills.length, 0);
  await assert.rejects(readFile(join(root, 'agent', 'skills', 'local-review', 'SKILL.md')));
});

test('skill import copies its resources without touching its source and rejects duplicates', async t => {
  const { folder, root, service } = await fixture(t);
  const source = join(folder, 'import-me');
  await mkdir(join(source, 'references'), { recursive: true });
  await writeFile(join(source, 'SKILL.md'), '---\nname: imported\ndescription: Import fixture\n---\nUse references.');
  await writeFile(join(source, 'references', 'note.md'), 'Fixture reference.');
  const imported = await service.importSkill(source);
  assert.equal((await service.catalog()).skills.find(skill => skill.name === 'imported')?.deletable, true);
  assert.equal((await service.catalog()).skills.find(skill => skill.name === 'imported')?.id, imported.skillId);
  assert.equal(await readFile(join(root, 'agent/skills/imported/references/note.md'), 'utf8'), 'Fixture reference.');
  await assert.rejects(service.importSkill(source), /already-exists/);
  assert.match(await readFile(join(source, 'SKILL.md'), 'utf8'), /Import fixture/);
});

test('skill detail edits description and instructions without replacing unrelated YAML', async t => {
  const { root, service } = await fixture(t);
  const created = await service.mutate({ action: 'skill-create', name: 'editable', description: 'Original description',
    instructions: 'Original body.' });
  const id = created.skillId!;
  const file = join(root, 'agent', 'skills', 'editable', 'SKILL.md');
  await writeFile(file, '\uFEFF---\r\nname: editable\r\n# External metadata\r\nmeta:\r\n  description: keep me\r\n'
    + 'description: >-\r\n  Long initial description\r\n  with another line\r\n---\r\n\r\nOriginal body.\r\n', 'utf8');
  const first = await service.skillDetail(id);
  assert.equal(first.editable, true);
  assert.equal(first.manageFiles, true);
  assert.equal(first.document?.body, 'Original body.');
  assert.equal(first.document?.description, 'Long initial description with another line');
  await service.mutate({ action: 'skill-save', id, revision: first.document!.revision,
    description: 'Edited: "description"', instructions: 'New body.\n\n- Bullet' });
  const saved = await service.skillDetail(id);
  assert.equal(saved.document?.description, 'Edited: "description"');
  assert.equal(saved.document?.body, 'New body.\n\n- Bullet');
  assert.match(saved.document?.text ?? '', /^\uFEFF---\r\nname: editable\r\n# External metadata\r\nmeta:\r\n  description: keep me\r\n/);
  await assert.rejects(service.mutate({ action: 'skill-save', id, revision: first.document!.revision,
    description: 'Stale', instructions: 'Do not write this.' }), /stale/);
  await service.mutate({ action: 'skill-mode', id, mode: 'manual', revision: saved.document!.revision });
  const config = () => service.catalog().then(data => data.skills.find(skill => skill.id === id)!);
  assert.equal((await config()).manualOnly, true);
  assert.equal((await config()).enabled, true);
  const manual = await service.skillDetail(id);
  assert.match(manual.document?.text ?? '', /disable-model-invocation: true/);
  await service.mutate({ action: 'skill-mode', id, mode: 'off', revision: manual.document!.revision });
  assert.equal((await config()).enabled, false);
  assert.equal((await config()).manualOnly, true);
  await service.mutate({ action: 'skill-mode', id, mode: 'auto', revision: manual.document!.revision });
  assert.equal((await config()).enabled, true);
  assert.equal((await config()).manualOnly, false);
  assert.doesNotMatch(await readFile(file, 'utf8'), /Do not write this/);
});

test('skill supporting files are anchored to one package and changed using their revisions', async t => {
  const { root, service } = await fixture(t);
  const create = (name: string) => service.mutate({ action: 'skill-create', name, description: 'Fixture',
    instructions: 'Fixture body.' });
  const id = (await create('one')).skillId!;
  const second = (await create('two')).skillId!;
  const base = join(root, 'agent', 'skills', 'one');
  const outside = join(root, 'agent', 'skills', 'two', 'SKILL.md');
  await writeFile(join(base, '.env'), 'fixture-hidden');
  const oversized = join(base, 'large.bin');
  await writeFile(oversized, Buffer.alloc(128 * 1024 + 1));
  await link(outside, join(base, 'linked.md'));
  const linkedDirectory = join(base, 'linked-directory');
  await symlink(join(root, 'agent', 'skills', 'two'), linkedDirectory, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    await assert.rejects(service.mutate({ action: 'skill-file-save', id, path: 'linked-directory/note.md', text: 'not allowed' }),
      /already-exists|invalid-path/);
    await assert.rejects(service.mutate({ action: 'skill-remove', id }), /invalid-path/);
  } finally { await removeLinkEntry(linkedDirectory); }
  for (const path of ['../escape.md', 'c:/file', 'references/COM1.txt', 'references/SKiLL.md', '.env', 'file.'])
    await assert.rejects(service.mutate({ action: 'skill-file-save', id, path, text: 'not allowed' }), /invalid-path/);
  const path = 'references/check.md';
  await service.mutate({ action: 'skill-file-save', id, path, text: 'line one\nline two\n' });
  await assert.rejects(service.mutate({ action: 'skill-file-save', id, path: 'references/CHECK.md', text: 'collision' }), /already-exists/);
  const first = await service.skillDetail(id);
  assert.deepEqual(first.files.map(item => item.path), ['large.bin', path]);
  const fileId = first.files.find(item => item.path === path)!.id;
  assert.match(fileId, /^[a-f0-9]{64}$/u);
  await assert.rejects(service.skillFile(second, fileId), /not-found/);
  const file = await service.skillFile(id, fileId);
  assert.equal(file.text, 'line one\nline two\n');
  await writeFile(join(base, path), 'External edit', 'utf8');
  await assert.rejects(service.mutate({ action: 'skill-file-remove', id, fileId, revision: file.revision }), /stale/);
  const current = await service.skillFile(id, fileId);
  await service.mutate({ action: 'skill-file-save', id, fileId, revision: current.revision, path: 'moved/check.md', text: '' });
  const next = await service.skillDetail(id);
  const movedId = next.files.find(item => item.path === 'moved/check.md')!.id;
  assert.notEqual(movedId, fileId);
  await assert.rejects(readFile(join(base, path)), { code: 'ENOENT' });
  assert.equal((await service.skillFile(id, movedId)).text, '');
  for (const item of next.files) {
    const { revision, text } = await service.skillFile(id, item.id);
    if (item.path === 'large.bin') assert.equal(text, undefined);
    await service.mutate({ action: 'skill-file-remove', id, fileId: item.id, revision });
  }
  assert.deepEqual((await service.skillDetail(id)).files, []);
  assert.match(await readFile(outside, 'utf8'), /name: two/);
});

test('a dispatched developer refresh expires when the same source is disabled and re-enabled', { timeout: 15000 }, async t => {
  const { folder, root } = await fixture(t);
  const source = await marketplace(folder);
  const registry = join(root, 'desktop-plugins', 'sources.json');
  await mkdir(join(root, 'desktop-plugins'));
  let dispatch!: (current: () => boolean) => void;
  const queued = new Promise<() => boolean>(resolve => { dispatch = resolve; });
  const watcher = new LocalPluginWatch(root, (_, failed, current) => dispatch(failed ? () => false : current));
  const toggle = async (watch: boolean) => {
    await writeFile(registry, JSON.stringify({ sources: [{ name: 'local', local: { path: source, watch } }] }));
    await watcher.reconcile();
  };
  try {
    await toggle(true);
    let current: (() => boolean) | undefined;
    for (let probe = 0; probe < 8 && !current; probe++) {
      await writeFile(join(source, `watch-probe-${probe}.txt`), `edit ${probe}`);
      current = await new Promise<(() => boolean) | undefined>(resolve => {
        const timer = setTimeout(() => resolve(undefined), 1500);
        void queued.then(value => { clearTimeout(timer); resolve(value); });
      });
    }
    assert.ok(current, 'The real watcher did not dispatch after bounded probe writes');
    assert.equal(current(), true);
    await toggle(false);
    assert.equal(current(), false);
    await toggle(true);
    assert.equal(current(), false);
  } finally { await toggle(false); }
});

for (const committed of [true, false]) test(`local source recovery cleans only the verified ${committed ? 'backup' : 'candidate'}`, async t => {
  const { folder, root, service, createService } = await fixture(t);
  const source = await marketplace(folder);
  await service.mutate({ action: 'marketplace-add', source });
  await service.stop();
  const restart = async () => {
    const next = createService();
    try { await next.initialize(); } finally { await next.stop(); }
  };
  const directory = join(root, 'desktop-plugins'), transaction = 'source-a12345';
  const stage = join(directory, transaction), journal = join(directory, 'source-transaction.json');
  const key = 'fixture-market', target = join(root, 'marketplaces', key);
  const { sources: [record] } = JSON.parse(await readFile(join(directory, 'sources.json'), 'utf8'));
  const backup = join(stage, '.previous');
  await mkdir(stage);
  if (!committed) await rename(target, backup);
  const disposable = committed ? backup : target;
  await mkdir(disposable);
  await writeFile(join(disposable, 'snapshot'), 'discard');
  const info = await lstat(disposable);
  const stamp = createHash('sha256').update(JSON.stringify(['local', null, target, info.dev, info.ino, info.birthtimeMs])).digest('hex');
  const entry = { key, transaction, before: committed ? stamp : record.stamp, after: committed ? record.stamp : stamp };
  await writeFile(journal, JSON.stringify(entry));
  const residue = committed ? backup : join(stage, key);
  const foreign = join(directory, 'unrelated');
  await rename(disposable, foreign);
  await mkdir(disposable);
  await assert.rejects(restart(), /storage/);
  await lstat(journal);
  await rename(disposable, join(stage, 'unknown'));
  await rename(foreign, disposable);
  await assert.rejects(restart());
  await lstat(join(stage, 'unknown'));
  await lstat(journal);
  await rename(join(stage, 'unknown'), foreign);
  await restart();
  await assert.rejects(lstat(residue), { code: 'ENOENT' });
  await assert.rejects(lstat(stage), { code: 'ENOENT' });
  await assert.rejects(lstat(journal), { code: 'ENOENT' });
  await writeFile(journal, JSON.stringify(entry));
  await restart();
  await assert.rejects(lstat(journal), { code: 'ENOENT' });
  await lstat(foreign);
  assert.equal(await readFile(join(target, 'example/step.plugin.json'), 'utf8'),
    await readFile(join(source, 'example/step.plugin.json'), 'utf8'));
});

test('local source recovery preserves the installation across interrupted publication and rejects a changed ID', async t => {
  const { folder, root, service } = await fixture(t);
  const source = await marketplace(folder);
  await service.mutate({ action: 'marketplace-add', source });
  await service.mutate({ action: 'plugin-install', name: 'example', marketplace: 'fixture-community' });
  const directory = join(root, 'desktop-plugins');
  const key = 'fixture-market', target = join(root, 'marketplaces', key);
  const { sources: [record] } = JSON.parse(await readFile(join(directory, 'sources.json'), 'utf8'));
  const transaction = 'source-a12345';
  await mkdir(join(directory, transaction));
  await writeFile(join(directory, 'source-transaction.json'), JSON.stringify({
    key, transaction, before: record.stamp, after: 'a'.repeat(64),
  }));
  await rename(target, join(directory, transaction, '.previous'));
  await service.mutate({ action: 'marketplace-update', name: key });
  await assert.rejects(lstat(join(directory, transaction)), { code: 'ENOENT' });
  const catalog = await service.catalog();
  assert.equal(catalog.plugins[0].update?.status, 'current');
  assert.equal(catalog.marketplaces.find(item => item.name === key)?.localType, 'market');
  assert.ok(!JSON.stringify(catalog).includes(JSON.stringify(folder).slice(1, -1)));
  const manifest = join(source, 'example/step.plugin.json');
  const previous = JSON.parse(await readFile(manifest, 'utf8'));
  await writeFile(manifest, JSON.stringify({ ...previous, id: 'other' }));
  await assert.rejects(service.mutate({ action: 'marketplace-update', name: key }), /plugin-conflict/);
  assert.equal((await service.catalog()).plugins[0].update?.status, 'current');
  await writeFile(manifest, JSON.stringify({ ...previous, version: '1.2.0' }));
  await service.mutate({ action: 'plugin-check-updates' });
  assert.equal((await service.catalog()).plugins[0].update?.version, '1.2.0');
  await assert.rejects(service.mutate({ action: 'marketplace-add', source: target }), /invalid-path/);
});

test('remove marketplace leaves installed plugins intact and builtin sources are read-only', async t => {
  const { folder, service } = await fixture(t);
  await service.mutate({ action: 'marketplace-add', source: await marketplace(folder) });
  const catalog = await service.catalog();
  const entry = catalog.available.find(plugin => plugin.name === 'example')!;
  await service.mutate({ action: 'plugin-install', name: entry.name, marketplace: entry.marketplace });
  const source = catalog.marketplaces.find(item => item.kind === 'local')!;
  await service.mutate({ action: 'marketplace-remove', name: source.name });
  assert.equal((await service.catalog()).plugins.length, 1);
  const builtin = catalog.marketplaces.find(item => item.kind === 'builtin')!;
  for (const action of ['marketplace-remove', 'marketplace-update'] as const)
    await assert.rejects(service.mutate({ action, name: builtin.name }), /read-only/);
});

test('a Git marketplace clones and updates through upstream without changing installed plugin files', async t => {
  const { folder, service, root } = await fixture(t);
  const source = await marketplace(folder);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: source, encoding: 'utf8', stdio: 'pipe' });
  git('init', '--quiet');
  git('add', '--', '.');
  const commit = () => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-am', 'Fixture market');
  commit();
  await service.mutate({ action: 'marketplace-add', source: pathToFileURL(source).href });
  const before = await service.catalog();
  const market = before.marketplaces.find(item => item.kind === 'git')!;
  assert.ok(market);
  const entry = before.available.find(item => item.name === 'example')!;
  await service.mutate({ action: 'plugin-install', name: entry.name, marketplace: entry.marketplace });
  const manifest = join(source, '.step-plugin', 'marketplace.json');
  const data = JSON.parse(await readFile(manifest, 'utf8'));
  data.plugins[0].description = 'Updated marketplace description';
  await writeFile(manifest, JSON.stringify(data));
  commit();
  await service.mutate({ action: 'marketplace-update', name: market.name });
  const after = await service.catalog();
  assert.equal(after.available.find(item => item.name === 'example')?.description, 'Updated marketplace description');
  assert.equal(after.plugins[0].version, '1.0.0');
  assert.match(await readFile(join(root, 'plugins', 'example', 'step.plugin.json'), 'utf8'), /fixture-private-value/);
  assert.doesNotMatch(JSON.stringify(after), /fixture-private-value/);
});

test('invalid actions, path traversal, invalid booleans, and credential URLs are rejected', async t => {
  const { service } = await fixture(t);
  for (const input of [
    { action: 'plugin-remove', id: '../../outside' },
    { action: 'plugin-install', name: '..', marketplace: 'fixture' },
    { action: 'skill-create', name: '../outside', description: 'x', instructions: 'x' },
    { action: 'mcp-toggle', name: 'missing', enabled: 'false' },
    { action: 'marketplace-add', source: 'https://user:password@example.invalid/private.git' },
    { action: 'marketplace-add', source: 'https://example.invalid/private.git?token=secret' },
    { action: 'unknown' },
  ]) await assert.rejects(service.mutate(input as CapabilityMutation), /capability:/);
});

test('a marketplace source that is itself a link is rejected before reading', async t => {
  const { folder, service } = await fixture(t);
  const source = await marketplace(folder);
  const outside = await mkdtemp(join(tmpdir(), 'desktop-capabilities-market-'));
  const linked = join(folder, 'linked-market');
  let created = false;
  try {
    await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    created = true;
    await assert.rejects(service.mutate({ action: 'marketplace-add', source: linked }), /capability:invalid-path/);
    const after = await service.catalog();
    assert.equal(after.marketplaces.some(market => market.origin !== null && market.origin.endsWith('linked-market')), false);
  } finally {
    if (created) await removeLinkEntry(linked);
    await rm(outside, { recursive: true, force: true });
  }
});

test('management refuses symbolic links and never deletes a linked external skill', async t => {
  const { folder, root, service } = await fixture(t);
  const outside = join(folder, 'outside');
  const linked = join(root, 'agent', 'skills', 'external');
  let created = false;
  try {
    await mkdir(outside);
    await writeFile(join(outside, 'SKILL.md'), '---\nname: external\ndescription: External fixture\n---\nKeep.');
    await mkdir(join(root, 'agent', 'skills'), { recursive: true });
    await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    created = true;
    await assert.rejects(service.catalog(), /invalid-path/);
    assert.match(await readFile(join(outside, 'SKILL.md'), 'utf8'), /Keep/);
  } finally {
    // A dangling junction stalls the fixture's recursive rm on Windows.
    if (created) await removeLinkEntry(linked);
  }
});
