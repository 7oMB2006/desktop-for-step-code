import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ArrowUp, LocateFixed, Quote, RefreshCw } from 'lucide-react';
import type { ConversationTurn } from '../src/ConversationNavigation';
import { DisclosureChevron } from '../src/DisclosureChevron';
import { QuoteAnnotations, quoteSourceRange } from '../src/QuoteAnnotations';
import { SelectionToolbar } from '../src/SelectionToolbar';
import { WorkingIndicator } from '../src/WorkingIndicator';
import { sameQuoteSelection, type ChatQuote } from '../src/chat-quotes';
import type { PermissionPreset } from '../src/contracts';
import { emptyLaunch, type LaunchMode } from '../src/launch-state';
import { setTextHighlight } from '../src/text-highlights';
import type { WebRemoteActivityStatus, WebRemoteMessage, WebRemoteModelOptions, WebRemotePermissionChoice, WebRemotePermissionPrompt, WebRemoteQuote } from '../src/web-remote';
import type { OpenConversationImage } from '../src/ConversationMedia';
import { Takeover } from '../web-remote/Takeover';
import { AndroidComposer, type ModelChoices } from './Composer';
import { composeOptions, messageAllowed, nextLaunch, quotePayload, quotesAllowed, syncDraftPlan, type Draft } from './compose';
import type { InspectorIntent, InspectorObservation } from './InspectorStatus';
import { AndroidImagePreview, AndroidMessage, type ImageVisit } from './Media';
import { useReader, type ChatMemory } from './reader';
import { translate, type Connection, type Demonstration, type Language, type RemoteTransport, type Selection, type Session, type Target } from './transport';

type Visit = { range: Range; scrollTop: number; origin?: HTMLElement };
const wait = (error: unknown) => error instanceof Error ? error.message : 'unavailable';
const exactQuote = (a: WebRemoteQuote, b: WebRemoteQuote) =>
  a.role === b.role && a.text === b.text && (a.annotation || '') === (b.annotation || '');

function SentQuotes({ quotes, origins, reveal, language }: {
  quotes: WebRemoteQuote[]; origins?: ChatQuote[]; reveal(quote: ChatQuote, origin: HTMLElement): void; language: Language;
}) {
  const t = translate(language);
  const annotated = quotes.filter(quote => quote.annotation).length;
  const count = quotes.length - annotated;
  const caption = [count && t(`${count} 条引用`, `${count} ${count === 1 ? 'quote' : 'quotes'}`),
    annotated && t(`${annotated} 条批注`, `${annotated} ${annotated === 1 ? 'annotation' : 'annotations'}`)].filter(Boolean).join(' · ');
  return <details className="android-preview-sent-quotes">
    <summary><Quote size={14} aria-hidden="true"/><span>{caption}</span><DisclosureChevron/></summary>
    <div className="sent-quotes" data-nonquotable>
      {quotes.map((quote, index) => <blockquote className="sent-quote" key={index}>
        <div className="sent-quote-source">
          <span>{quote.role === 'user' ? t('用户', 'User') : t('助手', 'Assistant')}</span>
          {origins?.[index] && <button type="button" aria-label={t(`查看第 ${index + 1} 段原文`, `Show source of excerpt ${index + 1}`)}
            onClick={event => reveal(origins[index], event.currentTarget)}><LocateFixed size={14}/>{t('原文', 'Source')}</button>}
        </div>
        <p className="sent-quote-content">{quote.text}</p>
        {quote.annotation && <div className="sent-quote-annotation"><span>{t('批注', 'Annotation')}</span><p>{quote.annotation}</p></div>}
      </blockquote>)}
    </div>
  </details>;
}

