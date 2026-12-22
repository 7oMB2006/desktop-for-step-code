import type { ComponentType, ReactNode, Ref } from 'react';
import { ArrowLeft } from 'lucide-react';
import { IconButton } from './IconButton';
import './workbench.css';

export function WorkbenchHeading({ title, headingRef, icon: Icon, breadcrumb, badge, backLabel, onBack,
  list = true, className = '', children }: {
  title: ReactNode; headingRef?: Ref<HTMLHeadingElement>; icon?: ComponentType<{ size: number }>; breadcrumb?: string;
  badge?: ReactNode; backLabel: string; onBack?: () => void; list?: boolean; className?: string; children?: ReactNode;
}) {
  return <header className={`workbench-heading workbench-column ${className}`.trim()} data-list={list}>
    <div className="workbench-title">
      {onBack && <IconButton title={backLabel} onClick={onBack}><ArrowLeft size={17}/></IconButton>}
      {Icon && <Icon size={20} aria-hidden="true"/>}
      {breadcrumb && <span className="workbench-breadcrumb">{breadcrumb}</span>}
      <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h1>
      {badge}
    </div>
    {children}
  </header>;
}
