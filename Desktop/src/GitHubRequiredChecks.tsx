import { CircleCheck, CircleDashed, CircleX, Clock3 } from 'lucide-react';
import { useState } from 'react';
import { DisclosureChevron } from './DisclosureChevron';
import type { GitHubRequiredChecks } from './github-contract';
import { gitHubError, type GitHubTranslate } from './github-workspace-ui';

export function requiredChecksForHead(requiredChecks: GitHubRequiredChecks | undefined, headSha: string): GitHubRequiredChecks {
  if (requiredChecks?.headSha === headSha) return requiredChecks;
  return { headSha, state: 'unverified', checks: [], reason: requiredChecks ? 'HEAD_CHANGED' : undefined };
}

export function requiredChecksAllowMerge(requiredChecks?: GitHubRequiredChecks) {
  return requiredChecks?.state === 'passing' || requiredChecks?.state === 'none';
}

export function GitHubRequiredChecksView({ requiredChecks, t, compact = false }: {
  requiredChecks: GitHubRequiredChecks; t: GitHubTranslate; compact?: boolean;
}) {
  const [details, setDetails] = useState(false);
  const [showPassed, setShowPassed] = useState(false);
  const summary = {
    passing: t('必需检查全部通过', 'Required checks passed for this head'),
    pending: t('正在等待必需检查完成', 'Required checks are queued, running, or awaiting results'),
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
  const priority = { failed: 0, unverified: 1, pending: 2, passing: 3 };
  const checks = compact ? [...requiredChecks.checks].sort((a, b) => priority[a.state] - priority[b.state])
    .filter(check => showPassed || check.state !== 'passing') : requiredChecks.checks;
  const failed = checks.filter(check => check.state === 'failed').length;
  const headline = compact && requiredChecks.state === 'failed' && failed
    ? t(`暂不能合并：${failed} 项必需检查失败`, `${failed} required ${failed === 1 ? 'check' : 'checks'} failed. Merge blocked.`)
    : summary;
  const evidence = !compact || details;
  return <section className="github-stack github-required" data-result={requiredChecks.state} aria-label={t('合并所需检查', 'Required merge checks')}>
    <div className="github-row github-check-summary" data-check={requiredChecks.state}>
      <Icon size={compact ? 19 : 16}/><strong className="github-grow" data-required-check-state={requiredChecks.state}>{headline}</strong>
      {!!requiredChecks.checks.length && <span className="github-mono">{passed}/{requiredChecks.checks.length} {t('通过', 'passed')}</span>}
    </div>
    {evidence && <p className="github-muted">{t('来源提交', 'PR head')} · <code>{requiredChecks.headSha}</code></p>}
    {requiredChecks.evaluatedSha && requiredChecks.evaluatedSha !== requiredChecks.headSha && <p className="github-muted">
      {t('GitHub 检查的合并测试提交', 'GitHub checks on the test merge commit')} · <code>{requiredChecks.evaluatedSha}</code>
    </p>}
    {requiredChecks.reason && <p className="github-muted">{gitHubError(requiredChecks.reason, t)}</p>}
    {checks.length > 0 && <ul className="github-item-list">
      {checks.map(check => {
        const State = icons[check.state];
        return <li className="github-row" data-check={check.state} key={`${check.name}:${check.integrationId ?? ''}`}>
          <State size={14}/><bdi className="github-grow">{check.name}</bdi>
          {evidence && check.integrationId && <span className="github-muted">GitHub App #{check.integrationId}</span>}
          <span>{states[check.state]}</span>
        </li>;
      })}
    </ul>}
    {compact && <div className="github-row github-check-tools">
      {passed > 0 && <button type="button" className="github-source" aria-expanded={showPassed} onClick={() => setShowPassed(!showPassed)}>
        <CircleCheck size={14}/>{t(`${passed} 项已通过`, `${passed} passed`)}<DisclosureChevron/>
      </button>}
      <button type="button" className="github-source" aria-expanded={details} onClick={() => setDetails(!details)}>
        {t('检查来源', 'Check sources')}<DisclosureChevron/>
      </button>
    </div>}
  </section>;
}
