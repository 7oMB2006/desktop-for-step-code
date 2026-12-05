import { useRef } from 'react';
import { Search, X } from 'lucide-react';
import { IconButton } from './IconButton';
import './workbench.css';

export function WorkbenchSearch({ label, clearLabel, value, onChange }: {
  label: string; clearLabel: string; value: string; onChange: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return <div className="workbench-search">
    <Search size={16} aria-hidden="true"/>
    <input ref={input} type="search" aria-label={label} placeholder={label} value={value}
      onChange={event => onChange(event.target.value)}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || !value) return;
        event.preventDefault();
        event.stopPropagation();
        onChange('');
      }}/>
    {value && <IconButton title={clearLabel} onClick={() => { onChange(''); input.current?.focus(); }}><X size={14}/></IconButton>}
  </div>;
}
