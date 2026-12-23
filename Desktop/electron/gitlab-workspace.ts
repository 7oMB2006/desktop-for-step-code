import { createHash, randomUUID } from 'node:crypto';
import type { GitHubScope } from '../src/github-contract';
import type {
  GitLabBridge, GitLabConnection, GitLabMutation, GitLabOutcome, GitLabPreview, GitLabQuery, GitLabReadResult,
} from '../src/gitlab-contract';
import { gitlabLocal } from './gitlab-local';
import { gitlabActor, gitlabMutation, gitlabProject } from './gitlab-project';
import { fail, gitlabApi, GitLabError, gitlabOrigin, gitlabToken, record } from './gitlab-rest';
import { createGitLabVault, gitlabLabel, gitlabUuid, publicAccount, type GitLabStorage } from './gitlab-vault';

export const gitlabCode = (error: unknown) => error instanceof GitLabError ? error.code : 'UNAVAILABLE';
type Scope = { project: string; worktree: string; sessionId?: string };
type Guard = () => void;
type Pin = {
  scope: GitHubScope;
  target: string;
  worktree: string;
  sessionId?: string;
  revision: string;
  accountId: string;
  generation: number;
};
type Pending = { pin: Pin; preview: GitLabPreview; owner: string; mutation: GitLabMutation; fingerprint: string; writeKey: string };
const emptyGuard = () => undefined;
const ttl = 90_000;
function checkedScope(value: unknown): GitHubScope {
  const { workspace, remote, sessionId } = record(value);
  if (typeof workspace !== 'string' || !workspace || workspace.length > 2000 || workspace.includes('\0'))
    return fail('BAD_INPUT');
  const optional = (value: unknown, limit: number): value is string | undefined =>
    value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= limit && !value.includes('\0'));
  if (!optional(remote, 200) || !optional(sessionId, 300)) return fail('BAD_INPUT');
  return { workspace, remote, sessionId };
}
const equalPin = (left: Pin, right: Pin) =>
  left.target === right.target && left.worktree === right.worktree && left.sessionId === right.sessionId
  && left.revision === right.revision && left.accountId === right.accountId && left.generation === right.generation;

