import { createHash } from 'node:crypto';
import { createPatch } from 'diff';
import { textDigest } from './worker-edit';
import { workerRead } from './worker-read';
import type { IsolatedBinding } from './worker-projects';
import type { TaskWorkspaces } from './task-workspaces';
import type { DirectoryIdentity } from './external-connector-gateway';
import { assertDirectory } from './external-connector-gateway';

export type SharedChange = { path: string; after: string | null };
export type WorkerProjection = { base: string; tree: string; changes: SharedChange[] };
export type ProjectionReview = import('../src/worker-management').NativeReview;

const deny = (): never => { throw new Error('worker:scope'); };
const stale = (): never => { throw new Error('worker:stale'); };
const hash = (value: unknown) => textDigest(JSON.stringify(value));
const records = (s: string) => {
  if (s && !s.endsWith('\0') || s.includes('\ufffd')) return deny();
  return s ? s.slice(0, -1).split('\0') : [];
};
const visible = (path: string) => path.length > 0 && path.length <= 4096
  && !/[\p{Cc}\p{Cf}\p{Cs}:\\~]/u.test(path) && path.split('/').every(part =>
    part.length > 0 && part.length <= 255 && !/^[. ]|[. ]$|^node_modules$/iu.test(part));

// A logical view, not a second checkout. Base names come only from the pinned
// tree. Changes authorize exact contents, never future writes to that pathname.
export async function projectionSource(service: TaskWorkspaces, reader: string, taskId: string,
  source: DirectoryIdentity, binding: IsolatedBinding, current: () => boolean, signal: AbortSignal) {
  const { directory, base, branch } = binding;
  const check = () => { if (signal.aborted || !current()) stale(); };
  check();
  if (branch !== `dfsc-task-${taskId}` || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(base)) return deny();
  const workspace = await service.find(taskId, directory.path);
  if (!workspace || workspace.project !== source.path || workspace.branch !== branch) return deny();
  await service.verifyBinding(taskId, workspace);
  const git = await service.diffGit(workspace);
  const run = async (...args: string[]) => {
    check();
    const result = await git(directory.path, ['--no-replace-objects', ...args]);
    check();
    return result;
  };
  const verify = async () => {
    await assertDirectory(source);
    await assertDirectory(directory);
    await service.verifyBinding(taskId, workspace);
    if ((await run('rev-parse', '--verify', 'HEAD^{commit}')).trim() !== base) stale();
  };
  await verify();
  const rawTree = await run('ls-tree', '-rz', '--full-tree', base);
  const tree = textDigest(rawTree);
  const files = new Map<string, string>();
  for (const record of records(rawTree)) {
    const match = /^100(?:644|755) blob ([a-f0-9]{40,64})\t(.+)$/u.exec(record);
    if (match && match[1].length !== base.length) return deny();
    if (match && visible(match[2])) files.set(match[2], match[1]);
  }
  const original = async (path: string) => {
    const oid = files.get(path);
    if (!oid) return deny();
    const bytes = await run('cat-file', 'blob', oid);
    const size = Buffer.byteLength(bytes);
    if (bytes.includes('\ufffd') || bytes.includes('\0') || size > 65536) return deny();
    // Check the actual bytes returned by Git against the reviewed tree entry.
    const actual = createHash(oid.length === 40 ? 'sha1' : 'sha256').update(`blob ${size}\0`).update(bytes).digest('hex');
    if (actual !== oid) return stale();
    return bytes;
  };
  const readCurrent = (path: string) => workerRead(reader, directory, 'read', path, current, signal);

  async function review(generation: string): Promise<ProjectionReview> {
    const status = records(await run('status', '--porcelain=v1', '-z', '--no-renames', '--ignored=matching',
      '--untracked-files=all', '--ignore-submodules=none'));
    const changes: ProjectionReview['changes'] = [];
    let ignored = 0, size = 0;
    for (const line of status.sort()) {
      if (line.startsWith('!! ')) { ignored++; continue; }
      const path = line.slice(3);
      if (!visible(path)) { ignored++; continue; }
      if (!/^(?:[ MAD][ MAD]|\?\?) /u.test(line) || changes.length >= 128) return deny();
      const removed = line[1] === 'D' || line.startsWith('D ');
      const before = files.has(path) ? await original(path) : null;
      const after = removed ? null : await readCurrent(path);
      if (before === after) continue;
      if (changes.some(change => change.path.toLowerCase() === path.toLowerCase())
        || [before, after].some(s => s !== null && /[\p{Cf}\p{Cs}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/u.test(s))) return deny();
      const patch = createPatch(path, before ?? '', after ?? '', '', '', { context: 3 });
      if ((size += Buffer.byteLength(patch)) > 1024 * 1024) return deny();
      changes.push({ path, before: before === null ? null : textDigest(before),
        after: after === null ? null : textDigest(after), patch, untracked: line.startsWith('?? ') });
    }
    await verify();
    return { digest: hash([taskId, generation, directory, base, tree, status, changes]), changes, ignored };
  }

  async function approve(generation: string, digest: string, paths: readonly string[]): Promise<WorkerProjection> {
    const candidate = await review(generation);
    const selected = new Set(paths);
    const changes = candidate.changes.filter(change => selected.has(change.path)).map(({ path, after }) => ({ path, after }));
    if (candidate.digest !== digest || changes.length !== paths.length) return stale();
    return { base, tree, changes };
  }

  function open(view: WorkerProjection) {
    if (view.base !== base || view.tree !== tree || !Array.isArray(view.changes) || view.changes.length > 128) return stale();
    const shared = new Map<string, string | null>();
    const names = new Set(files.keys());
    for (const { path, after } of view.changes) {
      if (!visible(path) || shared.has(path) || after !== null && !/^[a-f0-9]{64}$/u.test(after)) return deny();
      shared.set(path, after);
      if (after === null) names.delete(path);
      else names.add(path);
    }
    return async (mode: 'read' | 'list', path: string) => {
      check();
      if (mode === 'list') {
        if (path !== '.' && !visible(path)) return deny();
        const prefix = path === '.' ? '' : `${path}/`;
        const children = new Set<string>();
        for (const name of names) {
          if (!name.startsWith(prefix)) continue;
          const child = name.slice(prefix.length);
          const slash = child.indexOf('/');
          children.add(slash < 0 ? child : child.slice(0, slash + 1));
        }
        if (prefix && !children.size) return deny();
        const result = [...children].sort();
        let size = 0;
        for (let i = 0; i < result.length; i++) {
          if (i >= 512 || (size += result[i].length) > 24000) return [...result.slice(0, i), '...'].join('\n');
        }
        return result.join('\n');
      }
      if (!names.has(path)) return deny();
      if (!shared.has(path)) return original(path);
      const contents = await readCurrent(path);
      if (textDigest(contents) !== shared.get(path)) return stale();
      return contents;
    };
  }
  return { review, approve, open };
}

export type ProjectedReader = ReturnType<Awaited<ReturnType<typeof projectionSource>>['open']>;
