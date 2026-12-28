import { createHash, randomUUID } from 'node:crypto';
import { constants, openAsBlob } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { GitHubAuthor, GitHubLogin, GitHubConnection, GitHubFileGrant, GitHubHeadSource, GitHubMutation, GitHubOutcome, GitHubPreview,
  GitHubBridge, GitHubQuery, GitHubReadResult, GitHubScope, GitHubStatus } from '../src/github-contract';
import { sameGitHubHeadSource } from '../src/github-branch-match';
import { createGitHubAccountVault, GitHubAccountError, type GitHubAccount } from './github-account-vault';
import { refreshGitHubGrant, type GitHubGrant } from './github-cli-login';
import { githubLocal } from './github-local';
import { pushGitHub } from './github-publish';
import { git, remoteNames } from './git-workbench-repo';
import { confirmedRejection, githubUuid, hash, inputBoolean, inputId, inputObject, inputSha, inputString, inputUuid, observedMutation,
  parseMutation, prepareMutation, sendMutation, type GitHubEvidence } from './github-mutations';
import { fail, GitHubError, githubSha, githubTransport, id, row, validRepo } from './github-rest';
import { optionalFile, writePrivateData } from './plugin-files.mjs';

type Store = Parameters<typeof createGitHubAccountVault>[0]['storage'];
type Scope = { project: string; worktree: string; sessionId?: string };
type Account = Awaited<ReturnType<ReturnType<typeof createGitHubAccountVault>['resolveCredential']>> & { key: string };
type Receipt = GitHubOutcome & {
  project: string; lock: string; accountKey: string; accountId: number; repositoryId: number;
  startedAt: number; evidence: GitHubEvidence;
};
type Saved = { version: 1; enabled: boolean; projects: Record<string, string>; sessions: Record<string, string>; receipts: Receipt[];
  globalConnectionId?: string; authors?: Record<string, GitHubAuthor>; builtIn?: true };

function validAuthor(value: unknown): value is GitHubAuthor {
  const a = value as GitHubAuthor | undefined;
  return !!a && typeof a.name === 'string' && typeof a.email === 'string' && a.name.trim() === a.name
    && a.name.length > 0 && a.name.length <= 100 && a.email.length <= 254 && /^[^\s@]+@[^\s@]+$/u.test(a.email)
    && !/[\u0000-\u001f\u007f<>\u202a-\u202e\u2066-\u2069]/u.test(a.name + a.email)
    && redact(a.name + a.email) === a.name + a.email;
}
type Pin = { enableGeneration: number; scope: GitHubScope; project: string; worktree: string; commonDir: string; remote: string;
  repository: string; repositoryId: number; account: string; accountId: number; revision: string; branch?: string; headSha?: string;
  headSource?: GitHubHeadSource };
type File = GitHubFileGrant & { path: string; pin: Pin; expires: number; owner: string };
type Pending = { preview: GitHubPreview; owner: string; pin: Pin; mutation: GitHubMutation;
  operation: Awaited<ReturnType<typeof prepareMutation>>; file?: File; headPin?: { slug: string; repositoryId: number } };

const storagePath = 'desktop-plugins/github-workbench.json';
const approvalWindow = 5 * 60_000;

const agentHints: Record<string, string> = {
  ACCOUNT_REQUIRED: 'Select a Desktop GitHub account and call status.',
  ACCOUNT_MISSING: 'Pass account from status after checking it matches the requested login.',
  ACCOUNT_CHANGED: 'Stop and check the selected account with status. Do not switch accounts.',
  REPOSITORY_REQUIRED: 'Pass repository as owner/name, not a URL.',
  REMOTE_NAME_REQUIRED: 'remote is a local name, not a URL. Omit it for add-origin.',
  REMOTE_REQUIRED: 'No matching GitHub remote. Check status. If authorized, use add-origin with account and repository before push/read/write. Do not recreate the repository.',
  REMOTE_SELECTION_REQUIRED: 'Call status and choose the matching remote by name.',
  REPOSITORY_CHANGED: 'Stop and verify the repository and remote with status. Do not replace an existing remote.',
  HEAD_REQUIRED: 'A checked-out local branch with a commit is required. Check status.',
  HEAD_INPUT_REQUIRED: 'Pass both branch and full headSha from current status. For add-origin only, both can be omitted.',
  HEAD_CHANGED: 'Check status again. Do not push a different commit without authorization.',
  APPROVAL_EXPIRED: 'The confirmation expired before dispatch. No write was sent. Check status before proceeding.',
};

export function agentError(error: unknown) {
  const code = errorCode(error);
  return { error: code, ...(agentHints[code] && { hint: agentHints[code] }) };
}
const fileWindow = 15 * 60_000;
const sessionLimit = 1000;
const receiptLimit = 120;
const validHash = /^[a-f0-9]{64}$/u;
const githubToken = /(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]{16,}/gu;
const redact = (text: string, token?: string) => (token ? text.replaceAll(token, '[redacted]') : text).replace(githubToken, '[redacted]');
const display = (text: string) => redact(text).replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, 500);
const sameRepository = (a: string | undefined, b: unknown) => validRepo(a) && validRepo(b) && a.toLowerCase() === b.toLowerCase();

