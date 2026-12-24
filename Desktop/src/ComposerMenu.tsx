import { useContext, useEffect, useId, useRef, useState, type ReactNode, type KeyboardEvent, type ComponentType } from 'react';
import { FileText, Paperclip, Cpu, Shield, MessageSquare, Star, type LucideProps } from 'lucide-react';
import type { Message, SessionStats } from './contracts';
import { messageText } from './conversation-presentation';
import './composer-menu.css';
import './context-command-icon.css';
import { composerInput } from './composer-input';
import { McpIcon } from './McpIcon';
import { commandPresentation } from './command-presentation';
import { CommandContextUsage } from './ContextCommandIcon';
import type { ProjectInstructionsStatus } from './project-instructions';

import { discoveryToken, insertSkill, skillMatches, type ComposerCommand } from './composer-commands';
import { attachmentPresentation } from './attachment-references';
import { quotePresentation } from './chat-quotes';
export type { ComposerCommand } from './composer-commands';
const terminalOnly = new Set(['exit', 'quit', 'theme', 'llama', 'clear', 'new']);

export function commandRows(commands: ComposerCommand[], zh: boolean, usage?: SessionStats['contextUsage'], instructions?: ProjectInstructionsStatus) {
  const groupOrder = (source?: string) => source === 'skill' ? 2 : source === 'prompt' ? 1 : 0;
  return commands.filter(c => !terminalOnly.has(c.name) && !c.name.startsWith('_') && !(c.name === 'ultraloop' && commands.some(other => other.name === 'ultracode')))
    .sort((a, b) => groupOrder(a.source) - groupOrder(b.source)).map(c => ({
    id: `command:${c.name}`, ...commandPresentation(c, zh, usage, instructions), keyword: `/${c.name}`,
    group: c.source === 'skill' ? (zh ? '技能' : 'Skills') : c.source === 'prompt' ? (zh ? '提示模板' : 'Prompts') : (zh ? '指令' : 'Commands'),
    command: c.name,
  }));
}

