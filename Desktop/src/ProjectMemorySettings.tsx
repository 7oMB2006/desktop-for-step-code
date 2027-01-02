import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { DisclosureChevron } from './DisclosureChevron';
import { DisclosureSelect } from './DisclosureSelect';
import { RoutePicker, type PickerProps } from './ModelRoutingSettings';
import { useAnimatedDisclosure } from './useAnimatedDisclosure';
import { memoryKinds, memoryLimits, personalChoices, type ManagedMemory, type MemoryEdit, type MemoryFact,
  type MemoryKind, type MemoryView, type ProjectMemoryBridge } from './project-memory';
import './project-memory.css';

type Localize = (zh: string, en: string) => string;
type Action = { type: 'edit' | 'delete'; entry: ManagedMemory } | { type: 'clear' | 'consent' | 'conversation' };
type DialogProps = { busy: boolean; error: string; save: (edit: MemoryEdit) => void; close: () => void; t: Localize };
const date = (time: number, t: Localize) => new Date(time).toLocaleDateString(t('zh-CN', 'en-US'));
const category = (kind: MemoryKind, t: Localize) => ({
  decision: t('决定', 'Decision'), preference: t('偏好', 'Preference'), lesson: t('经验', 'Lesson'),
})[kind];
const translate = (text: string, t: Localize) => t(text, ({
  回复语言: 'Reply language', 回复详略: 'Reply length', 回复格式: 'Reply format',
  中文: 'Chinese', 英文: 'English', 简洁: 'Concise', 详细: 'Detailed', 分点: 'Bullets', 段落: 'Paragraphs',
} as Record<string, string>)[text] ?? text);

function problem(error: unknown, t: Localize) {
  const code = /memory:(\w+)/u.exec(String(error))?.[1];
  if (code === 'duplicate') return t('已有同名记忆，请更换标题。', 'This title already exists. Choose another.');
  if (code === 'sensitive') return t('未保存，请检查是否包含凭据、不可见字符或授权指令。', 'Not saved. Check for secrets, hidden characters or permission instructions.');
  if (code === 'conflict') return t('记忆已更新，请刷新后核对。', 'Memory has changed. Refresh to review the latest version.');
  if (code === 'changed') return t('账户、会话或模型已更改，请刷新。', 'Account, conversation or model changed. Refresh to continue.');
  if (code === 'invalid') return t('请检查标题、内容和适用条件。', 'Check the title, details and conditions.');
  return t('无法访问本机记忆，聊天仍可继续。', 'Local memory is unavailable. Chat can continue.');
}

function MemoryDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="memory-dialog" aria-labelledby="memory-dialog-title"
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
    onCancel={event => { event.preventDefault(); close(); }}>
    <h2 id="memory-dialog-title">{title}</h2>
    {children}
  </dialog>;
}

