import { BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { githubBrowserToken, githubCliToken } from './github-cli-login';
import { dirname, join } from 'node:path';
import type { GitHubBridge, GitHubConnection, GitHubPreview, GitHubScope } from '../src/github-contract';
import { createGitHubWorkspace, errorCode } from './github-workspace';
import { fail } from './github-rest';

const channel = 'desktop-github';
const nativeDialogStyle = `
:root { color-scheme: light dark; font: 15px system-ui, sans-serif; }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; background: Canvas; color: CanvasText; }
form { display: flex; flex-direction: column; gap: 14px; height: calc(100vh - 48px); }
h1, p { margin: 0; }
h1 { font-size: 21px; }
input, pre, button { font: inherit; }
input { width: 100%; padding: 8px 10px; }
pre { line-height: 1.5; border: 1px solid GrayText; border-radius: 5px; padding: 12px; overflow: auto; flex: 1 1 auto; margin: 0; min-height: 36px; white-space: pre-wrap; overflow-wrap: anywhere; }
footer { margin-top: auto; display: flex; justify-content: flex-end; gap: 12px; }
button { padding: 7px 16px; }
:focus-visible { outline: 2px solid Highlight; outline-offset: 3px; }
`;

export function nativeModal(parent: BrowserWindow, title: string, tokenPrompt: boolean,
  content: { label: string; detail: string; confirm: string; cancel: string; lang: string },
  partition = 'dfsc-github-modal') {
  const modal = new BrowserWindow({
    parent, modal: true, show: false, title, width: 690, height: tokenPrompt ? 320 : 600,
    minWidth: 540, minHeight: tokenPrompt ? 290 : 400, autoHideMenuBar: true,
    backgroundColor: '#f4f5f7',
    webPreferences: {
      partition, nodeIntegration: false, contextIsolation: true, sandbox: true,
      devTools: false, spellcheck: false, navigateOnDragDrop: false,
    },
  });
  modal.removeMenu();
  modal.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  modal.webContents.on('will-navigate', event => event.preventDefault());
  const form = `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
    <style>${nativeDialogStyle}</style></head><body><form autocomplete="off">
    <h1 id="title"></h1><label id="label"${tokenPrompt ? ' for="credential"' : ''}></label>
    ${tokenPrompt ? '<input id="credential" type="password" maxlength="500" required autocomplete="off" aria-describedby="detail"><p id="detail"></p>'
                  : '<pre id="detail" tabindex="0" aria-labelledby="title"></pre>'}
    <footer><button type="button" id="cancel"></button><button id="confirm" type="submit"></button></footer></form></body></html>`;
  const closed = new Promise<undefined>(resolve => modal.once('closed', () => resolve(undefined)));
  const answer = (async () => {
    await modal.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(form)}`);
    if (modal.isDestroyed()) return undefined;
    // Parameters are nonsecret display text. The dedicated window has no preload, network,
    // app storage or generalized IPC. Only its own form may complete this one-shot prompt.
    const result = modal.webContents.executeJavaScript(`(() => {
      const { title, label, detail, confirm, cancel, lang } = ${JSON.stringify({ ...content, title })};
      document.documentElement.lang = lang;
      for (const [key, value] of Object.entries({ title, label, detail, confirm, cancel }))
        document.getElementById(key).textContent = value;
      const credential = document.getElementById('credential');
      const cancelButton = document.getElementById('cancel');
      (credential || cancelButton).focus();
      return new Promise(resolve => {
        function finish(value) {
          if (credential) credential.value = '';
          resolve(value);
        }
        document.querySelector('form').addEventListener('submit', event => {
          event.preventDefault();
          if (event.isTrusted) finish(credential ? credential.value.trim() : true);
        }, { once: true });
        cancelButton.addEventListener('click', event => {
          if (event.isTrusted) finish(undefined);
        }, { once: true });
        document.addEventListener('keydown', event => {
          if (event.isTrusted && event.key === 'Escape') finish(undefined);
        });
      });
    })()`, false) as Promise<string | true | undefined>;
    modal.show();
    return result;
  })();
  return Promise.race([answer, closed]).catch(() => fail('UNAVAILABLE')).finally(() => {
    if (!modal.isDestroyed()) modal.destroy();
  });
}

const actions: Record<GitHubPreview['kind'], [string, string]> = {
  'issue-create': ['Create issue', '创建 Issue'],
  'issue-comment': ['Add issue comment', '发布 Issue 评论'],
  'pull-create': ['Create draft pull request', '创建 PR 草稿'],
  'pull-update': ['Update draft pull request', '更新 PR 草稿'],
  'pull-ready': ['Mark pull request ready for review', '将 PR 标记为可评审'],
  'pull-review': ['Submit pull request review', '提交 PR 评审'],
  'job-rerun': ['Re-run Actions job', '重跑 Actions 作业'],
  'pull-merge': ['Merge pull request', '合并 PR'],
  'release-create': ['Create release draft', '创建 Release 草稿'],
  'release-update': ['Update release draft', '更新 Release 草稿'],
  'release-asset': ['Upload release attachment', '上传 Release 附件'],
  'release-publish': ['Publish release', '发布 Release'],
};
export function registerGitHubIpc(options: {
  window: BrowserWindow;
  root: string;
  language(): string;
  generation(): number | undefined;
  available(): boolean;
  installation(): Promise<string | undefined>;
  resolveScope(scope: GitHubScope): Promise<{ project: string; worktree: string; sessionId?: string }>;
}) {
  const { window } = options;
  let modalBusy = false;
  const zh = () => options.language() === 'zh';
  const text = (en: string, chinese: string) => zh() ? chinese : en;
  function modal(title: string, tokenPrompt: boolean, label: string, detail: string, confirm: string) {
    if (modalBusy) return fail('BUSY');
    modalBusy = true;
    return nativeModal(window, title, tokenPrompt, {
      label, detail, confirm, cancel: text('Cancel', '取消'), lang: zh() ? 'zh-CN' : 'en',
    }).finally(() => { modalBusy = false; });
  }
  const service = createGitHubWorkspace({
    root: options.root,
    credentialsDirectory: join(dirname(options.root), 'github-credentials'),
    legacyInstallation: options.installation,
    resolveScope: options.resolveScope,
    storage: {
      isEncryptionAvailable: () => safeStorage.isEncryptionAvailable()
        && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
      encryptString: value => safeStorage.encryptString(value),
      decryptString: value => safeStorage.decryptString(value),
    },
    async enterCredential(reconnect) {
      const answer = await modal(reconnect ? text('Reconnect GitHub', '重新连接 GitHub') : text('Connect GitHub', '连接 GitHub'), true,
        text('Fine-grained GitHub personal access token', 'GitHub 细粒度个人访问令牌'),
        text('Use a token created for this connection and limit it to the repositories and permissions you need.',
          '请使用为此连接创建的令牌，并仅授予所需的仓库和权限。'),
        reconnect ? text('Reconnect', '重新连接') : text('Connect', '连接'));
      return typeof answer === 'string' ? answer : undefined;
    },
    async authorize(source) {
      if (source.method === 'gh') {
        if (!/^[a-zA-Z0-9-]+$/.test(source.login)) return fail('BAD_INPUT');
        if (!await modal(text('Import GitHub CLI account', '导入 GitHub CLI 账户'), false, `@${source.login}`,
          text('Copy this login’s token to encrypted storage on this device. Its existing permissions apply.',
            '将此账户的令牌复制到本机加密存储，沿用其已有权限。'), text('Import', '导入'))) return;
        return githubCliToken(source.login).catch(() => fail('CLI_LOGIN_FAILED'));
      }
      if (!await modal(text('GitHub authorization', 'GitHub 授权'), false, `OAuth App: ${source.clientId}`,
        text('Only authorize your trusted app. The repo scope includes private repository read and write access.',
          '仅授权你信任的应用。repo 权限包含私有仓库的读取和写入。'), text('Continue', '继续'))) return;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      window.once('closed', cancel);
      try {
        return await githubBrowserToken({ clientId: source.clientId, signal: controller.signal,
          async onDeviceCode({ userCode, verificationUri }) {
            await shell.openExternal(verificationUri);
            if (!await modal(text('GitHub device code', 'GitHub 设备码'), false, userCode,
              text('Enter this code on github.com/login/device and authorize before continuing.',
                '在 github.com/login/device 输入此设备码，完成授权后再继续。'), text('Authorized', '已完成授权'))) cancel();
          },
        });
      } catch { if (!controller.signal.aborted) return fail('BROWSER_LOGIN_FAILED'); }
      finally { window.off('closed', cancel); }
    },
    async chooseAsset() {
      const result = await dialog.showOpenDialog(window, {
        title: text('Choose a GitHub release attachment', '选择 GitHub Release 附件'), properties: ['openFile'],
      });
      return result.canceled ? undefined : result.filePaths[0];
    },
    async confirm(preview) {
      const [en, cn] = actions[preview.kind];
      const checks = preview.requiredChecks;
      if (preview.kind === 'pull-merge' && (checks?.headSha === undefined
        || (checks.state !== 'none' && checks.state !== 'passing'))) return fail('REQUIRED_CHECKS_UNVERIFIED');
      const checkLines = checks ? [
        checks.state === 'none' ? text('GitHub reports no configured required CI checks.', 'GitHub 显示未配置必需的 CI 检查。')
          : text('All verified required CI checks passed.', '所有已核实的必需 CI 检查均已通过。'),
        ...(checks.evaluatedSha && checks.evaluatedSha !== checks.headSha
          ? [text(`Test merge commit ${checks.evaluatedSha}`, `测试合并提交 ${checks.evaluatedSha}`)] : []),
        ...checks.checks.map(check => `${check.name}${check.integrationId ? ` · App #${check.integrationId}` : ''} · ${text('Passed', '已通过')}`),
      ] : [];
      const didConfirm = await modal(text(en, cn), false,
        `@${preview.account}${preview.connectionLabel ? ` · ${preview.connectionLabel}` : ''} · ${preview.repository} · ${preview.target}`,
        [...(preview.releaseChannel === 'prerelease' ? [text('Prerelease', '预发布版')]
          : preview.releaseChannel === 'stable' ? [text('Stable release', '稳定版')] : []),
        ...preview.lines, ...checkLines, ...(preview.kind === 'job-rerun' ? [text(
          'GitHub also reruns the selected job’s dependent jobs.', 'GitHub 会同时重跑依赖此作业的作业。')] : [])].join('\n\n'), text(en, cn));
      return didConfirm === true;
    },
    async confirmRepository({ account, repository, visibility }) {
      const action = text('Create GitHub repository', '创建 GitHub 仓库');
      return await modal(action, false, `@${account} · ${repository}`,
        `${text('Visibility', '可见性')}: ${visibility === 'private' ? text('Private', '私有') : text('Public', '公开')}\n\n`
        + text('Creates an empty remote repository. Does not change local remotes or push files.',
          '仅创建空的远端仓库，不修改本地远端配置，也不推送文件。'), action) === true;
    },
    async confirmDisconnect(account: GitHubConnection) {
      const confirmation = await modal(text('Disconnect GitHub', '断开 GitHub'), false,
        `@${account.login}${account.label ? ` · ${account.label}` : ''}`,
        text('Remove this connection and its credential from this device. You can revoke the token on GitHub.',
          '移除此设备中的连接和令牌。你可以在 GitHub 撤销令牌。'), text('Disconnect', '断开'));
      return confirmation === true;
    },
  });
  ipcMain.handle(channel, async (event, method: keyof GitHubBridge, value: unknown) => {
    try {
      const sender = event.sender;
      const generation = window.isDestroyed() ? undefined : options.generation();
      const owner = `${sender.id}:${generation}`;
      const checkOwner = () => {
        if (window.isDestroyed() || sender.isDestroyed() || sender !== window.webContents
          || event.senderFrame !== window.webContents.mainFrame || generation === undefined
          || options.generation() !== generation || !options.available()) return fail('STALE');
      };
      checkOwner();
      switch (method) {
        case 'githubStatus': return await service.githubStatus(value);
        case 'githubSetEnabled': return await service.githubSetEnabled(value);
        case 'githubConnect': return await service.githubConnect(value, checkOwner);
        case 'githubAuthor': return await service.githubAuthor(value);
        case 'githubDisconnect': return await service.githubDisconnect(value, checkOwner);
        case 'githubSelect': return await service.githubSelect(value);
        case 'githubRead': return await service.githubRead(value as Parameters<GitHubBridge['githubRead']>[0]);
        case 'githubChooseAsset': return await service.githubChooseAsset(value, owner, checkOwner);
        case 'githubPrepare': return await service.githubPrepare(value, owner);
        case 'githubCreateRepository': return await service.githubCreateRepository(value, checkOwner);
        case 'githubConfirm': return await service.githubConfirm(value, owner, checkOwner);
        case 'githubReceipts': return await service.githubReceipts(value);
        case 'githubVerify': return await service.githubVerify(value, checkOwner);
        default: return fail('BAD_INPUT');
      }
    } catch (error) { return fail(errorCode(error)); }
  });
  return service.gitIdentity;
}
