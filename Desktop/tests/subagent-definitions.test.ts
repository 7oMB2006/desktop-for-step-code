import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { conflictingSubagentNames } from '../src/subagent-definitions';
import { importRole, exportRole } from '../src/personal-role';

const { createSubagentDefinitions } = await import(new URL('../electron/subagent-definitions.mjs', import.meta.url).href);
const readTools = ['read_file', 'find_files', 'search_files', 'list_directory'];
const profiles = {
  read: readTools,
  command: [...readTools, 'run_command'],
  edit: [...readTools, 'write_file', 'edit_file', 'run_command'],
};

// The injected parser handles the JSON scalars emitted by the role writer.
function parseFrontmatter(content: string) {
  const end = content.indexOf('\n---\n', 4);
  assert.ok(content.startsWith('---\n') && end > 0);
  const frontmatter = Object.fromEntries(content.slice(4, end).split('\n').map(line => {
    const separator = line.indexOf(': ');
    return [line.slice(0, separator), JSON.parse(line.slice(separator + 2))];
  }));
  return { frontmatter, body: content.slice(end + 5).trim() };
}

async function fixture(t: test.TestContext, additionalAgents: Record<string, unknown>[] = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'desktop-role-store-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'subagent-roles');
  const upstream = {
    desktopSubagentProfiles: profiles,
    desktopSubagentSlug: /^[a-z0-9][a-z0-9-]{0,47}$/u,
    desktopSubagentModel: (value: unknown) => typeof value === 'string' && /^[^\s/]+\/[^\s]+$/u.test(value),
    parseFrontmatter,
    discoverStepAgents: async () => {
      const names = await readdir(directory).catch(() => [] as string[]);
      const agents = await Promise.all(names.filter(name => name.endsWith('.md')).map(async name => ({
        name: parseFrontmatter(await readFile(join(directory, name), 'utf8')).frontmatter.name,
        source: 'personal',
      })));
      return { agents: [...agents, ...additionalAgents] };
    },
  };
  return { root, directory, store: createSubagentDefinitions(upstream, root, join(root, 'agent')) };
}

const draft = {
  slug: 'reviewer', displayName: '代码审查员', description: 'Inspect changes', prompt: 'Check correctness.',
  model: null, profile: 'read', revision: null,
};

test('staged runtime exports allow the Desktop store to save and remove a personal role', async t => {
  const bundle = resolve(process.env.DESKTOP_SUBAGENT_TEST_RUNTIME ?? 'runtime', 'step/dist/bundle/index.js');
  const upstream = await import(pathToFileURL(bundle).href);
  const { root } = await fixture(t);
  const store = createSubagentDefinitions(upstream, root, join(root, 'agent'));
  const input = { ...draft, model: 'openai/gpt-5' };
  const saved = await store.save(input, [input.model]);
  assert.equal(saved.id, 'custom:reviewer');
  assert.equal(saved.model, input.model);
  assert.ok(saved.tools.includes('read_file'));
  await store.remove({ slug: input.slug, revision: saved.revision });
  assert.deepEqual(await readdir(join(root, 'subagent-roles')), []);
});

test('personal selections preserve zero tools and validate live server, project and effort', async t => {
  const { store, root } = await fixture(t);
  const policy = { enabled: false, inject: false, servers: {}, project: root };
  const input = { ...draft, profile: 'selected', tools: [], policy };
  const context = { project: root, levels: ['low'], roleTools: [{ name: 'demo__ping', server: 'demo' }] };
  const role = await store.save(input, [], context);
  assert.deepEqual((await store.list())[0].tools, []);
  assert.equal(role.policy.enabled, false);
  const update = { ...role, model: 'provider/model', tools: ['demo__ping'], policy: { ...policy, servers: { demo__ping: 'demo' }, effort: 'low' } };
  const models = [update.model];
  await assert.rejects(store.save(update, models, { ...context, roleTools: [] }), /tools-unavailable/);
  await assert.rejects(store.save(update, models, { ...context, levels: [] }), /model-unavailable/);
  await assert.rejects(store.save({ ...update, policy: { ...update.policy, project: join(root, 'other') } }, models, context), /tools-unavailable/);
  await assert.rejects(store.save({ ...update, tools: ['bash'] }, models, context), /invalid/);
  const saved = await store.save(update, models, context);
  const text = exportRole(saved);
  assert.ok(!text.includes('dfsc-policy') && !text.includes('project:'));
  const preview = importRole(text);
  assert.deepEqual(preview.requested, update.tools);
  assert.deepEqual(preview.tools, []);
  assert.equal(preview.policy.enabled, false);
  assert.deepEqual(preview.policy.servers, {});
  assert.equal(preview.prompt, draft.prompt);
});

