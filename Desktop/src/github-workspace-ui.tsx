import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import type { DesktopBridge } from './contracts';
import type { GitHubStatus } from './github-contract';

export type GitHubLanguage = 'zh' | 'en';
export type GitHubTranslate = (zh: string, en: string) => string;

export const githubTranslate = (language: GitHubLanguage): GitHubTranslate => (zh, en) => language === 'zh' ? zh : en;

export function GitHubMark({ size = 16 }: { size?: number }) {
  return <span className="github-mark" style={{ width: size, height: size }} aria-hidden="true"/>;
}

export function useGitHubStatus(bridge: DesktopBridge | undefined, active: boolean, capabilityRevision: number) {
  const [status, setStatus] = useState<GitHubStatus>();
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!active || typeof bridge?.githubStatus !== 'function') return;
    const request = ++generation.current;
    try {
      const next = await bridge.githubStatus();
      if (request === generation.current) { setStatus(next); setRevision(value => value + 1); }
    } catch (error) {
      if (request === generation.current) setStatus(undefined);
      throw error;
    }
  }, [bridge, active]);
  useEffect(() => {
    if (!active || typeof bridge?.githubStatus !== 'function') return;
    const update = () => { void refresh().catch(() => {}); };
    const unsubscribe = bridge.onEvent(event => { if (event.type === 'desktop_plugin_catalog_changed') update(); });
    update();
    return () => { generation.current++; unsubscribe(); };
  }, [bridge, active, capabilityRevision, refresh]);
  return { status, refresh, revision };
}

