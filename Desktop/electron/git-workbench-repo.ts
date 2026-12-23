import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { createPatch } from 'diff';
import { redactDiffText, sensitiveDiffPath } from '../src/review-source';
import type { RepositoryStatusEntry, RepositoryStatusGroup } from '../src/contracts';
import type { GitWorkbenchDetails, GitWorkbenchDiff } from '../src/git-workbench-contracts';
import { renderRepositoryPatch, untrackedText } from './repository-diff';
import { repositoryStatus, type RepositoryStatus } from './repository-status';

export type ReadyRepository = Extract<RepositoryStatus, { state: 'ready' }> & { identity: string };
export type Branch = GitWorkbenchDetails['branches'][number];
type Worktree = GitWorkbenchDetails['worktrees'][number];
type RemoteInfo = GitWorkbenchDetails['remotes'][number];

export class GitWorkbenchError extends Error {}
class GitCommandError extends Error {
  constructor(readonly code: string | number | null | undefined, readonly interrupted: boolean) {
    super('Git command failed');
  }
}

export const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_BUFFER = 8 * 1024 * 1024;
const MAX_PATCH = 180_000;
const noProtocol = ['-c', 'protocol.allow=never', '-c', 'protocol.ext.allow=never'];
const networkProtocols = ['ssh', 'http', 'https', 'git', 'file'].flatMap(name => ['-c', `protocol.${name}.allow=always`]);

interface GitOptions {
  author?: import('../src/github-contract').GitHubAuthor;
  input?: string | Buffer;
  index?: string;
  network?: boolean;
  config?: [string, string][];
  maxBuffer?: number;
}

function startGit(
  cwd: string, args: string[], options: GitOptions, callback: (error: Error | null, output: Buffer) => void,
) {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.LC_ALL = 'C';
  env.GIT_NO_REPLACE_OBJECTS = '1';
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  if (options.author) {
    env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = options.author.name;
    env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = options.author.email;
  }
  env.GIT_ALLOW_PROTOCOL = options.network ? 'ssh:http:https:git:file' : '';
  if (options.index) env.GIT_INDEX_FILE = options.index;
  if (options.config?.length) {
    env.GIT_CONFIG_COUNT = String(options.config.length);
    for (const [index, [key, value]] of options.config.entries()) {
      env[`GIT_CONFIG_KEY_${index}`] = key;
      env[`GIT_CONFIG_VALUE_${index}`] = value;
    }
  }
  const limits = options.network ? [...noProtocol, ...networkProtocols] : noProtocol;
  const indexConfig = options.index ? ['-c', 'core.splitIndex=false'] : [];
  const child = execFile('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false',
    '-c', 'core.pager=cat', ...limits, ...indexConfig, ...args], {
    cwd, env, windowsHide: true, encoding: 'buffer', maxBuffer: options.maxBuffer ?? MAX_BUFFER,
    timeout: options.network ? 90_000 : 15_000,
  }, (error, stdout) => callback(error ? new GitCommandError(error.code, !!error.killed || !!error.signal) : null, stdout));
  // Git may reject its arguments before consuming stdin.
  child.stdin?.on('error', () => {});
  return child;
}

export function gitBytes(cwd: string, args: string[], options: GitOptions = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = startGit(cwd, args, options, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
    child.stdin?.end(options.input);
  });
}

