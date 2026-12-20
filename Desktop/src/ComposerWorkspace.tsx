import { useCallback, useId, useRef, useState } from 'react';
import { FolderOpen, GitBranch, GitFork } from 'lucide-react';
import { AppMenu } from './AppMenu';
import { DisclosureChevron } from './DisclosureChevron';

export function ComposerWorkspace({ language, branch, option, disabled, onInspect }: {
  language: 'zh' | 'en';
  branch?: string | null;
  option?: { isolated: boolean; onChange: (isolated: boolean) => void };
  disabled: boolean;
  onInspect: () => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const zh = language === 'zh';
  const label = zh ? '工作区' : 'Workspace';
  const items = [
    { id: 'current', label: zh ? '当前工作区' : 'Current workspace', icon: <FolderOpen size={14}/> },
    { id: 'isolated', label: zh ? '独立工作区' : 'Isolated worktree', icon: <GitFork size={14}/> },
  ];
  const selected = items[option?.isolated ? 1 : 0];
  const name = branch ?? (zh ? '游离 HEAD' : 'Detached HEAD');
  return <div className="composer-workspace">
    {option && <>
      <button type="button" ref={anchor} disabled={disabled} aria-haspopup="menu" aria-expanded={open}
        aria-controls={id} aria-describedby={option.isolated ? 'composer-worktree-note' : undefined}
        onClick={() => setOpen(value => !value)}>
        {selected.icon}<span>{selected.label}</span><DisclosureChevron/>
      </button>
      <AppMenu placement="top-start" anchor={anchor} id={id} open={open && !disabled} label={label} items={items} selected={selected.id}
        onClose={close} onSelect={value => { if (!disabled && value !== selected.id) option.onChange(value === 'isolated'); }}/>
    </>}
    {branch !== undefined && <button type="button" disabled={disabled} onClick={onInspect}
      title={`${zh ? 'Git 工作台' : 'Git workbench'} · ${name}`}>
      <GitBranch size={14}/><span>{option?.isolated && (zh ? '基于 ' : 'From ')}<bdi>{name}</bdi></span>
    </button>}
  </div>;
}
