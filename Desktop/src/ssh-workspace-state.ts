import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSshDevices } from './ssh-devices';
import type { SshActionReceipt, SshApproval, SshConnection, SshHost, SshSessionState, SshWorkspaceBridge } from './ssh-workspace';
import { encodeSshActionJournal, restoreSshActionJournal, sshActionKey, sshActionProgress, sshErrorCode, sshJournalKey, sshJournalLimit,
  sshRejectedBeforeDispatch, sshTurnBusy, type SshActionIntent, type SshPendingAction } from './ssh-action-journal';
export { sshTurnBusy } from './ssh-action-journal';

type Language = 'zh' | 'en';
export type SshRoute = { hostId: string; projectId?: string; sessionId?: string };
type Route = SshRoute;
type TurnAction = { kind: 'submit'; message: string } | { kind: 'plan'; enabled: boolean } |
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
  'host-failed': ['远端操作未完成，请检查项目范围和访问权限。', 'The remote operation failed. Check the project scope and access permissions.'],
  SSH_AUTH_FAILED: ['SSH 身份验证失败。请检查远端用户名和凭据。', 'SSH authentication failed. Check the remote username and credentials.'],
  SSH_HOST_KEY_REJECTED: ['主机密钥与记录不一致。请通过独立途径核对后再编辑主机。', 'The host key does not match the saved fingerprint. Verify the key independently before editing this host.'],
  SSH_HOST_KEY_UNAVAILABLE: ['未能读取主机密钥。请检查地址、端口和网络。', 'No host key was returned. Check the address, port and network.'],
  SSH_HOST_PROBE_EXPIRED: ['主机密钥检查已过期，请重新检查。', 'The host key check expired. Inspect it again.'],
  SSH_FINGERPRINT_MISMATCH: ['输入的主机指纹不匹配。', 'The trusted fingerprint does not match.'],
  SSH_HOST_NOT_INSTALLED: ['主机上未安装 DFSC SSH 服务。', 'The DFSC SSH service is not installed on the host.'],
  SSH_HOST_NOT_RUNNING: ['主机的 DFSC SSH 服务未运行。', 'The DFSC SSH service is not running on the host.'],
  SSH_INCOMPATIBLE_HOST: ['两端的 SSH 协议版本不兼容。', 'The SSH workspace protocol versions do not match.'],
  SSH_OPENSSH_MISSING: ['本机找不到 OpenSSH。', 'OpenSSH was not found on this computer.'],
  SSH_UNREACHABLE: ['无法连接到 SSH 主机。', 'The SSH host is unreachable.'],
  SSH_DISCONNECTED: ['SSH 连接已断开。', 'The SSH connection was closed.'],
  SSH_REQUEST_TIMEOUT: ['等待主机回应超时。', 'Timed out waiting for the host.'],
  SSH_FORWARD_UNAVAILABLE: ['无法转发此端口。请确认远端服务已监听。', 'Could not forward this port. Check that the service is listening on the host.'],
  'unknown-session': ['该远端会话已不可用，请刷新会话列表。', 'This remote session is unavailable. Refresh the session list.'],
  'stale-turn': ['远端会话已进入其他轮次。', 'The remote session moved to a different turn.'],
  expired: ['此远端审批已过期。', 'This remote approval has expired.'],
};
function errorText(error: unknown, language: Language) {
  const message = sshErrorCode(error);
  return errors[message]?.[language === 'zh' ? 0 : 1] ?? message;
}

