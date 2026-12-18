import { cloneElement, type ReactElement } from 'react';

type Props = {
  children: ReactElement<{ className?: string }>;
  active?: boolean;
  variant?: 'surface' | 'content';
};

// Keep the original control as the focus target and direct layout child.
export function AttentionHighlight({ children, active = true, variant = 'surface' }: Props) {
  if (!active) return children;
  return cloneElement(children, {
    className: [children.props.className, 'attention-highlight', variant === 'content' && 'attention-content']
      .filter(Boolean).join(' '),
  });
}
