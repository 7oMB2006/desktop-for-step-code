import { useState } from 'react';
import { RotateCw } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import type { GitHubBridge, GitHubScope } from './github-contract';
import type { GitHubWorkspaceTarget } from './GitHubWorkspace';
import { GitHubRequiredChecksView, requiredChecksForHead } from './GitHubRequiredChecks';
import { GitHubChecks } from './GitHubWorkflow';
import { gitHubError, GitHubLink, GitHubMark, githubTranslate, useGitHubRead, type GitHubLanguage } from './github-workspace-ui';
import './github-workspace.css';

export function GitHubBranchPanel({ bridge, scope, headSha, language, onOpen, onRemote }: {
  bridge: GitHubBridge; scope: GitHubScope; headSha: string | null; language: GitHubLanguage;
  onOpen(scope: GitHubScope, pull?: GitHubWorkspaceTarget['pull']): void;
  onRemote(remote?: string): void;
}) {
  const t = githubTranslate(language);
  const [selected, setSelected] = useState<number>();
  const key = JSON.stringify([scope, headSha]);
  const detected = useGitHubRead(() => bridge.githubStatus(scope), key);
  const authenticated = detected.value?.enabled && detected.value.repository && detected.value.selectedId;
  const identity = detected.value?.connections.find(account => account.id === detected.value?.selectedId);
  const canRead = authenticated && headSha && detected.value?.headSha === headSha;
  const readKey = `${key}:${identity?.id ?? ''}:${identity?.revision ?? ''}:${headSha ?? ''}`;
  const associated = useGitHubRead(canRead ? () => bridge.githubRead({ scope, query: { kind: 'related', shas: [headSha] } }) : undefined, readKey);
  const matchingHeads = associated.value?.filter(pull => pull.evidence === 'head' && pull.sha === headSha);
  const latest = matchingHeads?.find(pull => pull.number === selected) ?? matchingHeads?.[0];
  const detail = useGitHubRead(latest ? () => bridge.githubRead({ scope, query: { kind: 'pull', number: latest.number, headSha: latest.sha } }) : undefined,
    `${readKey}:${latest?.number ?? ''}`);
  return <section className="github-branch github-section" aria-label={t('当前分支的 GitHub 检查', 'GitHub checks for the current branch')}>
    <div className="github-row">
      <h4 className="github-grow"><GitHubMark size={15}/> GitHub</h4>
      <button type="button" className="github-button" disabled={detected.loading || associated.loading || detail.loading} onClick={() => { detected.reload(); associated.reload(); detail.reload(); }}
        aria-label={t('刷新 GitHub 检查', 'Refresh GitHub checks')}><RotateCw size={13}/></button>
      <button type="button" className="github-button" onClick={() => onOpen(scope)}>{t('打开 GitHub 工作区', 'Open GitHub workspace')}</button>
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
    {(!detected.loading && detected.value && !canRead) && <p className="github-muted">{headSha && detected.value.headSha && headSha !== detected.value.headSha
      ? t('工作树的 head 已变化，请刷新 Git 工作台。', 'The worktree head changed. Refresh the Git workbench.')
      : t('在 GitHub 工作区选择远端和账户后，可读取当前 head 的 PR。', 'Select the remote and an account in the GitHub workspace to read pull requests for this head.')}</p>}
    {associated.value?.length === 0 && <p className="github-muted">{t('未找到与此提交 SHA 匹配的 PR。', 'No pull requests matched this commit SHA.')}</p>}
    {!!associated.value?.length && <ul className="github-item-list">{associated.value.map(pull => <li className="github-row" key={`${pull.number}:${pull.evidence}`}>
      <span className="github-grow"><GitHubLink url={pull.url}>#{pull.number} {pull.title}</GitHubLink> · {pull.evidence === 'head'
        ? t('当前 head', 'Current head') : t('合并提交', 'Merge commit')}</span>
      {pull.evidence === 'head' && (matchingHeads?.length ?? 0) > 1 && <button type="button" className="github-button" aria-pressed={latest?.number === pull.number}
        onClick={() => setSelected(pull.number)}>{t('检查', 'Checks')}</button>}
      <button type="button" className="github-button" onClick={() => onOpen(scope, { number: pull.number, headSha: pull.evidence === 'head' ? pull.sha : undefined })}>{t('查看 PR', 'View PR')}</button>
    </li>)}</ul>}
    {detail.value && <div className="github-stack">
      <h4>{t(`PR #${detail.value.pull.number} 的当前 head 检查`, `Current-head checks for PR #${detail.value.pull.number}`)}</h4>
      {detail.value.pull.state === 'open' && <GitHubRequiredChecksView
        requiredChecks={requiredChecksForHead(detail.value.requiredChecks, detail.value.pull.headSha)} t={t}/>}
      {detail.value.checksUnavailable ? <p className="github-error">{gitHubError(detail.value.checksUnavailable, t)}</p> : <GitHubChecks checks={detail.value.checks.items} t={t}/>}
      {detail.value.statusesUnavailable && <p className="github-error">{gitHubError(detail.value.statusesUnavailable, t)}</p>}
      {detail.value.statuses && <GitHubChecks checks={detail.value.statuses.items} t={t}/>}
    </div>}
  </section>;
}