export async function updateDetachedHead(root: string, before: string, next: string, message: string, verify: () => Promise<void>, author?: GitOptions['author']) {
  let report!: (error: Error | null) => void;
  const finished = new Promise<void>((resolve, reject) => {
    report = error => error ? reject(error) : resolve();
  });
  const child = startGit(root, ['update-ref', '--stdin', '-m', message], { author }, report);
  let reply = '';
  const prepared = new Promise<void>(resolve => child.stdout?.on('data', (data: Buffer) => {
    reply += data.toString('utf8');
    if (/(?:^|\n)prepare: ok\r?\n/.test(reply)) resolve();
  }));
  child.stdin?.write(`start\noption no-deref\nupdate HEAD ${next} ${before}\nprepare\n`);
  try {
    await Promise.race([prepared, finished.then(() => { throw new GitWorkbenchError('Git could not lock the detached HEAD.'); })]);
    // --no-deref's old-OID check alone also accepts a symbolic HEAD pointing
    // at the same commit. Read the ref again while Git holds the transaction lock.
    await verify();
    child.stdin?.end('commit\n');
    await finished;
  } catch (error) {
    if (!child.stdin?.writableEnded) child.stdin?.end('abort\n');
    await finished.catch(() => {});
    throw error;
  }
}

function decode(bytes: Buffer): string {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new GitWorkbenchError('Git output uses an unsupported filename or text encoding.');
  return text;
}

export async function git(cwd: string, args: string[], options?: GitOptions): Promise<string> {
  return decode(await gitBytes(cwd, args, options));
}

export function commandFailed(error: unknown, code?: string | number): boolean {
  return error instanceof GitCommandError && (code === undefined || error.code === code);
}

export function commandInterrupted(error: unknown): boolean {
  return error instanceof GitCommandError && error.interrupted;
}

export async function configAll(cwd: string, key: string): Promise<string[]> {
  try {
    return (await git(cwd, ['config', '--null', '--get-all', key])).split('\0').slice(0, -1);
  } catch (error) {
    if (commandFailed(error, 1)) return [];
    throw error;
  }
}

export function digest(...values: (string | Buffer)[]): string {
  const hash = createHash('sha256');
  for (const value of values) hash.update(String(Buffer.byteLength(value))).update(':').update(value);
  return hash.digest('hex');
}

export async function readyRepository(cwd: string, selectedFile?: string): Promise<ReadyRepository> {
  const repo = await repositoryStatus(cwd, selectedFile);
  if (repo.state === 'ready') {
    const paths = [repo.root, repo.gitDir, repo.commonDir];
    const directories = await Promise.all(paths.map(path => lstat(path, { bigint: true })));
    if (!directories.every(directory => directory.isDirectory() && directory.ino !== 0n)) {
      throw new GitWorkbenchError('The Git worktree directory identity could not be verified.');
    }
    return { ...repo, identity: digest(...paths, ...directories.map(directory => `${directory.dev}:${directory.ino}`)) };
  }
  throw new GitWorkbenchError(repo.state === 'not-git' ? 'The selected folder is not a Git worktree.'
    : repo.state === 'unavailable' ? 'Git is unavailable on this computer.' : 'The Git worktree could not be read.');
}

export function statusEntry(repo: ReadyRepository, group: RepositoryStatusGroup, path: string): RepositoryStatusEntry {
  const entry = repo[group].find(file => file.path === path);
  if (!entry || path.endsWith('/')) throw new GitWorkbenchError('The selected Git change has moved. Refresh the workbench and review it again.');
  return entry;
}

export function pathsFor(entry: RepositoryStatusEntry): string[] {
  return entry.originalPath && (entry.code === 'R' || entry.code === 'C')
    ? [entry.originalPath, entry.path] : [entry.path];
}

export async function worktrees(root: string): Promise<Worktree[]> {
  const result: Worktree[] = [];
  const fields = (await git(root, ['worktree', 'list', '--porcelain', '-z'])).split('\0');
  let current: Worktree | undefined;
  for (const field of fields) {
    if (field.startsWith('worktree ')) {
      const path = field.slice(9);
      // Git emits forward slashes on Windows, while repositoryLocation uses
      // native separators. Keep literal POSIX worktree paths intact.
      current = { path: process.platform === 'win32' ? normalize(path) : path, branch: null, head: null };
      result.push(current);
    } else if (current && field.startsWith('HEAD ') && oidPattern.test(field.slice(5)) && !/^0+$/.test(field.slice(5))) {
      current.head = field.slice(5);
    } else if (current && field.startsWith('branch refs/heads/')) {
      current.branch = field.slice(18);
    }
  }
  return result;
}

