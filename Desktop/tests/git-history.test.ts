import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, type TestContext } from 'node:test';
import { gitHistory, gitHistoryCommit } from '../electron/git-history.ts';
import { gitTemplateTool, gitTemplateToolEnvironment, sessionGitTemplates } from '../electron/git-template-tool.ts';
import { readGitGuidance } from '../electron/git-guidance.ts';
import { layoutGitHistory } from '../src/git-history.ts';
import { gitTemplateDefaults, normalizeGitPreferences, parseGitTemplates } from '../src/git-preferences.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'dfsc-history-'));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'absent-config') };
  const repo = join(root, 'repository');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { cwd: root, env });
  git('config', 'user.name', 'Fixture History');
  git('config', 'user.email', 'history@example.invalid');
  git('config', 'core.autocrlf', 'false');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function change(path: string, body: string, subject: string) {
    writeFileSync(join(repo, path), body);
    git('add', '--', path); git('commit', '-m', subject);
    return git('rev-parse', 'HEAD');
  }
  return { root, repo, git, change, env };
}

test('history uses the actual parent DAG, current refs, author, and immutable commit diff', async t => {
  const { repo, git, change } = fixture(t);
  const initial = change('说明 with spaces.txt', 'root\n', 'Root');
  git('checkout', '-qb', 'retired');
  const feature = change('feature.txt', 'feature line\n', 'Feature history');
  git('checkout', '-q', 'main');
  const left = change('说明 with spaces.txt', 'main\n', 'Main history');
  git('merge', '-q', '--no-ff', '-m', 'Merge feature', 'retired');
  git('tag', '-a', 'v1', '-m', 'Release');
  git('branch', '-d', 'retired');
  const merge = git('rev-parse', 'HEAD');

  git('checkout', '-qb', 'discarded');
  const squashed = change('second.txt', 'squashed body\n', 'Former topic');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--squash', 'discarded');
  git('commit', '-qm', 'Squash feature');
  git('branch', '-D', 'discarded');
  const squash = git('rev-parse', 'HEAD');

  const page = await gitHistory(repo);
  const bySha = new Map(page.commits.map(commit => [commit.sha, commit]));
  assert.deepEqual(bySha.get(merge)?.parents, [left, feature]);
  assert.deepEqual(bySha.get(squash)?.parents, [merge]);
  assert.equal(bySha.has(squashed), false);
  assert.equal(bySha.get(feature)?.author, 'Fixture History');
  assert.deepEqual(bySha.get(merge)?.refs, [{ name: 'v1', kind: 'tag' }]);
  assert.deepEqual(bySha.get(feature)?.refs, []);
  assert.deepEqual(bySha.get(squash)?.refs, [{ name: 'main', kind: 'branch' }]);
  assert.deepEqual(bySha.get(initial)?.parents, []);
  const graph = layoutGitHistory(page.commits);
  const nodes = new Map(graph.nodes.map(node => [node.sha, node]));
  for (const sha of [initial, left, merge, squash]) assert.equal(nodes.get(sha)?.lane, 0);
  assert.ok(nodes.get(feature)!.lane > 0);
  assert.deepEqual(graph.edges.filter(edge => edge.child.sha === merge).map(edge => [edge.parent?.sha, edge.color]),
    [[left, nodes.get(left)?.color], [feature, nodes.get(feature)?.color]]);
  assert.ok(graph.edges.some(edge => edge.child.sha === feature && edge.parent?.sha === initial && edge.color === nodes.get(feature)?.color));
  assert.ok(graph.edges.every(edge => !edge.parent || edge.parent.column < edge.child.column));
  const diff = await gitHistoryCommit(repo, merge, left, 'feature.txt');
  assert.equal(diff.diff?.added, 1);
  assert.equal(diff.diff?.rows.find(row => row.kind === 'add')?.text, 'feature line');
  const rootDiff = await gitHistoryCommit(repo, initial, undefined, '说明 with spaces.txt');
  assert.equal(rootDiff.diff?.added, 1);
  await assert.rejects(gitHistoryCommit(repo, merge, initial), /Could not read/);
  await assert.rejects(gitHistoryCommit(repo, '--help'), /Invalid/);
});

