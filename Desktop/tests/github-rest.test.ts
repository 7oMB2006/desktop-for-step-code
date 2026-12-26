import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubTransport, type GitHubRow } from '../electron/github-rest';
import { hash, observedMutation } from '../electron/github-mutations';
import { currentBranchPulls, matchesCurrentPull } from '../src/github-branch-match';
import type { GitHubPage, GitHubPRLabel, GitHubPull } from '../src/github-contract';

const slug = 'fixture-org/fixture-repo';
const api = 'https://api.github.com';
const token = 'github_pat_fixture_only_01234567890123456789012345';
const head = '1'.repeat(40);
const base = '2'.repeat(40);
const oldHead = '3'.repeat(40);
const merged = '4'.repeat(40);
const repo = { id: 10, full_name: slug };
const author = { id: 20, login: 'fixture-user' };

function pull(overrides: GitHubRow = {}) {
  return {
    id: 30, number: 7, state: 'open', draft: false, merged: false, title: 'Reviewed change', body: '',
    user: author, head: { sha: head, ref: 'reviewed-branch', repo }, base: { sha: base, ref: 'main', repo },
    ...overrides,
  };
}

function fixtureRequest(resolve: (url: URL) => unknown | Response, privateRepo = false) {
  const requests: URL[] = [];
  const request: typeof fetch = async (target, init) => {
    const url = new URL(String(target));
    requests.push(url);
    assert.equal(url.origin, api);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`);
    assert.equal(new Headers(init?.headers).get('x-github-api-version'), '2022-11-28');
    const value = resolve(url);
    return value instanceof Response ? value : Response.json(value);
  };
  return { client: githubTransport(request).repository(token, slug, privateRepo), requests };
}

function route(url: URL) { return url.pathname.replace(`/repos/${slug}`, ''); }
function check(headSha: string, id = 100) {
  return { id, head_sha: headSha, name: 'current build', status: 'completed', conclusion: 'success' };
}
function currentRun() {
  return { id: 51, head_sha: head, run_attempt: 2, name: 'CI', status: 'completed', conclusion: 'failure', repository: repo };
}

test('Issue comments are paged, redacted and bound to the issue even for direct lookups', async () => {
  const comment = { id: 8092387459, user: author, issue_url: `${api}/repos/${slug}/issues/2`, body: `${token} ${'a'.repeat(9000)}`,
    created_at: '2026-12-26T11:58:22Z', html_url: 'https://untrusted.invalid/' };
  const { client } = fixtureRequest(url => {
    if (route(url) === '/issues/2') return { number: 2 };
    if (route(url) === '/issues/2/comments') {
      assert.equal(url.searchParams.get('page'), '2');
      assert.equal(url.searchParams.get('per_page'), '5');
      return Response.json([comment], { headers: { link: '<https://untrusted.invalid/>; rel="next"' } });
    }
    assert.equal(route(url), `/issues/comments/${comment.id}`);
    return comment;
  });
  const query = { kind: 'issue-comments', number: 2 } as const;
  const list = await client.read({ ...query, page: 2 });
  assert.ok('items' in list && list.items && !list.complete);
  const first = list.items[0];
  assert.ok('truncated' in first && first.truncated);
  assert.equal(first.author, author.login);
  assert.equal(first.createdAt, Date.parse(comment.created_at));
  assert.equal(first.url, `https://github.com/${slug}/issues/2#issuecomment-${comment.id}`);
  assert(!JSON.stringify(list).includes(token));
  const single = await client.read({ ...query, commentId: comment.id });
  assert.ok('items' in single && single.complete);
  assert.deepEqual(single.items, [{ ...first, truncated: false, body: `[redacted] ${'a'.repeat(9000)}` }]);
  const wrongId = fixtureRequest(url => route(url) === '/issues/2' ? { number: 2 } : { ...comment, id: comment.id + 1 });
  await assert.rejects(wrongId.client.read({ ...query, commentId: comment.id }), { code: 'STALE' });
  comment.issue_url = `${api}/repos/${slug}/issues/3`;
  await assert.rejects(client.read({ ...query, commentId: comment.id }), { code: 'STALE' });
  const pr = fixtureRequest(() => ({ number: 2, pull_request: {} }));
  await assert.rejects(pr.client.read(query), { code: 'STALE' });
  assert.equal(pr.requests.length, 1);
});

