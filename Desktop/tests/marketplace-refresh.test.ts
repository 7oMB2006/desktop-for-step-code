import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, type ExecFileException } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { capabilityFailureCode, capabilityFailureDetails, marketplaceFailureCode } from '../electron/capability-failure.mjs';
import { marketplaceGit, refreshGitMarketplace as publish, type MarketplaceExecutor } from '../electron/marketplace-refresh.mjs';

const refreshGitMarketplace = async (path: string, signal?: AbortSignal, execute?: MarketplaceExecutor, timeout?: number) => {
  await marketplaceGit(path, ['fetch', '--quiet'], signal, execute, timeout);
};

const privateText = 'https://user:private-password@example.invalid/?token=private-token C:\\private\\cache';
const gitError = (code: number | string = 128) => Object.assign(new Error(privateText), { code }) as ExecFileException;

const failureCases: [string, string, number | string][] = [
  ['network', 'fatal: unable to access URL: Failed to connect to server', 128],
  ['dns', 'fatal: Could not resolve host: example.invalid', 128],
  ['proxy', 'fatal: Could not resolve proxy: private-proxy', 128],
  ['tls', 'fatal: SSL certificate problem: unable to get local issuer certificate', 128],
  ['auth', 'fatal: Authentication failed for URL', 128],
  ['auth', "fatal: could not read Username for URL: terminal prompts disabled", 128],
  ['source-unavailable', "fatal: repository 'URL' not found", 128],
  ['git-missing', '', 'ENOENT'],
  ['permission', '', 'EACCES'],
  ['permission', "error: cannot open '.git/FETCH_HEAD': Permission denied", 1],
  ['locked', "fatal: Unable to create '/private/cache/.git/index.lock': File exists.", 128],
  ['locked', "error: cannot lock ref 'refs/remotes/origin/main'", 1],
  ['conflict', 'fatal: Not possible to fast-forward, aborting.', 128],
  ['conflict', 'error: Your local changes would be overwritten by merge', 1],
  ['timeout', 'fatal: Operation timed out', 128],
  ['output-limit', '', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'],
];

for (const [index, [reason, stderr, exitCode]] of failureCases.entries()) {
  test(`Git failure ${index + 1} retains only ${reason} and structured metadata`, async () => {
    let calls = 0;
    const execute: MarketplaceExecutor = (command, args, options, callback) => {
      calls++;
      assert.equal(command, 'git');
      assert.deepEqual(args, ['-C', 'fixture path', '-c', 'core.hooksPath=/dev/null', 'fetch', '--quiet']);
      assert.equal(options.timeout, 120000);
      assert.equal(options.windowsHide, true);
      callback(gitError(exitCode), privateText, `${stderr}\n${privateText}`);
    };
    await assert.rejects(refreshGitMarketplace('fixture path', undefined, execute), error => {
      assert.equal(capabilityFailureCode(error), `marketplace-${reason}`);
      const details = capabilityFailureDetails(error)!;
      assert.equal(details.operation, 'marketplace-refresh');
      assert.equal(details.gitExitCode, typeof exitCode === 'number' ? exitCode : null);
      assert.equal(details.gitSystemCode, typeof exitCode === 'string' ? exitCode : null);
      assert.ok(typeof details.elapsedMs === 'number' && details.elapsedMs >= 0);
      assert.doesNotMatch(JSON.stringify(error) + String(error), /private|example\.invalid|token=/);
      return true;
    });
    assert.equal(calls, 1, 'failure must not trigger an automatic retry');
  });
}

test('unknown Git output remains generic and does not infer an exit code from text', async () => {
  const execute: MarketplaceExecutor = (_command, _args, _options, callback) =>
    callback(gitError('PRIVATE_VALUE'), privateText, `unrecognized error 128 ${privateText}`);
  await assert.rejects(refreshGitMarketplace('fixture', undefined, execute), error => {
    assert.equal(capabilityFailureCode(error), 'marketplace-failed');
    assert.equal(capabilityFailureDetails(error)?.gitExitCode, null);
    assert.equal(capabilityFailureDetails(error)?.gitSystemCode, null);
    assert.doesNotMatch(JSON.stringify(error) + String(error), /PRIVATE_VALUE|private/);
    return true;
  });
});

test('successful Git output does not enter diagnostics', async () => {
  const execute: MarketplaceExecutor = (_command, _args, _options, callback) =>
    callback(null, privateText, privateText);
  assert.equal(await refreshGitMarketplace('fixture', undefined, execute), undefined);
});

test('diagnostic metadata rejects paths, arbitrary strings and out-of-range numbers', () => {
  assert.deepEqual(capabilityFailureDetails({ details: {
    operation: 'marketplace-refresh', elapsedMs: Infinity, gitExitCode: -1,
    gitSignal: privateText, gitSystemCode: privateText, stderr: privateText, source: privateText,
  } }), {
    operation: 'marketplace-refresh', elapsedMs: null, gitExitCode: null, gitSignal: null, gitSystemCode: null,
  });
  assert.equal(capabilityFailureDetails({ details: { operation: privateText } }), undefined);
});

test('actual missing Git is distinct from a missing marketplace path', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-missing-git-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
  env.PATH = root;
  const execute: MarketplaceExecutor = (command, args, options, callback) =>
    execFile(command, args, { ...options, env }, callback);
  await assert.rejects(refreshGitMarketplace(root, undefined, execute), error => {
    assert.equal(capabilityFailureCode(error), 'marketplace-git-missing');
    assert.equal(capabilityFailureDetails(error)?.gitSystemCode, 'ENOENT');
    assert.equal(capabilityFailureDetails(error)?.gitExitCode, null);
    return true;
  });
});

