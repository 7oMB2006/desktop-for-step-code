import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const [source, ...extra] = process.argv.slice(2);
assert.ok(source && isAbsolute(source) && !extra.length, 'Expected a new absolute checkout path');
const directory = new URL('../patches/public-e1f1f19/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8'));
assert.equal(manifest.purpose, 'evaluation-only');
assert.equal(manifest.upstreamRepository, 'https://github.com/stepfun-ai/Step-Code.git');
assert.match(manifest.upstreamCommit, /^[a-f0-9]{40}$/);
mkdirSync(source);
const run = (file, args) => execFileSync(file, args, {
  cwd: source, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
});
run('git', ['init']);
run('git', ['config', 'core.autocrlf', 'false']);
run('git', ['fetch', '--depth=1', '--no-tags', manifest.upstreamRepository, manifest.upstreamCommit]);
run('git', ['checkout', '--detach', 'FETCH_HEAD']);
run(process.execPath, [fileURLToPath(new URL('replay.mjs', directory)), source, '--apply']);
run('git', ['diff', '--cached', '--check']);
