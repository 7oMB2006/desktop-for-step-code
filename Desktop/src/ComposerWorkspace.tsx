import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { ArrowLeft, FolderOpen, GitBranch, GitCommitHorizontal, GitFork } from 'lucide-react';
import { AppMenu } from './AppMenu';
import { ComposerReferenceChip } from './ComposerContextBar';
import type { DraftWorkspaceChoices, DraftWorkspaceTarget } from './contracts';
import { DisclosureChevron } from './DisclosureChevron';

export function ComposerWorkspace({ language, branch, option, disabled, onInspect }: {
  language: 'zh' | 'en';
  branch?: string | null;
  option?: {
    isolated: boolean;
    target?: DraftWorkspaceTarget;
    onChange: (isolated: boolean, target?: DraftWorkspaceTarget) => void;
    choices: () => Promise<DraftWorkspaceChoices>;
    onError: (message: string) => void;
  };
  disabled: boolean;
  onInspect: () => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const baseAnchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const existingMenuId = `${id}-existing`;
  const baseMenuId = `${id}-base`;
  const [menu, setMenu] = useState<'mode' | 'existing' | 'base'>();
  const [choices, setChoices] = useState<DraftWorkspaceChoices>();
  const [failed, setFailed] = useState(false);
  const closeMode = useCallback(() => setMenu(value => value === 'mode' ? undefined : value), []);
  const closeExisting = useCallback(() => setMenu(value => value === 'existing' ? undefined : value), []);
  const closeBase = useCallback(() => setMenu(value => value === 'base' ? undefined : value), []);
  const zh = language === 'zh';
  const existing = option?.target?.kind === 'existing' ? option.target : undefined;
  const base = option?.target?.kind === 'base' ? option.target : undefined;
  const isolated = Boolean(option?.isolated);
  const showMode = Boolean(option && !disabled && menu === 'mode');
  const showExisting = Boolean(option && !disabled && menu === 'existing');
  const showBase = Boolean(isolated && !disabled && menu === 'base');
  const choosing = showExisting || showBase;
  const loadChoices = useEffectEvent(async () => option!.choices());
  const reportFailure = useEffectEvent((error: unknown) => option?.onError(error instanceof Error ? error.message : String(error)));
  useEffect(() => {
    if (!choosing) return;
    let stale = false;
    loadChoices().then(value => {
      if (!stale) setChoices(value);
    }, error => {
      if (stale) return;
      setFailed(true);
      reportFailure(error);
    });
    return () => { stale = true; };
  }, [choosing]);

  const openChoices = (next: 'existing' | 'base') => {
    setChoices(undefined);
    setFailed(false);
    setMenu(next);
  };
  const items = [
    { id: 'current', label: zh ? '当前工作区' : 'Current workspace', icon: <FolderOpen size={14}/> },
    { id: 'isolated', label: zh ? '独立工作区' : 'Isolated worktree', icon: <GitFork size={14}/> },
    { id: 'existing', label: zh ? '已有工作树' : 'Existing worktree', icon: <GitBranch size={14}/> },
  ];
  const selected = items[existing ? 2 : isolated ? 1 : 0];
  const name = existing?.branch ?? base?.name ?? branch ?? (zh ? '游离 HEAD' : 'Detached HEAD');
  const currentCommit = zh ? '当前提交' : 'Current commit';
  const baseLabel = zh ? '选择起点' : 'Choose worktree base';
  const existingLabel = zh ? '选择已有工作树' : 'Choose existing worktree';
  const choicesStatus = failed ? (zh ? '无法读取工作树或分支' : 'Could not load worktrees or branches')
    : (zh ? '正在读取…' : 'Loading…');
  const existingItems = [
    ...(choices?.worktrees.map((value, index) => ({
      id: `worktree-${index}`, label: `${value.branch} · ${value.path}`, icon: <GitBranch size={14}/>,
    })) ?? []),
    ...(!choices?.worktrees.length ? [{
      id: 'status', disabled: true,
      label: choices ? (zh ? '没有可用的已有工作树。DFSC 管理的工作树请从原任务会话打开。'
        : 'No existing worktrees available. Open DFSC-managed worktrees from their original task conversation.') : choicesStatus,
    }] : []),
    { id: 'back', label: zh ? '返回工作区选项' : 'Back to workspace options', icon: <ArrowLeft size={14}/> },
  ];
  const baseItems = [
    { id: 'current', label: currentCommit, icon: <GitCommitHorizontal size={14}/> },
    ...(choices?.branches.map((value, index) => ({
      id: `branch-${index}`, label: value.name, icon: <GitBranch size={14}/>,
    })) ?? []),
    ...(!choices?.branches.length ? [{
      id: 'status', disabled: true,
      label: choices ? (zh ? '没有本地分支' : 'No local branches') : choicesStatus,
    }] : []),
  ];
  const selectedWorktree = existing && choices?.worktrees.findIndex(value => value.identity === existing.identity);
  const selectedBranch = base && choices?.branches.findIndex(value => value.name === base.name && value.sha === base.sha);
  return <div className="composer-workspace">
    {option && <>
      <ComposerReferenceChip>
      <button type="button" className="composer-workspace-mode" ref={anchor} disabled={disabled} aria-haspopup="menu"
        aria-expanded={showMode || showExisting} aria-controls={showExisting ? existingMenuId : id}
        aria-describedby={isolated ? 'composer-worktree-note' : undefined}
        aria-description={existing ? `${name} · ${existing.path}` : undefined}
        title={existing ? `${name} · ${existing.path}` : selected.label}
        onClick={() => setMenu(value => value === 'mode' || value === 'existing' ? undefined : 'mode')}>
        {selected.icon}<span>{selected.label}</span><DisclosureChevron/>
      </button>
      </ComposerReferenceChip>
      <AppMenu placement="top-start" anchor={anchor} id={id} open={showMode} label={zh ? '工作区' : 'Workspace'}
        items={items} selected={selected.id} onClose={closeMode} onSelect={value => {
          if (disabled) return;
          if (value === 'existing') openChoices('existing');
          else if (value !== selected.id) option.onChange(value === 'isolated');
        }}/>
      <AppMenu placement="top-start" anchor={anchor} id={existingMenuId} open={showExisting} label={existingLabel} items={existingItems}
        selected={selectedWorktree !== undefined && selectedWorktree >= 0 ? `worktree-${selectedWorktree}` : undefined}
        onClose={closeExisting} onSelect={value => {
          if (disabled) return;
          if (value === 'back') { setMenu('mode'); return; }
          const target = choices?.worktrees[Number(value.slice('worktree-'.length))];
          if (target) option.onChange(false, { kind: 'existing', ...target });
        }}/>
    </>}
    {(existing || isolated || branch !== undefined) && <ComposerReferenceChip>
    {existing ? <span className="composer-workspace-target" title={`${name} · ${existing.path}`}>
      <GitBranch size={14}/><span><bdi>{name}</bdi></span>
    </span> : isolated ? <>
      <button type="button" className="composer-workspace-base" ref={baseAnchor} disabled={disabled} aria-haspopup="true"
        aria-expanded={showBase} aria-controls={baseMenuId} aria-label={baseLabel}
        aria-description={base?.name ?? currentCommit}
        title={`${baseLabel} · ${base?.name ?? currentCommit}`}
        onClick={() => showBase ? closeBase() : openChoices('base')}>
        <GitBranch size={14}/><span>{zh ? '基于 ' : 'From '}<bdi>{name}</bdi></span><DisclosureChevron/>
      </button>
      <AppMenu placement="top-start" anchor={baseAnchor} id={baseMenuId} open={showBase} label={baseLabel} items={baseItems}
        selected={base ? selectedBranch !== undefined && selectedBranch >= 0 ? `branch-${selectedBranch}` : undefined : 'current'}
        onClose={closeBase} onSelect={value => {
          if (disabled) return;
          if (value === 'current') { if (base) option?.onChange(true); return; }
          const target = choices?.branches[Number(value.slice('branch-'.length))];
          if (target) option?.onChange(true, { kind: 'base', ...target });
        }}/>
    </> : <button type="button" disabled={disabled} onClick={onInspect}
      title={`${zh ? 'Git 工作台' : 'Git workbench'} · ${name}`}>
      <GitBranch size={14}/><span><bdi>{name}</bdi></span>
    </button>}
    </ComposerReferenceChip>}
  </div>;
}
