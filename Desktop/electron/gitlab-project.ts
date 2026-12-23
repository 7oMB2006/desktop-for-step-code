import type {
  GitLabIssue, GitLabMergeRequest, GitLabMutation, GitLabNote, GitLabPipeline, GitLabQuery, GitLabRelease,
} from '../src/gitlab-contract';
import { fail, gitlabApi, gitlabId, gitlabSha, gitlabText, nativeId, record } from './gitlab-rest';
import { gitlabLogin, type GitLabCredential } from './gitlab-vault';

const plain = (value: unknown, token: string) => gitlabText(value, token);
const author = (value: unknown, token: string) => plain(record(value ?? {}).username, token);
const branchRef = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 255
  && !/[\s\u0000-\u001f\u007f\\~^:?*\[\]]|\.\.|@\{|\/\/|^[-/.]|[/.]$/u.test(value)
  && !value.split('/').some(segment => segment.startsWith('.') || segment.endsWith('.lock'));
const targetLink = (origin: string, repository: string, area: string, key: string | number) =>
  `${origin}/${repository}/-/${area}/${encodeURIComponent(key)}`;
const publicationText = (value: unknown, limit: number, required: boolean): value is string =>
  typeof value === 'string' && value.length <= limit && (!required || Boolean(value.trim())) && gitlabText(value) === value
  // A GitLab note or description can execute quick actions as well as publish prose.
  && !/^[\s\p{Cf}\p{Z}]*\//mu.test(value) && !/^:[\w+-]+:$/u.test(value.trim());

export async function gitlabActor(api: ReturnType<typeof gitlabApi>) {
  const actor = record(await api.get('user'));
  if (actor.state !== 'active' || !gitlabLogin(actor.username)) return fail('NOT_VERIFIED');
  return { accountId: nativeId(actor.id), login: actor.username };
}

export async function gitlabProject(account: GitLabCredential, repository: string, fetcher: typeof fetch, guard: () => void) {
  const { origin, token } = account;
  const api = gitlabApi(origin, token, fetcher, guard);
  const raw = record(await api.get(`projects/${encodeURIComponent(repository)}`));
  if (raw.path_with_namespace !== repository) return fail('REMOTE_CHANGED');
  const projectId = nativeId(raw.id);
  const path = `projects/${projectId}`;
  const issue = (value: unknown, area: string): GitLabIssue => {
    const item = record(value);
    if (item.project_id !== projectId) return fail('UNVERIFIED_RESPONSE');
    const number = nativeId(item.iid);
    return { number, title: plain(item.title, token), body: plain(item.description, token),
      state: plain(item.state, token), author: author(item.author, token), url: targetLink(origin, repository, area, number) };
  };
  const mergeRequest = (value: unknown): GitLabMergeRequest => {
    const item = record(value);
    if (item.target_project_id !== projectId || !branchRef(item.source_branch) || !branchRef(item.target_branch)) return fail('UNVERIFIED_RESPONSE');
    return { ...issue(item, 'merge_requests'), draft: item.draft !== false, headSha: gitlabSha(item.sha) ? item.sha : '',
      sourceBranch: item.source_branch, targetBranch: item.target_branch,
      mergeStatus: plain(item.detailed_merge_status, token), projectId, sourceProjectId: nativeId(item.source_project_id),
      squash: item.squash === true };
  };
  const note = (value: unknown): GitLabNote => {
    const item = record(value);
    return { id: nativeId(item.id), body: plain(item.body, token), author: author(item.author, token), system: item.system === true };
  };
  const pipeline = (value: unknown): GitLabPipeline => {
    const item = record(value);
    const id = nativeId(item.id);
    return { id, name: plain(item.name, token), status: plain(item.status, token),
      sha: gitlabSha(item.sha) ? item.sha : '', ref: plain(item.ref, token),
      url: item.project_id === undefined || item.project_id === projectId ? targetLink(origin, repository, 'pipelines', id) : '' };
  };
  const release = (value: unknown): GitLabRelease => {
    const item = record(value);
    const tag = plain(item.tag_name, token);
    return { tag, title: plain(item.name, token), body: plain(item.description, token),
      releasedAt: plain(item.released_at, token), url: tag && tag !== '.' && tag !== '..' ? targetLink(origin, repository, 'releases', tag) : '' };
  };
  function mrPath(number: number) { return `${path}/merge_requests/${number}`; }
  async function getMR(number: number) {
    const value = record(await api.get(mrPath(number)));
    const result = mergeRequest(value);
    if (result.number !== number) return fail('REMOTE_CHANGED');
    return { result, value };
  }
  async function page<T>(resource: string, number: number, present: (value: unknown) => T, params?: Record<string, string>) {
    const page = await api.page(`${path}/${resource}`, number, params);
    return { items: page.items.map(present), complete: page.complete };
  }
  async function read(query: GitLabQuery) {
    if (!query || typeof query !== 'object') return fail('BAD_INPUT');
    const number = 'page' in query ? query.page ?? 1 : 1;
    if (!gitlabId(number) || number > 1000) return fail('BAD_INPUT');
    switch (query.kind) {
      case 'merge-requests':
        if (query.state !== undefined && !['all', 'opened', 'closed', 'merged'].includes(query.state)) return fail('BAD_INPUT');
        return page('merge_requests', number, mergeRequest, { scope: 'all', state: query.state ?? 'all' });
      case 'merge-request': {
        if (!gitlabId(query.number)) return fail('BAD_INPUT');
        const [{ result, value }, notes] = await Promise.all([
          getMR(query.number), page(`merge_requests/${query.number}/notes`, 1, note),
        ]);
        return { mergeRequest: result, notes, pipeline: value.head_pipeline ? pipeline(value.head_pipeline) : undefined };
      }
      case 'issues': return page('issues', number, item => issue(item, 'issues'), { scope: 'all' });
      case 'pipelines': return page('pipelines', number, pipeline);
      case 'releases': return page('releases', number, release);
      default: return fail('BAD_INPUT');
    }
  }
  async function branch(name: string) {
    const remote = record(await api.get(`${path}/repository/branches/${encodeURIComponent(name)}`));
    const commit = record(remote.commit).id;
    if (remote.name !== name || !gitlabSha(commit)) return fail('UNVERIFIED_RESPONSE');
    return commit;
  }
  const role = () => {
    const permissions = record(raw.permissions ?? {});
    return Math.max(...['project_access', 'group_access'].map(name => {
      const level = record(permissions[name] ?? {}).access_level;
      return gitlabId(level) ? level : 0;
    }));
  };
  async function snapshot(mutation: GitLabMutation, local: { branch?: string; headSha?: string }) {
    const [actor, tokenInfo] = await Promise.all([
      gitlabActor(api), api.get('personal_access_tokens/self').then(record),
    ]);
    if (actor.accountId !== account.accountId || actor.login !== account.login) return fail('ACCOUNT_CHANGED');
    if (tokenInfo.user_id !== actor.accountId || tokenInfo.active !== true || tokenInfo.revoked !== false
      || !Array.isArray(tokenInfo.scopes) || !tokenInfo.scopes.includes('api')) return fail('FORBIDDEN');
    if (raw.archived !== false) return fail('FORBIDDEN');
    const prefix = [projectId, actor.accountId, role(), mutation.headSha];
    if (mutation.kind === 'merge-request-create') {
      if (role() < 30) return fail('FORBIDDEN');
      if (local.branch !== mutation.sourceBranch || local.headSha !== mutation.headSha) return fail('HEAD_CHANGED');
      const [sourceSha, targetSha] = await Promise.all([branch(mutation.sourceBranch), branch(mutation.targetBranch)]);
      if (sourceSha !== mutation.headSha) return fail('HEAD_CHANGED');
      return { fingerprint: JSON.stringify([...prefix, mutation.sourceBranch, mutation.targetBranch, targetSha]),
        target: `${mutation.sourceBranch} -> ${mutation.targetBranch}`,
        lines: [mutation.title, `${mutation.sourceBranch} @ ${sourceSha}`, `${mutation.targetBranch} @ ${targetSha}`, mutation.body] };
    }
    const { result: mr, value } = await getMR(mutation.number);
    if (mr.headSha !== mutation.headSha) return fail('HEAD_CHANGED');
    const target = `!${mr.number}`;
    const fingerprint = [...prefix, nativeId(value.id), mr.state, mr.sourceProjectId, mr.sourceBranch, mr.targetBranch, mr.title];
    if (mutation.kind === 'merge-request-comment') {
      if (role() < 10 || value.discussion_locked === true) return fail('FORBIDDEN');
      return { fingerprint: JSON.stringify(fingerprint), target, lines: [mr.title, mr.headSha, mutation.body] };
    }
    if (record(value.user ?? {}).can_merge !== true) return fail('FORBIDDEN');
    if (mr.state !== 'opened' || mr.draft || mr.mergeStatus !== 'mergeable' || value.has_conflicts !== false
      || value.merge_when_pipeline_succeeds !== false || value.auto_merge_enabled === true
      || value.force_remove_source_branch !== false || raw.merge_trains_enabled === true) return fail('MERGE_BLOCKED');
    const mergeMethod = raw.merge_method;
    if (mergeMethod !== 'merge' && mergeMethod !== 'rebase_merge' && mergeMethod !== 'ff') return fail('MERGE_BLOCKED');
    if (!['never', 'always', 'default_on', 'default_off'].includes(String(raw.squash_option))
      || typeof value.squash !== 'boolean' || typeof value.squash_on_merge !== 'boolean') return fail('MERGE_BLOCKED');
    const targetSha = await branch(mr.targetBranch);
    const plannedSquash = value.squash_on_merge;
    const pipelineRaw = record(value.head_pipeline ?? {});
    return { fingerprint: JSON.stringify([...fingerprint, mergeMethod, raw.squash_option, plannedSquash, targetSha,
      pipelineRaw.id, pipelineRaw.sha, pipelineRaw.status, value.force_remove_source_branch]), target,
      lines: [mr.title, `${mr.sourceBranch} @ ${mr.headSha}`, `${mr.targetBranch} @ ${targetSha}`,
        `merge_method: ${mergeMethod}`, `squash_on_merge: ${plannedSquash}`,
        ...(plain(pipelineRaw.status, token) ? [`pipeline: ${plain(pipelineRaw.status, token)}`] : [])] };
  }
  async function write(mutation: GitLabMutation, validate: () => void) {
    if (mutation.kind === 'merge-request-create') {
      const created = record(await api.write(`${path}/merge_requests`, 'POST', {
        source_branch: mutation.sourceBranch, target_branch: mutation.targetBranch,
        title: mutation.title, description: mutation.body, remove_source_branch: false,
      }, validate));
      const { result, value } = await getMR(nativeId(created.iid));
      if (value.id !== created.id || result.headSha !== mutation.headSha || result.sourceProjectId !== projectId
        || result.sourceBranch !== mutation.sourceBranch || result.targetBranch !== mutation.targetBranch
        || value.title !== mutation.title || (value.description ?? '') !== mutation.body
        || record(value.author ?? {}).id !== account.accountId) return fail('OUTCOME_UNKNOWN');
      return result.url;
    }
    if (mutation.kind === 'merge-request-comment') {
      const created = record(await api.write(`${mrPath(mutation.number)}/notes`, 'POST', { body: mutation.body }, validate));
      const retrieved = record(await api.get(`${mrPath(mutation.number)}/notes/${nativeId(created.id)}`));
      if (retrieved.id !== created.id || retrieved.project_id !== projectId || retrieved.noteable_iid !== mutation.number
        || retrieved.noteable_type !== 'MergeRequest' || retrieved.system !== false || retrieved.body !== mutation.body
        || record(retrieved.author ?? {}).id !== account.accountId) return fail('OUTCOME_UNKNOWN');
      return `${targetLink(origin, repository, 'merge_requests', mutation.number)}#note_${created.id}`;
    }
    const merged = record(await api.write(`${mrPath(mutation.number)}/merge`, 'PUT', {
      sha: mutation.headSha, should_remove_source_branch: false,
    }, validate));
    const { result, value } = await getMR(mutation.number);
    if (value.id !== merged.id || result.headSha !== mutation.headSha || result.state !== 'merged'
      || record(value.merge_user ?? {}).id !== account.accountId) return fail('OUTCOME_UNKNOWN');
    return result.url;
  }
  return { read, snapshot, write };
}

export function gitlabMutation(value: unknown): GitLabMutation {
  const row = record(value);
  if (!gitlabSha(row.headSha)) return fail('BAD_INPUT');
  if (row.kind === 'merge-request-create' && branchRef(row.sourceBranch) && branchRef(row.targetBranch)
    && row.sourceBranch !== row.targetBranch && publicationText(row.title, 255, true) && !/\r|\n/u.test(row.title)
    && publicationText(row.body, 20_000, false)) return { kind: row.kind, headSha: row.headSha, sourceBranch: row.sourceBranch,
      targetBranch: row.targetBranch, title: row.title.trim(), body: row.body.trim() };
  if (row.kind === 'merge-request-comment' && gitlabId(row.number) && publicationText(row.body, 20_000, true))
    return { kind: row.kind, headSha: row.headSha, number: row.number, body: row.body.trim() };
  if (row.kind === 'merge-request-merge' && gitlabId(row.number))
    return { kind: row.kind, headSha: row.headSha, number: row.number };
  return fail('BAD_INPUT');
}
