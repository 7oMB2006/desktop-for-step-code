import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repositoryLocation } from './repository-status';
import type { GitHubAuthor } from '../src/github-contract';
import type { RepositoryStatusEntry, RepositoryStatusGroup } from '../src/contracts';
import type {
  GitWorkbenchApproval, GitWorkbenchDetails, GitWorkbenchDiff, GitWorkbenchOperation, GitWorkbenchResult,
} from '../src/git-workbench-contracts';
import {
  applyTextHunk, assertNoSequencer, branches, commandFailed, commandInterrupted, configAll, currentIndex, describeRemote, digest,
  displayRemoteUrl, git, gitBytes, GitWorkbenchError, groupPatch, lockIndex, lockRemoteConfig, oidPattern, pathsFor, readyRepository,
  remoteNames, remoteUrls, statusEntry, temporaryIndex, treePatch, updateDetachedHead, upstreamTarget, worktrees, type ReadyRepository,
} from './git-workbench-repo';

type IndexOperation = Extract<GitWorkbenchOperation, { path: string }>;
type BranchOperation = Extract<GitWorkbenchOperation, { branch: string }>;
type RemoteOperation = Extract<GitWorkbenchOperation, { remote: string }>;
type VerifyContext = () => boolean | Promise<boolean>;
type CommitPreview = NonNullable<GitWorkbenchApproval['commit']>;
type CommitInstruction = {
  approval: CommitPreview;
  base: string;
  fingerprint: string;
  signed: boolean;
};
type RemoteInstruction = { url: string; trackingRef?: string; ref?: string; mappings: FetchMapping[]; fingerprint: string };
type FetchMapping = { source: string; destination?: string; force: boolean };
type IndexInstruction = { candidate: Buffer; fingerprint: string };

type Pending = {
  binding?: { login: string; author?: GitHubAuthor };
  resolveBinding?: () => Promise<{ login: string; author?: GitHubAuthor }>;
  approval: GitWorkbenchApproval;
  expires: number;
  repo: string;
  fingerprint: string;
  commit?: CommitInstruction;
};

const approvalLifetime = 5 * 60_000;
const changed = 'The worktree, index, or Git target changed. Refresh and confirm the updated preview.';
const indexKinds = new Set(['stage-file', 'unstage-file', 'stage-hunk', 'unstage-hunk']);
const remoteKinds = new Set(['fetch', 'pull', 'push']);
const groups = new Set<RepositoryStatusGroup>(['staged', 'unstaged', 'untracked', 'conflicts']);

function indexOperation(operation: GitWorkbenchOperation): operation is IndexOperation {
  return indexKinds.has(operation.kind);
}

function remoteOperation(operation: GitWorkbenchOperation): operation is RemoteOperation {
  return remoteKinds.has(operation.kind);
}

function gitPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0');
}

function parseRequest(value: GitWorkbenchOperation): GitWorkbenchOperation {
  if (!value || typeof value !== 'object') throw new GitWorkbenchError('Invalid Git operation.');
  switch (value.kind) {
    case 'stage-file':
    case 'unstage-file':
      if (gitPath(value.path)) return { kind: value.kind, path: value.path };
      break;
    case 'stage-hunk':
    case 'unstage-hunk':
      if (gitPath(value.path) && typeof value.hunkId === 'string' && /^[0-9a-f]{64}$/.test(value.hunkId)) {
        return { kind: value.kind, path: value.path, hunkId: value.hunkId };
      }
      break;
    case 'commit':
      if (typeof value.message === 'string' && value.message.trim() && value.message.length <= 64_000 && !value.message.includes('\0')) {
        return { kind: value.kind, message: value.message.replace(/\r\n/g, '\n').trimEnd() + '\n' };
      }
      throw new GitWorkbenchError('Enter a Git commit message before reviewing the staged changes.');
    case 'create-branch':
    case 'switch-branch':
      if (typeof value.branch === 'string') return { kind: value.kind, branch: value.branch };
      break;
    case 'fetch':
    case 'pull':
    case 'push':
      if (typeof value.remote === 'string' && (value.branch === undefined || value.kind !== 'fetch' && typeof value.branch === 'string')) {
        return { kind: value.kind, remote: value.remote, branch: value.branch };
      }
  }
  throw new GitWorkbenchError('Invalid Git operation.');
}

function fingerprint(repo: ReadyRepository, ...fields: (string | Buffer)[]): string {
  return digest(repo.identity, repo.head ?? '', repo.branch ?? '', ...fields);
}

function validateGitName(value: string) {
  return value.length > 0 && value.length <= 256 && !value.startsWith('-') && !/[\s\u0000-\u001f\u007f]/.test(value);
}

