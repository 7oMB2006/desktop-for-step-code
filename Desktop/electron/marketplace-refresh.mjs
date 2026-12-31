import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { capabilityFailureDetails, marketplaceFailureCode } from './capability-failure.mjs';

export async function marketplaceGit(path, args, signal, execute = execFile, timeout = 120000, extraEnv = {}) {
  const started = performance.now();
  try {
    const env = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' };
    for (const key of Object.keys(env)) if (/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(key)) delete env[key];
    return await new Promise((resolve, reject) => {
      let ready = false, closed = false, completed = false, failure, stdout;
      const finish = () => {
        if (!ready || !closed || !completed) return;
        if (!failure) { resolve(stdout); return; }
        failure.details.elapsedMs = Math.round(performance.now() - started);
        reject(Object.assign(new Error(`capability:${failure.code}`), failure));
      };
      const child = execute('git', ['-C', path, '-c', 'core.hooksPath=/dev/null', ...args], {
        env: { ...env, ...extraEnv },
        timeout, signal, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024,
      }, (error, output, stderr) => {
        stdout = output;
        if (error) {
          // Use stderr only for local classification, never as diagnostic payload.
          const code = marketplaceFailureCode({ ...error, message: error.message, stderr }, signal);
          failure = {
            code,
            details: capabilityFailureDetails({ details: {
              operation: 'marketplace-refresh',
              elapsedMs: Math.round(performance.now() - started),
              gitExitCode: error.code,
              gitSignal: error.signal,
              gitSystemCode: error.code,
            } }),
          };
        }
        completed = true;
        finish();
      });
      // Abort callbacks can precede process close; do not admit another writer yet.
      if (child && typeof child.once === 'function') child.once('close', (code, signal) => {
        if (failure) {
          failure.details = capabilityFailureDetails({ details: {
            ...failure.details,
            gitExitCode: code ?? failure.details.gitExitCode,
            gitSignal: signal ?? failure.details.gitSignal,
          } });
        }
        closed = true;
        finish();
      });
      else closed = true;
      ready = true;
      finish();
    });
  } catch (error) {
    if (capabilityFailureDetails(error)) throw error;
    const code = marketplaceFailureCode(error, signal);
    throw Object.assign(new Error(`capability:${code}`), { code, details: {
      operation: 'marketplace-refresh', elapsedMs: Math.round(performance.now() - started),
      gitExitCode: null, gitSignal: null, gitSystemCode: null,
    } });
  }
}

const community = /^(?:(?:git\+)?https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)?7omb2006\/dfsc-community-plugins(?:\.git)?\/?$/iu;
const oid = /^[a-f0-9]{40}$/u;
const fail = code => Object.assign(new Error(`capability:${code}`), { code });

// The original clone is registration metadata, never a working directory for updates.
// Old shallow clones record their initial branch in the fetch refspec, even after checkout.
async function registeredBranch(run, path) {
  const spec = (await run(path, ['config', '--local', '--get-all', 'remote.origin.fetch']).catch(error => {
    if (error.details?.gitExitCode === 1) return '';
    throw error;
  })).trim();
  const single = /^\+?refs\/heads\/([^\s*]+):refs\/remotes\/origin\/\1$/u.exec(spec);
  if (single) return single[1];
  const head = (await run(path, ['for-each-ref', '--format=%(symref)', 'refs/remotes/origin/HEAD'])).trim();
  if (!head.startsWith('refs/remotes/origin/')) throw fail('marketplace-branch-unavailable');
  return head.slice('refs/remotes/origin/'.length);
}

// Content-addressed snapshots are never edited in place. Do not accept a pre-existing
// directory (or a modified published copy) merely because its name looks like a commit.
async function verifyTree(directory, tree, signal) {
  const blobs = new Map();
  for (const row of tree.split('\0')) {
    if (!row) continue;
    const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/su.exec(row);
    if (!match) throw fail('invalid-path');
    blobs.set(match[2], match[1]);
  }
  let count = 0, size = 0;
  async function visit(folder, prefix) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      signal?.throwIfAborted();
      if (++count > 10000) throw fail('too-large');
      const path = join(folder, entry.name), key = prefix + entry.name;
      if (entry.isSymbolicLink()) throw fail('invalid-path');
      if (entry.isDirectory()) { await visit(path, `${key}/`); continue; }
      if (!entry.isFile() || !blobs.has(key)) throw fail('marketplace-invalid-snapshot');
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1) throw fail('invalid-path');
      if ((size += info.size) > 128 * 1024 * 1024) throw fail('too-large');
      const hash = createHash('sha1').update(`blob ${info.size}\0`).update(await readFile(path)).digest('hex');
      if (hash !== blobs.get(key)) throw fail('marketplace-invalid-snapshot');
      blobs.delete(key);
    }
  }
  await visit(directory, '');
  if (blobs.size) throw fail('marketplace-invalid-snapshot');
}