const blankState = (): Saved => ({ version: 1, enabled: false, projects: {}, sessions: {}, receipts: [] });
const publicAccount = (account: GitHubAccount): GitHubConnection => ({
  ...(account.mode && { mode: account.mode }),
  id: account.accountKey, accountId: account.accountId, login: account.login, label: account.label, revision: account.revision,
});
const publicReceipt = (receipt: Receipt): GitHubOutcome => ({
  id: receipt.id, kind: receipt.kind, account: receipt.account, repository: receipt.repository,
  target: receipt.target, status: receipt.status, url: receipt.url, code: receipt.code,
});
const selectKey = (project: string, sessionId?: string) => hash([project, sessionId]);
function validateSaved(value: unknown): value is Saved {
  if (!value || typeof value !== 'object') return false;
  const saved = value as Saved;
  const validChoices = (choices: unknown) => Boolean(choices && typeof choices === 'object' && !Array.isArray(choices)
    && Object.entries(choices).length <= sessionLimit
    && Object.entries(choices).every(([key, id]) => validHash.test(key) && typeof id === 'string' && githubUuid.test(id)));
  return saved.version === 1 && (saved.builtIn === undefined || saved.builtIn === true)
    && (saved.globalConnectionId === undefined || typeof saved.globalConnectionId === 'string' && githubUuid.test(saved.globalConnectionId))
    && typeof saved.enabled === 'boolean' && validChoices(saved.projects) && validChoices(saved.sessions)
    && (saved.authors === undefined || !!saved.authors && typeof saved.authors === 'object' && !Array.isArray(saved.authors)
      && Object.entries(saved.authors).every(([key, author]) => githubUuid.test(key) && validAuthor(author)))
    && Array.isArray(saved.receipts) && saved.receipts.length <= receiptLimit * 2
    && saved.receipts.every(receipt => receipt && githubUuid.test(receipt.id) && githubUuid.test(receipt.accountKey)
      && validRepo(receipt.repository) && validHash.test(receipt.project) && validHash.test(receipt.lock)
      && Number.isSafeInteger(receipt.startedAt) && Number.isSafeInteger(receipt.repositoryId) && Number.isSafeInteger(receipt.accountId)
      && ['succeeded', 'observed', 'unknown', 'rejected'].includes(receipt.status)
      && (!receipt.url || receipt.url.startsWith(`https://github.com/${receipt.repository}/`))
      && receipt.evidence && typeof receipt.evidence === 'object');
}
function readScope(value: unknown): GitHubScope {
  const raw = inputObject(value);
  return {
    workspace: inputString(raw.workspace, 32_768, true),
    sessionId: raw.sessionId === undefined ? undefined : inputString(raw.sessionId, 256),
    remote: raw.remote === undefined ? undefined : inputString(raw.remote, 200),
  };
}

function readQuery(value: unknown): GitHubQuery {
  const query = inputObject(value);
  const page = () => {
    if (query.page === undefined) return undefined;
    const result = inputId(query.page);
    return result <= 100 ? result : fail('BAD_INPUT');
  };
  switch (query.kind) {
    case 'issues': return { kind: query.kind, page: page() };
    case 'issue-comments': {
      if (query.commentId !== undefined && query.page !== undefined) return fail('BAD_INPUT');
      return { kind: query.kind, number: inputId(query.number), page: page(),
        commentId: query.commentId === undefined ? undefined : inputId(query.commentId) };
    }
    case 'pulls':
      if (query.state !== undefined && query.state !== 'all' && query.state !== 'open' && query.state !== 'closed') return fail('BAD_INPUT');
      return { kind: query.kind, page: page(), state: query.state };
    case 'releases': return { kind: query.kind, page: page() };
    case 'pull': {
      const headSha = query.headSha === undefined ? undefined : inputSha(query.headSha);
      const source = query.headSource === undefined ? undefined : inputObject(query.headSource);
      if (source && (!headSha || !validRepo(source.repository))) return fail('BAD_INPUT');
      return { kind: query.kind, number: inputId(query.number), headSha,
        headSource: source && validRepo(source.repository)
          ? { repository: source.repository, ref: inputString(source.ref, 260) } : undefined };
    }
    case 'jobs': return { kind: query.kind, number: inputId(query.number), headSha: inputSha(query.headSha),
      runId: inputId(query.runId), attempt: inputId(query.attempt) };
    case 'release': return { kind: query.kind, releaseId: inputId(query.releaseId) };
    case 'related': {
      if (!Array.isArray(query.shas) || query.shas.length > 12) return fail('BAD_INPUT');
      return { kind: query.kind, shas: [...new Set(query.shas.map(inputSha))] };
    }
    case 'branch-related': return { kind: query.kind, sha: inputSha(query.sha),
      branch: query.branch === null ? null : inputString(query.branch, 260) };
    default: return fail('BAD_INPUT');
  }
}

async function assetDigest(blob: Blob) {
  const digest = createHash('sha256');
  for await (const chunk of blob.stream() as unknown as AsyncIterable<Uint8Array>) digest.update(chunk);
  return digest.digest('hex');
}
async function assetBlob(path: string) {
  try {
    if (!((await lstat(path)).isFile())) return fail('ASSET_CHANGED');
    const blob = await openAsBlob(path);
    if (blob.size < 1 || blob.size >= 2 * 1024 * 1024 * 1024) return fail('ASSET_LIMIT');
    return blob;
  } catch (error) {
    if (error instanceof GitHubError) throw error;
    return fail('ASSET_CHANGED');
  }
}