export function useSshWorkspace(bridge: SshWorkspaceBridge | undefined, active: boolean, language: Language) {
  const [route, setRoute] = useState(loadRoute);
  const routeRef = useRef(route);
  const [hosts, setHosts] = useState<SshHost[]>([]);
  const { devices, connect: attach, disconnect: detach, refreshCatalog, dismissDeviceError } = useSshDevices(bridge);
  const device = devices.get(route.hostId);
  const connection = device?.connection;
  const connecting = Boolean(device?.connecting);
  const lost = device?.lost;
  const connectionRef = useRef<SshConnection | undefined>(undefined);
  const [issue, setIssue] = useState('');
  const [readIssue, setReadIssue] = useState('');
  const projects = device?.catalog ?? [];
  const sessions = projects.find(item => item.id === route.projectId)?.sessions ?? [];
  const [opening, setOpening] = useState(false);
  const openingLock = useRef(false);
  const [fresh, setFresh] = useState(false);
  const liveRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [snapshot, setSnapshot] = useState<CachedState>();
  const snapshotRef = useRef<CachedState | undefined>(undefined);
  const version = useRef(0);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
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
  const bookmarks = useRef(new Map<string, Route>());
  const reading = useRef(new Map<string, number>());
  const snapshots = useRef(new Map<string, CachedState>());

  const remember = useCallback((next: Route) => {
    version.current++;
    bookmarks.current.set(routeRef.current.hostId, routeRef.current);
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
  const finishDraft = useCallback((key: string, actionId: string, discard: boolean) => {
    const sent = sentDrafts.current.get(actionId);
    sentDrafts.current.delete(actionId);
    if (discard && sent !== undefined) setDrafts(items => items[key]?.trim() === sent ? { ...items, [key]: '' } : items);
  }, []);
  const refresh = () => { if (connection) void refreshCatalog(connection); };
  const refreshHosts = useCallback(async () => { if (bridge) setHosts(await bridge.hosts()); }, [bridge]);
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
  const selectHost = (hostId: string) => {
    if (routeRef.current.hostId !== hostId) navigate(bookmarks.current.get(hostId) ?? { hostId });
  };
  const connect = () => { setIssue(''); return attach(route.hostId); };
  const disconnect = () => {
    if (routeRef.current.hostId === route.hostId) liveRef.current = false;
    return detach(route.hostId).catch(report);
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

  const selectProject = (projectId: string) => {
    const { hostId } = routeRef.current;
    setIssue('');
    remember({ hostId, projectId: projectId || undefined });
  };
  const selectSession = (sessionId: string) => {
    setIssue('');
    remember({ ...routeRef.current, sessionId: sessionId || undefined });
  };
  const open = async (sessionId?: string, target?: Route) => {
    if (target) navigate(target);
    const current = devices.get(routeRef.current.hostId)?.connection;
    const { hostId, projectId } = routeRef.current;
    if (!bridge || !current || !projectId || openingLock.current) return;
    const view = version.current;
    const actionId = crypto.randomUUID();
    openingLock.current = true; setOpening(true); setIssue('');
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
        report(t('未能确认会话已打开。请先刷新会话列表。', 'Opening the session could not be confirmed. Refresh the session list first.') + ` ${errorText(error, labels.current)}`);
        refresh();
      }
    } finally { openingLock.current = false; setOpening(false); }
  };
  const acknowledge = () => {
    if (!pending || !liveRef.current || !readbacksRef.current.some(item => item.actionId === pending.id && item.acknowledge)) return;
    const key = sshActionKey(scope, pending.intent.kind);
    if (scope !== routeKey(routeRef.current) || actionRef.current.get(key)?.id !== pending.id) return;
    finishDraft(scope, pending.id, true); record(key);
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
    if ((action.kind === 'submit' || action.kind === 'plan') && (sshTurnBusy(newest) || newest.status === 'starting')) return;
    if (action.kind === 'submit' && (action.message.startsWith('/') || action.message.length > 32000 || action.message.includes('\0'))) {
      report(action.message.startsWith('/') ? t('SSH 会话不接收斜杠命令，请使用会话控件。', 'Slash commands are unavailable over SSH. Use the session controls.')
        : t('消息长度或字符超出主机限制。', 'The message exceeds the host length or character limits.'));
      return;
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
    if (action.kind === 'submit') sentDrafts.current.set(pending.id, action.message);
    setIssue('');
    try {
      if (action.kind === 'submit') {
        const result = await bridge.call(current.id, 'session.submit', { ...args, message: action.message });
        pending.resultTurnId = result.turnId;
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
  return { route, scope, hosts, host, connection, connecting, lost, projects, project, sessions, state, fresh, opening, pending, reading: reading.current,
    stopAvailable, acknowledgementAvailable: Boolean(fresh && recovery), acknowledge,
    issue: issue || (device?.error ? errorText(device.error, language) : ''), readIssue, draft: drafts[scope] ?? '', setDraft, report,
    clearIssue: () => { setIssue(''); if (device?.error) dismissDeviceError(route.hostId); },
    isSelected: (id: string, link?: string) => activeRef.current && routeRef.current === route && route.hostId === id && link === connectionRef.current?.id,
    devices, navigate, retry: device?.retry, refresh,
    refreshHosts, selectHost, connect, disconnect, selectProject, selectSession, open, run, isProjectCurrent };
}
