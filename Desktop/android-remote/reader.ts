import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { WebRemoteMessage, WebRemoteMobileLive, WebRemoteTranscript } from '../src/web-remote';
import type { ChatQuote } from '../src/chat-quotes';
import type { Draft } from './compose';
import type { RemoteTransport } from './transport';

type Reading = { position: number; prefix: string; offset: number };
export type ChatMemory = {
  draft: Draft;
  reading?: Reading;
  pendingSend?: Promise<void>;
  lastSent?: { message: string; quotes: ChatQuote[]; after: number };
  used: Set<string>;
};

const same = (a: WebRemoteMessage, b: WebRemoteMessage) =>
  a === b || a.position === b.position && JSON.stringify(a) === JSON.stringify(b);
const scrollPosition = (element: HTMLElement) => ({
  top: element.scrollTop, limit: element.scrollHeight - element.clientHeight,
});

export function mergeRemoteTail(previous: WebRemoteTranscript | undefined, latest: WebRemoteTranscript): WebRemoteTranscript {
  if (!previous || !latest.messages.length) return latest;
  const before = new Map(previous.messages.map(message => [message.position, message]));
  const first = latest.messages[0];
  const boundary = previous.messages.findIndex(message => same(message, first)
    || message.position === first.position && message.role === first.role && first.text.startsWith(message.text));
  const tail = latest.messages.map(message => {
    const old = before.get(message.position);
    return old && same(old, message) ? old : message;
  });
  const messages = boundary < 0 ? tail : [...previous.messages.slice(0, boundary), ...tail];
  const older = boundary > 0 ? previous.older : latest.older ?? (boundary === 0 ? previous.older : undefined);
  if (older === previous.older && messages.length === previous.messages.length
    && messages.every((message, index) => message === previous.messages[index])) return previous;
  return { messages, older };
}

