import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSshDevices } from './ssh-devices';
import { useSshSidebar } from './ssh-sidebar';
import { quotePrompt, type ChatQuote } from './chat-quotes';
import { sshPromptCommand, unsavedTranscript } from './ssh-workspace';
import type { SshDraftAttachment, SshReference, SshSetting } from './ssh-workspace';
import type { SshActionReceipt, SshApproval, SshConnection, SshHost, SshSessionState, SshWorkspaceBridge } from './ssh-workspace';
import { encodeSshActionJournal, restoreSshActionJournal, sshActionKey, sshActionProgress, sshErrorCode, sshJournalKey, sshJournalLimit,
  sshRejectedBeforeDispatch, sshTurnBusy, type SshActionIntent, type SshPendingAction } from './ssh-action-journal';
export { sshTurnBusy } from './ssh-action-journal';

type Language = 'zh' | 'en';
export type SshRoute = { hostId: string; projectId?: string; sessionId?: string };
type Route = SshRoute;
type TurnAction = { kind: 'submit'; message: string; queue?: boolean } | { kind: 'plan'; enabled: boolean } |
  { kind: 'configure'; setting: SshSetting; draft?: string } |
  { kind: 'model'; provider: string; modelId: string; level?: string } |
  { kind: 'stop' } | { kind: 'approve'; approval: SshApproval; answer: { confirmed?: boolean; cancelled?: boolean; value?: string } };
type CachedState = { scope: string; connectionId: string; value: SshSessionState };
type Readback = { actionId: string; turnId?: string; acknowledge: boolean };

const storageKey = 'dfsc.ssh.navigation.v1';
const routeKey = (route: Route) => JSON.stringify([route.hostId, route.projectId, route.sessionId]);
const projectScope = (connection: SshConnection, projectId: string) => ({ epoch: connection.epoch, projectId });
const sessionScope = (connection: SshConnection, projectId: string, sessionId: string) => ({ ...projectScope(connection, projectId), sessionId });

function loadRoute(): Route {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Partial<Route> | null;
    if (typeof saved?.hostId === 'string') {
      const projectId = typeof saved.projectId === 'string' ? saved.projectId : undefined;
      return { hostId: saved.hostId, projectId, sessionId: projectId && typeof saved.sessionId === 'string' ? saved.sessionId : undefined };
    }
  } catch { /* Navigation is disposable. */ }
  return { hostId: '' };
}
function loadActions() {
  try { return restoreSshActionJournal(localStorage.getItem(sshJournalKey)); }
  catch { return restoreSshActionJournal(null); }
}