test('Plan-limited private rules require independent exact unprotected-branch evidence; generic denials stay blocked', async () => {
  const plan = 'Upgrade to GitHub Pro or make this repository public to enable this feature.';
  const branch = { name: 'main', commit: { sha: base }, protected: false,
    protection: { enabled: false, required_status_checks: { enforcement_level: 'off', contexts: [], checks: [] } } };
  const listed = { name: 'main', commit: { sha: base }, protected: false };
  const run = async (options: { message?: string; matches?: GitHubRow[]; private?: boolean; protected?: boolean;
    changed?: boolean; rateLimited?: boolean; denyList?: boolean } = {}) => {
    const { client, requests } = fixtureRequest(url => {
      switch (route(url)) {
        case '/branches/main': return { ...branch, protected: options.protected ?? false };
        case '/rules/branches/main': return Response.json({ message: options.message ?? plan }, {
          status: 403, headers: options.rateLimited ? { 'x-ratelimit-remaining': '0' } : {},
        });
        case '/branches':
          assert.equal(url.searchParams.get('protected'), 'false');
          return options.denyList ? new Response(null, { status: 403 }) : options.matches ?? [listed];
        case '/pulls/7': return pull({ draft: !options.changed });
        default: assert.fail(`Unexpected endpoint ${route(url)}`);
      }
    }, options.private ?? true);
    const result = await client.requiredChecks(pull({ draft: true }));
    return { ...result, routes: requests.map(route) };
  };
  const verified = await run();
  assert.equal(verified.summary.state, 'none');
  assert.ok(verified.evidence);
  assert.deepEqual(verified.routes, ['/branches/main', '/rules/branches/main', '/branches', '/pulls/7']);
  assert.equal('source' in verified.summary && verified.summary.source, 'unprotected-branches');
  for (const option of [{ message: `Resource not accessible ${token}` }, { private: false }, { protected: true }, { rateLimited: true }]) {
    const denied = await run(option);
    assert.equal(denied.summary.state, 'unverified');
    assert.equal(denied.evidence, undefined);
    assert.equal('unavailableAt' in denied.summary && denied.summary.unavailableAt, 'branch-rules');
    assert(!denied.routes.includes('/branches'));
    assert(!JSON.stringify(denied).includes(token));
  }
  for (const option of [{ matches: [] }, { matches: [listed, listed] }, { matches: [{ ...listed, protected: true }] },
    { matches: [{ ...listed, commit: { sha: oldHead } }] }, { changed: true }, { denyList: true }]) {
    const blocked = await run(option);
    assert.equal(blocked.summary.state, 'unverified');
    assert.equal(blocked.evidence, undefined);
  }
});

test('pull filters apply on the server before pagination', async () => {
  const { client, requests } = fixtureRequest(() => []);
  for (const state of ['open', 'closed', 'all'] as const) {
    await client.read({ kind: 'pulls', state, page: 2 });
    assert.equal(requests.at(-1)?.searchParams.get('state'), state);
    assert.equal(requests.at(-1)?.searchParams.get('page'), '2');
  }
});

test('list distinguishes merged from closed without treating the timestamp as merge SHA evidence', async () => {
  const { client } = fixtureRequest(() => ['2026-12-20T10:00:00Z', null, 'invalid'].map((merged_at, index) =>
    pull({ number: index + 1, state: 'closed', merged: undefined, merged_at, merge_commit_sha: merged })));
  const { items } = await client.read({ kind: 'pulls' }) as GitHubPage<GitHubPull>;
  assert.deepEqual(items.map(item => item.merged), [true, false, false]);
  assert.ok(items.every(item => item.mergeCommitSha === undefined));
});

