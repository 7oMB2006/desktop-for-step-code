import { FileDiff, FolderOpen, GitBranch } from 'lucide-react';
import type { TaskWorkspaceInfo } from './contracts';
import { DisclosureChevron } from './DisclosureChevron';
import './task-workspace.css';

export function TaskWorkspaceDetails({ workspace, language, disabled, onOpenFolder, onOpenChanges }: {
  workspace: TaskWorkspaceInfo;
  language: 'zh' | 'en';
  disabled: boolean;
  onOpenFolder: () => void;
  onOpenChanges: () => void;
}) {
  const zh = language === 'zh';
  return <details className="task-worktree">
    <summary><GitBranch size={14}/><span>{zh ? '任务工作区' : 'Task worktree'}</span><DisclosureChevron/></summary>
    <div className="task-worktree-content">
      <dl>
        <dt>{zh ? '目录' : 'Folder'}</dt><dd dir="ltr">{workspace.path}</dd>
        <dt>{zh ? '任务分支' : 'Assigned branch'}</dt><dd dir="ltr">{workspace.branch}</dd>
      </dl>
      <div className="task-worktree-actions">
        <button type="button" disabled={disabled} onClick={onOpenFolder}><FolderOpen size={14}/>{zh ? '打开工作区目录' : 'Open worktree folder'}</button>
        <button type="button" disabled={disabled} onClick={onOpenChanges}><FileDiff size={14}/>{zh ? '查看变更' : 'View changes'}</button>
      </div>
    </div>
  </details>;
}