function Consent({ data, conversation, busy, error, save, close, t, ...favorites }: DialogProps & PickerProps & {
  data: MemoryView; conversation: boolean;
}) {
  const destinations = [...new Map(data.models.map(model => [model.source, model])).values()];
  const current = data.models.find(model => model.ref === data.currentModel);
  const enabled = data.policy.sources.length > 0;
  const [sources, setSources] = useState(() => enabled
    ? data.policy.sources.filter(source => destinations.some(model => model.source === source)) : current ? [current.source] : []);
  const [learn, setLearn] = useState(conversation && current?.conversationRef || data.policy.learn);
  const learners = data.models.filter(item => item.learningDestination);
  const model = learners.find(item => item.ref === learn || item.conversationRef === learn);
  const natural = !!model && model.conversationRef === learn;
  const choices: Record<string, string> = { local: t('仅在本机整理', 'Local only') };
  const offer = natural ? model : current;
  if (offer?.conversationRef && (natural || sources.includes(offer.source)))
    choices[offer.conversationRef] = t(`日常对话 · ${offer.name}`, `Conversation · ${offer.name}`);
  const local = learn === 'local';
  return <MemoryDialog title={enabled ? t('记忆与隐私', 'Memory and privacy') : t('开启记忆', 'Enable memory')} close={close}>
    <p>{t('从新对话内容中自动记录明确的约定，明文保存在这台设备。回复偏好可跨项目使用，项目约定只在同一项目及关联工作树间共享。',
      'Explicit choices in new messages are saved automatically in plain text on this device. Reply preferences apply across projects. Project decisions stay within the project and its linked worktrees.')}</p>
    {!enabled && <p>{t('记忆可能有误或过时。你可以在「管理记忆」中修改或删除。',
      'Memories may be incorrect or outdated. You can edit or delete them in Manage memories.')}</p>}
    {!enabled && current ? <p><strong>{current.providerName}</strong><br/>{current.destination}</p> : <fieldset className="memory-destinations">
      <legend>{t('允许使用记忆的聊天服务', 'Chat services allowed to use memory')}</legend>
      {destinations.map(({ source, providerName, destination }) => <label key={source} className="checkbox">
        <input type="checkbox" checked={sources.includes(source)} disabled={busy}
          onChange={e => setSources(e.target.checked ? [...sources, source] : sources.filter(value => value !== source))}/>
        <span>{providerName}{source === current?.source && t('（当前）', ' (current)')}<small>{destination}</small></span>
      </label>)}
    </fieldset>}
    <p>{!enabled && current
      ? t('相关记忆会随提问发给此服务的聊天模型，计入正常用量。只在本机整理，不另发模型请求。',
        'Relevant memories go to chat models on this service and count toward normal usage. Learning runs locally without extra model requests.')
      : t('相关记忆会随提问发给所选服务的聊天模型，计入正常用量。关闭后保留已存记忆。',
        'Relevant memories are sent to chat models on these services and count toward normal usage. Turning memory off keeps saved entries.')}</p>
    {enabled && <>
    <div className="memory-route">
      <span>{t('后台整理', 'Background learning')}</span>
      <RoutePicker {...favorites} label={t('后台整理', 'Background learning')} value={!local && !model ? t('原整理模型', 'Previous model') : learn}
        resources={learners} choices={choices}
        language={t('zh', 'en') as 'zh' | 'en'} onChange={setLearn}/>
    </div>
    {local ? <p>{t('明确说出的偏好和项目约定保存在本机，不另发请求。',
      'Explicit preferences and project decisions are saved locally. No extra requests.')}</p>
      : model ? <>
        <p><strong>{model.providerName} / {model.model}</strong><br/>{model.learningDestination}</p>
        {natural ? <>
          <p>{t('项目对话成功后，即使没说“记住”，也可能将你本轮的整条消息再次发给上面的聊天模型。不会附上其他对话、助手回复或工具输出。',
            'After a successful project turn, your entire message may be sent again to this chat model, even without “remember”. No other messages, replies or tool output are included.')}</p>
          <p>{t(`模型判断为长期约定时，原文自动保存在本机。换模型后暂停此整理。每小时最多 ${memoryLimits.requestsPerHour} 次，可能额外计费。`,
            `Messages identified as lasting decisions are saved verbatim on this device. Switching models pauses this mode. Up to ${memoryLimits.requestsPerHour} extra requests per hour. Charges may apply.`)}</p>
          {!sources.includes(model.source) && <p role="alert">{t('请允许此聊天服务或改为仅在本机整理。',
            'Allow this chat service or select Local only.')}</p>}
        </> : <p>{t(`只整理明确约定。对话成功后，允许发送本轮输入，确认上一轮提议时还会附上紧邻的一问一答。整理结果自动生效。每小时最多 ${memoryLimits.requestsPerHour} 次，可能额外计费。`,
          `Explicit decisions only. After successful turns, send your message and, for confirmations, the preceding exchange. Results apply automatically. Up to ${memoryLimits.requestsPerHour} additional requests per hour. Charges may apply.`)}</p>}
      </> : <p role="alert">{t('原模型已失效，请重新选择。', 'Previous model unavailable. Choose a new option.')}</p>}
    </>}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" autoFocus disabled={busy} onClick={close}>{t('取消', 'Cancel')}</button>
      <button type="button" className="primary" disabled={busy || !sources.length || !local && !model || natural && !sources.includes(model.source)}
        onClick={() => save({ action: 'policy', policy: { sources, learn } })}>
        {natural ? t('允许整理日常对话', 'Allow conversation learning')
          : model ? t('允许后台整理', 'Allow background learning') : enabled ? t('保存', 'Save') : t('开启记忆', 'Enable memory')}
      </button></footer>
  </MemoryDialog>;
}