test('a topic branching from the main tip uses its own lane before any merge', async t => {
  const { repo, git, change } = fixture(t);
  const base = change('a', 'root\n', 'Main tip');
  git('checkout', '-qb', 'topic');
  const head = change('b', 'topic\n', 'Topic tip');
  const page = await gitHistory(repo);
  const { nodes, edges, lanes } = layoutGitHistory(page.commits, 'topic');
  assert.equal(lanes, 2);
  assert.deepEqual(nodes.map(({ sha, lane, column }) => [sha, lane, column]), [[head, 1, 1], [base, 0, 0]]);
  assert.deepEqual(edges.map(({ child, parent }) => [child.sha, parent?.sha]), [[head, base]]);
});

test('sequential branches reuse a lane while overlapping branches do not', async t => {
  const { repo, git, change } = fixture(t);
  const base = change('a', 'root\n', 'Main root');
  git('checkout', '-qb', 'one');
  const one = change('b', 'one\n', 'Topic one');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge one', 'one');
  git('checkout', '-qb', 'two');
  const two = change('c', 'two\n', 'Topic two');
  const sequential = layoutGitHistory((await gitHistory(repo)).commits, 'two');
  assert.equal(sequential.lanes, 3);

  git('checkout', '-q', 'main');
  change('a', 'next\n', 'Main after merge');
  git('branch', '-D', 'two');
  git('checkout', '-qb', 'three');
  const three = change('d', 'three\n', 'Topic three');
  const separated = layoutGitHistory((await gitHistory(repo)).commits, 'three');
  const separatedNodes = new Map(separated.nodes.map(node => [node.sha, node]));
  assert.equal(separated.lanes, 2);
  assert.equal(separatedNodes.get(one)?.lane, separatedNodes.get(three)?.lane);
  assert.notEqual(separatedNodes.get(one)?.color, separatedNodes.get(three)?.color);
  assert.ok(!separatedNodes.has(two));

  git('checkout', '-qb', 'four', base);
  const four = change('e', 'four\n', 'Topic four');
  const overlapping = layoutGitHistory((await gitHistory(repo)).commits, 'four');
  const overlappingNodes = new Map(overlapping.nodes.map(node => [node.sha, node]));
  assert.notEqual(overlappingNodes.get(one)?.lane, overlappingNodes.get(four)?.lane);
});

test('history distinguishes a missing shallow parent from a true root', async t => {
  const { root, repo, env, change } = fixture(t);
  const parent = change('a', 'old\n', 'Older');
  const head = change('a', 'new\n', 'Shallow checkout head');
  const clone = join(root, 'shallow');
  execFileSync('git', ['clone', '-q', '--depth=1', pathToFileURL(repo).href, clone], { cwd: root, env });
  const page = await gitHistory(clone);
  assert.equal(page.shallow, true);
  assert.deepEqual(page.commits.map(item => [item.sha, item.parents]), [[head, [parent]]]);
  assert.deepEqual(await gitHistoryCommit(clone, head), { parent, files: [], truncated: false, boundary: true });
});

test('history pagination covers the exact same snapshot, and empty Git repositories stay empty', async t => {
  const { repo, git } = fixture(t);
  assert.deepEqual(await gitHistory(repo), { commits: [], shallow: false, truncated: false });
  for (let i = 0; i < 43; i++) git('commit', '--allow-empty', '-qm', `Commit ${i}`);
  const page = await gitHistory(repo);
  assert.equal(page.commits.length, 40);
  assert.ok(page.next);
  const older = await gitHistory(repo, page.next);
  assert.equal(older.commits.length, 3);
  assert.equal(older.truncated, false);
  assert.equal(new Set([...page.commits, ...older.commits].map(commit => commit.sha)).size, 43);
  git('branch', 'new-label');
  await assert.rejects(gitHistory(repo, page.next), /Git history changed/);
});

