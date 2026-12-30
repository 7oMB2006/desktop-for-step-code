import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [source, mode, ...extra] = process.argv.slice(2);
const writeSources = mode === '--check' && extra[0] === '--write-sources';
const windowsRelease = extra[0] === '--windows-release';
const prefix = { '--foundation-only': 1, '--through-hooks': 2, '--through-startup': 3, '--through-resident': 4,
  '--through-delegation': 5, '--through-tasks': 6, '--through-interactions': 7, '--through-storage': 8, '--through-usage': 9,
  '--through-models': 10, '--through-web': 11 };
if (!source || !['--check', '--apply', '--verify'].includes(mode) ||
    (extra.length && (extra.length !== 1 || !writeSources && !windowsRelease && !Object.hasOwn(prefix, extra[0])))) {
  throw new Error(`Usage: node replay.mjs <isolated checkout root> --check|--apply|--verify [${Object.keys(prefix).join('|')}|--windows-release]`);
}
const manifest = JSON.parse(readFileSync(new URL('manifest.json', import.meta.url), 'utf8'));
const layers = [manifest, manifest.sessionHooks, manifest.asyncStartup, manifest.resident, manifest.delegation,
  manifest.tasks, manifest.interactions, manifest.storage, manifest.usage, manifest.models, manifest.web,
  manifest.pluginBridge].slice(0, prefix[extra[0]]);
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const cwd = realpathSync(source);
const env = { ...process.env };
for (const name of Object.keys(env)) if (/^GIT_/i.test(name)) delete env[name];
const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true }).trim();
if (realpathSync(git('rev-parse', '--show-toplevel')) !== cwd ||
    git('rev-parse', 'HEAD') !== manifest.upstreamCommit || git('rev-parse', 'HEAD^{tree}') !== manifest.upstreamTree) {
  throw new Error(`Expected a checkout of ${manifest.upstreamCommit} at the supplied root.`);
}
if (sha256(join(cwd, 'pnpm-lock.yaml')) !== manifest.lockfileSha256) {
  throw new Error('Unexpected lockfile bytes. Check LF settings.');
}
if (git('diff', '--cached', '--name-only', 'HEAD') || (mode !== '--verify' &&
    (git('ls-files', '--others', '--exclude-standard') || git('diff', '--name-only', 'HEAD')))) {
  throw new Error('Use a clean checkout, or --verify with only unstaged candidate changes.');
}
if (mode !== '--verify' && git('branch', '--show-current')) throw new Error('Use an isolated detached HEAD.');

// Construct the exact result before modifying any files. Leave the checkout's real index alone.
const temp = mkdtempSync(join(tmpdir(), 'dfsc-index-'));
try {
  env.GIT_INDEX_FILE = join(temp, 'index');
  git('read-tree', 'HEAD');
  const trees = [manifest.upstreamCommit];
  for (const layer of layers) {
    const patch = fileURLToPath(new URL(layer.patchFile, import.meta.url));
    if (sha256(patch) !== layer.patchSha256) throw new Error(`Unexpected bytes: ${layer.patchFile}`);
    git('apply', '--cached', '--whitespace=error', patch);
    if (git('write-tree') !== layer.patchedTree) throw new Error(`Unexpected tree: ${layer.patchFile}`);
    trees.push(layer.patchedTree);
  }
  if (layers.at(-1) === manifest.pluginBridge) {
    // Record added/deleted files by absence on the corresponding side of the diff.
    const sources = {}, patchedSources = {};
    const changes = git('diff-tree', '-r', '--no-commit-id', '--raw', '--no-abbrev', '--no-renames', '-z',
      manifest.upstreamTree, manifest.pluginBridge.patchedTree).split('\0');
    for (let i = 0; i < changes.length - 1; i += 2) {
      const [, , before, after, status] = changes[i].split(' ');
      const path = changes[i + 1];
      if (status !== 'A') sources[path] = before;
      if (status !== 'D') patchedSources[path] = after;
    }
    const output = new URL('sources.json', import.meta.url);
    const expected = JSON.stringify({ sources, patchedSources }, null, 2) + '\n';
    if (writeSources) writeFileSync(output, expected);
    else if (readFileSync(output, 'utf8').replaceAll('\r\n', '\n') !== expected)
      throw new Error('Source inventory does not match the replayed trees');
  }
  if (windowsRelease) {
    const release = JSON.parse(readFileSync(new URL('../v030/manifest.json', import.meta.url), 'utf8'));
    if (release.commit !== manifest.upstreamCommit || release.baseTree !== manifest.pluginBridge.patchedTree)
      throw new Error('Unexpected Windows release overlay inputs');
    for (const [overlay, tree] of [[release.personalPolicy, release.personalPolicy.tree],
      [release.projectMemory, release.projectMemory.tree], [release.sessionImages, release.sessionImages.tree],
      [release.promptUndo, release.promptUndo.tree], [release.childCwd, release.tree]]) {
      const patch = fileURLToPath(new URL(`../v030/${overlay.patchFile}`, import.meta.url));
      if (sha256(patch) !== overlay.patchSha256) throw new Error(`Unexpected bytes: ${overlay.patchFile}`);
      git('apply', '--cached', '--whitespace=error', patch);
      if (git('write-tree') !== tree) throw new Error(`Unexpected Windows release tree: ${overlay.patchFile}`);
      const changes = git('diff-tree', '-r', '--no-commit-id', '--raw', '--no-abbrev', '--no-renames', '-z',
        trees.at(-1), tree).split('\0');
      const overlaySources = {};
      for (let i = 0; i < changes.length - 1; i += 2) {
        const [, , , hash, status] = changes[i].split(' ');
        if (status === 'D') throw new Error('Unexpected source deletion in the Windows release overlay');
        overlaySources[changes[i + 1]] = hash;
      }
      if (JSON.stringify(overlaySources) !== JSON.stringify(overlay.patchedSources))
        throw new Error('Windows release source inventory does not match the replayed tree');
      trees.push(tree);
    }
  }
  if (mode !== '--verify') {
    const opts = { cwd, env, windowsHide: true, maxBuffer: 32 * 1024 * 1024 };
    const input = execFileSync('git', ['diff', '--cached', '--no-ext-diff', '--no-textconv',
      '--binary', '--full-index', '--no-renames', 'HEAD'], opts);
    execFileSync('git', ['apply', '--check', '-'], { ...opts, input });
    if (mode === '--apply') execFileSync('git', ['apply', '-'], { ...opts, input });
  }
  if (mode !== '--check') {
    if (git('ls-files', '--others', '--exclude-standard')) throw new Error('Unexpected untracked files.');
    git('diff', '--quiet', '--no-ext-diff');
  }
  console.log(`${mode}: ${trees.join(' -> ')}`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
