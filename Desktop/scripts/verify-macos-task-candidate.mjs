// Run only on an isolated, replayed macOS checkout with dependencies installed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = dirname(dirname(fileURLToPath(import.meta.url)));
const [source, ...extra] = process.argv.slice(2);
assert.ok(process.platform === 'darwin', 'Run natively on the authorized macOS machine');
assert.ok(source && isAbsolute(source) && !extra.length, 'Usage: node scripts/verify-macos-task-candidate.mjs <absolute isolated checkout>');
const checkout = realpathSync(source);
const base = JSON.parse(readFileSync(join(desktop, '../patches/public-e1f1f19/manifest.json'), 'utf8'));
const tasks = JSON.parse(readFileSync(join(desktop, '../patches/public-e1f1f19/desktop-tasks.json'), 'utf8'));
const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
assert.equal(realpathSync(git('rev-parse', '--show-toplevel')), checkout);
assert.equal(git('rev-parse', 'HEAD'), base.upstreamCommit);
assert.equal(git('write-tree'), tasks.patchedTree);
assert.equal(git('diff', '--name-only'), '');
assert.equal(git('ls-files', '--others', '--exclude-standard'), '');
execFileSync('npm', ['run', 'build'], { cwd: join(checkout, 'packages/coding-agent'), stdio: 'inherit' });
assert.equal(git('write-tree'), tasks.patchedTree);
assert.equal(git('diff', '--name-only'), '');
const entry = join(checkout, 'packages/coding-agent/dist/bundle/step.js');
execFileSync(process.execPath, ['--import', 'tsx', '--test', 'tests/background-task-macos-rpc.test.ts'], {
  cwd: desktop, stdio: 'inherit', env: { ...process.env, DFSC_TEST_MACOS_TASK_ENTRY: entry },
});
