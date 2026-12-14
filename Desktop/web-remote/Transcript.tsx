import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import type { WebRemoteActivityStatus, WebRemoteCatalog, WebRemoteTranscript } from '../src/web-remote';
import { WorkingIndicator } from '../src/WorkingIndicator';
import { ScrollToBottomButton } from '../src/ScrollToBottomButton';
import { SendComposer, type ComposerMemory } from './SendComposer';
import { Takeover, useTakeover } from './Takeover';
import { WebMessage } from './Message';

const errors: Record<string, string> = {
  'not-found': '此会话已不可见。',
  'transcript-changed': '本机会话记录已更新，请重新加载。',
  'transcript-unavailable': '暂时无法读取已保存的正文，请在本机查看。',
  busy: '本机正忙，请稍后重试。',
  'rate-limit': '请求过于频繁，请稍后重试。',
};
const sameMessage = (a: WebRemoteTranscript['messages'][number], b: WebRemoteTranscript['messages'][number]) =>
  a.position === b.position && a.role === b.role && a.text === b.text && a.truncated === b.truncated
    && a.timestamp === b.timestamp && JSON.stringify(a.parts) === JSON.stringify(b.parts);
const atBottom = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop <= 4;
type ReadingAnchor = { position: number; prefix: string; offset: number };
export type SessionView = { composer: ComposerMemory; reading?: ReadingAnchor };

function mergeLatest(previous: WebRemoteTranscript | undefined, latest: WebRemoteTranscript): WebRemoteTranscript {
  if (!previous) return latest;
  const first = latest.messages[0];
  // A shared, unchanged boundary allows loaded history to stay mounted as the tail moves.
  const boundary = first ? previous.messages.findIndex(message => sameMessage(message, first)) : -1;
  const unchanged = new Map(previous.messages.map(message => [message.position, message]));
  const tail = latest.messages.map(message => {
    const before = unchanged.get(message.position);
    return before && sameMessage(before, message) ? before : message;
  });
  const messages = boundary >= 0 ? [...previous.messages.slice(0, boundary), ...tail] : tail;
  const older = boundary > 0 ? previous.older : latest.older ?? (boundary === 0 ? previous.older : undefined);
  if (older === previous.older && messages.length === previous.messages.length
    && messages.every((message, i) => sameMessage(message, previous.messages[i]))) return previous;
  return { messages, older };
}

