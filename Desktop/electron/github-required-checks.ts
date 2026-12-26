import type { GitHubRequiredChecks } from '../src/github-contract';
import { fail, GitHubError, positive, row, rows, segment, sha, type GitHubRow } from './github-rest';

const requiredRollup = `query RequiredPullChecks($owner: String!, $name: String!, $number: Int!, $head: GitObjectID!, $test: GitObjectID!, $includeTest: Boolean!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequest(number: $number) { number headRefOid baseRefName baseRefOid }
    head: object(oid: $head) { ... on Commit { ...RequiredCommit } }
    test: object(oid: $test) @include(if: $includeTest) { ... on Commit { ...RequiredCommit } }
  }
}
fragment RequiredCommit on Commit {
  oid
  statusCheckRollup {
    contexts(first: 100) {
      totalCount
      pageInfo { hasNextPage }
      nodes {
        __typename
        ... on CheckRun { id name status conclusion isRequired(pullRequestNumber: $number) checkSuite { app { databaseId } } }
        ... on StatusContext { id context state isRequired(pullRequestNumber: $number) }
      }
    }
  }
}`;

type Scope = {
  slug: string;
  privateRepo?: boolean;
  get(path: string): Promise<unknown>;
  all(path: string, map: (value: GitHubRow) => GitHubRow, query?: Record<string, string>): Promise<{ items: GitHubRow[]; complete: boolean }>;
  rawPull(number: number, head?: string): Promise<GitHubRow>;
  graph(query: string, variables: Record<string, unknown>): Promise<GitHubRow>;
  label(value: unknown, limit?: number): string;
};
type Required = { name: string; integrationId?: number };
type CheckState = GitHubRequiredChecks['checks'][number]['state'];

function contextName(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value))
    return fail('BAD_RESPONSE');
  return value;
}
function requirement(value: GitHubRow, app: unknown): Required {
  if (app !== undefined && app !== null && app !== -1 && !positive(app)) return fail('BAD_RESPONSE');
  return { name: contextName(value.context), integrationId: positive(app) ? app : undefined };
}
function classicRequired(value: unknown): Required[] {
  if (value === undefined || value === null) return [];
  const checks = row(value);
  if (!Array.isArray(checks.contexts) && !Array.isArray(checks.checks)) return fail('BAD_RESPONSE');
  const explicit = checks.checks === undefined ? []
    : rows(checks.checks).map(item => requirement(item, item.app_id));
  const names = (Array.isArray(checks.contexts) ? checks.contexts : []).map(contextName);
  const explicitNames = new Set(explicit.map(item => item.name));
  // Classic protection projects its app-specific checks in both fields. The
  // deprecated names alone do not show whether an app restriction was pinned.
  if (names.some(name => !explicitNames.has(name))) return fail('CHECK_SOURCE_UNVERIFIED');
  return explicit;
}

function statusRows(value: unknown, expectedSha: string) {
  const commit = row(value);
  if (commit.oid !== expectedSha) return fail('HEAD_CHANGED');
  if (commit.statusCheckRollup === null) return [];
  const contexts = row(row(commit.statusCheckRollup).contexts);
  const items = rows(contexts.nodes);
  if (row(contexts.pageInfo).hasNextPage !== false || contexts.totalCount !== items.length) return fail('CHECKS_INCOMPLETE');
  const ids = new Set();
  return items.map(item => {
    if (typeof item.id !== 'string' || !item.id || ids.has(item.id) || typeof item.isRequired !== 'boolean')
      return fail('BAD_RESPONSE');
    ids.add(item.id);
    if (item.__typename === 'StatusContext') {
      const state: CheckState = item.state === 'SUCCESS' ? 'passing' : item.state === 'PENDING' || item.state === 'EXPECTED' ? 'pending'
        : item.state === 'ERROR' || item.state === 'FAILURE' ? 'failed' : 'unverified';
      return { id: item.id, name: contextName(item.context), isRequired: item.isRequired, state, commitStatus: true, integrationId: undefined };
    }
    if (item.__typename !== 'CheckRun') return fail('BAD_RESPONSE');
    const app = item.checkSuite && row(item.checkSuite).app;
    const databaseId = app ? row(app).databaseId : undefined;
    const state: CheckState = item.status === 'COMPLETED'
      ? ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(String(item.conclusion)) ? 'passing'
        : ['ACTION_REQUIRED', 'CANCELLED', 'FAILURE', 'STALE', 'STARTUP_FAILURE', 'TIMED_OUT'].includes(String(item.conclusion))
          ? 'failed' : 'unverified'
      : ['EXPECTED', 'IN_PROGRESS', 'PENDING', 'QUEUED', 'REQUESTED', 'WAITING'].includes(String(item.status)) ? 'pending' : 'unverified';
    return { id: item.id, name: contextName(item.name), isRequired: item.isRequired, state, commitStatus: false,
      integrationId: positive(databaseId) ? databaseId : undefined };
  });
}
function summarise(states: CheckState[]): CheckState {
  if (states.includes('failed')) return 'failed';
  if (states.includes('unverified')) return 'unverified';
  if (!states.length || states.includes('pending')) return 'pending';
  return 'passing';
}