test('reads exact-head checks, workflow runs, status and each review commit before rechecking PR', async () => {
  let seenPull = 0;
  const { client, requests } = fixtureRequest(url => {
    switch (route(url)) {
      case '/pulls/7': seenPull++; return pull({ body: `Do not display ${token}` });
      case '/pulls/7/reviews': return [
        { id: 17, user: author, commit_id: oldHead, state: 'APPROVED', body: 'Older review', submitted_at: '2026-12-20T10:00:00Z' },
        { id: 18, user: author, commit_id: head, state: 'COMMENTED', body: 'On the current commit' },
      ];
      case `/commits/${head}/check-runs`: return { total_count: 1, check_runs: [check(head)] };
      case `/commits/${head}/status`: return { sha: head, state: 'pending', statuses: [{ id: 16, context: 'deploy', state: 'pending' }] };
      case '/actions/runs': {
        assert.equal(url.searchParams.get('head_sha'), head);
        return { total_count: 1, workflow_runs: [currentRun()] };
      }
      default: assert.fail(`Unexpected endpoint ${route(url)}`);
    }
  });
  const value = await client.read({ kind: 'pull', number: 7, headSha: head });
  assert.ok('pull' in value && value.pull && value.reviews && value.checks && value.actions);
  assert.equal(seenPull, 2);
  assert.equal(route(requests.at(-1)!), '/pulls/7');
  assert.equal(value.pull.headSha, head);
  assert.equal(value.pull.body, 'Do not display [redacted]');
  assert.deepEqual(value.reviews.items.map(review => review.commitSha), [oldHead, head]);
  assert.equal(value.reviews.items[0].submittedAt, Date.parse('2026-12-20T10:00:00Z'));
  assert.equal(value.checks.complete, true);
  assert.equal(value.checks.items[0]?.conclusion, 'success');
  assert.equal(value.actions.items[0]?.attempt, 2);
  assert.equal(value.actions.items[0]?.conclusion, 'failure');
  assert.equal(value.statuses?.state, 'pending');
});

test('rejects a green check from another SHA and a head that moves during detail collection', async () => {
  for (const stale of ['check', 'pull'] as const) {
    let pulls = 0;
    const { client } = fixtureRequest(url => {
      switch (route(url)) {
        case '/pulls/7': {
          pulls++;
          return stale === 'pull' && pulls === 2
            ? pull({ head: { sha: oldHead, ref: 'reviewed-branch', repo } }) : pull();
        }
        case '/pulls/7/reviews': return [];
        case `/commits/${head}/check-runs`:
          return { total_count: 1, check_runs: [check(stale === 'check' ? oldHead : head)] };
        case `/commits/${head}/status`: return { sha: head, state: 'pending', statuses: [] };
        case '/actions/runs': return { total_count: 0, workflow_runs: [] };
        default: assert.fail(`Unexpected endpoint ${route(url)}`);
      }
    });
    await assert.rejects(client.read({ kind: 'pull', number: 7, headSha: head }), { code: 'HEAD_CHANGED' });
  }
});

test('distinguishes empty datasets, denied checks, and incomplete Actions pagination', async () => {
  const { client } = fixtureRequest(url => {
    switch (route(url)) {
      case '/pulls/7': return pull();
      case '/pulls/7/reviews': return [];
      case `/commits/${head}/check-runs`: return new Response('', { status: 403 });
      case `/commits/${head}/status`: return { sha: head, state: 'pending', statuses: [] };
      case '/actions/runs': {
        const page = Number(url.searchParams.get('page'));
        return {
          total_count: 100,
          workflow_runs: Array.from({ length: 30 }, (_, index) => ({ ...currentRun(), id: 1000 * page + index })),
        };
      }
      default: assert.fail(`Unexpected endpoint ${route(url)}`);
    }
  });
  const value = await client.read({ kind: 'pull', number: 7, headSha: head });
  assert.ok('pull' in value && value.pull && value.reviews && value.actions);
  assert.equal(value.reviews.complete, true);
  assert.equal(value.checksUnavailable, 'FORBIDDEN');
  assert.deepEqual(value.checks, { complete: false, items: [] });
  assert.equal(value.actions.complete, false);
  assert.equal(value.actions.items.length, 90);
  assert.deepEqual(value.statuses?.items, []);
});

