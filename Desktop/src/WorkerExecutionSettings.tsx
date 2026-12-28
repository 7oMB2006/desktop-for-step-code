import { useCallback, useId, useRef, useState } from 'react';
import { AppMenu } from './AppMenu';
import { DisclosureChevron } from './DisclosureChevron';
import { PermissionPicker } from './PermissionPicker';
import { repairDescriptions, type ExecutionSettings } from './worker-management';

function ExecutionChoice<T extends string>({ label, items, value, change, locked }: {
  label: string; items: { id: T; label: string }[]; value: T; change(next: T): void; locked: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const selected = items.find(item => item.id === value)?.label;
  return <div className="worker-execution-choice">
    <button type="button" className="form-focus-trigger worker-execution-trigger" ref={anchor}
      disabled={locked} aria-label={`${label}: ${selected ?? ''}`} aria-haspopup="menu"
      aria-expanded={open && !locked} aria-controls={id} onClick={() => setOpen(!open)}>
      <span>{selected}</span><DisclosureChevron/>
    </button>
    <AppMenu anchor={anchor} open={open && !locked} insideDialog id={id} label={label} items={items} selected={value}
      onClose={close} onSelect={id => { const item = items.find(item => item.id === id); if (item) change(item.id); }}/>
  </div>;
}

export function WorkerExecutionSettings({ value, change, caller, zh, locked }: {
  value: ExecutionSettings; change(next: ExecutionSettings): void; caller: string; zh: boolean; locked: boolean;
}) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const patch = (fields: Partial<ExecutionSettings>) => change({ ...value, ...fields });
  const full = value.preset === 'full-access';
  const location = t('工作方式', 'Workspace');
  const reviewer = t('审批人', 'Reviewer');
  const creation = t('允许新建项目', 'Allow project creation');
  return <div className="worker-execution">
    <div className="worker-access-line"><strong>{location}</strong>
      <ExecutionChoice label={location} value={value.workspace} locked={locked} change={workspace => patch({ workspace })}
        items={[{ id: 'direct', label: t('原项目', 'Original project') }, { id: 'isolated', label: t('独立工作树', 'Separate worktree') },
          { id: 'caller', label: t(`由 ${caller} 决定`, `Let ${caller} choose`) }]}/>
    </div>
    <div className="worker-scope-note">
      <div className="worker-access-line"><strong>{t('执行权限', 'Execution permissions')}</strong>
        <div className="workbench-segmented" role="group" aria-label={t('任务类型', 'Task type')}>
          <button type="button" aria-pressed={value.readOnly} onClick={() => patch({ readOnly: true })}>{t('只读探索', 'Read only')}</button>
          <button type="button" aria-pressed={!value.readOnly} onClick={() => patch({ readOnly: false })}>{t('允许开发', 'Develop')}</button>
        </div>
      </div>
      {!value.readOnly && <div className="worker-access-line worker-permission">
        <span>{t('操作审批', 'Approval')}</span>
        <PermissionPicker supported disabled={locked} preset={value.preset} language={zh ? 'zh' : 'en'}
          descriptions={repairDescriptions(zh, value.reviewer === 'caller' ? caller : t('你', 'you'))}
          onSelect={async preset => patch({ preset })}/>
      </div>}
      {!value.readOnly && !full && <div className="worker-access-line"><span>{reviewer}</span>
        <ExecutionChoice label={reviewer} value={value.reviewer} locked={locked} change={reviewer => patch({ reviewer })}
          items={[{ id: 'local', label: t('我自己', 'Me') }, { id: 'caller', label: caller }]}/></div>}
      <small>{value.readOnly ? t('独立派工只读，不允许修改文件。', 'Independent tasks cannot modify files.')
        : value.workspace === 'isolated' ? t('仅在独立 Git 工作树开发，不自动合并。', 'Work in a separate Git worktree without automatic merge.')
        : t('可直接修改原项目文件。', 'May edit original project files directly.')}
        {!value.readOnly && full && t('修复免审，不开放任意命令。', ' Repairs need no review. No arbitrary commands.')}</small>
    </div>
    <div className="worker-access-line"><strong>{creation}</strong>
      <button type="button" role="switch" className={`cap-switch${value.createProjects ? ' on' : ''}`}
        aria-label={creation} aria-checked={value.createProjects} onClick={() => patch({ createProjects: !value.createProjects })}><span/></button>
    </div>
  </div>;
}
