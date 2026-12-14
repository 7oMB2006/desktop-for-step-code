import { memo, useId, useMemo, useState, type ReactNode } from 'react';
import { Check, CircleAlert, Wrench } from 'lucide-react';
import { MessageActions, RemoteMarkdownImage, Text, UserMessageActions, UserText } from '../src/ConversationMessages';
import type { OpenConversationImage } from '../src/ConversationMedia';
import { DisclosureChevron } from '../src/DisclosureChevron';
import { ProcessRowLabel } from '../src/ProcessRowLabel';
import type { WebRemoteImage, WebRemoteMessage, WebRemoteTool } from '../src/web-remote';

const labels = {
  zh: { read: '读取文件', write: '写入文件', edit: '修改文件', command: '命令执行',
    search: '搜索内容', folder: '查看目录', web: '访问网页', other: '调用工具' },
  en: { read: 'Read file', write: 'Write file', edit: 'Edit file', command: 'Run command',
    search: 'Search content', folder: 'List folder', web: 'Visit page', other: 'Run tool' },
};
const states = {
  zh: { running: '进行中', done: '已返回', failed: '失败', unknown: '未确认' },
  en: { running: 'Running', done: 'Returned', failed: 'Failed', unknown: 'Unconfirmed' },
};
const ignore = () => {};

function Tools({ items, language }: { items: WebRemoteTool[]; language: 'zh' | 'en' }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const running = items.some(item => item.state === 'running');
  const failed = items.some(item => item.state === 'failed');
  const allDone = items.every(item => item.state === 'done');
  const status = failed ? 'failed' : running ? 'running' : allDone ? 'done' : 'unknown';
  const label = items.length === 1 ? `${labels[language][items[0].kind]} · ${states[language][items[0].state]}`
    : `${items.length} ${language === 'zh' ? '项工具操作' : 'tool operations'} · ${states[language][status]}`;
  return <section className="process-tool-group web-tools" data-failed={failed}>
    <button className="tool-group-trigger" type="button" aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(value => !value)}>
      {failed ? <CircleAlert size={14}/> : allDone ? <Check size={14}/> : <Wrench size={14}/>}
      <ProcessRowLabel label={label} running={running}/>
      <span className="tool-group-chevron"><DisclosureChevron/></span>
    </button>
    <div id={id} className={`tool-group-disclosure${open ? ' is-expanded' : ''}`} inert={!open} aria-hidden={!open}>
      <div><ul>{items.map((item, index) => <li key={index}><span>{labels[language][item.kind]}</span><small>{states[language][item.state]}</small></li>)}</ul></div>
    </div>
  </section>;
}

export type WebMessageMedia = {
  openImage: OpenConversationImage;
  renderImage(image: WebRemoteImage, alt?: string): ReactNode;
  outputs?: ReactNode;
};

export const WebMessage = memo(function WebMessage({ message, streaming, onError, references, keyboardAccess, media, language = 'zh' }: {
  message: WebRemoteMessage; streaming: boolean; onError(message: string): void;
  references?: ReactNode; keyboardAccess?: boolean; language?: 'zh' | 'en'; media?: WebMessageMedia;
}) {
  const zh = language === 'zh';
  const renderMarkdownImage = useMemo(() => media && ((reference?: string, alt?: string) => {
    const image = reference && message.images?.find(image => image.reference === reference);
    return image ? media.renderImage(image, alt) : alt;
  }), [media, message.images]);
  const attached = media && message.images?.filter(image => !image.reference).map((image, index) =>
    <div key={`${image.id}-${index}`} className="response-media">{media.renderImage(image)}</div>);
  const shared = { language, openImage: media?.openImage ?? ignore, onError };
  const footer = { text: message.text, timestamp: message.timestamp, language: shared.language, onError };
  if (message.role === 'user') return <RemoteMarkdownImage.Provider value={renderMarkdownImage}>
    <div className="message-body" tabIndex={keyboardAccess ? 0 : undefined}>
      {references}{message.text && <UserText text={message.text} {...shared}/>}{attached}
    </div>
    {message.truncated && <p className="web-reader-status">{zh ? '内容超出远程阅读上限。' : 'This message exceeds the remote reading limit.'}</p>}
    <UserMessageActions {...footer}/>
  </RemoteMarkdownImage.Provider>;
  return <RemoteMarkdownImage.Provider value={renderMarkdownImage}>
    <div className="message-body response-content" tabIndex={keyboardAccess ? 0 : undefined}>
      {message.parts ? message.parts.map((part, index) => part.type === 'text'
        ? <div className="response-text" key={index}><Text text={part.text} streaming={streaming} {...shared}/></div>
        : <Tools key={index} items={part.items} language={language}/>)
        : <div className="response-text"><Text text={message.text} streaming={streaming} {...shared}/></div>}
      {attached}
    </div>
    {message.truncated && <p className="web-reader-status">{zh ? '部分内容未展示，完整记录请在 Desktop 查看。' : 'Open Desktop to read the full reply.'}</p>}
    {!streaming && media?.outputs}
    {message.text && !streaming && <MessageActions {...footer}/>}
  </RemoteMarkdownImage.Provider>;
});