function EditMemory({ entry, busy, error, save, close, t }: DialogProps & { entry: ManagedMemory }) {
  const [value, setValue] = useState<MemoryFact>(() => ({
    title: entry.title, fact: entry.fact, kind: entry.kind, when: entry.when,
  }));
  const [days, setDays] = useState<0 | 30 | 90>(() => !entry.expires ? 0
    : entry.expires - entry.updated <= 30 * 86400000 ? 30 : 90);
  const [discard, setDiscard] = useState(false);
  const [dirty, setDirty] = useState(false);
  const cancel = () => { if (!busy) dirty && !discard ? setDiscard(true) : close(); };
  return <MemoryDialog title={t('编辑记忆', 'Edit memory')} close={cancel}>
    <form onChange={() => { setDirty(true); setDiscard(false); }} onSubmit={event => {
      event.preventDefault();
      if (!busy && !discard) save({ action: 'save', id: entry.id, target: entry.target, value, days });
    }}>
      {entry.personal ? <label>{translate(entry.title, t)}
        <DisclosureSelect value={value.fact} onChange={e => setValue({ ...value, fact: e.target.value })}>
          {personalChoices[entry.personal].map(choice => <option key={choice} value={choice}>{translate(choice, t)}</option>)}
        </DisclosureSelect></label> : <>
        <label>{t('标题', 'Title')}<input autoFocus required maxLength={memoryLimits.title} value={value.title}
          onChange={e => setValue({ ...value, title: e.target.value })}/></label>
        <label>{t('内容', 'Details')}<textarea rows={4} required maxLength={memoryLimits.fact} value={value.fact}
          onChange={e => setValue({ ...value, fact: e.target.value })}/></label>
        <label>{t('适用条件（可选）', 'When it applies (optional)')}<input maxLength={memoryLimits.when} value={value.when}
          onChange={e => setValue({ ...value, when: e.target.value })}/></label>
      </>}
      <div className="memory-pair">
        {!entry.personal && <label>{t('类型', 'Type')}<DisclosureSelect value={value.kind} onChange={e => setValue({ ...value, kind: e.target.value as MemoryKind })}>
          {memoryKinds.map(kind => <option key={kind} value={kind}>{category(kind, t)}</option>)}
        </DisclosureSelect></label>}
        <label>{t('保存后有效期', 'Valid after saving')}<DisclosureSelect value={days} onChange={e => setDays(Number(e.target.value) as 0 | 30 | 90)}>
          <option value="30">{t('30 天', '30 days')}</option><option value="90">{t('90 天', '90 days')}</option>
          <option value="0">{t('长期保留', 'No expiry')}</option>
        </DisclosureSelect></label>
      </div>
      <p>{entry.personal ? t('这项偏好适用于所有项目。', 'This preference applies across projects.')
        : t('记忆以明文保存在本机，请勿填写密钥或其他秘密。', 'Memory is stored locally in plain text. Never include secrets.')}</p>
      {entry.sessionId && <p>{t('来源会话：', 'Source conversation: ')}{entry.sessionId}</p>}
      {error && <p role="alert">{error}</p>}
      {discard ? <footer><button type="button" onClick={() => setDiscard(false)}>{t('继续编辑', 'Keep editing')}</button>
        <button type="button" className="memory-danger" onClick={close}>{t('放弃更改', 'Discard changes')}</button></footer>
        : <footer><button type="button" disabled={busy} onClick={cancel}>{t('取消', 'Cancel')}</button>
          <button type="submit" className="primary" disabled={busy || !value.title.trim() || !value.fact.trim()}>
            <Check size={15}/>{t('保存', 'Save')}</button></footer>}
    </form>
  </MemoryDialog>;
}