interface Props {
  draftSkills?: () => Promise<ComposerCommand[]>;
  capabilityRevision?: number;
  favorites?: { has: (keyword: string) => boolean; toggle: (keyword: string, title: string) => void };
  children: ReactNode; draft: string; setDraft: (draft: string) => void; commands: ComposerCommand[];
  language: 'zh' | 'en'; scope: string; disabled: boolean; referencesOpen: boolean; setReferencesOpen: (open: boolean) => void;
  messages: Message[]; onFiles: () => Promise<boolean>; onQuote: (index: number, text: string) => boolean;
  canAddFiles: boolean; permissionsSupported: boolean;
  inspectProjectInstructions?: () => Promise<ProjectInstructionsStatus>;
  remote?: { search: (query: string) => Promise<string[]>; attach: (path: string) => boolean; model: boolean };
  onAction: (action: 'model' | 'permissions' | 'mcp') => void;
}
export function ComposerMenu(props: Props) {
  const { draft, setDraft, language, commands, referencesOpen, setReferencesOpen } = props;
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [token, setToken] = useState<ReturnType<typeof discoveryToken>>(null);
  const [skills, setSkills] = useState<{ key: string; commands: ComposerCommand[]; failed?: boolean }>();
  const [dismissed, setDismissed] = useState(false);
  const [selected, setSelected] = useState(0);
  const [instructions, setInstructions] = useState<ProjectInstructionsStatus>({ mode: 'loading' });
  const inspect = useRef(props.inspectProjectInstructions);
  inspect.current = props.inspectProjectInstructions;
  const zh = language === 'zh';
  const { usage: contextUsage } = useContext(CommandContextUsage);
  const input = () => root.current ? composerInput(root.current) : null;
  const close = () => { setDismissed(true); setReferencesOpen(false); };
  const readToken = () => {
    const textarea = input();
    if (!textarea) return;
    if (document.activeElement !== textarea) { setToken(null); return; }
    const end = textarea.selectionStart;
    const path = props.remote && /(^|\s)@([^\s@]*)$/u.exec(textarea.value.slice(0, end));
    setToken(path ? { mode: '@', start: end - path[2].length - 1, end, query: path[2] }
      : discoveryToken(textarea.value, end));
  };
  useEffect(() => { readToken(); setDismissed(false); setSelected(0); }, [draft]);
  useEffect(() => { setToken(null); setDismissed(true); setReferencesOpen(false); }, [props.scope, props.disabled]);
  useEffect(() => { if (referencesOpen) { setDismissed(false); setSelected(0); } }, [referencesOpen]);
  const mode = referencesOpen ? '@' : token?.mode;
  const query = referencesOpen ? '' : token?.query.toLowerCase() ?? '';
  const [results, setResults] = useState<string[]>([]);
  const search = useRef(props.remote?.search);
  search.current = props.remote?.search;
  useEffect(() => {
    setResults([]);
    if (mode !== '@' || !search.current || dismissed || props.disabled) return;
    let active = true;
    const timer = setTimeout(() => {
      void search.current?.(query).then(paths => { if (active) setResults(paths); }).catch(() => {});
    }, 120);
    return () => { active = false; clearTimeout(timer); };
  }, [mode, query, dismissed, props.disabled, props.scope]);
  const open = !props.disabled && !dismissed && Boolean(mode);
  const skillKey = JSON.stringify([props.scope, props.capabilityRevision]);
  const load = useRef(props.draftSkills);
  load.current = props.draftSkills;
  const discover = open && mode !== '@' && !!props.draftSkills;
  useEffect(() => {
    if (!discover || !load.current) return;
    let cancelled = false;
    void load.current().then(commands => {
      if (!cancelled) setSkills(Array.isArray(commands) ? { key: skillKey, commands } : { key: skillKey, commands: [], failed: true });
    }, () => {
      if (!cancelled) setSkills({ key: skillKey, commands: [], failed: true });
    });
    return () => { cancelled = true; };
  }, [discover, skillKey]);
  const draftSkills = discover && skills?.key === skillKey ? skills : undefined;
  const catalog = draftSkills ? [...commands.filter(c => c.source !== 'skill'), ...draftSkills.commands] : commands;
  type Row = { id: string; title: string; detail: string; keyword?: string; Icon: ComponentType<LucideProps>; group: string; disabled?: boolean; activate: () => void };
  const consumeToken = (text = '') => {
    const next = !referencesOpen && token ? draft.slice(0, token.start) + text + draft.slice(token.end) : draft + text;
    setDraft(next); close();
    requestAnimationFrame(() => { const textarea = input(); textarea?.focus(); const caret = !referencesOpen && token ? token.start + text.length : next.length; textarea?.setSelectionRange(caret, caret); });
  };
  const actions: Row[] = [
    { id: 'model', title: zh ? '模型' : 'Model', detail: zh ? '选择模型与思考档位' : 'Model and reasoning effort', Icon: Cpu, group: zh ? '操作' : 'Actions', activate: () => { consumeToken(); props.onAction('model'); } },
    { id: 'permissions', title: zh ? '访问权限' : 'Permissions', detail: zh ? '调整此会话的权限' : 'Session permissions', Icon: Shield, group: zh ? '操作' : 'Actions', activate: () => { consumeToken(); props.onAction('permissions'); } },
    { id: 'mcp', title: 'MCP', detail: props.remote ? (zh ? '查看服务状态与工具数量' : 'View servers and tool counts') : (zh ? '查看与管理服务器' : 'Manage servers'), Icon: McpIcon, group: zh ? '操作' : 'Actions', activate: () => { consumeToken(); props.onAction('mcp'); } },
  ];
  const rows: Row[] = mode === '$' && token ? commandRows(catalog.filter(c => skillMatches(c, query)), zh).map(c => ({
    ...c, title: c.command.slice(6), activate: () => {
      const next = insertSkill(draft, token.start, token.end, c.keyword);
      setDraft(next.text); close();
      requestAnimationFrame(() => {
        const editor = input();
        if (editor?.value !== next.text) return;
        editor.focus(); editor.setSelectionRange(next.caret, next.caret);
      });
    },
  })) : mode === '/' ? [
    ...actions.filter(row => (row.id !== 'permissions' || props.permissionsSupported)
      && !(props.remote && (row.id === 'mcp' && !commands.some(c => c.name === 'mcp') || row.id === 'model' && !props.remote.model))),
    ...commandRows(catalog, zh, contextUsage, instructions).filter(c => !['mcp', 'model', 'permissions'].includes(c.command)).map(c => ({
      ...c, detail: props.remote && c.command === 'skills' ? (zh ? '筛选当前会话可用的技能' : 'Find skills in this session')
        : props.remote && c.command === 'status' ? (zh ? '查看模型、权限与上下文' : 'View model, permissions and context')
        : props.remote && c.command === 'usage' ? (zh ? '查看本会话的累计用量' : 'View session token usage')
        : props.remote && c.command === 'subagents' ? (zh ? '查看当前会话的代理记录' : 'View agent records')
        : c.detail,
      activate: () => consumeToken(props.remote && c.command === 'skills' ? '/skill:' : `/${c.command} `),
    })),
  ] : [
    { id: 'files', title: zh ? '文件和图片' : 'Files and images', detail: props.canAddFiles ? (zh ? '添加本地附件' : 'Add local attachments') : (zh ? '附件已达上限' : 'Attachment limit reached'), disabled: !props.canAddFiles, Icon: Paperclip, group: zh ? '添加' : 'Add', activate: () => {
      if (!props.canAddFiles) return;
      close(); const current = draft;
      void props.onFiles().then(added => { if (added && input()?.value === current) consumeToken(); });
    } },
    ...results.map(path => ({ id: `remote:${path}`, title: path.split('/').at(-1)!, detail: path,
      Icon: FileText, group: zh ? '远端项目' : 'Remote project', disabled: !props.canAddFiles,
      activate: () => { if (props.remote?.attach(path)) consumeToken(); } })),
    ...(mode === '@' && !dismissed ? props.messages : []).flatMap((message, index) => {
      if (message.display === false || !['user', 'assistant'].includes(message.role)) return [];
      const raw = messageText(message);
      const body = props.remote && message.role === 'user' ? attachmentPresentation(raw)?.draft ?? raw : raw;
      const text = props.remote && message.role === 'user' ? quotePresentation(body)?.draft ?? body : body;
      return text.trim() ? [{ message, index, text }] : [];
    }).slice(-12).reverse().map(({ message, index, text }) => ({
      id: `quote:${index}`, title: text.replace(/\s+/g, ' ').slice(0, 100), detail: message.role === 'user' ? (zh ? '你的消息' : 'Your message') : (zh ? '助手回复' : 'Assistant reply'),
      Icon: MessageSquare, group: zh ? '当前对话' : 'This conversation', activate: () => {
        if (props.onQuote(index, text)) consumeToken();
      },
    })),
  ];
  const filtered = mode === '$' ? rows : rows.filter(row => !query || `${row.title} ${row.keyword ?? row.id} ${row.detail}`.toLowerCase().includes(query));
  const active = Math.min(selected, Math.max(0, filtered.length - 1));
  const empty = mode === '$' && discover && !draftSkills ? (zh ? '正在加载技能…' : 'Loading skills…')
    : mode === '$' && draftSkills?.failed ? (zh ? '无法读取技能' : 'Could not load skills')
    : zh ? '没有匹配的内容' : 'No matches';
  useEffect(() => {
    if (!open || mode !== '/' || !commands.some(command => command.name === 'init') && !props.remote) return;
    let cancelled = false, revision = 0;
    const read = async () => {
      const request = ++revision;
      setInstructions({ mode: 'loading' });
      try {
        const next = await inspect.current?.() ?? { mode: 'unavailable' as const };
        if (!cancelled && request === revision) setInstructions(next);
      } catch {
        if (!cancelled && request === revision) setInstructions({ mode: 'unavailable' });
      }
    };
    void read();
    window.addEventListener('focus', read);
    return () => { cancelled = true; window.removeEventListener('focus', read); };
  }, [open, mode, props.scope]);
  useEffect(() => {
    const textarea = input(); if (!textarea) return;
    textarea.setAttribute('aria-autocomplete', 'list');
    textarea.setAttribute('aria-expanded', String(open));
    if (open) { textarea.setAttribute('aria-controls', menuId); if (filtered.length) textarea.setAttribute('aria-activedescendant', `${menuId}-option-${active}`); else textarea.removeAttribute('aria-activedescendant'); }
    else { textarea.removeAttribute('aria-controls'); textarea.removeAttribute('aria-activedescendant'); }
  // The toolbar persists across owners, but the editor is keyed to the composer scope.
  }, [open, active, filtered.length, menuId, props.scope]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!root.current?.contains(e.target as Node)) close(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);
  useEffect(() => { root.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [active, query, open]);
  const keyboard = (e: KeyboardEvent) => {
    if (!open || e.target !== input() || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); input()?.focus(); }
    else if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); setSelected((active + (e.key === 'ArrowDown' ? 1 : -1) + filtered.length) % Math.max(1, filtered.length)); }
    else if ((e.key === 'Enter' && !e.shiftKey && !e.repeat) || e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault(); e.stopPropagation(); if (!filtered[active]?.disabled) filtered[active]?.activate();
    }
  };
  return <div className={`composer-menu-anchor${open ? ' has-composer-menu' : ''}`} ref={root} onKeyDownCapture={keyboard}
    onFocusCapture={event => { if (event.target === input()) { readToken(); setDismissed(false); } }}
    onSelectCapture={e => { if (e.target === input()) readToken(); }}
    onClickCapture={e => { if (input()?.contains(e.target as Node)) { readToken(); setDismissed(false); } }}>
    {open && <div className="composer-discovery" data-mode={mode === '@' ? 'references' : 'commands'} id={menuId} role="listbox" aria-label={mode === '$' ? (zh ? '技能' : 'Skills') : mode === '/' ? (zh ? '操作与指令' : 'Actions and commands') : (zh ? '附件与引用' : 'Attachments and references')}>
      <div className="composer-discovery-scroll">{filtered.length ? filtered.map((row, index) => <div key={row.id}>
        {(index === 0 || filtered[index - 1].group !== row.group) && <div className="composer-discovery-group">{row.group}</div>}
        <div className="quick-option"><button type="button" id={`${menuId}-option-${index}`} role="option" data-kind={row.id.startsWith('quote:') ? 'quote' : row.keyword ? 'command' : 'action'} disabled={row.disabled} aria-selected={index === active} title={row.detail} onMouseMove={() => setSelected(index)} onMouseDown={e => e.preventDefault()} onClick={row.activate}>
          <row.Icon size={16}/><span className="composer-discovery-title">{row.title}</span>{row.keyword && <code>{row.keyword}</code>}<span className="composer-discovery-detail">{row.detail}</span>
        </button>
        {row.keyword && props.favorites && <button type="button" className="quick-star"
          aria-pressed={props.favorites.has(row.keyword)} aria-label={`${zh ? '收藏' : 'Favorite'} ${row.keyword}`}
          title={props.favorites.has(row.keyword) ? zh ? '取消收藏' : 'Remove favorite' : zh ? '加入快捷指令' : 'Add to quick commands'}
          onMouseDown={event => event.preventDefault()} onClick={() => props.favorites?.toggle(row.keyword!, row.title)}>
          <Star size={14} fill={props.favorites.has(row.keyword) ? 'currentColor' : 'none'}/>
        </button>}</div>
      </div>) : <div className="composer-discovery-empty">{empty}</div>}</div>
    </div>}
    {props.children}
  </div>;
}