async function assertBranchName(root: string, name: string): Promise<void> {
  if (validateGitName(name)) {
    try {
      if ((await git(root, ['check-ref-format', '--branch', name])).trimEnd() === name) return;
    } catch (error) { if (!commandFailed(error)) throw error; }
  }
  throw new GitWorkbenchError('The branch name is invalid. Enter a valid Git branch name.');
}

async function readIndexEntries(root: string, index: string): Promise<Map<string, string>> {
  const records = (await git(root, ['ls-files', '--stage', '-z'], { index })).split('\0');
  const result = new Map<string, string>();
  for (const row of records) {
    if (!row) continue;
    const tab = row.indexOf('\t');
    if (tab < 0) throw new GitWorkbenchError('Git returned an invalid index entry.');
    const path = row.slice(tab + 1);
    result.set(path, `${result.get(path) ?? ''}${row.slice(0, tab)}\n`);
  }
  return result;
}

function indexEntryFor(repo: ReadyRepository, operation: IndexOperation): { group: RepositoryStatusGroup; entry: RepositoryStatusEntry } {
  const group = operation.kind.startsWith('unstage') ? 'staged'
    : operation.kind === 'stage-hunk' ? 'unstaged'
    : (['unstaged', 'untracked', 'conflicts'] as const).find(candidate => repo[candidate].some(file => file.path === operation.path))
      ?? 'unstaged';
  return { group, entry: statusEntry(repo, group, operation.path) };
}

