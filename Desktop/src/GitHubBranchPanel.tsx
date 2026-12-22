import { useState } from 'react';
import { GitPullRequestDraft, RotateCw } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { currentBranchPulls, matchesCurrentPull } from './github-branch-match';
import type { GitHubBridge, GitHubScope } from './github-contract';
import type { GitHubWorkspaceTarget } from './GitHubWorkspace';
import { GitHubRequiredChecksView, requiredChecksForHead } from './GitHubRequiredChecks';
import { GitHubChecks } from './GitHubWorkflow';
import { gitHubError, GitHubLink, GitHubMark, githubTranslate, useGitHubRead, type GitHubLanguage } from './github-workspace-ui';
import './github-workspace.css';

export function GitHubBranchPanel({ bridge, scope, branch, headSha, language, onOpen, onRemote }: {
  bridge: GitHubBridge; scope: GitHubScope; branch: string | null; headSha: string | null; language: GitHubLanguage;
  onOpen(scope: GitHubScope, pull?: GitHubWorkspaceTarget['pull']): void;
  onRemote(remote?: string): void;
}) {
  const t = githubTranslate(language);
  const [selected, setSelected] = useState<{ key: string; number: number }>();
  const key = JSON.stringify([scope, branch, headSha]);
  const detected = useGitHubRead(() => bridge.githubStatus(scope), key);
  const identity = detected.value?.connections.find(account => account.id === detected.value?.selectedId);
  const canRead = detected.value?.enabled && !!detected.value.repository && !!identity && headSha
    && detected.value.headSha === headSha && (detected.value.branch ?? null) === branch;
  const source = branch ? detected.value?.headSource : undefined;
  const readKey = JSON.stringify([key, identity?.id, identity?.revision, detected.value?.repository, source]);
  const associated = useGitHubRead(canRead ? () => bridge.githubRead({ scope, query: { kind: 'branch-related', sha: headSha, branch } }) : undefined, readKey);
  const { active, matching } = currentBranchPulls(associated.value, headSha, source, selected?.key === readKey ? selected.number : undefined);
  const needsChoice = matching.length > 1 || (matching.length > 0 && associated.value?.complete === false);
  const detail = useGitHubRead(active ? () => bridge.githubRead({
    scope, query: { kind: 'pull', number: active.number, headSha: active.sha, headSource: active.headSource },
  }) : undefined, JSON.stringify([readKey, active?.number]));
  const details = active && detail.value && matchesCurrentPull(active, detail.value.pull) ? detail.value : undefined;
  const headMoved = detected.value?.headSha !== (headSha ?? undefined) || (detected.value?.branch ?? null) !== branch;
  return <section className="github-branch github-section" aria-label={t('当前分支的 GitHub 检查', 'GitHub checks for the current branch')}>
    <div className="github-row">
      <h4 className="github-grow"><GitHubMark size={15}/> GitHub</h4>
      <button type="button" className="github-button" disabled={detected.loading || associated.loading || detail.loading}
        onClick={() => { setSelected(undefined); detected.reload(); associated.reload(); detail.reload(); }}
        aria-label={t('刷新 GitHub 检查', 'Refresh GitHub checks')}><RotateCw size={13}/></button>
      <button type="button" className="github-button" onClick={() => onOpen({
        ...scope, remote: scope.remote ?? (detected.value?.remotes.length === 1 ? detected.value.remotes[0].name : undefined),
      })}>{t('打开 GitHub 工作区', 'Open GitHub workspace')}</button>
      {branch && headSha && detected.value?.enabled && !headMoved && <button type="button" className="github-button"
        onClick={() => onOpen(scope, { create: true })}><GitPullRequestDraft size={13} aria-hidden="true"/> {t('新建草稿 PR', 'New draft PR')}</button>}
    </div>
    {!!detected.value && detected.value.remotes.length > 1 && <label className="github-field">
      {t('用于 PR 的 GitHub 远端', 'GitHub remote for pull requests')}
      <DisclosureSelect value={scope.remote ?? ''} onChange={event => { setSelected(undefined); onRemote(event.currentTarget.value || undefined); }}>
        <option value="">{t('选择远端', 'Select a remote')}</option>
        {detected.value.remotes.map(remote => <option value={remote.name} key={remote.name}>{remote.name} · {remote.repository}</option>)}
      </DisclosureSelect>
    </label>}
    {detected.loading || associated.loading || detail.loading ? <p role="status" className="github-muted">{t('正在读取当前 head…', 'Reading the current head…')}</p>
      : detected.error !== undefined || associated.error !== undefined || detail.error !== undefined
        ? <p role="alert" className="github-error">{gitHubError(detected.error ?? associated.error ?? detail.error, t)}</p>
        : null}
    {(!detected.loading && detected.value && !canRead) && <p className="github-muted">{headMoved
      ? t('工作树的 head 已变化，请刷新 Git 工作台。', 'The worktree head changed. Refresh the Git workbench.')
      : t('在 GitHub 工作区选择远端和账户后，可读取当前 head 的 PR。', 'Select the remote and an account in the GitHub workspace to read pull requests for this head.')}</p>}
    {associated.value?.complete && !associated.value.items.length && <p className="github-muted">{t('未找到与此提交 SHA 匹配的 PR。', 'No pull requests matched this commit SHA.')}</p>}
    {associated.value?.complete === false && <p className="github-muted">{t('未能读取完整的关联 PR 列表。', 'The related pull request list is incomplete.')}</p>}
    {associated.value?.items.some(pull => pull.evidence === 'head') && !source && <p className="github-muted">
      {t('未确认当前分支的来源。可打开关联 PR 查看检查。', 'The current branch source is unverified. Open a related pull request to see its checks.')}</p>}
    {needsChoice && !active && <p className="github-muted">{t('选择要查看检查的 PR。', 'Select a pull request to view its checks.')}</p>}
    {!!associated.value?.items.length && <ul className="github-item-list">{associated.value.items.map(pull => {
      const isCurrent = matching.includes(pull);
      return <li className="github-row" key={`${pull.number}:${pull.evidence}`}>
        <span className="github-grow"><GitHubLink url={pull.url}>#{pull.number} {pull.title}</GitHubLink> · {pull.evidence === 'merge'
          ? t('合并提交', 'Merge commit') : isCurrent ? t('当前 head', 'Current head') : t('相同 SHA', 'Same SHA')}
          {pull.headSource && <> · <code>{pull.headSource.repository}:{pull.headSource.ref}</code></>}
          {pull.baseRef && <> → <code>{pull.baseRef}</code></>}
        </span>
        {isCurrent && needsChoice && <button type="button" className="github-button" aria-pressed={active?.number === pull.number}
          aria-label={t(`PR #${pull.number} 的检查`, `Checks for PR #${pull.number}`)}
          onClick={() => setSelected({ key: readKey, number: pull.number })}>{t('检查', 'Checks')}</button>}
        <button type="button" className="github-button" onClick={() => onOpen(scope, { number: pull.number, headSha: pull.evidence === 'head' ? pull.sha : undefined })}>{t('查看 PR', 'View PR')}</button>
      </li>;
    })}</ul>}
    {detail.value && !details && <p role="alert" className="github-error">{gitHubError({ code: 'HEAD_CHANGED' }, t)}</p>}
    {details && <div className="github-stack">
      <h4>{t(`PR #${details.pull.number} 的当前 head 检查`, `Current-head checks for PR #${details.pull.number}`)}</h4>
      {details.pull.state === 'open' && <GitHubRequiredChecksView
        requiredChecks={requiredChecksForHead(details.requiredChecks, details.pull.headSha)} t={t}/>}
      {details.checksUnavailable ? <p className="github-error">{gitHubError(details.checksUnavailable, t)}</p> : <GitHubChecks checks={details.checks.items} t={t}/>}
      {details.statusesUnavailable && <p className="github-error">{gitHubError(details.statusesUnavailable, t)}</p>}
      {details.statuses && <GitHubChecks checks={details.statuses.items} t={t}/>}
    </div>}
  </section>;
}