export async function branches(root: string, trees: Worktree[]): Promise<Branch[]> {
  const branchRefs = await git(root, ['for-each-ref', '--format=%(refname:strip=2)%00%(objectname)', 'refs/heads/']);
  const occupied = new Map(trees.filter(tree => tree.branch !== null).map(tree => [tree.branch, tree.path]));
  return branchRefs.split('\n').filter(Boolean).map(row => {
    const [name, sha] = row.split('\0');
    if (!name || !oidPattern.test(sha)) throw new GitWorkbenchError('Git returned an invalid branch reference.');
    return { name, sha, checkedOutAt: occupied.get(name) };
  });
}

export async function remoteNames(root: string): Promise<string[]> {
  return (await git(root, ['remote'])).split('\n').filter(Boolean);
}

function remoteDisplay(value: string): { url: string; transport: RemoteInfo['transport'] } {
  if (!value) return { url: '', transport: 'other' };
  if (/^[A-Za-z][\w+.-]*::/.test(value)) return { url: '[custom Git transport]', transport: 'other' };
  const scheme = /^([A-Za-z][\w+.-]*):\/\//.exec(value)?.[1]?.toLowerCase();
  if (scheme) {
    try {
      const parsed = new URL(value);
      parsed.username = '';
      parsed.password = '';
      parsed.search = '';
      parsed.hash = '';
      const transport = scheme === 'https' ? 'https' : scheme === 'ssh' ? 'ssh' : scheme === 'file' ? 'local' : 'other';
      return { url: redactDiffText(parsed.href), transport };
    } catch { return { url: '[invalid Git URL]', transport: 'other' }; }
  }
  const scp = /^(?:[^/\\:@\s]+@)?(\[[^\]]+\]|[^/\\:\s]+):(.+)$/.exec(value);
  if (scp && !/^[a-z]:[/\\]/i.test(value)) return { url: redactDiffText(`${scp[1]}:${scp[2]}`), transport: 'ssh' };
  return { url: redactDiffText(value), transport: 'local' };
}

export async function remoteUrls(root: string, remote: string, push: boolean): Promise<string[]> {
  const raw = await git(root, ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), '--', remote]);
  return raw.endsWith('\n') ? raw.slice(0, -1).split('\n') : [];
}

export async function describeRemote(root: string, name: string): Promise<RemoteInfo> {
  const [fetch, push] = await Promise.allSettled([remoteUrls(root, name, false), remoteUrls(root, name, true)]);
  if (fetch.status === 'rejected') throw fetch.reason;
  if (push.status === 'rejected') throw push.reason;
  function labels(values: string[]) { return values.map(value => remoteDisplay(value).url).join(', '); }
  return { name, fetchUrl: labels(fetch.value), pushUrl: labels(push.value), transport: remoteDisplay(push.value[0] ?? fetch.value[0] ?? '').transport };
}

export function displayRemoteUrl(value: string): string {
  return remoteDisplay(value).url;
}

export interface UpstreamTarget {
  remote: string;
  branch: string;
  trackingRef: string;
}

export async function upstreamTarget(repo: Pick<ReadyRepository, 'root' | 'branch'>): Promise<UpstreamTarget | undefined> {
  if (!repo.branch) return;
  const ref = `refs/heads/${repo.branch}`;
  const data = await git(repo.root, ['for-each-ref',
    '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)', ref]);
  const fields = data.split('\n').map(row => row.split('\0')).find(row => row[0] === ref);
  if (!fields) return;
  const [, remote, remoteRef, trackingRef] = fields;
  if (!remote || !trackingRef || !remoteRef.startsWith('refs/heads/')) return;
  return { remote, branch: remoteRef.slice('refs/heads/'.length), trackingRef };
}