test('checks job membership via the exact attempt when documented job payloads omit run_attempt', async () => {
  // GitHub's 2022-11-28 job schema has optional run_attempt. The exact-attempt
  // list certifies membership even when the per-job object omits that field.
  const job = { id: 81, run_id: 51, head_sha: head, name: 'Test', status: 'completed', conclusion: 'failure',
    steps: [{ name: 'Run unit suite', status: 'completed', conclusion: 'failure' }] };
  const query = { kind: 'jobs', number: 7, headSha: head, runId: 51, attempt: 2 } as const;
  for (const include of [true, false]) {
    const { client, requests } = fixtureRequest(url => {
      switch (route(url)) {
        case '/pulls/7': return pull();
        case '/actions/runs/51': return currentRun();
        case '/actions/runs/51/attempts/2/jobs': return { total_count: include ? 1 : 0, jobs: include ? [job] : [] };
        case '/actions/jobs/81': return job;
        default: assert.fail(`Unexpected endpoint ${route(url)}`);
      }
    });
    if (!include) {
      await assert.rejects(client.rawJob(7, head, 51, 2, 81), { code: 'CHECK_CHANGED' });
      continue;
    }
    const values = await client.read(query);
    assert.ok('items' in values && values.items?.length === 1);
    const value = values.items[0];
    assert.ok(value && 'steps' in value);
    assert.equal(value.attempt, 2);
    assert.equal(value.headSha, head);
    assert.equal(value.steps?.[0]?.conclusion, 'failure');
    const result = await client.rawJob(7, head, 51, 2, 81);
    assert.equal(result.job?.id, 81);
    assert.ok(requests.filter(url => route(url) === '/actions/runs/51/attempts/2/jobs').length >= 2);
  }
});

test('rechecks the PR after validating the job and rejects an explicitly mismatched attempt', async () => {
  const job = { id: 81, run_id: 51, head_sha: head, name: 'Test', status: 'completed', conclusion: 'failure' };
  for (const stale of ['pull', 'attempt'] as const) {
    let jobRequested = false;
    const { client } = fixtureRequest(url => {
      switch (route(url)) {
        case '/pulls/7': return stale === 'pull' && jobRequested
          ? pull({ head: { sha: oldHead, ref: 'reviewed-branch', repo } }) : pull();
        case '/actions/runs/51': return currentRun();
        case '/actions/runs/51/attempts/2/jobs': return { total_count: 1, jobs: [job] };
        case '/actions/jobs/81': {
          jobRequested = true;
          return stale === 'attempt' ? { ...job, run_attempt: 1 } : job;
        }
        default: assert.fail(`Unexpected endpoint ${route(url)}`);
      }
    });
    await assert.rejects(client.rawJob(7, head, 51, 2, 81), { code: stale === 'pull' ? 'HEAD_CHANGED' : 'CHECK_CHANGED' });
    assert.equal(jobRequested, true);
  }
});

test('even a later attempt with the same job name cannot identify the approved rerun request', async () => {
  const startedAt = Date.parse('2026-12-01T10:00:00Z');
  const jobs = [
    { id: 82, run_id: 51, head_sha: head, name: 'Other job', started_at: '2026-12-01T10:00:03Z' },
    { id: 81, run_id: 51, head_sha: head, name: 'Selected job', started_at: '2026-12-01T09:00:00Z' },
    { id: 83, run_id: 51, head_sha: head, name: 'Selected job', started_at: '2026-12-01T10:00:03Z' },
  ];
  for (const job of jobs) {
    const { client } = fixtureRequest(url => {
      switch (route(url)) {
        case '/actions/runs/51': return { ...currentRun(), run_attempt: 3 };
        case '/actions/runs/51/attempts/3/jobs': return { total_count: 1, jobs: [job] };
        default: assert.fail(`Unexpected endpoint ${route(url)}`);
      }
    });
    const receipt = await observedMutation(client, {
      kind: 'rerun', number: 7, headSha: head, runId: 51, attempt: 2, jobId: 81, jobName: hash('Selected job'),
    }, startedAt);
    assert.equal(receipt.observed, false);
  }
});