export function useReader(transport: RemoteTransport, sessionId: string | undefined, workbench: boolean,
  memory: ChatMemory, reader: RefObject<HTMLDivElement | null>) {
  const [page, setPage] = useState<WebRemoteTranscript>();
  const [live, setLive] = useState<WebRemoteMobileLive>();
  const [loading, setLoading] = useState(Boolean(sessionId));
  const [failure, setFailure] = useState<string>();
  const [away, setAway] = useState(false);
  const [liveStatus, setLiveStatus] = useState<'loading' | 'ready' | 'refreshing' | 'unavailable'>('loading');
  const mounted = useRef(false);
  const loadingRef = useRef(false);
  const liveRead = useRef<Promise<void> | undefined>(undefined);
  const liveGeneration = useRef(0);
  const pending = useRef<WebRemoteTranscript | undefined>(undefined);
  const requestNumber = useRef(0);
  const follow = useRef(!memory.reading);
  const restore = useRef<Reading | undefined>(undefined);
  const lastScroll = useRef({ top: 0, limit: 0 });
  const original = () => [...(reader.current?.querySelectorAll<HTMLElement>('[data-position]') ?? [])];

  const latest = useCallback(() => {
    follow.current = true;
    memory.reading = undefined;
    const node = reader.current;
    if (node) { node.scrollTop = node.scrollHeight; lastScroll.current = scrollPosition(node); }
    setAway(false);
  }, [memory, reader]);

  const onScroll = () => {
    const node = reader.current;
    if (!node) return;
    const next = scrollPosition(node), previous = lastScroll.current;
    // Replacing a media placeholder can clamp the scroll offset without a user gesture.
    if (next.limit === previous.limit) {
      if (next.top < previous.top) follow.current = false;
      else if (next.top > previous.top && next.limit - next.top <= 6) follow.current = true;
    }
    lastScroll.current = next;
    setAway(!follow.current);
    const top = node.getBoundingClientRect().top;
    const anchor = !follow.current && original().find(item => item.getBoundingClientRect().bottom > top);
    memory.reading = anchor ? {
      position: Number(anchor.dataset.position), prefix: anchor.dataset.prefix ?? '', offset: anchor.getBoundingClientRect().top - top,
    } : undefined;
  };

  async function load(older?: string) {
    if (!sessionId || loadingRef.current) return;
    const turn = ++requestNumber.current;
    loadStart();
    try {
      const saved = memory.reading;
      let value = await transport.request('transcript', { sessionId, older });
      if (!older && saved) {
        for (let count = 0; count < 4 && value.older && saved.position < (value.messages[0]?.position ?? Infinity); count++) {
          const previous = await transport.request('transcript', { sessionId, older: value.older }).catch(() => undefined);
          if (!mounted.current || requestNumber.current !== turn || !previous) break;
          const earlier = previous.messages.filter(message => message.position < (value.messages[0]?.position ?? Infinity));
          if (!earlier.length) break;
          value = { messages: [...earlier, ...value.messages], older: previous.older };
        }
      }
      if (!mounted.current || requestNumber.current !== turn) return;
      restore.current = memory.reading;
      if (older) follow.current = false;
      setPage(previous => !previous || !older ? value : {
        messages: [...value.messages.filter(message => message.position < (previous.messages[0]?.position ?? Infinity)), ...previous.messages],
        older: value.older,
      });
    } catch (error) {
      if (!mounted.current || requestNumber.current !== turn) return;
      if (error instanceof Error && error.message === 'status-404') setPage(undefined);
      setFailure(error instanceof Error ? error.message : 'unavailable');
    } finally {
      if (mounted.current && requestNumber.current === turn) {
        loadingRef.current = false; setLoading(false);
      }
    }
  }

  function loadStart() {
    loadingRef.current = true;
    pending.current = undefined;
    setLoading(true);
    setFailure(undefined);
  }

  const readLive = () => {
    if (!sessionId || !workbench || loadingRef.current) return Promise.resolve();
    if (liveRead.current) return liveRead.current;
    const turn = requestNumber.current;
    const expected = liveGeneration.current;
    const read = (async () => {
      try {
        const value = await transport.request('live', { sessionId });
        if (!mounted.current || requestNumber.current !== turn || liveGeneration.current !== expected) return;
        setLive(value); setLiveStatus('ready');
        if (value.transcript) {
          setFailure(undefined);
          const selection = getSelection();
          if (selection && !selection.isCollapsed && reader.current?.contains(selection.anchorNode)) pending.current = value.transcript;
          else { pending.current = undefined; setPage(previous => mergeRemoteTail(previous, value.transcript!)); }
        }
      } catch (error) {
        if (!mounted.current || requestNumber.current !== turn || liveGeneration.current !== expected) return;
        setLiveStatus('unavailable');
        if (error instanceof Error && error.message === 'status-404') {
          setPage(undefined); setLive(undefined); setFailure(error.message);
        }
      } finally { liveRead.current = undefined; }
    })();
    liveRead.current = read;
    return read;
  };

  useEffect(() => {
    mounted.current = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await readLive();
      if (mounted.current) timer = setTimeout(() => void poll(), 1600);
    };
    void load().then(() => { if (mounted.current && workbench && sessionId) void poll(); });
    const flush = () => {
      if (!pending.current || !getSelection()?.isCollapsed) return;
      const value = pending.current;
      pending.current = undefined;
      setPage(previous => mergeRemoteTail(previous, value));
    };
    document.addEventListener('selectionchange', flush);
    return () => {
      mounted.current = false; requestNumber.current++; loadingRef.current = false;
      clearTimeout(timer); document.removeEventListener('selectionchange', flush);
    };
  }, [sessionId, transport, workbench]);

  useLayoutEffect(() => {
    const node = reader.current;
    if (!page || !node) return;
    const saved = restore.current;
    restore.current = undefined;
    if (saved) {
      const item = original().find(element => Number(element.dataset.position) === saved.position && element.dataset.prefix === saved.prefix);
      if (item) {
        node.scrollTop += item.getBoundingClientRect().top - node.getBoundingClientRect().top - saved.offset;
        lastScroll.current = scrollPosition(node);
      } else latest();
    } else if (follow.current) latest();
    setAway(!follow.current);
  }, [page, reader, latest]);

  useLayoutEffect(() => {
    const node = reader.current;
    if (!node) return;
    const resized = new ResizeObserver(() => { if (follow.current) latest(); });
    resized.observe(node);
    if (node.firstElementChild) resized.observe(node.firstElementChild);
    return () => resized.disconnect();
  }, [latest, reader]);

  const pause = () => {
    const node = reader.current;
    if (!node || node.scrollHeight <= node.clientHeight) return;
    follow.current = false;
    setAway(true);
  };
  const invalidateLive = () => {
    const generation = ++liveGeneration.current;
    setLiveStatus('refreshing');
    const pending = liveRead.current;
    if (pending) void pending.then(() => {
      if (mounted.current && liveGeneration.current === generation) return readLive();
    });
    else void readLive();
  };
  const liveUnavailable = liveStatus === 'refreshing' || liveStatus === 'unavailable';
  return { page, live, loading, failure, away, liveStatus, liveUnavailable, load, latest, pause, onScroll, invalidateLive, refreshLive: readLive };
}
