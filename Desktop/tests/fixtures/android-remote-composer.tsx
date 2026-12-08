import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ClipboardList, CircleHelp, ListChecks, Monitor, Moon, Radio, ShieldCheck, Smartphone, Sun, Unplug } from 'lucide-react';
import { AndroidRemote } from '../../android-remote/Workbench';
import { useAndroidPreferences } from '../../android-remote/preferences';
import type { Demonstration } from '../../android-remote/transport';
import type { Message, PendingMessage } from '../../src/contracts';
import { QueuePreview } from '../../src/QueuePreview';
import { LiveTurnChanges } from '../../src/LiveTurnChanges';
import { createPreview, examples, language, params, t } from './android-remote-preview-data';

const preview = createPreview();
const demo: Demonstration = {
  initialChat: params.get('chat') === 'new' ? 'new:desktop' : params.get('chat') === 'media' ? 'conversation-media' : 'reading-position',
  models: [
    { id: 'step-5-preview', name: 'step-5-preview', provider: 'step', providerName: 'StepFun',
      thinkingLevels: ['low', 'medium', 'high', 'xhigh'], input: ['text', 'image'], contextWindow: 128000, maxTokens: 16384 },
    { id: 'step-4', name: 'step-4', provider: 'step', providerName: 'StepFun', thinkingLevels: ['off', 'medium', 'high'], input: ['text', 'image'] },
    { id: 'workspace-assistant', name: 'Workspace Assistant', provider: 'desktop-custom-preview',
      providerName: t('自定义示例', 'Sample provider'), thinkingLevels: ['low', 'high'], input: ['text'] },
  ],
};

const full = params.get('context') === 'full';
const scenario = examples['reading-position'];
const annotated = t('那把验证点也写下来吧。', 'Write down the checks too.');
const queue: PendingMessage[] = [
  { id: 'restore-keyboard', message: t('把键盘弹出后的恢复位置也测一下。', 'Also test reading-position restore with the keyboard open.'), attachmentCount: 0, version: 0 },
  { id: 'check-theme', message: t('深色主题分别截一张。', 'Capture the dark theme as well.'), attachmentCount: 0, version: 0 },
];
const sampleEdits: Message[] = (scenario.inspector.changes?.files ?? []).flatMap((file, i) => [
  { role: 'assistant', content: [{ type: 'toolCall', id: `edit-${i}`, name: 'edit', arguments: { path: file.path } }] },
  { role: 'toolResult', content: 'Applied', toolCallId: `edit-${i}`, details: {
    patch: `--- ${file.path}\n+++ ${file.path}\n${file.edits[0].rows.map(row =>
      row.kind === 'hunk' ? row.text : `${row.kind === 'add' ? '+' : '-'}${row.text}`).join('\n')}\n`,
  } },
]);
const keep = () => {};

function Preview() {
  const theme = params.get('theme');
  const prefs = useAndroidPreferences(theme === 'light' || theme === 'dark' ? theme : undefined);
  const [wide, setWide] = useState(() => params.get('layout') === 'wide');
  const [queued, setQueued] = useState(queue);
  const demoAction = t('示例操作', 'Preview scenarios');
  const layout = t('宽屏布局', 'Wide layout');
  return <div className="android-composer-preview" data-wide={wide}>
    <header className="android-preview-toolbar">
      <div className="android-preview-title"><Smartphone size={17}/><h1>Android Remote</h1><small>{t('示例数据', 'Sample data')}</small></div>
      <div className="android-preview-demo-actions" role="group" aria-label={demoAction}>
        {( [
          [ShieldCheck, t('模拟权限审批', 'Simulate approval'), () => preview.takeover('permission')],
          [CircleHelp, t('模拟结构化提问', 'Simulate question'), () => preview.takeover('question')],
          [ClipboardList, t('模拟计划审批', 'Simulate Plan review'), () => preview.takeover('plan')],
          [Radio, t('模拟未确认回执', 'Simulate unconfirmed receipt'), () => preview.takeover('unknown')],
          [Unplug, t('模拟断线', 'Simulate disconnection'), preview.offline],
          [ListChecks, full ? t('还原普通上下文行', 'Reset the context row') : t('拉满上下文行', 'Fill the context row'), () => {
            const url = new URL(location.href);
            url.searchParams.set('chat', 'existing');
            if (full) url.searchParams.delete('context'); else url.searchParams.set('context', 'full');
            location.assign(url.href);
          }],
        ] as const).map(([Icon, label, action]) => <button type="button" className="icon-button" key={label}
          aria-label={label} data-tooltip={label} onClick={action}><Icon size={15}/></button>)}
        <button type="button" className="icon-button" aria-label={layout} aria-pressed={wide} data-tooltip={layout}
          onClick={() => setWide(value => !value)}><Monitor size={16}/></button>
        <button type="button" className="icon-button" aria-label={t('切换主题', 'Toggle theme')}
          data-tooltip={t('切换主题', 'Toggle theme')} onClick={() => prefs.update({ theme: prefs.dark ? 'light' : 'dark' })}>
          {prefs.dark ? <Sun size={16}/> : <Moon size={16}/>}
        </button>
      </div>
    </header>
    <AndroidRemote transport={preview.transport} prefs={prefs} demo={!full ? demo : { ...demo, context: {
      sessionId: 'reading-position',
      reading: { position: 0, prefix: scenario.question.slice(0, 40), offset: 16 },
      quotes: [scenario.question, annotated].map((text, i) => ({
        id: `context-${i}`, messageIndex: i * 2, role: 'user', startOffset: 0, endOffset: text.length, text, markdown: text,
        ...(i ? { annotation: t('在开始改动前补齐验证点。', 'Record the checks before making changes.') } : {}),
      })),
      queue: queued.length ? <QueuePreview messages={queued} language={language} connected disabled={false} onOpenChange={keep}
        onAction={async (action, item, text) => setQueued(previous => action === 'queue_edit'
          ? previous.map(row => row.id === item.id ? { ...row, message: text ?? row.message, version: row.version + 1 } : row)
          : previous.filter(row => row.id !== item.id))}/> : undefined,
      changes: <LiveTurnChanges messages={sampleEdits} busy language={language} docked={queued.length > 0}/>,
    } }}/>
  </div>;
}

createRoot(document.getElementById('root')!).render(<Preview/>);