test('Markdown imports ignore executable configuration and do not inherit permissions', () => {
  const role = importRole('---\nname: demo\ndescription: Example\ntools: read_file, run_command\nenv: { TOKEN: secret }\n---\nInspect');
  assert.deepEqual(role.requested, ['read_file', 'run_command']);
  assert.ok(!JSON.stringify(role).includes('secret'));
  assert.throws(() => importRole('---\nname: demo\nname: other\ndescription: Example\n---\nInspect'));
});

test('personal display names persist across rename and older clients without changing the ID', async t => {
  const { store, directory } = await fixture(t);
  const created = await store.save(draft);
  assert.equal(created.id, 'custom:reviewer');
  assert.equal(created.displayName, '代码审查员');
  assert.equal((await store.list())[0].displayName, '代码审查员');
  assert.equal(parseFrontmatter(await readFile(join(directory, 'dfsc-personal-reviewer.md'), 'utf8'))
    .frontmatter['display-name'], '代码审查员');

  const renamed = await store.save({ ...created, displayName: '  审查专家  ' });
  assert.equal(renamed.id, created.id);
  assert.equal(renamed.displayName, '审查专家');
  assert.notEqual(renamed.revision, created.revision);
  await assert.rejects(store.save({ ...created, displayName: 'stale' }), /subagent:conflict/);

  const { displayName: _omitted, ...oldClient } = renamed;
  const saved = await store.save({ ...oldClient, description: 'Updated by an older client' });
  assert.equal(saved.displayName, '审查专家');
  assert.equal(saved.id, created.id);
});

test('old role files fall back to their slug and unsafe display names are rejected', async t => {
  const { store, directory } = await fixture(t);
  await mkdir(directory);
  const fields = {
    name: 'custom:legacy', description: 'Legacy role', tools: readTools,
    'dfsc-managed': true, 'dfsc-tool-profile': 'read',
  };
  await writeFile(join(directory, 'dfsc-personal-legacy.md'),
    `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n')}\n---\nLegacy prompt\n`);
  const legacy = (await store.list())[0];
  assert.equal(legacy.id, 'custom:legacy');
  assert.equal(legacy.displayName, 'legacy');
  const normalized = await store.save({ ...legacy, displayName: 'Cafe\u0301' });
  assert.equal(normalized.displayName, 'Café');
  const original = await readFile(join(directory, 'dfsc-personal-legacy.md'));
  await assert.rejects(store.save({ ...normalized, displayName: '1'.repeat(79) + '\u0344' }), /subagent:invalid/);
  assert.deepEqual(await readFile(join(directory, 'dfsc-personal-legacy.md')), original);
  for (const displayName of ['', '   ', 'x'.repeat(81), '1'.repeat(79) + '\u0344',
    'a\nb', 'a\u202eb', '\uD83D', 'a\uDC00']) {
    await assert.rejects(store.save({ ...draft, slug: 'invalid', displayName }), /subagent:invalid/);
  }
  assert.equal((await readdir(directory)).length, 1);
});

test('personal roles accept available models without effort and preserve an unchanged unavailable choice', async t => {
  const { store, directory } = await fixture(t);
  const models = ['step/fixture', 'custom/fixture'];
  await assert.rejects(store.save({ ...draft, model: 'missing/fixture' }, models), /subagent:model-unavailable/);
  const created = await store.save({ ...draft, model: 'step/fixture' }, models);
  const frontmatter = parseFrontmatter(await readFile(join(directory, 'dfsc-personal-reviewer.md'), 'utf8')).frontmatter;
  assert.equal(frontmatter.model, 'step/fixture');
  assert.equal(Object.hasOwn(frontmatter, 'effort'), false);
  await assert.rejects(store.save({ ...created, model: 'custom/fixture' }, []), /subagent:model-unavailable/);
  const kept = await store.save({ ...created, description: 'Still inspect changes' }, []);
  assert.equal((await store.list())[0].model, kept.model);
  assert.equal((await store.save({ ...kept, model: null }, [])).model, null);
});

test('installed plugin roles appear as read-only definitions with stable IDs and bounded display names', async t => {
  const source = {
    name: 'plugin:agent-team:review', source: 'plugin', pluginId: 'agent-team', displayName: '代码审查员',
    description: 'Review changes', systemPrompt: 'Inspect the diff.', tools: ['read_file', 'search_files'],
    model: 'fixture/reviewer', path: 'private-path', environment: { token: 'private-value' },
  };
  const { store } = await fixture(t, [
    source,
    { ...source, name: 'plugin:agent-team:planner', displayName: 'Cafe\u0301', tools: undefined, model: undefined },
    { ...source, name: 'plugin:agent-team:no-display', displayName: undefined },
    { ...source, name: 'plugin:wrong:review' },
    { ...source, name: 'plugin:agent-team:../review' },
    { ...source, name: 'plugin:agent-team:invalid-name', displayName: 'a\nb' },
    { ...source, name: 'plugin:agent-team:invalid-tools', tools: ['read_file', 1] },
  ]);
  const roles = await store.list();
  assert.deepEqual(roles, [
    { id: source.name, source: 'plugin', pluginId: 'agent-team', displayName: '代码审查员', displayNameSource: 'author',
      description: source.description, prompt: source.systemPrompt, tools: source.tools, model: source.model },
    { id: 'plugin:agent-team:planner', source: 'plugin', pluginId: 'agent-team', displayName: 'Café', displayNameSource: 'author',
      description: source.description, prompt: source.systemPrompt, tools: null, model: null },
    { id: 'plugin:agent-team:no-display', source: 'plugin', pluginId: 'agent-team',
      description: source.description, prompt: source.systemPrompt, tools: source.tools, model: source.model },
  ]);
  assert.doesNotMatch(JSON.stringify(roles), /private-path|private-value|environment/u);
});

