import { useId, useRef } from 'react';
import { ScrollThumb } from './ConversationScrollThumb';
import { WorkbenchHeading } from './WorkbenchHeading';
import { WorkerPanel } from './WorkerPanel';
import type { DesktopBridge } from './contracts';
import type { WorkerIndex } from './worker-management';
import './worker-sidebar.css';
import './remote-access.css';
import './external-connectors.css';

export function WorkerHubIcon({ size }: { size: number }) {
  return <i className="worker-group-mark" aria-hidden="true" style={{ width: size, height: size }}/>;
}

function HeadingMark() {
  return <span className="worker-joint" aria-hidden="true"/>;
}

export function WorkerNavigationEntry({ index, language, open, onClick }: {
  index: WorkerIndex; language: string; open: boolean; onClick(): void;
}) {
  const zh = language === 'zh';
  const pending = (index.pendingAccess ?? 0) + (index.pendingProfiles ?? 0);
  const title = zh ? '天工·百工' : 'Workers';
  const hint = pending ? (zh ? `${pending} 项待审批` : `${pending} pending approvals`)
    : (zh ? '外部 Agent 派工' : 'External agent dispatch');
  return <button type="button" className="icon-button worker-entry" aria-label={title}
    aria-description={hint} data-tooltip={`${title} · ${hint}`} aria-pressed={open} onClick={onClick}>
    <WorkerHubIcon size={17}/>{pending > 0 && <i aria-hidden="true" className="update-dot"/>}
  </button>;
}

export function WorkerWorkbench({ bridge, language, index, onBack, onStorage, onModels, settingsOpen, reviewKind }: {
  onModels?: () => void; settingsOpen?: boolean;
  reviewKind?: 'access' | 'profiles';
  onStorage?: () => void;
  bridge: DesktopBridge; language: string; index: WorkerIndex; onBack(): void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const id = useId();
  const zh = language === 'zh';
  const title = zh ? '天工·百工' : 'Workers';
  return <section className="remote-access-view remote-live workbench-surface" aria-label={title}>
    <WorkbenchHeading title={title} icon={HeadingMark} className="worker-hub-heading" onBack={onBack}
      backLabel={zh ? '返回会话' : 'Back to conversation'}/>
    <div className="workbench-scroll-frame">
      <div className="remote-scroll workbench-scroll" ref={scroll} id={id}>
        <div className="remote-page workbench-column">
          <div className="remote-tab-content remote-channel-flow">
            <WorkerPanel key={index.accountBinding} initialReview={reviewKind} index={index} bridge={bridge} language={language} onStorage={onStorage} onModels={onModels} settingsOpen={settingsOpen}/>
          </div>
        </div>
      </div>
      <ScrollThumb scrollRef={scroll} scrollId={id} language={zh ? 'zh' : 'en'}
        label={zh ? '百工页面滚动' : 'Workers page scroll'} className="workbench-scroll-thumb"
        contentSelector=".remote-page" messageCount={index.rows.length}/>
    </div>
  </section>;
}
