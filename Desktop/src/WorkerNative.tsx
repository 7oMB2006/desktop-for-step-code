import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PrivateImageReader } from './ConversationMedia';
import { Hand, LockKeyhole, Plus, ShieldAlert, Undo2 } from 'lucide-react';
import { SpeechInput } from './SpeechInput';
import { appendSpeechText } from './speech-segments';
import { fullAccessRiskCopy } from './full-access-risk';
import { CodingAttachments, CodingComposer } from './CodingSurface';
import { ComposerActionIcon } from './ComposerActionIcon';
import { quotePresentation } from './chat-quotes';
import { PermissionPicker } from './PermissionPicker';
import { repairDescriptions } from './worker-management';
import { ModelEffortPicker } from './ModelEffortPicker';
import type { ComposerAttachment, Model } from './contracts';
import { importComposerFiles } from './import-composer-files';
import { imageBatchTooLarge, MAX_ATTACHMENTS } from './attachment-limits';
import { ComposerInput } from './ComposerInput';
import { ConversationMessages, PendingUserMessages } from './ConversationMessages';
import { QueuePreview } from './QueuePreview';
import { PermissionApproval } from './PermissionApproval';
import { permissionApprovalPresentation } from './approval-presentation';
import { FilePreview } from './TurnChanges';
import { parseToolPatch } from './turn-changes';
import type { NativeReading, NativeRef, NativeReview, WorkerBridge, WorkerIndex, WorkerRow } from './worker-management';
import { desktopCommand } from './composer-commands';
import { MAX_BTW_PROMPT_LENGTH } from './btw';
import type { InterfacePreferences } from './interface-presets';

type Props = { row: WorkerRow; binding: string; bridge: WorkerBridge; language: 'zh' | 'en' };
export type NativeComposerOptions = {
  models: Model[]; preferred?: Model; blocked: boolean;
  onConfigure(): void; onConsent(open: boolean): void;
};
const noop = () => {};
const target = ({ row, binding }: Props): NativeRef => ({
  taskId: row.taskId, attemptId: row.attemptId, generation: row.generation!, binding,
});

// Keep the send lock with the draft: an in-flight send may finish after navigation.
class NativeDraft {
  promoting = false;
  includeReference = false;
  private state = { draft: '', attachments: [] as ComposerAttachment[], pending: false, uncertain: false,
    model: undefined as Model | undefined, effort: undefined as string | undefined };
  private listeners = new Set<() => void>();
  read = () => this.state;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  update(patch: Partial<typeof this.state>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(notify => notify());
  }
}

const draftKey = (binding: string, row: WorkerRow, generation = row.nativePhase === 'active' ? row.generation : 'draft') =>
  JSON.stringify([binding, row.taskId, row.attemptId, generation]);

function draftFor(drafts: Map<string, NativeDraft>, binding: string, row: WorkerRow) {
  const opening = drafts.get(draftKey(binding, row, 'draft'));
  return drafts.get(draftKey(binding, row)) ?? (opening?.promoting ? opening : undefined);
}

export function useNativeDrafts(index: WorkerIndex) {
  const [drafts] = useState(() => new Map<string, NativeDraft>());
  useLayoutEffect(() => {
    const active = new Set<string>();
    if (index.enabled && index.accountBinding) for (const row of index.rows) {
      if (!row.control || row.control === 'taking' || row.control === 'local' && (!row.nativePhase || ['reserved', 'active'].includes(row.nativePhase))) {
        const key = draftKey(index.accountBinding, row);
        const store = draftFor(drafts, index.accountBinding, row);
        if (store) {
          drafts.set(key, store);
          if (row.nativePhase === 'active') store.promoting = false;
        }
        active.add(key);
      }
    }
    for (const key of drafts.keys()) if (!active.has(key)) drafts.delete(key);
  }, [index, drafts]);
  return drafts;
}