test('Git template scope preserves defaults, explicit input, and missing issue context', () => {
  const settings = normalizeGitPreferences({ defaults: { branchName: 'fix/{{issue}}-{{slug}}', prTitle: '{{title}}' },
    projects: { one: { prTitle: 'One: {{title}}', prBody: 'New change\nFixes #{{issue}}' }, two: { commitMessage: 'Update {{branch}}' } } });
  assert.deepEqual(gitTemplateDefaults(settings, 'one', { issue: '42', slug: 'startup', title: 'Startup' }),
    { branchName: 'fix/42-startup', prTitle: 'One: Startup', prBody: 'New change\nFixes #42' });
  assert.deepEqual(gitTemplateDefaults(settings, 'one', { title: 'Startup' }, { prTitle: 'Explicit' }),
    { prTitle: 'Explicit', prBody: 'New change' });
  assert.deepEqual(gitTemplateDefaults(settings, 'two', { branch: 'main', title: 'Startup' }),
    { commitMessage: 'Update main', prTitle: 'Startup' });
  assert.throws(() => parseGitTemplates({ branchName: 'a\nb' }), /Invalid/);
  assert.throws(() => parseGitTemplates({ prTitle: '{{unknown}}' }), /Unknown/);
});

test('repo guidance takes the standard GitHub PR template from the selected worktree', async t => {
  const { repo, root } = fixture(t);
  mkdirSync(join(repo, '.github'));
  mkdirSync(join(root, 'unrelated'));
  writeFileSync(join(repo, 'AGENTS.md'), '# This repository');
  writeFileSync(join(repo, '.github', 'pull_request_template.md'), '## Verification\n');
  writeFileSync(join(repo, 'PULL_REQUEST_TEMPLATE.md'), 'Secondary template');
  writeFileSync(join(root, 'unrelated', 'PULL_REQUEST_TEMPLATE.md'), 'Other repository');
  assert.deepEqual(await readGitGuidance(repo), {
    documents: ['AGENTS.md'], pullTemplate: { path: '.github/pull_request_template.md', body: '## Verification\n' },
  });
  assert.deepEqual(await readGitGuidance(join(root, 'unrelated')), { documents: [] });
});

test('agent templates follow the registered owner, not the selected source or worktree', async () => {
  const settings = { workspaceNames: { repo: 'Desktop' },
    git: normalizeGitPreferences({ projects: { repo: { prTitle: 'Review {{project}}' }, linked: { prTitle: 'Wrong project' } } }) };
  for (const cwd of ['primary', 'isolated', 'linked']) {
    const tool = gitTemplateTool(sessionGitTemplates(settings, cwd, 'repo'));
    const result = await tool?.execute('fixture', {});
    assert.deepEqual(JSON.parse(result!.content[0].text), { prTitle: 'Review Desktop' });
  }
  assert.equal(gitTemplateTool(sessionGitTemplates(settings, 'linked', null)), undefined);
});

test('agent Git templates are read-only and use the same rendering as the workbench', async () => {
  const tool = gitTemplateTool(gitTemplateToolEnvironment({
    project: 'Desktop',
    templates: { branchName: 'work/{{slug}}', commitMessage: 'Update {{project}}', prBody: 'Fixes #{{issue}}' },
  }));
  assert.equal(tool?.name, 'desktop_git_templates');
  const output = await tool?.execute('fixture', { slug: 'sample' });
  assert.deepEqual(JSON.parse(output!.content[0].text), { branchName: 'work/sample', commitMessage: 'Update Desktop' });
  assert.equal(gitTemplateTool(gitTemplateToolEnvironment({ project: 'Desktop', templates: {} })), undefined);
});
