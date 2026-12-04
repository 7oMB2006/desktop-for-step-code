import type { ButtonHTMLAttributes } from 'react';

export function IconButton({ title, tooltip = true, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  title: string; tooltip?: boolean;
}) {
  return <button type="button" className="icon-button" data-tooltip={tooltip ? title : undefined} aria-label={title} {...props}>{children}</button>;
}