test('actual subprocess failures retain exit code without exposing stdout or stderr', async () => {
  const execute: MarketplaceExecutor = (_command, _args, options, callback) =>
    execFile(process.execPath, ['-e',
      `process.stdout.write(${JSON.stringify(privateText)});process.stderr.write("Failed to connect\\n"+${JSON.stringify(privateText)});process.exitCode=23;`,
    ], options, callback);
  await assert.rejects(refreshGitMarketplace('fixture', undefined, execute), error => {
    assert.equal(capabilityFailureCode(error), 'marketplace-network');
    assert.equal(capabilityFailureDetails(error)?.gitExitCode, 23);
    assert.doesNotMatch(JSON.stringify(error) + String(error), /private|example\.invalid/);
    return true;
  });
});

test('actual subprocess timeout and cancellation are distinguished and joined before return', async () => {
  const execute: MarketplaceExecutor = (_command, _args, options, callback) =>
    execFile(process.execPath, ['-e', 'setInterval(()=>{},1000);'], options, callback);
  await assert.rejects(refreshGitMarketplace('fixture', undefined, execute, 80), error => {
    assert.equal(capabilityFailureCode(error), 'marketplace-timeout');
    return true;
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 80);
  try {
    await assert.rejects(refreshGitMarketplace('fixture', controller.signal, execute), error => {
      assert.equal(capabilityFailureCode(error), 'marketplace-cancelled');
      assert.equal(capabilityFailureDetails(error)?.gitSystemCode, 'ABORT_ERR');
      return true;
    });
  } finally { clearTimeout(timer); }
  assert.equal(marketplaceFailureCode({}, AbortSignal.timeout(0)), 'marketplace-failed');
  const deadline = new AbortController();
  deadline.abort(new DOMException('deadline', 'TimeoutError'));
  assert.equal(marketplaceFailureCode({}, deadline.signal), 'marketplace-timeout');
});

test('an early abort callback cannot release the refresh before child close', async () => {
  const child = new EventEmitter();
  const controller = new AbortController();
  let completed = false;
  let callback!: Parameters<MarketplaceExecutor>[3];
  const execute: MarketplaceExecutor = (_command, _args, _options, receive) => {
    callback = receive;
    return child;
  };
  const result = assert.rejects(refreshGitMarketplace('fixture', controller.signal, execute), error => {
    assert.equal(capabilityFailureCode(error), 'marketplace-cancelled');
    assert.equal(capabilityFailureDetails(error)?.gitExitCode, 1);
    assert.equal(capabilityFailureDetails(error)?.gitSystemCode, 'ABORT_ERR');
    return true;
  }).then(() => { completed = true; });
  controller.abort();
  callback(gitError('ABORT_ERR'), privateText, privateText);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(completed, false, 'The callback alone is not process-exit confirmation');
  child.emit('close', 1, null);
  await result;
});

test('remote branch publication isolates local commits, dirty files and competing writers', { timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dfsc-refresh-git-')), source = join(root, 'source'), cache = join(root, 'cache');
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  await mkdir(source);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true });
  const commit = () => {
    git(source, 'add', '--', '.');
    git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Fixture');
  };
  git(source, 'init', '--quiet', '--initial-branch=main');
  git(source, 'config', 'core.autocrlf', 'false');
  const deep = join('plugins', 'runtime', 'references', 'fixture-'.repeat(10) + '.md');
  await mkdir(join(source, 'plugins', 'runtime', 'references'), { recursive: true });
  await writeFile(join(source, deep), 'nested\n');
  await writeFile(join(source, 'fixture.txt'), 'first\n'); commit();
  execFileSync('git', ['-c', 'core.autocrlf=false', 'clone', '--quiet', '--', pathToFileURL(source).href, cache], { windowsHide: true });
  git(cache, 'config', 'core.autocrlf', 'false');
  git(cache, 'switch', '-q', '-c', 'update/catalyst-preview6', '--no-track');
  await writeFile(join(cache, 'fixture.txt'), 'private commit\n');
  git(cache, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'private');
  const head = git(cache, 'rev-parse', 'HEAD');
  await writeFile(join(cache, 'fixture.txt'), 'local edits\n');
  await writeFile(join(cache, '.git/index.lock'), 'owned fixture lock');
  const origin = 'https://github.com/7oMB2006/dfsc-community-plugins.git';
  const execute: MarketplaceExecutor = (command, args, options, callback) =>
    execFile(command, args.map(arg => arg === origin ? pathToFileURL(source).href : arg), options, callback);
  const read = (path: string) => readFile(join(path, 'fixture.txt'), 'utf8');
  const options = { cache: join(root, 'private', 'generation-'.repeat(11)), origin, execute, checkPath: async (path: string) => path,
    async validate(path: string, official: boolean) {
      assert.ok(official);
      if (await read(path) === 'bad\n') throw Object.assign(new Error(), { code: 'marketplace-invalid-snapshot' });
    } };
  const active = () => publish(cache, undefined, { ...options, offline: true });
  const first = await active();
  assert.ok(join(first, deep).length > 260);
  assert.equal(await readFile(join(first, deep), 'utf8'), 'nested\n');
  assert.equal(await read(first), 'first\n');
  await writeFile(join(source, 'fixture.txt'), 'second\n'); commit();
  let pause!: () => void, resume!: () => void;
  const paused = new Promise<void>(resolve => { pause = resolve; });
  const resumed = new Promise<void>(resolve => { resume = resolve; });
  const slow = publish(cache, undefined, { ...options, async validate() { pause(); await resumed; } });
  await Promise.race([paused, slow]);
  await writeFile(join(source, 'fixture.txt'), 'third\n'); commit();
  const third = await publish(cache, undefined, options);
  resume();
  await assert.rejects(slow, { code: 'marketplace-locked' });
  assert.equal(await read(await active()), 'third\n');
  assert.equal(await read(first), 'first\n');
  await writeFile(join(source, 'fixture.txt'), 'bad\n'); commit();
  await assert.rejects(publish(cache, undefined, options), { code: 'marketplace-invalid-snapshot' });
  await assert.rejects(publish(cache, undefined, { ...options, execute(command, args, opts, callback) {
    if (args.includes('fetch')) return callback(gitError(), '', 'Failed to connect');
    return execute(command, args, opts, callback);
  } }), { code: 'marketplace-network' });
  assert.equal(await active(), third);
  git(source, 'branch', '-m', 'release');
  await assert.rejects(publish(cache, undefined, options), { code: 'marketplace-branch-unavailable' });
  assert.equal(await active(), third);
  await writeFile(join(third, 'fixture.txt'), 'not the published blob\n');
  await assert.rejects(active(), { code: 'marketplace-invalid-snapshot' });
  const other = { ...options, origin: pathToFileURL(source).href, cache: join(root, 'third-party'),
    async validate(_path: string, official: boolean) { assert.equal(official, false); } };
  git(cache, 'config', 'remote.origin.fetch', '+refs/heads/release:refs/remotes/origin/release');
  assert.equal(await read(await publish(cache, undefined, other)), 'bad\n');
  git(source, 'switch', '-qc', 'different');
  await writeFile(join(source, 'fixture.txt'), 'wrong branch\n'); commit();
  git(cache, 'config', 'remote.origin.fetch', '+refs/heads/different:refs/remotes/origin/different');
  assert.equal(await read(await publish(cache, undefined, other)), 'bad\n');
  assert.equal(git(cache, 'rev-parse', 'HEAD'), head);
  assert.equal(git(cache, 'branch', '--show-current').trim(), 'update/catalyst-preview6');
  assert.equal(await readFile(join(cache, '.git/index.lock'), 'utf8'), 'owned fixture lock');
  assert.equal(await read(cache), 'local edits\n');
});
