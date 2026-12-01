import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';

import { basename } from 'node:path';
import type { RepositoryStatusSnapshot, RepositoryWorkbenchStatus } from '../src/contracts';

export type RepositoryStatus =
  | { state: 'ready'; root: string; gitDir: string; commonDir: string } & RepositoryStatusSnapshot
  | { state: 'not-git' | 'unavailable' | 'failed' };

const exec = promisify(execFile);
const timeout = 10_000;
const maxBuffer = 8 * 1024 * 1024;

// Repository/index selection comes from the session worktree, not inherited
// overrides intended for another Git process.
const repoOverrides = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CEILING_DIRECTORIES', 'GIT_IMPLICIT_WORK_TREE',
  'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_NAMESPACE',
]);
async function git(cwd: string, args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !repoOverrides.has(key.toUpperCase())));
  env.LC_ALL = 'C';
  env.GIT_NO_REPLACE_OBJECTS = '1';
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_ALLOW_PROTOCOL = '';
  const { stdout } = await exec('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', cwd, ...args], {
    env, encoding: 'buffer', windowsHide: true, timeout, maxBuffer,
  });
  return stdout;
}

function decodeGit(buffer: Buffer) {
  const value = buffer.toString('utf8');
  if (!Buffer.from(value, 'utf8').equals(buffer)) throw new Error('Unsupported Git output encoding');
  return value;
}

function pathLine(buffer: Buffer) {
  const line = decodeGit(buffer);
  if (!line.endsWith('\n')) throw new Error('Unexpected Git path output');
  // Do not trim literal whitespace (including line breaks) in a path.
  return line.slice(0, -1);
}

export function parseRepositoryStatus(output: string): RepositoryStatusSnapshot {
  const result: RepositoryStatusSnapshot = {
    branch: null, head: null, upstream: null, ahead: null, behind: null,
    staged: [], unstaged: [], untracked: [], conflicts: [],
  };
  const records = output.split('\0');
  if (records.pop() !== '') throw new Error('Incomplete Git status');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.startsWith('# ')) {
      if (record.startsWith('# branch.head ')) {
        const value = record.slice(14);
        result.branch = value === '(detached)' ? null : value;
      } else if (record.startsWith('# branch.oid ')) {
        const value = record.slice(13);
        if (value !== '(initial)' && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)) throw new Error('Invalid Git HEAD');
        result.head = value === '(initial)' ? null : value;
      } else if (record.startsWith('# branch.upstream ')) {
        result.upstream = record.slice(18);
      } else if (record.startsWith('# branch.ab ')) {
        const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
        if (!counts) throw new Error('Invalid Git divergence');
        result.ahead = Number(counts[1]);
        result.behind = Number(counts[2]);
        if (!Number.isSafeInteger(result.ahead) || !Number.isSafeInteger(result.behind)) throw new Error('Invalid Git divergence');
      }
      // Git documents that unknown header lines must be ignored.
      continue;
    }
    if (record.startsWith('? ') && record.length > 2) {
      result.untracked.push({ path: record.slice(2), code: '?' });
      continue;
    }
    const kind = record[0];
    const fieldsBeforePath = kind === '1' ? 8 : kind === '2' ? 9 : kind === 'u' ? 10 : 0;
    if (!fieldsBeforePath) throw new Error('Unexpected Git status record');
    // Limit fixed-field parsing so literal spaces, tabs and newlines survive.
    let end = -1;
    for (let field = 0; field < fieldsBeforePath; field++) {
      end = record.indexOf(' ', end + 1);
      if (end < 0) throw new Error('Incomplete Git file status');
    }
    const code = record.slice(2, 4);
    const path = record.slice(end + 1);
    if (record[4] !== ' ' || !/^[.MADRCUT]{2}$/.test(code) || !path) throw new Error('Invalid Git file status');
    const originalPath = kind === '2' ? records[++i] : undefined;
    if (kind === '2' && !originalPath) throw new Error('Incomplete Git rename status');
    const entry = originalPath === undefined ? { path } : { path, originalPath };
    if (kind === 'u') {
      result.conflicts.push({ ...entry, code });
    } else {
      if (code[0] !== '.') result.staged.push({ ...entry, code: code[0] });
      if (code[1] !== '.') result.unstaged.push({ ...entry, code: code[1] });
    }
  }
  return result;
}

type RepositoryLocation =
  | { state: 'ready'; root: string; gitDir: string; commonDir: string }
  | { state: 'not-git' | 'unavailable' | 'failed' };

export async function repositoryLocation(cwd: string): Promise<RepositoryLocation> {
  try {
    const inside = decodeGit(await git(cwd, ['rev-parse', '--is-inside-work-tree']));
    if (inside.trim() !== 'true') return { state: 'not-git' };
    const root = await realpath(pathLine(await git(cwd, ['rev-parse', '--show-toplevel'])));
    const [gitDir, commonDir] = await Promise.all([
      git(root, ['rev-parse', '--absolute-git-dir']).then(pathLine).then(path => realpath(path, { encoding: 'utf8' })),
      git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).then(pathLine).then(path => realpath(path, { encoding: 'utf8' })),
    ]);
    return { state: 'ready', root, gitDir, commonDir };
  } catch (error) {
    const issue = error as NodeJS.ErrnoException & { stderr?: Buffer };
    if (issue.code === 'ENOENT') return { state: 'unavailable' };
    if (/fatal: not a git repository\b/.test(issue.stderr?.toString() ?? '')) return { state: 'not-git' };
    return { state: 'failed' };
  }
}

export async function repositoryStatus(cwd: string): Promise<RepositoryStatus> {
  const location = await repositoryLocation(cwd);
  if (location.state !== 'ready') return location;
  try {
    const status = decodeGit(await git(location.root, ['status', '--porcelain=v2', '-z', '--branch', '--ahead-behind',
      '--untracked-files=all', '--renames', '--ignore-submodules=dirty']));
    return { ...location, ...parseRepositoryStatus(status) };
  } catch {
    return { state: 'failed' };
  }
}

export async function repositoryStatusForWorkbench(cwd: string): Promise<RepositoryWorkbenchStatus> {
  const result = await repositoryStatus(cwd);
  if (result.state !== 'ready') return result;
  const { root, gitDir, commonDir, staged, unstaged, untracked, conflicts, ...summary } = result;
  const limit = 200;
  return {
    ...summary, worktreeName: basename(root), linkedWorktree: gitDir !== commonDir,
    changedCount: new Set([...staged, ...unstaged, ...untracked, ...conflicts].map(entry => entry.path)).size,
    staged: staged.slice(0, limit), unstaged: unstaged.slice(0, limit),
    untracked: untracked.slice(0, limit), conflicts: conflicts.slice(0, limit),
    totals: { staged: staged.length, unstaged: unstaged.length, untracked: untracked.length, conflicts: conflicts.length },
  };
}