async function indexInstruction(repo: ReadyRepository, operation: IndexOperation): Promise<IndexInstruction> {
  const indexContents = await currentIndex(repo);
  const { group, entry } = indexEntryFor(repo, operation);
  const allowedPaths = pathsFor(entry);
  return temporaryIndex(indexContents, async index => {
    const previous = await readIndexEntries(repo.root, index);
    const options = { index };
    let patchIdentity = '';
    if ('hunkId' in operation) {
      const patch = await groupPatch(repo, group, entry, index);
      const part = patch.parts.find(hunk => hunk.id === operation.hunkId);
      if (!part) throw new GitWorkbenchError('This text hunk changed or can no longer be applied safely. Refresh the diff.');
      patchIdentity = digest(patch.raw);
      const staged = /^(100(?:644|755)) ([0-9a-f]{40}|[0-9a-f]{64}) 0\n$/.exec(previous.get(entry.path) ?? '');
      if (!staged) throw new GitWorkbenchError('This text hunk needs a single regular index file. Use the file action.');
      const [, mode, oid] = staged;
      // Match the hunk at its exact line in the immutable index blob. git apply
      // can relocate context when an earlier omitted hunk changed line counts.
      const source = await git(repo.root, ['cat-file', 'blob', oid]).catch(error => {
        if (commandFailed(error, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) {
          throw new GitWorkbenchError('This index file is too large for a text hunk. Use the file action.');
        }
        throw error;
      });
      const content = applyTextHunk(source, part, operation.kind === 'unstage-hunk');
      const blob = (await git(repo.root, ['hash-object', '-w', '--stdin'], { input: content })).trim();
      if (!oidPattern.test(blob)) throw new GitWorkbenchError('Git returned an invalid staged object.');
      await git(repo.root, ['update-index', '--cacheinfo', `${mode},${blob},${entry.path}`], options);
    } else if (operation.kind === 'stage-file') {
      await git(repo.root, ['add', '--', ...allowedPaths], options);
    } else if (repo.head) {
      await git(repo.root, ['reset', '--quiet', repo.head, '--', ...allowedPaths], options);
    } else {
      await git(repo.root, ['rm', '--quiet', '--force', '--cached', '--ignore-unmatch', '--', ...allowedPaths], options);
    }
    const next = await readIndexEntries(repo.root, index);
    for (const path of new Set([...previous.keys(), ...next.keys()])) {
      if (previous.get(path) !== next.get(path) && !allowedPaths.includes(path)) {
        throw new GitWorkbenchError('Git would also change another index path. Use Git directly for this selection.');
      }
    }
    if (allowedPaths.every(path => previous.get(path) === next.get(path))) {
      throw new GitWorkbenchError('This selection no longer changes the index. Refresh the workbench.');
    }
    const candidate = await readFile(index);
    const selectedEntries = JSON.stringify(allowedPaths.map(path => [path, next.get(path) ?? null]));
    return { candidate, fingerprint: fingerprint(repo, indexContents ?? '', patchIdentity, JSON.stringify(entry), selectedEntries) };
  });
}

async function identityLine(root: string, variant: 'AUTHOR' | 'COMMITTER', author?: GitHubAuthor): Promise<string> {
  try {
    const value = (await git(root, ['var', `GIT_${variant}_IDENT`], { author })).trimEnd();
    const result = /^(.* <[^<>\r\n]+>) \d+ [+-]\d{4}$/.exec(value)?.[1];
    if (result) return result;
  } catch (error) { if (!commandFailed(error)) throw error; }
  throw new GitWorkbenchError('Configure the Git commit author and committer identity before committing.');
}

async function signCommit(root: string): Promise<boolean> {
  try {
    return (await git(root, ['config', '--type=bool', '--get', 'commit.gpgSign'])).trim() === 'true';
  } catch (error) {
    if (commandFailed(error, 1)) return false;
    throw error;
  }
}

async function commitFiles(root: string, base: string, tree: string): Promise<RepositoryStatusEntry[]> {
  const data = await git(root, ['diff', '--name-status', '-z', '--find-renames', '--no-ext-diff', '--no-textconv',
    '--ignore-submodules=none', base, tree, '--']);
  const fields = data.split('\0').slice(0, -1);
  const files: RepositoryStatusEntry[] = [];
  for (let index = 0; index < fields.length;) {
    const code = fields[index++][0];
    const first = fields[index++];
    const rename = code === 'R' || code === 'C';
    const path = rename ? fields[index++] : first;
    if (!'ACDMRT'.includes(code) || !first || !path) throw new GitWorkbenchError('Git returned an invalid staged path.');
    files.push(rename ? { path, originalPath: first, code } : { path, code });
  }
  return files;
}

async function commitInstruction(repo: ReadyRepository, profile?: GitHubAuthor): Promise<CommitInstruction> {
  if (repo.conflicts.length) throw new GitWorkbenchError('Resolve Git conflicts before committing.');
  await assertNoSequencer(repo);
  const index = await currentIndex(repo);
  if (!index) throw new GitWorkbenchError('Stage changes before committing.');
  const [tree, base, author, committer, signed] = await Promise.all([
    temporaryIndex(index, async path => (await git(repo.root, ['write-tree'], { index: path })).trim()),
    repo.head ?? git(repo.root, ['mktree'], { input: '' }).then(result => result.trim()),
    identityLine(repo.root, 'AUTHOR', profile), identityLine(repo.root, 'COMMITTER', profile), signCommit(repo.root),
  ]);
  if (!oidPattern.test(tree) || !oidPattern.test(base)) throw new GitWorkbenchError('Git returned an invalid commit preview.');
  const files = await commitFiles(repo.root, base, tree);
  if (!files.length) throw new GitWorkbenchError('Stage changes before committing.');
  const signSettings = signed
    ? await Promise.all(['user.signingKey', 'gpg.format', 'gpg.program', 'gpg.openpgp.program', 'gpg.x509.program', 'gpg.ssh.program']
      .map(key => configAll(repo.root, key))) : [];
  return {
    approval: { tree, head: repo.head, branch: repo.branch, author, committer, files },
    base, signed,
    fingerprint: fingerprint(repo, index, tree, base, author, committer, JSON.stringify(signSettings), String(signed)),
  };
}

async function hook(root: string, author: GitHubAuthor | undefined, name: string, ...args: string[]) {
  try {
    await git(root, ['hook', 'run', '--ignore-missing', name, ...(args.length ? ['--', ...args] : [])], { author });
  } catch (error) {
    if (!commandFailed(error)) throw error;
    throw new GitWorkbenchError(`Git’s ${name} hook stopped this commit. Review the repository hook before retrying.`);
  }
}

async function assertCurrentContext(verify?: VerifyContext) {
  if (verify && !await verify()) throw new GitWorkbenchError('The selected project, session, or worktree changed. Open the workbench again.');
}

async function exactCommit(repo: ReadyRepository, message: string, expected: string, verify?: VerifyContext, author?: GitHubAuthor): Promise<string> {
  const commit = await lockIndex(repo, async () => {
    const live = await readyRepository(repo.root);
    const prepared = await commitInstruction(live, author);
    if (prepared.fingerprint !== expected) throw new GitWorkbenchError(changed);
    return temporaryIndex(null, async (_index, dir) => {
      const messageFile = join(dir, 'COMMIT_EDITMSG');
      await writeFile(messageFile, message, { mode: 0o600 });
      // The real index is locked while hooks inspect it. A hook that wants to
      // stage new content must run outside this exact-index approval.
      await hook(live.root, author, 'pre-commit');
      await hook(live.root, author, 'prepare-commit-msg', messageFile, 'message');
      await hook(live.root, author, 'commit-msg', messageFile);
      if (!(await readFile(messageFile)).equals(Buffer.from(message))) {
        throw new GitWorkbenchError('A Git hook changed the commit message. Review the repository hook or submit the required message.');
      }
      const checked = await commitInstruction(await readyRepository(repo.root), author);
      if (checked.fingerprint !== expected) throw new GitWorkbenchError(changed);
      await assertCurrentContext(verify);
      const { tree, head, branch } = checked.approval;
      const args = ['commit-tree', tree, ...(head ? ['-p', head] : []), ...(checked.signed ? ['-S'] : []), '-F', '-'];
      const next = (await git(repo.root, args, { input: message, author })).trim();
      if (!oidPattern.test(next)) throw new GitWorkbenchError('Git returned an invalid commit ID.');
      const description = `commit${head ? '' : ' (initial)'}: ${message.split('\n')[0]}`;
      const verifyRef = async () => {
        const current = await readyRepository(repo.root);
        if (current.head !== head || current.branch !== branch || current.identity !== live.identity) throw new GitWorkbenchError(changed);
      };
      await assertCurrentContext(verify);
      if (branch) {
        await verifyRef();
        await git(repo.root, ['update-ref', '--no-deref', '-m', description, `refs/heads/${branch}`, next, head ?? '0'.repeat(next.length)], { author });
      } else if (head) {
        await updateDetachedHead(repo.root, head, next, description, verifyRef, author);
      } else {
        throw new GitWorkbenchError('The detached HEAD has no commit to update.');
      }
      return next;
    });
  });
  try { await hook(repo.root, author, 'post-commit'); } catch { /* Git ignores post-commit hook failures after updating HEAD. */ }
  return commit;
}

function assertCleanForCheckout(repo: ReadyRepository) {
  if (repo.staged.length || repo.unstaged.length || repo.conflicts.length) {
    throw new GitWorkbenchError('This operation needs a worktree without staged changes, unstaged changes, or conflicts.');
  }
}

async function branchFingerprint(repo: ReadyRepository, operation: BranchOperation): Promise<string> {
  await assertBranchName(repo.root, operation.branch);
  if (!repo.head) throw new GitWorkbenchError('Create the first commit before creating or switching branches.');
  await assertNoSequencer(repo);
  const localBranches = await branches(repo.root, await worktrees(repo.root));
  const existing = localBranches.find(branch => branch.name === operation.branch);
  if (operation.kind === 'create-branch' && existing) throw new GitWorkbenchError('A local branch already uses this name.');
  if (operation.kind === 'switch-branch') {
    assertCleanForCheckout(repo);
    if (!existing) throw new GitWorkbenchError('The selected local branch no longer exists.');
    if (repo.branch === operation.branch) throw new GitWorkbenchError('This branch is already checked out here.');
    if (existing.checkedOutAt) throw new GitWorkbenchError('This branch is checked out in another worktree.');
  }
  return fingerprint(repo, operation.branch, existing?.sha ?? '');
}

async function remoteInstruction(repo: ReadyRepository, operation: RemoteOperation): Promise<RemoteInstruction> {
  const push = operation.kind === 'push';
  const pull = operation.kind === 'pull';
  const names = await remoteNames(repo.root);
  if (!validateGitName(operation.remote) || !names.includes(operation.remote)) {
    throw new GitWorkbenchError('Select a configured Git remote.');
  }
  try { await git(repo.root, ['check-ref-format', `refs/remotes/${operation.remote}/HEAD`]); }
  catch (error) {
    if (!commandFailed(error)) throw error;
    throw new GitWorkbenchError('This Git remote uses a name that cannot safely identify its tracking branches.');
  }
  const normalizedRemote = operation.remote.normalize('NFC').toLowerCase();
  if (names.some(name => {
    if (name === operation.remote) return false;
    const normalizedName = name.normalize('NFC').toLowerCase();
    return normalizedName === normalizedRemote || normalizedName.startsWith(`${normalizedRemote}/`) || normalizedRemote.startsWith(`${normalizedName}/`);
  })) {
    throw new GitWorkbenchError('Two configured Git remotes share tracking branch paths. Use distinct remote names to sync.');
  }
  const urls = await remoteUrls(repo.root, operation.remote, push);
  if (urls.length !== 1 || !urls[0]) throw new GitWorkbenchError('This action needs a remote with one unambiguous Git URL.');
  const [url] = urls;
  if (url.startsWith('-') || /[\u0000-\u001f\u007f]/.test(url) || /^[A-Za-z][\w+.-]*::/.test(url)
    || /^([A-Za-z][\w+.-]*):\/\//.test(url) && !/^(?:ssh|https?|git|file):\/\//i.test(url)) {
    throw new GitWorkbenchError('This remote uses an unsupported Git transport.');
  }

  const fetchRefspecs = await configAll(repo.root, `remote.${operation.remote}.fetch`);
  // Fetch and push can move remote-tracking refs. Refuse configured destinations that
  // could replace local branches, tags, or refs belonging to another remote.
  const prefix = `refs/remotes/${operation.remote}/`;
  const mappings: FetchMapping[] = [];
  for (const refspec of fetchRefspecs) {
    const [source, destination, extra] = refspec.replace(/^\+/, '').split(':');
    if (source.startsWith('^refs/heads/') && destination === undefined) {
      mappings.push({ source: source.slice(1), force: false });
    } else if (extra !== undefined || !source.startsWith('refs/heads/') || !destination?.startsWith(prefix)
      || source.split('*').length > 2 || destination.split('*').length !== source.split('*').length) {
      throw new GitWorkbenchError('This remote’s configured fetch mapping can update refs outside its tracking branches.');
    } else {
      mappings.push({ source, destination, force: refspec.startsWith('+') });
    }
  }
  let trackingRef: string | undefined;
  let ref: string | undefined;
  if (pull) {
    assertCleanForCheckout(repo);
    await assertNoSequencer(repo);
    const upstream = await upstreamTarget(repo);
    if (!repo.head || !upstream || upstream.remote !== operation.remote
      || operation.branch !== undefined && upstream.branch !== operation.branch || !upstream.trackingRef.startsWith(prefix)) {
      throw new GitWorkbenchError('Select the configured upstream remote and branch before pulling.');
    }
    trackingRef = upstream.trackingRef;
    ref = `refs/heads/${upstream.branch}`;
  }
  if (push) {
    if (!repo.head || !repo.branch) throw new GitWorkbenchError('Check out a local branch with a commit before pushing.');
    if (!operation.branch) throw new GitWorkbenchError('Enter the exact remote branch to push.');
    await assertBranchName(repo.root, operation.branch);
    ref = `refs/heads/${operation.branch}`;
  }
  const processSettings = await Promise.all([
    configAll(repo.root, `remote.${operation.remote}.${push ? 'receivepack' : 'uploadpack'}`),
    push ? configAll(repo.root, 'push.pushOption') : configAll(repo.root, 'fetch.bundleURI'),
    configAll(repo.root, `remote.${operation.remote}.vcs`),
    ...(pull ? [configAll(repo.root, `branch.${repo.branch}.mergeOptions`)] : []),
  ]);
  if (processSettings[0].length || processSettings[2].length) throw new GitWorkbenchError('This remote uses a custom Git transfer command.');
  if (!push && processSettings[1].length) throw new GitWorkbenchError('This fetch has a configured bundle URL outside the approved remote.');
  return { url, trackingRef, ref, mappings, fingerprint: fingerprint(repo, operation.remote, url, ref ?? '', trackingRef ?? '',
    JSON.stringify(fetchRefspecs), JSON.stringify(processSettings)) };
}

const fetchFlags = ['--atomic', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', '--no-recurse-submodules', '--no-prune', '--no-prune-tags'];

function mapTrackingRefs(ref: string, mappings: FetchMapping[]) {
  function match(pattern: string) {
    const [prefix, suffix] = pattern.split('*');
    if (suffix === undefined) return ref === prefix ? '' : undefined;
    if (ref.startsWith(prefix) && ref.endsWith(suffix) && ref.length >= prefix.length + suffix.length) {
      return ref.slice(prefix.length, ref.length - suffix.length);
    }
  }
  if (mappings.some(mapping => !mapping.destination && match(mapping.source) !== undefined)) return [];
  return mappings.flatMap(({ source, destination, force }) => {
    const branch = match(source);
    return destination && branch !== undefined ? [{ ref: destination.replace('*', () => branch), force }] : [];
  });
}

async function assertDirectTrackingRefs(root: string, destinations: string[]) {
  const direct = new Set((await git(root, ['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/remotes/']))
    .split('\n').filter(row => row.endsWith('\0')).map(row => row.slice(0, -1)));
  const remaining = [...new Set(destinations.filter(ref => !direct.has(ref)))];
  // for-each-ref omits dangling symrefs, so check unknown names directly.
  for (let start = 0; start < remaining.length; start += 16) {
    await Promise.all(remaining.slice(start, start + 16).map(async ref => {
      try { await git(root, ['symbolic-ref', '--quiet', '--no-recurse', ref]); }
      catch (error) {
        if (commandFailed(error, 1)) return;
        throw error;
      }
      throw new GitWorkbenchError('An affected Git tracking ref is symbolic. Fix that tracking ref before syncing.');
    }));
  }
}

function pinnedRemoteConfig(name: string, url: string): [string, string][] {
  // Use Git's empty-URL reset and a one-hop rewrite keyed by a new opaque
  // name. This keeps the real remote name for transport config and hooks and
  // pins the endpoint without putting a potentially private URL in process args.
  const alias = `dfsc-approved-${randomUUID()}`;
  const config: [string, string][] = [[`remote.${name}.url`, ''], [`remote.${name}.url`, alias], [`remote.${name}.pushurl`, ''],
    [`remote.${name}.pushurl`, alias], [`url.${url}.insteadOf`, alias], [`remote.${name}.mirror`, 'false'],
    ['http.followRedirects', 'false']];
  // Git prioritizes matching URL-specific HTTP options over the general one.
  if (/^https?:\/\//i.test(url)) config.push([`http.${url}.followRedirects`, 'false']);
  return config;
}

async function performRemote(repo: ReadyRepository, operation: RemoteOperation, expected: string, verify?: VerifyContext) {
  await assertCurrentContext(verify);
  const fetched = await lockRemoteConfig(repo, async () => {
    const current = await readyRepository(repo.root);
    const prepared = await remoteInstruction(current, operation);
    if (prepared.fingerprint !== expected) throw new GitWorkbenchError(changed);
    const options = { network: true, config: pinnedRemoteConfig(operation.remote, prepared.url) };
    const verifyDispatch = async () => {
      const live = await readyRepository(repo.root);
      if ((await remoteInstruction(live, operation)).fingerprint !== expected) throw new GitWorkbenchError(changed);
      await assertCurrentContext(verify);
    };
    try {
      if (operation.kind === 'push') {
        const ref = prepared.ref!;
        await assertDirectTrackingRefs(repo.root, mapTrackingRefs(ref, prepared.mappings.filter(mapping => mapping.destination))
          .map(mapping => mapping.ref));
        await verifyDispatch();
        await gitBytes(repo.root, ['push', '--porcelain', '--no-force', '--no-follow-tags', '--recurse-submodules=no',
          '--receive-pack=git-receive-pack', '--', operation.remote, `${repo.head}:${ref}`], options);
        return;
      }
      const selected = prepared.ref ?? 'refs/heads/*';
      const upstream = await git(repo.root, ['ls-remote', '--refs', '--', operation.remote, selected], options);
      const heads = upstream.split('\n').filter(Boolean).map(row => row.split('\t'))
        .filter(([oid, ref]) => oidPattern.test(oid) && ref?.startsWith('refs/heads/'));
      const target = prepared.trackingRef;
      const pullHead = target ? heads.find(([, ref]) => ref === selected)?.[0] : undefined;
      if (target && !pullHead) throw new GitWorkbenchError('The remote did not advertise the configured upstream branch.');
      const updates = target && pullHead ? [{ source: pullHead, target, force: true }]
        : heads.flatMap(([, source]) => mapTrackingRefs(source, prepared.mappings).map(mapping => ({ source, target: mapping.ref, force: mapping.force })));
      await assertDirectTrackingRefs(repo.root, updates.map(update => update.target));
      const input = updates.length ? updates.map(update => `${update.force ? '+' : ''}${update.source}:${update.target}`).join('\n') + '\n' : 'HEAD\n';
      await verifyDispatch();
      await gitBytes(repo.root, ['fetch', ...fetchFlags, '--refmap=', '--stdin', '--upload-pack=git-upload-pack', '--', operation.remote], {
        ...options, input,
      });
      return pullHead;
    } catch (error) {
      if (!commandFailed(error)) throw error;
      if (operation.kind === 'push') {
        throw new GitWorkbenchError(commandInterrupted(error)
          ? 'The Git push was interrupted. Verify the remote branch before trying again.'
          : 'Git could not complete the push. Verify remote access and that the push is a fast-forward before trying again.');
      }
      throw new GitWorkbenchError('Git could not fetch this remote. Verify its URL, credentials, and availability.');
    }
  });
  if (operation.kind !== 'pull') return;
  await assertCurrentContext(verify);
  const refreshed = await readyRepository(repo.root);
  const target = await remoteInstruction(refreshed, operation);
  if (target.fingerprint !== expected || target.trackingRef === undefined) throw new GitWorkbenchError(changed);
  const next = (await git(repo.root, ['rev-parse', '--verify', `${target.trackingRef}^{commit}`])).trim();
  if (next !== fetched || !repo.head) throw new GitWorkbenchError('The fetched upstream commit changed. Refresh before pulling again.');
  try {
    await git(repo.root, ['merge-base', '--is-ancestor', repo.head, next]);
  } catch (error) {
    if (!commandFailed(error, 1)) throw error;
    throw new GitWorkbenchError('This branch cannot be fast-forwarded to its upstream. Fetch completed; the local branch was not changed.');
  }
  await assertCurrentContext(verify);
  await assertNoSequencer(refreshed);
  const [live, tracked] = await Promise.all([
    readyRepository(repo.root), git(repo.root, ['rev-parse', '--verify', `${target.trackingRef}^{commit}`]).then(value => value.trim()),
  ]);
  if (fingerprint(live) !== fingerprint(repo) || tracked !== next) throw new GitWorkbenchError(changed);
  assertCleanForCheckout(live);
  await assertCurrentContext(verify);
  await git(repo.root, ['-c', 'submodule.recurse=false', 'merge', '--ff-only', '--no-squash', '--no-autostash',
    '--no-edit', '--no-overwrite-ignore', next]);
  if ((await git(repo.root, ['rev-parse', '--verify', 'HEAD'])).trim() !== next) {
    throw new GitWorkbenchError('Git did not move HEAD to the fetched commit. Refresh the workbench before retrying.');
  }
}

function titleFor(operation: GitWorkbenchOperation): string {
  return ({
    'stage-file': 'Stage file', 'unstage-file': 'Unstage file', 'stage-hunk': 'Stage text hunk', 'unstage-hunk': 'Unstage text hunk',
    commit: 'Commit staged changes', 'create-branch': 'Create branch', 'switch-branch': 'Switch branch',
    fetch: 'Fetch remote', pull: 'Fast-forward pull', push: 'Push branch',
  })[operation.kind];
}

function location(repo: ReadyRepository): string {
  return `${repo.root}\n${repo.branch ?? 'Detached HEAD'} · ${repo.head?.slice(0, 12) ?? 'No commits yet'}`;
}

function guard<T>(action: () => Promise<T>): Promise<T> {
  return action().catch(error => {
    if (error instanceof GitWorkbenchError) throw error;
    throw new GitWorkbenchError('Git could not complete the operation. Refresh the workbench and check for concurrent Git activity.');
  });
}

export class GitWorkbenchService {
  private pending = new Map<string, Pending>();
  private running = new Map<string, Promise<void>>();

  private async coordinated<T>(keys: string[], run: () => Promise<T>): Promise<T> {
    const waiting = keys.flatMap(key => this.running.get(key) ?? []);
    let done!: () => void;
    const held = new Promise<void>(resolve => { done = resolve; });
    for (const key of keys) this.running.set(key, held);
    try {
      await Promise.all(waiting);
      return await run();
    } finally {
      done();
      for (const key of keys) if (this.running.get(key) === held) this.running.delete(key);
    }
  }

  private approval(cwd: string, id: string): Pending {
    const pending = this.pending.get(id);
    if (!pending || pending.expires < Date.now()) {
      this.pending.delete(id);
      throw new GitWorkbenchError('This Git approval expired. Review the operation again.');
    }
    if (!cwd) throw new GitWorkbenchError('No Git worktree is selected.');
    return pending;
  }

  details(cwd: string): Promise<GitWorkbenchDetails> {
    return guard(async () => {
      const repo = await repositoryLocation(cwd);
      if (repo.state !== 'ready') throw new GitWorkbenchError('The Git worktree could not be read.');
      const unavailable: NonNullable<GitWorkbenchDetails['unavailable']> = [];
      const trees = await worktrees(repo.root).catch(() => { unavailable.push('worktrees'); return []; });
      const branch = trees.find(tree => tree.path === repo.root)?.branch ?? null;
      const readRemotes = async () => {
        const [names, tracking] = await Promise.allSettled([remoteNames(repo.root), upstreamTarget({ root: repo.root, branch })]);
        if (names.status === 'rejected') throw names.reason;
        if (tracking.status === 'rejected') throw tracking.reason;
        const upstream = tracking.value;
        const results = await Promise.allSettled(names.value.map(name => describeRemote(repo.root, name)));
        const remotes = results.map(result => {
          if (result.status === 'rejected') throw result.reason;
          return result.value;
        });
        return { remotes, upstream: upstream && { remote: upstream.remote, branch: upstream.branch } };
      };
      const [localBranches, remoteInfo] = await Promise.all([
        branches(repo.root, trees).catch(() => { unavailable.push('branches'); return []; }),
        readRemotes().catch(() => { unavailable.push('remotes'); return { remotes: [] }; }),
      ]);
      return { root: repo.root, commonDir: repo.commonDir, worktrees: trees, branches: localBranches,
        ...remoteInfo, ...(unavailable.length ? { unavailable } : {}) };
    });
  }

  diff(cwd: string, group: RepositoryStatusGroup, path: string): Promise<GitWorkbenchDiff> {
    return guard(async () => {
      if (!groups.has(group) || !gitPath(path)) throw new GitWorkbenchError('Select a Git file before viewing its diff.');
      const repo = await readyRepository(cwd, group === 'untracked' ? path : undefined);
      return (await groupPatch(repo, group, statusEntry(repo, group, path))).diff;
    });
  }

  previewDiff(cwd: string, id: string, path: string): Promise<GitWorkbenchDiff> {
    return guard(async () => {
      const pending = this.approval(cwd, id);
      const repo = await readyRepository(cwd);
      const entry = pending.commit?.approval.files.find(file => file.path === path);
      if (pending.repo !== repo.identity || !entry || !pending.commit) {
        throw new GitWorkbenchError('This file is not part of the reviewed commit.');
      }
      return (await treePatch(repo, pending.commit.base, pending.commit.approval.tree, entry)).diff;
    });
  }

  prepare(cwd: string, request: GitWorkbenchOperation, resolveBinding?: Pending['resolveBinding']): Promise<GitWorkbenchApproval> {
    return guard(async () => {
      const operation = parseRequest(request);
      const repo = await readyRepository(cwd, operation.kind === 'stage-file' ? operation.path : undefined);
      const id = randomUUID();
      const title = titleFor(operation);
      const approval: GitWorkbenchApproval = { id, operation, title, message: `${title}?`, detail: location(repo) };
      const pending: Pending = { approval, expires: Date.now() + approvalLifetime, repo: repo.identity, fingerprint: '' };
      if ((request.kind === 'commit' || request.kind === 'push') && request.identity !== undefined) {
        if (!resolveBinding) throw new GitWorkbenchError(changed);
        pending.resolveBinding = resolveBinding;
        pending.binding = await resolveBinding();
        const label = request.kind === 'commit' && request.identity.once ? 'One-time author profile' : 'GitHub API';
        approval.detail += `\n${label}: @${pending.binding.login}`;
      }
      if (operation.kind === 'push') approval.detail += '\nPush account unverified. Local Git credentials may use a different account.';
      if (indexOperation(operation)) {
        pending.fingerprint = (await indexInstruction(repo, operation)).fingerprint;
        approval.detail += `\n${operation.path}`;
      } else if (operation.kind === 'commit') {
        const commit = await commitInstruction(repo, pending.binding?.author);
        pending.commit = commit;
        pending.fingerprint = commit.fingerprint;
        approval.commit = commit.approval;
        approval.detail += `\nAuthor: ${commit.approval.author}\nCommitter: ${commit.approval.committer}\n${commit.approval.files.length} staged file(s)\nTree ${commit.approval.tree}\n\n${operation.message.slice(0, 800)}`;
      } else if (remoteOperation(operation)) {
        const remote = await remoteInstruction(repo, operation);
        pending.fingerprint = remote.fingerprint;
        approval.detail += `\n${operation.remote} · ${displayRemoteUrl(remote.url)}${remote.ref ? `\n${remote.ref}` : ''}`;
      } else {
        pending.fingerprint = await branchFingerprint(repo, operation);
        approval.detail += `\n${operation.branch}`;
      }
      const now = Date.now();
      for (const [key, value] of this.pending) if (value.expires <= now) this.pending.delete(key);
      if (this.pending.size >= 32) {
        const oldest = this.pending.keys().next().value;
        if (oldest) this.pending.delete(oldest);
      }
      this.pending.set(id, pending);
      return structuredClone(approval);
    });
  }

  apply(
    cwd: string, id: string, confirm: (approval: GitWorkbenchApproval) => Promise<boolean>, verify?: VerifyContext,
  ): Promise<GitWorkbenchResult> {
    return guard(async () => {
      const pending = this.approval(cwd, id);
      // Consume before showing the prompt so concurrent calls cannot reuse it.
      this.pending.delete(id);
      if (pending.resolveBinding) {
        const current = verify;
        const resolve = pending.resolveBinding;
        verify = async () => JSON.stringify(await resolve()) === JSON.stringify(pending.binding) && (!current || await current());
      }
      const repo = await readyRepository(cwd);
      if (repo.identity !== pending.repo) throw new GitWorkbenchError(changed);
      if (!await confirm(structuredClone(pending.approval))) return { status: 'cancelled' };
      await assertCurrentContext(verify);
      const { operation } = pending.approval;
      const keys = [`worktree:${repo.gitDir}`];
      if (!indexOperation(operation)) keys.push(`repository:${repo.commonDir}`);
      return this.coordinated(keys, async () => {
        if (pending.expires < Date.now()) throw new GitWorkbenchError('This Git approval expired. Review the operation again.');
        const live = await readyRepository(cwd);
        if (live.identity !== pending.repo) throw new GitWorkbenchError(changed);
        let commit: string | undefined;
        if (indexOperation(operation)) {
          await lockIndex(live, async install => {
            const fresh = await readyRepository(cwd, operation.kind === 'stage-file' ? operation.path : undefined);
            const next = await indexInstruction(fresh, operation);
            if (next.fingerprint !== pending.fingerprint) throw new GitWorkbenchError(changed);
            await assertCurrentContext(verify);
            await install(next.candidate);
          });
        } else if (operation.kind === 'commit') {
          commit = await exactCommit(live, operation.message, pending.fingerprint, verify, pending.binding?.author);
        } else if (remoteOperation(operation)) {
          await performRemote(live, operation, pending.fingerprint, verify);
        } else {
          if (await branchFingerprint(live, operation) !== pending.fingerprint) throw new GitWorkbenchError(changed);
          await assertCurrentContext(verify);
          if (operation.kind === 'create-branch') {
            await git(live.root, ['branch', '--', operation.branch, live.head!]);
          } else {
            await git(live.root, ['switch', '--no-guess', '--no-overwrite-ignore', '--no-recurse-submodules', '--', operation.branch]);
          }
        }
        return { status: 'applied', commit };
      });
    });
  }
}
