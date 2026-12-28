import { BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { githubBrowserToken, githubCliToken } from './github-cli-login';
import { dirname, join } from 'node:path';
import type { GitHubBridge, GitHubConnection, GitHubPreview, GitHubScope } from '../src/github-contract';
import { agentError, createGitHubWorkspace, errorCode } from './github-workspace';
import { fail } from './github-rest';
import type { resolveTheme } from '../src/theme';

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

type OAuthPrompt = { step: 'consent' | 'device'; tokens: ReturnType<typeof resolveTheme>['tokens'] };
const oauthStyle = `
body { background: var(--bg); color: var(--ink); font-size: 14px; }
form { height: auto; min-height: calc(100vh - 48px); gap: 12px; }
h1 { font-size: 18px; line-height: 26px; }
p { line-height: 1.6; color: var(--muted); }
#label { overflow-wrap: anywhere; font: 14px/1.5 Consolas, monospace; }
.device { display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 16px; background: var(--surface); border: 1px solid var(--border); border-radius: 6px; }
.device #label { font: 700 36px/1.2 Consolas, monospace; white-space: nowrap; user-select: all; }
button { min-height: 34px; padding: 6px 14px; border-radius: 5px; cursor: pointer; color: var(--ink);
  border: 1px solid var(--border); background: var(--bg); font-size: 13px; }
button:hover { background: var(--surface); }
button:focus-visible { outline-color: var(--primary); }
#copy { min-width: 104px; color: var(--primary); }
#confirm { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
#confirm:hover { filter: brightness(1.08); }
footer { padding-top: 6px; gap: 8px; }
`;

export function nativeModal(parent: BrowserWindow, title: string, tokenPrompt: boolean,
  content: { label: string; detail: string; confirm: string; cancel: string; lang: string; oauth?: OAuthPrompt },
  partition = 'dfsc-github-modal', signal?: AbortSignal) {
  const { oauth } = content;
  const device = oauth?.step === 'device';
  const modal = new BrowserWindow({
    parent, modal: true, show: false, title, autoHideMenuBar: true,
    ...(oauth ? { width: 494, height: device ? 272 : 228, useContentSize: true, resizable: false }
      : { width: 690, height: tokenPrompt ? 320 : 600, minWidth: 540, minHeight: tokenPrompt ? 290 : 400 }),
    backgroundColor: oauth?.tokens['--bg'] ?? '#f4f5f7',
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
    <style>${nativeDialogStyle}${oauth ? oauthStyle : ''}</style></head><body><form autocomplete="off">
    <h1 id="title"></h1>
    ${oauth ? (device ? '<div class="device"><code id="label"></code><button id="copy" type="button"></button></div>'
      : '<div id="label"></div>') + '<p id="detail"></p>'
      : tokenPrompt ? '<label id="label" for="credential"></label><input id="credential" type="password" maxlength="500" required autocomplete="off" aria-describedby="detail"><p id="detail"></p>'
                  : '<label id="label"></label><pre id="detail" tabindex="0" aria-labelledby="title"></pre>'}
    <footer><button type="button" id="cancel"></button><button id="confirm" type="submit"></button></footer></form></body></html>`;
  const closed = new Promise<undefined>(resolve => modal.once('closed', () => resolve(undefined)));
  const dismiss = () => { if (!modal.isDestroyed()) modal.destroy(); };
  signal?.addEventListener('abort', dismiss, { once: true });
  const answer = (async () => {
    await modal.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(form)}`);
    if (modal.isDestroyed()) return undefined;
    // Parameters are nonsecret display text. The dedicated window has no preload, network,
    // app storage or generalized IPC. Only its own form may complete this one-shot prompt.
    const result = modal.webContents.executeJavaScript(`(() => {
      const { title, label, detail, confirm, cancel, lang, oauth } = ${JSON.stringify({ ...content, title })};
      document.documentElement.lang = lang;
      if (oauth) for (const [key, value] of Object.entries(oauth.tokens))
        document.documentElement.style.setProperty(key, value);
      for (const [key, value] of Object.entries({ title, label, detail, confirm, cancel }))
        document.getElementById(key).textContent = value;
      const credential = document.getElementById('credential');
      const cancelButton = document.getElementById('cancel');
      const copy = document.getElementById('copy');
      if (copy) {
        const zh = lang === 'zh-CN';
        const caption = zh ? '复制授权码' : 'Copy code';
        copy.textContent = caption;
        copy.setAttribute('aria-live', 'polite');
        let reset;
        copy.addEventListener('click', event => {
          if (!event.isTrusted) return;
          const selection = window.getSelection();
          selection.selectAllChildren(document.getElementById('label'));
          // Opaque data: origin, no clipboard permission or preload bridge.
          let copied = false;
          try { copied = document.execCommand('copy'); } catch {}
          if (copied) selection.removeAllRanges();
          copy.textContent = copied ? (zh ? '已复制' : 'Copied') : (zh ? '请手动复制' : 'Copy manually');
          clearTimeout(reset);
          reset = setTimeout(() => { copy.textContent = caption; }, 2000);
        });
      }
      (credential || copy || cancelButton).focus();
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
    signal?.removeEventListener('abort', dismiss);
    dismiss();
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
  colors(): ReturnType<typeof resolveTheme>;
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
  function modal(title: string, tokenPrompt: boolean, label: string, detail: string, confirm: string, step?: OAuthPrompt['step'], signal?: AbortSignal) {
    if (modalBusy) return fail('BUSY');
    modalBusy = true;
    return nativeModal(window, title, tokenPrompt, {
      label, detail, confirm, cancel: text('Cancel', '取消'), lang: zh() ? 'zh-CN' : 'en',
      oauth: step && { step, tokens: options.colors().tokens },
    }, undefined, signal).finally(() => { modalBusy = false; });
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
        source.mode === 'read' ? text('read:user. Public repositories only. Workspace writes blocked.', 'read:user，仅公开仓库，工作区禁止写入。')
        : source.mode === 'development' ? text('repo + workflow: private repository read/write and workflow changes.', 'repo + workflow：含私有仓库读写及工作流修改。')
        : text('repo: includes private repository read/write.', 'repo：含私有仓库读写。'), text('Continue', '继续'), 'consent')) return;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      window.once('closed', cancel);
      try {
        return await githubBrowserToken({ clientId: source.clientId, mode: source.mode, signal: controller.signal,
          async onDeviceCode({ userCode, verificationUri }) {
            await shell.openExternal(verificationUri);
            if (!await modal(text('GitHub device code', 'GitHub 设备授权码'), false, userCode,
              text('Enter this code at github.com/login/device. Return here after you authorize the app.',
                '在 github.com/login/device 输入上方授权码，授权后回到这里。'), text('I’ve authorized', '已完成授权'), 'device')) cancel();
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
    async confirm(preview, signal) {
      const [en, cn] = actions[preview.kind];
      const checks = preview.requiredChecks;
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
          'GitHub also reruns the selected job’s dependent jobs.', 'GitHub 会同时重跑依赖此作业的作业。')] : [])].join('\n\n'), text(en, cn), undefined, signal);
      return didConfirm === true;
    },
    async confirmAgentRead(account, repository, kind, signal) {
      return await modal(text('Share GitHub data with the model', '向模型发送 GitHub 数据'), false,
        `@${account} · ${repository}`, `${kind}\n${text('May include private text and metadata.', '可能包含私有正文与元数据。')}`,
        text('Share once', '仅本次发送'), undefined, signal) === true;
    },
    async confirmPublish({ account, repository, branch, sha, root, add, privateRepo }, signal) {
      const action = add ? text('Add origin', '添加 origin') : text('Push branch', '推送分支');
      return await modal(action, false, `@${account} · ${repository} · ${privateRepo ? text('Private', '私有') : text('Public', '公开')}`,
        `${root}\n${branch}\n${sha}\n\n` + (add ? text('Adds an HTTPS remote for all linked worktrees. No push.', '向所有关联工作树添加 HTTPS 远端，不推送。')
          : text('Push this commit and history over HTTPS to the same branch. No force or local hooks.', '通过 HTTPS 推送此提交和历史到同名分支。不强推，不运行本地钩子。')), action, undefined, signal) === true;
    },
    async confirmRepository({ account, repository, visibility }, signal) {
      const action = text('Create GitHub repository', '创建 GitHub 仓库');
      return await modal(action, false, `@${account} · ${repository}`,
        `${text('Visibility', '可见性')}: ${visibility === 'private' ? text('Private', '私有') : text('Public', '公开')}\n\n`
        + text('Creates an empty remote repository. Does not change local remotes or push files.',
          '仅创建空的远端仓库，不修改本地远端配置，也不推送文件。'), action, undefined, signal) === true;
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
        case 'githubAccess': return await service.githubAccess(value);
        case 'githubPublish': return await service.githubPublish(value, checkOwner);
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
  return Object.assign(service.gitIdentity, {
    async agent(scope: GitHubScope, data: Record<string, unknown>, current: () => boolean, fullAccess: () => boolean, signal?: AbortSignal) {
      const generation = options.generation();
      const check = () => {
        if (!current() || window.isDestroyed() || !options.available() || generation === undefined || options.generation() !== generation) return fail('STALE');
      };
      try {
        check();
        const result = await service.agent(scope, data, check, fullAccess, signal);
        if (['create', 'push', 'add-origin', 'write'].includes(String(data.operation))) return result;
        check();
        return result;
      } catch (error) { return agentError(error); }
    },
  });
}
