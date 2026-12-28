import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { conversationTurns, scrollToTurn } from './ConversationNavigation';
import { useSshWorkspace } from './ssh-workspace-state';
import { sshBrowserKey, sshSessionTitle, type SshSummarySection, type SshWorkspaceBridge } from './ssh-workspace';
import { sshToolIds, type SshTool } from './SshWorkspaceTools';
import type { FilePreviewReading, FilePreviewTab } from './file-preview-interaction';

type Panel = SshTool | 'summary' | 'turns' | 'browser';
type ProjectMenu = { trigger: HTMLButtonElement; target?: { hostId: string; projectId?: string; connectionId?: string } };
export type SshSettingsTarget = { hostId: string; edit?: boolean; browseConnection?: string };
const panelIds = { ...sshToolIds, summary: 'summary-board', turns: 'conversation-navigation-panel', browser: 'browser-panel' };
export const sshRailTools: ReadonlyMap<string, Panel> = new Map([
  ['file', 'file'], ['review', 'changes'], ['terminal', 'terminal'], ['summary', 'summary'], ['turns', 'turns'],
  ['browser', 'browser'],
]);

export function useSshWorkbench(bridge: SshWorkspaceBridge | undefined, visible: boolean, active: boolean,
  language: 'zh' | 'en', docked: boolean) {
  const workspace = useSshWorkspace(bridge, active, language);
  const { scope, connection, project, route, host, state, opening } = workspace;
  const [projectMenu, setProjectMenu] = useState<ProjectMenu>();
  const menuAnchor = useMemo(() => ({ current: projectMenu?.trigger ?? null }), [projectMenu]);
  const closeProjectMenu = useCallback(() => setProjectMenu(undefined), []);
  const [editTarget, setEditTarget] = useState<NonNullable<ProjectMenu['target']> & { disconnectOnly?: boolean }>();
  const [projectDialog, setProjectDialog] = useState<{ key: string; action: 'rename' | 'hide' }>();
  useLayoutEffect(() => {
    if (!projectMenu) return;
    const { trigger, target } = projectMenu;
    if (!trigger.isConnected || trigger.closest('[inert]') || !trigger.getClientRects().length ||
      target && workspace.devices.get(target.hostId)?.connection?.id !== target.connectionId) setProjectMenu(undefined);
  });
  const scroll = useRef<HTMLDivElement>(null);
  const pauseFollow = useRef<(() => void) | null>(null);
  const bottomHost = useRef<HTMLDivElement>(null);
  const rightHost = useRef<HTMLDivElement>(null);
  const turns = useMemo(() => conversationTurns(state?.messages ?? [], language), [state?.messages, language]);
  const files = useMemo(() => ({
    remote: true as const, openFile: async () => { throw new Error('Open files from the SSH file preview'); },
    openWeb: async () => { throw new Error('Open remote previews through port forwarding'); }, onError: workspace.report,
  }), [workspace.report]);
  const repository = useMemo(() => active && bridge && connection && project ? async () => {
    if (!workspace.isProjectCurrent(connection.id, project.id)) throw new Error('SSH_DISCONNECTED');
    return bridge.call(connection.id, 'git.diff', { epoch: connection.epoch, projectId: project.id });
  } : undefined, [active, bridge, connection, project?.id, workspace.isProjectCurrent]);
  const chat = Boolean(project && route.sessionId && (connection || workspace.retry || workspace.connecting));
  const canUseProject = Boolean(visible && connection && project && !workspace.devices.get(route.hostId)?.stale);
  const session = state?.session ?? workspace.sessions.find(item => item.id === route.sessionId);
  const title = [host?.label, session ? sshSessionTitle(session, language) : project?.name]
    .filter(Boolean).join(' / ');
  const remembered = useRef(new Map<string, 'summary' | 'turns' | null>());
  const [selection, select] = useState<{ owner: string; panel: Panel | null; expanded: boolean }>();
  const owner = JSON.stringify([connection?.id, scope]);
  // Preserve only the active conversation's navigation, never remote file contents.
  const fileMemory = useMemo(() => ({
    tabs: [] as FilePreviewTab[], active: undefined as string | undefined, directory: '', showTree: true,
    readings: new Map<string, FilePreviewReading>(), zoom: 100,
  }), [owner, connection?.epoch, visible]);
  const [section, setSection] = useState<{ owner: string; name: SshSummarySection }>();
  const summary = useMemo(() => active && bridge && connection && route.projectId && route.sessionId &&
    workspace.fresh && state?.mounted && state.controls?.commands ? () => bridge.call(connection.id, 'session.summary', {
      epoch: connection.epoch, projectId: route.projectId!, sessionId: route.sessionId!,
    }) : undefined, [active, bridge, connection, route.projectId, route.sessionId, workspace.fresh, state?.mounted, !!state?.controls?.commands]);
  const current = selection?.owner === owner ? selection : undefined;
  const rememberedPanel = remembered.current.get(scope);
  const panel = !visible ? null : current ? current.panel
    : !chat ? null : rememberedPanel !== undefined ? rememberedPanel : docked ? 'summary' : null;
  const expanded = Boolean(panel && current?.expanded);
  const browserOwner = panel === 'browser' && connection ? sshBrowserKey(connection.id, scope) : undefined;
  useLayoutEffect(() => {
    if (!bridge || !browserOwner || !connection) return;
    void bridge.browserScope(connection.id, scope).catch(workspace.report);
    return () => { void bridge.browserScope().catch(() => {}); };
  }, [bridge, browserOwner, connection?.id, scope, workspace.report]);
  const enabled = (id: Panel) => id === 'summary' || id === 'turns' ? visible && chat : canUseProject;
  const choose = (next: Panel | null, expand = false) => {
    if (next && !enabled(next)) return;
    setSection(undefined);
    if (!next || next === 'summary' || next === 'turns') {
      remembered.current.set(scope, next);
      if (remembered.current.size > 128) remembered.current.delete(remembered.current.keys().next().value!);
    }
    select({ owner, panel: next, expanded: expand });
  };
  const close = () => {
    choose(null);
    if (panel) document.querySelector<HTMLButtonElement>(`.right-tool-rail [aria-controls="${panelIds[panel]}"]`)?.focus();
  };
  const toggle = (id: Panel) => choose(panel === id ? null : id);
  const navigateTurn = (index: number) => {
    pauseFollow.current?.();
    scrollToTurn(scroll.current, index);
    if (window.innerWidth <= 900) close();
  };
  useLayoutEffect(() => {
    if (!visible || selection?.owner !== owner) select(undefined);
  }, [visible, owner, selection?.owner]);
  useEffect(() => {
    if (!active || !panel) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented ||
        event.target instanceof Element && event.target.closest('.xterm, [role="dialog"], [role="menu"]')) return;
      event.preventDefault();
      if (!expanded) return close();
      choose(panel);
      document.getElementById(panelIds[panel])?.querySelector<HTMLButtonElement>('.right-panel-header button[aria-pressed]')?.focus();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  });
  return { workspace, projectMenu, setProjectMenu, menuAnchor, closeProjectMenu, editTarget, setEditTarget,
    projectDialog, setProjectDialog,
    chat, title, scroll, turns, pauseFollow, navigateTurn, files, repository, browserOwner,
    summary, section: section?.owner === owner ? section : undefined,
    reveal: (name: SshSummarySection) => { choose('summary'); setSection({ owner, name }); },
    bottomHost, rightHost, fileMemory, panel, panelIds, expanded, enabled, choose, toggle, close, canCreate: canUseProject && !opening,
    canStop: active && workspace.fresh && workspace.stopAvailable && Boolean(state?.mounted) };
}

export type SshWorkbench = ReturnType<typeof useSshWorkbench>;