function MemoryDetails({ title, note, anchor, open, setOpen, children }: {
  title: string; note?: string; anchor?: string; open: boolean; setOpen: (open: boolean) => void; children: ReactNode;
}) {
  const { details, body } = useAnimatedDisclosure(open);
  return <details className="memory-details" ref={details} data-expanded={open}>
    <summary aria-expanded={open} data-settings-anchor={anchor} onClick={e => { e.preventDefault(); setOpen(!open); }}>
      <span>{title}</span>{note && <small>{note}</small>}<DisclosureChevron/>
    </summary>
    <div ref={body} inert={!open}><div className="memory-body">{children}</div></div>
  </details>;
}

export function ProjectMemorySettings({ bridge, language, onReady, location, ...favorites }: PickerProps & {
  bridge: ProjectMemoryBridge; language: 'zh' | 'en'; onReady: (ready: boolean) => void; location?: { anchor: string };
}) {
  const t: Localize = (zh, en) => language === 'zh' ? zh : en;
  const [data, setData] = useState<MemoryView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [action, setAction] = useState<Action>();
  const [query, setQuery] = useState('');
  const [library, setLibrary] = useState(location?.anchor === 'memory-entries');
  const [sessionOpen, setSessionOpen] = useState(false);
  const sequence = useRef(0);
  const enabled = !!data?.policy.sources.length;
  const current = data?.models.find(model => model.ref === data.currentModel);
  const extractor = data?.models.find(model => model.learningDestination
    && (model.ref === data.policy.learn || model.conversationRef === data.policy.learn));
  const natural = !!extractor && extractor.conversationRef === data?.policy.learn;
  const session = data?.draft ?? data?.session;
  const close = () => { if (!busy) { setAction(undefined); setError(''); } };
  async function update(edit?: MemoryEdit) {
    const request = ++sequence.current;
    setBusy(true);
    setError('');
    try {
      const view = library ? 'library' : undefined;
      const next = edit && data ? await bridge.changeProjectMemory({ ...edit, ref: data.ref, revision: data.revision }, view)
        : await bridge.projectMemory(view);
      if (sequence.current !== request) return;
      if (edit?.action === 'clear' || next.ref !== data?.ref) setQuery('');
      setData(next);
      setAction(undefined);
    } catch (error) {
      if (sequence.current === request) setError(problem(error, t));
    } finally { if (sequence.current === request) setBusy(false); }
  }
  const save = (edit: MemoryEdit) => void update(edit);
  useEffect(() => { if (location?.anchor === 'memory-entries') setLibrary(true); }, [location]);
  useEffect(() => {
    void update();
    return () => { sequence.current++; onReady(false); };
  }, [bridge, onReady, library]);
  useEffect(() => { if (data) onReady(true); }, [data, onReady]);
  useEffect(() => {
    if (data?.last?.event !== 'learning' || busy || action) return;
    const request = sequence.current;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const next = await bridge.projectMemory(library ? 'library' : undefined);
        if (!cancelled && sequence.current === request) setData(next);
      } catch (error) {
        if (!cancelled && sequence.current === request) setError(problem(error, t));
      }
    }, 1000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [action, bridge, busy, data, library]);
  const label = (entry: ManagedMemory) => entry.status === 'blocked' ? t('内容已隐藏，不会用于对话', 'Content hidden and excluded from chat')
    : entry.personal ? translate(entry.title, t) : entry.title;
  const content = (entry: ManagedMemory) => entry.personal ? translate(entry.fact, t) : entry.fact;
  const description = (entry: ManagedMemory) => {
    const title = label(entry), body = content(entry);
    if (entry.status === 'blocked' || title === body.replace(/[。.!！]$/u, '')) return <strong>{title}</strong>;
    if (body.startsWith(title) && /^[：:]/u.test(body.slice(title.length)))
      return <><strong>{title}</strong><div>{body.slice(title.length + 1).trim()}</div></>;
    return <>{!body.startsWith(title) && <strong>{title}</strong>}<div>{body}</div></>;
  };
  const rows = data?.entries.filter(entry => [label(entry), entry.when, content(entry), entry.project]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const source = (entry: ManagedMemory) => entry.source === 'manual' ? t('已编辑', 'Edited')
    : entry.source === 'local' ? t('本机记录', 'Local') : t('自动整理', 'Background');
  const refresh = t('刷新记忆', 'Refresh memory');
  const modal = { error, busy, close, save, t };
  return <div className="project-memory" aria-busy={busy}>
    <h3>{t('记忆', 'Memory')}</h3>
    {!action && error && <p role="alert">{error}</p>}
    {!data && (busy ? <p role="status">{t('正在读取本机记忆…', 'Loading memory…')}</p>
      : <button type="button" onClick={() => void update()}><RefreshCw size={15}/>{t('重试', 'Try again')}</button>)}
    {data && <>
      <label className="settings-switch-row memory-master" data-settings-anchor="memory-policy">
        <span>{t('跨会话记忆', 'Cross-session memory')} <small className="workbench-count">{t('实验性', 'Experimental')}</small></span>
        <input type="checkbox" role="switch" checked={enabled} disabled={busy || !enabled && !data.models.length}
          onChange={e => e.target.checked ? setAction({ type: 'consent' })
            : save({ action: 'policy', policy: { sources: [], learn: 'local' } })}/>
      </label>
      <p>{!data.models.length ? t('暂无可用的聊天服务。', 'No chat service is available.')
        : t('记住你的回复偏好和项目约定，在新对话里接着用。', 'Carry your reply preferences and project decisions into new conversations.')}</p>
      {enabled && <>
        <div className="memory-privacy">
          <button type="button" disabled={busy || !data.models.length} onClick={() => setAction({ type: 'consent' })}>
            {t('记忆与隐私', 'Memory and privacy')}</button>
          <small>{data.policy.learn === 'local' ? t('仅在本机整理', 'Local only')
            : natural ? extractor.ref === current?.ref ? t(`日常对话 · ${extractor.name}`, `Conversation · ${extractor.name}`)
              : t(`日常对话整理已暂停，仅限 ${extractor.name}`, `Conversation learning paused. Only available with ${extractor.name}.`)
            : extractor ? t(`由 ${extractor.name} 自动整理`, `Background learning: ${extractor.name}`)
            : t('整理模型已失效', 'Learning model unavailable')}</small>
          {data.policy.learn === 'local' && current?.conversationRef && data.policy.sources.includes(current.source)
            && <button type="button" disabled={busy} onClick={() => setAction({ type: 'conversation' })}>
              {t('识别日常约定', 'Learn from conversation')}</button>}
        </div>
        {current && !data.policy.sources.includes(current.source) && <p role="status">
          {t('当前聊天服务未获允许，记忆已暂停。', 'Memory is paused for this chat service.')}</p>}
        {!current && session && <p role="status">{t('当前聊天模型不支持记忆。', 'This chat model is unavailable for memory.')}</p>}
        {data.last && <p role="status">{t('本次会话最近活动：', 'Last activity in this chat: ')}{{
          brief: t(`已为请求准备 ${data.last.count} 条参考`,
            data.last.count === 1 ? 'Prepared 1 reference for this request' : `Prepared ${data.last.count} references for this request`),
          saved: t('已保存记忆', 'Memory saved'),
          learning: t('正在整理', 'Learning'),
          unchanged: t('没有新增记忆', 'No new memory'),
          skipped: t('整理繁忙或已达上限，已跳过', 'Learning skipped: busy or at capacity'),
          unavailable: t('整理未完成，请检查模型', 'Learning failed. Check the model'),
        }[data.last.event]}</p>}
        {session && <MemoryDetails title={data.draft ? t('新会话', 'New conversation') : t('当前会话', 'This conversation')} open={sessionOpen} setOpen={setSessionOpen}
          note={session.read && session.contribute ? undefined : session.read ? t('只读取', 'Read only')
            : session.contribute ? t('只学习', 'Learn only') : t('已暂停', 'Paused')}>
          {(['read', 'contribute'] as const).map(field => <label className="settings-switch-row" key={field}>
            <span>{field === 'read' ? t('使用已有记忆', 'Use saved memories') : t('从本次对话学习', 'Learn from this conversation')}</span>
            <input type="checkbox" role="switch" checked={session[field]} disabled={busy}
              onChange={e => {
                const policy = { read: session.read, contribute: session.contribute, [field]: e.target.checked };
                save(data.draft ? { action: 'draft', draftId: session.id, policy } : { action: 'session', sessionId: session.id, policy });
              }}/>
          </label>)}
        </MemoryDetails>}
      </>}
      <MemoryDetails title={t('管理记忆', 'Manage memories')} anchor="memory-entries" open={library}
        setOpen={open => { if (!busy) setLibrary(open); }}>
        <div className="memory-filter">
          <input type="search" value={query} placeholder={t('搜索记忆', 'Search memories')} aria-label={t('搜索记忆', 'Search memories')}
            onChange={e => setQuery(e.target.value)}/>
          <button type="button" className="icon-button" aria-label={refresh} data-tooltip={refresh}
            disabled={busy} onClick={() => void update()}><RefreshCw size={15}/></button>
        </div>
        {rows.length ? <ul className="memory-list">
          {rows.map(entry => <li key={entry.id}>
            <div className="memory-copy">
              {description(entry)}
              {entry.when && <small>{t('适用条件：', 'When: ')}{entry.when}</small>}
              <small>{entry.project ?? t('个人偏好', 'Personal preference')} · {source(entry)} · {date(entry.updated, t)}
                {entry.detached ? t(' · 未连接', ' · Disconnected') : entry.expires && entry.expires <= Date.now()
                  ? t(' · 已过期', ' · Expired') : entry.expires ? t(` · ${date(entry.expires, t)} 到期`, ` · Expires ${date(entry.expires, t)}`) : ''}</small>
            </div>
            <div className="memory-actions">
              {!entry.detached && entry.status === 'approved' && <button type="button" className="icon-button" disabled={busy}
                aria-label={`${t('编辑', 'Edit')} ${label(entry)}`} data-tooltip={t('编辑', 'Edit')}
                onClick={() => setAction({ type: 'edit', entry })}><Pencil size={15}/></button>}
              <button type="button" className="icon-button" disabled={busy} aria-label={`${t('忘记', 'Forget')} ${label(entry)}`}
                data-tooltip={t('忘记', 'Forget')} onClick={() => setAction({ type: 'delete', entry })}><Trash2 size={15}/></button>
            </div>
          </li>)}
        </ul> : <p className="memory-empty">{query ? t('没有匹配的记忆', 'No matches') : t('还没有保存的记忆', 'No saved memories yet')}</p>}
        {(enabled || data.entries.length > 0) && <button type="button" className="memory-danger" disabled={busy}
          onClick={() => setAction({ type: 'clear' })}><Trash2 size={14}/>{t('清空并关闭记忆', 'Clear and turn off memory')}</button>}
      </MemoryDetails>
      {(action?.type === 'consent' || action?.type === 'conversation')
        && <Consent {...modal} {...favorites} data={data} conversation={action.type === 'conversation'}/>}
      {action?.type === 'edit' && <EditMemory {...modal} entry={action.entry}/>}
      {action && (action.type === 'clear' || action.type === 'delete') && <MemoryDialog close={close}
        title={action.type === 'clear' ? t('清空并关闭记忆？', 'Clear and turn off memory?') : t('忘记这条记忆？', 'Forget this memory?')}>
        {action.type === 'delete' ? <div className="memory-copy">{description(action.entry)}</div>
          : <p>{t('将删除此账户在本机的所有记忆和会话例外。', 'All memories and conversation exceptions for this account on this device will be deleted.')}</p>}
        <p>{t('不影响原对话，无法撤回已发出的请求。此操作无法撤销。', 'Original conversations and requests already sent are unaffected. This cannot be undone.')}</p>
        {error && <p role="alert">{error}</p>}
        <footer><button type="button" autoFocus disabled={busy} onClick={close}>{t('取消', 'Cancel')}</button>
          <button type="button" className="memory-danger" disabled={busy}
            onClick={() => save(action.type === 'delete' ? { action: 'delete', id: action.entry.id, target: action.entry.target } : { action: 'clear' })}>
            {action.type === 'delete' ? t('忘记', 'Forget') : t('确认清空', 'Clear memory')}
          </button>
        </footer>
      </MemoryDialog>}
    </>}
  </div>;
}
