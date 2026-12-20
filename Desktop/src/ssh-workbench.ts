import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { conversationTurns, scrollToTurn } from './ConversationNavigation';
import { useSshWorkspace } from './ssh-workspace-state';
import type { SshWorkspaceBridge } from './ssh-workspace';
import { sshToolIds, type SshTool } from './SshWorkspaceTools';

type Panel = SshTool | 'summary' | 'turns';
const panelIds = { ...sshToolIds, summary: 'summary-board', turns: 'conversation-navigation-panel' };
export const sshRailTools: ReadonlyMap<string, Panel> = new Map([
  ['file', 'file'], ['review', 'changes'], ['terminal', 'terminal'], ['summary', 'summary'], ['turns', 'turns'],
]);

export function useSshWorkbench(bridge: SshWorkspaceBridge | undefined, visible: boolean, active: boolean,
  language: 'zh' | 'en', docked: boolean) {
  const workspace = useSshWorkspace(bridge, active, language);
  const { scope, connection, project, route, host, state, opening } = workspace;
  const [editor, setEditor] = useState<'new' | 'edit'>();
  const [managing, setManaging] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const pauseFollow = useRef<(() => void) | null>(null);
  const bottomHost = useRef<HTMLDivElement>(null);
  const rightHost = useRef<HTMLDivElement>(null);
  const turns = useMemo(() => conversationTurns(state?.messages ?? [], language), [state?.messages, language]);
  const files = useMemo(() => ({
    remote: true as const, openFile: async () => { throw new Error('Open files from the SSH file preview'); },
    openWeb: async () => { throw new Error('Open remote previews through port forwarding'); }, onError: workspace.report,
  }), [workspace.report]);
  const repository = useMemo(() => active && bridge && connection && project && !editor ? async () => {
    if (!workspace.isProjectCurrent(connection.id, project.id)) throw new Error('SSH_DISCONNECTED');
    return bridge.call(connection.id, 'git.diff', { epoch: connection.epoch, projectId: project.id });
  } : undefined, [active, bridge, connection, project?.id, editor, workspace.isProjectCurrent]);
  const chat = Boolean(project && route.sessionId && !editor);
  const canUseProject = Boolean(visible && !editor && connection && project && !workspace.devices.get(route.hostId)?.stale);
  const title = [host?.label, state?.session.name ?? workspace.sessions.find(item => item.id === route.sessionId)?.name ?? project?.name]
    .filter(Boolean).join(' / ');
  const remembered = useRef(new Map<string, 'summary' | 'turns' | null>());
  const [selection, select] = useState<{ owner: string; panel: Panel | null; expanded: boolean }>();
  const owner = JSON.stringify([connection?.id, scope]);
  const current = selection?.owner === owner ? selection : undefined;
  const rememberedPanel = remembered.current.get(scope);
  const panel = !visible || editor ? null : current ? current.panel
    : !chat ? null : rememberedPanel !== undefined ? rememberedPanel : docked ? 'summary' : null;
  const expanded = Boolean(panel && current?.expanded);
  const enabled = (id: Panel) => id === 'summary' || id === 'turns' ? visible && chat : canUseProject;
  const choose = (next: Panel | null, expand = false) => {
    if (next && !enabled(next)) return;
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
  const manage = () => { choose(null); setManaging(true); };
  const navigateTurn = (index: number) => {
    pauseFollow.current?.();
    scrollToTurn(scroll.current, index);
    if (window.innerWidth <= 900) close();
  };
  useLayoutEffect(() => {
    if (!visible || editor || selection?.owner !== owner) select(undefined);
    if (!visible) { setEditor(undefined); setManaging(false); }
  }, [visible, owner, editor, selection?.owner]);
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
  return { workspace, editor, setEditor, managing, setManaging, manage, chat, title, scroll, turns, pauseFollow, navigateTurn, files, repository,
    bottomHost, rightHost, panel, panelIds, expanded, enabled, choose, toggle, close, canCreate: canUseProject && !opening,
    canStop: active && !editor && workspace.fresh && workspace.stopAvailable && Boolean(state?.mounted) };
}

export type SshWorkbench = ReturnType<typeof useSshWorkbench>;
