import { CircleCheck, CircleDashed, CircleX, Clock3 } from 'lucide-react';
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
  const icons = { passing: CircleCheck, failed: CircleX, pending: Clock3, unverified: CircleDashed, none: CircleDashed };
  const Icon = icons[requiredChecks.state];
  const passed = requiredChecks.checks.filter(check => check.state === 'passing').length;
  return <section className="github-stack github-required" aria-label={t('合并所需检查', 'Required merge checks')}>
    <div className="github-row" data-check={requiredChecks.state}>
      <Icon size={16}/><strong className="github-grow" data-required-check-state={requiredChecks.state}>{summary}</strong>
      {!!requiredChecks.checks.length && <span className="github-mono">{passed}/{requiredChecks.checks.length} {t('通过', 'passed')}</span>}
    </div>
    <p className="github-muted">PR head · <code>{requiredChecks.headSha}</code></p>
    {requiredChecks.evaluatedSha && requiredChecks.evaluatedSha !== requiredChecks.headSha && <p className="github-muted">
      {t('GitHub 检查的合并测试提交', 'GitHub checks on the test merge commit')} · <code>{requiredChecks.evaluatedSha}</code>
    </p>}
    {requiredChecks.reason && <p className="github-muted">{gitHubError(requiredChecks.reason, t)}</p>}
    {requiredChecks.checks.length > 0 && <ul className="github-item-list">
      {requiredChecks.checks.map(check => {
        const State = icons[check.state];
        return <li className="github-row" data-check={check.state} key={`${check.name}:${check.integrationId ?? ''}`}>
          <State size={14}/><bdi className="github-grow">{check.name}</bdi>
          {check.integrationId && <span className="github-muted">GitHub App #{check.integrationId}</span>}
          <span>{states[check.state]}</span>
        </li>;
      })}
    </ul>}
  </section>;
}