test('history labels require an exact head or a verified merge SHA', async () => {
  const { client } = fixtureRequest(url => {
    switch (route(url)) {
      case `/commits/${head}/pulls`: return [pull()];
      case `/commits/${merged}/pulls`: return [
        pull({ number: 8, title: 'Squashed change' }),
        pull({ number: 9, title: 'Associated ancestor only' }),
      ];
      case '/pulls/8': return pull({ number: 8, title: 'Squashed change', state: 'closed', merged: true, merge_commit_sha: merged });
      case '/pulls/9': return pull({ number: 9, title: 'Associated ancestor only', state: 'closed', merged: true, merge_commit_sha: base });
      default: assert.fail(`Unexpected endpoint ${route(url)}`);
    }
  });
  const labels = await client.read({ kind: 'related', shas: [head, merged] });
  assert.ok(Array.isArray(labels));
  assert.deepEqual(labels.map(({ sha, number, evidence }) => ({ sha, number, evidence })), [
    { sha: head, number: 7, evidence: 'head' },
    { sha: merged, number: 8, evidence: 'merge' },
  ]);
});

test('chooses only an exact branch, repository and SHA, and requires a choice among duplicates', async () => {
  const fork = { ...repo, full_name: 'fixture-user/fixture-repo' };
  const source = { repository: fork.full_name.toUpperCase(), ref: 'reviewed-branch' };
  const expected = { sha: head, number: 9, evidence: 'head', title: 'Reviewed change',
    url: `https://github.com/${slug}/pull/9`, headSource: { ...source, repository: fork.full_name }, baseRef: 'main' };
  const sameSha = [
    pull(),
    pull({ number: 8, head: { sha: head, ref: 'Reviewed-branch', repo: fork } }),
    pull({ number: 9, head: { sha: head, ref: source.ref, repo: fork } }),
  ];
  const duplicate = pull({ number: 10, head: { sha: head, ref: source.ref, repo: fork }, base: { sha: base, ref: 'release', repo } });
  let items = sameSha;
  const { client } = fixtureRequest(url => {
    assert.equal(route(url), `/commits/${head}/pulls`);
    return items;
  });
  const get = async () => {
    const r = await client.read({ kind: 'branch-related', sha: head, branch: 'reviewed-branch' });
    assert.ok('items' in r && r.items?.every(label => 'evidence' in label));
    return r as GitHubPage<GitHubPRLabel>;
  };
  const single = await get();
  assert.deepEqual(currentBranchPulls(single, head, source).active, expected);
  assert.equal(currentBranchPulls(single, head, source, 7).active?.number, 9);
  assert.equal(currentBranchPulls(single, oldHead, source).active, undefined);
  assert.equal(currentBranchPulls(single, head).active, undefined);
  assert.equal(currentBranchPulls({ ...single, complete: false }, head, source).active, undefined);
  items = [...sameSha, duplicate];
  const multiple = await get();
  assert.equal(currentBranchPulls(multiple, head, source).active, undefined);
  assert.deepEqual(currentBranchPulls(multiple, head, source).matching.map(pull => pull.number), [9, 10]);
  assert.equal(currentBranchPulls(multiple, head, source, 10).active?.number, 10);
});

test('rejects PR details when a same-SHA source ref or repository changes during the read', async () => {
  const query = { kind: 'pull', number: 7, headSha: head, headSource: { repository: slug, ref: 'reviewed-branch' } } as const;
  for (const changed of ['none', 'ref', 'repository']) {
    let count = 0;
    const { client } = fixtureRequest(url => {
      switch (route(url)) {
        case '/pulls/7':
          return ++count === 1 || changed === 'none' ? pull() : pull({
            head: { sha: head, ref: changed === 'ref' ? 'another-ref' : query.headSource.ref,
              repo: changed === 'repository' ? { ...repo, full_name: 'other/fixture-repo' } : repo },
          });
        case '/pulls/7/reviews': return [];
        case `/commits/${head}/check-runs`: return { total_count: 0, check_runs: [] };
        case `/commits/${head}/status`: return { sha: head, state: 'pending', statuses: [] };
        case '/actions/runs': return { total_count: 0, workflow_runs: [] };
        default: assert.fail(`Unexpected endpoint ${route(url)}`);
      }
    });
    if (changed === 'none') {
      const result = await client.read(query);
      assert.ok('pull' in result && result.pull);
      const label = { sha: head, number: 7, title: '', url: '', evidence: 'head', headSource: query.headSource } as const;
      assert.equal(matchesCurrentPull(label, result.pull), true);
      assert.equal(matchesCurrentPull(label, { ...result.pull, headRef: 'stale-ref' }), false);
    } else {
      await assert.rejects(client.read(query), { code: 'HEAD_CHANGED' });
    }
  }
});