export function Chat({ transport, connection, selection, memory, reader, bounds, activity, demoModels, demoContext, navigation,
  inspectorIntent, onInspectorObservation, onTurns, onCreated, onActivity }: {
  transport: RemoteTransport; connection: Connection; selection: Selection; memory: ChatMemory;
  reader: RefObject<HTMLDivElement | null>; bounds: RefObject<HTMLElement | null>;
  activity?: WebRemoteActivityStatus; demoModels?: ModelChoices; navigation?: { index: number };
  demoContext?: Demonstration['context'];
  inspectorIntent?: InspectorIntent; onInspectorObservation(observation: InspectorObservation): void;
  onTurns(turns: ConversationTurn[]): void; onCreated(session: Session, proposalId: string): void; onActivity(): void;
}) {
  const { language, canSend = false, canControl = false, canAutoApprove = false, workbench = false, permissionPicker = false } = connection;
  const t = translate(language);
  const [draft, setDraft] = useState(memory.draft);
  const [resumedSend] = useState(() => memory.pendingSend);
  const [sending, setSending] = useState(Boolean(resumedSend));
  const [writing, setWriting] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [visit, setVisit] = useState<Visit>();
  const [image, setImage] = useState<ImageVisit>();
  const openImage = useCallback<OpenConversationImage>((src, name, anchor) => setImage({ src, name, anchor }), []);
  const closeImage = useCallback(() => setImage(undefined), []);
  const [notice, setNotice] = useState('');
  const [modelCatalog, setModelCatalog] = useState<WebRemoteModelOptions | null>();
  const [modelReload, setModelReload] = useState(0);
  const [openDecision, setOpenDecision] = useState<string>();
  const [confirmPermission, setConfirmPermission] = useState<(choice: WebRemotePermissionChoice) => void>();
  const mounted = useRef(false);
  const flight = useRef(false);
  const cancelPermission = useRef<() => void>(undefined);
  const restorePermissionFocus = useRef(false);
  const composer = useRef<HTMLDivElement>(null);
  const proposal = Boolean(selection.proposal);
  const preview = Boolean(demoModels);
  const picker = !preview && workbench && canSend && connection.modelPicker;
  const scope = `android-${selection.id}`;
  const read = useReader(transport, proposal ? undefined : selection.id, workbench, memory, reader);
  const { live, liveStatus, liveUnavailable, page } = read;
  const running = live?.running ?? (activity === 'running' || activity === 'waiting');
  const planKnown = live?.permission !== undefined && !liveUnavailable;
  const permissionReady = permissionPicker && planKnown && live?.permissionReady === true;
  const writeBusy = writing || sending;
  const locked = writeBusy || Boolean(draft.receipt);
  const update = (data: Partial<Draft>) => {
    const next = { ...memory.draft, ...data };
    memory.draft = next;
    if (mounted.current) setDraft(next);
  };
  const focusComposer = () => composer.current?.querySelector<HTMLElement>('.composer-input')?.focus({ preventScroll: true });
  const setCopyError = useCallback(() => setNotice(language === 'zh' ? '无法访问剪贴板。' : 'Clipboard unavailable.'), [language]);
  const refreshModels = () => { setModelCatalog(undefined); setModelReload(value => value + 1); };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; cancelPermission.current?.(); };
  }, []);
  useEffect(() => {
    if (!resumedSend) return;
    // A send can settle after the original Chat has unmounted.
    let active = true;
    void resumedSend.then(() => {
      if (!active) return;
      setDraft(memory.draft);
      setSending(false);
      read.invalidateLive();
      onActivity();
    });
    return () => { active = false; };
  }, [memory, resumedSend]);
  useEffect(() => {
    if (writeBusy || !restorePermissionFocus.current) return;
    restorePermissionFocus.current = false;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) composer.current?.querySelector<HTMLButtonElement>('.permission-trigger')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [writeBusy]);
  useEffect(() => {
    if (!picker) return;
    let active = true;
    void transport.request('models', proposal ? { projectId: selection.projectId } : { sessionId: selection.id })
      .then(value => { if (active) setModelCatalog(value); }, () => { if (active) setModelCatalog(null); });
    return () => { active = false; };
  }, [picker, proposal, selection.projectId, selection.id, transport, modelReload]);
  useEffect(() => () => onTurns([]), [onTurns]);
  useEffect(() => {
    onTurns(page?.messages.flatMap(message => message.role === 'user' ? [{
      index: message.position, preview: message.text.replace(/\s+/gu, ' ').trim()
        || t('引用消息', 'Quoted message'), timestamp: message.timestamp,
    }] : []) ?? []);
  }, [page, language, onTurns]);
  useEffect(() => {
    if (!planKnown || locked || !live) return;
    if (memory.draft.basePlan === live.plan) return;
    update(syncDraftPlan(memory.draft, live.plan, t('已同步 Desktop 的任务模式。', 'Task mode synced from Desktop.')));
  }, [locked, live?.plan, planKnown]);
  useLayoutEffect(() => {
    if (navigation === undefined) return;
    const node = reader.current?.querySelector<HTMLElement>(`[data-position="${navigation.index}"] .message-body`);
    if (node) {
      read.pause();
      node.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      node.focus({ preventScroll: true });
    }
  }, [navigation]);
  useLayoutEffect(() => {
    if (!visit || !reader.current) return;
    const { range } = visit;
    const line = [...range.getClientRects()].find(rect => rect.width > 0 && rect.height > 0);
    if (!line) return;
    const host = reader.current;
    const viewport = host.getBoundingClientRect();
    host.scrollTop += line.top - viewport.top - Math.max(18, (host.clientHeight - line.height) / 3);
    range.startContainer.parentElement?.closest<HTMLElement>('.message-body')?.focus({ preventScroll: true });
    if (typeof Highlight === 'undefined') return;
    const mark = new Highlight(range);
    mark.priority = 2;
    return setTextHighlight('android-quote-source', mark);
  }, [reader, visit]);

  const reveal = (quote: ChatQuote, origin?: HTMLElement) => {
    const host = reader.current;
    const range = host && quoteSourceRange(host, quote);
    if (!host || !range || (quote.sourceText !== undefined && range.toString() !== quote.sourceText)) {
      setNotice(t('原文已不可定位，引用内容仍可查看。', 'The source is unavailable. The excerpt is still readable.'));
      return;
    }
    const label = quote.annotation === undefined ? t('查看引用', 'View quotes') : t('查看批注', 'View annotations');
    const trigger = origin ?? composer.current?.querySelector<HTMLButtonElement>(`.quote-chip button[aria-label="${label}"]`);
    read.pause(); setNotice(''); setVisit({ range, origin: trigger ?? undefined, scrollTop: host.scrollTop });
  };
  const returnToQuote = () => {
    if (!visit) return;
    setVisit(undefined);
    if (reader.current) reader.current.scrollTop = visit.scrollTop;
    if (visit.origin?.isConnected) visit.origin.focus({ preventScroll: true });
    else focusComposer();
  };
  const annotate = (id: string, annotation: string) => {
    if (locked) return;
    const quotes = memory.draft.quotes.map(quote => quote.id === id ? { ...quote, annotation } : quote);
    if (quotesAllowed(quotes)) update({ quotes, notice: undefined });
    else setNotice(t('引用和批注合计过长。', 'The excerpts and annotations are too long.'));
  };
  const addQuote = (quote: ChatQuote) => {
    if (locked) return false;
    const current = memory.draft.quotes;
    const duplicate = current.find(item => sameQuoteSelection(item, quote));
    const quotes = !duplicate ? [...current, quote] : quote.annotation
      ? current.map(item => item.id === duplicate.id ? { ...item, annotation: [item.annotation, quote.annotation].filter(Boolean).join('\n') } : item)
      : current;
    if (!quotesAllowed(quotes)) {
      setNotice(t('最多 8 段引用和批注，合计 8 KB。', 'Up to 8 excerpts and annotations, totaling 8 KB.'));
      return false;
    }
    update({ quotes, notice: undefined }); setNotice('');
    return true;
  };
  const remove = (id: string) => {
    if (locked) return;
    update({ quotes: memory.draft.quotes.filter(quote => quote.id !== id), notice: undefined }); setNotice('');
    requestAnimationFrame(() => {
      if (document.activeElement === document.body && mounted.current) focusComposer();
    });
  };
  const onLaunch = async (mode: LaunchMode, value: boolean) => {
    if (locked || running || (!proposal && !planKnown)) return;
    update({ launch: nextLaunch(memory.draft.launch, mode, value) });
    composer.current?.querySelector<HTMLElement>('.permission-trigger')?.focus({ preventScroll: true });
  };

  async function settlePermission<T extends { status: string; confirmation?: WebRemotePermissionPrompt }>(
    target: Target, id: string, begin: () => Promise<T>, poll: () => Promise<T>,
  ) {
    let active = true, cancelling = false, dismiss: ((choice: WebRemotePermissionChoice) => void) | undefined;
    const answer = (choice: WebRemotePermissionChoice, token?: string) =>
      transport.request('permissionAnswer', { target, answer: { id, choice, ...(token ? { token } : {}) } });
    const stop = () => {
      if (!active) return;
      active = false;
      dismiss?.('cancel');
      void answer('cancel').catch(() => {});
    };
    const visibility = () => { if (document.hidden) stop(); };
    const offline = (error: unknown) => ['unavailable', 'status-502', 'status-503', 'status-504'].includes(wait(error));
    const pause = () => new Promise(resolve => setTimeout(resolve, 2000));
    // A lost write response is reconciled using the same read-only status request.
    const observe = async (allowMissing = false) => {
      for (let attempts = 0; active && attempts < 3; attempts++) {
        try { return await poll(); }
        catch (error) {
          if (!offline(error) && !(allowMissing && wait(error) === 'status-404')) break;
          if (active && attempts < 2) await pause();
        }
      }
      throw new Error('unavailable');
    };
    cancelPermission.current = stop;
    document.addEventListener('visibilitychange', visibility);
    const deadline = performance.now() + 155_000;
    try {
      let result: T;
      try { result = await begin(); }
      catch (error) {
        if (!offline(error)) throw error;
        result = await observe(true);
      }
      while (active && result.status === 'pending' && performance.now() < deadline) {
        const { confirmation } = result;
        if (confirmation && !cancelling) {
          const choice = await new Promise<WebRemotePermissionChoice>(resolve => {
            const finish = (choice: WebRemotePermissionChoice) => {
              if (dismiss !== finish) return;
              dismiss = undefined;
              clearTimeout(timer);
              if (mounted.current) setConfirmPermission(undefined);
              resolve(choice);
            };
            const timer = setTimeout(() => finish('cancel'), confirmation.remainingMs);
            dismiss = finish;
            setConfirmPermission(() => finish);
          });
          if (!active) break;
          cancelling = choice === 'cancel';
          try { await answer(choice, confirmation.token); }
          catch (error) { if (!offline(error) && wait(error) !== 'status-409') throw new Error('unavailable'); }
        } else await pause();
        if (active) result = await observe();
      }
      if (!active) throw new Error('unavailable');
      if (result.status === 'pending') stop();
      return result;
    } finally {
      document.removeEventListener('visibilitychange', visibility);
      if (cancelPermission.current === stop) cancelPermission.current = undefined;
    }
  }

  async function onPermission(preset: PermissionPreset) {
    if (!canSend || flight.current || locked || preset === 'full-access' && !permissionPicker
      || preset === 'approve-for-me' && !canAutoApprove) return;
    if (proposal) {
      const before = memory.draft.permission;
      update({ permission: preset, beforeFullAccess: preset === 'full-access' && before !== 'full-access' ? before : undefined, notice: undefined });
      requestAnimationFrame(() => composer.current?.querySelector<HTMLButtonElement>('.permission-trigger')?.focus({ preventScroll: true }));
      return;
    }
    const expected = live?.permission;
    if (!permissionReady || !expected || expected === preset) return;
    const sessionId = selection.id, id = crypto.randomUUID();
    flight.current = true;
    restorePermissionFocus.current = true;
    setWriting(true);
    update({ notice: undefined });
    setNotice(t('正在切换权限…', 'Changing permissions…'));
    try {
      const result = await settlePermission({ sessionId }, id,
        () => transport.request('permission', { sessionId, edit: { id, expected, preset } }),
        () => transport.request('permissionStatus', { sessionId, edit: { id } }));
      if (mounted.current) setNotice(result.status === 'applied' ? ''
        : result.status === 'cancelled' ? t('已取消权限切换。', 'Permission change cancelled.')
          : t('未确认权限切换，正在同步会话。', 'Permission change not confirmed. Syncing the chat.'));
    } catch {
      if (mounted.current) setNotice(t('未确认权限切换，正在同步会话。', 'Permission change not confirmed. Syncing the chat.'));
    } finally {
      flight.current = false;
      if (mounted.current) { read.invalidateLive(); setWriting(false); }
    }
  }

  const choices = picker ? modelCatalog?.models : undefined;
  const models: ModelChoices | undefined = demoModels ?? (choices?.length ? {
    choices, current: proposal ? modelCatalog?.current : live?.model ?? modelCatalog?.current,
  } : undefined);
  const requestedModel = draft.model && choices?.find(item =>
    item.provider === draft.model?.model.provider && item.id === draft.model.model.id);
  const modelBlocked = !preview && Boolean(draft.model &&
    (!requestedModel || draft.model.thinkingLevel !== undefined && !requestedModel.thinkingLevels?.includes(draft.model.thinkingLevel)));
  const modelLoading = !!picker && modelCatalog === undefined;
  const modelNotice = t('所选模型或思考档位不可用。', 'The selected model or thinking level is unavailable.');
  const sessionBlocked = proposal ? undefined : liveUnavailable
    ? t('会话状态暂不可用', 'Chat status unavailable')
    : running ? t('本轮尚未结束', 'This turn is still running')
      : !live?.ready || !planKnown || !permissionPicker && live.permission === 'full-access'
        ? t('请在 Desktop 打开空闲且允许发送的会话', 'Open an idle, writable chat in Desktop') : undefined;
  const blocked = Boolean(sessionBlocked) || modelBlocked;
  const sessionRefreshing = !proposal && workbench && (liveStatus === 'loading' || liveStatus === 'refreshing');
  const blockedNotice = !running && !sessionRefreshing
    ? sessionBlocked ?? (modelBlocked && !modelLoading ? modelNotice : undefined) : undefined;
  function submit(lookup: boolean) {
    const before = memory.draft;
    if (!canSend || flight.current || memory.pendingSend || lookup !== Boolean(before.receipt) || !lookup && blocked) return;
    const message = before.text.trim();
    if (!lookup && (!messageAllowed(message) || !quotesAllowed(before.quotes))) {
      update({ notice: t('请输入普通消息，正文最多 4096 字节。', 'Enter a regular message, up to 4096 bytes.') });
      return;
    }
    const id = before.receipt ?? crypto.randomUUID();
    const target = proposal ? { projectId: selection.projectId } : { sessionId: selection.id };
    const options = composeOptions(before, proposal ? before.permission : live?.permission ?? 'ask', proposal ? false : Boolean(live?.plan));
    const baseline = page?.messages.at(-1)?.position ?? -1;
    const sent = { message, quotes: before.quotes, after: baseline };
    if (!lookup && before.quotes.length) memory.lastSent = sent;
    const interactive = proposal && permissionPicker && before.permission === 'full-access';
    flight.current = true; setSending(true);
    if (interactive) restorePermissionFocus.current = true;
    setNotice('');
    update({ receipt: id, notice: undefined });
    memory.pendingSend = settleSend().finally(() => {
      memory.pendingSend = undefined;
      flight.current = false;
      if (mounted.current) setSending(false);
    });

    async function settleSend() {
      try {
        const receipt = () => transport.request('receipt', { target, id });
        const start = lookup ? receipt : () => transport.request('send', { target, id, options, message });
        const result = interactive ? await settlePermission(target, id, start, receipt) : await start();
        if (result.status === 'accepted') {
          update({ text: '', quotes: [], receipt: undefined, model: undefined, launch: emptyLaunch(), basePlan: undefined });
          if (proposal && result.session?.projectId === selection.projectId) onCreated(result.session, selection.id);
          if (mounted.current) { setVisit(undefined); read.latest(); read.invalidateLive(); onActivity(); }
        } else if (result.status === 'cancelled') {
          memory.lastSent = undefined;
          update({ receipt: undefined, ...(interactive ? { permission: before.beforeFullAccess ?? 'ask', beforeFullAccess: undefined } : {}),
            notice: t('已取消，消息未发送。', 'Cancelled. Message not sent.') });
        } else if (result.status === 'model-unavailable') {
          memory.lastSent = undefined;
          update({ receipt: undefined, notice: t('所选模型或思考档位不可用，消息未发送。', 'Model or thinking level unavailable. Message not sent.') });
          if (mounted.current) { refreshModels(); read.invalidateLive(); }
        } else if (result.status === 'not-ready') {
          memory.lastSent = undefined;
          update({ receipt: undefined, notice: t('尚未发送，请在 Desktop 检查会话。', 'Not sent. Check the chat in Desktop.') });
          if (mounted.current) read.invalidateLive();
        }
      } catch (error) {
        if (!lookup && ['status-400', 'status-403', 'status-404', 'status-429', 'cancelled'].includes(wait(error))) {
          memory.lastSent = undefined;
          update({ receipt: undefined, notice: t('尚未发送，请检查会话与权限。', 'Not sent. Check the chat and permissions.') });
        }
      }
    }
  }

  const decisions = canControl ? live?.controls?.decisions.filter(item => !memory.used.has(item.id)) ?? [] : [];
  useEffect(() => {
    if (proposal) return;
    const state = !liveUnavailable && live ? {
      ready: live.ready, running: live.running, plan: live.plan, permission: live.permission,
    } : undefined;
    onInspectorObservation({
      sessionId: selection.id, state, unavailable: !workbench || liveUnavailable,
      resident: Boolean(live?.transcript), localOnly: state && canControl ? live?.controls?.localOnly : undefined,
      decisions: state ? decisions.map(({ id, kind, title }) => ({ id, kind, title })) : [],
    });
  }, [proposal, selection.id, live, liveUnavailable, writeBusy, workbench, canControl, onInspectorObservation]);
  useLayoutEffect(() => {
    if (!inspectorIntent) return;
    if (inspectorIntent.type === 'refresh') { void read.refreshLive(); return; }
    const { id } = inspectorIntent;
    if (liveUnavailable || !decisions.some(item => item.id === id)) {
      setNotice(t('这条请求已变化，请核对最新状态。', 'This request has changed. Check the latest status.'));
      return;
    }
    setOpenDecision(id);
    const frame = requestAnimationFrame(() => {
      const trigger = [...composer.current?.querySelectorAll<HTMLButtonElement>('.web-decision-trigger') ?? []]
        .find(element => element.dataset.decisionId === id);
      trigger?.focus({ preventScroll: true });
      trigger?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [inspectorIntent]);
  const candidateStop = canControl ? live?.controls?.stop : undefined;
  const stopId = candidateStop && !memory.used.has(candidateStop) ? candidateStop : undefined;
  async function act(action: 'decision' | 'interrupt', id: string, option?: number, form?: object) {
    if (!canControl || flight.current || memory.pendingSend || liveUnavailable || memory.used.has(id)
      || (action === 'interrupt' ? id !== stopId : !decisions.some(item => item.id === id) || option === undefined)) return;
    flight.current = true; memory.used.add(id); setWriting(true);
    try {
      if (action === 'interrupt') await transport.request('stop', { sessionId: selection.id, id });
      else await transport.request('decision', { sessionId: selection.id, id, option: option!, form });
      if (mounted.current) setNotice(action === 'interrupt' ? t('已停止当前轮。', 'Current turn stopped.') : t('已提交到本机。', 'Submitted to Desktop.'));
    } catch (error) {
      if (mounted.current) setNotice(wait(error) === 'status-409' ? t('请求已变化，请检查最新状态。', 'This request has changed.')
        : t('结果未确认，请在 Desktop 核对。', 'Result unconfirmed. Check Desktop.'));
    } finally {
      flight.current = false;
      if (mounted.current) { setWriting(false); setOpenDecision(undefined); read.invalidateLive(); onActivity(); }
    }
  }
  const stop = stopId ? { disabled: writeBusy || liveUnavailable, run: () => void act('interrupt', stopId) } : undefined;
  useEffect(() => {
    if (!live?.controls) return;
    const active = new Set([...live.controls.decisions.map(item => item.id), live.controls.stop]);
    for (const id of memory.used) if (!active.has(id)) memory.used.delete(id);
    if (openDecision && !active.has(openDecision)) setOpenDecision(undefined);
  }, [live, memory, openDecision]);

  const previousTouch = useRef(0);
  const matchSent = (message: WebRemoteMessage) => {
    const sent = memory.lastSent;
    if (!sent || message.position <= sent.after || message.text !== sent.message || !message.quotes) return undefined;
    const payload = quotePayload(sent.quotes);
    const matches = (entry: WebRemoteMessage) => entry.role === 'user' && entry.position > sent.after && entry.text === sent.message
      && entry.quotes?.length === payload.length && payload.every((quote, index) => exactQuote(quote, entry.quotes![index]));
    return matches(message) && page?.messages.filter(matches).length === 1 ? sent.quotes : undefined;
  };
  return <section className="android-preview-chat" aria-label={proposal ? t('新会话', 'New chat') : selection.name}>
    <div className="android-preview-transcript web-reader-history" ref={reader} data-quote-viewport data-reading-history={read.away || undefined} tabIndex={0}
      aria-label={t('会话正文', 'Conversation')} onScroll={read.onScroll}
      onWheel={event => { if (event.deltaY < 0) read.pause(); }}
      onTouchStart={event => { previousTouch.current = event.touches[0]?.clientY ?? 0; }}
      onTouchMove={event => { if ((event.touches[0]?.clientY ?? 0) > previousTouch.current + 4) read.pause(); }}
      onKeyDown={event => {
        if (event.target === event.currentTarget && ['ArrowUp', 'PageUp', 'Home'].includes(event.key)) read.pause();
        if (visit && event.key === 'Escape' && !event.nativeEvent.isComposing) returnToQuote();
      }}>
      {proposal && <div className="android-preview-empty">
        <img src="/StepCode.svg" alt="" width="36" height="36"/>
        <strong>{t('新会话', 'New chat')}</strong>
      </div>}
      {!proposal && <div className="messages web-messages">
        {read.failure && <div className="android-reader-notice" role="status"><span>{read.failure === 'status-404'
          ? t('此会话已不可见', 'Chat is no longer visible') : t('暂时无法读取会话', 'Could not read this chat')}</span>
          <button type="button" className="icon-button" aria-label={t('重新读取会话', 'Reload conversation')}
            onClick={() => void read.load()}><RefreshCw size={16}/></button></div>}
        {!page && read.loading && <p className="web-reader-status" role="status">{t('正在读取会话…', 'Loading chat…')}</p>}
        {page?.older && <div className="web-reader-paging"><button type="button" disabled={read.loading}
          onClick={() => void read.load(page.older)}><ArrowUp size={15}/>{read.loading ? t('正在加载…', 'Loading…') : t('加载更早消息', 'Load earlier')}</button></div>}
        {page && !page.messages.length && <p className="web-reader-status">{t('暂无聊天正文', 'No messages yet')}</p>}
        {page?.messages.map((message, index) => <article key={message.position} className={`message ${message.role}`}
          data-position={message.position} data-prefix={message.text.slice(0, 40)} data-message-index={message.position}
          data-message-entry-id={`${scope}-${message.position}`}>
          <AndroidMessage message={message} streaming={running && message.role === 'assistant' && index === page.messages.length - 1}
            transport={transport} sessionId={selection.id} language={language} openImage={openImage} onError={setCopyError}
            references={message.quotes?.length ? <SentQuotes quotes={message.quotes} origins={matchSent(message)}
              reveal={reveal} language={language}/> : undefined}/>
        </article>)}
        {running && <div className="working android-preview-running" role="status"><WorkingIndicator language={language}
          mode={decisions.length ? 'waiting' : 'executing'}>{decisions.length ? t('等待处理', 'Waiting for input')
            : t('正在处理', 'Working')}</WorkingIndicator></div>}
      </div>}
    </div>
    <div className="android-chat-dock">
      <AndroidComposer root={composer} bounds={bounds} language={language} modelChoices={models} draft={draft} canSend={canSend}
        preview={preview} modelLoading={modelLoading} retryModels={picker && !modelLoading && !models ? refreshModels : undefined}
        resetModel={modelBlocked && !modelLoading ? () => update({ model: undefined, notice: undefined }) : undefined}
        canAutoApprove={canAutoApprove} permissionPicker={permissionPicker} permissionReady={permissionReady}
        proposal={proposal} policy={live?.permission} planKnown={planKnown}
        blocked={blocked} running={running} writing={writeBusy} sending={sending} notice={notice || blockedNotice} sourceVisit={Boolean(visit)}
        context={demoContext} latest={!proposal ? { away: read.away,
          run: () => { setVisit(undefined); read.latest(); reader.current?.focus({ preventScroll: true }); } } : undefined}
        stop={stop} update={update} onPermission={onPermission} confirmPermission={confirmPermission}
        onLaunch={onLaunch} submit={submit} reveal={reveal} returnToQuote={returnToQuote}
        annotate={annotate} remove={remove} highlight={setFocused}>
        {(decisions.length > 0 || Boolean(live?.controls?.localOnly) || !canSend && (stop || notice)) && <Takeover
          language={language} state={{ decisions, stop, localOnly: live?.controls?.localOnly, busy: writeBusy, unavailable: liveUnavailable,
            open: openDecision, setOpen: setOpenDecision, notice: !canSend ? notice : undefined, act: (action, id, option, form) => void act(action, id, option, form) }}
          stopInComposer={canSend}/>}
      </AndroidComposer>
    </div>
    {canSend && !locked && !proposal && <>
      <QuoteAnnotations root={reader} scope={scope} language={language} anchorBounds={reader}
        quotes={draft.quotes} focusedId={focused} annotate={annotate} remove={remove}/>
      <SelectionToolbar root={reader} scope={scope} language={language} enabled keyboardAccess
        onError={setNotice} onQuote={addQuote} focusComposer={focusComposer}/>
    </>}
    {image && <AndroidImagePreview image={image} language={language} close={closeImage}/>}
  </section>;
}