export async function currentIndex(repo: ReadyRepository): Promise<Buffer | null> {
  try {
    return await readFile(join(repo.gitDir, 'index'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function temporaryIndex<T>(contents: Buffer | null, action: (index: string, dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'dfsc-git-index-'));
  const index = join(dir, 'index');
  try {
    if (contents) await writeFile(index, contents, { mode: 0o600 });
    return await action(index, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function lockIndex<T>(repo: ReadyRepository, action: (install: (contents: Buffer) => Promise<void>) => Promise<T>): Promise<T> {
  const path = join(repo.gitDir, 'index');
  const lockPath = `${path}.lock`;
  const handle = await open(lockPath, 'wx', 0o666).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new GitWorkbenchError('Git is already using this worktree’s index. Wait for the other Git operation and refresh.');
    }
    throw error;
  });
  let installed = false;
  let closed = false;
  try {
    return await action(async contents => {
      await handle.writeFile(contents);
      await handle.sync();
      await handle.close();
      closed = true;
      await rename(lockPath, path);
      installed = true;
    });
  } finally {
    if (!closed) await handle.close();
    if (!installed) await rm(lockPath, { force: true });
  }
}

export async function lockRemoteConfig<T>(repo: ReadyRepository, action: () => Promise<T>): Promise<T> {
  const locked: { handle: Awaited<ReturnType<typeof open>>; path: string }[] = [];
  try {
    for (const path of [join(repo.commonDir, 'config.lock'), join(repo.gitDir, 'config.worktree.lock')]) {
      const handle = await open(path, 'wx', 0o666).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new GitWorkbenchError('Git is updating this repository’s configuration. Wait and review the remote again.');
        }
        throw error;
      });
      locked.push({ path, handle });
    }
    return await action();
  } finally {
    for (const { path, handle } of locked.reverse()) {
      await handle.close();
      await rm(path, { force: true });
    }
  }
}

export async function assertNoSequencer(repo: ReadyRepository) {
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START']) {
    try {
      await lstat(join(repo.gitDir, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    throw new GitWorkbenchError('This worktree has a Git operation in progress. Complete it before continuing.');
  }
}

export interface TextPatch {
  raw: string;
  parts: TextHunk[];
  diff: GitWorkbenchDiff;
}

interface TextHunk {
  id: string;
  leftStart: number;
  rightStart: number;
  leftCount: number;
  rightCount: number;
  lines: string[];
}

const diffFlags = [
  '--no-ext-diff', '--no-textconv', '--no-color', '--full-index', '--binary', '--unified=3',
  '--src-prefix=a/', '--dst-prefix=b/', '--ignore-submodules=none', '--submodule=short',
  '--no-indent-heuristic', '--diff-algorithm=myers',
];

function emptyDiff(path: string, reason: GitWorkbenchDiff['reason']): TextPatch {
  return { raw: '', parts: [], diff: { path, added: 0, removed: 0, rows: [], reason, hunks: [] } };
}

function describePatch(raw: string, entry: RepositoryStatusEntry, hunkActions: boolean): TextPatch {
  const diff: GitWorkbenchDiff = { ...renderRepositoryPatch(raw, entry.path), hunks: [] };
  if (!hunkActions || entry.code !== 'M' || diff.reason || redactDiffText(raw) !== raw) return { raw, parts: [], diff };
  const sections = [...raw.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n/gm)];
  const prelude = raw.slice(0, sections[0]?.index ?? raw.length);
  if (!/^index [0-9a-f]+\.\.[0-9a-f]+ 100(?:644|755)$/m.test(prelude)) return { raw, parts: [], diff };
  const starts = diff.rows.flatMap((row, index) => row.kind === 'hunk' ? [index] : []);
  if (!sections.length || starts.length !== sections.length) return { raw, parts: [], diff };
  const patchDigest = digest(raw);
  const parts = sections.map((section, index) => {
    const id = digest(patchDigest, String(index));
    const rowStart = starts[index];
    const rowCount = (starts[index + 1] ?? diff.rows.length) - rowStart;
    diff.hunks.push({ id, rowStart, rowCount });
    const contentStart = section.index + section[0].length;
    return { id, leftStart: Number(section[1]), leftCount: Number(section[2] ?? 1),
      rightStart: Number(section[3]), rightCount: Number(section[4] ?? 1),
      lines: raw.slice(contentStart, sections[index + 1]?.index ?? raw.length).split('\n').slice(0, -1) };
  });
  return { raw, parts, diff };
}

export function applyTextHunk(source: string, hunk: TextHunk, reverse: boolean): string {
  const left: string[] = [];
  const right: string[] = [];
  let previous: string[][] = [];
  const unsupported = () => new GitWorkbenchError('This text hunk no longer fits its exact index location. Refresh the diff or use the file action.');
  for (const line of hunk.lines) {
    if (line === '\\ No newline at end of file') {
      if (!previous.length) throw unsupported();
      for (const side of previous) side[side.length - 1] = side[side.length - 1].slice(0, -1);
      previous = [];
      continue;
    }
    previous = line[0] === ' ' ? [left, right] : line[0] === '-' ? [left] : line[0] === '+' ? [right] : [];
    if (!previous.length) throw unsupported();
    for (const side of previous) side.push(line.slice(1) + '\n');
  }
  if (left.length !== hunk.leftCount || right.length !== hunk.rightCount) throw unsupported();
  const before = reverse ? right : left;
  const after = reverse ? left : right;
  const start = reverse ? hunk.rightStart : hunk.leftStart;
  const offset = before.length ? start - 1 : start;
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + before.length > lines.length
    || before.some((line, index) => line !== lines[offset + index])) throw unsupported();
  return [...lines.slice(0, offset), ...after, ...lines.slice(offset + before.length)].join('');
}

