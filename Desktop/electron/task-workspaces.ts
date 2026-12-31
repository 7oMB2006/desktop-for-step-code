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
const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const limit = 4 * 1024 * 1024;
const disabledOptions = '.git-options-disabled';
const managedDirectory = 'task-worktrees';
const inventoryWorkers = 3;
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
export type TaskWorkspaceInventoryEntry = Readonly<Binding & {
  git: { state: 'ready'; dirty: boolean; uniqueCommits: number } | { state: 'unavailable' };
}>;

export type TaskWorkspaceBaseBranch = Readonly<{ name: string; sha: string }>;
type CreationSelection = TaskWorkspaceBaseBranch | { id: string; authorize(): Promise<void>; record(base: string): Promise<void> };
// Session and worker services share the same repository's Git registration files.
const creating = new Map<string, Promise<TaskWorkspace>>();
export type TaskWorkspaceChoice = Readonly<{ path: string; branch: string; identity: string }>;
export type TaskWorkspaceChoices = { branches: TaskWorkspaceBaseBranch[]; worktrees: TaskWorkspaceChoice[] };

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
async function assertLocalConfigFile(git: Git, root: string, path: string, optional = false) {
  const info = await existingPath(path);
  if (!info && optional) return false;
  if (!info?.isFile() || info.size > limit) throw new Error('Invalid local Git configuration');
  const noRepository = join(root, '.unused-git-directory');
  if (await existingPath(noRepository)) throw new Error('Invalid task workspace metadata');
  const keys = await git(root, `--git-dir=${noRepository}`, 'config', '--file', path,
    '--no-includes', '--null', '--name-only', '--get-regexp', '^(include(if[.].*)?[.]path|filter[.].+[.](clean|process|smudge|required))$')
    .catch(error => { if (error instanceof GitFailure && error.code === 1) return ''; throw error; });
  if (keys.startsWith('include') || keys.includes('\0include')) throw new Error('Task workspaces require a self-contained Git configuration');
  if (keys) throw new Error('Task workspaces do not support repositories with checkout filters');
  return true;
}

async function assertLocalConfig(git: Git, root: string, common: string, directory = common) {
  await assertLocalConfigFile(git, root, join(common, 'config'));
  await assertLocalConfigFile(git, root, join(directory, 'config.worktree'), true);
}

async function linkedGitDirectory(path: string) {
  const marker = outputPath(await regularFile(join(path, '.git'), 32_768));
  if (!marker.startsWith('gitdir: ') || marker.length === 8) throw new Error('Invalid task workspace registration');
  return resolve(path, marker.slice(8));
}

