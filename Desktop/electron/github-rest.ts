import { requiredChecksForPull } from './github-required-checks';
import { sameGitHubHeadSource } from '../src/github-branch-match';
import type { GitHubAsset, GitHubCheck, GitHubIssue, GitHubIssueComment, GitHubPage, GitHubPull, GitHubPullDetails,
  GitHubQuery, GitHubRelease, GitHubReview, GitHubRun, GitHubJob, GitHubPRLabel } from '../src/github-contract';

const api = 'https://api.github.com';
const uploads = 'https://uploads.github.com';
const perPage = 30;
const maxResponseBytes = 4 * 1024 * 1024;
export const githubSha = /^[0-9a-f]{40}$/u;
export const repoSlug = /^[a-zA-Z0-9-]{1,39}[/][a-zA-Z0-9_.-]{1,100}$/u;
export type GitHubRow = Record<string, unknown>;

export class GitHubError extends Error {
  constructor(readonly code: string) { super(`github:${code}`); }
}
export const fail = (code: string): never => { throw new GitHubError(code); };
export function row(value: unknown): GitHubRow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('BAD_RESPONSE');
  return value as GitHubRow;
}
export function rows(value: unknown): GitHubRow[] {
  if (!Array.isArray(value) || value.length > 100) return fail('BAD_RESPONSE');
  return value.map(row);
}
export function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
export function id(value: unknown) {
  if (!positive(value)) return fail('BAD_RESPONSE');
  return value;
}
export function sha(value: unknown) {
  if (typeof value !== 'string' || !githubSha.test(value)) return fail('BAD_RESPONSE');
  return value;
}
export function validRepo(value: unknown): value is string {
  return typeof value === 'string' && repoSlug.test(value) && !/\/\.\.?$/u.test(value);
}
export const userId = (value: unknown) => id(row(value).id);
export const segment = (value: string | number) => encodeURIComponent(String(value)).replaceAll('.', '%2E');

async function json(response: Response): Promise<unknown> {
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/u.test(length) || Number(length) > maxResponseBytes)) {
    await response.body?.cancel().catch(() => undefined);
    return fail('BAD_RESPONSE');
  }
  const reader = response.body?.getReader();
  if (!reader) return fail('BAD_RESPONSE');
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxResponseBytes) return fail('BAD_RESPONSE');
      parts.push(next.value);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    await reader.cancel().catch(() => undefined);
    return fail('BAD_RESPONSE');
  } finally { reader.releaseLock(); }
}

function errorCode(response: Response) {
  const { status } = response;
  if (status === 429 || (status === 403 && (response.headers.get('x-ratelimit-remaining') === '0'
    || response.headers.has('retry-after')))) return 'RATE_LIMITED';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 405) return 'NOT_ALLOWED';
  if (status === 409 || status === 412) return 'STALE';
  if (status === 422) return 'VALIDATION';
  return 'REQUEST_FAILED';
}

