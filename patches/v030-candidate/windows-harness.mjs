// Additional built-code diagnostics, separate from the unmodified upstream Vitest results.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtemp } from '../../Desktop/scripts/test-profile.mjs';

assert.equal(process.platform, 'win32');
const load = name => import(pathToFileURL(resolve('dist/harness', `${name}.js`)));
const { NodeExecutionEnv } = await load('env/nodejs');
const { nodeModeEnvironment } = await load('env/child-environment');
const { getOrThrow } = await load('types');
const { createBashTool } = await load('tools/bash');
const { createEditTool } = await load('tools/edit');
const { loadSkills } = await load('skills');
const { loadPromptTemplates } = await load('prompt-templates');
const root = await mkdtemp(join(tmpdir(), 'windows harness-'));
const preload = join(root, 'preload.cjs');
await writeFile(preload, 'globalThis.preloadMarker = "loaded";\n');
const option = `--require=${JSON.stringify(preload.replaceAll('\\', '/'))}`;
const child = nodeModeEnvironment({ ...process.env, NODE_OPTIONS: `${option} --inspect=9229` });
assert.equal(child.NODE_OPTIONS, option);
assert.equal(execFileSync(process.execPath, ['-e', 'process.stdout.write(globalThis.preloadMarker)'],
  { env: child, encoding: 'utf8', windowsHide: true }), 'loaded');

// Git Bash may spell the same cwd as /tmp/... or /d/... . Check relative reads in two distinct directories.
const workspace = join(root, 'workspace');
await mkdir(workspace);
await writeFile(join(root, 'marker'), 'root');
await writeFile(join(workspace, 'marker'), 'workspace');
const env = new NodeExecutionEnv({ cwd: root, shellEnv: { INHERITED_MARKER: 'inherited' } });
const result = getOrThrow(await env.exec(`printf '%s:%s' "$(<marker)" "$OVERRIDE"`, { env: { OVERRIDE: 'ok' } }));
assert.deepEqual(result, { stdout: 'root:ok', stderr: '', exitCode: 0 });
const context = { env, workspace };
const { signal } = new AbortController();
const bash = createBashTool({
  commandPrefix: 'prefix=ready',
  prepare: async (execution, turn, received) => {
    assert.equal(turn, context);
    assert.equal(received, signal);
    execution.cwd = turn.workspace;
    execution.env = { EXPLICIT_MARKER: 'explicit' };
    execution.inheritEnv = false;
    execution.command += `\nprintf '%s:%s:%s:%s' "$prefix" "\${INHERITED_MARKER-}" "$EXPLICIT_MARKER" "$(<marker)"`;
  },
});
const output = await bash.execute('prepare', { command: ':' }, signal, undefined, context);
assert.deepEqual(output.content.map(part => part.text), ['ready::explicit:workspace']);

await mkdir(join(workspace, 'example'));
await writeFile(join(workspace, 'example/SKILL.md'), '---\nname: example\ndescription: Test\n---\nTest skill');
await symlink(workspace, join(root, 'alias'), 'junction');
assert.equal(getOrThrow(await env.fileInfo('alias')).kind, 'symlink');
assert.equal(getOrThrow(await env.listDir('.')).find(entry => entry.name === 'alias')?.kind, 'symlink');
assert.equal(getOrThrow(await env.canonicalPath('alias')), await realpath(workspace));
const { skills } = await loadSkills(env, 'alias');
assert.deepEqual(skills.map(skill => skill.filePath), [join(root, 'alias/example/SKILL.md')]);

const edit = createEditTool();
const change = (path, oldText) => edit.execute(oldText, { path, edits: [{ oldText, newText: oldText.toUpperCase() }] },
  undefined, undefined, context);
await writeFile(join(workspace, 'target.txt'), 'one\ntwo\n');
await Promise.all([change('workspace/target.txt', 'one'), change('alias/target.txt', 'two')]);
assert.equal(getOrThrow(await env.readTextFile('workspace/target.txt')), 'ONE\nTWO\n');

// Directory junctions cannot attest the semantics of a symlink at the file itself.
const target = join(root, 'target.md');
await writeFile(target, '---\ndescription: Target\n---\nbody');
let fileSymlink = 'passed';
try {
  await symlink(target, join(root, 'link.md'), 'file');
} catch (error) {
  if (error.code !== 'EPERM' || error.syscall !== 'symlink') throw error;
  fileSymlink = 'blocked: EPERM';
}
if (fileSymlink === 'passed') {
  assert.equal(getOrThrow(await env.fileInfo('link.md')).kind, 'symlink');
  assert.equal(getOrThrow(await env.listDir('.')).find(entry => entry.name === 'link.md')?.kind, 'symlink');
  assert.equal(getOrThrow(await env.canonicalPath('link.md')), await realpath(target));
  const { promptTemplates } = await loadPromptTemplates(env, ['target.md', 'link.md']);
  assert.deepEqual(promptTemplates, ['target', 'link'].map(name => ({ name, description: 'Target', content: 'body' })));
  await change('link.md', 'body');
  assert.equal(getOrThrow(await env.readTextFile('target.md')), '---\ndescription: Target\n---\nBODY');
  await writeFile(target, 'one\ntwo\n');
  await Promise.all([change('target.md', 'one'), change('link.md', 'two')]);
  assert.equal(getOrThrow(await env.readTextFile('target.md')), 'ONE\nTWO\n');
}
console.log(JSON.stringify({ quotedPreload: true, cwd: true, preparedCwd: true, junction: true, fileSymlink }));
