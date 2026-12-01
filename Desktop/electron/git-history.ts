import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RepositoryFileDiff, RepositoryStatusEntry } from '../src/contracts';
import type { GitHistoryChanges, GitHistoryCommit, GitHistoryCursor, GitHistoryPage, GitHistoryRef } from '../src/git-history';
import { redactDiffText, sensitiveDiffPath } from '../src/review-source';
import { renderRepositoryPatch } from './repository-diff';
import { repositoryLocation } from './repository-status';

const exec = promisify(execFile);
const validSha = (value: unknown): value is string => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const pageSize = 40;
const maxOffset = 4000;
const maxFiles = 200;
const maxPatch = 180_000;
const refNames = ['refs/heads/', 'refs/remotes/', 'refs/tags/'];
const kinds: GitHistoryRef['kind'][] = ['branch', 'remote', 'tag'];
const diffFlags = ['--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none', '--no-color'];

async function git(root: string, args: string[], maxBuffer = 8 * 1024 * 1024) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  env.GIT_NO_LAZY_FETCH = '1';
  const { stdout } = await exec('git', ['--no-optional-locks', '--no-replace-objects', '--literal-pathspecs', '-C', root,
    '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', ...args],
  { env, encoding: 'buffer', windowsHide: true, timeout: 12_000, maxBuffer });
  return stdout.toString('utf8');
}

async function refs(root: string) {
  const output = await git(root, ['for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)', ...refNames]);
  const labels = new Map<string, GitHistoryRef[]>();
  for (const line of output.split('\n').filter(Boolean)) {
    const [name, id, type, target, targetType, symbol] = line.split('\0');
    if (symbol) continue;
    const index = refNames.findIndex(prefix => name.startsWith(prefix));
    const sha = type === 'commit' ? id : targetType === 'commit' ? target : undefined;
    if (index < 0 || !validSha(sha)) continue;
    const entries = labels.get(sha) ?? [];
    entries.push({ name: name.slice(refNames[index].length), kind: kinds[index] });
    labels.set(sha, entries);
  }
  return { output, labels };
}

async function historyStamp(root: string, commonDir: string) {
  const [references, head, shallow] = await Promise.all([
    refs(root),
    git(root, ['rev-parse', '--verify', 'HEAD^{commit}']).then(value => value.trim()).catch(() => ''),
    git(root, ['rev-parse', '--is-shallow-repository']).then(value => value.trim() === 'true'),
  ]);
  const boundary = shallow ? await readFile(join(commonDir, 'shallow'), 'utf8') : '';
  const stamp = createHash('sha256').update(JSON.stringify([root, head, boundary, references.output])).digest('hex');
  return { ...references, head: validSha(head) ? head : undefined, shallow, stamp };
}

function actualParents(raw: string) {
  const head = raw.split('\n\n', 1)[0].split('\n');
  const sha = head[0].slice('commit '.length);
  if (!head[0].startsWith('commit ') || !validSha(sha)) throw new Error('Invalid commit');
  const parents = head.filter(line => line.startsWith('parent ')).map(line => line.slice(7));
  if (parents.some(sha => !validSha(sha))) throw new Error('Invalid commit');
  return { sha, parents };
}

