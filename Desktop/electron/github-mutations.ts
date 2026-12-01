import { createHash } from 'node:crypto';
import type { GitHubFileGrant, GitHubMutation, GitHubRequiredChecks } from '../src/github-contract';
import { fail, GitHubError, githubSha, type GitHubRemoteClient, type GitHubRow, id, positive, row, rows, segment, userId } from './github-rest';

export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex');
export const githubUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const bad = () => fail('BAD_INPUT');

export function inputObject(value: unknown): GitHubRow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return bad();
  return value as GitHubRow;
}
export function inputString(value: unknown, length: number, multiline = false, blank = false) {
  if (typeof value !== 'string' || value.length > length || (!blank && !value.trim())
    || (multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u).test(value)) return bad();
  return value;
}
export function inputId(value: unknown) { return positive(value) ? value : bad(); }
export function inputUuid(value: unknown) {
  return typeof value === 'string' && githubUuid.test(value) ? value : bad();
}
export function inputSha(value: unknown) {
  return typeof value === 'string' && githubSha.test(value) ? value : bad();
}
export function inputBoolean(value: unknown) { return typeof value === 'boolean' ? value : bad(); }
export function inputRef(value: unknown) {
  const ref = inputString(value, 240);
  if (ref.startsWith('-') || ref.startsWith('refs/') || ref === 'HEAD' || ref === '@'
    || /[ ~^:?*\[\\]|\.\.|@\{/u.test(ref)
    || ref.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock'))) return bad();
  return ref;
}
export function parseMutation(value: unknown): GitHubMutation {
  const input = inputObject(value);
  const title = () => inputString(input.title, 250);
  const body = () => inputString(input.body, 16_000, true, true);
  const pull = () => ({ number: inputId(input.number), headSha: inputSha(input.headSha) });
  const tag = () => ({ tag: inputRef(input.tag), targetSha: inputSha(input.targetSha) });
  const release = () => ({ releaseId: inputId(input.releaseId), ...tag() });
  const releaseFields = () => ({ title: title(), body: body(), prerelease: inputBoolean(input.prerelease) });
  switch (input.kind) {
    case 'issue-create': return { kind: input.kind, title: title(), body: body() };
    case 'issue-comment': return { kind: input.kind, number: inputId(input.number), body: inputString(input.body, 16_000, true) };
    case 'pull-create': {
      const issueNumber = input.issueNumber === undefined ? undefined : inputId(input.issueNumber);
      const content = body();
      const linked = issueNumber && !new RegExp(`(^|[^a-z0-9])#${issueNumber}(?![0-9])`, 'iu').test(content)
        ? `${content}${content ? '\n\n' : ''}Refs #${issueNumber}` : content;
      return {
        kind: input.kind, headRef: inputRef(input.headRef), headSha: inputSha(input.headSha), baseRef: inputRef(input.baseRef),
        title: title(), body: linked, issueNumber,
        headRemote: input.headRemote === undefined ? undefined : inputString(input.headRemote, 200),
      };
    }
    case 'pull-update': return { kind: input.kind, ...pull(), title: title(), body: body() };
    case 'pull-ready': return { kind: input.kind, ...pull() };
    case 'pull-review': {
      if (input.event !== 'APPROVE' && input.event !== 'REQUEST_CHANGES' && input.event !== 'COMMENT') return bad();
      const content = body();
      if (input.event !== 'APPROVE' && !content.trim()) return bad();
      return { kind: input.kind, ...pull(), event: input.event, body: content };
    }
    case 'job-rerun': return { kind: input.kind, ...pull(), runId: inputId(input.runId), attempt: inputId(input.attempt), jobId: inputId(input.jobId) };
    case 'pull-merge': {
      if (input.method !== 'merge' && input.method !== 'squash' && input.method !== 'rebase') return bad();
      return { kind: input.kind, ...pull(), method: input.method };
    }
    case 'release-create': return { kind: input.kind, ...tag(), ...releaseFields() };
    case 'release-update': return { kind: input.kind, ...release(), ...releaseFields() };
    case 'release-asset': return { kind: input.kind, ...release(), assetGrant: inputUuid(input.assetGrant) };
    case 'release-publish': return { kind: input.kind, ...release() };
    default: return bad();
  }
}

type Operation = {
  requiredChecks?: GitHubRequiredChecks;
  target: string;
  lock: string;
  snapshot: string;
  lines: string[];
  wire: Wire;
  evidence: Evidence;
};
type Wire =
  | { type: 'rest'; path: string; method: 'POST' | 'PATCH' | 'PUT'; body: Record<string, unknown>; noBody?: boolean }
  | { type: 'ready'; nodeId: string }
  | { type: 'asset'; releaseId: number; file: GitHubFileGrant };
type Evidence =
  | { kind: 'new-issue'; fields: string }
  | { kind: 'comment'; number: number; fields: string }
  | { kind: 'new-pull'; fields: string; headSha: string; headRepository: string; headRef: string; baseRef: string }
  | { kind: 'update-pull'; number: number; fields: string; headSha: string }
  | { kind: 'ready'; number: number; headSha: string }
  | { kind: 'review'; number: number; headSha: string; fields: string }
  | { kind: 'rerun'; number: number; headSha: string; runId: number; attempt: number; jobId: number; jobName: string }
  | { kind: 'merge'; number: number; headSha: string }
  | { kind: 'new-release'; tag: string; targetSha: string; fields: string }
  | { kind: 'update-release'; releaseId: number; tag: string; targetSha: string; fields: string }
  | { kind: 'asset'; releaseId: number; tag: string; targetSha: string; name: string; size: number; digest: string }
  | { kind: 'publish'; releaseId: number; tag: string; targetSha: string };
export type GitHubEvidence = Evidence;

const noCreateTag = 'refs/heads/.dfsc-requires-existing-tag';
// GitHub ignores target_commitish for an existing tag. A ref containing a
// component beginning with a dot cannot exist or resolve as a Git ref. Sending
// it instead of a valid fallback commit prevents implicit tag creation if the
// tag is deleted after our final read. GitHub may reject an invalid commitish
// before consulting the tag; that case fails closed.
const tagUnchanged = async (client: GitHubRemoteClient, tag: string, expected: string) => {
  if (await client.tagCommit(tag) !== expected) return fail('TAG_CHANGED');
};
const releaseFields = (value: GitHubRow) => hash([value.name ?? '', value.body ?? '', value.prerelease]);
const pullFields = (value: GitHubRow) => hash([value.title ?? '', value.body ?? '']);
const releaseUrl = (client: GitHubRemoteClient, tag: string) => `${client.web}/releases/tag/${encodeURIComponent(tag)}`;
const person = (value: GitHubRow, key: 'user' | 'author') => value[key] ? userId(value[key]) : 0;
const details = (value: GitHubRow) => [value.tag_name, value.draft, value.prerelease, value.name, value.body, value.updated_at, value.target_commitish];
const issueDetail = async (client: GitHubRemoteClient, number: number) => {
  const item = row(await client.get(`/issues/${number}`));
  if (item.number !== number || item.pull_request) return fail('STALE');
  return item;
};
const confirmedDraft = async (client: GitHubRemoteClient, releaseId: number, tag: string) => {
  const result = await client.rawRelease(releaseId);
  if (result.tag_name !== tag || result.draft !== true) return fail('STALE');
  return result;
};
async function protectedTag(client: GitHubRemoteClient, tag: string) {
  let result;
  try {
    result = await client.all('/rulesets', item => item, { includes_parents: 'false', targets: 'tag' });
  } catch { return fail('TAG_PROTECTION_UNVERIFIED'); }
  if (!result.complete) return fail('TAG_PROTECTION_UNVERIFIED');
  for (const summary of result.items.slice(0, 20)) {
    if (summary.target !== undefined && summary.target !== 'tag') continue;
    let rule;
    try {
      rule = row(await client.get(`/rulesets/${id(summary.id)}`, { includes_parents: 'false' }));
    } catch { continue; }
    if (rule.id !== summary.id || rule.source_type !== 'Repository' || rule.source !== client.slug
      || rule.target !== 'tag' || rule.enforcement !== 'active' || !Array.isArray(rule.bypass_actors)
      || rule.bypass_actors.length || !rule.conditions || !Array.isArray(rule.rules)) continue;
    const conditions = row(rule.conditions);
    if (Object.keys(conditions).some(key => key !== 'ref_name') || !conditions.ref_name) continue;
    const ref = row(conditions.ref_name);
    if (!Array.isArray(ref.include) || !Array.isArray(ref.exclude) || ref.exclude.length
      || !ref.include.some(value => value === '~ALL' || value === `refs/tags/${tag}`)) continue;
    const rules = rows(rule.rules);
    const denyUpdate = rules.some(rule => rule.type === 'update' && (rule.parameters === undefined
      || (rule.parameters && row(rule.parameters).update_allows_fetch_and_merge === false)));
    if (denyUpdate && rules.some(rule => rule.type === 'deletion'))
      return { id: id(rule.id), definition: hash([rule.conditions, rule.rules, rule.updated_at]) };
  }
  return fail('TAG_PROTECTION_UNVERIFIED');
}
async function sameReviewHead(client: GitHubRemoteClient, number: number, head: string) {
  const reviews = await client.all(`/pulls/${number}/reviews`, item => item);
  if (!reviews.complete) return fail('REVIEW_UNVERIFIED');
  const effective = new Map<number, GitHubRow>();
  for (const review of reviews.items) {
    if (review.state !== 'COMMENTED' && review.state !== 'PENDING' && review.user)
      effective.set(userId(review.user), review);
  }
  const approvals = [...effective.values()].filter(review => review.state === 'APPROVED' && review.commit_id === head);
  if (!approvals.length || [...effective.values()].some(review => review.state === 'CHANGES_REQUESTED'))
    return fail('REVIEW_REQUIRED');
  return approvals.map(approval => id(approval.id));
}
async function branchSha(client: GitHubRemoteClient, branch: string) {
  const ref = row(await client.get(`/git/ref/heads/${segment(branch)}`));
  const object = row(ref.object);
  if (ref.ref !== `refs/heads/${branch}` || object.type !== 'commit') return fail('HEAD_CHANGED');
  return inputSha(object.sha);
}
export async function prepareMutation(client: GitHubRemoteClient, mutation: GitHubMutation,
  auxiliary: { head?: GitHubRemoteClient; file?: GitHubFileGrant }): Promise<Operation> {
  const rest = (method: 'POST' | 'PATCH' | 'PUT', path: string, body: Record<string, unknown>, noBody = false): Wire =>
    ({ type: 'rest', method, path, body, noBody });
  const content = (title: string, body: string) => [title, body];
  if (mutation.kind === 'issue-create') {
    return { target: mutation.title, lock: `new-issue:${hash([mutation.title, mutation.body])}`, snapshot: '',
      lines: content(mutation.title, mutation.body), wire: rest('POST', '/issues', { title: mutation.title, body: mutation.body }),
      evidence: { kind: 'new-issue', fields: hash([mutation.title, mutation.body]) } };
  }
  if (mutation.kind === 'issue-comment') {
    const issue = await issueDetail(client, mutation.number);
    return { target: `#${mutation.number}`, lock: `issue:${mutation.number}`, snapshot: hash([issue.id, issue.state, issue.title]),
      lines: [String(issue.title ?? ''), mutation.body], wire: rest('POST', `/issues/${mutation.number}/comments`, { body: mutation.body }),
      evidence: { kind: 'comment', number: mutation.number, fields: hash(mutation.body) } };
  }
  if (mutation.kind === 'pull-create') {
    const head = auxiliary.head ?? client;
    if (head.slug === client.slug && mutation.headRef === mutation.baseRef) return fail('BAD_INPUT');
    const [remoteHead, base, pending] = await Promise.all([
      branchSha(head, mutation.headRef), branchSha(client, mutation.baseRef),
      client.page('/pulls', item => item, 1, { state: 'open', head: `${head.slug.split('/')[0]}:${mutation.headRef}`, base: mutation.baseRef }),
      mutation.issueNumber ? issueDetail(client, mutation.issueNumber) : undefined,
    ]);
    if (remoteHead !== mutation.headSha) return fail('HEAD_CHANGED');
    if (pending.items.length) return fail('ALREADY_EXISTS');
    const crossRepo = head.slug !== client.slug;
    return {
      target: `${head.slug}:${mutation.headRef} → ${client.slug}:${mutation.baseRef}`,
      lock: `new-pull:${head.slug}:${mutation.headRef}:${mutation.baseRef}`, snapshot: hash([remoteHead, base, head.slug]),
      lines: [remoteHead, base, ...content(mutation.title, mutation.body)],
      wire: rest('POST', '/pulls', {
        head: crossRepo ? `${head.slug.split('/')[0]}:${mutation.headRef}` : mutation.headRef,
        ...(crossRepo ? { head_repo: head.slug.split('/')[1] } : {}), base: mutation.baseRef,
        title: mutation.title, body: mutation.body, draft: true, maintainer_can_modify: false,
      }),
      evidence: { kind: 'new-pull', fields: hash([mutation.title, mutation.body]), headSha: remoteHead,
        headRepository: head.slug, headRef: mutation.headRef, baseRef: mutation.baseRef },
    };
  }
  if ('number' in mutation) {
    const pull = await client.rawPull(mutation.number, mutation.headSha);
    if (pull.state !== 'open' || pull.merged === true) return fail('STALE');
    const base = row(pull.base);
    const number = mutation.number, headSha = mutation.headSha;
    const path = `/pulls/${number}`, target = `#${number}`;
    const lock = `pull:${number}`;
    const lines = [String(pull.title ?? ''), `HEAD ${headSha}`, `BASE ${String(base.ref)} ${String(base.sha)}`];
    const original = [pull.id, pull.draft, pull.title, pull.body, pull.updated_at, base.ref, base.sha, row(pull.head).ref];
    const snapshot = hash(original);
    switch (mutation.kind) {
      case 'pull-update':
        if (pull.draft !== true) return fail('STALE');
        return { target, lock, snapshot, lines: [...lines, ...content(mutation.title, mutation.body)],
          wire: rest('PATCH', path, { title: mutation.title, body: mutation.body }),
          evidence: { kind: 'update-pull', number, headSha, fields: hash([mutation.title, mutation.body]) } };
      case 'pull-ready':
        if (pull.draft !== true || typeof pull.node_id !== 'string' || !/^[a-zA-Z0-9_=/+-]{1,200}$/u.test(pull.node_id)) return fail('STALE');
        return { target, lock, snapshot, lines, wire: { type: 'ready', nodeId: pull.node_id }, evidence: { kind: 'ready', number, headSha } };
      case 'pull-review':
        return { target, lock, snapshot, lines: [...lines, mutation.event, mutation.body],
          wire: rest('POST', `${path}/reviews`, { commit_id: headSha, event: mutation.event, body: mutation.body }),
          evidence: { kind: 'review', number, headSha, fields: hash([mutation.event === 'APPROVE' ? 'APPROVED'
            : mutation.event === 'COMMENT' ? 'COMMENTED' : 'CHANGES_REQUESTED', mutation.body]) } };
      case 'job-rerun': {
        const { run, job } = await client.rawJob(number, headSha, mutation.runId, mutation.attempt, mutation.jobId);
        if (!job || job.status !== 'completed' || run.status !== 'completed') return fail('CHECK_CHANGED');
        return { target, lock, snapshot: hash([...original, run.id, run.run_attempt, job.id, job.status, job.conclusion]),
          lines: [...lines, `Run ${mutation.runId} #${mutation.attempt}, job ${mutation.jobId} · ${String(job.name ?? '')}`],
          wire: rest('POST', `/actions/jobs/${mutation.jobId}/rerun`, {}, true),
          evidence: { kind: 'rerun', number, headSha, runId: mutation.runId, attempt: mutation.attempt,
            jobId: mutation.jobId, jobName: hash(job.name) } };
      }
      case 'pull-merge': {
        if (pull.draft !== false || pull.mergeable !== true) return fail('MERGE_NOT_READY');
        const [approvals, ci] = await Promise.all([
          sameReviewHead(client, number, headSha), client.requiredChecks(pull),
        ]);
        if (ci.summary.state === 'pending') return fail('REQUIRED_CHECKS_PENDING');
        if (ci.summary.state === 'failed') return fail('REQUIRED_CHECKS_FAILED');
        if (ci.summary.state === 'unverified' || !ci.evidence) return fail('REQUIRED_CHECKS_UNVERIFIED');
        return { target, lock, snapshot: hash([...original, approvals, ci.evidence]), lines: [...lines, mutation.method],
          requiredChecks: ci.summary,
          wire: rest('PUT', `${path}/merge`, { sha: headSha, merge_method: mutation.method }),
          evidence: { kind: 'merge', number, headSha } };
      }
    }
  }
  const { tag, targetSha } = mutation;
  const target = tag, lock = `release:${tag}`, lines = [`refs/tags/${tag}`, targetSha];
  if (mutation.kind === 'release-create') {
    const page = await client.all('/releases', item => item);
    if (!page.complete) return fail('RELEASE_UNVERIFIED');
    if (page.items.some(release => release.tag_name === tag)) return fail('ALREADY_EXISTS');
    await tagUnchanged(client, tag, targetSha);
    return {
      target, lock, snapshot: targetSha, lines: [...lines, ...content(mutation.title, mutation.body), mutation.prerelease ? 'Prerelease' : 'Release'],
      wire: rest('POST', '/releases', {
        tag_name: tag, target_commitish: noCreateTag, name: mutation.title, body: mutation.body,
        draft: true, prerelease: mutation.prerelease,
      }),
      evidence: { kind: 'new-release', tag, targetSha, fields: hash([mutation.title, mutation.body, mutation.prerelease]) },
    };
  }
  const releaseId = mutation.releaseId;
  const release = await confirmedDraft(client, releaseId, tag);
  const path = `/releases/${releaseId}`;
  const assets = await client.all(`${path}/assets`, item => item);
  if (!assets.complete) return fail('RELEASE_UNVERIFIED');
  await tagUnchanged(client, tag, targetSha);
  const snapshot = hash([details(release), ...assets.items.map(asset => [asset.id, asset.name, asset.size, asset.digest, asset.state])]);
  const common = { target, lock, snapshot };
  if (mutation.kind === 'release-update') {
    return { ...common, lines: [...lines, ...content(mutation.title, mutation.body), mutation.prerelease ? 'Prerelease' : 'Release'],
      wire: rest('PATCH', path, { tag_name: tag, name: mutation.title, body: mutation.body, prerelease: mutation.prerelease, draft: true, target_commitish: noCreateTag }),
      evidence: { kind: 'update-release', releaseId, tag, targetSha, fields: hash([mutation.title, mutation.body, mutation.prerelease]) } };
  }
  if (mutation.kind === 'release-asset') {
    const file = auxiliary.file;
    if (!file || assets.items.some(asset => asset.name === file.name)) return fail('ASSET_CHANGED');
    return { ...common, lines: [...lines, `${file.name} · ${file.size} bytes`, `SHA-256 ${file.sha256}`],
      wire: { type: 'asset', releaseId, file },
      evidence: { kind: 'asset', releaseId, tag, targetSha, name: file.name, size: file.size, digest: file.sha256 } };
  }
  if (assets.items.some(asset => asset.state !== 'uploaded' || typeof asset.digest !== 'string'
    || !/^sha256:[a-f0-9]{64}$/u.test(asset.digest))) return fail('ASSET_UNVERIFIED');
  const protection = await protectedTag(client, tag);
  await tagUnchanged(client, tag, targetSha);
  return { ...common, snapshot: hash([snapshot, protection]),
    lines: [...lines, `GitHub ruleset #${protection.id} protects this tag from updates and deletion.`, String(release.name ?? ''), String(release.body ?? ''),
    ...assets.items.map(asset => `${String(asset.name)} · ${String(asset.size)} bytes · ${String(asset.digest)}`)],
    wire: rest('PATCH', path, { tag_name: tag, draft: false, target_commitish: noCreateTag }),
    evidence: { kind: 'publish', releaseId, tag, targetSha } };
}

const readyMutation = 'mutation($id: ID!) { markPullRequestReadyForReview(input:{pullRequestId:$id}) { pullRequest { number isDraft headRefOid } } }';
export async function sendMutation(operation: Operation, client: GitHubRemoteClient,
  options: { blob?: Blob; graph(query: string, variables: Record<string, unknown>): Promise<GitHubRow> }) {
  const { wire, evidence } = operation;
  if (wire.type === 'ready') {
    if (evidence.kind !== 'ready') return fail('BAD_RESPONSE');
    const result = await options.graph(readyMutation, { id: wire.nodeId });
    const pull = row(row(result.markPullRequestReadyForReview).pullRequest);
    if (pull.number !== evidence.number || pull.headRefOid !== evidence.headSha || pull.isDraft !== false)
      return fail('BAD_RESPONSE');
    return `${client.web}/pull/${evidence.number}`;
  }
  if (wire.type === 'asset') {
    if (!options.blob || evidence.kind !== 'asset') return fail('BAD_RESPONSE');
    const result = await client.upload(wire.releaseId, wire.file.name, options.blob);
    if (result.name !== wire.file.name || result.size !== wire.file.size || result.state !== 'uploaded'
      || result.digest !== `sha256:${wire.file.sha256}`) return fail('ASSET_UNVERIFIED');
    await tagUnchanged(client, evidence.tag, evidence.targetSha).catch(() => fail('TAG_UNVERIFIED_AFTER_WRITE'));
    return undefined;
  }
  const result = await client.change(wire.path, wire.method, wire.body, wire.noBody);
  if (evidence.kind === 'rerun') return `${client.web}/actions/runs/${evidence.runId}`;
  if (!result) return fail('BAD_RESPONSE');
  switch (evidence.kind) {
    case 'new-issue': return `${client.web}/issues/${id(result.number)}`;
    case 'comment': return `${client.web}/issues/${evidence.number}#issuecomment-${id(result.id)}`;
    case 'new-pull':
      if (row(result.head).sha !== evidence.headSha || row(result.head).ref !== evidence.headRef
        || row(row(result.head).repo).full_name !== evidence.headRepository
        || row(result.base).ref !== evidence.baseRef || result.draft !== true) return fail('HEAD_CHANGED');
      return `${client.web}/pull/${id(result.number)}`;
    case 'update-pull':
      if (result.number !== evidence.number || row(result.head).sha !== evidence.headSha) return fail('HEAD_CHANGED');
      return `${client.web}/pull/${evidence.number}`;
    case 'review':
      if (result.commit_id !== evidence.headSha) return fail('HEAD_CHANGED');
      return `${client.web}/pull/${evidence.number}#pullrequestreview-${id(result.id)}`;
    case 'merge':
      if (result.merged !== true) return fail('NOT_MERGED');
      return `${client.web}/pull/${evidence.number}`;
    case 'new-release':
    case 'update-release':
    case 'publish':
      if (result.tag_name !== evidence.tag || result.draft !== (evidence.kind !== 'publish')) return fail('TAG_CHANGED');
      if ('releaseId' in evidence && result.id !== evidence.releaseId) return fail('BAD_RESPONSE');
      await tagUnchanged(client, evidence.tag, evidence.targetSha).catch(() => fail('TAG_UNVERIFIED_AFTER_WRITE'));
      return evidence.kind === 'publish' ? releaseUrl(client, evidence.tag) : undefined;
    default: return fail('BAD_RESPONSE');
  }
}

export async function observedMutation(client: GitHubRemoteClient, evidence: Evidence, accountId: number, startedAt: number) {
  const recent = (time: unknown) => typeof time === 'string' && Date.parse(time) >= startedAt - 5000;
  const exactlyOne = async (path: string, match: (item: GitHubRow) => boolean, query?: Record<string, string>) => {
    const { items, complete } = await client.all(path, item => item, query);
    const matches = items.filter(match);
    return complete && matches.length === 1 ? matches[0] : undefined;
  };
  const issueRecent = (item: GitHubRow) => person(item, 'user') === accountId && recent(item.created_at);
  const pullLink = (number: number) => `${client.web}/pull/${number}`;
  const unknown = { observed: false } as const;
  const found = (url?: string) => ({ observed: true, url } as const);
  switch (evidence.kind) {
    case 'new-issue': {
      const issue = await exactlyOne('/issues', item => !item.pull_request && issueRecent(item) && pullFields(item) === evidence.fields,
        { state: 'all', since: new Date(startedAt - 5000).toISOString() });
      return issue ? found(`${client.web}/issues/${id(issue.number)}`) : unknown;
    }
    case 'comment': {
      const comment = await exactlyOne(`/issues/${evidence.number}/comments`, item => issueRecent(item) && hash(item.body ?? '') === evidence.fields,
        { since: new Date(startedAt - 5000).toISOString() });
      return comment ? found(`${client.web}/issues/${evidence.number}#issuecomment-${id(comment.id)}`) : unknown;
    }
    case 'new-pull': {
      const pull = await exactlyOne('/pulls', item => issueRecent(item) && pullFields(item) === evidence.fields
        && row(item.head).sha === evidence.headSha && row(item.base).ref === evidence.baseRef
        && row(item.head).ref === evidence.headRef && row(row(item.head).repo).full_name === evidence.headRepository,
      { state: 'all', head: `${evidence.headRepository.split('/')[0]}:${evidence.headRef}`, base: evidence.baseRef });
      return pull ? found(pullLink(id(pull.number))) : unknown;
    }
    case 'update-pull':
    case 'ready':
    case 'merge': {
      const pull = await client.rawPull(evidence.number, evidence.headSha);
      const match = evidence.kind === 'merge' ? pull.merged === true && recent(pull.merged_at)
        : evidence.kind === 'ready' ? pull.draft === false && recent(pull.updated_at)
          : pullFields(pull) === evidence.fields && recent(pull.updated_at);
      return match ? found(pullLink(evidence.number)) : unknown;
    }
    case 'review': {
      const review = await exactlyOne(`/pulls/${evidence.number}/reviews`, item => person(item, 'user') === accountId
        && recent(item.submitted_at) && item.commit_id === evidence.headSha && hash([item.state, item.body ?? '']) === evidence.fields);
      return review ? found(`${pullLink(evidence.number)}#pullrequestreview-${id(review.id)}`) : unknown;
    }
    case 'rerun': {
      const run = row(await client.get(`/actions/runs/${evidence.runId}`));
      if (run.id !== evidence.runId || row(run.repository).full_name !== client.slug
        || run.head_sha !== evidence.headSha || !positive(run.run_attempt) || run.run_attempt <= evidence.attempt) return unknown;
      // A changed attempt alone can be an unrelated job's retry. Observe this
      // job in the next exact attempt before removing the no-repeat barrier.
      const jobs = await client.attemptJobs(evidence.runId, evidence.attempt + 1, evidence.headSha);
      const matches = jobs.items.filter(job => job.id !== evidence.jobId && hash(job.name) === evidence.jobName);
      return jobs.complete && matches.length === 1 && recent(matches[0].started_at)
        ? found(`${client.web}/actions/runs/${evidence.runId}`) : unknown;
    }
    default: {
      await tagUnchanged(client, evidence.tag, evidence.targetSha);
      if (evidence.kind === 'new-release') {
        const release = await exactlyOne('/releases', item => item.tag_name === evidence.tag && item.draft === true
          && person(item, 'author') === accountId && recent(item.created_at) && releaseFields(item) === evidence.fields);
        return release ? found() : unknown;
      }
      const release = await client.rawRelease(evidence.releaseId);
      if (release.tag_name !== evidence.tag) return unknown;
      if (evidence.kind === 'publish') return release.draft === false && recent(release.published_at)
        ? found(releaseUrl(client, evidence.tag)) : unknown;
      if (evidence.kind === 'update-release') return release.draft === true && releaseFields(release) === evidence.fields ? found() : unknown;
      const asset = await exactlyOne(`/releases/${evidence.releaseId}/assets`, item => item.name === evidence.name
        && item.size === evidence.size && item.state === 'uploaded' && item.digest === `sha256:${evidence.digest}`
        && recent(item.created_at));
      return asset ? found() : unknown;
    }
  }
}

export function confirmedRejection(error: unknown) {
  return error instanceof GitHubError && ['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'NOT_ALLOWED', 'STALE',
    'VALIDATION', 'RATE_LIMITED', 'NOT_MERGED'].includes(error.code);
}