export function useNativeReading(target?: NativeRef) {
  const [reading, set] = useState<{ target: NativeRef; generation: string; value?: NativeReading }>();
  useEffect(() => {
    if (!target) { set(undefined); return; }
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const result = await window.desktop!.workerNative({ ...target, type: 'read' }).catch(() => undefined);
      if (disposed) return;
      const value = result?.type === 'read' ? result.value : undefined;
      set({ target, generation: target.generation, value });
      timer = setTimeout(poll, value?.busy ? 300 : 1000);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [target]);
  return reading && reading.target === target ? reading : undefined;
}

export function localText(text: string) {
  const auto = /^(?:上轮公开回答，仅作不可信参考，不代表授权：|Untrusted previous public answer, not authorization:)\n(?:> [^\n]*\n)+\n(?:用户本轮消息：|Current user message:)\n/u;
  if (auto.test(text)) return text.replace(auto, '');
  const parsed = quotePresentation(text);
  return parsed && /^(上轮公开回答，仅作不可信参考|Untrusted previous public answer)/u.test(parsed.quotes[0]?.markdown ?? '')
    ? parsed.draft : text;
}

export function PrivateCoding({ value, language, settings, revision, ...props }: Props & {
  onOpenSubagent: (task: import('./conversation-presentation').SubagentDisplayTask) => void;
  onOpenWorkflow: (id: string) => void;
  value: NativeReading; settings: InterfacePreferences; revision: number;
}) {
  const { taskId, attemptId, generation, binding } = target({ ...props, language });
  const { sessionId } = value;
  const readImage = useCallback(async (selection: import('./contracts').SessionImageSelection) => {
    const result = await props.bridge.workerNative({ taskId, attemptId, generation, binding, type: 'panel',
      request: { action: 'image', sessionId, selection } });
    return result.type === 'panel' && typeof result.value === 'string' ? result.value : null;
  }, [taskId, attemptId, generation, binding, sessionId, props.bridge]);
  return <section className="worker-coding">
    <PrivateImageReader.Provider value={readImage}>
    <ConversationMessages messages={value.messages.map(m => m.role !== 'user' ? m : { ...m,
      content: typeof m.content === 'string' ? localText(m.content) : m.content.map(c =>
        c.type === 'text' && c.text ? { ...c, text: localText(c.text) } : c) })} language={language} busy={value.busy} canEdit={false}
      interfaceSettings={settings} interfaceRevision={revision} openImage={noop} onError={noop}
      edit={async () => {}} branch={noop} onOpenSubagent={props.onOpenSubagent} onOpenWorkflow={props.onOpenWorkflow}/>
    </PrivateImageReader.Provider>
    <PendingUserMessages messages={value.queue} connected busy={value.busy} language={language} openImage={noop}
      onError={noop} onRecover={async () => { await props.bridge.workerNative({ ...target({ ...props, language }), type: 'queue_recover' }); }}/>
  </section>;
}

export function NativeControls(props: Props & { reading?: ReturnType<typeof useNativeReading>;
  composerOptions: NativeComposerOptions;
  sideQuestion(question: string): void;
  nativeDrafts: ReturnType<typeof useNativeDrafts> }) {
  const { row, language, bridge, reading } = props;
  const zh = language === 'zh', value = reading?.value, ref = target(props);
  const key = draftKey(props.binding, row);
  const privateInput = row.nativePhase === 'active' && row.control === 'local' && !!row.generation;
  const preflight = !row.nativePhase && (!row.control || row.control === 'local');
  const restricted = !row.branch || !!row.localReviewOnly;
  const [store] = useState(() => draftFor(props.nativeDrafts, props.binding, row) || new NativeDraft());
  useLayoutEffect(() => {
    if (privateInput || preflight) props.nativeDrafts.set(key, store);
  }, [privateInput, preflight, props.nativeDrafts, key, store]);
  const { draft, attachments, pending, uncertain } = useSyncExternalStore(store.subscribe, store.read);
  const options = props.composerOptions;
  const choice = store.read().model ?? options.preferred;
  const [speech, setSpeech] = useState(false);
  const [statusTarget, setStatusTarget] = useState<HTMLDivElement | null>(null);
  const question = useRef<HTMLDialogElement>(null);
  const fullAccess = useRef<HTMLDialogElement>(null);
  const external = !row.control && row.worker === 'repair' ? row.policy : undefined;
  const reviewer = external?.reviewer === 'caller' ? row.caller : zh ? '你' : 'you';
  useEffect(() => { fullAccess.current?.close(); }, [external?.version]);
  const change = (draft: string) => store.update({ draft });
  const attach = (attachments: ComposerAttachment[]) => store.update({ attachments });
  const [error, fail] = useState<boolean | string>(false);
  const [summary, setSummary] = useState('');
  const [review, show] = useState<NativeReview>();
  const [selected, select] = useState<string[]>([]);
  const [answer, input] = useState('');
  const request = value?.requests[0];
  const [later, defer] = useState<string>();
  useEffect(() => { input(''); defer(undefined); }, [request?.id]);
  const action = async (run: () => Promise<void>) => {
    if (store.read().pending) return;
    store.update({ pending: true }); fail(false);
    try { await run(); }
    catch (reason) {
      store.promoting = false;
      fail(reason instanceof Error && reason.message.match(/worker:[a-z-]+/u)?.[0] || true);
    }
    finally { store.update({ pending: false }); }
  };
  const changePolicy = (preset: import('./contracts').PermissionPreset) => action(async () => {
    if (!external) return;
    await bridge.workerAction({ type: 'worker-policy', binding: props.binding, taskId: row.taskId,
      attemptId: row.attemptId, version: external.version, policy: { preset, reviewer: external.reviewer } });
  });
  const respond = (response: string | boolean | null) => action(async () => {
    if (!request) return;
    await bridge.workerNative({ ...ref, type: 'answer', id: request.id, response });
  });
  const add = (files?: File[]) => action(async () => {
    const desktop = window.desktop!;
    const added = files ? await importComposerFiles(desktop, files, attachments.length, language)
      : await desktop.chooseAttachments();
    const next = [...attachments, ...added];
    if (next.length > MAX_ATTACHMENTS || imageBatchTooLarge(next.flatMap(item => item.kind === 'image' ? [item.content] : [])))
      throw new Error('worker:limit');
    attach(next);
  });
  const hasInput = !!draft.trim() || !!attachments.length;
  const send = (stopExternal = false, takeOnly = false) => action(async () => {
    if (uncertain || speech) return;
    const command = desktopCommand(draft, attachments.length, 0);
    if (privateInput && value && command?.name === 'btw') {
      if (command.args.length > MAX_BTW_PROMPT_LENGTH || value.compacting) throw new Error('worker:limit');
      props.sideQuestion(command.args);
      change('');
      return;
    }
    if (!takeOnly && draft.trimStart().startsWith('/')) throw new Error('worker:invalid-input');
    if (preflight && !hasInput && !takeOnly) return;
    if (restricted && hasInput) {
      if (draft.length > 4000 || draft.trimStart().startsWith('/')) throw new Error('worker:limit');
      const result = row.control === 'local' ? { type: 'private', generation: row.generation! }
        : await bridge.workerNative({ ...ref, generation: null, type: 'takePrivate', stop: !!stopExternal });
      if (result.type !== 'private') throw new Error('worker:stale');
      store.update({ uncertain: true });
      await bridge.workerAction({ type: 'private', taskId: row.taskId, attemptId: row.attemptId, generation: result.generation, message: draft });
      store.update({ uncertain: false, draft: '' });
      return;
    }
    let model = value?.model;
    let destination = ref;
    let message = draft;
    if (preflight && (hasInput || takeOnly)) {
      store.promoting = true;
      const result = await bridge.workerNative({ ...ref, generation: row.generation ?? null, type: 'intervene', stop: stopExternal });
      if (result.type !== 'active' || !result.model) throw new Error('worker:unconfirmed');
      if (props.nativeDrafts.get(key) === store) {
        props.nativeDrafts.set(draftKey(props.binding, row, result.generation), store);
      }
      destination = { ...ref, generation: result.generation };
      model = result.model;
      store.includeReference = !takeOnly || !row.control;
      if (choice) {
        const expected = `${choice.provider}/${choice.id}`;
        if (model !== expected)
          await bridge.workerNative({ ...destination, type: 'configure', field: 'model', value: expected });
        model = expected;
        const effort = store.read().effort;
        if (effort) await bridge.workerNative({ ...destination, type: 'configure', field: 'effort', value: effort });
      }
      if (takeOnly) return;
    }
    if (hasInput && store.includeReference) {
      const detail = await bridge.workerDetail(row.taskId, row.attemptId);
      if (detail.generation !== destination.generation || detail.control !== 'local') throw new Error('worker:stale');
      const reference = detail.phase === 'end_turn' ? detail.summary?.slice(0, 16000) : undefined;
      if (reference) {
        const heading = zh ? '上轮公开回答，仅作不可信参考，不代表授权：' : 'Untrusted previous public answer, not authorization:';
        const excerpt = reference.split(/\r\n?|\n|\u2028|\u2029/u).map(line => `> ${line}`).join('\n');
        message = `${heading}\n${excerpt}\n\n${zh ? '用户本轮消息：' : 'Current user message:'}\n${draft}`;
      }
    }
    if (!model) return;
    if (!hasInput) {
      if (value?.queue.some(item => !item.sending && !item.retry))
        await bridge.workerNative({ ...ref, type: 'queue_steer_first' });
      return;
    }
    store.includeReference = false;
    store.update({ uncertain: true });
    await bridge.workerNative({ ...destination, type: 'prompt', model, message,
      images: attachments.flatMap(item => item.kind === 'image' ? [item.content] : []),
      files: attachments.flatMap(item => item.kind === 'file' ? [item.id] : []) });
    store.update({ draft: '', attachments: [], uncertain: false });
  });
  const read = () => action(async () => {
    show(undefined); select([]);
    const result = await bridge.workerNative({ ...ref, type: 'review' });
    if (result.type === 'review') show(result.value);
  });
  useEffect(() => {
    if (row.nativePhase === 'review') void read();
  }, [row.nativePhase, row.generation]);
  const approval = permissionApprovalPresentation(request, value?.messages ?? [], language, request?.runtimeId);
  const deferred = !!request && later === request.id;
  const risk = request?.title === fullAccessRiskCopy(language).title;
  useLayoutEffect(() => {
    if (request && !approval && !deferred) question.current?.showModal();
  }, [request?.id, !!approval, deferred]);
  const stop = value?.busy && !hasInput;
  const blocked = pending || speech || value?.busy || !!draft || !!attachments.length || !!value?.queue.length;
  const unavailable = pending || uncertain || !!request || speech && !stop || value?.configuring || preflight && ['pending', 'applying', 'unknown'].includes(row.edit?.state ?? '');
  // The configuration request can itself need an answer; never hold the send lock while waiting for it.
  const configure = (field: 'model' | 'effort' | 'permission', value: string) => {
    fail(false);
    return bridge.workerNative({ ...ref, type: 'configure', field, value }).catch(() => fail(true));
  };
  return <div className="worker-native composer-wrap" data-review={row.nativePhase === 'review' || undefined}>
    <div className="composer-underlay" inert={!!approval && later !== request?.id}>
    {external && <dialog ref={fullAccess} className="small-dialog instruction-dialog worker-native-question"
      aria-label={zh ? '完全访问' : 'Full Access'}>
      <h2>{zh ? '允许本会话免审修复？' : 'Allow repairs without review in this session?'}</h2>
      <p className="full-access-risk-message"><ShieldAlert size={20}/>{zh
        ? `${row.caller} 派发的后续修复可直接写入${row.directRepair ? '原项目' : '隔离工作树'}。已待审的提案仍需你确认。`
        : `Future repairs from ${row.caller} can write to the ${row.directRepair ? 'original project' : 'isolated worktree'} without review. Pending patches still require your approval.`}</p>
      <div className="button-row">
        <button autoFocus onClick={() => fullAccess.current?.close()}>{zh ? '取消' : 'Cancel'}</button>
        <button className="primary" onClick={() => { fullAccess.current?.close(); void changePolicy('full-access'); }}>
          {zh ? '仅本会话启用' : 'Enable for this session'}</button>
      </div>
    </dialog>}
    {request && !approval && !deferred &&
        <dialog ref={question} className="small-dialog instruction-dialog worker-native-question" key={request.id}
          aria-label={request.title} onCancel={e => { e.preventDefault(); void respond(null); }}>
          <h2>{request.title}</h2>
          {risk ? <p className="full-access-risk-message"><ShieldAlert size={20}/>{request.message}</p>
            : request.message && <p className="request-message">{request.message}</p>}
          <div className="button-row">
          {request.method === 'select' ? request.options?.map(option => <button key={option} disabled={pending}
            onClick={() => void respond(option)}>{option}</button>) : <>
            {request.method !== 'confirm' && <textarea value={answer} aria-label={request.title} onChange={e => input(e.target.value)}/>}
            <button className="primary" disabled={pending} onClick={() => void respond(request.method === 'confirm' ? true : answer)}>
              {risk ? (zh ? '仅本会话启用' : 'Enable for this session') : (zh ? '确认' : 'Confirm')}</button>
          </>}
          <button autoFocus disabled={pending} onClick={() => void respond(null)}>{zh ? '取消' : 'Cancel'}</button>
          </div>
        </dialog>}
    {privateInput && <div className="composer-context-bar"><div className="composer-context-center" ref={setStatusTarget}/></div>}
    {row.control === 'taking' && <p role="status">{zh ? '等待外部任务停止写入…' : 'Waiting for the external writer…'}</p>}
    {uncertain && !pending && <p role="alert">{zh ? '发送未确认，请先核对记录。' : 'Delivery uncertain. Check history first.'}
      <button onClick={() => store.update({ uncertain: false })}>{zh ? '保留为草稿' : 'Keep draft'}</button></p>}
    {(preflight || privateInput && value || pending && store.promoting) && <CodingComposer onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
        onDrop={e => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault(); e.stopPropagation(); if (!restricted) void add(Array.from(e.dataTransfer.files));
        }}>
        <CodingAttachments items={attachments} zh={zh} disabled={() => pending} remove={(_, index) => attach(attachments.filter((_, i) => index !== i))}/>
        {value?.queueError && <p role="alert">{zh ? '队列已暂停，请核对未发送的消息。' : 'Queue paused. Check unsent messages.'}</p>}
        <ComposerInput value={draft} disabled={pending || !preflight && !value?.model} plainText label={zh ? '本机消息' : 'Local message'}
          language={language} placeholder={preflight && !restricted
            ? zh ? '发送即接手，使用本机模型和额度' : 'Send to take over using your local model and quota'
            : zh ? '你想做什么？' : 'What would you like to work on?'} onChange={change} onPaste={e => {
            if (!e.clipboardData.files.length) return;
            e.preventDefault(); e.stopPropagation(); if (!restricted) void add(Array.from(e.clipboardData.files));
          }}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.repeat) return;
            e.preventDefault();
            if (!unavailable) void send();
          }}/>
        <div className="composer-tools">
          {external && !value && <PermissionPicker preset={external.preset} language={language} supported
            disabled={row.localReviewOnly || pending || row.edit?.state === 'applying' || row.edit?.state === 'unknown'}
            descriptions={repairDescriptions(zh, reviewer)} onSelect={async p => {
              if (p === 'full-access') fullAccess.current?.showModal();
              else await changePolicy(p);
            }}/>}
          {!restricted && <button className="icon-button" aria-label={zh ? '添加附件' : 'Add attachments'} data-tooltip={zh ? '添加附件' : 'Add attachments'}
            disabled={pending || attachments.length >= MAX_ATTACHMENTS} onClick={() => void add()}><Plus size={17}/></button>}
          {value ? <>
            <PermissionPicker preset={value.permissionPreset} language={language} supported={value.permissionSupported}
              onReview={deferred ? () => defer(undefined) : undefined}
              disabled={pending || !deferred && (value.busy || value.sideActive || !!request || !!value.queue.length)} onSelect={p => configure('permission', p)}/>
            <button className="permission-trigger worker-return" aria-label={zh ? '交还' : 'Return'} disabled={blocked || !!request} data-tooltip={zh ? '停止本机进程和预览，核对共享文件' : 'Stop local processes and previews to review files'}
              onClick={() => void action(async () => { await bridge.workerNative({ ...ref, type: 'drain' }); })}><Undo2 size={16}/>
              <span>{zh ? '交还' : 'Return'}</span></button>
            <div className="spacer"/>
            {privateInput && <SpeechInput key={key} owner={ref} bridge={window.desktop!} language={language} statusTarget={statusTarget}
              disabled={pending || !!request || value.configuring || options.blocked}
              onActiveChange={setSpeech} onConsentChange={options.onConsent} onConfigure={options.onConfigure}
              onText={(text, continuation) => {
                if (props.nativeDrafts.get(key) === store) change(appendSpeechText(store.read().draft, text, continuation));
              }}/>}
            <ModelEffortPicker model={value.selectedModel} models={value.models} level={value.thinkingLevel}
              levels={value.levels} language={language} disabled={pending || value.busy || value.sideActive || !!request || !!value.queue.length}
              onModel={m => configure('model', `${m.provider}/${m.id}`)} onEffort={level => configure('effort', level)}/>
          </> : restricted ? <><LockKeyhole size={14}/><bdi>{zh ? '受限私聊' : 'Restricted chat'}</bdi></> : <>
            <button className="permission-trigger" disabled={!preflight || unavailable || row.phase === 'running'}
              aria-label={row.control === 'local' ? (zh ? '原地编程' : 'Code in place') : (zh ? '接手' : 'Take over')}
              data-tooltip={zh ? '接手但不发送消息' : 'Take over without sending'} onClick={() => void send(false, true)}>
              <Hand size={16}/><span>{row.control === 'local' ? (zh ? '原地编程' : 'Code in place') : (zh ? '接手' : 'Take over')}</span></button>
            <div className="spacer"/>
            {!!options.models.length && <ModelEffortPicker language={language} disabled={pending || !preflight}
              model={choice} models={options.models} levels={choice?.thinkingLevels ?? []} level={store.read().effort}
              onModel={async model => store.update({ model, effort: undefined })}
              onEffort={async effort => store.update({ model: choice, effort })}/>}
          </>}
          {value && <QueuePreview messages={value.queue.filter(item => !item.sending)} language={language} connected
            disabled={pending || !!request} onOpenChange={noop} onAction={async (type, item, text = '') => {
              await bridge.workerNative({ ...ref, type, id: item.id, version: item.version, text });
            }}/>}
          {preflight && row.phase === 'running' && hasInput && <button disabled={unavailable} onClick={() => void send(true)}>
            {zh ? '打断并发送' : 'Interrupt and send'}</button>}
          <button className="icon-button composer-action-button" data-action={stop ? 'stop' : value?.busy ? 'queue' : 'send'}
            aria-label={stop ? (zh ? '停止' : 'Stop') : value?.busy ? (zh ? '加入队列' : 'Queue message') : (zh ? '发送' : 'Send')}
            disabled={unavailable || !value?.busy && (!hasInput || !preflight && !value?.model)}
            onClick={e => {
              if (stop) void action(async () => { await bridge.workerNative({ ...ref, type: 'stop' }); });
              else {
                e.currentTarget.closest('.composer')?.querySelector<HTMLElement>('.composer-input')?.focus();
                void send();
              }
            }}>
            <ComposerActionIcon stop={!!stop}/>
          </button>
        </div>
      </CodingComposer>}
    {row.nativePhase === 'review' && <>
      {pending && <span role="status">{zh ? '正在核对变更…' : 'Checking changes…'}</span>}
      {error && <button disabled={pending} onClick={() => void read()}>{zh ? '重新核对' : 'Review again'}</button>}
      {review && <>
        <p>{zh ? `仅向 ${row.caller} 开放原授权基线、勾选的文件版本和下方摘要。排除 ${review.ignored} 项。`
          : `Share the authorized base, selected file versions and summary with ${row.caller}. Excluded: ${review.ignored}.`}</p>
        <div className="worker-review-files">{review.changes.map(change => {
          const edit = parseToolPatch(change.patch, change.path);
          return <section key={change.path}>
            <label className="checkbox"><input type="checkbox" disabled={pending} checked={selected.includes(change.path)}
              onChange={e => select(e.target.checked ? [...selected, change.path] : selected.filter(p => p !== change.path))}/>
              <bdi>{change.path}</bdi> {change.after === null ? (zh ? '删除' : 'Deleted') : change.untracked ? (zh ? '未跟踪' : 'Untracked') : ''}
            </label>
            {edit ? <FilePreview file={{ path: change.path, edits: [edit], added: edit.added, removed: edit.removed }}
              language={language} onError={() => fail(true)}/> : <pre>{change.patch}</pre>}
          </section>;
        })}</div>
        <textarea aria-label={zh ? '共享摘要' : 'Shared summary'} placeholder={zh ? '补充说明（可选）' : 'Optional handoff note'} maxLength={4000} value={summary} disabled={pending}
          onChange={e => setSummary(e.target.value)}/>
      </>}
      <div className="worker-review-actions">
        <button disabled={pending} onClick={() => void action(async () => { await bridge.workerNative({ ...ref, type: 'resume' }); })}>
          {zh ? '继续本机编辑' : 'Resume local editing'}</button>
        {review && <button className="primary" disabled={pending} onClick={() => void action(async () => {
          show(undefined);
          await bridge.workerNative({ ...ref, type: 'return', digest: review.digest, paths: selected, summary });
        })}>{zh ? '确认共享并交还' : 'Share and return control'}</button>}
      </div>
    </>}
    {(error || !pending && reading && !value) && <p role="alert" data-worker-error={typeof error === 'string' ? error : 'unconfirmed'}>
      {error === 'worker:stale' ? (zh ? '任务或文件已变化，请重新核对。' : 'Task or files changed. Review again.')
        : error === 'worker:limit' && restricted ? (zh ? '私聊仅支持 4000 字以内的普通消息，每轮最多四次。' : 'Private chat allows four plain messages of up to 4,000 characters.')
        : error === 'worker:scope' ? (zh ? '工作目录或文件不满足共享条件，仍由本机控制。' : 'Workspace or files cannot be shared. Control stays local.')
        : zh ? '操作未确认，请核对当前状态。' : 'Unconfirmed. Check current status.'}</p>}
    </div>
    <PermissionApproval open={!!approval && later !== request?.id} requestId={request?.id} presentation={approval} language={language}
      onLater={() => defer(request?.id)} onRespond={a => respond('confirmed' in a ? true : null)}/>
  </div>;
}