export function createGitHubWorkspace(options: {
  root: string;
  credentialsDirectory: string;
  storage: Store;
  legacyInstallation(): Promise<string | undefined>;
  resolveScope(scope: GitHubScope): Promise<Scope>;
  enterCredential(reconnect: boolean): Promise<string | undefined>;
  authorize?(source: GitHubLogin): Promise<string | GitHubGrant | undefined>;
  chooseAsset(): Promise<string | undefined>;
  confirm(preview: GitHubPreview, signal?: AbortSignal): Promise<boolean>;
  confirmAgentRead?(account: string, repository: string, kind: string, signal?: AbortSignal): Promise<boolean>;
  confirmPublish?(input: { account: string; repository: string; branch: string; sha: string; root: string; add: boolean; privateRepo: boolean }, signal?: AbortSignal): Promise<boolean>;
  push?: typeof pushGitHub;
  confirmRepository?(input: { account: string; repository: string; visibility: 'private' | 'public' }, signal?: AbortSignal): Promise<boolean>;
  confirmDisconnect?(account: GitHubConnection): Promise<boolean>;
  local?: typeof githubLocal;
  request?: typeof fetch;
  clock?: () => number;
}) {
  const now = options.clock ?? Date.now;
  const local = options.local ?? githubLocal;
  const transport = githubTransport(options.request);
  const vault = createGitHubAccountVault({
    directory: options.credentialsDirectory,
    storage: options.storage,
    verifyActor: transport.actor,
    refresh: refreshGitHubGrant,
  });
  let stateTail: Promise<unknown> = Promise.resolve();
  const pending = new Map<string, Pending>();
  const files = new Map<string, File>();
  const inFlight = new Set<string>();
  let connecting = false;
  let enableGeneration = 0;

  async function readState(): Promise<Saved | undefined> {
    try {
      const bytes = await optionalFile(options.root, storagePath, 512 * 1024);
      if (!bytes) return;
      const parsed: unknown = JSON.parse(bytes.toString('utf8'));
      return validateSaved(parsed) ? parsed : fail('UNAVAILABLE');
    } catch { return fail('UNAVAILABLE'); }
  }
  async function save(saved: Saved) {
    try { await writePrivateData(options.root, storagePath, saved); }
    catch { return fail('UNAVAILABLE'); }
  }
  let initialized: Promise<void> | undefined;
  function initialize() {
    return initialized ??= (async () => {
      const old = await readState();
      if (old?.builtIn) return;
      // The legacy install was itself an opt-in; its default before the first
      // settings write was enabled. Missing or unverifiable installs stay off.
      const trusted = old?.enabled !== false && Boolean(await options.legacyInstallation().catch(() => undefined));
      await save({ ...(old ?? blankState()), enabled: trusted, builtIn: true });
    })().catch(error => { initialized = undefined; throw error; });
  }
  async function state(): Promise<Saved> {
    await initialize();
    const saved = await readState();
    return saved?.builtIn ? saved : fail('UNAVAILABLE');
  }
  async function update<T>(change: (saved: Saved) => T, committed?: () => void): Promise<T> {
    const mutation = stateTail.then(async () => {
      const saved = await state();
      const result = change(saved);
      await save(saved);
      committed?.();
      return result;
    });
    stateTail = mutation.catch(() => undefined);
    return mutation;
  }
  async function backend() {
    await mkdir(options.credentialsDirectory, { recursive: true, mode: 0o700 }).catch(() => fail('UNAVAILABLE'));
    // The credential vault refuses symlinked directories as well as unavailable OS protection.
    return vault;
  }
  async function snapshotAsset(file: File) {
    let temporary: string | undefined;
    try {
      await backend(); // Ensure the app-owned parent already exists.
      const parent = options.credentialsDirectory;
      if (!(await lstat(parent)).isDirectory()) return fail('ASSET_CHANGED');
      const input = await lstat(file.path);
      if (!input.isFile() || input.size !== file.size) return fail('ASSET_CHANGED');
      temporary = await mkdtemp(join(parent, 'upload-'));
      const snapshot = join(temporary, 'payload');
      await copyFile(file.path, snapshot, constants.COPYFILE_EXCL);
      const blob = await assetBlob(snapshot);
      if (blob.size !== file.size || await assetDigest(blob) !== file.sha256) return fail('ASSET_CHANGED');
      const owned = temporary;
      return { blob, cleanup: () => rm(owned, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined) };
    } catch {
      if (temporary) await rm(temporary, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      return fail('ASSET_CHANGED');
    }
  }
  async function enabledState() {
    await stateTail;
    const saved = await state();
    if (!saved.enabled) return fail('PLUGIN_DISABLED');
    return saved;
  }
  async function selections(saved: Saved, scope: Scope, connections?: GitHubConnection[]) {
    const projectId = saved.projects[selectKey(scope.project)];
    const sessionId = scope.sessionId ? saved.sessions[selectKey(scope.project, scope.sessionId)] : undefined;
    // A disconnected explicit choice is a stop, never permission to use another credential.
    let selectedId = sessionId ?? projectId ?? saved.globalConnectionId;
    if (!selectedId) {
      const available = connections ?? (await (await backend()).list()).map(publicAccount);
      if (available.length === 1) selectedId = available[0].id;
    }
    return { projectConnectionId: projectId, sessionConnectionId: sessionId, selectedId };
  }

  async function credential(key: string): Promise<Account> {
    const item = await (await backend()).resolveCredential(key);
    if (!item) return fail('ACCOUNT_CHANGED');
    return { ...item, key };
  }
  async function api(repo: string, account: Account) {
    const [actor, repository] = await Promise.all([
      transport.actor(account.token),
      transport.repository(account.token, repo).get('').then(row),
    ]);
    const canonical = repository.full_name;
    if (actor.id !== account.accountId) return fail('ACCOUNT_CHANGED');
    if (!validRepo(canonical) || canonical.toLowerCase() !== repo.toLowerCase()) return fail('REPOSITORY_CHANGED');
    return { actor: actor.login, repositoryId: id(repository.id), privateRepo: repository.private,
      client: transport.repository(account.token, canonical, repository.private === true) };
  }
  async function current(scope: GitHubScope) {
    const resolved = await options.resolveScope(scope);
    const info = await local(resolved.worktree, scope.remote);
    if (!info?.current) return fail('REPOSITORY_REQUIRED');
    return { scope: resolved, info, remote: info.current };
  }
  async function context(scope: GitHubScope) {
    const generation = enableGeneration;
    const [saved, { scope: resolved, info, remote }] = await Promise.all([enabledState(), current(scope)]);
    const key = (await selections(saved, resolved)).selectedId;
    if (!key) return fail('ACCOUNT_REQUIRED');
    const account = await credential(key);
    if (enableGeneration !== generation) return fail('STALE');
    const access = await api(remote.repository, account);
    const pin: Pin = {
      enableGeneration: generation, scope, project: resolved.project, worktree: info.root, commonDir: info.commonDir, remote: remote.name,
      repository: access.client.slug, repositoryId: access.repositoryId, account: key, accountId: account.accountId, revision: account.revision,
      branch: info.branch, headSha: info.headSha, headSource: info.headSource,
    };
    return { account, pin, access, info };
  }
  async function unchanged(pin: Pin, trackHead = true, trackSource = false) {
    const [saved, { scope: resolved, info, remote }, account] = await Promise.all([
      enabledState(), current(pin.scope), credential(pin.account),
    ]);
    if (enableGeneration !== pin.enableGeneration || pin.project !== resolved.project
      || pin.worktree !== info.root || pin.commonDir !== info.commonDir || pin.remote !== remote.name
      || pin.repository.toLowerCase() !== remote.repository.toLowerCase() || (await selections(saved, resolved)).selectedId !== pin.account
      || pin.accountId !== account.accountId || pin.revision !== account.revision
      || (trackHead && (pin.branch !== info.branch || pin.headSha !== info.headSha))
      || (trackSource && (pin.headSource || info.headSource) && !sameGitHubHeadSource(pin.headSource, info.headSource))) return fail('STALE');
    return account;
  }
  async function headContext(ctx: Awaited<ReturnType<typeof context>>, mutation: GitHubMutation) {
    if (mutation.kind !== 'pull-create' || !mutation.headRemote || mutation.headRemote === ctx.pin.remote) return undefined;
    const chosen = ctx.info.remotes.find(remote => remote.name === mutation.headRemote);
    if (!chosen) return fail('REPOSITORY_REQUIRED');
    return api(chosen.repository, ctx.account);
  }
  function clean() {
    for (const [key, item] of pending) if (item.preview.expiresAt <= now()) pending.delete(key);
    for (const [key, item] of files) if (item.expires <= now()) files.delete(key);
  }
  const actionLock = (pin: Pin, lock: string) => hash([pin.repositoryId, lock]);
  function rejectPending(saved: Saved, lock: string) {
    if (saved.receipts.some(item => item.lock === lock && item.status === 'unknown')) return fail('PENDING_VERIFICATION');
  }
  function checkFile(file: File | undefined, pin: Pin, owner: string): asserts file is File {
    if (!file || files.get(file.id) !== file || file.expires <= now() || file.owner !== owner
      || hash(file.pin) !== hash(pin)) return fail('ASSET_CHANGED');
  }

  async function approval(signal: AbortSignal | undefined, expires: number, prompt: (signal?: AbortSignal) => Promise<boolean>) {
    if (!signal) return prompt();
    const remaining = expires - now();
    if (signal.aborted) return fail('STALE');
    if (remaining <= 0) return fail('APPROVAL_EXPIRED');
    const deadline = AbortSignal.timeout(remaining);
    const confirmed = await prompt(AbortSignal.any([signal, deadline]));
    if (signal.aborted) return fail('STALE');
    if (deadline.aborted || now() >= expires) return fail('APPROVAL_EXPIRED');
    return confirmed;
  }

  const service = {
    async agent(scope: GitHubScope, data: Record<string, unknown>, checkSession: () => void, fullAccess = () => false, signal?: AbortSignal) {
      // Only the live host worker can grant automatic approval, never the tool payload.
      const autoApprove = fullAccess();
      const checkOwner = () => {
        checkSession();
        if (signal?.aborted || (autoApprove && !fullAccess())) return fail('STALE');
      };
      checkOwner();
      await enabledState();
      const add = data.operation === 'add-origin';
      const remote = data.remote === undefined ? undefined : inputString(data.remote, 200);
      if (remote && (remote.includes('://') || (add && remote !== 'origin'))) return fail('REMOTE_NAME_REQUIRED');
      const target = { ...scope, remote };
      const status = await service.githubStatus(target);
      const account = status.connections.find(c => c.id === status.selectedId);
      checkOwner();
      if (!account) return fail('ACCOUNT_REQUIRED');
      const { branch, headSha, repository } = status;
      if (data.operation === 'status') return { account: account.login, mode: account.mode ?? 'custom', branch, headSha, repository,
        remotes: status.remotes.map(r => ({ name: r.name, repository: r.repository })) };
      if (!data.account) return fail('ACCOUNT_MISSING');
      if (data.account !== account.login) return fail('ACCOUNT_CHANGED');
      const selected = { scope: target, connectionId: account.id, revision: account.revision };
      if (data.operation === 'access') {
        const access = await service.githubAccess(account);
        checkOwner();
        return access;
      }
      if (data.operation === 'create') return service.githubCreateRepository({ ...selected, name: data.name, visibility: data.visibility }, checkOwner, autoApprove, signal);
      if (!validRepo(data.repository)) return fail('REPOSITORY_REQUIRED');
      if (!add && !repository) return fail(status.remotes.length ? 'REMOTE_SELECTION_REQUIRED' : 'REMOTE_REQUIRED');
      if (data.operation === 'push' || add) {
        // Attaching a remote does not send commits. Pin the local snapshot before
        // confirmation, but never infer a push target or replace explicit pins.
        if (!branch || !headSha) return fail('HEAD_REQUIRED');
        const implicit = add && data.branch === undefined && data.headSha === undefined;
        if (!implicit && (typeof data.branch !== 'string' || !data.branch.trim()
          || typeof data.headSha !== 'string' || !githubSha.test(data.headSha))) return fail('HEAD_INPUT_REQUIRED');
        return service.githubPublish({ ...selected, repository: data.repository, branch: implicit ? branch : data.branch,
          headSha: implicit ? headSha : data.headSha, action: data.operation }, checkOwner, autoApprove, signal);
      }
      if (!repository || !sameRepository(repository, data.repository)) return fail('REPOSITORY_CHANGED');
      if (data.operation === 'read') {
        const query = readQuery(data.query), ctx = await context(target);
        if (query.kind === 'related' || query.kind === 'branch-related' || query.kind === 'pull' && query.headSource) return fail('BAD_INPUT');
        if (ctx.pin.account !== account.id || ctx.pin.revision !== account.revision || !sameRepository(ctx.pin.repository, repository)) return fail('STALE');
        const detail = query.kind === 'jobs' ? `PR #${query.number} · ${query.headSha} · ${query.runId}/${query.attempt}`
          : query.kind === 'issue-comments' ? `Issue #${query.number} · ${query.commentId ? `#${query.commentId}` : `issue-comments · ${query.page ?? 1}`}`
          : query.kind === 'pull' ? `PR #${query.number}` : query.kind === 'release' ? `Release #${query.releaseId}`
          : `${query.kind} · ${query.page ?? 1}`;
        checkOwner();
        if (!autoApprove && !await approval(signal, now() + approvalWindow,
          async stop => await options.confirmAgentRead?.(account.login, repository, detail, stop) ?? false)) return { status: 'cancelled' };
        const approved = await unchanged(ctx.pin);
        checkOwner();
        const client = approved.token === ctx.account.token ? ctx.access.client
          : transport.repository(approved.token, ctx.access.client.slug, ctx.access.privateRepo === true);
        const result = await client.read(query);
        await unchanged(ctx.pin);
        checkOwner();
        const json = JSON.stringify(result);
        if (json.length > 100000) return fail('REVIEW_TOO_LARGE');
        return JSON.parse(redact(redact(json, ctx.account.token), approved.token)) as unknown;
      }
      if (data.operation !== 'write') return fail('BAD_INPUT');
      const owner = `agent:${randomUUID()}`;
      const preview = await service.githubPrepare({ scope: target, mutation: data.mutation }, owner);
      const item = pending.get(preview.id);
      if (!item || item.pin.account !== account.id || item.pin.revision !== account.revision || !sameRepository(preview.repository, repository)
        || preview.account !== account.login) return fail('STALE');
      checkOwner();
      return service.githubConfirm({ id: preview.id }, owner, checkOwner, autoApprove, signal);
    },
    async githubAccess(value: unknown): ReturnType<GitHubBridge['githubAccess']> {
      const input = inputObject(value);
      await enabledState();
      const account = await credential(inputUuid(input.id));
      if (account.revision !== input.revision) return fail('STALE');
      const actor = await transport.access(account.token);
      await enabledState();
      if (actor.id !== account.accountId || (await credential(account.key)).revision !== account.revision) return fail('ACCOUNT_CHANGED');
      return { login: actor.login, mode: account.mode ?? 'custom', scopes: actor.scopes, fineGrained: account.token.startsWith('github_pat_') };
    },

    async githubPublish(value: unknown, checkOwner: () => void, autoApprove = false, signal?: AbortSignal): ReturnType<GitHubBridge['githubPublish']> {
      const input = inputObject(value), scope = readScope(input.scope);
      const key = inputUuid(input.connectionId), revision = inputUuid(input.revision);
      const branch = inputString(input.branch, 260), sha = inputSha(input.headSha), repository = input.repository;
      const add = input.action === 'add-origin';
      if ((!add && input.action !== 'push') || !validRepo(repository) || !options.confirmPublish
        || redact(branch + repository) !== branch + repository || /[\u202a-\u202e\u2066-\u2069]/u.test(branch)) return fail('BAD_INPUT');
      const generation = enableGeneration, expires = now() + approvalWindow;
      const inspect = async () => {
        const [saved, resolved, account] = await Promise.all([enabledState(), options.resolveScope(scope), credential(key)]);
        if (account.mode === 'read') return fail('READ_ONLY');
        const info = await local(resolved.worktree, scope.remote);
        if (!info || info.branch !== branch || info.headSha !== sha) return fail('HEAD_CHANGED');
        if (add) {
          if ((await remoteNames(info.root)).includes('origin')) return fail('ORIGIN_EXISTS');
        } else if (!sameRepository(info.current?.repository, repository) || !sameRepository(info.current?.pushRepository, repository)) return fail('REPOSITORY_CHANGED');
        if (account.revision !== revision || (await selections(saved, resolved)).selectedId !== key || generation !== enableGeneration
          || now() >= expires) return fail('STALE');
        checkOwner();
        return { account, info, pin: hash([resolved, info.root, info.commonDir, info.current]) };
      };
      const initial = await inspect();
      const lock = `publish:${initial.info.commonDir}`;
      if (inFlight.has(lock)) return fail('BUSY');
      inFlight.add(lock);
      try {
        const verify = async (account: Account) => {
          const access = await api(repository, account);
          if (typeof access.privateRepo !== 'boolean') return fail('BAD_RESPONSE');
          return { account: access.actor, repository: access.client.slug, privateRepo: access.privateRepo, id: access.repositoryId };
        };
        const target = await verify(initial.account);
        checkOwner();
        if (!autoApprove && !await approval(signal, expires,
          stop => options.confirmPublish!({ ...target, branch, sha, root: initial.info.root, add }, stop))) return 'cancelled';
        const check = async () => {
          const approved = await inspect();
          if (approved.pin !== initial.pin || hash(await verify(approved.account)) !== hash(target)) return fail('STALE');
          const latest = await inspect();
          if (latest.pin !== initial.pin) return fail('STALE');
          checkOwner();
          return latest.account.token;
        };
        if (add) {
          await check();
          await git(initial.info.root, ['remote', 'add', 'origin', `https://github.com/${target.repository}.git`]);
          const after = await local(initial.info.root, 'origin');
          return sameRepository(after?.current?.repository, target.repository) && sameRepository(after?.current?.pushRepository, target.repository) ? 'succeeded' : 'unknown';
        }
        return await (options.push ?? pushGitHub)(options.credentialsDirectory, initial.info.commonDir,
          target.repository, branch, sha, check);
      } finally { inFlight.delete(lock); }
    },
    async githubCreateRepository(value: unknown, checkOwner: () => void, autoApprove = false, signal?: AbortSignal): ReturnType<GitHubBridge['githubCreateRepository']> {
      const input = inputObject(value);
      const scope = readScope(input.scope);
      const key = inputUuid(input.connectionId), revision = inputUuid(input.revision);
      const name = input.name, visibility = input.visibility;
      if (typeof name !== 'string' || !validRepo(`owner/${name}`) || name.includes('/') || redact(name) !== name
        || (visibility !== 'private' && visibility !== 'public')) return fail('BAD_INPUT');
      if (!options.confirmRepository) return fail('UNAVAILABLE');
      const generation = enableGeneration;
      const initial = await options.resolveScope(scope);
      const selected = async () => {
        const [saved, resolved, account] = await Promise.all([enabledState(), options.resolveScope(scope), credential(key)]);
        if (account.mode === 'read') return fail('READ_ONLY');
        if (enableGeneration !== generation || resolved.project !== initial.project || resolved.sessionId !== initial.sessionId
          || resolved.worktree !== initial.worktree || (await selections(saved, resolved)).selectedId !== key || account.revision !== revision)
          return fail('STALE');
        return account;
      };
      const account = await selected();
      const actor = await transport.actor(account.token);
      if (actor.id !== account.accountId || name.includes(account.token)) return fail('ACCOUNT_CHANGED');
      const repository = `${actor.login}/${name}`;
      const lock = `repo-create:${actor.id}:${name.toLowerCase()}`;
      if (inFlight.has(lock)) return fail('BUSY');
      inFlight.add(lock);
      try {
        checkOwner();
        const expires = now() + approvalWindow;
        if (!autoApprove && !await approval(signal, expires,
          stop => options.confirmRepository!({ account: actor.login, repository, visibility }, stop))) return { status: 'cancelled', repository };
        const confirmed = await selected();
        const verified = await transport.actor(confirmed.token);
        if (verified.id !== actor.id || verified.login !== actor.login) return fail('ACCOUNT_CHANGED');
        try { await transport.repository(confirmed.token, repository).get(''); return fail('REPOSITORY_EXISTS'); }
        catch (error) { if (!(error instanceof GitHubError) || error.code !== 'NOT_FOUND') throw error; }
        const final = await selected();
        if (now() >= expires) return fail('STALE');
        checkOwner();
        try {
          const url = await transport.createPersonalRepository(final.token, actor, name, visibility === 'private');
          return { status: 'succeeded', repository, url };
        } catch (error) {
          if (confirmedRejection(error)) throw error;
          return { status: 'unknown', repository };
        }
      } finally { inFlight.delete(lock); }
    },

    async githubStatus(value?: unknown): Promise<GitHubStatus> {
      const saved = await state();
      const result: GitHubStatus = { installed: true, enabled: saved.enabled, connections: [], remotes: [] };
      if (saved.globalConnectionId) result.globalConnectionId = saved.globalConnectionId;
      try { result.connections = (await (await backend()).list()).map(account => ({
        ...publicAccount(account), author: saved.authors?.[account.accountKey],
      })); }
      catch { result.storageUnavailable = true; }
      if (value === undefined) return result;
      const scope = readScope(value);
      const resolved = await options.resolveScope(scope);
      const info = await local(resolved.worktree, scope.remote);
      return { ...result, ...await selections(saved, resolved, result.connections), repository: info?.current?.repository, remotes: info?.remotes ?? [],
        branch: info?.branch, headSha: info?.headSha, headSource: info?.headSource, author: info?.author };
    },

    async githubSetEnabled(value: unknown) {
      const enabled = inputBoolean(value);
      await update(saved => {
        saved.enabled = enabled;
      }, () => {
        enableGeneration++;
        pending.clear();
        files.clear();
      });
    },

    async githubConnect(value: unknown, checkOwner = () => {}) {
      await stateTail;
      const generation = enableGeneration;
      await enabledState();
      const input = inputObject(value);
      const accountId = input.id === undefined ? undefined : inputUuid(input.id);
      const mode = input.mode;
      if (mode !== undefined && mode !== 'read' && mode !== 'development' && mode !== 'custom') return fail('BAD_INPUT');
      const revision = accountId ? inputUuid(input.revision) : undefined;
      const label = input.label === undefined ? '' : inputString(input.label, 80, false, true).trim();
      if (/[\u202a-\u202e\u2066-\u2069]/u.test(label)) return fail('BAD_INPUT');
      if (connecting) return fail('BUSY');
      connecting = true;
      try {
        const source = input.source === undefined ? undefined : inputObject(input.source);
        const login: GitHubLogin | undefined = !source ? undefined
          : source.method === 'gh' ? { method: 'gh', login: inputString(source.login, 39) }
          : source.method === 'browser' ? { method: 'browser', clientId: inputString(source.clientId, 80), ...(mode && { mode }) } : fail('BAD_INPUT');
        const authorized = login ? await options.authorize?.(login) : await options.enterCredential(Boolean(accountId));
        if (!authorized) return null;
        const { token, renewal } = typeof authorized === 'string' ? { token: authorized, renewal: undefined } : authorized;
        if (!login && !/^github_pat_[A-Za-z0-9_]{20,480}$/u.test(token)) return fail('FINE_GRAINED_TOKEN_REQUIRED');
        const store = await backend();
        const checkConnection = async () => {
          await enabledState();
          if (enableGeneration !== generation) return fail('STALE');
          checkOwner();
        };
        await checkConnection();
        const beforeCommit = async (actor: { login: string }) => {
          if (login?.method === 'gh' && actor.login.toLowerCase() !== login.login.toLowerCase()) return fail('ACCOUNT_CHANGED');
          await checkConnection();
        };
        const result = accountId
          ? await store.reconnect(accountId, revision!, token, beforeCommit, mode, renewal)
          : await store.connect(token, label, beforeCommit, mode, renewal);
        return publicAccount(result);
      } finally { connecting = false; }
    },

    async githubAuthor(value: unknown) {
      await enabledState();
      const input = inputObject(value);
      const key = inputUuid(input.id);
      const account = (await (await backend()).list()).find(item => item.accountKey === key);
      if (!account || account.revision !== input.revision) return fail('ACCOUNT_CHANGED');
      const author = input.author;
      if (author !== null && !validAuthor(author)) return fail('BAD_INPUT');
      await update(saved => {
        if (author === null) { if (saved.authors) delete saved.authors[key]; }
        else (saved.authors ??= {})[key] = { name: author.name, email: author.email };
      });
    },

    // Resolve only public metadata, never a GitHub credential, for a workbench operation.
    async gitIdentity(value: unknown, cwd: string) {
      const input = inputObject(value);
      const scope = await options.resolveScope(readScope(input.scope));
      if (scope.worktree !== cwd) return fail('STALE');
      const saved = await enabledState();
      const key = inputUuid(input.id);
      const once = inputBoolean(input.once);
      if (!once && (await selections(saved, scope)).selectedId !== key) return fail('ACCOUNT_CHANGED');
      const account = (await (await backend()).list()).find(item => item.accountKey === key);
      const author = saved.authors?.[key];
      if (!account || account.revision !== input.revision || (once && !author) || hash(author) !== hash(input.author)) return fail('ACCOUNT_CHANGED');
      return { login: account.login, author };
    },

    async githubDisconnect(value: unknown, checkOwner = () => {}) {
      await state();
      const input = inputObject(value);
      const key = inputUuid(input.id), revision = inputUuid(input.revision);
      const store = await backend();
      const account = (await store.list()).find(item => item.accountKey === key && item.revision === revision);
      if (!account) return fail('ACCOUNT_CHANGED');
      if (options.confirmDisconnect && !await options.confirmDisconnect(publicAccount(account))) return false;
      checkOwner();
      await store.disconnect(key, revision);
      await update(saved => { if (saved.authors) delete saved.authors[key]; });
      // Keep explicit selection ids, so a disconnected session override never falls back.
      for (const [key, item] of pending) if (item.pin.account === account.accountKey) pending.delete(key);
      return true;
    },

    async githubSelect(value: unknown) {
      const input = inputObject(value);
      const scope = input.scope === 'global' ? undefined : await options.resolveScope(readScope(input.scope));
      const connectionId = input.connectionId === null ? null : inputUuid(input.connectionId);
      if (connectionId && !(await (await backend()).list()).some(item => item.accountKey === connectionId)) return fail('ACCOUNT_CHANGED');
      await update(saved => {
        if (!scope) {
          if (connectionId) saved.globalConnectionId = connectionId;
          else delete saved.globalConnectionId;
          return;
        }
        const choices = scope.sessionId ? saved.sessions : saved.projects;
        const key = selectKey(scope.project, scope.sessionId);
        if (!connectionId) delete choices[key];
        else {
          if (!choices[key] && Object.keys(choices).length >= sessionLimit) return fail('LIMIT');
          choices[key] = connectionId;
        }
      });
    },

    async githubRead<Q extends GitHubQuery>(value: { scope: GitHubScope; query: Q }): Promise<GitHubReadResult<Q>> {
      const raw = inputObject(value);
      const scope = readScope(raw.scope), query = readQuery(raw.query);
      const ctx = await context(scope);
      if (query.kind === 'branch-related' && (query.sha !== ctx.pin.headSha || query.branch !== (ctx.pin.branch ?? null)))
        return fail('HEAD_CHANGED');
      if (query.kind === 'pull' && query.headSource
        && (query.headSha !== ctx.pin.headSha || !sameGitHubHeadSource(query.headSource, ctx.pin.headSource))) return fail('HEAD_CHANGED');
      const result = await ctx.access.client.read(query);
      const trackSource = query.kind === 'branch-related' || (query.kind === 'pull' && Boolean(query.headSource));
      await unchanged(ctx.pin, query.kind === 'related' || trackSource, trackSource);
      return result as GitHubReadResult<Q>;
    },

    async githubChooseAsset(value: unknown, owner: string, checkOwner: () => void) {
      clean();
      if (files.size >= 6) return fail('LIMIT');
      const scope = readScope(value);
      const ctx = await context(scope);
      const path = await options.chooseAsset();
      if (!path) return null;
      checkOwner();
      const canonical = await realpath(path, { encoding: 'utf8' }).catch(() => fail('ASSET_CHANGED'));
      const name = basename(canonical);
      if (!/^[\p{L}\p{N}][\p{L}\p{N} ._()+-]{0,199}$/u.test(name) || name !== basename(path)
        || redact(name, ctx.account.token) !== name) return fail('ASSET_NAME_UNSUPPORTED');
      const blob = await assetBlob(canonical);
      const sha256 = await assetDigest(blob).catch(() => fail('ASSET_CHANGED'));
      await unchanged(ctx.pin);
      const verified = await context(scope);
      if (hash(verified.pin) !== hash(ctx.pin)) return fail('ASSET_CHANGED');
      await unchanged(ctx.pin);
      checkOwner();
      if (files.size >= 6) return fail('LIMIT');
      const grant = { id: randomUUID(), name, size: blob.size, sha256 };
      files.set(grant.id, { ...grant, path: canonical, pin: ctx.pin, expires: now() + fileWindow, owner });
      return grant;
    },

    async githubPrepare(value: unknown, owner: string) {
      clean();
      if (pending.size >= 32) return fail('LIMIT');
      const raw = inputObject(value);
      const scope = readScope(raw.scope), mutation = parseMutation(raw.mutation);
      const ctx = await context(scope);
      if (ctx.account.mode === 'read') return fail('READ_ONLY');
      if (redact(JSON.stringify(mutation), ctx.account.token) !== JSON.stringify(mutation)) return fail('BAD_INPUT');
      const file = mutation.kind === 'release-asset' ? files.get(mutation.assetGrant) : undefined;
      if (mutation.kind === 'release-asset') checkFile(file, ctx.pin, owner);
      const head = await headContext(ctx, mutation);
      const operation = await prepareMutation(ctx.access.client, mutation, { head: head?.client, file });
      rejectPending(await state(), actionLock(ctx.pin, operation.lock));
      await unchanged(ctx.pin);
      if (file) checkFile(file, ctx.pin, owner);
      if (operation.lines.some(line => line.length > 70_000)) return fail('REVIEW_TOO_LARGE');
      const preview: GitHubPreview = {
        id: randomUUID(), kind: mutation.kind, repository: ctx.pin.repository, account: ctx.access.actor,
        connectionLabel: display(redact(ctx.account.label, ctx.account.token)).replace(/[\u202a-\u202e\u2066-\u2069]/gu, ''),
        releaseChannel: operation.releaseChannel,
        target: display(redact(operation.target, ctx.account.token)),
        lines: operation.lines.map(line => redact(line, ctx.account.token)),
        expiresAt: now() + approvalWindow, requiredChecks: operation.requiredChecks,
      };
      pending.set(preview.id, { preview, owner, pin: ctx.pin, operation, mutation, file,
        headPin: head ? { slug: head.client.slug, repositoryId: head.repositoryId } : undefined });
      return preview;
    },

    async githubConfirm(value: unknown, owner: string, checkOwner: () => void, autoApprove = false, signal?: AbortSignal) {
      clean();
      const operationId = inputUuid(inputObject(value).id);
      const item = pending.get(operationId);
      if (!item || item.owner !== owner) return fail('STALE');
      pending.delete(operationId);
      const { preview, pin, mutation, operation, file } = item;
      const lock = actionLock(pin, operation.lock);
      if (inFlight.has(lock)) return fail('BUSY');
      inFlight.add(lock);
      let snapshot: Awaited<ReturnType<typeof snapshotAsset>> | undefined;
      const outcome = { id: preview.id, kind: preview.kind, repository: preview.repository, account: preview.account, target: preview.target };
      try {
        await unchanged(pin);
        if (file) checkFile(file, pin, owner);
        checkOwner();
        const checks = preview.requiredChecks;
        if (preview.kind === 'pull-merge' && (checks?.headSha === undefined
          || (checks.state !== 'none' && checks.state !== 'passing'))) return fail('REQUIRED_CHECKS_UNVERIFIED');
        if (!autoApprove && !await approval(signal, preview.expiresAt, stop => options.confirm(preview, stop)))
          return { ...outcome, status: 'cancelled' as const };
        checkOwner();
        if (now() >= preview.expiresAt) return fail('STALE');
        if (file) {
          checkFile(file, pin, owner);
          files.delete(file.id);
          snapshot = await snapshotAsset(file);
        }
        await unchanged(pin);
        const ctx = await context(pin.scope);
        const head = await headContext(ctx, mutation);
        const headPin = head && { slug: head.client.slug, repositoryId: head.repositoryId };
        if (ctx.account.mode === 'read' || hash(pin) !== hash(ctx.pin) || hash(item.headPin) !== hash(headPin) || ctx.access.actor !== preview.account)
          return fail('STALE');
        const latest = await prepareMutation(ctx.access.client, mutation, { head: head?.client, file });
        if (latest.lock !== operation.lock || latest.snapshot !== operation.snapshot) return fail('STALE');
        const receipt: Receipt = {
          ...outcome, status: 'unknown', project: selectKey(pin.project), lock, accountKey: pin.account,
          accountId: pin.accountId, repositoryId: pin.repositoryId, startedAt: now(), evidence: latest.evidence,
        };
        await update(saved => {
          if (!saved.enabled || saved.receipts.filter(item => item.status === 'unknown').length >= receiptLimit) return fail('UNAVAILABLE');
          rejectPending(saved, lock);
          saved.receipts = [receipt, ...saved.receipts.filter(item => item.status === 'unknown'),
            ...saved.receipts.filter(item => item.status !== 'unknown').slice(0, receiptLimit - 1)];
        });
        try {
          // Journal first so a process exit after dispatch is recoverable. No
          // async operation touches the network after these final local pins
          // until the single intended write is sent.
          await unchanged(pin);
          checkOwner();
          if (now() >= preview.expiresAt) return fail('STALE');
        } catch (error) {
          receipt.status = 'rejected';
          receipt.code = errorCode(error);
        }
        if (receipt.status === 'unknown') {
          try {
            receipt.url = await sendMutation(latest, ctx.access.client, {
              blob: snapshot?.blob, graph: (query, vars) => transport.graph(ctx.account.token, query, vars),
            });
            receipt.status = 'succeeded';
          } catch (error) {
            receipt.code = errorCode(error);
            if (confirmedRejection(error)) receipt.status = 'rejected';
          }
        }
        // A response may succeed when the local disk becomes unavailable.
        // Durable state stays unknown and callers must explicitly reconcile it.
        try { await finish(receipt); }
        catch { return { ...outcome, status: 'unknown' as const, code: 'JOURNAL_UNAVAILABLE' }; }
        return publicReceipt(receipt);
      } finally {
        await snapshot?.cleanup();
        inFlight.delete(lock);
      }
    },

    async githubReceipts(value: unknown) {
      const scope = await options.resolveScope(readScope(value));
      const saved = await state();
      return saved.receipts.filter(item => item.project === selectKey(scope.project)).slice(0, receiptLimit).map(publicReceipt);
    },

    async githubVerify(value: unknown, checkOwner: () => void) {
      const generation = enableGeneration;
      const saved = await enabledState();
      const receipt = saved.receipts.find(item => item.id === inputUuid(inputObject(value).id));
      if (!receipt) return fail('STALE');
      if (receipt.status !== 'unknown') return publicReceipt(receipt);
      if (inFlight.has(receipt.lock)) return fail('BUSY');
      inFlight.add(receipt.lock);
      try {
        const account = await credential(receipt.accountKey);
        if (account.accountId !== receipt.accountId) return fail('ACCOUNT_CHANGED');
        if (enableGeneration !== generation) return fail('STALE');
        const access = await api(receipt.repository, account);
        if (access.repositoryId !== receipt.repositoryId) return fail('REPOSITORY_CHANGED');
        const result = await observedMutation(access.client, receipt.evidence, receipt.startedAt);
        await enabledState();
        if ((await credential(receipt.accountKey)).revision !== account.revision
          || enableGeneration !== generation) return fail('STALE');
        checkOwner();
        if (result.observed) {
          receipt.status = 'observed';
          receipt.url = result.url;
          delete receipt.code;
          await finish(receipt);
        }
        return publicReceipt(receipt);
      } finally { inFlight.delete(receipt.lock); }
    },
  };
  function finish(receipt: Receipt) {
    return update(saved => {
      const index = saved.receipts.findIndex(item => item.id === receipt.id);
      if (index < 0) return fail('UNAVAILABLE');
      saved.receipts[index] = receipt;
    });
  }
  return service;
}
export function errorCode(error: unknown) {
  if (error instanceof GitHubError || error instanceof GitHubAccountError) return error.code;
  if (error instanceof Error && /^github:[A-Z_]+$/u.test(error.message)) return error.message.slice(7);
  return 'UNAVAILABLE';
}
