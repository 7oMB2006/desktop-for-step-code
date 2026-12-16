import type { GitHubRequiredChecks } from './github-contract';
import { gitHubError, type GitHubTranslate } from './github-workspace-ui';

export function requiredChecksForHead(requiredChecks: GitHubRequiredChecks | undefined, headSha: string): GitHubRequiredChecks {
  if (requiredChecks?.headSha === headSha) return requiredChecks;
  return { headSha, state: 'unverified', checks: [], reason: requiredChecks ? 'HEAD_CHANGED' : undefined };
}

export function requiredChecksAllowMerge(requiredChecks?: GitHubRequiredChecks) {
  return requiredChecks?.state === 'passing' || requiredChecks?.state === 'none';
}

export function GitHubRequiredChecksView({ requiredChecks, t }: { requiredChecks: GitHubRequiredChecks; t: GitHubTranslate }) {
  const summary = {
    passing: t('当前 head 的必需检查已通过', 'Required checks passed for this head'),
    pending: t('必需检查在等待运行或等待结果', 'Required checks are queued, running, or awaiting results'),
    failed: t('必需检查未通过', 'Required checks failed'),
    none: t('目标分支未配置必需检查', 'No required checks are configured for the base branch'),
    unverified: t('必需检查尚未核实', 'Required checks could not be verified'),
  }[requiredChecks.state];
  const states = {
    passing: t('通过', 'Passed'),
    pending: t('等待中', 'Pending'),
    failed: t('失败', 'Failed'),
    unverified: t('未核实', 'Unverified'),
  };
  return <section className="github-stack" aria-label={t('合并所需检查', 'Required merge checks')}>
    <h4>{t('合并所需检查', 'Required merge checks')}</h4>
    <strong data-required-check-state={requiredChecks.state}>{summary}</strong>
    <p className="github-muted">PR head · <code>{requiredChecks.headSha}</code></p>
    {requiredChecks.evaluatedSha && requiredChecks.evaluatedSha !== requiredChecks.headSha && <p className="github-muted">
      {t('GitHub 检查的合并测试提交', 'GitHub checks on the test merge commit')} · <code>{requiredChecks.evaluatedSha}</code>
    </p>}
    {requiredChecks.reason && <p className="github-muted">{gitHubError(requiredChecks.reason, t)}</p>}
    {requiredChecks.checks.length > 0 && <ul className="github-item-list">
      {requiredChecks.checks.map(check => <li key={`${check.name}:${check.integrationId ?? ''}`}>
        <bdi>{check.name}</bdi> · {states[check.state]}
        {check.integrationId && <span className="github-muted"> · GitHub App #{check.integrationId}</span>}
      </li>)}
    </ul>}
  </section>;
}