const errors: Record<string, readonly [string, string]> = {
  SSH_CONNECTION_LIMIT: ['最多可同时连接 8 台设备。', 'Up to eight devices can be connected at once.'],
  SSH_CONNECT_BUSY: ['此设备正在连接或使用中。', 'This device is connecting or in use.'],
  SSH_DEPLOY_FAILED: ['宿主安装或更新失败。请检查项目路径、磁盘空间，以及是否还有任务或终端。', 'Check the remote project path, disk space, active tasks and terminals.'],
  SSH_DEPLOY_INVALID: ['安装包或目标已变化，请重新检查。', 'Bundle or target changed. Check again.'],
  SSH_DEPLOY_UNSUPPORTED: ['只支持 Linux x64 和 macOS ARM64 普通用户。', 'Requires an ordinary Linux x64 or macOS ARM64 user.'],
  'host-busy': ['宿主仍有任务、请求或终端，未停止。', 'The host has active tasks, requests or terminals and was not stopped.'],
  'models-required': ['请在「SSH 连接」的「模型服务」中登录阶跃星辰或配置 API。', 'Open Model services in SSH connections to sign in to StepFun or configure an API.'],
  'host-failed': ['远端操作未完成，请检查项目范围和访问权限。', 'The remote operation failed. Check the project scope and access permissions.'],
  SSH_CONFIG_UNAVAILABLE: ['无法读取本机 SSH 配置。请检查文件或手动填写。', 'Cannot read the local SSH config. Check the file or enter the details manually.'],
  SSH_INVALID_HOST: ['请检查主机地址、用户名、端口和私钥绝对路径。', 'Check the host address, username, port and absolute identity file path.'],
  SSH_HOST_PROBE_BUSY: ['正在检查主机，请稍后再试。', 'A host check is in progress. Try again shortly.'],
  SSH_HOST_ALREADY_SAVED: ['该地址、端口和用户名已保存，请编辑已有主机。', 'This address, port and username are already saved. Edit the existing host.'],
  SSH_HOST_STORE_UNAVAILABLE: ['无法读写本机的 SSH 主机记录。', 'Cannot access the local SSH host records.'],
  SSH_HOST_CHECK_FAILED: ['无法检查远端环境。请确认该账号可以通过 SSH 执行 shell 命令。', 'Could not check the remote environment. Verify that this account can run shell commands over SSH.'],
  SSH_HOST_CHECK_OUTPUT: ['远端检查返回了意外内容。请检查非交互式 Shell 是否输出了欢迎语等额外文本。', 'Unexpected host check output. Check for welcome messages or other extra output from the non-interactive shell.'],
  SSH_AUTH_FAILED: ['SSH 身份验证失败。请检查用户名、私钥或 SSH Agent，以及远端公钥授权。', 'SSH authentication failed. Check the username, identity file or SSH agent and the authorized public key on the host.'],
  SSH_HOST_KEY_REJECTED: ['主机密钥与记录不一致。请通过独立途径核对后再编辑主机。', 'The host key does not match the saved fingerprint. Verify the key independently before editing this host.'],
  SSH_HOST_KEY_UNAVAILABLE: ['未能读取 Ed25519 主机密钥。请检查地址、端口、网络和远端 SSH 服务。', 'No Ed25519 host key was returned. Check the address, port, network and SSH service.'],
  SSH_KEYSCAN_TIMEOUT: ['读取主机密钥超时。请确认主机已联网且 SSH 服务已启动，再重新检查。', 'Timed out reading the host key. Check that the host is online and SSH is running, then try again.'],
  SSH_KEYSCAN_INCOMPATIBLE: ['本机的密钥检查工具与远端 SSH 服务不兼容。请更新 OpenSSH 后重试。', 'The local key scanner is incompatible with the SSH server. Update OpenSSH and try again.'],
  SSH_HOST_PROBE_EXPIRED: ['主机密钥检查已过期，请重新检查。', 'The host key check expired. Inspect it again.'],
  SSH_FINGERPRINT_MISMATCH: ['输入的主机指纹不匹配。', 'The trusted fingerprint does not match.'],
  SSH_HOST_NOT_INSTALLED: ['主机上未安装 DFSC SSH 服务。', 'The DFSC SSH service is not installed on the host.'],
  SSH_HOST_NOT_RUNNING: ['主机的 DFSC SSH 服务未运行。', 'The DFSC SSH service is not running on the host.'],
  SSH_HOST_START_FAILED: ['远端宿主在连接完成前退出。请检查宿主安装和运行状态。', 'The remote service exited before connecting. Check its installation and status.'],
  SSH_INCOMPATIBLE_HOST: ['两端的 SSH 协议版本不兼容。', 'The SSH workspace protocol versions do not match.'],
  SSH_PREVIEW_UPGRADE: ['请更新远端宿主后再预览文件。', 'Update the remote host to preview files.'],
  SSH_OPENSSH_MISSING: ['本机找不到 OpenSSH。', 'OpenSSH was not found on this computer.'],
  SSH_UNREACHABLE: ['无法连接到 SSH 主机。请检查地址、端口、网络和远端 SSH 服务。', 'The SSH host is unreachable. Check the address, port, network and SSH service.'],
  SSH_DISCONNECTED: ['SSH 连接已断开。', 'The SSH connection was closed.'],
  SSH_REQUEST_TIMEOUT: ['等待主机回应超时。', 'Timed out waiting for the host.'],
  SSH_FORWARD_UNAVAILABLE: ['无法转发此端口。请确认远端服务已监听。', 'Could not forward this port. Check that the service is listening on the host.'],
  'unknown-session': ['该远端会话已不可用，请刷新会话列表。', 'This remote session is unavailable. Refresh the session list.'],
  'stale-turn': ['远端会话已进入其他轮次。', 'The remote session moved to a different turn.'],
  expired: ['此远端审批已过期。', 'This remote approval has expired.'],
  busy: ['会话状态已变化，请检查任务和队列后重试。', 'Session changed. Check the task and queue first.'],
  permission: ['远端权限或归档状态已变化，请重新确认。', 'Remote permissions or archive status changed. Check the session.'],
  unsupported: ['此宿主不支持该操作，请检查宿主版本。', 'This operation is unavailable on this host version.'],
};
export function errorText(error: unknown, language: Language, fallback?: string) {
  const message = sshErrorCode(error);
  return errors[message]?.[language === 'zh' ? 0 : 1] ?? fallback ?? message;
}