export function githubTransport(request = fetch) {
  async function send(token: string, origin: typeof api | typeof uploads, path: string,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT', body?: Record<string, unknown> | Blob, query?: Record<string, string>) {
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith('/')) fail('BAD_INPUT');
    if (query) url.search = new URLSearchParams(query).toString();
    let response: Response;
    const binary = body instanceof Blob;
    try {
      response = await request(url.href, {
        method,
        signal: AbortSignal.timeout(binary ? 240_000 : 18_000),
        redirect: 'error',
        headers: {
          authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28', 'user-agent': 'Desktop-for-Step-Code',
          ...(body ? { 'content-type': binary ? 'application/octet-stream' : 'application/json' } : {}),
        },
        ...(body ? { body: binary ? body : JSON.stringify(body) } : {}),
      });
    } catch { return fail('REQUEST_FAILED'); }
    if (response.redirected || (response.url && response.url !== url.href)) {
      await response.body?.cancel().catch(() => undefined);
      return fail('REQUEST_FAILED');
    }
    if (!response.ok) {
      const code = errorCode(response);
      if (code === 'FORBIDDEN' && method === 'GET' && query?.page === '1' && /^\/repos\/[^/]+\/[^/]+\/rules\/branches\//u.test(path)) {
        // Never expose arbitrary GitHub error text or infer plan limits from a generic 403.
        const message = await json(response).then(value => row(value).message).catch(() => undefined);
        if (typeof message === 'string' && /^Upgrade to GitHub (Pro|Team) or make this repository public to enable this feature\.$/u.test(message))
          return fail('RULES_PLAN_RESTRICTED');
        return fail(code);
      }
      await response.body?.cancel().catch(() => undefined);
      return fail(code);
    }
    return response;
  }
  async function access(token: string) {
    const response = await send(token, api, '/user', 'GET');
    const raw = response.headers.get('x-oauth-scopes');
    const scopes = raw === null || token.startsWith('github_pat_') ? undefined : raw.split(',').map(s => s.trim())
      .filter(s => ['repo', 'public_repo', 'workflow', 'read:org'].includes(s));
    const actual = row(await json(response));
    if (typeof actual.login !== 'string' || !/^[a-zA-Z0-9-]{1,39}$/u.test(actual.login)) return fail('BAD_RESPONSE');
    return { id: id(actual.id), login: actual.login, scopes };
  }
  async function actor(token: string) {
    const { id, login } = await access(token);
    return { id, login };
  }
  async function graph(token: string, query: string, variables: Record<string, unknown>) {
    const result = row(await json(await send(token, api, '/graphql', 'POST', { query, variables })));
    if (Array.isArray(result.errors) && result.errors.length) return fail('GRAPHQL_REJECTED');
    return row(result.data);
  }
  function repository(token: string, slug: string, privateRepo = false) {
    if (!validRepo(slug)) return fail('BAD_INPUT');
    const [owner, name] = slug.split('/');
    const prefix = `/repos/${owner}/${name}`;
    const web = `https://github.com/${slug}`;
    const get = async (path: string, query?: Record<string, string>) => json(await send(token, api, prefix + path, 'GET', undefined, query));
    async function change(path: string, method: 'POST' | 'PATCH' | 'PUT', body: Record<string, unknown>, noBody = false) {
      const response = await send(token, api, prefix + path, method, body);
      if (!noBody) return row(await json(response));
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    async function upload(releaseId: number, name: string, body: Blob) {
      return row(await json(await send(token, uploads, `${prefix}/releases/${releaseId}/assets`, 'POST', body, { name })));
    }
    const text = (value: unknown, max = 2_000) => typeof value === 'string'
      ? value.replaceAll(token, '[redacted]').replace(/(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]{16,}/gu, '[redacted]').replace(/[^\S\n\t\r]|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ').slice(0, max) : '';
    const state = (value: unknown) => value === 'open' || value === 'closed' ? value : fail('BAD_RESPONSE');
    const user = (value: unknown) => text((value && row(value).login) || '', 100);
    const issue = (item: GitHubRow, kind: 'issues' | 'pull' = 'issues'): GitHubIssue => ({
      number: id(item.number), title: text(item.title, 300), body: text(item.body, 15_000), state: state(item.state),
      author: user(item.user), url: `${web}/${kind}/${id(item.number)}`,
    });
    function pull(item: GitHubRow): GitHubPull {
      const head = row(item.head), base = row(item.base);
      const headRepo = head.repo ? row(head.repo).full_name : undefined;
      if (typeof item.draft !== 'boolean' || (validRepo(headRepo) && headRepo.includes(token))) return fail('BAD_RESPONSE');
      return {
        ...issue(item, 'pull'), draft: item.draft, merged: item.merged === true,
        headSha: sha(head.sha), headRef: text(head.ref, 260), headRepository: validRepo(headRepo) ? headRepo : undefined,
        baseRef: text(base.ref, 260), baseSha: sha(base.sha),
        mergeCommitSha: item.merged === true ? sha(item.merge_commit_sha) : undefined,
        mergeableState: text(item.mergeable_state, 40) || undefined,
      };
    }
    const headSource = (item: GitHubPull) => item.headRepository && item.headRef
      ? { repository: item.headRepository, ref: item.headRef } : undefined;
    const review = (item: GitHubRow): GitHubReview => ({
      id: id(item.id), author: user(item.user), body: text(item.body, 15_000),
      state: text(item.state, 80), commitSha: item.commit_id ? sha(item.commit_id) : undefined,
      submittedAt: typeof item.submitted_at === 'string' && Number.isFinite(Date.parse(item.submitted_at)) ? Date.parse(item.submitted_at) : undefined,
    });
    const check = (item: GitHubRow): GitHubCheck => ({
      id: id(item.id), name: text(item.name, 240), status: text(item.status, 80),
      conclusion: text(item.conclusion, 80) || undefined,
    });
    function asset(item: GitHubRow): GitHubAsset {
      if (typeof item.size !== 'number' || !Number.isSafeInteger(item.size) || item.size < 0) return fail('BAD_RESPONSE');
      return {
        id: id(item.id), name: text(item.name, 255), size: item.size,
        sha256: typeof item.digest === 'string' && /^sha256:[a-f0-9]{64}$/u.test(item.digest) ? item.digest.slice(7) : undefined,
      };
    }
    function release(item: GitHubRow): GitHubRelease {
      if (typeof item.draft !== 'boolean' || typeof item.prerelease !== 'boolean') return fail('BAD_RESPONSE');
      return {
        id: id(item.id), tag: text(item.tag_name, 260), title: text(item.name, 300), body: text(item.body, 15_000),
        draft: item.draft, prerelease: item.prerelease, url: item.draft ? `${web}/releases` : `${web}/releases/tag/${encodeURIComponent(text(item.tag_name, 260))}`,
        assets: rows(item.assets).map(asset),
      };
    }
    async function page<T>(path: string, map: (item: GitHubRow) => T, pageNumber = 1, query: Record<string, string> = {}, size = perPage): Promise<GitHubPage<T>> {
      const response = await send(token, api, prefix + path, 'GET', undefined,
        { ...query, per_page: String(size), page: String(pageNumber) });
      const items = rows(await json(response));
      const next = /;\s*rel="next"/iu.test(response.headers.get('link') ?? '');
      return { items: items.map(map), complete: items.length < size && !next };
    }
    async function all<T>(path: string, map: (item: GitHubRow) => T, query?: Record<string, string>): Promise<GitHubPage<T>> {
      const items: T[] = [];
      for (let number = 1; number <= 3; number++) {
        const next = await page(path, map, number, query);
        items.push(...next.items);
        if (next.complete) return { items, complete: true };
      }
      return { items, complete: false };
    }
    async function headPage<T>(path: string, key: string, head: string, map: (item: GitHubRow) => T, query?: Record<string, string>) {
      const items: T[] = [];
      const seen = new Set<number>();
      let total: number | undefined;
      let stable = true;
      for (let number = 1; number <= 3; number++) {
        const result = row(await get(path, { ...query, per_page: String(perPage), page: String(number) }));
        const next = rows(result[key]);
        if (typeof result.total_count !== 'number' || !Number.isSafeInteger(result.total_count)
          || result.total_count < items.length + next.length || next.length > perPage) return fail('BAD_RESPONSE');
        if (total !== undefined && total !== result.total_count) stable = false;
        total = result.total_count;
        for (const item of next) {
          if (item.head_sha !== head) return fail('HEAD_CHANGED');
          const key = id(item.id);
          if (seen.has(key)) return fail('BAD_RESPONSE');
          seen.add(key);
          items.push(map(item));
        }
        if (items.length === total) return { items, complete: stable };
        if (next.length < perPage) break;
      }
      return { items, complete: false };
    }
    async function rawPull(number: number, expectedHead?: string) {
      const result = row(await get(`/pulls/${number}`));
      if (result.number !== number || row(row(result.base).repo).full_name !== slug) return fail('REPOSITORY_CHANGED');
      if (expectedHead && row(result.head).sha !== expectedHead) return fail('HEAD_CHANGED');
      return result;
    }
    async function rawRelease(releaseId: number) {
      const result = row(await get(`/releases/${releaseId}`));
      return result.id === releaseId ? result : fail('BAD_RESPONSE');
    }
    async function tagCommit(tag: string) {
      const result = row(await get(`/git/ref/tags/${segment(tag)}`));
      if (result.ref !== `refs/tags/${tag}`) return fail('TAG_CHANGED');
      let target = row(result.object);
      for (let depth = 0; depth < 8; depth++) {
        if (target.type === 'commit') return sha(target.sha);
        if (target.type !== 'tag') return fail('TAG_CHANGED');
        const expected = sha(target.sha);
        const annotated = row(await get(`/git/tags/${expected}`));
        if (annotated.sha !== expected) return fail('TAG_CHANGED');
        target = row(annotated.object);
      }
      return fail('TAG_CHANGED');
    }
    async function attemptJobs(runId: number, attempt: number, head: string) {
      return headPage(`/actions/runs/${runId}/attempts/${attempt}/jobs`, 'jobs', head, job => {
        if (job.run_id !== runId || (job.run_attempt !== undefined && job.run_attempt !== attempt))
          return fail('CHECK_CHANGED');
        return job;
      });
    }
    async function rawJob(number: number, head: string, runId: number, attempt: number, jobId?: number) {
      await rawPull(number, head);
      const run = row(await get(`/actions/runs/${runId}`));
      if (run.id !== runId || run.head_sha !== head || run.run_attempt !== attempt
        || row(run.repository).full_name !== slug) return fail('CHECK_CHANGED');
      if (Array.isArray(run.pull_requests) && run.pull_requests.length && !rows(run.pull_requests).some(pull => pull.number === number))
        return fail('CHECK_CHANGED');
      if (jobId === undefined) return { run };
      const attemptRows = await attemptJobs(runId, attempt, head);
      const inAttempt = attemptRows.items.find(job => job.id === jobId);
      if (!inAttempt) return fail('CHECK_CHANGED');
      const job = row(await get(`/actions/jobs/${jobId}`));
      if (job.id !== jobId || job.run_id !== runId || job.head_sha !== head
        || (job.run_attempt !== undefined && job.run_attempt !== attempt)
        || job.status !== inAttempt.status || job.conclusion !== inAttempt.conclusion) return fail('CHECK_CHANGED');
      const after = row(await get(`/actions/runs/${runId}`));
      if (after.id !== runId || after.head_sha !== head || after.run_attempt !== attempt
        || after.status !== run.status || row(after.repository).full_name !== slug) return fail('CHECK_CHANGED');
      await rawPull(number, head);
      return { run, job };
    }
    async function optional<T>(action: Promise<T>): Promise<{ data?: T; code?: string }> {
      try { return { data: await action }; }
      catch (error) {
        if (!(error instanceof GitHubError) || error.code === 'HEAD_CHANGED') throw error;
        return { code: error.code };
      }
    }
    const requiredChecks = (pull: GitHubRow) => requiredChecksForPull({
      slug, privateRepo, get, all, rawPull, label: text, graph: (query, variables) => graph(token, query, variables),
    }, pull);
    async function read(query: GitHubQuery) {
      if (query.kind === 'issue-comments') {
        const path = `/issues/${id(query.number)}`;
        const target = row(await get(path));
        if (target.number !== query.number || target.pull_request) return fail('STALE');
        const comment = (item: GitHubRow): GitHubIssueComment => {
          const commentId = id(item.id);
          if (item.issue_url !== `${api}${prefix}${path}` || (query.commentId !== undefined && commentId !== query.commentId))
            return fail('STALE');
          if (typeof item.body !== 'string') return fail('BAD_RESPONSE');
          const limit = query.commentId === undefined ? 8000 : 65536;
          const time = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : undefined;
          return { id: commentId, author: user(item.user), body: text(item.body, limit), truncated: item.body.length > limit,
            url: `${web}${path}#issuecomment-${commentId}`, createdAt: time(item.created_at), updatedAt: time(item.updated_at) };
        };
        if (query.commentId !== undefined) {
          const item = row(await get(`/issues/comments/${id(query.commentId)}`));
          return { items: [comment(item)], complete: true };
        }
        return page(`${path}/comments`, comment, query.page, {}, 5);
      }
      if (query.kind === 'issues') {
        const result = await page('/issues', item => item.pull_request ? undefined : issue(item),
          query.page, { state: 'all' });
        return { ...result, items: result.items.filter((item): item is GitHubIssue => Boolean(item)) };
      }
      if (query.kind === 'pulls') return page('/pulls', item => {
        const summary = pull(item);
        // List rows can omit `merged`. A timestamp is only a display hint, never merge SHA evidence.
        if (summary.state === 'closed' && item.merged === undefined && typeof item.merged_at === 'string'
          && Number.isFinite(Date.parse(item.merged_at))) summary.merged = true;
        return summary;
      }, query.page, { state: query.state ?? 'all' });
      if (query.kind === 'releases') return page('/releases', release, query.page);
      if (query.kind === 'release') {
        const result = release(await rawRelease(query.releaseId));
        const target = await optional(tagCommit(result.tag));
        return { ...result, targetSha: target.data };
      }
      if (query.kind === 'related' || query.kind === 'branch-related') {
        const tags: GitHubPRLabel[] = [];
        let complete = true;
        for (const head of query.kind === 'related' ? query.shas : [query.sha]) {
          const path = `/commits/${head}/pulls`;
          const candidates = query.kind === 'branch-related' ? await all(path, pull) : await page(path, pull);
          complete &&= candidates.complete;
          const seen = new Set<number>();
          const { items } = candidates;
          for (const candidate of items) {
            if (seen.has(candidate.number)) {
              complete = false;
              continue;
            }
            seen.add(candidate.number);
            if (candidate.headSha === head)
              tags.push({ sha: head, number: candidate.number, title: candidate.title, url: candidate.url, evidence: 'head',
                headSource: headSource(candidate), baseRef: candidate.baseRef });
            else if (candidate.mergeCommitSha === head)
              tags.push({ sha: head, number: candidate.number, title: candidate.title, url: candidate.url, evidence: 'merge' });
            else {
              // The list response omits 'merged'. Only the detail endpoint can prove a merge SHA.
              const detail = pull(await rawPull(candidate.number));
              if (detail.mergeCommitSha === head)
                tags.push({ sha: head, number: detail.number, title: detail.title, url: detail.url, evidence: 'merge' });
            }
          }
        }
        return query.kind === 'branch-related' ? { items: tags, complete } : tags;
      }
      const initial = await rawPull(query.number, query.headSha);
      const pr = pull(initial);
      const head = pr.headSha;
      if (query.kind === 'jobs') {
        await rawJob(query.number, head, query.runId, query.attempt);
        const result = await attemptJobs(query.runId, query.attempt, head);
        const items: GitHubJob[] = result.items.map(job => {
          return { ...check(job), runId: query.runId, attempt: query.attempt, headSha: head,
            steps: job.steps === undefined ? undefined : rows(job.steps).map(step => ({
              name: text(step.name, 240), status: text(step.status, 80), conclusion: text(step.conclusion, 80) || undefined,
            })),
          };
        });
        await rawJob(query.number, head, query.runId, query.attempt);
        return { items, complete: result.complete };
      }
      if (query.headSource && !sameGitHubHeadSource(query.headSource, headSource(pr))) return fail('HEAD_CHANGED');
      const [reviews, checks, actions, statuses, required] = await Promise.all([
        all(`/pulls/${query.number}/reviews`, review),
        optional(headPage(`/commits/${head}/check-runs`, 'check_runs', head, check, { filter: 'latest' })),
        optional(headPage('/actions/runs', 'workflow_runs', head, (item): GitHubRun => ({
          ...check(item), attempt: id(item.run_attempt),
        }), { head_sha: head })),
        optional(get(`/commits/${head}/status`, { per_page: '100' }).then(value => {
          const result = row(value);
          if (result.sha !== head) return fail('HEAD_CHANGED');
          return { state: text(result.state, 80), items: rows(result.statuses).map(item => ({
            id: id(item.id), name: text(item.context, 240), status: text(item.state, 80),
          })) };
        })),
        initial.state === 'open' ? requiredChecks(initial) : undefined,
      ]);
      const current = pull(await rawPull(query.number, head));
      if (query.headSource && !sameGitHubHeadSource(query.headSource, headSource(current))) return fail('HEAD_CHANGED');
      if (current.state !== pr.state || current.baseSha !== pr.baseSha || current.baseRef !== pr.baseRef || current.draft !== pr.draft)
        return fail('STALE');
      return {
        pull: current, reviews, requiredChecks: required?.summary, checks: checks.data ?? { items: [], complete: false },
        actions: actions.data ?? { items: [], complete: false }, checksUnavailable: checks.code, actionsUnavailable: actions.code,
        statuses: statuses.data, statusesUnavailable: statuses.code,
      } satisfies GitHubPullDetails;
    }
    async function mergePolicy(number: number, head: string, base: GitHubRow) {
      const data = await graph(token, `query PullMergePolicy($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          nameWithOwner
          pullRequest(number: $number) {
            number state isDraft headRefOid baseRefName baseRefOid reviewDecision mergeStateStatus
          }
        }
      }`, { owner, name, number });
      const repo = row(data.repository), pr = row(repo.pullRequest);
      if (repo.nameWithOwner !== slug || pr.number !== number) return fail('REPOSITORY_CHANGED');
      if (pr.headRefOid !== head) return fail('HEAD_CHANGED');
      if (pr.baseRefName !== base.ref || pr.baseRefOid !== base.sha) return fail('BASE_CHANGED');
      if (pr.reviewDecision === 'REVIEW_REQUIRED') return fail('REVIEW_REQUIRED');
      if (pr.reviewDecision === 'CHANGES_REQUESTED') return fail('CHANGES_REQUESTED');
      // An explicit null is valid for a PR without a required review. Missing data is not.
      if (pr.reviewDecision !== null && pr.reviewDecision !== 'APPROVED') return fail('REVIEW_UNVERIFIED');
      if (pr.state !== 'OPEN' || pr.isDraft !== false || typeof pr.mergeStateStatus !== 'string'
        || !['CLEAN', 'UNSTABLE', 'HAS_HOOKS'].includes(pr.mergeStateStatus)) return fail('MERGE_NOT_READY');
      return [pr.reviewDecision, pr.mergeStateStatus];
    }
    return { slug, web, get, change, upload, page, all, read, rawPull, rawRelease, rawJob, attemptJobs, tagCommit, requiredChecks, mergePolicy };
  }
  async function createPersonalRepository(token: string, actor: { id: number; login: string }, name: string, privateRepo: boolean) {
    const slug = `${actor.login}/${name}`;
    if (!validRepo(slug)) return fail('BAD_INPUT');
    const created = row(await json(await send(token, api, '/user/repos', 'POST', { name, private: privateRepo, auto_init: false })));
    if (typeof created.full_name !== 'string' || created.full_name.toLowerCase() !== slug.toLowerCase()
      || row(created.owner).id !== actor.id || created.private !== privateRepo) return fail('BAD_RESPONSE');
    id(created.id);
    return `https://github.com/${slug}`;
  }
  return { actor, access, repository, graph, createPersonalRepository };
}
export type GitHubRemoteClient = ReturnType<ReturnType<typeof githubTransport>['repository']>;