test('plugin names and aliases independently prefer author declarations over compatibility values', async t => {
  const source = {
    source: 'plugin', pluginId: 'agent-team', description: 'Review', systemPrompt: 'Inspect.',
    tools: ['read_file'], model: null,
  };
  const compatibilityNames = { displayName: ' 兼容名称 ', aliases: [' 兼容别名 ', 'Cafe\u0301', 'Café'] };
  const { store } = await fixture(t, [
    { ...source, name: 'plugin:agent-team:fallback', compatibilityNames },
    { ...source, name: 'plugin:agent-team:author-name', displayName: ' 作者名称 ', compatibilityNames },
    { ...source, name: 'plugin:agent-team:author-aliases', aliases: [], compatibilityNames },
    { ...source, name: 'plugin:agent-team:author-both', displayName: '作者名称', aliases: [' 审查员 ', '审查员'],
      compatibilityNames: { displayName: 'ignored', aliases: ['invalid\nbut unused'] } },
    { ...source, name: 'plugin:agent-team:no-names' },
  ]);
  const roles = await store.list();
  const byId = Object.fromEntries(roles.map((role: { id: string }) => [role.id, role]));
  assert.deepEqual(byId['plugin:agent-team:fallback'], {
    id: 'plugin:agent-team:fallback', source: 'plugin', pluginId: 'agent-team',
    displayName: '兼容名称', displayNameSource: 'compatibility',
    aliases: ['兼容别名', 'Café'], aliasesSource: 'compatibility',
    description: source.description, prompt: source.systemPrompt, tools: source.tools, model: null,
  });
  assert.equal(byId['plugin:agent-team:author-name'].displayName, '作者名称');
  assert.equal(byId['plugin:agent-team:author-name'].displayNameSource, 'author');
  assert.equal(byId['plugin:agent-team:author-name'].aliasesSource, 'compatibility');
  assert.equal(byId['plugin:agent-team:author-aliases'].displayNameSource, 'compatibility');
  assert.deepEqual(byId['plugin:agent-team:author-aliases'].aliases, []);
  assert.equal(byId['plugin:agent-team:author-aliases'].aliasesSource, 'author');
  assert.deepEqual(byId['plugin:agent-team:author-both'].aliases, ['审查员']);
  assert.equal(byId['plugin:agent-team:author-both'].aliasesSource, 'author');
  assert.equal(byId['plugin:agent-team:no-names'].displayNameSource, undefined);
  assert.equal(byId['plugin:agent-team:no-names'].aliasesSource, undefined);
  assert.doesNotMatch(JSON.stringify(roles), /compatibilityNames|invalid\\nbut unused/u);
});

test('plugin catalog rejects invalid effective names and aliases', async t => {
  const source = {
    source: 'plugin', pluginId: 'agent-team', description: 'Review', systemPrompt: 'Inspect.',
    tools: ['read_file'], model: null,
  };
  const cases = [
    { displayName: '' },
    { displayName: null },
    { displayName: 'x'.repeat(81) },
    { displayName: '1'.repeat(79) + '\u0344' },
    { displayName: 'a\u202eb' },
    { compatibilityNames: { displayName: '\uD83D' } },
    { aliases: null },
    { aliases: [''] },
    { aliases: ['a\nb'] },
    { aliases: ['x'.repeat(81)] },
    { aliases: ['1'.repeat(79) + '\u0344'] },
    { aliases: ['\uDC00'] },
    { aliases: Array.from({ length: 13 }, (_, i) => `alias-${i}`) },
    { compatibilityNames: { aliases: ['a\u2066b'] } },
    { compatibilityNames: [] },
  ];
  const { store } = await fixture(t, cases.map((value, index) => ({
    ...source, name: `plugin:agent-team:invalid-${index}`, ...value,
  })));
  assert.deepEqual(await store.list(), []);
});

test('conflict warnings include plugin aliases with case-insensitive NFC matching', () => {
  assert.deepEqual(conflictingSubagentNames(['  CAFE\u0301  ', '审查专家', '审查专家', 'other'],
    ['Café', '审查专家']), ['  CAFE\u0301  ', '审查专家']);
  assert.deepEqual(conflictingSubagentNames(['  ', 'different'], ['']), []);
});