export function createGitLabWorkspace(options: {
  directory: string;
  storage: GitLabStorage;
  resolveScope(scope: GitHubScope): Promise<Scope>;
  enterCredential(origin: string, reconnect: boolean): Promise<string | undefined>;
  confirmDisconnect(account: GitLabConnection): Promise<boolean>;
  confirm(preview: GitLabPreview): Promise<boolean>;
  fetch?: typeof fetch;
  local?: typeof gitlabLocal;
}) {
  const vault = createGitLabVault(options.directory, options.storage);
  const fetcher = options.fetch ?? fetch;
  const local = options.local ?? gitlabLocal;
  const pending = new Map<string, Pending>();
  let confirming = false;
  async function repository(scope: GitHubScope, origins: ReadonlySet<string>) {
    const resolved = await options.resolveScope(scope);
    const info = await local(resolved.worktree, scope.remote);
    const remotes = info?.remotes.filter(remote => remote.origin === 'https://gitlab.com' || origins.has(remote.origin)) ?? [];
    const remote = scope.remote ? remotes.find(remote => remote.name === scope.remote) : remotes.length === 1 ? remotes[0] : undefined;
    const key = info && remote && createHash('sha256').update(
      JSON.stringify([resolved.project, info.commonDir, remote.origin, remote.repository, remote.name])).digest('hex');
    return { info, remotes, remote, key, sessionId: resolved.sessionId };
  }
  async function context(scope: GitHubScope, guard: Guard) {
    const { state, generation } = await vault.read();
    const check = () => { guard(); if (generation !== vault.generation()) return fail('STALE'); };
    check();
    if (!state.enabled) return fail('DISABLED');
    const repo = await repository(scope, new Set(state.accounts.map(account => account.origin)));
    check();
    if (!repo.key || !repo.remote || !repo.info) return fail('REMOTE_REQUIRED');
    const id = state.selections.find(row => row.key === repo.key)?.account;
    const account = state.accounts.find(row => row.id === id && row.origin === repo.remote?.origin);
    if (!account) return fail('ACCOUNT_REQUIRED');
    const containsCredential = (value: string) => state.accounts.some(item => value.includes(item.token));
    if (containsCredential(repo.remote.repository) || containsCredential(repo.remote.name)) return fail('REMOTE_CHANGED');
    const pin: Pin = { scope, target: repo.key, worktree: repo.info.root, sessionId: repo.sessionId,
      revision: account.revision, accountId: account.id, generation };
    return { ...repo, info: repo.info, remote: repo.remote, pin, account, check, containsCredential, unresolved: state.unresolved };
  }
  async function gitlabStatus(value: unknown, guard: Guard = emptyGuard) {
    const { state, storageUnavailable } = await vault.read().then(({ state }) => ({ state, storageUnavailable: false }),
      () => ({ state: { enabled: false, accounts: [], selections: [] }, storageUnavailable: true }));
    const repo = value === undefined ? undefined : await repository(checkedScope(value), new Set(state.accounts.map(account => account.origin)));
    guard();
    const connections = state.accounts.map(publicAccount);
    const projectPath = repo?.remote?.repository, origin = repo?.remote?.origin;
    const selected = state.selections.find(row => row.key === repo?.key)?.account;
    return { enabled: state.enabled, storageUnavailable, connections, repository: projectPath, origin, remotes: repo?.remotes ?? [],
      selectedId: connections.find(account => account.id === selected && account.origin === origin)?.id,
      branch: repo?.info?.branch, headSha: repo?.info?.headSha };
  }
  async function gitlabSetEnabled(value: unknown, guard: Guard = emptyGuard) {
    if (typeof value !== 'boolean') return fail('BAD_INPUT');
    await vault.update(state => { state.enabled = value; }, guard);
  }
  async function gitlabConnect(value: unknown, guard: Guard = emptyGuard) {
    const row = record(value);
    const origin = gitlabOrigin(row.origin);
    const id = row.id, revision = row.revision;
    if (!origin || ((id !== undefined || revision !== undefined) && (!gitlabUuid(id) || !gitlabUuid(revision))))
      return fail('BAD_INPUT');
    const old = await vault.read();
    const check = () => { guard(); if (old.generation !== vault.generation()) return fail('STALE'); };
    if (!old.state.enabled) return fail('DISABLED');
    const previous = old.state.accounts.find(account => account.id === id);
    if (id && (!previous || previous.revision !== revision || previous.origin !== origin)) return fail('ACCOUNT_CHANGED');
    const label = row.label ?? previous?.label ?? '';
    if (!gitlabLabel(label)) return fail('BAD_INPUT');
    check();
    const token = await options.enterCredential(origin, Boolean(id));
    check();
    if (token === undefined) return null;
    if (!gitlabToken(token) || label.includes(token) || origin.includes(token)) return fail('BAD_INPUT');
    if (old.state.accounts.some(account => account.id !== id && account.token === token)) return fail('ALREADY_LINKED');
    const actor = await gitlabActor(gitlabApi(origin, token, fetcher, check));
    if (actor.login.includes(token)) return fail('NOT_VERIFIED');
    return vault.update(state => {
      if (!state.enabled) return fail('DISABLED');
      if (previous && previous.accountId !== actor.accountId) return fail('ACCOUNT_CHANGED');
      if (state.accounts.some(account => account.id !== id && (account.token === token
        || (account.origin === origin && account.accountId === actor.accountId && account.label === label)))) return fail('ALREADY_LINKED');
      const account = { id: previous?.id ?? randomUUID(), revision: randomUUID(), label, origin, token, ...actor };
      const index = state.accounts.findIndex(entry => entry.id === account.id);
      if (index < 0) {
        if (state.accounts.length >= 20) return fail('ACCOUNT_LIMIT');
        state.accounts.push(account);
      } else state.accounts[index] = account;
      return publicAccount(account);
    }, check);
  }
  async function gitlabDisconnect(value: unknown, guard: Guard = emptyGuard) {
    const { id, revision } = record(value);
    if (!gitlabUuid(id) || !gitlabUuid(revision)) return fail('BAD_INPUT');
    const { state } = await vault.read();
    const account = state.accounts.find(item => item.id === id && item.revision === revision);
    if (!account) return fail('ACCOUNT_CHANGED');
    guard();
    if (!await options.confirmDisconnect(publicAccount(account))) return false;
    await vault.update(state => {
      if (!state.accounts.some(item => item.id === id && item.revision === revision)) return fail('ACCOUNT_CHANGED');
      state.accounts = state.accounts.filter(item => item.id !== id);
      state.selections = state.selections.filter(item => item.account !== id);
    }, guard);
    return true;
  }
  async function gitlabSelect(value: unknown, guard: Guard = emptyGuard) {
    const row = record(value), scope = checkedScope(row.scope), id = row.connectionId;
    if (id !== null && !gitlabUuid(id)) return fail('BAD_INPUT');
    const active = await vault.read();
    const repo = await repository(scope, new Set(active.state.accounts.map(account => account.origin)));
    if (!repo.key || !repo.remote) return fail('REMOTE_REQUIRED');
    const key = repo.key;
    await vault.update(state => {
      if (!state.enabled) return fail('DISABLED');
      if (id !== null && !state.accounts.some(item => item.id === id && item.origin === repo.remote?.origin))
        return fail('ACCOUNT_CHANGED');
      state.selections = state.selections.filter(row => row.key !== key);
      if (id !== null) {
        if (state.selections.length >= 128) return fail('SELECTION_LIMIT');
        state.selections.push({ key, account: id });
      }
    }, () => { guard(); if (active.generation !== vault.generation()) return fail('STALE'); });
  }
  async function gitlabRead<Q extends GitLabQuery>(value: Parameters<GitLabBridge['gitlabRead']>[0] & { query: Q },
    guard: Guard = emptyGuard): Promise<GitLabReadResult<Q>> {
    const scope = checkedScope(value?.scope);
    const selected = await context(scope, guard);
    const service = await gitlabProject(selected.account, selected.remote.repository, fetcher, selected.check);
    const result = await service.read(value.query);
    const now = await context(scope, guard);
    if (!equalPin(selected.pin, now.pin)) return fail('STALE');
    return result as GitLabReadResult<Q>;
  }
  async function gitlabPrepare(value: unknown, owner: string, guard: Guard = emptyGuard) {
    const row = record(value), scope = checkedScope(row.scope), mutation = gitlabMutation(row.mutation);
    const selected = await context(scope, guard);
    if (selected.containsCredential(JSON.stringify(mutation))) return fail('BAD_INPUT');
    const writeKey = createHash('sha256').update(JSON.stringify([
      selected.account.origin, selected.remote.repository, selected.account.accountId, mutation,
    ])).digest('hex');
    if (selected.unresolved.includes(writeKey)) return fail('OUTCOME_UNKNOWN');
    const service = await gitlabProject(selected.account, selected.remote.repository, fetcher, selected.check);
    const snapshot = await service.snapshot(mutation, selected.info);
    const now = await context(scope, guard);
    if (!equalPin(selected.pin, now.pin)) return fail('STALE');
    for (const [key, item] of pending) if (item.owner === owner || item.preview.expiresAt <= Date.now()) pending.delete(key);
    if (pending.size >= 32) return fail('BUSY');
    const id = randomUUID();
    const preview: GitLabPreview = { id, kind: mutation.kind, origin: selected.account.origin,
      repository: selected.remote.repository, account: selected.account.login, connectionLabel: selected.account.label,
      target: snapshot.target, lines: snapshot.lines, expiresAt: Date.now() + ttl };
    pending.set(id, { pin: selected.pin, preview, owner, mutation, fingerprint: snapshot.fingerprint, writeKey });
    return preview;
  }
  async function gitlabConfirm(value: unknown, owner: string, guard: Guard = emptyGuard): Promise<GitLabOutcome> {
    const { id } = record(value);
    if (!gitlabUuid(id)) return fail('BAD_INPUT');
    const draft = pending.get(id);
    if (!draft || draft.owner !== owner) return fail('STALE');
    pending.delete(id);
    const { origin, repository, account, kind, target } = draft.preview;
    const result = (status: GitLabOutcome['status'], code?: string, url?: string): GitLabOutcome =>
      ({ id, origin, repository, account, kind, target, status, code, url });
    if (draft.preview.expiresAt <= Date.now()) return result('rejected', 'STALE');
    if (confirming) return result('rejected', 'BUSY');
    confirming = true;
    const key = draft.writeKey;
    let dispatched = false;
    let reserved = false;
    let retainReservation = false;
    try {
      const check = () => { guard(); if (draft.preview.expiresAt <= Date.now()) return fail('STALE'); };
      const fresh = async () => {
        check();
        const selected = await context(draft.pin.scope, check);
        if (!equalPin(draft.pin, selected.pin)) return fail('STALE');
        const service = await gitlabProject(selected.account, selected.remote.repository, fetcher, selected.check);
        const snapshot = await service.snapshot(draft.mutation, selected.info);
        if (snapshot.fingerprint !== draft.fingerprint) return fail('STALE');
        const after = await context(draft.pin.scope, check);
        if (!equalPin(draft.pin, after.pin)
          || (draft.mutation.kind === 'merge-request-create'
            && (after.info.branch !== draft.mutation.sourceBranch || after.info.headSha !== draft.mutation.headSha))) return fail('STALE');
        return service;
      };
      await fresh();
      if (!await options.confirm(draft.preview)) return result('cancelled');
      await vault.update(state => {
        if (state.unresolved.includes(key) || state.unresolved.length >= 128) return fail('OUTCOME_UNKNOWN');
        state.unresolved.push(key);
      }, check, false);
      reserved = true;
      const service = await fresh();
      const url = await service.write(draft.mutation, () => {
        check();
        dispatched = true;
      });
      return result('succeeded', undefined, url);
    } catch (error) {
      retainReservation = dispatched && !(error instanceof GitLabError && error.definitiveWriteRejection);
      if (!retainReservation && gitlabCode(error) !== 'OUTCOME_UNKNOWN') return result('rejected', gitlabCode(error));
      const suffix = draft.mutation.kind === 'merge-request-create' ? '' : `/${draft.mutation.number}`;
      return result('unknown', 'OUTCOME_UNKNOWN', `${origin}/${repository}/-/merge_requests${suffix}`);
    } finally {
      if (reserved && !retainReservation) await vault.update(state => {
        state.unresolved = state.unresolved.filter(item => item !== key);
      }, emptyGuard, false).catch(() => undefined);
      confirming = false;
    }
  }
  return { gitlabStatus, gitlabSetEnabled, gitlabConnect, gitlabDisconnect, gitlabSelect, gitlabRead, gitlabPrepare, gitlabConfirm };
}
