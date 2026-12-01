import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requiredChecksForPull } from '../electron/github-required-checks';
import { GitHubError, type GitHubRow } from '../electron/github-rest';

const head = 'a'.repeat(40), base = 'b'.repeat(40), merge = 'c'.repeat(40);
const pr = { number: 9, state: 'open', draft: false, merge_commit_sha: merge,
  base: { ref: 'release/v1', sha: base }, head: { sha: head } };
const run = (id: string, conclusion: string, integration: number, isRequired = true) => ({
  __typename: 'CheckRun', id, name: 'Release test', status: 'COMPLETED', conclusion, isRequired,
  checkSuite: { app: { databaseId: integration } },
});
const rollup = (oid: string, nodes: GitHubRow[]) => ({ oid, statusCheckRollup: { contexts: {
  totalCount: nodes.length, nodes, pageInfo: { hasNextPage: false },
} } });
function fixture() {
  const calls: string[] = [];
  const input = {
    classic: [] as GitHubRow[],
    rules: [] as GitHubRow[],
    head: [] as GitHubRow[],
    merged: [] as GitHubRow[],
    protected: false,
    hideClassic: false,
    latest: pr,
  };
  const branchPath = '/branches/release%2Fv1';
  const client: Parameters<typeof requiredChecksForPull>[0] = {
    slug: 'octo/repo',
    get: async path => {
      calls.push(path);
      if (path === branchPath) return { name: 'release/v1', commit: { sha: base }, protected: input.protected };
      assert.equal(path, `${branchPath}/protection`);
      if (input.hideClassic) throw new GitHubError('NOT_FOUND');
      return { required_status_checks: { contexts: input.classic.map(check => check.context), checks: input.classic } };
    },
    all: async (path, map) => {
      calls.push(path);
      assert.equal(path, `/rules${branchPath}`);
      return { items: input.rules.map(map), complete: true };
    },
    rawPull: async (number, sha) => {
      assert.equal(number, 9);
      assert.equal(sha, head);
      return input.latest;
    },
    graph: async (_query, vars) => {
      calls.push('graph');
      assert.deepEqual(vars, { owner: 'octo', name: 'repo', number: 9, head, test: merge, includeTest: true });
      return { repository: {
        nameWithOwner: 'octo/repo', pullRequest: { number: 9, headRefOid: head, baseRefName: 'release/v1', baseRefOid: base },
        head: rollup(head, input.head), test: rollup(merge, input.merged),
      } };
    },
    label: value => String(value),
  };
  return { calls, input, run: () => requiredChecksForPull(client, pr) };
}

test('checks the test merge SHA when GitHub reports checks there, then switches to exact head when empty', async () => {
  const f = fixture();
  f.input.protected = true;
  f.input.classic = [{ context: 'Release test', app_id: 7 }];
  f.input.head = [run('head-success', 'SUCCESS', 7)];
  f.input.merged = [run('test-failure', 'FAILURE', 7)];
  let actual = await f.run();
  assert.equal(actual.summary.evaluatedSha, merge);
  assert.equal(actual.summary.state, 'failed');
  f.input.merged = [];
  actual = await f.run();
  assert.equal(actual.summary.evaluatedSha, head);
  assert.equal(actual.summary.state, 'passing');
  assert(f.calls.includes('/branches/release%2Fv1/protection'));
});

test('leaves required checks pending when evidence applies to another app or GitHub says it is optional', async () => {
  const f = fixture();
  f.input.rules = [{ type: 'required_status_checks', ruleset_id: 15, parameters: {
    strict_required_status_checks_policy: false, required_status_checks: [{ context: 'Release test', integration_id: 7 }],
  } }];
  f.input.head = [run('wrong-app', 'SUCCESS', 3), run('optional', 'SUCCESS', 7, false)];
  const actual = await f.run();
  assert.equal(actual.summary.state, 'pending');
  assert.equal(actual.summary.checks[0]?.state, 'pending');
});

test('fails closed when classic rules are hidden and distinguishes no configured checks', async () => {
  const f = fixture();
  f.input.protected = true;
  f.input.hideClassic = true;
  const hidden = await f.run();
  assert.equal(hidden.summary.state, 'unverified');
  assert.equal(hidden.summary.reason, 'NOT_FOUND');
  f.input.protected = false;
  const absent = await f.run();
  assert.equal(absent.summary.state, 'none');
  assert(!f.calls.includes('graph'));
});

test('fails closed when active rules require a merge queue or the base changes during the read', async () => {
  const f = fixture();
  f.input.rules = [{ type: 'merge_queue' }];
  assert.equal((await f.run()).summary.reason, 'MERGE_QUEUE');
  f.input.rules = [];
  f.input.latest = { ...pr, base: { ...pr.base, sha: 'd'.repeat(40) } };
  const moved = await f.run();
  assert.equal(moved.summary.state, 'unverified');
  assert.equal(moved.summary.reason, 'BASE_CHANGED');
});
