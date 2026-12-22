import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { normalizedWorkspaceKey } from '../src/workspace-key';
import type { RepositoryDiffGit } from './repository-diff';

const execute = promisify(execFile);
const taskBranch = /^dfsc-task-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/u;
const fileIdentity = /^\d+:\d+$/u;
const limit = 4 * 1024 * 1024;
const disabledOptions = '.git-options-disabled';
const managedDirectory = 'task-worktrees';
const gitEnvironmentKeys = /^(?:path|pathext|systemroot|systemdrive|windir|comspec|tmp|tmpdir|temp)$/iu;

export type TaskWorkspace = Readonly<{
  project: string;
  path: string;
  branch: string;
  gitDirectory: string;
  directoryIdentity: string;
  gitDirectoryIdentity: string;
  projectGitIdentity: string;
}>;

type Binding = { sessionId: string; workspace: TaskWorkspace };
type Git = (cwd: string, ...args: string[]) => Promise<string>;

const key = (path: string) => normalizedWorkspaceKey(path, process.platform);
const same = (a: string, b: string) => key(a) === key(b);
const local = (path: string) => isAbsolute(path) && (process.platform !== 'win32' || /^[a-z]:[/\\]/iu.test(path));

function contains(parent: string, child: string) {
  const name = relative(key(parent), key(child));
  return !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`);
}

function outputPath(output: string) {
  return process.platform === 'win32' ? output.replace(/\r?\n$/u, '') : output.replace(/\n$/u, '');
}

async function existingPath(path: string) {
  return lstat(path).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  });
}

async function localGitData(project: string, path: string, directory = false) {
  const outside = () => new Error('Task workspaces require Git metadata and object stores inside the selected project');
  if (!contains(project, path)) throw outside();
  const info = await existingPath(path);
  if (!info) return undefined;
  const canonical = await realpath(path);
  if (!contains(project, canonical)) throw outside();
  const data = info.isSymbolicLink() ? await lstat(canonical) : info;
  if (directory ? !data.isDirectory() : !data.isFile()) throw new Error('Invalid local Git metadata');
  return canonical;
}

async function assertLocalGitData(project: string, common: string) {
  await localGitData(project, join(common, 'info'), true);
  for (const name of ['attributes', 'exclude']) await localGitData(project, join(common, 'info', name));

  const stores = new Set<string>();
  async function visit(path: string) {
    const objects = await localGitData(project, path, true);
    if (!objects) throw new Error('Git object store is unavailable');
    if (stores.has(key(objects))) return;
    if (stores.size === 32) throw new Error('Too many Git object stores');
    stores.add(key(objects));

    await localGitData(project, join(objects, 'info'), true);
    const pack = await localGitData(project, join(objects, 'pack'), true);
    if (pack) for (const entry of await readdir(pack, { withFileTypes: true })) {
      if (entry.isSymbolicLink() && /^(?:pack-.*[.](?:pack|idx|bitmap|rev|mtimes|promisor)|multi-pack-index)$/u.test(entry.name))
        await localGitData(project, join(pack, entry.name));
    }
    for (const entry of await readdir(objects, { withFileTypes: true })) {
      if (entry.isSymbolicLink() && /^[0-9a-f]{2}$/u.test(entry.name))
        await localGitData(project, join(objects, entry.name), true);
    }

    const alternates = await localGitData(project, join(objects, 'info', 'alternates'));
    if (!alternates) return;
    for (const alternate of (await regularFile(alternates, 32_768)).split(/\r?\n/u)) {
      if (!alternate) continue;
      if (alternate.startsWith('"') || alternate.includes('\0')) throw new Error('Invalid Git object store reference');
      await visit(resolve(objects, alternate));
    }
  }
  await visit(join(common, 'objects'));
}

async function directoryIdentity(path: string) {
  if (!local(path) || !same(await realpath(path), path)) throw new Error('Task workspaces require canonical local directories');
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory()) throw new Error('Task workspace directory is unavailable');
  return `${info.dev}:${info.ino}`;
}

async function assertCanonicalGitWriteDirectories(common: string) {
  // Worktree creation writes the new branch and its registration before returning.
  for (const name of ['worktrees', 'refs', 'refs/heads', 'logs', 'logs/refs', 'logs/refs/heads', 'reftable']) {
    const path = join(common, name);
    if (await existingPath(path)) await directoryIdentity(path);
  }
}

async function regularFile(path: string, maxBytes: number) {
  const before = await lstat(path);
  if (!before.isFile() || before.size > maxBytes) throw new Error('Invalid task workspace metadata');
  const file = await open(path, 'r');
  try {
    const current = await file.stat();
    if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino || current.size > maxBytes)
      throw new Error('Task workspace metadata changed');
    const bytes = Buffer.alloc(current.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== current.size) throw new Error('Task workspace metadata changed');
    return bytes.subarray(0, bytesRead).toString('utf8');
  } finally { await file.close(); }
}

class GitFailure extends Error {
  constructor(readonly code?: number | 'ENOENT' | 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    super('Git could not prepare or verify the task workspace');
  }
}

function gitIn(root: string, maxBuffer = limit, timeout = 60_000): Git {
  const disabled = join(root, disabledOptions);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => gitEnvironmentKeys.test(name)));
  Object.assign(env, {
    HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: disabled, GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
  });
  const options = ['-c', `core.hooksPath=${disabled}`, '-c', `core.attributesFile=${disabled}`, '-c', `core.excludesFile=${disabled}`,
    '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false',
    '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'protocol.allow=never'];
  return async (cwd, ...args) => {
    try {
      const { stdout } = await execute('git', ['-C', cwd, '--literal-pathspecs', ...options, ...args], {
        env, encoding: 'utf8', timeout, maxBuffer, windowsHide: true,
      });
      return stdout;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      throw new GitFailure(typeof code === 'number' || code === 'ENOENT' || code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? code : undefined);
    }
  };
}

// Inspect only key names from a regular, local config. An explicit non-repository
// git-dir prevents Git discovery from loading the config before we check includes.
async function assertLocalConfig(git: Git, root: string, common: string, directory = common) {
  const noRepository = join(root, '.unused-git-directory');
  if (await existingPath(noRepository)) throw new Error('Invalid task workspace metadata');
  for (const path of [join(common, 'config'), join(directory, 'config.worktree')]) {
    const info = await existingPath(path);
    if (!info && path === join(directory, 'config.worktree')) continue;
    if (!info?.isFile() || info.size > limit) throw new Error('Invalid local Git configuration');
    const keys = await git(root, `--git-dir=${noRepository}`, 'config', '--file', path,
      '--no-includes', '--null', '--name-only', '--get-regexp', '^(include(if[.].*)?[.]path|filter[.].+[.](clean|process|smudge|required))$')
      .catch(error => { if (error instanceof GitFailure && error.code === 1) return ''; throw error; });
    if (keys.startsWith('include') || keys.includes('\0include')) throw new Error('Task workspaces require a self-contained Git configuration');
    if (keys) throw new Error('Task workspaces do not support repositories with checkout filters');
  }
}

async function linkedGitDirectory(path: string) {
  const marker = outputPath(await regularFile(join(path, '.git'), 32_768));
  if (!marker.startsWith('gitdir: ') || marker.length === 8) throw new Error('Invalid task workspace registration');
  return resolve(path, marker.slice(8));
}

function validSessionId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 300 && !id.includes('\0');
}

/** Local Git worktrees and their durable, host-only conversation associations. */
export class TaskWorkspaces {
  private writing: Promise<unknown> = Promise.resolve();
  private readonly lexicalRoot: string;
  private canonicalRoot?: string;

  constructor(private readonly profile: string) {
    this.lexicalRoot = join(resolve(profile), managedDirectory);
    try { this.canonicalRoot = join(realpathSync(profile), managedDirectory); }
    catch { /* Electron can create its isolated profile after the service is constructed. */ }
  }

  ownsPath(path: string): boolean {
    if (!isAbsolute(path)) return false;
    const target = resolve(path);
    return contains(this.lexicalRoot, target) || this.canonicalRoot !== undefined && contains(this.canonicalRoot, target);
  }

  private async root(create = false, project?: string) {
    const root = join(await realpath(this.profile), managedDirectory);
    if (this.canonicalRoot !== undefined && !same(root, this.canonicalRoot)) throw new Error('Task workspace profile location changed');
    this.canonicalRoot ??= root;
    if (project && (contains(project, root) || contains(root, project)))
      throw new Error('The task workspace directory overlaps the selected project');
    if (create) await mkdir(root, { recursive: true, mode: 0o700 });
    try { await directoryIdentity(root); }
    catch (error) { if (!create && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    return root;
  }

  private async controls(root: string) {
    const disabled = join(root, disabledOptions);
    try { await (await open(disabled, 'wx', 0o600)).close(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await regularFile(disabled, 0);
    return gitIn(root);
  }

  async initializeWorkerProject(project: string, authorize: () => Promise<void>) {
    const git = await this.controls((await this.root(true, project))!);
    await authorize();
    if ((await readdir(project)).length) throw new Error('Project directory is not empty');
    await git(project, 'init', '--template=', '--initial-branch=main', '.');
    await authorize();
    const readme = await open(join(project, 'README.md'), 'wx', 0o600);
    try { await readme.writeFile('# Project\n'); } finally { await readme.close(); }
    await authorize();
    await git(project, 'add', '--', 'README.md');
    await authorize();
    await git(project, '-c', 'user.name=DFSC', '-c', 'user.email=worker@localhost', 'commit', '--no-gpg-sign', '-m', 'Initialize project');
    await authorize();
    await this.projectRevision(project);
  }

  async projectRevision(project: string) {
    await directoryIdentity(project);
    const common = join(project, '.git');
    if (!await existingPath(common)) return 'directory';
    const identity = await directoryIdentity(common);
    if (await existingPath(join(common, 'commondir'))) throw new Error('External Git metadata');
    const root = (await this.root(true, project))!;
    const git = await this.controls(root);
    await assertLocalConfig(git, root, common);
    await assertLocalGitData(project, common);
    const branch = (await git(project, 'symbolic-ref', '--quiet', 'HEAD')).trim();
    const base = (await git(project, 'rev-parse', '--verify', 'HEAD^{commit}')).trim();
    if (!branch.startsWith('refs/heads/') || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(base)
      || await directoryIdentity(common) !== identity) throw new Error('Project repository changed');
    return JSON.stringify([identity, branch, base]);
  }

  async create(project: string, intent?: { id: string; authorize(): Promise<void>; record(base: string): Promise<void> }): Promise<TaskWorkspace> {
    await directoryIdentity(project);
    const common = join(project, '.git');
    const projectGitIdentity = await directoryIdentity(common);
    if (await existingPath(join(common, 'commondir'))) throw new Error('Select a repository with its own local .git directory');
    await assertCanonicalGitWriteDirectories(common);
    const root = (await this.root(true, project))!;
    const git = await this.controls(root);
    await assertLocalConfig(git, root, common);
    await assertLocalGitData(project, common);
    const workingRoot = outputPath(await git(project, 'rev-parse', '--show-toplevel'));
    const gitDirectory = outputPath(await git(project, 'rev-parse', '--absolute-git-dir'));
    const commonDirectory = outputPath(await git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
    if (!same(await realpath(workingRoot), project) || !same(await realpath(gitDirectory), common)
      || !same(await realpath(commonDirectory), common)) throw new Error('Select the root of a local Git repository');
    const base = (await git(project, 'rev-parse', '--verify', 'HEAD^{commit}')).trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(base)) throw new Error('Task workspaces require a Git commit');
    if (await directoryIdentity(common) !== projectGitIdentity) throw new Error('Project repository changed');

    const id = intent?.id ?? randomUUID();
    if (!taskBranch.test(`dfsc-task-${id}`)) throw new Error('Invalid workspace intent');
    const path = join(root, id);
    const branch = `dfsc-task-${id}`;
    if (await existingPath(path)) throw new Error('Task workspace name is already in use');
    try {
      await intent?.record(base);
      await intent?.authorize();
      await git(project, 'worktree', 'add', '--no-checkout', '--no-guess-remote', '--no-track', '-b', branch, path, base);
      const taskGitDirectory = await linkedGitDirectory(path);
      if (!same(dirname(taskGitDirectory), join(common, 'worktrees'))) throw new Error('Invalid task workspace registration');
      const workspace: TaskWorkspace = Object.freeze({ project, path, branch, gitDirectory: taskGitDirectory,
        directoryIdentity: await directoryIdentity(path), gitDirectoryIdentity: await directoryIdentity(taskGitDirectory), projectGitIdentity });
      await this.verifyAt(root, workspace, git);
      const index = await existingPath(join(taskGitDirectory, 'index'));
      if (index || (await readdir(path)).some(name => name !== '.git')) throw new Error('New task workspace contains unexpected files');
      await intent?.authorize();
      await git(path, 'read-tree', '-m', '-u', '--no-sparse-checkout', '--no-recurse-submodules', base);
      await this.verifyAt(root, workspace, git);
      if ((await git(path, 'rev-parse', '--verify', 'HEAD^{commit}')).trim() !== base) throw new Error('New task branch changed');
      return workspace;
    } catch (error) {
      if (await existingPath(path).catch(() => undefined)) {
        const message = error instanceof Error ? error.message : 'Could not create the task workspace';
        throw new Error(`${message}. The task worktree was retained at ${path}`);
      }
      throw error;
    }
  }

  private validWorkspace(root: string, value: unknown): value is TaskWorkspace {
    if (value === null || typeof value !== 'object') return false;
    const workspace = value as Partial<TaskWorkspace>;
    const id = typeof workspace.branch === 'string' && taskBranch.exec(workspace.branch)?.[1];
    if (!id || typeof workspace.path !== 'string' || !same(workspace.path, join(root, id))
      || typeof workspace.project !== 'string' || !local(workspace.project) || !same(resolve(workspace.project), workspace.project)
      || contains(workspace.project, root) || contains(root, workspace.project)
      || typeof workspace.gitDirectory !== 'string' || !local(workspace.gitDirectory)
      || !same(dirname(workspace.gitDirectory), join(workspace.project, '.git', 'worktrees'))) return false;
    return [workspace.directoryIdentity, workspace.gitDirectoryIdentity, workspace.projectGitIdentity]
      .every(identity => typeof identity === 'string' && fileIdentity.test(identity));
  }

  private async verifyRegistration(root: string, workspace: TaskWorkspace) {
    if (!this.validWorkspace(root, workspace)) throw new Error('Invalid task workspace association');
    const { path, project, gitDirectory } = workspace;
    const common = join(project, '.git');
    const marker = join(path, '.git');
    if (await directoryIdentity(path) !== workspace.directoryIdentity
      || await directoryIdentity(common) !== workspace.projectGitIdentity
      || await directoryIdentity(gitDirectory) !== workspace.gitDirectoryIdentity) throw new Error('Task workspace repository changed');
    const backlink = outputPath(await regularFile(join(gitDirectory, 'gitdir'), 32_768));
    const linkedCommon = outputPath(await regularFile(join(gitDirectory, 'commondir'), 32_768));
    if (!same(await linkedGitDirectory(path), gitDirectory) || !same(resolve(gitDirectory, backlink), marker)
      || !same(resolve(gitDirectory, linkedCommon), common) || await existingPath(join(common, 'commondir')))
      throw new Error('Task workspace registration changed');
    return common;
  }

  private async verifyAt(root: string, workspace: TaskWorkspace, git: Git): Promise<void> {
    const { path, project, gitDirectory, branch } = workspace;
    const common = await this.verifyRegistration(root, workspace);
    await assertLocalConfig(git, root, common, gitDirectory);
    await assertLocalGitData(project, common);

    const top = outputPath(await git(path, 'rev-parse', '--show-toplevel'));
    const actualGit = outputPath(await git(path, 'rev-parse', '--absolute-git-dir'));
    const actualCommon = outputPath(await git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
    const ref = (await git(path, 'symbolic-ref', '--quiet', 'HEAD')).trim();
    if (!same(await realpath(top), path) || !same(await realpath(actualGit), gitDirectory)
      || !same(await realpath(actualCommon), common) || ref !== `refs/heads/${branch}`)
      throw new Error('Task workspace checkout changed');
  }

  async verify(workspace: TaskWorkspace): Promise<void> {
    const root = await this.root();
    if (!root) throw new Error('Task workspace is unavailable');
    await regularFile(join(root, disabledOptions), 0);
    await this.verifyAt(root, workspace, gitIn(root));
  }

  async verifyBinding(sessionId: string, workspace: TaskWorkspace) {
    const root = await this.root();
    if (!root) throw new Error('Task workspace is unavailable');
    await this.writing.catch(() => {});
    const binding = (await this.read(root)).find(item => item.sessionId === sessionId);
    if (!binding || !isDeepStrictEqual(binding.workspace, workspace))
      throw new Error('Task workspace binding changed');
    // Hook packets can recheck the durable record and physical registration
    // without spawning Git. Launch and history restore still use verify().
    await this.verifyRegistration(root, workspace);
  }

  async diffGit(workspace: TaskWorkspace): Promise<RepositoryDiffGit> {
    await this.verify(workspace);
    const root = (await this.root())!;
    return async (cwd, args, maxBuffer = 2 * 1024 * 1024) => {
      if (!same(cwd, workspace.path) || await directoryIdentity(cwd) !== workspace.directoryIdentity)
        throw new Error('Task workspace checkout changed');
      return gitIn(root, maxBuffer, 10_000)(cwd, '-c', 'core.pager=cat', ...args);
    };
  }

  private async read(root: string): Promise<Binding[]> {
    const json = await regularFile(join(root, '.session-bindings.json'), limit)
      .catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; });
    if (json === undefined) return [];
    const data: { version?: unknown; bindings?: unknown } | null = JSON.parse(json);
    if (data?.version !== 1 || !Array.isArray(data.bindings)) throw new Error('Invalid task workspace bindings');
    const sessions = new Set<string>();
    const paths = new Set<string>();
    for (const value of data.bindings) {
      if (!value || !validSessionId(value.sessionId) || !this.validWorkspace(root, value.workspace)
        || sessions.has(value.sessionId) || paths.has(key(value.workspace.path))) throw new Error('Invalid task workspace bindings');
      sessions.add(value.sessionId);
      paths.add(key(value.workspace.path));
    }
    return data.bindings;
  }

  async associations(): Promise<ReadonlyMap<string, TaskWorkspace>> {
    const root = await this.root();
    if (!root) return new Map();
    await this.writing.catch(() => {});
    return new Map((await this.read(root)).map(binding => [binding.sessionId, Object.freeze(binding.workspace)]));
  }

  // Negative proof only. Never run worktree prune, modify refs or forget the binding.
  async confirmCheckoutGone(id: string, project: string, path: string, identity: string, current: () => boolean) {
    const workspace = await this.find(id);
    if (!workspace || workspace.branch !== `dfsc-task-${id}` || workspace.project !== project
      || workspace.path !== path || workspace.directoryIdentity !== identity || !current()) return false;
    const root = await this.root();
    if (!root) return false;
    const common = join(project, '.git');
    const absent = async () => {
      if (!current() || await directoryIdentity(common) !== workspace.projectGitIdentity
        || await existingPath(join(common, 'commondir')) || await existingPath(path)) return false;
      await assertCanonicalGitWriteDirectories(common);
      // A loose ref (even a dangling link) or an unsupported ref backend
      // is not negative evidence. Do not follow redirected packed refs.
      if (await existingPath(join(common, 'refs', 'heads', workspace.branch))
        || await existingPath(join(common, 'reftable'))) return false;
      const packed = await existingPath(join(common, 'packed-refs'));
      if (packed && (!packed.isFile() || packed.nlink !== 1)) return false;
      return !await existingPath(workspace.gitDirectory) && current();
    };
    if (!await absent()) return false;
    await regularFile(join(root, disabledOptions), 0);
    const git = gitIn(root, 65536, 3000);
    await assertLocalConfig(git, root, common);
    await assertLocalGitData(project, common);
    if (!await absent()) return false;
    // --exists distinguishes a missing ref (2) from a lookup failure (1).
    // Older Git versions reject the option and must keep the reservation.
    const refAbsent = async () => {
      try {
        await git(project, `--git-dir=${common}`, 'show-ref', '--exists', `refs/heads/${workspace.branch}`);
        return false;
      } catch (error) {
        return error instanceof GitFailure && error.code === 2 && current();
      }
    };
    return await refAbsent() && isDeepStrictEqual(workspace, await this.find(id)) && await absent()
      && await refAbsent() && await absent();
  }

  async find(sessionId: string, cwd?: string): Promise<TaskWorkspace | undefined> {
    if (!validSessionId(sessionId)) return;
    const workspace = (await this.associations()).get(sessionId);
    if (!workspace || cwd !== undefined && (!local(cwd) || !same(cwd, workspace.path)
      || await directoryIdentity(cwd).catch(() => '') !== workspace.directoryIdentity)) return;
    return workspace;
  }

  bind(sessionId: string, workspace: TaskWorkspace, cwd: string): Promise<void> {
    const writing = this.writing.catch(() => {}).then(async () => {
      if (!validSessionId(sessionId) || !local(cwd) || !same(cwd, workspace.path))
        throw new Error('Task workspace does not match the launched session');
      await this.verify(workspace);
      const root = (await this.root())!;
      const bindings = await this.read(root);
      const oldSession = bindings.find(binding => binding.sessionId === sessionId);
      if (oldSession) {
        if (same(oldSession.workspace.path, workspace.path) && oldSession.workspace.branch === workspace.branch
          && oldSession.workspace.directoryIdentity === workspace.directoryIdentity
          && oldSession.workspace.gitDirectoryIdentity === workspace.gitDirectoryIdentity
          && oldSession.workspace.projectGitIdentity === workspace.projectGitIdentity) return;
        throw new Error('The session already belongs to another task workspace');
      }
      if (bindings.some(binding => same(binding.workspace.path, workspace.path)))
        throw new Error('The task workspace already belongs to another session');
      const data = JSON.stringify({ version: 1, bindings: [...bindings, { sessionId, workspace }] }) + '\n';
      if (Buffer.byteLength(data) > limit) throw new Error('The task workspace binding store is full');
      const temporary = join(root, `.bindings-${randomUUID()}.tmp`);
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(data, 'utf8'); await file.sync(); }
      finally { await file.close(); }
      await rename(temporary, join(root, '.session-bindings.json'));
    });
    this.writing = writing;
    return writing;
  }
}
