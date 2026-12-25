import type { ComponentPropsWithoutRef, ReactNode, RefObject } from 'react';
import { ConversationMarkers, type ConversationTurn } from './ConversationNavigation';
import { ConversationScrollThumb } from './ConversationScrollThumb';
import { scrollKeyIntent, type ScrollIntent } from './conversation-scroll';
import { IconButton } from './IconButton';
import { ComposerActionIcon } from './ComposerActionIcon';

type ShellProps = ComponentPropsWithoutRef<'div'> & {
  scroll: RefObject<HTMLDivElement | null>; touchY: RefObject<number | undefined>;
  turns?: ConversationTurn[]; language: 'zh' | 'en'; mini?: boolean;
  sessionId?: string; messageCount: number; onIntent: (intent: ScrollIntent) => void;
};

export function ConversationShell({ scroll, touchY, turns, language, mini, sessionId, messageCount, onIntent, children, ...handlers }: ShellProps) {
  return <div className="conversation-shell" {...handlers}
    onWheelCapture={event => {
      if ((event.target as HTMLElement).closest('.thinking-scroll')) return;
      if (!event.ctrlKey && event.deltaY) onIntent(event.deltaY < 0 ? 'backward' : 'forward');
    }}
    onKeyDown={event => {
      if (event.defaultPrevented || (event.target as HTMLElement).closest('.thinking-scroll, input, textarea, select, [contenteditable="true"]')) return;
      if (event.key === ' ' && (event.target as HTMLElement).closest('button, summary, a')) return;
      const intent = scrollKeyIntent(event);
      if (intent) onIntent(intent);
    }}
    onTouchStart={event => { touchY.current = event.touches[0]?.clientY; }}
    onTouchMove={event => {
      if ((event.target as HTMLElement).closest('.thinking-scroll')) return;
      const y = event.touches[0]?.clientY;
      if (y !== undefined && touchY.current !== undefined && Math.abs(y - touchY.current) > 2) {
        onIntent(y > touchY.current ? 'backward' : 'forward');
        touchY.current = y;
      }
    }}
    onTouchEnd={() => { touchY.current = undefined; }}
    onTouchCancel={() => { touchY.current = undefined; }}>
    {children}
    {turns && <ConversationMarkers scrollRef={scroll} turns={turns} language={language} onNavigate={() => onIntent('backward')}/>}
    {mini && <ConversationScrollThumb scrollRef={scroll} language={language}
      sessionId={sessionId} messageCount={messageCount} onScrollIntent={onIntent}/>}
  </div>;
}

export function ComposerFrame({ children, covered, pending, busy, approvals }: {
  children: ReactNode; covered: boolean; pending?: boolean; busy?: boolean; approvals: ReactNode;
}) {
  return <div className={`composer-wrap${pending ? ' session-navigation-pending' : ''}`} aria-busy={busy}>
    <div className="composer-underlay" inert={covered}>{children}</div>
    {approvals}
  </div>;
}

export function ComposerAction({ mode, ...props }: ComponentPropsWithoutRef<typeof IconButton> & { mode: string }) {
  return <IconButton {...props} className="composer-action-button" data-action={mode}>
    <ComposerActionIcon stop={mode === 'stop' || mode === 'cancel'}/>
  </IconButton>;
}
