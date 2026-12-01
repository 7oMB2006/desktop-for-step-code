import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ListFilter, Tag } from 'lucide-react';
import { AppMenu } from './AppMenu';
import { DisclosureChevron } from './DisclosureChevron';
import type { SessionLabel } from './session-labels';

export function SessionLabelFilter({ labels, selected, onSelect, searchOpen, disabled, language }: {
  labels: readonly SessionLabel[]; selected: string; onSelect: (id: string) => void;
  searchOpen: boolean; disabled: boolean; language: 'zh' | 'en';
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => { if (!searchOpen || disabled) close(); }, [searchOpen, disabled, close]);
  const all = language === 'zh' ? '全部标签' : 'All labels';
  const title = language === 'zh' ? '筛选标签' : 'Filter labels';
  const icon = (label?: SessionLabel) => label
    ? label.emoji ? <span aria-hidden="true" className="session-label-emoji">{label.emoji}</span> : <Tag size={14} aria-hidden="true"/>
    : <ListFilter size={14} aria-hidden="true"/>;
  const value = labels.find(label => label.id === selected);
  const options = useMemo(() => [{ id: '', label: all, icon: icon() },
    ...labels.map(label => ({ id: label.id, label: label[language], icon: icon(label) }))], [labels, all, language]);
  return <div className="sidebar-label-filter">
    <button type="button" ref={anchor} className="sidebar-label-filter-trigger" disabled={disabled}
      aria-label={`${title}: ${value?.[language] ?? all}`} aria-haspopup="menu" aria-expanded={open && searchOpen}
      onClick={() => setOpen(previous => !previous)} onKeyDown={event => {
        if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true); }
      }}>
      {icon(value)}<span className="sidebar-label-filter-value">{value?.[language] ?? all}</span>
      <DisclosureChevron/>
    </button>
    <AppMenu anchor={anchor} open={searchOpen && open && !disabled} label={title}
      selected={selected} items={options} onSelect={onSelect} onClose={close} maxVisibleItems={5}/>
  </div>;
}