async function checkedBranchCommit(git: Git, project: string, name: string) {
  const ref = `refs/heads/${name}`;
  await git(project, 'check-ref-format', ref);
  const sha = outputPath(await git(project, 'show-ref', '--verify', '--hash', ref));
  const commit = outputPath(await git(project, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`));
  if (!commitId.test(sha) || sha !== commit) throw new Error('The local branch has no Git commit');
  return sha;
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

  private async choiceIdentity(project: string) {
    const projectIdentity = await directoryIdentity(project);
    const common = join(project, '.git');
    const commonIdentity = await directoryIdentity(common);
    if (await existingPath(join(common, 'commondir'))) throw new Error('Select a repository with its own local .git directory');
    await this.root(false, project);
    const registrations = join(common, 'worktrees');
    const registrationIdentity = await existingPath(registrations) ? await directoryIdentity(registrations) : undefined;
    const verifyProject = async () => {
      if (await directoryIdentity(project) !== projectIdentity || await directoryIdentity(common) !== commonIdentity
        || await existingPath(join(common, 'commondir'))
        || registrationIdentity !== undefined && await directoryIdentity(registrations) !== registrationIdentity)
        throw new Error('Project repository changed');
    };
    return { common, registrations, registrationIdentity, projectIdentity, commonIdentity, verifyProject };
  }

  private async choiceRepository(project: string) {
    const identity = await this.choiceIdentity(project);
    const { common } = identity;
    // Unlike create(), this never initializes the task-worktree controls.
    const root = await realpath(this.profile);
    if (await existingPath(join(root, disabledOptions))) await regularFile(join(root, disabledOptions), 0);
    const localGit = gitIn(root, limit, 10_000);
    const git: Git = (cwd, ...args) => localGit(cwd, '--no-replace-objects', ...args);
    await assertLocalConfig(git, root, common);
    await assertLocalGitData(project, common);
    await this.verifyCheckoutPath(git, project, common, common);
    await identity.verifyProject();
    return { root, git, ...identity };
  }

  private async verifyCheckoutPath(git: Git, path: string, directory: string, common: string) {
    // POSIX paths can contain newlines, so use separate Git outputs in that case.
    const paths = [path, directory, common].some(value => value.includes('\n'))
      ? await Promise.all([
        git(path, 'rev-parse', '--show-toplevel').then(outputPath),
        git(path, 'rev-parse', '--absolute-git-dir').then(outputPath),
        git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir').then(outputPath),
      ])
      : outputPath(await git(path, 'rev-parse', '--path-format=absolute', '--show-toplevel',
        '--absolute-git-dir', '--git-common-dir')).split(process.platform === 'win32' ? /\r?\n/u : /\n/u);
    const [top, actualGit, actualCommon] = paths;
    if (paths.length !== 3 || !top || !actualGit || !actualCommon
      || !same(await realpath(top), path) || !same(await realpath(actualGit), directory)
      || !same(await realpath(actualCommon), common)) throw new Error('Select the root of a local Git repository');
  }

  private async choiceRegistration(project: string, repo: Awaited<ReturnType<TaskWorkspaces['choiceIdentity']>>,
    directory: string, expectedPath?: string) {
    const { common, registrations } = repo;
    if (!repo.registrationIdentity || !same(dirname(directory), registrations)) throw new Error('Invalid worktree registration');
    await repo.verifyProject();
    const gitIdentity = await directoryIdentity(directory);
    const backlink = outputPath(await regularFile(join(directory, 'gitdir'), 32_768));
    const marker = resolve(directory, backlink);
    const path = dirname(marker);
    if (!backlink || !same(marker, join(path, '.git')) || expectedPath !== undefined && !same(path, expectedPath)
      || contains(path, project) || contains(common, path) || this.ownsPath(path))
      throw new Error('Invalid worktree path');
    const pathIdentity = await directoryIdentity(path);
    const linkedCommon = outputPath(await regularFile(join(directory, 'commondir'), 32_768));
    if (!same(await linkedGitDirectory(path), directory) || !same(resolve(directory, linkedCommon), common))
      throw new Error('Worktree registration changed');
    const identity = JSON.stringify([key(project), repo.projectIdentity, repo.commonIdentity, repo.registrationIdentity,
      key(path), pathIdentity, key(directory), gitIdentity]);
    return { path, identity };
  }

  private async inspectChoice(project: string, repo: Awaited<ReturnType<TaskWorkspaces['choiceRepository']>>,
    directory: string, expectedPath?: string, allowDetached = false): Promise<Omit<TaskWorkspaceChoice, 'branch'> & { branch?: string }> {
    const { common, git, root } = repo;
    const registration = () => this.choiceRegistration(project, repo, directory, expectedPath);
    const result = await registration();
    await assertLocalConfig(git, root, common, directory);
    await this.verifyCheckoutPath(git, result.path, directory, common);
    const readBranch = () => git(result.path, 'symbolic-ref', '--quiet', 'HEAD').then(outputPath).catch(error => {
      if (allowDetached && error instanceof GitFailure && error.code === 1) return undefined;
      throw error;
    });
    const ref = await readBranch();
    let branch: string | undefined;
    if (ref !== undefined) {
      if (!ref.startsWith('refs/heads/')) throw new Error('The worktree is not on a local branch');
      branch = ref.slice('refs/heads/'.length);
      await checkedBranchCommit(git, project, branch);
    } else if (!commitId.test((await git(result.path, 'rev-parse', '--verify', 'HEAD^{commit}')).trim())) {
      throw new Error('The detached worktree has no Git commit');
    }
    if (await readBranch() !== ref || !isDeepStrictEqual(await registration(), result)) throw new Error('Worktree checkout changed');
    return { ...result, branch };
  }

  private async localHeads(project: string, repo: Awaited<ReturnType<TaskWorkspaces['choiceRepository']>>) {
    const heads = await repo.git(project, 'for-each-ref', '--sort=refname',
      '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(symref)', 'refs/heads');
    const branches: TaskWorkspaceBaseBranch[] = [];
    const branchRefs = new Map<string, string>();
    for (const line of heads.split(/\r?\n/u)) {
      const [ref, sha, type, symref] = line.split('\0');
      if (ref.startsWith('refs/heads/') && type === 'commit' && commitId.test(sha)) {
        const name = ref.slice('refs/heads/'.length);
        branches.push({ name, sha });
        branchRefs.set(ref, symref || ref);
      }
    }
    return { branches, branchRefs };
  }

  // Used only to disambiguate names in local searches. Do not pass a user's
  // chat text to Git, enumerate other checkouts or authorize an operation.
  async hasLocalBranch(project: string, name: string) {
    const repo = await this.choiceRepository(project);
    const { branches } = await this.localHeads(project, repo);
    await repo.verifyProject();
    return branches.some(branch => branch.name === name);
  }

  async choices(project: string): Promise<TaskWorkspaceChoices> {
    const repo = await this.choiceRepository(project);
    const { branches, branchRefs } = await this.localHeads(project, repo);
    const worktrees: TaskWorkspaceChoice[] = [];
    if (repo.registrationIdentity) {
      const entries = await readdir(repo.registrations, { withFileTypes: true });
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(inventoryWorkers, entries.length) }, async () => {
        while (next < entries.length) {
          const entry = entries[next++];
          if (!entry.isDirectory()) continue;
          try {
            const directory = join(repo.registrations, entry.name);
            const result = await this.choiceRegistration(project, repo, directory);
            const config = join(directory, 'config.worktree');
            // Reuse the repository's commit-backed refs without launching Git in each ordinary checkout.
            const readHead = () => regularFile(join(directory, 'HEAD'), 32_768)
              .then(outputPath).then(head => /^ref:[\t ]*(refs\/heads\/[\s\S]+)$/u.exec(head)?.[1]);
            const head = await readHead();
            const ref = head === undefined ? undefined : branchRefs.get(head);
            if (!ref || !ref.startsWith('refs/heads/') || branchRefs.get(ref) !== ref) continue;
            // Check checkout-local configuration before discovery can load it.
            const configured = await assertLocalConfigFile(repo.git, repo.root, config, true);
            if (configured) await this.verifyCheckoutPath(repo.git, result.path, directory, repo.common);
            if (isDeepStrictEqual(await this.choiceRegistration(project, repo, directory, result.path), result)
              && await readHead() === head && configured === Boolean(await existingPath(config)))
              worktrees.push({ ...result, branch: ref.slice('refs/heads/'.length) });
          }
          catch { /* An unavailable or redirected registration is not selectable. */ }
        }
      }));
    }
    await repo.verifyProject();
    worktrees.sort((a, b) => a.path.localeCompare(b.path));
    return { branches, worktrees };
  }

  async verifyChoice(project: string, choice: Pick<TaskWorkspaceChoice, 'path' | 'identity'> & { branch?: string }): Promise<void> {
    try {
      if (!local(choice.path) || this.ownsPath(choice.path)) throw new Error('Invalid worktree path');
      await directoryIdentity(choice.path);
      const repo = await this.choiceRepository(project);
      const directory = await linkedGitDirectory(choice.path);
      const actual = await this.inspectChoice(project, repo, directory, choice.path, choice.branch === undefined);
      if (actual.identity !== choice.identity || choice.branch !== undefined && actual.branch !== choice.branch)
        throw new Error('Worktree checkout changed');
    } catch {
      throw new Error('The selected worktree changed or is no longer available');
    }
  }

  // Read-only recheck for an already admitted session. This proves physical
  // membership only; starting a worker or operating on Git still requires verifyChoice.
  async verifyChoiceBinding(project: string, choice: Pick<TaskWorkspaceChoice, 'path' | 'identity'>) {
    const repo = await this.choiceIdentity(project);
    await directoryIdentity(choice.path);
    const directory = await linkedGitDirectory(choice.path);
    const actual = await this.choiceRegistration(project, repo, directory, choice.path);
    if (actual.identity !== choice.identity) throw new Error('Worktree registration changed');
    await repo.verifyProject();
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

  async projectRevision(project: string, authorizedRoots: readonly string[] = []) {
    await directoryIdentity(project);
    const common = join(project, '.git');
    if (!await existingPath(common)) return 'directory';
    if (authorizedRoots.length && (await lstat(common)).isFile()) {
      // A marker alone cannot authorize reading arbitrary external Git metadata.
      const directory = await linkedGitDirectory(project);
      const root = authorizedRoots.find(path => local(path) && same(dirname(directory), join(path, '.git', 'worktrees')));
      if (!root || !local(directory)) throw new Error('Unknown worktree registration');
      const repo = await this.choiceRepository(root);
      const choice = await this.inspectChoice(root, repo, directory, project);
      if (!choice.branch) throw new Error('Expected a local branch');
      const commit = await checkedBranchCommit(repo.git, root, choice.branch);
      await this.verifyChoice(root, choice);
      return JSON.stringify([choice.identity, choice.branch, commit]);
    }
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

  async create(project: string, selection?: CreationSelection): Promise<TaskWorkspace> {
    const repository = key(project);
    const previous = creating.get(repository);
    const current = (previous ?? Promise.resolve()).catch(() => {}).then(() => this.createVerified(project, selection));
    creating.set(repository, current);
    try { return await current; }
    finally { if (creating.get(repository) === current) creating.delete(repository); }
  }

  private async createVerified(project: string, selection?: CreationSelection): Promise<TaskWorkspace> {
    const intent = selection && 'id' in selection ? selection : undefined;
    const baseBranch = selection && !('id' in selection) ? selection : undefined;
    if (baseBranch && (typeof baseBranch.name !== 'string' || !baseBranch.name || !commitId.test(baseBranch.sha)))
      throw new Error('Invalid task workspace base branch');
    await directoryIdentity(project);
    const common = join(project, '.git');
    const projectGitIdentity = await directoryIdentity(common);
    if (await existingPath(join(common, 'commondir'))) throw new Error('Select a repository with its own local .git directory');
    await assertCanonicalGitWriteDirectories(common);
    const root = (await this.root(true, project))!;
    const localGit = await this.controls(root);
    const git: Git = baseBranch ? (cwd, ...args) => localGit(cwd, '--no-replace-objects', ...args) : localGit;
    await assertLocalConfig(git, root, common);
    await assertLocalGitData(project, common);
    await this.verifyCheckoutPath(git, project, common, common);
    const base = baseBranch
      ? await checkedBranchCommit(git, project, baseBranch.name).catch(() => '')
      : (await git(project, 'rev-parse', '--verify', 'HEAD^{commit}')).trim();
    if (baseBranch && base !== baseBranch.sha) throw new Error('The selected local branch changed or is no longer available');
    if (!commitId.test(base)) throw new Error('Task workspaces require a Git commit');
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

  async inventory(project: string): Promise<TaskWorkspaceInventoryEntry[]> {
    const root = await this.root();
    if (!root) return [];
    await this.writing.catch(() => {});
    const bindings = (await this.read(root)).filter(({ workspace }) => same(project, workspace.project));
    if (!bindings.length) return [];

    const entries: TaskWorkspaceInventoryEntry[] = bindings.map(binding => ({ ...binding, git: { state: 'unavailable' } }));
    const git = gitIn(root, limit, 10_000);
    const source = bindings[0].workspace.project;
    const common = join(source, '.git');
    let base: string;
    let projectGitIdentity: string;
    try {
      await regularFile(join(root, disabledOptions), 0);
      await directoryIdentity(source);
      projectGitIdentity = await directoryIdentity(common);
      if (!bindings.some(({ workspace }) => workspace.projectGitIdentity === projectGitIdentity)
        || await existingPath(join(common, 'commondir'))) return entries;
      await assertLocalConfig(git, root, common);
      await assertLocalGitData(source, common);
      base = (await git(source, `--git-dir=${common}`, `--work-tree=${source}`, 'rev-parse', '--verify', 'HEAD^{commit}')).trim();
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(base) || await directoryIdentity(common) !== projectGitIdentity) return entries;
    } catch { return entries; }

    let next = 0;
    await Promise.all(Array.from({ length: Math.min(inventoryWorkers, entries.length) }, async () => {
      while (next < bindings.length) {
        const index = next++;
        const binding = bindings[index];
        if (binding.workspace.projectGitIdentity !== projectGitIdentity) continue;
        try {
          await this.verifyAt(root, binding.workspace, git);
          const { path } = binding.workspace;
          // Skip submodule worktrees; the cached diff still checks staged parent gitlinks.
          const status = await git(path, 'status', '--porcelain=v1', '-z', '--untracked-files=normal',
            '--ignore-submodules=all', '--no-renames', '--no-show-stash');
          const dirty = status.length > 0 || await git(path, 'diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv',
            '--no-renames', '--ignore-submodules=dirty', 'HEAD', '--').then(() => false, error => {
            if (error instanceof GitFailure && error.code === 1) return true;
            throw error;
          });
          const count = (await git(path, 'rev-list', '--count', `${base}..HEAD`, '--')).trim();
          const uniqueCommits = Number(count);
          if (/^\d+$/u.test(count) && Number.isSafeInteger(uniqueCommits))
            entries[index] = { ...binding, git: { state: 'ready', dirty, uniqueCommits } };
        } catch { /* Keep the recorded association visible when its repository cannot be queried. */ }
      }
    }));
    return entries;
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
