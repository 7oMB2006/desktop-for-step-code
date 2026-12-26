import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export function TimelineNote({ icon: Icon, label, children, className, index, changeId }: {
  icon: LucideIcon; label: string; children?: ReactNode; className: string; index?: number; changeId?: string;
}) {
  return <div className={`client-event-note timeline-note ${className}`} role="note"
    data-message-index={index} data-model-change-id={changeId}>
    <div className="timeline-note-body">
      <strong><Icon size={14} strokeWidth={1.8} aria-hidden="true"/>{label}</strong>
      {children}
    </div>
  </div>;
}