export async function refreshGitMarketplace(path, signal, {
  origin, cache, validate, checkPath, offline = false, execute = execFile, timeout = 120000,
}) {
  const started = performance.now();
  const run = (cwd, args, env) => {
    signal?.throwIfAborted();
    const remaining = timeout - Math.floor(performance.now() - started);
    if (remaining <= 0) throw fail('marketplace-timeout');
    return marketplaceGit(cwd, args, signal, execute, remaining, env);
  };
  const official = community.test(origin);
  if (!origin || !official && (/^dfsc-community-plugins$/iu.test(basename(path))
    || !/^(?:https?:\/\/|ssh:\/\/|git:\/\/|git@|file:\/\/)/iu.test(origin)))
    throw fail('marketplace-source-unavailable');
  const url = official ? 'https://github.com/7oMB2006/dfsc-community-plugins.git' : origin;
  const store = join(cache, 'objects.git');
  await checkPath(join(store, 'branch'));
  await mkdir(cache, { recursive: true });
  const readBranch = () => readFile(join(store, 'branch'), 'utf8');
  let branch;
  try { branch = await readBranch(); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const initial = official ? 'main' : await registeredBranch(run, path);
    const temp = await mkdtemp(join(cache, '.init-'));
    try {
      await run(temp, ['init', '--bare', '--quiet']);
      await run(temp, ['config', '--local', 'remote.origin.url', url]);
      await writeFile(join(temp, 'branch'), initial, { flag: 'wx' });
      try { await rename(temp, store); }
      catch (err) { if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(err.code)) throw err; }
      branch = await readBranch();
    } finally { await rm(temp, { recursive: true, force: true, maxRetries: 3 }); }
  }
  if (!branch || official && branch !== 'main' || /[\s:*\\]/u.test(branch)) throw fail('marketplace-branch-unavailable');
  const ref = `refs/remotes/origin/${branch}`;
  const git = (args, env) => run(store, args, env);
  const current = async () => {
    const value = (await git(['for-each-ref', '--format=%(objectname)', ref])).trim();
    if (value && !oid.test(value)) throw fail('marketplace-conflict');
    return value;
  };
  const before = await current();
  if (offline && before) {
    const path = await checkPath(join(cache, before));
    await verifyTree(path, await git(['ls-tree', '-rz', before]), signal);
    return path;
  }

  // Import only the recorded remote ref on first offline discovery, never HEAD or local edits.
  const pending = `refs/dfsc/${randomUUID()}`;
  const temp = await mkdtemp(join(cache, '.stage-'));
  try {
    await git(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', '--update-shallow', '--depth=1',
      '--', offline ? path : url, `${offline ? ref : `refs/heads/${branch}`}:${pending}`]);
    const commit = (await git(['rev-parse', '--verify', `${pending}^{commit}`])).trim();
    if (!oid.test(commit)) throw fail('marketplace-conflict');
    const target = await checkPath(join(cache, commit));
    const tree = await git(['ls-tree', '-rz', commit]);
    if (commit === before) {
      await verifyTree(target, tree, signal);
      return target;
    }
    if (tree.split('\0').some(row => row && !/^100(?:644|755) blob [a-f0-9]{40}\t/u.test(row)))
      throw fail('invalid-path');
    const stage = join(temp, 'files');
    await mkdir(stage);
    await git(['-c', 'core.autocrlf=false', '-c', 'core.longpaths=true',
      `--work-tree=${stage}`, 'restore', `--source=${commit}`, '--worktree', '--', ':/'],
      { GIT_INDEX_FILE: join(temp, 'index') });
    await verifyTree(stage, tree, signal);
    await validate(stage, official);
    signal?.throwIfAborted();
    try { await rename(stage, target); }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      await verifyTree(target, tree, signal);
    }
    // Compare-and-swap across workers. A slow fetch cannot roll back a newer publication.
    try { await git(['update-ref', ref, commit, before || '0'.repeat(40)]); }
    catch (error) {
      if (signal?.aborted || await current() !== commit) throw error;
    }
    return target;
  } finally {
    await marketplaceGit(store, ['update-ref', '-d', pending], undefined, execute, 5000).catch(() => {});
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
