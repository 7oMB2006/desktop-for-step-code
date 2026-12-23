import { useEffect, useState, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';

export type GitLabLanguage = 'zh' | 'en';
export type GitLabTranslate = (zh: string, en: string) => string;
export const gitLabTranslate = (language: GitLabLanguage): GitLabTranslate => (zh, en) => language === 'zh' ? zh : en;

export function gitLabError(error: unknown, t: GitLabTranslate) {
  const message = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  const code = /(?:^|gitlab:)([A-Z][A-Z_]{2,48})\b/u.exec(message)?.[1];
  switch (code) {
    case 'BAD_INPUT': return t('请核对输入的地址、分支或内容。', 'Check the address, branches, or content.');
    case 'UNAVAILABLE': return t('GitLab 暂不可用。', 'GitLab is currently unavailable.');
    case 'DISABLED': return t('请先在设置中启用 GitLab。', 'Enable GitLab in Settings first.');
    case 'STALE': return t('预览已失效，请刷新并重新核对。', 'The preview expired. Refresh and review it again.');
    case 'ACCOUNT_REQUIRED': return t('请为此远端选择账户。', 'Select an account for this remote.');
    case 'ACCOUNT_CHANGED': return t('账户连接已变化，请刷新后再继续。', 'The account connection changed. Refresh before continuing.');
    case 'REMOTE_REQUIRED': return t('请选择可信的 GitLab 远端。', 'Select a trusted GitLab remote.');
    case 'REMOTE_CHANGED': return t('项目远端已变化，请刷新并核对。', 'The project remote changed. Refresh and check it.');
    case 'NOT_VERIFIED':
    case 'UNAUTHORIZED': return t('GitLab 未验证此账户。请检查令牌，或在设置中重新连接。', 'GitLab could not verify the account. Check the token or reconnect in Settings.');
    case 'ALREADY_LINKED': return t('此账户已经连接。', 'This account is already connected.');
    case 'ACCOUNT_LIMIT': return t('本设备已达到 GitLab 账户连接上限。', 'This device has reached its GitLab connection limit.');
    case 'NOT_FOUND': return t('此账户无法找到指定的 GitLab 对象。', 'This account could not find the specified GitLab object.');
    case 'FORBIDDEN': return t('GitLab 拒绝了此操作。请核对令牌权限和项目成员权限。', 'GitLab denied this action. Check token scope and project permissions.');
    case 'MERGE_BLOCKED': return t('GitLab 当前不允许合并此请求。', 'GitLab currently blocks this merge.');
    case 'HEAD_CHANGED': return t('提交已变化，请刷新并核对当前提交。', 'The commit changed. Refresh and review the current commit.');
    case 'BUSY': return t('已有 GitLab 操作正在处理。', 'A GitLab action is already in progress.');
    case 'OUTCOME_UNKNOWN': return t('上次写入结果未确认，请先在 GitLab 核对，不要重复提交。', 'Check the previous write in GitLab before submitting again.');
    case 'RATE_LIMITED': return t('GitLab 请求已达到限制，请稍后刷新。', 'GitLab rate-limited the request. Refresh later.');
    case 'PLATFORM_REJECTED': return t('GitLab 拒绝了此次写入。请刷新并核对目标状态。', 'GitLab rejected the write. Refresh and check the target state.');
    case 'SELECTION_LIMIT': return t('此设备已达到 GitLab 远端账户选择上限。', 'This device reached its GitLab remote account selection limit.');
    default: return t('未能确认 GitLab 操作的结果，请先查看当前状态。', 'The GitLab result could not be confirmed. Check the current state first.');
  }
}

export function useGitLabRead<T>(load: (() => Promise<T>) | undefined, key: string, revision: number) {
  const [result, setResult] = useState<{ key: string; revision: number; value?: T; error?: unknown }>();
  const enabled = Boolean(load);
  useEffect(() => {
    if (!load) return;
    let current = true;
    void load().then(value => {
      if (current) setResult({ key, revision, value });
    }, error => {
      if (current) setResult(previous => ({ key, revision, value: previous?.key === key ? previous.value : undefined, error }));
    });
    return () => { current = false; };
  }, [key, revision, enabled]);
  const visible = enabled && result?.key === key ? result : undefined;
  const current = visible?.revision === revision;
  return { value: visible?.value, error: current ? visible?.error : undefined, loading: enabled && !current };
}

export function GitLabLink({ origin, url, children }: { origin: string; url?: string; children: ReactNode }) {
  try {
    const link = new URL(url ?? '');
    if (link.protocol === 'https:' && link.origin === origin && !link.username && !link.password) {
      return <a className="gitlab-link" href={link.href} target="_blank" rel="noopener noreferrer">{children}<ExternalLink size={12} aria-hidden="true"/></a>;
    }
  } catch { /* Invalid service URLs remain plain text. */ }
  return <>{children}</>;
}

export function gitLabState(state: string, t: GitLabTranslate) {
  switch (state) {
    case 'opened': return t('已开启', 'Open');
    case 'closed': return t('已关闭', 'Closed');
    case 'merged': return t('已合并', 'Merged');
    case 'locked': return t('已锁定', 'Locked');
    case 'draft': return t('草稿', 'Draft');
    case 'running': return t('运行中', 'Running');
    case 'pending':
    case 'created':
    case 'preparing': return t('等待中', 'Pending');
    case 'waiting_for_resource': return t('等待资源', 'Waiting for resources');
    case 'success': return t('已通过', 'Passed');
    case 'failed': return t('未通过', 'Failed');
    case 'canceled': return t('已取消', 'Canceled');
    case 'skipped': return t('已跳过', 'Skipped');
    case 'manual': return t('等待手动操作', 'Manual');
    case 'scheduled': return t('已排程', 'Scheduled');
    default: return state || t('未知', 'Unknown');
  }
}

export function GitLabState({ state, t }: { state: string; t: GitLabTranslate }) {
  return <span className="gitlab-state" data-state={state}>{gitLabState(state, t)}</span>;
}