export function gitHubError(error: unknown, t: GitHubTranslate): string {
  // Errors from GitHub may contain private response details. Only relay known codes.
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  const code = text.match(/(?:^|github:)([A-Z][A-Z_]{2,48})(?:$|\b)/u)?.[1];
  switch (code) {
    case 'READ_ONLY': return t('此连接只读，请在集成设置中选择开发权限并重新连接。', 'Read-only connection. Reconnect with development access in Integrations.');
    case 'ORIGIN_EXISTS': return t('已有 origin，不会覆盖。请在 Git 工作台核对远端。', 'An origin already exists. Check the remote in Git.');
    case 'PUSH_FORBIDDEN': return t('推送被拒绝。请检查令牌是否覆盖此仓库并允许 Contents 写入，以及工作流权限和组织策略。', 'Push denied. Check token repository selection, Contents write, workflow access and organization policies.');
    case 'PUSH_REJECTED': return t('远端拒绝更新，请核对分支历史和保护规则。', 'Check branch history and protection rules.');
    case 'BAD_INPUT': return t('请核对输入的分支、编号和完整提交 SHA。', 'Check the branches, numbers, and full commit SHA.');
    case 'BUSY': return t('此目标已有操作正在处理。', 'An operation is in progress for this target.');
    case 'UNAVAILABLE': return t('GitHub 或当前目标暂不可用。', 'GitHub or the current target is unavailable.');
    case 'PLUGIN_DISABLED': return t('请在集成设置中启用 GitHub。', 'Enable GitHub in Integrations.');
    case 'WORKSPACE_REQUIRED': return t('请先打开项目中已注册的目录。', 'Open a registered project directory first.');
    case 'SESSION_CHANGED': return t('无法确认会话与仓库的关联。请核对当前项目和工作目录后刷新。', 'Could not verify the repository for this conversation. Check the project and working directory, then refresh.');
    case 'ACCOUNT_REQUIRED': return t('请为此项目或会话选择一个连接。', 'Select a connection for this project or conversation.');
    case 'ACCOUNT_CHANGED': return t('账户连接已变化，请重新读取后再继续。', 'The account connection changed. Refresh before continuing.');
    case 'FINE_GRAINED_TOKEN_REQUIRED': return t('请输入 GitHub 细粒度个人访问令牌。', 'Enter a GitHub fine-grained personal access token.');
    case 'CLI_LOGIN_FAILED': return t('无法导入。请确认 gh 已登录此账户且支持 --user 和 --no-refresh。', 'Check the gh login and support for --user and --no-refresh.');
    case 'BROWSER_LOGIN_FAILED': return t('浏览器授权失败。请核对客户端 ID 和设备授权设置。', 'Sign-in failed. Check the client ID and device flow settings.');
    case 'NOT_VERIFIED': return t('未能验证 GitHub 账户。请在设置中重连。', 'GitHub could not verify the account. Reconnect it in Settings.');
    case 'UNAUTHORIZED': return t('GitHub 未接受此凭据。请在设置中重连。', 'GitHub rejected this credential. Reconnect it in Settings.');
    case 'FORBIDDEN': return t('GitHub 拒绝此访问。请核对仓库权限和组织授权。', 'GitHub denied access. Check repository permissions and organization authorization.');
    case 'NOT_FOUND': return t('此账户无法找到指定的 GitHub 对象。', 'This account could not find the specified GitHub object.');
    case 'REPOSITORY_CHANGED': return t('仓库或 remote 已变化，请重新选择目标。', 'The repository or remote changed. Select the target again.');
    case 'REPOSITORY_REQUIRED': return t('请选择对应的 GitHub.com 远端。', 'Select the GitHub.com remote for this action.');
    case 'HEAD_CHANGED': return t('提交已变化，请刷新并核对当前 head。', 'The commit changed. Refresh and check the current head.');
    case 'BASE_CHANGED': return t('目标分支已变化，请刷新 PR。', 'The base branch changed. Refresh the PR.');
    case 'BASE_UPDATE_REQUIRED': return t('仓库规则要求来源分支跟上当前目标分支。', 'Repository rules require the head branch to be up to date with the base branch.');
    case 'CHECK_CHANGED': return t('此任务或运行尝试已变化。请刷新当前 head 的检查。', 'The job or run attempt changed. Refresh the checks for the current head.');
    case 'CHECKS_INCOMPLETE': return t('GitHub 返回的检查结果不完整。', 'GitHub returned incomplete check results.');
    case 'MERGE_QUEUE': return t('目标分支使用 GitHub 合并队列。', 'The base branch uses the GitHub merge queue.');
    case 'WORKFLOWS_REQUIRED': return t('仓库规则需要核实指定的工作流。', 'Repository rules require verification of specific workflows.');
    case 'REQUIRED_CHECKS_PENDING': return t('当前 head 的部分必需检查仍在等待结果。请刷新 PR。', 'Some required checks are still pending for this head. Refresh the PR.');
    case 'REQUIRED_CHECKS_FAILED': return t('当前 head 的必需检查未通过。请刷新 PR。', 'Required checks failed for this head. Refresh the PR.');
    case 'REQUIRED_CHECKS_UNVERIFIED': return t('无法核实当前 head 的必需检查。请刷新 PR。', 'Required checks could not be verified for this head. Refresh the PR.');
    case 'TAG_CHANGED': return t('远端 tag 不存在或指向的提交已变化。请重新核对。', 'The remote tag is missing or points to a different commit. Check again.');
    case 'TAG_PROTECTION_UNVERIFIED': return t('无法验证此 tag 禁止更新和删除的 GitHub 仓库规则。', 'GitHub repository rules protecting this tag against updates and deletion could not be verified.');
    case 'STALE': return t('预览已失效，请重新读取目标并生成预览。', 'The preview expired. Reload the target and prepare the action again.');
    case 'PENDING_VERIFICATION': return t('上次操作的结果待核对。请检查操作记录。', 'An earlier operation needs verification. Check the activity records.');
    case 'REVIEW_REQUIRED': return t('GitHub 要求完成评审后才能合并。', 'GitHub requires a review before merging.');
    case 'CHANGES_REQUESTED': return t('评审者已要求修改，请处理后重新评审。', 'A reviewer requested changes. Resolve them and request another review.');
    case 'MERGE_NOT_READY': return t('GitHub 目前未将此 PR 标记为可合并。', 'GitHub has not marked this PR as mergeable.');
    case 'REVIEW_UNVERIFIED': return t('未能核实 GitHub 的评审要求。', 'Could not verify GitHub review requirements.');
    case 'ALREADY_EXISTS': return t('同一目标已有记录。请刷新并检查。', 'A record already exists for this target. Refresh to inspect it.');
    case 'REPOSITORY_EXISTS': return t('该账户下已存在同名仓库。', 'A repository with this name already exists under the selected account.');
    case 'ASSET_CHANGED': return t('附件已变化或选择已过期。请重新选择文件。', 'The asset changed or the selection expired. Choose the file again.');
    case 'ASSET_NAME_UNSUPPORTED': return t('附件名称不符合上传要求。请用字母、数字、空格、点、下划线或连字符。', 'The asset name is unsupported. Use letters, numbers, spaces, dots, underscores, or hyphens.');
    case 'RATE_LIMITED': return t('GitHub 请求已达到限制。请稍后重新读取。', 'GitHub rate-limited the request. Refresh later.');
    case 'NETWORK': return t('暂时无法连接 GitHub。', 'GitHub could not be reached.');
    default: return t('GitHub 操作未完成。请读取当前状态。', 'The GitHub operation did not complete. Reload the current state.');
  }
}

export function useGitHubRead<T>(load: (() => Promise<T>) | undefined, key: string) {
  const enabled = Boolean(load);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; revision: number; value?: T; error?: unknown }>();
  useEffect(() => {
    if (!load) return;
    let live = true;
    setResult(undefined);
    void load().then(value => { if (live) setResult({ key, revision, value }); }, error => {
      if (live) setResult({ key, revision, error });
    });
    return () => { live = false; };
  }, [key, revision, enabled]);
  const current = load && result?.key === key && result.revision === revision ? result : undefined;
  return { value: current?.value, error: current?.error, loading: Boolean(load && !current), reload: () => setRevision(count => count + 1) };
}

export function GitHubLink({ url, children }: { url?: string; children: ReactNode }) {
  try {
    const link = new URL(url ?? '');
    if (link.origin === 'https://github.com' && !link.username && !link.password) {
      return <a href={link.href} target="_blank" rel="noopener noreferrer">{children} <ExternalLink size={11} aria-hidden="true"/></a>;
    }
  } catch { /* A missing or invalid URL renders a plain label. */ }
  return <>{children}</>;
}

export function GitHubFacts({ values }: { values: [string, ReactNode][] }) {
  return <dl className="github-facts">{values.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