function explicitlyUnprotected(branch: GitHubRow, filteredList = false) {
  if (branch.protected !== false) return false;
  if (branch.protection === undefined) return filteredList;
  const protection = row(branch.protection);
  if (protection.enabled !== false && !(filteredList && protection.enabled === undefined)) return false;
  if (!protection.required_status_checks) return false;
  const status = row(protection.required_status_checks);
  return status.enforcement_level === 'off' && Array.isArray(status.contexts) && !status.contexts.length
    && ((filteredList && status.checks === undefined) || (Array.isArray(status.checks) && !status.checks.length));
}

export async function requiredChecksForPull(client: Scope, pull: GitHubRow) {
  const headSha = sha(row(pull.head).sha);
  let checks: GitHubRequiredChecks['checks'] = [];
  let unavailableAt: GitHubRequiredChecks['unavailableAt'];
  let rulesUnavailable: GitHubRequiredChecks['rulesUnavailable'];
  try {
    const base = row(pull.base);
    const baseName = contextName(base.ref), baseSha = sha(base.sha), number = pull.number;
    const testSha = pull.merge_commit_sha == null ? undefined : sha(pull.merge_commit_sha);
    const branchRoute = `/branches/${segment(baseName)}`;
    unavailableAt = 'base-branch';
    const branch = row(await client.get(branchRoute));
    if (branch.name !== baseName || row(branch.commit).sha !== baseSha) return fail('BASE_CHANGED');
    unavailableAt = 'branch-rules';
    let rules: Awaited<ReturnType<Scope['all']>>;
    try {
      rules = await client.all(`/rules${branchRoute}`, item => item);
    } catch (error) {
      if (!(error instanceof GitHubError) || error.code !== 'RULES_PLAN_RESTRICTED' || !client.privateRepo
        || !explicitlyUnprotected(branch)) throw error;
      // The server-side filter excludes both classic protection and rulesets.
      // Require a positive match, never infer absence from a denied or empty list.
      rulesUnavailable = error.code;
      unavailableAt = 'unprotected-branches';
      const list = await client.all('/branches', item => item, { protected: 'false' });
      const matching = list.items.filter(item => item.name === baseName);
      if (!list.complete || matching.length !== 1 || !explicitlyUnprotected(matching[0], true)) return fail('CHECKS_INCOMPLETE');
      if (row(matching[0].commit).sha !== baseSha) return fail('BASE_CHANGED');
      rules = { items: [], complete: true };
    }
    if (typeof branch.protected !== 'boolean' || !rules.complete) return fail('CHECKS_INCOMPLETE');
    const metadata = branch.protection ? row(branch.protection) : undefined;
    const metadataContexts = metadata?.required_status_checks ? row(metadata.required_status_checks).contexts : undefined;
    const noClassicProtection = branch.protected === false
      || (metadata?.enabled === false && Array.isArray(metadataContexts) && !metadataContexts.length);
    unavailableAt = 'classic-protection';
    const classic = noClassicProtection ? undefined : row(await client.get(`${branchRoute}/protection`));
    const classicConfig = classic?.required_status_checks;
    const required = classicRequired(classicConfig);
    let strict = Boolean(classicConfig && row(classicConfig).strict === true);
    const applicable = [];
    unavailableAt = 'branch-rules';
    for (const rule of rules.items) {
      if (typeof rule.type !== 'string') return fail('BAD_RESPONSE');
      if (rule.type === 'merge_queue') return fail('MERGE_QUEUE');
      if (rule.type === 'workflows' || rule.type === 'required_workflows') return fail('WORKFLOWS_REQUIRED');
      if (rule.type !== 'required_status_checks') continue;
      const params = row(rule.parameters);
      if (typeof params.strict_required_status_checks_policy !== 'boolean') return fail('BAD_RESPONSE');
      strict ||= params.strict_required_status_checks_policy;
      required.push(...rows(params.required_status_checks).map(item => requirement(item, item.integration_id)));
      applicable.push([rule.ruleset_id ?? null, params]);
    }
    const unique = [...new Map(required.map(value => [JSON.stringify(value), value])).values()]
      .sort((left, right) => left.name.localeCompare(right.name) || (left.integrationId ?? 0) - (right.integrationId ?? 0));
    checks = unique.map(value => ({ name: client.label(value.name, 512), integrationId: value.integrationId, state: 'unverified' }));
    if (!positive(number)) return fail('BAD_RESPONSE');
    async function recheck() {
      unavailableAt = 'pull-recheck';
      if (!positive(number)) return fail('BAD_RESPONSE');
      const after = await client.rawPull(number, headSha);
      if (row(after.base).sha !== baseSha || row(after.base).ref !== baseName || after.state !== pull.state
        || after.draft !== pull.draft || (after.merge_commit_sha ?? undefined) !== testSha) return fail('BASE_CHANGED');
    }
    const configuration = [baseName, baseSha, strict, classicConfig ?? null, applicable, unique];
    if (!unique.length) {
      if (metadataContexts !== undefined && (!Array.isArray(metadataContexts) || metadataContexts.length))
        return fail('CHECKS_INCOMPLETE');
      await recheck();
      if (rulesUnavailable) return { summary: { state: 'none', headSha, checks, rulesUnavailable,
        source: 'unprotected-branches' } satisfies GitHubRequiredChecks, evidence: [...configuration, 'unprotected-branches'] };
      return { summary: { state: 'none', headSha, checks } satisfies GitHubRequiredChecks, evidence: configuration };
    }
    if (strict && pull.mergeable_state === 'behind') {
      await recheck();
      return { summary: { state: 'pending', headSha, checks, reason: 'BASE_UPDATE_REQUIRED' } satisfies GitHubRequiredChecks };
    }
    const [owner, name] = client.slug.split('/');
    unavailableAt = 'required-rollup';
    const query = await client.graph(requiredRollup, { owner, name, number, head: headSha, test: testSha ?? headSha, includeTest: Boolean(testSha) });
    const repository = row(query.repository), pr = row(repository.pullRequest);
    if (repository.nameWithOwner !== client.slug || pr.number !== number || pr.headRefOid !== headSha
      || pr.baseRefName !== baseName || pr.baseRefOid !== baseSha) return fail('BASE_CHANGED');
    const headStatuses = statusRows(repository.head, headSha);
    const testStatuses = testSha ? statusRows(repository.test, testSha) : [];
    const selected = testStatuses.length ? testStatuses : headStatuses;
    const evaluatedSha = testStatuses.length ? testSha : headSha;
    const eligible = selected.filter(item => item.isRequired);
    // A requirement that GitHub marks required but that branch routes did not
    // disclose is not safe to silently ignore.
    if (eligible.some(item => !unique.some(check => check.name === item.name))) return fail('CHECKS_INCOMPLETE');
    checks = unique.map(value => {
      const candidates = eligible.filter(item => item.name === value.name);
      const states = candidates.flatMap(item => {
        if (!value.integrationId || item.integrationId === value.integrationId) return [item.state];
        if (item.commitStatus || item.integrationId === undefined) return ['unverified' as const];
        return [];
      });
      return { name: client.label(value.name, 512), integrationId: value.integrationId, state: summarise(states) };
    });
    await recheck();
    const state = summarise(checks.map(check => check.state));
    const evidence = [configuration, testSha, evaluatedSha, eligible.map(item => [item.id, item.state, item.integrationId])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])))];
    return { summary: { state, headSha, evaluatedSha, checks } satisfies GitHubRequiredChecks, evidence };
  } catch (error) {
    if (error instanceof GitHubError && error.code === 'HEAD_CHANGED') throw error;
    const reason = error instanceof GitHubError ? error.code : 'REQUEST_FAILED';
    return { summary: { state: 'unverified', headSha, checks, reason, unavailableAt,
      ...(rulesUnavailable && { rulesUnavailable }) } satisfies GitHubRequiredChecks };
  }
}