export async function gitHistory(cwd: string, cursor?: GitHistoryCursor): Promise<GitHistoryPage> {
  const location = await repositoryLocation(cwd);
  if (location.state !== 'ready') throw new Error('Git worktree is unavailable');
  const { root, commonDir } = location;
  const offset = cursor === undefined ? 0 : cursor?.offset;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > maxOffset) throw new Error('Invalid history cursor');
  try {
    const snapshot = await historyStamp(root, commonDir);
    if (cursor && snapshot.stamp !== cursor.stamp) throw new Error('Git history changed. Refresh to continue.');
    if (!snapshot.head && !snapshot.labels.size) return { commits: [], shallow: snapshot.shallow, truncated: false };
    const range = ['--topo-order', '--no-show-signature', '--no-patch', '-z', '--branches', '--remotes', '--tags',
      `--max-count=${pageSize + 1}`, `--skip=${offset}`, ...(snapshot.head ? [snapshot.head] : []), '--'];
    const [fields, raw] = await Promise.all([
      git(root, ['log', '--format=%H%x00%an%x00%aI%x00%s', ...range]),
      git(root, ['log', '--format=raw', ...range]),
    ]);
    if ((await historyStamp(root, commonDir)).stamp !== snapshot.stamp) throw new Error('Git history changed. Refresh to continue.');
    const records = raw.split('\0').filter(Boolean).map(actualParents);
    const values = fields.split('\0');
    if (values.pop() !== '' || values.length !== records.length * 4) throw new Error('Invalid history');
    const commits: GitHistoryCommit[] = records.slice(0, pageSize).map(({ sha, parents }, i) => {
      const [id, author, authoredAt, subject] = values.slice(i * 4, i * 4 + 4);
      if (id !== sha) throw new Error('Git history changed. Refresh to continue.');
      return { sha, parents, author: author.slice(0, 512), authoredAt,
        subject: redactDiffText(subject.slice(0, 2048)), refs: snapshot.labels.get(sha)?.slice(0, 100) ?? [] };
    });
    const truncated = records.length > pageSize;
    return { commits, shallow: snapshot.shallow, truncated,
      ...(truncated && offset + pageSize <= maxOffset ? { next: { offset: offset + pageSize, stamp: snapshot.stamp } } : {}) };
  } catch (error) {
    if (error instanceof Error && error.message === 'Git history changed. Refresh to continue.') throw error;
    throw new Error('Could not read Git history');
  }
}

export async function gitHistoryCommit(cwd: string, sha: string, base?: string, path?: string): Promise<GitHistoryChanges> {
  if (!validSha(sha) || (base !== undefined && !validSha(base)) || (path !== undefined && (!path || path.includes('\0'))))
    throw new Error('Invalid Git history selection');
  const location = await repositoryLocation(cwd);
  if (location.state !== 'ready') throw new Error('Git worktree is unavailable');
  const { root } = location;
  try {
    if ((await git(root, ['cat-file', '-t', sha])).trim() !== 'commit') throw new Error('Invalid commit');
    const { parents } = actualParents(await git(root, ['show', '--no-show-signature', '--no-patch', '--format=raw', sha, '--']));
    const parent = base ?? parents[0] ?? null;
    if (parent && !parents.includes(parent)) throw new Error('Invalid parent');
    if (parent && await git(root, ['cat-file', '-t', parent]).then(value => value.trim() !== 'commit', () => true))
      return { parent, files: [], truncated: false, boundary: true };
    const start = parent ? ['diff', ...diffFlags] : ['diff-tree', '--root', '--no-commit-id', '-r', ...diffFlags];
    const revisions = parent ? [parent, sha] : [sha];
    const output = await git(root, [...start, '--name-status', '-z', ...revisions, '--']);
    const fields = output.split('\0');
    if (fields.pop() !== '' || fields.length % 2 !== 0) throw new Error('Invalid commit files');
    const files: RepositoryStatusEntry[] = [];
    for (let i = 0; i < fields.length; i += 2) files.push({ code: fields[i], path: fields[i + 1] });
    const result = { parent, files: files.slice(0, maxFiles), truncated: files.length > maxFiles, boundary: false };
    if (path === undefined) return result;
    if (!result.files.some(file => file.path === path)) throw new Error('Changed file not found');
    const diff: RepositoryFileDiff = { path, added: 0, removed: 0, rows: [] };
    if (sensitiveDiffPath(path)) return { ...result, diff: { ...diff, reason: 'sensitive' } };
    let patch: string;
    try { patch = await git(root, [...start, '--patch', '--unified=3', ...revisions, '--', path], maxPatch); }
    catch (error) {
      return { ...result, diff: { ...diff, reason: (error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'too-large' : 'unsupported' } };
    }
    return { ...result, diff: renderRepositoryPatch(patch, path) };
  } catch {
    throw new Error('Could not read this commit');
  }
}