export function useSshWorkspace(bridge: SshWorkspaceBridge | undefined, active: boolean, language: Language) {
  const [route, setRoute] = useState(loadRoute);
  const routeRef = useRef(route);
  const [hosts, setHosts] = useState<SshHost[]>([]);
  const [hostsReady, setHostsReady] = useState(false);
  const { devices, connect: attach, disconnect: detach, refreshCatalog, dismissDeviceError } = useSshDevices(bridge);
  const sidebar = useSshSidebar(hostsReady ? hosts : undefined, devices);
  const device = devices.get(route.hostId);
  const connection = device?.connection;
  const connecting = Boolean(device?.connecting);
  const lost = device?.lost;
  const connectionRef = useRef<SshConnection | undefined>(undefined);
  const [issue, setIssue] = useState('');
  const [readIssue, setReadIssue] = useState('');
  const projects = useMemo(() => {
    const aliases = new Map(sidebar.projects.filter(row => row.hostId === route.hostId && row.alias).map(row => [row.id, row.alias]));
    return device?.catalog?.map(project => {
      const alias = aliases.get(project.id);
      return alias ? { ...project, name: alias } : project;
    }) ?? [];
  }, [device?.catalog, sidebar.projects, route.hostId]);
  const sessions = projects.find(item => item.id === route.projectId)?.sessions ?? [];
  const [opening, setOpening] = useState(false);
  const openingLock = useRef<{ connection: SshConnection; projectId: string; sessionId?: string } | undefined>(undefined);
  const historyRequest = useRef<{ route: Required<Route>; connection: SshConnection; readArchive: boolean } | undefined>(undefined);
  const [fresh, setFresh] = useState(false);
  const liveRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [snapshot, setSnapshot] = useState<CachedState>();
  const snapshotRef = useRef<CachedState | undefined>(undefined);
  const version = useRef(0);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [excerpts, setExcerpts] = useState<Record<string, ChatQuote[]>>({});
  const sentQuotes = useRef(new Map<string, ChatQuote[]>());
  const [attachments, setAttachments] = useState<Record<string, SshDraftAttachment[]>>({});
  const [uploading, setUploading] = useState<Set<string>>(new Set());
  const sentFiles = useRef(new Map<string, SshDraftAttachment[]>());
  const [pendingActions, setPendingActions] = useState(loadActions);
  const actionRef = useRef(pendingActions);
  const sentDrafts = useRef(new Map<string, string>());
  const [readbacks, setReadbacks] = useState<Readback[]>([]);
  const readbacksRef = useRef(readbacks);
  const labels = useRef(language);
  labels.current = language;
  const t = useCallback((zh: string, en: string) => labels.current === 'zh' ? zh : en, []);
  const report = useCallback((error: unknown) => setIssue(errorText(error, labels.current)), []);
  const scope = routeKey(route);
  const state = snapshot?.scope === scope ? snapshot.value : undefined;
  const pendingUser = pendingActions.get(sshActionKey(scope, 'submit'));
  const pendingStop = pendingActions.get(sshActionKey(scope, 'stop'));
  const pending = pendingStop ?? pendingUser;
  const recovery = readbacks.find(item => item.actionId === pending?.id && item.acknowledge);
  const interruptedSubmitTurn = pendingUser?.intent.kind === 'submit' && pendingUser.epoch === connection?.epoch && state?.status === 'interrupted' &&
    (pendingUser.resultTurnId ?? readbacks.find(item => item.actionId === pendingUser.id)?.turnId) === state.turnId;
  const stopAvailable = !pendingStop && (!pendingUser || pendingUser.intent.kind === 'submit') && (sshTurnBusy(state) || Boolean(interruptedSubmitTurn));
  const project = projects.find(item => item.id === route.projectId);
  const host = hosts.find(item => item.id === route.hostId);
  const reading = useRef(new Map<string, number>());
  const snapshots = useRef(new Map<string, CachedState>());

  const remember = useCallback((next: Route) => {
    version.current++;
    historyRequest.current = undefined;
    const cached = snapshots.current.get(routeKey(next));
    snapshotRef.current = cached; setSnapshot(cached);
    routeRef.current = next;
    liveRef.current = false;
    readbacksRef.current = []; setReadbacks([]);
    setRoute(next); setFresh(false); setReadIssue('');
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Navigation can remain in memory. */ }
  }, []);
  const accept = useCallback((next: CachedState) => {
    const previous = snapshotRef.current;
    if (previous?.scope === next.scope && previous.connectionId === next.connectionId &&
      previous.value.revision > next.value.revision) return previous.value;
    if (previous?.scope === next.scope && !next.value.mounted && !next.value.messages.length && previous.value.messages.length)
      next = { ...next, value: { ...next.value, messages: previous.value.messages } };
    snapshotRef.current = next; setSnapshot(next);
    const cache = snapshots.current;
    cache.delete(next.scope);
    cache.set(next.scope, next);
    if (cache.size > 8) cache.delete(cache.keys().next().value!);
    return next.value;
  }, []);
  const record = useCallback((key: string, next?: SshPendingAction, requireStorage = false) => {
    const updated = new Map(actionRef.current);
    if (next) updated.set(key, next); else updated.delete(key);
    try {
      if (updated.size > sshJournalLimit) throw new Error();
      if (updated.size) localStorage.setItem(sshJournalKey, encodeSshActionJournal(updated));
      else localStorage.removeItem(sshJournalKey);
    } catch {
      if (requireStorage) return false;
      // A stale journal entry is read-only on restart and will be reconciled again.
    }
    actionRef.current = updated;
    setPendingActions(updated);
    return true;
  }, []);
  const setDraft = useCallback((value: string) => setDrafts(items => ({ ...items, [scope]: value })), [scope]);
  const quotes = excerpts[scope] ?? [];
  const setQuotes = (value: ChatQuote[] | ((previous: ChatQuote[]) => ChatQuote[])) => setExcerpts(items => ({
    ...items, [scope]: typeof value === 'function' ? value(items[scope] ?? []) : value,
  }));
  const setFiles = (files: SshDraftAttachment[]) => setAttachments(items => ({ ...items, [scope]: files }));
  const finishDraft = useCallback((key: string, actionId: string, discard: boolean) => {
    const submitted = sentQuotes.current.get(actionId);
    sentQuotes.current.delete(actionId);
    if (discard && submitted) setExcerpts(items => items[key] === submitted ? { ...items, [key]: [] } : items);
    const files = sentFiles.current.get(actionId);
    sentFiles.current.delete(actionId);
    if (discard && files) setAttachments(items => items[key] === files ? { ...items, [key]: [] } : items);
    const sent = sentDrafts.current.get(actionId);
    sentDrafts.current.delete(actionId);
    if (discard && sent !== undefined) setDrafts(items => items[key]?.trim() === sent ? { ...items, [key]: '' } : items);
  }, []);
  const refreshHosts = useCallback(async () => {
    if (bridge) { setHosts(await bridge.hosts()); setHostsReady(true); }
  }, [bridge]);
  const isProjectCurrent = useCallback((connectionId: string, projectId: string) =>
    activeRef.current && connectionRef.current?.id === connectionId && routeRef.current.projectId === projectId, []);

  useLayoutEffect(() => {
    version.current++;
    connectionRef.current = connection;
    liveRef.current = false;
    readbacksRef.current = []; setReadbacks([]);
    setFresh(false); setReadIssue('');
  }, [connection]);
  useEffect(() => { void refreshHosts().catch(report); }, [refreshHosts, report]);
  useLayoutEffect(() => {
    if (active) return;
    liveRef.current = false;
    setFresh(false);
  }, [active]);

  const navigate = (next: Route) => {
    setIssue('');
    remember(next);
  };
  const selectSession = (target: Required<Route>, readArchive = false) => {
    const device = devices.get(target.hostId);
    const loading = openingLock.current;
    const sameRequest = loading && loading.connection === device?.connection &&
      loading.projectId === target.projectId && loading.sessionId === target.sessionId;
    if (sameRequest && routeKey(routeRef.current) === routeKey(target)) return;
    navigate(target);
    if (device?.connection && !device.stale && !sameRequest)
      historyRequest.current = { route: target, connection: device.connection, readArchive };
  };
  const connect = (hostId = route.hostId) => attach(hostId);
  const disconnect = (hostId = route.hostId, expectedId?: string) => {
    if (routeRef.current.hostId === hostId && (!expectedId || connectionRef.current?.id === expectedId)) liveRef.current = false;
    return detach(hostId, expectedId);
  };

  useEffect(() => {
    const { projectId, sessionId } = route;
    if (!bridge || !active || !connection || device?.stale || !project || !projectId || !sessionId) return;
    let live = true;
    const view = version.current;
    const current = () => live && view === version.current && connectionRef.current?.id === connection.id;
    const args = sessionScope(connection, projectId, sessionId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let first = true;
    const poll = async () => {
      let delay = 1000;
      try {
        const keys = [sshActionKey(scope, 'submit'), sshActionKey(scope, 'stop')];
        const actions = await Promise.all(keys.flatMap(key => {
          const action = actionRef.current.get(key);
          if (!action) return [];
          return [async (): Promise<{ key: string; action: SshPendingAction; receipt: SshActionReceipt | null }> => ({
            key, action, receipt: action.result !== 'sending' && action.epoch === connection.epoch
              ? await bridge.call(connection.id, 'operation.status', { epoch: connection.epoch, actionId: action.id }) : null,
          })];
        }).map(get => get()));
        if (!current()) return;
        const cached = snapshotRef.current;
        const saved = !first && cached?.scope === scope && cached.connectionId === connection.id ? cached.value : undefined;
        const result = await bridge.call(connection.id, 'session.state', { ...args, afterRevision: saved?.revision });
        if (!current()) return;
        const value = result ? accept({ scope, connectionId: connection.id, value: result }) : saved;
        if (!value) throw new Error(t('远端没有返回会话状态。', 'The host did not return session state.'));
        first = false;
        liveRef.current = true; setFresh(true); setReadIssue('');
        const checked: Readback[] = [];
        for (const { key, action, receipt } of actions) {
          if (actionRef.current.get(key) !== action || action.result === 'sending') continue;
          const progress = sshActionProgress(action, receipt, value, connection.epoch);
          if (progress === 'rejected') {
            finishDraft(scope, action.id, false); record(key);
            report(t('远端拒绝了上次操作；已同步会话。', 'The host rejected the last action. Session state is up to date.'));
          } else if (progress === 'settled') {
            finishDraft(scope, action.id, true); record(key);
            if (action.result === 'uncertain') setIssue('');
          } else {
            checked.push({ actionId: action.id, turnId: receipt?.turnId,
              acknowledge: action.epoch !== connection.epoch ||
                (action.result === 'uncertain' && receipt === null) || receipt?.status === 'unknown' });
          }
        }
        if (JSON.stringify(readbacksRef.current) !== JSON.stringify(checked)) { readbacksRef.current = checked; setReadbacks(checked); }
        if (sshTurnBusy(value) || actions.length) delay = 400;
      } catch (error) {
        if (!current()) return;
        liveRef.current = false;
        setFresh(false); setReadIssue(errorText(error, labels.current)); first = true;
        delay = 1500;
      }
      if (current()) timer = setTimeout(poll, delay);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [active, bridge, connection, device?.stale, project?.id, route, scope, accept, finishDraft, record, report, t]);

  const open = async (sessionId?: string, target?: Route) => {
    if (target) navigate(target);
    const current = devices.get(routeRef.current.hostId)?.connection;
    const { hostId, projectId } = routeRef.current;
    if (!bridge || !current || !projectId || openingLock.current) return;
    const view = version.current;
    const actionId = crypto.randomUUID();
    openingLock.current = { connection: current, projectId, sessionId }; setOpening(true); setIssue('');
    try {
      const value = await bridge.call(current.id, 'session.open', { ...projectScope(current, projectId), actionId, sessionId });
      void refreshCatalog(current);
      if (routeRef.current.hostId !== hostId || routeRef.current.projectId !== projectId
        || connectionRef.current?.id !== current.id || (!target && view !== version.current)
        || (target && routeRef.current !== target)) return;
      const next = { hostId, projectId, sessionId: value.session.id };
      const key = routeKey(next);
      remember(next);
      accept({ scope: key, connectionId: current.id, value });
    } catch (error) {
      if (view === version.current) {
        report(sshErrorCode(error) === 'models-required' ? errorText(error, labels.current)
          : t('未能确认会话已打开。请先刷新会话列表。', 'Opening the session could not be confirmed. Refresh the session list first.') + ` ${errorText(error, labels.current)}`);
        void refreshCatalog(current);
      }
    } finally { openingLock.current = undefined; setOpening(false); }
  };
  // Only a click on this connection may mount history. Polls, reconnects and
  // restored navigation must never turn a read into a new session.open.
  useLayoutEffect(() => {
    const request = historyRequest.current;
    if (!request || request.route !== route) return;
    if (!active || request.connection !== connection || device?.stale || readIssue || pending) {
      historyRequest.current = undefined;
      return;
    }
    if (!fresh || !state || opening) return;
    historyRequest.current = undefined;
    if (routeRef.current !== route || !liveRef.current || snapshotRef.current !== snapshot ||
      snapshot?.connectionId !== connection?.id || state.session.id !== route.sessionId || state.session.projectId !== route.projectId ||
      state.mounted || (state.session.archived && !request.readArchive) || state.error === unsavedTranscript ||
      sshTurnBusy(state) || state.status === 'starting') return;
    void open(request.route.sessionId);
  }, [active, connection, device?.stale, fresh, opening, pending, readIssue, route, snapshot, state]);
  const acknowledge = () => {
    if (!pending || !liveRef.current || !readbacksRef.current.some(item => item.actionId === pending.id && item.acknowledge)) return;
    const key = sshActionKey(scope, pending.intent.kind);
    if (scope !== routeKey(routeRef.current) || actionRef.current.get(key)?.id !== pending.id) return;
    finishDraft(scope, pending.id, false); record(key);
    report(t('上次操作没有重发。现可根据远端会话状态发起新的操作。', 'The previous action was not replayed. You can take a new action based on the remote session.'));
    remember({ ...routeRef.current });
  };
  const run = async (action: TurnAction) => {
    const current = connectionRef.current;
    const chosen = routeRef.current;
    const currentScope = routeKey(chosen);
    const key = sshActionKey(currentScope, action.kind);
    const cached = snapshotRef.current;
    if (!bridge || !activeRef.current || !current || current.id !== connection?.id || scope !== currentScope || !chosen.projectId || !chosen.sessionId || !liveRef.current || actionRef.current.has(key)
      || cached?.scope !== currentScope || cached.connectionId !== current.id || !state) return;
    const prior = actionRef.current.get(sshActionKey(currentScope, 'submit'));
    if (action.kind === 'stop' ? prior && prior.intent.kind !== 'submit' : actionRef.current.has(sshActionKey(currentScope, 'stop'))) return;
    const newest = cached.value;
    if (!newest.mounted || newest.turnId !== state.turnId || newest.status !== state.status) return;
    if ((action.kind === 'submit' || action.kind === 'plan') && (sshTurnBusy(newest) !== (action.kind === 'submit' && !!action.queue) || newest.status === 'starting')) return;
    // Keep the visible draft separate from the serialized prompt until the host confirms delivery.
    const prompt = action.kind === 'submit' ? quotePrompt(action.message, quotes, language) : '';
    if (action.kind === 'submit' && (prompt.length > 32000 || prompt.includes('\0'))) {
      report(t('消息长度或字符超出主机限制。', 'The message exceeds the host length or character limits.'));
      return;
    }
    if (action.kind === 'submit' && prompt.startsWith('/')) {
      const command = sshPromptCommand(newest.controls?.commands, prompt);
      if (action.queue) return report(t('请等当前任务结束后再执行指令。', 'Wait for the current task to finish before running a command.'));
      if (!command || command.name === 'init' && attachments[scope]?.length)
        return report(t('此远端会话不支持该指令或参数。', 'This command or its arguments are unavailable in this session.'));
      if (command.name !== 'init' && (newest.launch?.goalArmed || newest.launch?.reviewArmed || newest.launch?.ultracodeArmed))
        return report(t('请先取消待启动的目标、自查或多代理编排。', 'Clear pending Goal, review or Ultracode before running a command.'));
    }
    if (action.kind === 'stop' && !stopAvailable) return;
    if (action.kind === 'approve' && !newest.approvals.some(item => item.turnId === action.approval.turnId &&
      item.request.id === action.approval.request.id)) return;
    const intent: SshActionIntent = action.kind === 'approve'
      ? { kind: 'approve', requestId: action.approval.request.id, approvalTurnId: action.approval.turnId }
      : action.kind === 'plan' ? { kind: 'plan', enabled: action.enabled } : { kind: action.kind };
    const pending: SshPendingAction = { id: crypto.randomUUID(), epoch: current.epoch, intent, turnId: newest.turnId, revision: newest.revision, result: 'sending' };
    const args = { ...sessionScope(current, chosen.projectId, chosen.sessionId), actionId: pending.id, turnId: newest.turnId };
    if (!record(key, pending, true)) {
      report(t('无法保存操作回执标识；未发送操作。', 'Could not save the action receipt reference. The action was not sent.'));
      return;
    }
    const files = attachments[scope];
    if (action.kind === 'configure' && action.draft) sentDrafts.current.set(pending.id, action.draft);
    if (action.kind === 'submit') {
      sentDrafts.current.set(pending.id, action.message);
      if (quotes.length) sentQuotes.current.set(pending.id, quotes);
      if (files?.length) sentFiles.current.set(pending.id, files);
    }
    setIssue('');
    try {
      if (action.kind === 'submit') {
        let refs: SshReference[] | undefined;
        if (files?.length) {
          setUploading(previous => new Set(previous).add(scope));
          try {
            if (!newest.controls) throw new Error();
            refs = await bridge.upload(current.id, sessionScope(current, chosen.projectId, chosen.sessionId), files);
            if (devices.get(chosen.hostId)?.connection?.id !== current.id) throw new Error();
          } catch {
            finishDraft(scope, pending.id, false); record(key);
            if (scope === routeKey(routeRef.current)) report(t('附件传输失败，消息未发送。请检查连接和文件。', 'Transfer failed. Check the connection and files. Nothing was sent.'));
            return;
          } finally { setUploading(previous => { const next = new Set(previous); next.delete(scope); return next; }); }
        }
        const result = await bridge.call(current.id, 'session.submit', { ...args, message: prompt,
          permission: state.permission ?? 'ask', language, attachments: refs, queue: action.queue });
        pending.resultTurnId = result.turnId;
      } else if (action.kind === 'configure') {
        await bridge.call(current.id, 'session.configure', { ...args, expected: state.permission ?? 'ask', setting: action.setting });
      } else if (action.kind === 'model') {
        await bridge.call(current.id, 'session.model', { ...args, provider: action.provider, modelId: action.modelId, level: action.level });
      } else if (action.kind === 'plan') {
        await bridge.call(current.id, 'session.plan', { ...args, enabled: action.enabled });
      } else if (action.kind === 'stop') {
        await bridge.call(current.id, 'session.stop', args);
      } else {
        await bridge.call(current.id, 'session.approve', { ...args, turnId: action.approval.turnId, requestId: action.approval.request.id, answer: action.answer });
      }
      if (actionRef.current.get(key)?.id === pending.id) record(key, { ...pending, result: 'received' });
    } catch (error) {
      const rejected = sshRejectedBeforeDispatch(error);
      if (routeKey(routeRef.current) === currentScope) report(rejected
        ? t('操作已拒绝，未执行。', 'The action was rejected and did not run.') + ` ${errorText(error, labels.current)}` : error);
      if (actionRef.current.get(key)?.id === pending.id) {
        if (rejected) {
          finishDraft(currentScope, pending.id, false); record(key);
          if (routeKey(routeRef.current) === currentScope && connectionRef.current?.id === current.id) remember({ ...routeRef.current });
        } else record(key, { ...pending, result: 'uncertain' });
      }
    }
  };
  const organize = async (target: Required<Route>, change: { name: string } | { archived: boolean }) => {
    const link = devices.get(target.hostId)?.connection;
    if (!link || !bridge) return;
    try {
      await bridge.call(link.id, 'session.organize', { ...sessionScope(link, target.projectId, target.sessionId), actionId: crypto.randomUUID(), ...change });
      await refreshCatalog(link);
      if ('archived' in change && change.archived && routeKey(target) === routeKey(routeRef.current))
        navigate({ hostId: target.hostId, projectId: target.projectId });
    } catch (error) { report(error); }
  };
  return { route, scope, hosts, host, connection, connecting, lost, projects, project, sessions, state, fresh, opening, pending, reading: reading.current,
    organize, quotes, setQuotes, files: attachments[scope] ?? [], setFiles, uploading: uploading.has(scope),
    stopAvailable, acknowledgementAvailable: Boolean(fresh && recovery), acknowledge,
    issue: issue || (device?.error ? errorText(device.error, language) : ''), readIssue, draft: drafts[scope] ?? '', setDraft, report,
    clearIssue: () => { setIssue(''); if (device?.error) dismissDeviceError(route.hostId); },
    isSelected: (id: string, link?: string) => activeRef.current && routeRef.current === route && route.hostId === id && link === connectionRef.current?.id,
    devices, sidebar, navigate, selectSession, retry: device?.retry, refreshCatalog, dismissDeviceError,
    refreshHosts, connect, disconnect, open, run, isProjectCurrent };
}