export function Transcript({ session, activity, activityUnavailable, sendToken, controlToken, view, refresh, unauthorized }: {
  session: WebRemoteCatalog['sessions'][number];
  activity?: WebRemoteActivityStatus; activityUnavailable: boolean;
  sendToken?: string;
  controlToken?: string;
  view: SessionView;
  refresh: number; unauthorized(): void;
}) {
  const [page, setPage] = useState<WebRemoteTranscript>();
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState('');
  const [away, setAway] = useState(false);
  const [readiness, setReadiness] = useState<'checking' | 'ready' | 'cold' | 'blocked' | 'unavailable'>('checking');
  const [copyError, setCopyError] = useState('');
  const onCopyError = useCallback(() => setCopyError('无法访问浏览器剪贴板。'), []);
  const takeover = useTakeover(session.id, controlToken, unauthorized);
  const active = useRef<AbortController | null>(null);
  const liveRead = useRef<AbortController | null>(null);
  const follow = useRef(true);
  const anchor = useRef<{ element: HTMLElement; top: number } | null>(null);
  const restore = useRef<ReadingAnchor | undefined>(undefined);
  const first = useRef<HTMLElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const onUnauthorized = useRef(unauthorized);
  onUnauthorized.current = unauthorized;
  function latest() {
    follow.current = true;
    view.reading = undefined;
    if (reader.current) reader.current.scrollTop = reader.current.scrollHeight;
    setAway(false);
  }
  async function load(older?: string) {
    if (active.current) return;
    liveRead.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true); setFailure('');
    if (!older) { anchor.current = null; follow.current = true; setPage(undefined); }
    else follow.current = false;
    try {
      const saved = !older ? view.reading : undefined;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
      const read = (cursor?: string) => fetch(`/api/transcript/${session.id}${cursor ? `/${cursor}` : ''}`, {
        mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        signal,
      });
      const response = await read(older);
      if (active.current !== controller) return;
      if (response.status === 401) { setPage(undefined); unauthorized(); return; }
      let value = await response.json() as WebRemoteTranscript & { error?: string };
      if (active.current !== controller) return;
      if (!response.ok) throw new Error(value.error);
      if (saved) {
        // Store only an anchor, not transcript pages. Re-read through the current authorization.
        for (let i = 0; i < 4 && value.older && saved.position < (value.messages[0]?.position ?? Infinity); i++) {
          try {
            const previous = await read(value.older);
            if (active.current !== controller) return;
            if (previous.status === 401) { unauthorized(); return; }
            if (!previous.ok) break;
            const data: WebRemoteTranscript = await previous.json();
            if (active.current !== controller) return;
            const earlier = data.messages.filter(message => message.position < (value.messages[0]?.position ?? Infinity));
            if (!earlier.length) break;
            value = { messages: [...earlier, ...value.messages], older: data.older };
          } catch { break; }
        }
        if (active.current !== controller) return;
        if (value.messages.some(message => message.position === saved.position && message.text.startsWith(saved.prefix))) {
          restore.current = saved;
          follow.current = false;
        }
      }
      anchor.current = older && first.current ? { element: first.current, top: first.current.getBoundingClientRect().top } : null;
      setPage(previous => ({ messages: older && previous
        ? [...value.messages.filter(message => message.position < (previous.messages[0]?.position ?? Infinity)),
          ...previous.messages] : value.messages, older: value.older }));
    } catch (error) {
      if (active.current !== controller) return;
      const reason = error instanceof Error ? error.message : '';
      if (reason === 'not-found') setPage(undefined);
      setFailure(errors[reason] ?? '无法读取会话。请检查与本机的连接。');
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }
  useEffect(() => {
    void load();
    return () => { active.current?.abort(); active.current = null; };
  }, []);
  useEffect(() => {
    if (refresh) void load();
  }, [refresh]);
  useEffect(() => {
    const lifetime = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let wasLive = false;
    const poll = async () => {
      if (lifetime.signal.aborted) return;
      if (!active.current && document.visibilityState === 'visible') {
        const controller = new AbortController();
        liveRead.current = controller;
        const current = () => !lifetime.signal.aborted && !controller.signal.aborted;
        try {
          const read = (suffix: string) => fetch(`/api/transcript/${session.id}${suffix}`, {
            mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            signal: AbortSignal.any([controller.signal, lifetime.signal, AbortSignal.timeout(4500)]),
          });
          const accept = (response: Response) => {
            if (response.status === 401) { setPage(undefined); onUnauthorized.current(); return false; }
            if (response.status === 404) { setPage(undefined); setFailure(errors['not-found']); }
            return response.ok;
          };
          const response = await read('/live');
          if (current() && accept(response)) {
            const latest: WebRemoteTranscript | null = await response.json();
            if (current() && latest) {
              wasLive = true;
              setReadiness(latest.sendReady ? 'ready' : 'blocked');
              setFailure('');
              setPage(previous => mergeLatest(previous, latest));
            } else if (current() && wasLive) {
              setReadiness('cold');
              const saved = await read('');
              if (current() && accept(saved)) {
                const value: WebRemoteTranscript = await saved.json();
                if (current()) {
                  wasLive = false;
                  setPage(previous => mergeLatest(previous, value));
                }
              }
              if (current() && saved.status === 404) wasLive = false;
            } else if (current()) setReadiness('cold');
          } else if (current()) setReadiness('unavailable');
        } catch {
          // Keep the last readable snapshot on a transient failure. Retry on the next tick.
          if (current()) setReadiness('unavailable');
        } finally {
          if (liveRead.current === controller) liveRead.current = null;
        }
      }
      if (!lifetime.signal.aborted) timer = setTimeout(() => void poll(), 2400);
    };
    timer = setTimeout(() => void poll(), 480);
    return () => { lifetime.abort(); clearTimeout(timer); };
  }, [session.id]);
  useEffect(() => {
    const el = reader.current;
    if (!el) return;
    let last = el.scrollTop;
    let touchY: number | undefined;
    const pause = () => { follow.current = false; };
    const wheel = (event: WheelEvent) => { if (event.deltaY < 0) pause(); };
    const touchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY; };
    const touchMove = (event: TouchEvent) => {
      const next = event.touches[0]?.clientY;
      if (next !== undefined && touchY !== undefined && next > touchY + 3) pause();
    };
    const key = (event: KeyboardEvent) => {
      if (event.target !== el) return;
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) pause();
      if (event.key === 'End') follow.current = true;
    };
    const scroll = () => {
      const next = el.scrollTop;
      if (next < last) pause();
      else if (next > last && atBottom(el)) follow.current = true;
      last = next;
      const away = !atBottom(el);
      setAway(away);
      const top = el.getBoundingClientRect().top;
      const visible = away ? [...el.querySelectorAll<HTMLElement>('[data-position]')]
        .find(item => item.getBoundingClientRect().bottom > top) : undefined;
      if (visible) view.reading = { position: Number(visible.dataset.position),
        prefix: visible.dataset.prefix ?? '', offset: visible.getBoundingClientRect().top - top };
      else if (!away && follow.current) view.reading = undefined;
    };
    el.addEventListener('wheel', wheel, { passive: true });
    el.addEventListener('touchstart', touchStart, { passive: true });
    el.addEventListener('touchmove', touchMove, { passive: true });
    el.addEventListener('keydown', key);
    el.addEventListener('scroll', scroll, { passive: true });
    const observer = new ResizeObserver(() => {
      if (follow.current && !window.getSelection()?.toString()) latest();
      else setAway(!atBottom(el));
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.removeEventListener('wheel', wheel); el.removeEventListener('touchstart', touchStart);
      el.removeEventListener('touchmove', touchMove); el.removeEventListener('keydown', key);
      el.removeEventListener('scroll', scroll);
    };
  }, []);
  useLayoutEffect(() => {
    if (!page) return;
    const previous = anchor.current;
    const saved = restore.current;
    restore.current = undefined;
    anchor.current = null;
    const el = reader.current;
    if (!el) return;
    if (previous) el.scrollTop += previous.element.getBoundingClientRect().top - previous.top;
    else if (saved) {
      const element = el.querySelector(`[data-position="${saved.position}"]`);
      if (element) el.scrollTop += element.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset;
    }
    else if (follow.current && !window.getSelection()?.toString()) latest();
    setAway(!atBottom(el));
  }, [page]);
  useEffect(() => {
    if (!page?.older || busy || failure) return;
    const el = reader.current;
    if (!el) return;
    let last = el.scrollTop;
    const onScroll = () => {
      const next = el.scrollTop;
      if (next <= 16 && next < last) void load(page.older);
      last = next;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [page?.older, busy, failure]);
  const running = activity === 'running' || activity === 'waiting';
  const blocked = activityUnavailable ? '状态暂不可用' : running ? '此轮尚未结束' : activity ? '请在本机检查会话'
    : readiness === 'ready' && page ? undefined : readiness === 'cold' ? '在本机打开后可发送'
      : readiness === 'blocked' ? '本机 Ask 会话未就绪' : readiness === 'unavailable' ? '连接暂不可用' : '正在检查会话';
  return <section className="web-transcript" aria-labelledby="web-transcript-title">
    <div className="web-reader-history" ref={reader} tabIndex={0} aria-label="会话正文">
      <div className="messages web-messages">
      {failure && <p className="web-reader-status" role="alert">{failure}</p>}
      {copyError && <p className="web-reader-status" role="status">{copyError}</p>}
      {page?.older && <div className="web-reader-paging"><button disabled={busy} onClick={() => void load(page.older)}>
        <ArrowUp size={16}/>{busy ? '正在加载…' : '加载更早消息'}</button></div>}
      {!page && busy && <p className="web-reader-status" role="status">正在读取会话…</p>}
      {page && !page.messages.length && <p className="web-reader-status">暂无已保存的聊天正文</p>}
      {page?.messages.map((message, index) => <article key={message.position} ref={index === 0 ? first : undefined}
        data-position={message.position} data-prefix={message.text.slice(0, 40)}
        className={`message ${message.role}`} aria-label={message.role === 'user' ? '你' : 'Step Code'}>
        <WebMessage message={message} onError={onCopyError} streaming={running && index === page.messages.length - 1 && message.role === 'assistant'}/>
      </article>)}
      {running && <div className="working" role="status"><WorkingIndicator language="zh" mode={activity === 'waiting' ? 'waiting' : 'executing'}>
        {activity === 'waiting' ? '等待确认' : '正在处理'}
      </WorkingIndicator></div>}
      </div>
    </div>
    <div className="web-reader-dock composer-wrap">
      {away && <div className="web-jump-latest"><ScrollToBottomButton language="zh"
        onClick={() => { latest(); reader.current?.focus({ preventScroll: true }); }}/></div>}
      {controlToken && <Takeover state={takeover} stopInComposer={!!sendToken}/>}
      {sendToken && <SendComposer target={{ sessionId: session.id }} token={sendToken} stop={takeover.stop}
        memory={view.composer} blocked={blocked} unauthorized={unauthorized} accepted={latest}/>}
    </div>
  </section>;
}