async function trackedPatch(
  repo: ReadyRepository, entry: RepositoryStatusEntry, revisions: string[], hunkActions: boolean, index?: string,
): Promise<TextPatch> {
  const selectedPaths = pathsFor(entry);
  if (selectedPaths.some(sensitiveDiffPath)) return emptyDiff(entry.path, 'sensitive');
  const renames = selectedPaths.length > 1 ? '--find-renames' : '--no-renames';
  let raw: string;
  try {
    raw = await git(repo.root, ['diff', ...diffFlags, renames, ...revisions, '--', ...selectedPaths], { index, maxBuffer: MAX_PATCH });
  } catch (error) {
    if (commandFailed(error, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) return emptyDiff(entry.path, 'too-large');
    if (commandFailed(error) || error instanceof GitWorkbenchError) return emptyDiff(entry.path, 'unsupported');
    throw error;
  }
  if (Buffer.byteLength(raw) > MAX_PATCH) return emptyDiff(entry.path, 'too-large');
  return describePatch(raw, entry, hunkActions);
}

export async function groupPatch(repo: ReadyRepository, group: RepositoryStatusGroup, entry: RepositoryStatusEntry, index?: string): Promise<TextPatch> {
  if (group === 'conflicts') return emptyDiff(entry.path, 'unsupported');
  if (group !== 'untracked') {
    return trackedPatch(repo, entry, group === 'staged' ? ['--cached', ...(repo.head ? [repo.head] : [])] : [], true, index);
  }
  if (sensitiveDiffPath(entry.path)) return emptyDiff(entry.path, 'sensitive');
  try {
    const content = await untrackedText(repo.root, entry.path);
    if (content.reason) return emptyDiff(entry.path, content.reason);
    return describePatch(createPatch(entry.path, '', content.text ?? ''), entry, false);
  } catch {
    return emptyDiff(entry.path, 'unsupported');
  }
}

export function treePatch(repo: ReadyRepository, base: string, tree: string, entry: RepositoryStatusEntry): Promise<TextPatch> {
  return trackedPatch(repo, entry, [base, tree], false);
}
