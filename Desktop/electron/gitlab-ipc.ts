import { BrowserWindow, ipcMain, safeStorage } from 'electron';
import { dirname, join } from 'node:path';
import type { GitHubScope } from '../src/github-contract';
import type { GitLabBridge, GitLabPreview } from '../src/gitlab-contract';
import { nativeModal } from './github-ipc';
import { fail } from './gitlab-rest';
import { createGitLabWorkspace, gitlabCode } from './gitlab-workspace';

const actions: Record<GitLabPreview['kind'], [string, string]> = {
  'merge-request-create': ['Create merge request', '创建合并请求'],
  'merge-request-comment': ['Post comment', '发布评论'],
  'merge-request-merge': ['Merge merge request', '合并请求'],
};
export function registerGitLabIpc(options: {
  window: BrowserWindow;
  root: string;
  language(): string;
  generation(): number | undefined;
  available(): boolean;
  resolveScope(scope: GitHubScope): Promise<{ project: string; worktree: string; sessionId?: string }>;
}) {
  const { window } = options;
  let modalBusy = false;
  const strings = (en: string, zh: string) => options.language() === 'zh' ? zh : en;
  function modal(title: string, wantsToken: boolean, label: string, detail: string, confirm: string) {
    if (modalBusy) return fail('BUSY');
    modalBusy = true;
    return nativeModal(window, title, wantsToken, {
      label, detail, confirm, cancel: strings('Cancel', '取消'), lang: strings('en', 'zh-CN'),
    }, 'dfsc-gitlab-modal').finally(() => { modalBusy = false; });
  }
  const service = createGitLabWorkspace({
    directory: join(dirname(options.root), 'gitlab-credentials'),
    resolveScope: options.resolveScope,
    storage: {
      isEncryptionAvailable: () => safeStorage.isEncryptionAvailable()
        && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
      encryptString: value => safeStorage.encryptString(value),
      decryptString: data => safeStorage.decryptString(data),
    },
    async enterCredential(origin, reconnect) {
      const selfHosted = origin !== 'https://gitlab.com';
      if (selfHosted && await modal(strings('Trust a GitLab instance', '信任自托管 GitLab'), false, origin, strings(
        'Connect only to a GitLab instance you trust. The personal access token will be sent to this exact HTTPS origin.',
        '仅连接你信任的 GitLab 实例。个人访问令牌只会发送至此 HTTPS 地址。',
      ), strings('Trust this instance', '信任此实例')) !== true) return;
      const answer = await modal(reconnect ? strings('Reconnect GitLab', '重新连接 GitLab') : strings('Connect GitLab', '连接 GitLab'),
        true, strings('GitLab personal access token', 'GitLab 个人访问令牌'),
        `${origin}  ·  ${strings('Use read_api for reading or api for write operations. The exact token is stored encrypted on this device.',
          '仅查看请使用 read_api 权限；执行写操作请使用 api 权限。令牌将加密保存在本机。')}`,
        strings('Connect', '连接'));
      return typeof answer === 'string' ? answer : undefined;
    },
    async confirmDisconnect(account) {
      return await modal(strings('Disconnect GitLab', '断开 GitLab'), false,
        `@${account.login} · ${account.origin}${account.label ? ` · ${account.label}` : ''}`,
        strings('Remove this account connection and its stored token from this device. You can revoke the token in GitLab.',
          '移除此设备上的账户连接和令牌。你可以在 GitLab 中撤销令牌。'), strings('Disconnect', '断开')) === true;
    },
    async confirm(preview) {
      const action = strings(...actions[preview.kind]);
      return await modal(action, false, `@${preview.account}${preview.connectionLabel ? ` · ${preview.connectionLabel}` : ''}`,
        [`${preview.origin}/${preview.repository}`, preview.target, ...preview.lines].join('\n\n'), action) === true;
    },
  });
  ipcMain.handle('desktop-gitlab', async (event, method: keyof GitLabBridge, value: unknown) => {
    try {
      const sender = event.sender;
      const generation = window.isDestroyed() ? undefined : options.generation();
      const owner = `${sender.id}:${generation}`;
      const guard = () => {
        if (window.isDestroyed() || sender.isDestroyed() || sender !== window.webContents
          || event.senderFrame !== window.webContents.mainFrame || generation === undefined
          || options.generation() !== generation || !options.available()) return fail('STALE');
      };
      guard();
      switch (method) {
        case 'gitlabStatus': return await service.gitlabStatus(value, guard);
        case 'gitlabSetEnabled': return await service.gitlabSetEnabled(value, guard);
        case 'gitlabConnect': return await service.gitlabConnect(value, guard);
        case 'gitlabDisconnect': return await service.gitlabDisconnect(value, guard);
        case 'gitlabSelect': return await service.gitlabSelect(value, guard);
        case 'gitlabRead': return await service.gitlabRead(value as Parameters<GitLabBridge['gitlabRead']>[0], guard);
        case 'gitlabPrepare': return await service.gitlabPrepare(value, owner, guard);
        case 'gitlabConfirm': return await service.gitlabConfirm(value, owner, guard);
        default: return fail('BAD_INPUT');
      }
    } catch (error) { return fail(gitlabCode(error)); }
  });
}
